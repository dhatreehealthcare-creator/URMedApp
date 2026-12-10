/**
 * Vendor sales reporting (screen 10).
 *
 * Recognition follows the existing admin sales report (lib/admin-reporting.ts):
 *   - online sale  : order_status = 'completed' with a tax invoice, dated by the invoice
 *   - offline sale : counter sale with a 'completed' event and a tax invoice, dated by that event
 *   - returns      : completed post-delivery returns of those sales, subtracted on the return date
 * Sales amounts are item line totals (after discount, including GST, excluding delivery fees).
 * All dates are Indian Standard Time. Everything is aggregated in the database.
 */
import type { DbClient } from "../db/client.ts";
import { escapeLike, validIsoDate } from "./vendor-orders-list.ts";

export type SalesDb = D1Database | DbClient;
export type SalesScope = { vendorId: number; branchId: number | null; defaultBranchId: number };
export type SalesPeriod = { from: string; to: string; days: number };

export const SALES_PAYMENT_MODES = ["cash", "upi", "card", "credit"] as const;
export const OFFLINE_STATUSES = ["completed", "partially_returned", "returned"] as const;
export const ONLINE_PAYMENT_STATUSES = ["pending", "paid", "partially_refunded", "refunded", "failed"] as const;
export const ONLINE_ORDER_STATUSES = ["placed", "confirmed", "accepted", "processing", "out_for_delivery", "delivered", "completed", "cancelled"] as const;
export const MAX_RANGE_DAYS = 366;
export const MAX_EXPORT_ROWS = 5000;

export class SalesReportError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "SalesReportError";
    this.status = status;
  }
}

const DAY = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

export function parseSalesPeriod(parameters: URLSearchParams, today: string): SalesPeriod {
  const from = parameters.get("from") || addDays(today, -6);
  const to = parameters.get("to") || today;
  if (!validIsoDate(from) || !validIsoDate(to)) throw new SalesReportError("Report dates must be valid YYYY-MM-DD dates");
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;
  if (days < 1) throw new SalesReportError("The start date must not be after the end date");
  if (days > MAX_RANGE_DAYS) throw new SalesReportError(`Choose a range of ${MAX_RANGE_DAYS} days or less`);
  return { from, to, days };
}

/** The equally long period immediately before. */
export function previousPeriod(period: SalesPeriod): SalesPeriod {
  const to = addDays(period.from, -1);
  return { from: addDays(to, 1 - period.days), to, days: period.days };
}

/** Percentage change, or null when there is nothing meaningful to compare with. */
export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

const isPg = (db: SalesDb): db is DbClient => "engine" in db && db.engine === "postgres";

async function all(db: SalesDb, sql: string, binds: unknown[]): Promise<Record<string, unknown>[]> {
  if (isPg(db)) {
    let index = 0;
    return (await db.query<Record<string, unknown>>(sql.replace(/\?/g, () => `$${++index}`), binds)).rows;
  }
  return (await db.prepare(sql).bind(...binds).all<Record<string, unknown>>()).results;
}

const istDay = (db: SalesDb, column: string) => (isPg(db)
  ? `to_char(${column} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`
  : `date(datetime(${column}, '+330 minutes'))`);

const num = (value: unknown) => Number(value ?? 0);
const str = (value: unknown) => String(value ?? "");

