import type { DbClient, DbTransaction } from "../db/client.ts";
import { isPgUniqueViolation } from "../db/pg-errors.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";
import { allocateEntityId } from "./sequence.ts";

/**
 * "Product categories" as pharmacies see them: Tablet, Capsule, Syrup and so on,
 * stored in `dosage_forms`. Products point to a category by ID, so renaming keeps
 * every link. Nothing is ever deleted; an inactive category cannot be chosen for
 * new or edited products.
 * (The separate `categories` table is an internal grouping, handled by category-governance.ts.)
 */
export class ProductCategoryError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "ProductCategoryError";
    this.status = status;
  }
}

type Database = D1Database | DbClient;
type Status = "active" | "inactive";
type Record_ = { id: number; name: string; status: string };
export const CATEGORY_NAME_LIMIT = 60;
const LOCK_NAMESPACE = 1145456205; // 'DFRM'
const DUPLICATE = "Another category already uses this name";

const isPg = (db: Database): db is DbClient => "engine" in db && db.engine === "postgres";

export function cleanCategoryName(value: unknown) {
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new ProductCategoryError("Enter a category name", 400);
  if (name.length > CATEGORY_NAME_LIMIT) throw new ProductCategoryError(`Category name can be at most ${CATEGORY_NAME_LIMIT} characters`, 400);
  if (!/[\p{L}\p{N}]/u.test(name)) throw new ProductCategoryError("Category name needs letters or numbers", 400);
  return name;
}

export function cleanCategoryStatus(value: unknown): Status {
  if (value !== "active" && value !== "inactive") throw new ProductCategoryError("Status must be active or inactive", 400);
  return value;
}

