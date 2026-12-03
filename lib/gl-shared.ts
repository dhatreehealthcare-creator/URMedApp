import type { DbClient, DbTransaction } from "../db/client.ts";
import { isPgUniqueViolation } from "../db/pg-errors.ts";
import { sha256Hex } from "./signatures.ts";

export type GlReadDb = D1Database | DbClient | DbTransaction;

export function isPgDb(db: unknown): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && (db as { engine?: unknown }).engine === "postgres");
}

function isPgReadDb(db: GlReadDb): db is DbClient | DbTransaction {
  return isPgDb(db);
}

export function isPgTransaction(db: DbClient | DbTransaction): db is DbTransaction {
  return "isTransaction" in db && db.isTransaction === true;
}

export async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (isPgTransaction(db)) {
    return fn(db);
  }
  return db.transaction(fn);
}

export async function runInOptionalPgReadOnly<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (isPgTransaction(db)) {
    return fn(db);
  }
  return db.transaction(fn, { isolationLevel: "repeatable_read", readOnly: true });
}

export async function insertPgAccountingAudit(
  tx: DbTransaction,
  input: AccountingAuditInput,
): Promise<void> {
  await tx.execute(
    `
      INSERT INTO accounting_audit_log (
        entity_scope, vendor_id, actor_profile_id, action, target_table, target_id,
        before_json, after_json, reason, request_id
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)
    `,
    [
      input.entityScope,
      input.vendorId,
      input.actorProfileId,
      input.action,
      input.targetTable,
      typeof input.targetId === "number" ? input.targetId : Number(input.targetId) || 0,
      stableJsonString(input.before ?? {}),
      stableJsonString(input.after ?? {}),
      (input.reason ?? "").trim().slice(0, 500),
      (input.requestId ?? "").trim().slice(0, 120),
    ],
  );
}

export type GlEntityScope = "vendor" | "platform";

export class GlDomainError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 409, code = "gl_domain_error") {
    super(message);
    this.name = "GlDomainError";
    this.status = status;
    this.code = code;
  }
}

export function resolveGlScope(
  entityScope: unknown,
  vendorId?: unknown,
): { entityScope: GlEntityScope; vendorId: number | null } {
  const scope = String(entityScope ?? "").trim();
  if (scope === "vendor") {
    const parsed = Number(vendorId);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new GlDomainError("Vendor scope requires a valid vendorId", 400, "invalid_vendor_scope");
    }
    return { entityScope: "vendor", vendorId: parsed };
  }
  if (scope === "platform") {
    if (vendorId !== undefined && vendorId !== null && vendorId !== "") {
      throw new GlDomainError("Platform scope cannot specify a vendorId", 400, "invalid_platform_scope");
    }
    return { entityScope: "platform", vendorId: null };
  }
  throw new GlDomainError("Entity scope must be vendor or platform", 400, "invalid_entity_scope");
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortJsonValue(record[key]);
    }
    return sorted;
  }
  return value;
}

export function stableJsonString(value: unknown): string {
  if (value === undefined || value === null) return "{}";
  return JSON.stringify(sortJsonValue(value));
}

export async function buildRequestFingerprint(payload: unknown): Promise<string> {
  return sha256Hex(stableJsonString(payload));
}

export type AccountingAuditInput = {
  entityScope: GlEntityScope;
  vendorId: number | null;
  actorProfileId: number;
  action: string;
  targetTable: string;
  targetId: number | string;
  before?: unknown;
  after?: unknown;
  reason?: string;
  requestId?: string;
};

export function prepareAccountingAuditStatement(db: D1Database, input: AccountingAuditInput) {
  return db.prepare(`
    INSERT INTO accounting_audit_log (
      entity_scope, vendor_id, actor_profile_id, action, target_table, target_id,
      before_json, after_json, reason, request_id
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    input.entityScope,
    input.vendorId,
    input.actorProfileId,
    input.action,
    input.targetTable,
    typeof input.targetId === "number" ? input.targetId : Number(input.targetId) || 0,
    stableJsonString(input.before ?? {}),
    stableJsonString(input.after ?? {}),
    (input.reason ?? "").trim().slice(0, 500),
    (input.requestId ?? "").trim().slice(0, 120),
  );
}

export function isUniqueConstraintError(error: unknown): boolean {
  if (isPgUniqueViolation(error)) return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /UNIQUE constraint failed|constraint failed/i.test(message);
}

/**
 * Checks whether an optional Stage 2C schema column exists in `sqlite_master`
 * so legacy-mode minimal `:memory:` test fixtures remain backward compatible.
 */
export async function hasTableColumn(
  db: GlReadDb,
  tableName: string,
  columnName: string,
): Promise<boolean> {
  if (isPgReadDb(db)) {
    const row = await db
      .queryOne<{ found: number }>(
        `
          SELECT 1 AS "found"
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = $1
            AND column_name = $2
          LIMIT 1
        `,
        [tableName, columnName],
      )
      .catch(() => null);
    return Boolean(row?.found);
  }

  const row = await (db as D1Database).prepare(`
    SELECT sql
    FROM sqlite_master
    WHERE type = 'table' AND name = ?
    LIMIT 1
  `).bind(tableName).first<{ sql: string | null }>().catch(() => null);
  if (!row?.sql) return false;
  const escaped = columnName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:\`|\\"|\\b)${escaped}(?:\`|\\"|\\b)`, "i").test(row.sql);
}