/** Item-level sales and returns of one pharmacy. Binds: vendorId three times. */
function activity(db: SalesDb) {
  const customer = (alias: string) => `CASE WHEN ${alias}.customer_profile_id IS NOT NULL THEN 'id:' || ${alias}.customer_profile_id
    WHEN COALESCE(${alias}.customer_phone, '') <> '' THEN 'ph:' || ${alias}.customer_phone END`;
  return `WITH activity AS (
    SELECT 'online' AS channel, 'online:' || o.id AS sale_key, ${istDay(db, "invoice.issued_at")} AS day, o.branch_id AS branch_id,
      item.product_id AS product_id, item.quantity AS sold_qty, 0 AS returned_qty, item.line_total_paise AS sold_paise,
      0 AS returned_paise, ${customer("o")} AS customer_key
    FROM orders o JOIN order_items item ON item.order_id = o.id
    JOIN tax_invoices invoice ON invoice.source_type = 'online_order' AND invoice.source_id = o.id AND invoice.vendor_id = o.vendor_id
    WHERE o.vendor_id = ? AND o.order_status = 'completed'
    UNION ALL
    SELECT 'offline', 'offline:' || sale.id, ${istDay(db, "event.created_at")}, sale.branch_id,
      item.product_id, item.quantity, 0, item.line_total_paise, 0, ${customer("sale")}
    FROM offline_sales sale
    JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
    JOIN offline_sale_items item ON item.offline_sale_id = sale.id
    WHERE sale.vendor_id = ? AND EXISTS (SELECT 1 FROM tax_invoices invoice
      WHERE invoice.source_type = 'offline_sale' AND invoice.source_id = sale.id AND invoice.vendor_id = sale.vendor_id)
    UNION ALL
    SELECT r.source_type, '', ${istDay(db, "r.created_at")},
      CASE WHEN r.source_type = 'online' THEN (SELECT o.branch_id FROM orders o WHERE o.id = r.source_id)
        ELSE (SELECT s.branch_id FROM offline_sales s WHERE s.id = r.source_id) END,
      inventory.product_id, 0, ri.quantity, 0, ri.amount_paise, NULL
    FROM sales_returns r JOIN sales_return_items ri ON ri.sales_return_id = r.id
    JOIN pharmacy_inventory inventory ON inventory.id = ri.inventory_id
    WHERE r.vendor_id = ? AND r.status = 'completed' AND r.return_category = 'post_delivery_return'
      AND r.source_type IN ('online', 'offline')
      AND EXISTS (SELECT 1 FROM tax_invoices invoice
        WHERE invoice.source_type = CASE r.source_type WHEN 'online' THEN 'online_order' ELSE 'offline_sale' END
          AND invoice.source_id = r.source_id AND invoice.vendor_id = r.vendor_id)
      AND (r.source_type = 'offline' OR EXISTS (SELECT 1 FROM orders o WHERE o.id = r.source_id AND o.order_status = 'completed'))
  )`;
}

/** Rows without a branch belong to the default branch, so branch figures never overlap. */
function branchClause(scope: SalesScope, column: string) {
  return scope.branchId === null
    ? { sql: "", binds: [] as unknown[] }
    : { sql: ` AND COALESCE(${column}, ${Math.trunc(scope.defaultBranchId)}) = ?`, binds: [scope.branchId] as unknown[] };
}

async function totals(db: SalesDb, scope: SalesScope, period: SalesPeriod) {
  const branch = branchClause(scope, "branch_id");
  const where = `FROM activity WHERE day >= ? AND day <= ?${branch.sql}`;
  const binds = [scope.vendorId, scope.vendorId, scope.vendorId, period.from, period.to, ...branch.binds];
  const [channels, customers] = await Promise.all([
    all(db, `${activity(db)} SELECT channel, SUM(sold_paise) AS sold, SUM(returned_paise) AS returned,
      SUM(sold_qty) - SUM(returned_qty) AS items, COUNT(DISTINCT NULLIF(sale_key, '')) AS sales ${where} GROUP BY channel`, binds),
    all(db, `${activity(db)} SELECT COUNT(DISTINCT customer_key) AS customers ${where} AND sale_key <> ''`, binds),
  ]);
  const of = (channel: string) => channels.find((row) => row.channel === channel);
  const net = (channel: string) => num(of(channel)?.sold) - num(of(channel)?.returned);
  return {
    totalPaise: net("online") + net("offline"),
    offlinePaise: net("offline"),
    onlinePaise: net("online"),
    grossPaise: channels.reduce((sum, row) => sum + num(row.sold), 0),
    returnedPaise: channels.reduce((sum, row) => sum + num(row.returned), 0),
    orders: channels.reduce((sum, row) => sum + num(row.sales), 0),
    items: channels.reduce((sum, row) => sum + num(row.items), 0),
    customers: num(customers[0]?.customers),
  };
}

export type TrendPoint = { from: string; to: string; offlinePaise: number; onlinePaise: number };

/** Daily up to a month, weekly up to four months, monthly beyond. Empty days are real zeros. */
export function buildTrend(period: SalesPeriod, rows: Array<{ day: string; channel: string; amount: number }>) {
  const interval: "day" | "week" | "month" = period.days <= 31 ? "day" : period.days <= 124 ? "week" : "month";
  const points: TrendPoint[] = [];
  for (let day = period.from; day <= period.to; day = addDays(day, 1)) {
    const last = points.at(-1);
    const startsNew = !last
      || interval === "day"
      || (interval === "week" && day >= addDays(last.from, 7))
      || (interval === "month" && day.slice(0, 7) !== last.from.slice(0, 7));
    if (startsNew) points.push({ from: day, to: day, offlinePaise: 0, onlinePaise: 0 });
    else last.to = day;
  }
  for (const row of rows) {
    const point = points.find((item) => row.day >= item.from && row.day <= item.to);
    if (!point) continue;
    if (row.channel === "online") point.onlinePaise += row.amount;
    else point.offlinePaise += row.amount;
  }
  return { interval, points };
}