export async function listProductCategories(db: Database, url: URL) {
  const query = String(url.searchParams.get("q") ?? "").trim().slice(0, CATEGORY_NAME_LIMIT);
  const status = url.searchParams.get("status") || "all";
  if (!["all", "active", "inactive"].includes(status)) throw new ProductCategoryError("Status must be all, active or inactive", 400);
  const page = Number(url.searchParams.get("page") || 1);
  const pageSize = Number(url.searchParams.get("pageSize") || 25);
  if (!Number.isInteger(page) || page < 1 || page > 10_000 || !Number.isInteger(pageSize) || pageSize < 5 || pageSize > 100) {
    throw new ProductCategoryError("The page requested is not valid", 400);
  }
  const pattern = `%${query.toLowerCase().replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
  const where = "(? = '' OR lower(form.name) LIKE ? ESCAPE '\\') AND (? = 'all' OR form.status = ?)";
  const binds = [query, pattern, status, status];
  const select = `SELECT form.id AS id, form.name AS name, form.status AS status,
      (SELECT COUNT(*) FROM products product WHERE product.dosage_form_id = form.id) AS products
    FROM dosage_forms form WHERE ${where} ORDER BY form.sort_order, form.id LIMIT ? OFFSET ?`;
  const count = `SELECT COUNT(*) AS total FROM dosage_forms form WHERE ${where}`;
  let rows: Array<Record<string, unknown>>;
  let total: number;
  if (isPg(db)) {
    const numbered = (sql: string) => {
      let index = 0;
      return sql.replace(/\?/g, () => `$${++index}`).replace("$1 = ''", "$1::text = ''").replace("$3 = 'all'", "$3::text = 'all'");
    };
    rows = (await db.query<Record<string, unknown>>(numbered(select), [...binds, pageSize, (page - 1) * pageSize])).rows;
    total = Number((await db.queryOne<{ total: string }>(numbered(count), binds))?.total ?? 0);
  } else {
    rows = (await db.prepare(select).bind(...binds, pageSize, (page - 1) * pageSize).all<Record<string, unknown>>()).results;
    total = Number((await db.prepare(count).bind(...binds).first<{ total: number }>())?.total ?? 0);
  }
  return {
    categories: rows.map((row) => ({ id: Number(row.id), name: String(row.name), status: String(row.status), productCount: Number(row.products) })),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}

type SaveInput = { db: Database; actorProfileId: number; requestId?: string }
  & ({ id?: undefined; name: string; status?: Status } | { id: number; name?: string; status?: Status });

const slugFor = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

function auditFor(input: SaveInput, id: number, before: Record_ | null, after: { name: string; status: string }) {
  return {
    actorProfileId: input.actorProfileId,
    action: before ? "product_category.updated" : "product_category.created",
    entityType: "dosage_form",
    entityId: id,
    before: before ? { name: before.name, status: before.status } : null,
    after,
    requestId: input.requestId ?? "",
  };
}

async function savePg(tx: DbTransaction, input: SaveInput) {
  // One writer at a time, so two requests cannot create the same name or take the same position.
  await tx.execute("SELECT pg_advisory_xact_lock($1, 0)", [LOCK_NAMESPACE]);
  const before = input.id ? await tx.queryOne<Record_>("SELECT id, name, status FROM dosage_forms WHERE id = $1 FOR UPDATE", [input.id]) : null;
  if (input.id && !before) throw new ProductCategoryError("Category was not found", 404);
  const name = input.name ?? before!.name;
  const status = input.status ?? before?.status ?? "active";
  const clash = await tx.queryOne("SELECT id FROM dosage_forms WHERE lower(btrim(name)) = lower($1) AND id <> $2", [name, input.id ?? 0]);
  if (clash) throw new ProductCategoryError(DUPLICATE);
  let id = Number(input.id ?? 0);
  try {
    if (before) {
      await tx.execute("UPDATE dosage_forms SET name = $1, status = $2, updated_at = NOW() WHERE id = $3", [name, status, id]);
    } else {
      const next = await tx.queryOne<{ id: string; position: string }>(
        "SELECT COALESCE(MAX(id), 0) + 1 AS id, COALESCE(MAX(sort_order), 0) + 10 AS position FROM dosage_forms",
      );
      id = Number(next!.id);
      const slug = slugFor(name);
      const taken = !slug || await tx.queryOne("SELECT id FROM dosage_forms WHERE slug = $1", [slug]);
      await tx.execute(
        "INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES ($1, $2, $3, $4, $5, $6)",
        [id, `DF${id}`, taken ? `category-${id}` : slug, name, status, Number(next!.position)],
      );
    }
  } catch (error) {
    if (isPgUniqueViolation(error)) throw new ProductCategoryError(DUPLICATE);
    throw error;
  }
  await appendAuditEventInTransaction(tx, auditFor(input, id, before ?? null, { name, status }));
  return { id, name, status, created: !before };
}

export async function saveProductCategoryForm(input: SaveInput) {
  const { db } = input;
  if (isPg(db)) return db.transaction((tx) => savePg(tx, input));

  const before = input.id ? await db.prepare("SELECT id,name,status FROM dosage_forms WHERE id=?").bind(input.id).first<Record_>() : null;
  if (input.id && !before) throw new ProductCategoryError("Category was not found", 404);
  const name = input.name ?? before!.name;
  const status = input.status ?? before?.status ?? "active";
  const clash = await db.prepare("SELECT id FROM dosage_forms WHERE lower(trim(name))=lower(?) AND id<>?").bind(name, input.id ?? 0).first();
  if (clash) throw new ProductCategoryError(DUPLICATE);
  const id = before ? Number(input.id) : await allocateEntityId(db, "dosage_forms");
  let mutation: D1PreparedStatement;
  if (before) {
    mutation = db.prepare(`UPDATE dosage_forms SET name=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND NOT EXISTS
      (SELECT 1 FROM dosage_forms other WHERE other.id<>? AND lower(trim(other.name))=lower(?))`).bind(name, status, id, id, name);
  } else {
    const slug = slugFor(name);
    const taken = !slug || await db.prepare("SELECT id FROM dosage_forms WHERE slug=?").bind(slug).first();
    mutation = db.prepare(`INSERT INTO dosage_forms (id,code,slug,name,status,sort_order)
      SELECT ?,?,?,?,?,(SELECT COALESCE(MAX(sort_order),0)+10 FROM dosage_forms)
      WHERE NOT EXISTS (SELECT 1 FROM dosage_forms other WHERE lower(trim(other.name))=lower(?))`)
      .bind(id, `DF${id}`, taken ? `category-${id}` : slug, name, status, name);
  }
  const audit = await prepareAuditEventStatement(auditFor(input, id, before ?? null, { name, status }), db, { whenPreviousStatementChanged: true });
  let results: D1Result<unknown>[];
  try {
    results = await db.batch([mutation, audit]);
  } catch (error) {
    if (/UNIQUE constraint failed/i.test(error instanceof Error ? error.message : "")) throw new ProductCategoryError(DUPLICATE);
    throw error;
  }
  if (!Number(results[0]?.meta.changes ?? 0)) throw new ProductCategoryError(DUPLICATE);
  if (Number(results[1]?.meta.changes ?? 0) !== 1) throw new ProductCategoryError("The change could not be recorded in the audit log", 500);
  return { id, name, status, created: !before };
}
