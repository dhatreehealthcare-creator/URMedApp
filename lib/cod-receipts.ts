import type { DbClient } from "../db/client.ts";
import { appendAuditEvent } from "./audit.ts";
import { GlDomainError } from "./gl-shared.ts";
import { istDateString } from "./date-controls.ts";

/**
 * "Cash received": an administrator confirms the cash a rider handed in while the
 * accounting ledger is switched off. It deliberately posts nothing to the ledger;
 * the hand-in itself stays open for formal verification once accounting is on.
 */
export type CashReceipt = { remittanceId: number; expectedPaise: number; receivedPaise: number; notes: string; receivedDate: string; receivedByName: string };

type Database = D1Database | DbClient;
const isPg = (db: Database): db is DbClient => "engine" in db && db.engine === "postgres";

const SELECT = `SELECT c.remittance_id AS "remittanceId", c.expected_paise AS "expectedPaise", c.received_paise AS "receivedPaise",
    c.notes, c.received_date AS "receivedDate", COALESCE(p.name, '') AS "receivedByName"
  FROM cod_cash_receipts c
  JOIN cod_remittances r ON r.id = c.remittance_id
  LEFT JOIN account_profiles p ON p.id = c.received_by_profile_id`;
const tidy = (row: CashReceipt) => ({ ...row, remittanceId: Number(row.remittanceId), expectedPaise: Number(row.expectedPaise), receivedPaise: Number(row.receivedPaise) });

/** Receipts for everyone, or only for the rider with this profile. */
export async function listCashReceipts(db: Database, riderProfileId?: number): Promise<CashReceipt[]> {
  const filter = (placeholder: string) => riderProfileId
    ? ` WHERE r.agent_id IN (SELECT id FROM delivery_agents WHERE profile_id = ${placeholder})` : "";
  const order = " ORDER BY c.id DESC LIMIT 300";
  const values = riderProfileId ? [riderProfileId] : [];
  const rows = isPg(db)
    ? (await db.query<CashReceipt>(SELECT + filter("$1") + order, values)).rows
    : (await db.prepare(SELECT + filter("?") + order).bind(...values).all<CashReceipt>()).results;
  return rows.map(tidy);
}

export async function hasCashReceipt(db: Database, remittanceId: number): Promise<boolean> {
  const sql = (placeholder: string) => `SELECT id FROM cod_cash_receipts WHERE remittance_id = ${placeholder}`;
  const row = isPg(db) ? await db.queryOne(sql("$1"), [remittanceId]) : await db.prepare(sql("?")).bind(remittanceId).first();
  return Boolean(row);
}

export async function recordCashReceipt(input: { db: Database; adminProfileId: number; remittanceId: number; receivedAmountPaise: unknown; notes?: unknown; requestId?: string }) {
  const { db, remittanceId, adminProfileId } = input;
  if (!Number.isInteger(remittanceId) || remittanceId < 1) throw new GlDomainError("Hand-in is invalid", 400, "cod_invalid_remittance_id");
  const received = Number(input.receivedAmountPaise);
  if (!Number.isInteger(received) || received < 1) throw new GlDomainError("Enter the amount of cash received", 400, "cod_invalid_received_amount");
  const notes = String(input.notes ?? "").trim().slice(0, 300);

  const find = (placeholder: string) => `SELECT allocated_amount_paise AS "expected", submitted_by_profile_id AS "submittedBy", status FROM cod_remittances WHERE id = ${placeholder}`;
  type Remittance = { expected: number; submittedBy: number; status: string };
  const remittance = isPg(db) ? await db.queryOne<Remittance>(find("$1"), [remittanceId]) : await db.prepare(find("?")).bind(remittanceId).first<Remittance>();
  if (!remittance) throw new GlDomainError("Hand-in was not found", 404, "cod_remittance_not_found");
  if (!["submitted", "under_review"].includes(remittance.status)) throw new GlDomainError("This hand-in has already been closed", 409, "cod_remittance_already_finalized");
  if (Number(remittance.submittedBy) === adminProfileId) throw new GlDomainError("You cannot confirm your own hand-in", 403, "cod_self_verification_forbidden");
  const expected = Number(remittance.expected);
  if (received > expected) throw new GlDomainError("That is more than this hand-in. Check the amount.", 409, "cod_excess_verification_blocked");
  if (received < expected && notes.length < 5) throw new GlDomainError("The cash is short. Write a note explaining why.", 400, "cod_shortage_notes_required");
  if (await hasCashReceipt(db, remittanceId)) throw new GlDomainError("This cash has already been marked as received", 409, "cod_cash_already_received");

  const insert = (p: string[]) => `INSERT INTO cod_cash_receipts (remittance_id, expected_paise, received_paise, notes, received_by_profile_id, received_date)
    VALUES (${p.join(", ")}) ON CONFLICT (remittance_id) DO NOTHING RETURNING id`;
  const values = [remittanceId, expected, received, notes, adminProfileId, istDateString()];
  const saved = isPg(db)
    ? await db.queryOne(insert(["$1", "$2", "$3", "$4", "$5", "$6"]), values)
    : await db.prepare(insert(["?", "?", "?", "?", "?", "?"])).bind(...values).first();
  if (!saved) throw new GlDomainError("This cash has already been marked as received", 409, "cod_cash_already_received");
  await appendAuditEvent({ actorProfileId: adminProfileId, action: "cod.cash_received", entityType: "cod_remittance", entityId: remittanceId, after: { expectedPaise: expected, receivedPaise: received }, reason: notes, requestId: input.requestId }, db);
  return { remittanceId, expectedPaise: expected, receivedPaise: received, shortPaise: expected - received };
}
