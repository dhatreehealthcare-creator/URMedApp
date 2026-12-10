/**
 * Read side of the Stock Alerts screen (screen 11). Lists are computed from the live inventory, so they
 * change as soon as stock does; reminders come from the existing vendor notification records.
 *
 * Available quantity is the same as the alert generator's: quantity minus reserved, counting only active,
 * non-quarantined, cold-chain-safe batches that have not expired. Zero stock means that is exactly 0.
 */
import type { DbClient } from "../db/client.ts";
import { daysUntil, nearExpiryEnd } from "./expiry-window.ts";
import { escapeLike } from "./vendor-orders-list.ts";

export type StockAlertsDb = D1Database | DbClient;
/** Batches without a branch belong to the default branch, so branch figures never overlap. */
export type StockScope = { vendorId: number; branchId: number | null; defaultBranchId: number };

export const EXPIRY_PERIODS = ["3m", "expired", "all"] as const;
export type ExpiryPeriod = typeof EXPIRY_PERIODS[number];
export type StockAlertsQuery = { period: ExpiryPeriod; search: string; batch: string; page: number; pageSize: number };

export class StockAlertsError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "StockAlertsError";
    this.status = status;
  }
}

export function parseStockAlertsQuery(parameters: URLSearchParams): StockAlertsQuery {
  const period = (parameters.get("period") || "3m") as ExpiryPeriod;
  if (!EXPIRY_PERIODS.includes(period)) throw new StockAlertsError("Choose a valid expiry period");
  const whole = (name: string, fallback: number, max: number) => {
    const value = Number(parameters.get(name) ?? fallback);
    return Number.isInteger(value) ? Math.min(max, Math.max(1, value)) : fallback;
  };
  return {
    period,
    search: (parameters.get("q") ?? "").trim().slice(0, 100),
    batch: (parameters.get("batch") ?? "").trim().slice(0, 80),
    page: whole("page", 1, 100_000),
    pageSize: Math.max(5, whole("pageSize", 10, 50)),
  };
}

const isPg = (db: StockAlertsDb): db is DbClient => "engine" in db && db.engine === "postgres";

async function all(db: StockAlertsDb, sql: string, binds: unknown[]): Promise<Record<string, unknown>[]> {
  if (isPg(db)) {
    let index = 0;
    return (await db.query<Record<string, unknown>>(sql.replace(/\?/g, () => `$${++index}`), binds)).rows;
  }
  return (await db.prepare(sql).bind(...binds).all<Record<string, unknown>>()).results;
}

const num = (value: unknown) => Number(value ?? 0);
const str = (value: unknown) => String(value ?? "");

function dialect(db: StockAlertsDb) {
  const pg = isPg(db);
  return {
    yes: pg ? "TRUE" : "1",
    expiry: pg ? "i.expiry_date" : "date(i.expiry_date)",
    day: pg ? "?::date" : "date(?)",
    text: (column: string) => (pg ? `${column}::text` : column),
    like: "LIKE ? ESCAPE '\\'",
  };
}

function branchOf(scope: StockScope, alias: string) {
  return `COALESCE(${alias}.branch_id, ${Math.trunc(scope.defaultBranchId)})`;
}
const branchFilter = (scope: StockScope, alias: string) => (scope.branchId === null ? "" : ` AND ${branchOf(scope, alias)} = ${Math.trunc(scope.branchId)}`);

/** Binds: today. */
function availableSql(db: StockAlertsDb, alias = "i") {
  const d = dialect(db);
  const expiry = d.expiry.replace("i.", `${alias}.`);
  return `CASE WHEN ${alias}.active = ${d.yes} AND ${alias}.quarantine_status = 'available'
    AND ${alias}.cold_chain_status IN ('not_applicable', 'within_range')
    AND ${alias}.expiry_date IS NOT NULL AND ${expiry} >= ${d.day} AND ${alias}.quantity > ${alias}.reserved_quantity
    THEN ${alias}.quantity - ${alias}.reserved_quantity ELSE 0 END`;
}

/** One row per product and branch that has nothing available. Binds: today, vendorId, today. */
function zeroStockSql(db: StockAlertsDb, scope: StockScope) {
  const d = dialect(db);
  return `SELECT i.product_id AS product_id, ${branchOf(scope, "i")} AS branch_id, SUM(${availableSql(db)}) AS available
    FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
    WHERE i.vendor_id = ? AND p.active = ${d.yes}${branchFilter(scope, "i")}
    GROUP BY i.product_id, ${branchOf(scope, "i")}
    HAVING SUM(${availableSql(db)}) = 0`;
}
const zeroBinds = (scope: StockScope, today: string) => [today, scope.vendorId, today];

