import type { DbClient, DbTransaction } from "../db/client.ts";
import { isPgUniqueViolation } from "../db/pg-errors.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";
import { allocateEntityId } from "./sequence.ts";

export class CategoryGovernanceError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "CategoryGovernanceError";
    this.status = status;
  }
}

export type CategoryGovernanceDb = D1Database | DbClient | DbTransaction;

export type SaveCategoryInput = {
  db: CategoryGovernanceDb;
  id?: number;
  name: string;
  status: "active" | "inactive";
  actorProfileId: number;
  requestId?: string;
};

const CATEGORY_NAME_LOCK_NAMESPACE = 1128354887; // 'CATG'

function isPgQueryable(db: CategoryGovernanceDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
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

async function savePgCategoryInTransaction(
  tx: DbTransaction,
  input: SaveCategoryInput,
): Promise<{ id: number; created: boolean }> {
  const requestedId = Number(input.id ?? 0);
  const normalizedName = input.name.trim().toLowerCase();
  await tx.execute(
    "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
    [CATEGORY_NAME_LOCK_NAMESPACE, normalizedName],
  );

  let id = requestedId;
  let before: { id: number; name: string; status: string } | null = null;

  if (requestedId) {
    before = await tx.queryOne<{ id: number; name: string; status: string }>(
      "SELECT id, name, status FROM categories WHERE id = $1 FOR UPDATE",
      [requestedId],
    );
    if (!before) {
      throw new CategoryGovernanceError("Category was not found", 404);
    }
    try {
      const updated = await tx.queryOne<{ id: number }>(
        `
          UPDATE categories
          SET name = $1, status = $2
          WHERE id = $3
            AND NOT EXISTS (
              SELECT 1 FROM categories candidate
              WHERE candidate.id <> $3
                AND LOWER(BTRIM(candidate.name)) = LOWER(BTRIM($1))
            )
          RETURNING id
        `,
        [input.name, input.status, id],
      );
      if (!updated) {
        throw new CategoryGovernanceError("Another category already uses this name");
      }
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new CategoryGovernanceError("Another category already uses this name");
      }
      throw error;
    }
  } else {
    try {
      const inserted = await tx.queryOne<{ id: number }>(
        `
          INSERT INTO categories (name, status)
          SELECT $1, $2
          WHERE NOT EXISTS (
            SELECT 1 FROM categories candidate
            WHERE LOWER(BTRIM(candidate.name)) = LOWER(BTRIM($1))
          )
          RETURNING id
        `,
        [input.name, input.status],
      );
      if (!inserted || !Number.isSafeInteger(inserted.id) || inserted.id < 1) {
        throw new CategoryGovernanceError("Another category already uses this name");
      }
      id = inserted.id;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new CategoryGovernanceError("Another category already uses this name");
      }
      throw error;
    }
  }

  await appendAuditEventInTransaction(tx, {
    actorProfileId: input.actorProfileId,
    action: requestedId ? "category.updated" : "category.created",
    entityType: "category",
    entityId: id,
    before,
    after: { name: input.name, status: input.status },
    requestId: input.requestId ?? "",
  });

  return { id, created: !requestedId };
}

export async function saveProductCategory(input: SaveCategoryInput) {
  if (isPgQueryable(input.db)) {
    return runInOptionalPgTransaction(input.db, (tx) => savePgCategoryInTransaction(tx, input));
  }

  const d1 = input.db as D1Database;
  const requestedId = Number(input.id ?? 0);
  let id = requestedId;
  let before: { id: number; name: string; status: string } | null = null;
  if (requestedId) {
    before = await d1.prepare("SELECT id,name,status FROM categories WHERE id=?")
      .bind(requestedId).first<{ id: number; name: string; status: string }>();
    if (!before) throw new CategoryGovernanceError("Category was not found", 404);
  } else {
    const duplicate = await d1.prepare(
      "SELECT id FROM categories WHERE lower(trim(name))=lower(trim(?)) LIMIT 1",
    ).bind(input.name).first<{ id: number }>();
    if (duplicate) throw new CategoryGovernanceError("Another category already uses this name");
    id = await allocateEntityId(d1, "categories");
    if (!Number.isInteger(id) || id < 1) throw new CategoryGovernanceError("Category identifier could not be allocated");
  }
  const mutation = requestedId
    ? d1.prepare(`UPDATE categories SET name=?,status=? WHERE id=? AND NOT EXISTS
        (SELECT 1 FROM categories candidate WHERE candidate.id<>? AND lower(trim(candidate.name))=lower(trim(?)))`)
      .bind(input.name, input.status, id, id, input.name)
    : d1.prepare(`INSERT INTO categories (id,name,status) SELECT ?,?,? WHERE NOT EXISTS
        (SELECT 1 FROM categories candidate WHERE lower(trim(candidate.name))=lower(trim(?)))`)
      .bind(id, input.name, input.status, input.name);
  const audit = await prepareAuditEventStatement({
    actorProfileId: input.actorProfileId,
    action: requestedId ? "category.updated" : "category.created",
    entityType: "category",
    entityId: id,
    before,
    after: { name: input.name, status: input.status },
    requestId: input.requestId ?? "",
  }, d1, { whenPreviousStatementChanged: true });
  let results: D1Result<unknown>[];
  try {
    results = await d1.batch([mutation, audit]);
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(error instanceof Error ? error.message : "")) {
      throw new CategoryGovernanceError("Another category already uses this name");
    }
    throw error;
  }
  if (!Number(results[0]?.meta.changes ?? 0)) {
    throw new CategoryGovernanceError("Another category already uses this name");
  }
  if (Number(results[1]?.meta.changes ?? 0) !== 1) {
    throw new CategoryGovernanceError("Category audit evidence could not be recorded", 500);
  }
  return { id, created: !requestedId };
}