/** Largest five categories; the rest are combined. Shares are of net sales amount. */
export function categoryShares(rows: Array<{ name: string; amountPaise: number }>) {
  const positive = rows.filter((row) => row.amountPaise > 0).sort((a, b) => b.amountPaise - a.amountPaise);
  const shown = positive.length > 6 ? [...positive.slice(0, 5), { name: "Others", amountPaise: positive.slice(5).reduce((sum, row) => sum + row.amountPaise, 0) }] : positive;
  const total = shown.reduce((sum, row) => sum + row.amountPaise, 0);
  return shown.map((row) => ({ ...row, percent: total ? Math.round((row.amountPaise / total) * 1000) / 10 : 0 }));
}

export async function loadSalesOverview(db: SalesDb, scope: SalesScope, period: SalesPeriod) {
  const branch = branchClause(scope, "a.branch_id");
  const where = `a.day >= ? AND a.day <= ?${branch.sql}`;
  const binds = [scope.vendorId, scope.vendorId, scope.vendorId, period.from, period.to, ...branch.binds];
  const offlineBranch = branchClause(scope, "sale.branch_id");
  const onlineBranch = branchClause(scope, "o.branch_id");
  const [current, previous, trend, categories, top, recent] = await Promise.all([
    totals(db, scope, period),
    totals(db, scope, previousPeriod(period)),
    all(db, `${activity(db)} SELECT a.day AS day, a.channel AS channel, SUM(a.sold_paise) - SUM(a.returned_paise) AS amount
      FROM activity a WHERE ${where} GROUP BY a.day, a.channel`, binds),
    all(db, `${activity(db)} SELECT COALESCE(c.name, 'Uncategorised') AS name, SUM(a.sold_paise) - SUM(a.returned_paise) AS amount
      FROM activity a JOIN products p ON p.id = a.product_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${where} GROUP BY COALESCE(c.name, 'Uncategorised')`, binds),
    all(db, `${activity(db)} SELECT p.id AS product_id, p.name AS name, p.trade_name AS trade_name,
        COALESCE(m.name, NULLIF(TRIM(p.manufacturer), ''), '') AS manufacturer,
        SUM(a.sold_qty) - SUM(a.returned_qty) AS quantity, SUM(a.sold_paise) - SUM(a.returned_paise) AS amount
      FROM activity a JOIN products p ON p.id = a.product_id LEFT JOIN manufacturers m ON m.id = p.manufacturer_id
      WHERE ${where} GROUP BY p.id, p.name, p.trade_name, m.name, p.manufacturer
      HAVING SUM(a.sold_qty) - SUM(a.returned_qty) > 0
      ORDER BY quantity DESC, amount DESC, p.id LIMIT 5`, binds),
    all(db, `SELECT * FROM (
        SELECT 'offline' AS channel, sale.id AS id, sale.sale_number AS number, sale.customer_name AS customer,
          event.created_at AS sold_at, sale.total_paise AS total
        FROM offline_sales sale JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
        WHERE sale.vendor_id = ? AND ${istDay(db, "event.created_at")} >= ? AND ${istDay(db, "event.created_at")} <= ?${offlineBranch.sql}
          AND EXISTS (SELECT 1 FROM tax_invoices invoice WHERE invoice.source_type = 'offline_sale' AND invoice.source_id = sale.id AND invoice.vendor_id = sale.vendor_id)
        UNION ALL
        SELECT 'online', o.id, o.order_number, o.customer_name, invoice.issued_at, o.total_paise
        FROM orders o JOIN tax_invoices invoice ON invoice.source_type = 'online_order' AND invoice.source_id = o.id AND invoice.vendor_id = o.vendor_id
        WHERE o.vendor_id = ? AND o.order_status = 'completed' AND ${istDay(db, "invoice.issued_at")} >= ? AND ${istDay(db, "invoice.issued_at")} <= ?${onlineBranch.sql}
      ) recent ORDER BY sold_at DESC, id DESC LIMIT 5`,
      [scope.vendorId, period.from, period.to, ...offlineBranch.binds, scope.vendorId, period.from, period.to, ...onlineBranch.binds]),
  ]);
  const compare = (key: "totalPaise" | "offlinePaise" | "onlinePaise" | "orders" | "items" | "customers") => percentChange(current[key], previous[key]);
  return {
    period,
    previous: previousPeriod(period),
    totals: current,
    change: { totalPaise: compare("totalPaise"), offlinePaise: compare("offlinePaise"), onlinePaise: compare("onlinePaise"), orders: compare("orders"), items: compare("items"), customers: compare("customers") },
    trend: buildTrend(period, trend.map((row) => ({ day: str(row.day), channel: str(row.channel), amount: num(row.amount) }))),
    categories: categoryShares(categories.map((row) => ({ name: str(row.name), amountPaise: num(row.amount) }))),
    topMedicines: top.map((row) => ({ productId: num(row.product_id), name: str(row.name), tradeName: str(row.trade_name), manufacturer: str(row.manufacturer), quantity: num(row.quantity), amountPaise: num(row.amount) })),
    recent: recent.map((row) => ({ channel: str(row.channel) as "online" | "offline", id: num(row.id), number: str(row.number), customer: str(row.customer), soldAt: str(row.sold_at), totalPaise: num(row.total) })),
  };
}

