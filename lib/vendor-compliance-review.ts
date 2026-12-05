import type { DbClient, DbTransaction } from "../db/client.ts";
import { UnsupportedD1TransactionError } from "../db/pg-errors.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";

export class ComplianceReviewError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "ComplianceReviewError";
    this.status = status;
  }
}

export type ComplianceReviewDb = D1Database | DbClient | DbTransaction;
type ComplianceEntity = "licence" | "pharmacist";
type ComplianceDecision = "verified" | "rejected";

function isDbQueryable(db: ComplianceReviewDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && typeof db.query === "function");
}

function isPgQueryable(db: ComplianceReviewDb): db is DbClient | DbTransaction {
  return isDbQueryable(db) && db.engine === "postgres";
}

function assertD1Database(db: ComplianceReviewDb): D1Database {
  if (isDbQueryable(db)) {
    throw new UnsupportedD1TransactionError(
      "D1 DbClient wrapper does not support D1 batch transactions; pass D1Database or a PostgreSQL DbClient.",
    );
  }
  return db;
}

async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if ("isTransaction" in db && db.isTransaction === true) {
    return fn(db);
  }
  return (db as DbClient).transaction(fn);
}

async function reviewPgVendorComplianceInTransaction(
  tx: DbTransaction,
  input: {
    entity: ComplianceEntity;
    id: number;
    decision: ComplianceDecision;
    reason: string;
    actorProfileId: number;
    requestId?: string;
  },
) {
  const table = input.entity === "licence" ? "vendor_licences" : "pharmacists";
  const current = await tx.queryOne<{ id: number; vendorId: number; verificationStatus: string }>(
    `SELECT id, vendor_id AS "vendorId", verification_status AS "verificationStatus"
     FROM ${table}
     WHERE id = $1
     FOR UPDATE`,
    [input.id],
  );
  if (!current) throw new ComplianceReviewError("Compliance record was not found", 404);
  if (current.verificationStatus !== "pending") {
    if (current.verificationStatus === input.decision) {
      return { vendorId: current.vendorId, duplicate: true as const };
    }
    throw new ComplianceReviewError("This compliance record was already reviewed. Refresh before making another decision.");
  }

  const updateRes =
    input.entity === "licence"
      ? await tx.execute(
          `UPDATE vendor_licences
           SET verification_status = $1, updated_at = NOW()
           WHERE id = $2 AND vendor_id = $3 AND verification_status = 'pending'`,
          [input.decision, input.id, current.vendorId],
        )
      : await tx.execute(
          `UPDATE pharmacists
           SET verification_status = $1
           WHERE id = $2 AND vendor_id = $3 AND verification_status = 'pending'`,
          [input.decision, input.id, current.vendorId],
        );

  if (updateRes.rowCount !== 1) {
    const raced = await tx.queryOne<{ verificationStatus: string }>(
      `SELECT verification_status AS "verificationStatus" FROM ${table} WHERE id = $1 LIMIT 1`,
      [input.id],
    );
    if (raced?.verificationStatus === input.decision) {
      return { vendorId: current.vendorId, duplicate: true as const };
    }
    throw new ComplianceReviewError("This compliance record changed during review. Refresh before retrying.");
  }

  const vendorUpdate = await tx.execute(
    `UPDATE vendors
     SET compliance_status = CASE
           WHEN EXISTS (
             SELECT 1 FROM vendor_licences licence
             WHERE licence.vendor_id = vendors.id
               AND licence.verification_status = 'verified'
               AND licence.suspended_at IS NULL
               AND licence.valid_from <= (NOW() AT TIME ZONE 'UTC')::date
               AND licence.valid_until >= (NOW() AT TIME ZONE 'UTC')::date
           ) AND EXISTS (
             SELECT 1 FROM pharmacists pharmacist
             WHERE pharmacist.vendor_id = vendors.id
               AND pharmacist.active = TRUE
               AND pharmacist.verification_status = 'verified'
               AND (pharmacist.valid_from IS NULL OR pharmacist.valid_from <= (NOW() AT TIME ZONE 'UTC')::date)
               AND (pharmacist.valid_until IS NULL OR pharmacist.valid_until >= (NOW() AT TIME ZONE 'UTC')::date)
           ) THEN 'verified'
           WHEN $1 = 'rejected' THEN 'rejected'
           ELSE 'pending'
         END,
         approval_status = CASE
           WHEN EXISTS (
             SELECT 1 FROM vendor_licences licence
             WHERE licence.vendor_id = vendors.id
               AND licence.verification_status = 'verified'
               AND licence.suspended_at IS NULL
               AND licence.valid_from <= (NOW() AT TIME ZONE 'UTC')::date
               AND licence.valid_until >= (NOW() AT TIME ZONE 'UTC')::date
           ) AND EXISTS (
             SELECT 1 FROM pharmacists pharmacist
             WHERE pharmacist.vendor_id = vendors.id
               AND pharmacist.active = TRUE
               AND pharmacist.verification_status = 'verified'
               AND (pharmacist.valid_from IS NULL OR pharmacist.valid_from <= (NOW() AT TIME ZONE 'UTC')::date)
               AND (pharmacist.valid_until IS NULL OR pharmacist.valid_until >= (NOW() AT TIME ZONE 'UTC')::date)
           ) THEN 'approved'
           WHEN $1 = 'rejected' THEN 'rejected'
           ELSE 'testing'
         END,
         updated_at = NOW()
     WHERE id = $2`,
    [input.decision, current.vendorId],
  );
  if (vendorUpdate.rowCount !== 1) {
    throw new Error("Compliance review evidence did not persist atomically");
  }

  await appendAuditEventInTransaction(tx, {
    vendorId: current.vendorId,
    actorProfileId: input.actorProfileId,
    action: `admin.${input.entity}.${input.decision}`,
    entityType: input.entity === "licence" ? "vendor_licence" : "pharmacist",
    entityId: input.id,
    before: { verificationStatus: current.verificationStatus },
    after: { decision: input.decision, reason: input.reason },
    requestId: input.requestId ?? "",
  });

  return { vendorId: current.vendorId, duplicate: false as const };
}