export async function loadStockSummary(db: StockAlertsDb, scope: StockScope, today: string) {
  const d = dialect(db);
  const end = nearExpiryEnd(today);
  const [expiry, zero] = await Promise.all([
    all(db, `SELECT
        SUM(CASE WHEN ${d.expiry} >= ${d.day} AND ${d.expiry} <= ${d.day} THEN 1 ELSE 0 END) AS near_batches,
        SUM(CASE WHEN ${d.expiry} >= ${d.day} AND ${d.expiry} <= ${d.day} THEN i.quantity ELSE 0 END) AS near_units,
        SUM(CASE WHEN ${d.expiry} < ${d.day} THEN 1 ELSE 0 END) AS expired_batches,
        SUM(CASE WHEN ${d.expiry} < ${d.day} THEN i.quantity ELSE 0 END) AS expired_units
      FROM pharmacy_inventory i
      WHERE i.vendor_id = ? AND i.active = ${d.yes} AND i.quantity > 0 AND i.expiry_date IS NOT NULL${branchFilter(scope, "i")}`,
    [today, end, today, end, today, today, scope.vendorId]),
    all(db, `SELECT COUNT(*) AS count FROM (${zeroStockSql(db, scope)}) zero`, zeroBinds(scope, today)),
  ]);
  return {
    nearExpiryBatches: num(expiry[0]?.near_batches),
    expiredBatches: num(expiry[0]?.expired_batches),
    zeroStockProducts: num(zero[0]?.count),
    /** Units on hand in near-expiry and expired batches. */
    affectedUnits: num(expiry[0]?.near_units) + num(expiry[0]?.expired_units),
  };
}

const pageOf = (query: StockAlertsQuery, total: number) => ({ page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) });

function productSearch(db: StockAlertsDb, search: string) {
  if (!search) return { sql: "", binds: [] as unknown[] };
  const { like } = dialect(db);
  const value = `%${escapeLike(search.toLowerCase())}%`;
  return { sql: ` AND (LOWER(p.name) ${like} OR LOWER(COALESCE(p.trade_name, '')) ${like} OR LOWER(COALESCE(p.manufacturer, '')) ${like})`, binds: [value, value, value] as unknown[] };
}

export async function loadExpiryBatches(db: StockAlertsDb, scope: StockScope, today: string, query: StockAlertsQuery) {
  const d = dialect(db);
  const end = nearExpiryEnd(today);
  const window = query.period === "3m" ? { sql: ` AND ${d.expiry} >= ${d.day} AND ${d.expiry} <= ${d.day}`, binds: [today, end] }
    : query.period === "expired" ? { sql: ` AND ${d.expiry} < ${d.day}`, binds: [today] }
      : { sql: "", binds: [] as string[] };
  const search = productSearch(db, query.search);
  const batch = query.batch ? { sql: ` AND LOWER(i.batch_number) ${d.like}`, binds: [`%${escapeLike(query.batch.toLowerCase())}%`] } : { sql: "", binds: [] as string[] };
  const from = `FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
    LEFT JOIN manufacturers m ON m.id = p.manufacturer_id
    LEFT JOIN vendor_branches b ON b.id = ${branchOf(scope, "i")}
    WHERE i.vendor_id = ? AND i.active = ${d.yes} AND i.quantity > 0 AND i.expiry_date IS NOT NULL${branchFilter(scope, "i")}${window.sql}${search.sql}${batch.sql}`;
  const binds = [scope.vendorId, ...window.binds, ...search.binds, ...batch.binds];
  const [rows, count] = await Promise.all([
    all(db, `SELECT i.id AS id, i.product_id AS product_id, p.name AS name, p.trade_name AS trade_name,
        COALESCE(m.name, NULLIF(TRIM(p.manufacturer), ''), '') AS manufacturer, i.batch_number AS batch_number,
        ${d.text("i.expiry_date")} AS expiry_date, i.quantity AS quantity, i.reserved_quantity AS reserved, b.name AS branch,
        i.quarantine_status AS quarantine
      ${from} ORDER BY ${d.expiry}, i.id LIMIT ? OFFSET ?`, [...binds, query.pageSize, (query.page - 1) * query.pageSize]),
    all(db, `SELECT COUNT(*) AS count ${from}`, binds),
  ]);
  return {
    rows: rows.map((row) => {
      const expiryDate = str(row.expiry_date).slice(0, 10);
      const days = daysUntil(today, expiryDate);
      const expired = days < 0;
      return {
        inventoryId: num(row.id), productId: num(row.product_id), name: str(row.name), tradeName: str(row.trade_name), manufacturer: str(row.manufacturer),
        batchNumber: str(row.batch_number), expiryDate, daysRemaining: days, branch: str(row.branch),
        quantity: num(row.quantity), reservedQuantity: num(row.reserved),
        // Expired or held stock cannot be sold, so for those the number shown is what is still on the shelf.
        availableQuantity: expired || str(row.quarantine) !== "available" ? 0 : Math.max(0, num(row.quantity) - num(row.reserved)),
        status: expired ? "expired" as const : expiryDate <= end ? "expiring_soon" as const : "ok" as const,
      };
    }),
    pagination: pageOf(query, num(count[0]?.count)),
  };
}

