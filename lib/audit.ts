import type { DbClient, DbTransaction } from "../db/client.ts";
import { getD1 } from "../db/d1.ts";
import { withDomainDb } from "../db/runtime.ts";
import { sha256Hex } from "./signatures.ts";

export type AuditInput = {
  vendorId?: number | null;
  actorProfileId?: number | null;
  action: string;
  entityType: string;
  entityId: string | number;
  before?: unknown;
  after?: unknown;
  reason?: string;
  requestId?: string;
};

function stableJson(value: unknown): string {
  if (value === undefined || value === null) return "";
  return JSON.stringify(value, Object.keys(value as Record<string, unknown>).sort());
}

async function computeAuditRecord(input: AuditInput, previousHash: string) {
  const vendorId = input.vendorId ?? null;
  const createdAt = new Date().toISOString();
  const beforeJson = stableJson(input.before);
  const afterJson = stableJson(input.after);
  const reason = input.reason ?? "";
  const requestId = input.requestId ?? "";
  const eventHash = await sha256Hex(JSON.stringify({
    vendorId,
    actorProfileId: input.actorProfileId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: String(input.entityId),
    beforeJson,
    afterJson,
    reason,
    requestId,
    previousHash,
    createdAt,
  }));
  return {
    vendorId,
    actorProfileId: input.actorProfileId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: String(input.entityId),
    beforeJson,
    afterJson,
    reason,
    requestId,
    previousHash,
    eventHash,
    createdAt,
  };
}

function isPgDbClientOrTx(value: unknown): value is DbClient | DbTransaction {
  return Boolean(
    value
    && typeof value === "object"
    && "engine" in value
    && (value as { engine?: unknown }).engine === "postgres",
  );
}

async function buildD1AuditEventStatement(
  input: AuditInput,
  database?: D1Database,
  options?: { whenPreviousStatementChanged?: boolean },
) {
  const db = database ?? getD1();
  const vendorId = input.vendorId ?? null;
  const previous = await db.prepare(`
    SELECT event_hash AS eventHash FROM audit_events
    WHERE (vendor_id = ? OR (vendor_id IS NULL AND ? IS NULL))
    ORDER BY id DESC LIMIT 1
  `).bind(vendorId, vendorId).first<{ eventHash: string }>();
  const record = await computeAuditRecord(input, previous?.eventHash ?? "");
  const statement = db.prepare(`
    INSERT INTO audit_events (vendor_id, actor_profile_id, action, entity_type, entity_id,
      before_json, after_json, reason, request_id, previous_event_hash, event_hash, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    ${options?.whenPreviousStatementChanged ? "WHERE changes() = 1" : ""}
  `).bind(
    record.vendorId,
    record.actorProfileId,
    record.action,
    record.entityType,
    record.entityId,
    record.beforeJson,
    record.afterJson,
    record.reason,
    record.requestId,
    record.previousHash,
    record.eventHash,
    record.createdAt,
  );
  return { statement, eventHash: record.eventHash };
}

export async function prepareAuditEventStatement(
  input: AuditInput,
  database?: D1Database,
  options?: { whenPreviousStatementChanged?: boolean },
) {
  return (await buildD1AuditEventStatement(input, database, options)).statement;
}

/**
 * Appends a tamper-evident hash-chained audit event inside an active PostgreSQL
 * `DbTransaction`, acquiring the collision-free tenant/platform advisory lock (`PG-OD-09`)
 * before reading the previous chain tail and returning the inserted row ID via
 * `INSERT ... RETURNING id`.
 */
export async function appendAuditEventInTransaction(
  tx: DbTransaction,
  input: AuditInput,
): Promise<{ id: number; eventHash: string }> {
  const vendorId = input.vendorId ?? null;
  await tx.acquireAuditChainLock(vendorId);

  const previous = await tx.queryOne<{ eventHash: string }>(
    `SELECT event_hash AS "eventHash"
     FROM audit_events
     WHERE vendor_id IS NOT DISTINCT FROM $1
     ORDER BY id DESC
     LIMIT 1`,
    [vendorId],
  );
  const record = await computeAuditRecord(input, previous?.eventHash ?? "");
  const inserted = await tx.queryOne<{ id: number }>(
    `INSERT INTO audit_events (
       vendor_id, actor_profile_id, action, entity_type, entity_id,
       before_json, after_json, reason, request_id, previous_event_hash, event_hash, created_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id`,
    [
      record.vendorId,
      record.actorProfileId,
      record.action,
      record.entityType,
      record.entityId,
      record.beforeJson,
      record.afterJson,
      record.reason,
      record.requestId,
      record.previousHash,
      record.eventHash,
      record.createdAt,
    ],
  );
  if (!inserted || !Number.isSafeInteger(inserted.id) || inserted.id < 1) {
    throw new Error("PostgreSQL audit event could not be recorded");
  }
  return { id: inserted.id, eventHash: record.eventHash };
}

export async function appendAuditEvent(
  input: AuditInput,
  database?: D1Database | DbClient | DbTransaction,
): Promise<string> {
  if (!database) {
    return withDomainDb((db) => appendAuditEvent(input, db));
  }
  if (isPgDbClientOrTx(database)) {
    if (database.isTransaction) {
      return (await appendAuditEventInTransaction(database, input)).eventHash;
    }
    return (await database.transaction((tx) => appendAuditEventInTransaction(tx, input))).eventHash;
  }
  const { statement, eventHash } = await buildD1AuditEventStatement(input, database);
  await statement.run();
  return eventHash;
}