export async function reviewVendorCompliance(input: {
  db: ComplianceReviewDb;
  entity: ComplianceEntity;
  id: number;
  decision: ComplianceDecision;
  reason: string;
  actorProfileId: number;
  requestId?: string;
}) {
  if (isPgQueryable(input.db)) {
    return runInOptionalPgTransaction(input.db, (tx) =>
      reviewPgVendorComplianceInTransaction(tx, input),
    );
  }

  const db = assertD1Database(input.db);
  const table = input.entity === "licence" ? "vendor_licences" : "pharmacists";
  const current = await db.prepare(`SELECT id,vendor_id AS vendorId,
    verification_status AS verificationStatus FROM ${table} WHERE id=? LIMIT 1`)
    .bind(input.id).first<{ id: number; vendorId: number; verificationStatus: string }>();
  if (!current) throw new ComplianceReviewError("Compliance record was not found", 404);
  if (current.verificationStatus !== "pending") {
    if (current.verificationStatus === input.decision) {
      return { vendorId: current.vendorId, duplicate: true as const };
    }
    throw new ComplianceReviewError("This compliance record was already reviewed. Refresh before making another decision.");
  }

  const audit = await prepareAuditEventStatement({
    vendorId: current.vendorId,
    actorProfileId: input.actorProfileId,
    action: `admin.${input.entity}.${input.decision}`,
    entityType: input.entity === "licence" ? "vendor_licence" : "pharmacist",
    entityId: input.id,
    before: { verificationStatus: current.verificationStatus },
    after: { decision: input.decision, reason: input.reason },
    requestId: input.requestId ?? "",
  }, db, { whenPreviousStatementChanged: true });

  const updateRecord = input.entity === "licence"
    ? db.prepare(`UPDATE vendor_licences SET verification_status=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND vendor_id=? AND verification_status='pending'`)
      .bind(input.decision, input.id, current.vendorId)
    : db.prepare(`UPDATE pharmacists SET verification_status=?
        WHERE id=? AND vendor_id=? AND verification_status='pending'`)
      .bind(input.decision, input.id, current.vendorId);
  const results = await db.batch([
    updateRecord,
    audit,
    db.prepare(`UPDATE vendors SET
      compliance_status=CASE
        WHEN EXISTS(SELECT 1 FROM vendor_licences licence WHERE licence.vendor_id=vendors.id
          AND licence.verification_status='verified' AND licence.suspended_at IS NULL
          AND date(licence.valid_from)<=date('now') AND date(licence.valid_until)>=date('now'))
         AND EXISTS(SELECT 1 FROM pharmacists pharmacist WHERE pharmacist.vendor_id=vendors.id
          AND pharmacist.active=1 AND pharmacist.verification_status='verified'
          AND (pharmacist.valid_from IS NULL OR date(pharmacist.valid_from)<=date('now'))
          AND (pharmacist.valid_until IS NULL OR date(pharmacist.valid_until)>=date('now')))
        THEN 'verified' WHEN ?='rejected' THEN 'rejected' ELSE 'pending' END,
      approval_status=CASE
        WHEN EXISTS(SELECT 1 FROM vendor_licences licence WHERE licence.vendor_id=vendors.id
          AND licence.verification_status='verified' AND licence.suspended_at IS NULL
          AND date(licence.valid_from)<=date('now') AND date(licence.valid_until)>=date('now'))
         AND EXISTS(SELECT 1 FROM pharmacists pharmacist WHERE pharmacist.vendor_id=vendors.id
          AND pharmacist.active=1 AND pharmacist.verification_status='verified'
          AND (pharmacist.valid_from IS NULL OR date(pharmacist.valid_from)<=date('now'))
          AND (pharmacist.valid_until IS NULL OR date(pharmacist.valid_until)>=date('now')))
        THEN 'approved' WHEN ?='rejected' THEN 'rejected' ELSE 'testing' END,
      updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND changes()=1`)
      .bind(input.decision, input.decision, current.vendorId),
  ]);
  if (Number(results[0]?.meta.changes ?? 0) !== 1) {
    const raced = await db.prepare(`SELECT verification_status AS verificationStatus
      FROM ${table} WHERE id=? LIMIT 1`).bind(input.id).first<{ verificationStatus: string }>();
    if (raced?.verificationStatus === input.decision) return { vendorId: current.vendorId, duplicate: true as const };
    throw new ComplianceReviewError("This compliance record changed during review. Refresh before retrying.");
  }
  if (Number(results[1]?.meta.changes ?? 0) !== 1 || Number(results[2]?.meta.changes ?? 0) !== 1) {
    throw new Error("Compliance review evidence did not persist atomically");
  }
  return { vendorId: current.vendorId, duplicate: false as const };
}