export async function loadZeroStock(db: StockAlertsDb, scope: StockScope, today: string, query: StockAlertsQuery) {
  const d = dialect(db);
  const search = productSearch(db, query.search);
  const from = `FROM (${zeroStockSql(db, scope)}) zero JOIN products p ON p.id = zero.product_id
    LEFT JOIN manufacturers m ON m.id = p.manufacturer_id
    LEFT JOIN vendor_branches b ON b.id = zero.branch_id
    WHERE 1 = 1${search.sql}`;
  const binds = [...zeroBinds(scope, today), ...search.binds];
  const lastMovement = `(SELECT MAX(l.created_at) FROM stock_ledger l JOIN pharmacy_inventory x ON x.id = l.inventory_id
    WHERE x.vendor_id = ${Math.trunc(scope.vendorId)} AND x.product_id = zero.product_id AND ${branchOf(scope, "x")} = zero.branch_id)`;
  const [rows, count] = await Promise.all([
    all(db, `SELECT p.id AS product_id, p.name AS name, p.trade_name AS trade_name, p.legacy_id AS code,
        COALESCE(m.name, NULLIF(TRIM(p.manufacturer), ''), '') AS manufacturer, zero.branch_id AS branch_id, b.name AS branch,
        ${d.text(lastMovement)} AS last_movement
      ${from} ORDER BY LOWER(p.name), zero.branch_id LIMIT ? OFFSET ?`, [...binds, query.pageSize, (query.page - 1) * query.pageSize]),
    all(db, `SELECT COUNT(*) AS count ${from}`, binds),
  ]);
  return {
    rows: rows.map((row) => ({
      productId: num(row.product_id), branchId: num(row.branch_id), name: str(row.name), tradeName: str(row.trade_name), manufacturer: str(row.manufacturer),
      code: str(row.code), branch: str(row.branch), lastStockAt: row.last_movement ? str(row.last_movement) : null,
    })),
    pagination: pageOf(query, num(count[0]?.count)),
  };
}

export type ReminderItem = { id: number; version: number };

/**
 * Notifications that should pop up: not yet acknowledged or resolved, not snoozed, and still true
 * (the batch still has stock inside the window; the product still has nothing available).
 */
export async function loadReminders(db: StockAlertsDb, scope: StockScope, today: string, now: string) {
  const d = dialect(db);
  const pg = isPg(db);
  const active = `n.vendor_id = ? AND n.profile_id IS NULL AND (n.lifecycle_status IN ('unread', 'read')
    OR (n.lifecycle_status = 'snoozed' AND n.snoozed_until <= ${pg ? "?::timestamptz" : "?"}))`;
  const [near, zero] = await Promise.all([
    all(db, `SELECT n.id AS id, n.lifecycle_version AS version FROM notifications n
      JOIN pharmacy_inventory i ON i.id = n.reference_id AND i.vendor_id = n.vendor_id
      WHERE ${active} AND n.notification_type = 'inventory_near_expiry' AND i.active = ${d.yes} AND i.quantity > 0
        AND ${d.expiry} >= ${d.day} AND ${d.expiry} <= ${d.day}${branchFilter(scope, "i")}
      ORDER BY n.id LIMIT 100`, [scope.vendorId, now, today, nearExpiryEnd(today)]),
    all(db, `SELECT n.id AS id, n.lifecycle_version AS version FROM notifications n
      WHERE ${active} AND n.notification_type IN ('inventory_zero_stock', 'inventory_low_stock') AND n.reference_type = 'inventory_reorder_product'
        AND n.reference_id IN (SELECT zero.product_id FROM (${zeroStockSql(db, scope)}) zero)
      ORDER BY n.id LIMIT 100`, [scope.vendorId, now, ...zeroBinds(scope, today)]),
  ]);
  const items = (rows: Record<string, unknown>[]): ReminderItem[] => rows.map((row) => ({ id: num(row.id), version: num(row.version) }));
  return { nearExpiry: items(near), zeroStock: items(zero) };
}