export type SalesListQuery = { search: string; payment: string; status: string; page: number; pageSize: number };

export function parseSalesListQuery(parameters: URLSearchParams, view: "offline" | "online"): SalesListQuery {
  const pick = (name: string, allowed: readonly string[]) => {
    const value = parameters.get(name) ?? "";
    if (!value || value === "all") return "";
    if (!allowed.includes(value)) throw new SalesReportError("A report filter is invalid");
    return value;
  };
  const whole = (name: string, fallback: number, max: number) => {
    const value = Number(parameters.get(name) ?? fallback);
    return Number.isInteger(value) ? Math.min(max, Math.max(1, value)) : fallback;
  };
  return {
    search: (parameters.get("q") ?? "").trim().slice(0, 100),
    payment: pick("payment", view === "offline" ? SALES_PAYMENT_MODES : ONLINE_PAYMENT_STATUSES),
    status: pick("status", view === "offline" ? OFFLINE_STATUSES : ONLINE_ORDER_STATUSES),
    page: whole("page", 1, 100_000),
    pageSize: Math.max(5, whole("pageSize", 20, 50)),
  };
}

const pageOf = (query: SalesListQuery, total: number) => ({ page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) });

export async function loadOfflineSales(db: SalesDb, scope: SalesScope, period: SalesPeriod, query: SalesListQuery, forExport = false) {
  const branch = branchClause(scope, "sale.branch_id");
  const filters: string[] = [];
  const filterBinds: unknown[] = [];
  if (query.search) {
    const like = `%${escapeLike(query.search.toLowerCase())}%`;
    filters.push("(LOWER(s.number) LIKE ? ESCAPE '\\' OR LOWER(s.customer) LIKE ? ESCAPE '\\')");
    filterBinds.push(like, like);
  }
  if (query.payment) { filters.push("s.payment = ?"); filterBinds.push(query.payment); }
  if (query.status) { filters.push("s.status = ?"); filterBinds.push(query.status); }
  const returned = `COALESCE((SELECT SUM(ri.amount_paise) FROM sales_returns r JOIN sales_return_items ri ON ri.sales_return_id = r.id
    WHERE r.source_type = 'offline' AND r.source_id = sale.id AND r.vendor_id = sale.vendor_id AND r.status = 'completed' AND r.return_category = 'post_delivery_return'), 0)`;
  const base = `WITH s AS (
    SELECT base.*, CASE WHEN base.returned <= 0 THEN 'completed' WHEN base.returned >= base.total THEN 'returned' ELSE 'partially_returned' END AS status
    FROM (
      SELECT sale.id AS id, sale.sale_number AS number, sale.customer_name AS customer, event.created_at AS sold_at,
        sale.payment_mode AS payment, sale.gross_paise AS gross, sale.discount_paise AS discount, sale.tax_paise AS tax, sale.total_paise AS total,
        (SELECT COUNT(*) FROM offline_sale_items i WHERE i.offline_sale_id = sale.id) AS items,
        (SELECT COALESCE(SUM(i.quantity), 0) FROM offline_sale_items i WHERE i.offline_sale_id = sale.id) AS quantity,
        ${returned} AS returned
      FROM offline_sales sale JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
      WHERE sale.vendor_id = ? AND ${istDay(db, "event.created_at")} >= ? AND ${istDay(db, "event.created_at")} <= ?${branch.sql}
        AND EXISTS (SELECT 1 FROM tax_invoices invoice WHERE invoice.source_type = 'offline_sale' AND invoice.source_id = sale.id AND invoice.vendor_id = sale.vendor_id)
    ) base
  )`;
  const binds = [scope.vendorId, period.from, period.to, ...branch.binds, ...filterBinds];
  const where = filters.length ? ` WHERE ${filters.join(" AND ")}` : "";
  const limit = forExport ? MAX_EXPORT_ROWS : query.pageSize;
  const offset = forExport ? 0 : (query.page - 1) * query.pageSize;
  const [rows, sums] = await Promise.all([
    all(db, `${base} SELECT * FROM s${where} ORDER BY s.sold_at DESC, s.id DESC LIMIT ? OFFSET ?`, [...binds, limit, offset]),
    all(db, `${base} SELECT COUNT(*) AS count, SUM(s.gross) AS gross, SUM(s.discount) AS discount, SUM(s.tax) AS tax, SUM(s.total) AS total, SUM(s.returned) AS returned FROM s${where}`, binds),
  ]);
  const summary = { count: num(sums[0]?.count), grossPaise: num(sums[0]?.gross), discountPaise: num(sums[0]?.discount), taxPaise: num(sums[0]?.tax), totalPaise: num(sums[0]?.total), returnedPaise: num(sums[0]?.returned) };
  return {
    rows: rows.map((row) => ({ id: num(row.id), number: str(row.number), customer: str(row.customer), soldAt: str(row.sold_at), items: num(row.items), quantity: num(row.quantity), grossPaise: num(row.gross), discountPaise: num(row.discount), taxPaise: num(row.tax), totalPaise: num(row.total), returnedPaise: num(row.returned), payment: str(row.payment), status: str(row.status) })),
    summary,
    pagination: pageOf(query, summary.count),
  };
}

export async function loadOnlineSales(db: SalesDb, scope: SalesScope, period: SalesPeriod, query: SalesListQuery, forExport = false) {
  const branch = branchClause(scope, "o.branch_id");
  const filters = [`o.vendor_id = ?`, `o.order_type = 'online'`, `${istDay(db, "o.created_at")} >= ?`, `${istDay(db, "o.created_at")} <= ?`];
  const binds: unknown[] = [scope.vendorId, period.from, period.to];
  let where = filters.join(" AND ") + branch.sql;
  binds.push(...branch.binds);
  if (query.search) {
    const like = `%${escapeLike(query.search.toLowerCase())}%`;
    where += " AND (LOWER(o.order_number) LIKE ? ESCAPE '\\' OR LOWER(o.customer_name) LIKE ? ESCAPE '\\')";
    binds.push(like, like);
  }
  if (query.payment) { where += " AND o.payment_status = ?"; binds.push(query.payment); }
  if (query.status) { where += " AND o.order_status = ?"; binds.push(query.status); }
  const completed = `o.order_status = 'completed' AND EXISTS (SELECT 1 FROM tax_invoices invoice WHERE invoice.source_type = 'online_order' AND invoice.source_id = o.id AND invoice.vendor_id = o.vendor_id)`;
  const limit = forExport ? MAX_EXPORT_ROWS : query.pageSize;
  const offset = forExport ? 0 : (query.page - 1) * query.pageSize;
  const [rows, sums] = await Promise.all([
    all(db, `SELECT o.id AS id, o.order_number AS number, o.customer_name AS customer, o.created_at AS ordered_at, o.total_paise AS total,
        o.payment_status AS payment_status, o.order_status AS order_status,
        (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS items,
        (SELECT COALESCE(SUM(i.quantity), 0) FROM order_items i WHERE i.order_id = o.id) AS quantity
      FROM orders o WHERE ${where} ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?`, [...binds, limit, offset]),
    all(db, `SELECT COUNT(*) AS count, SUM(o.total_paise) AS total,
        SUM(CASE WHEN ${completed} THEN 1 ELSE 0 END) AS completed_count,
        SUM(CASE WHEN ${completed} THEN o.total_paise ELSE 0 END) AS completed_total,
        SUM(CASE WHEN o.order_status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_count
      FROM orders o WHERE ${where}`, binds),
  ]);
  const summary = { count: num(sums[0]?.count), totalPaise: num(sums[0]?.total), completedCount: num(sums[0]?.completed_count), completedPaise: num(sums[0]?.completed_total), cancelledCount: num(sums[0]?.cancelled_count) };
  return {
    rows: rows.map((row) => ({ id: num(row.id), number: str(row.number), customer: str(row.customer), orderedAt: str(row.ordered_at), items: num(row.items), quantity: num(row.quantity), totalPaise: num(row.total), paymentStatus: str(row.payment_status), orderStatus: str(row.order_status) })),
    summary,
    pagination: pageOf(query, summary.count),
  };
}
