import type { DbClient } from "../db/client.ts";
import { nearExpiryEnd } from "./expiry-window.ts";
import { detectPrescriptionCapabilities } from "./prescription-management.ts";
import { buildInventoryWhere, inventoryCountsSql, parseInventoryListQuery } from "./vendor-inventory-list.ts";
import { buildUnifiedOrdersSql, parseOrdersListQuery } from "./vendor-orders-list.ts";
import { loadSalesOverview } from "./vendor-sales-report.ts";
import { loadStockSummary } from "./vendor-stock-alerts.ts";

/**
 * Dashboard figures. Each one is calculated by the same code as the screen it
 * links to, so the two can never disagree:
 *   revenue and trend      Sales Reports
 *   stock, low stock       Inventory
 *   zero stock             Stock Alerts
 *   prescriptions waiting  Prescriptions ("Pending review")
 *   recent orders          Orders (online orders and counter sales)
 * "Today" is the Indian calendar day.
 */
export type DashboardDb = D1Database | DbClient;
export type DashboardScope = { vendorId: number; staffBranchId: number | null; defaultBranchId: number };

type Row = Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);
const isPg = (db: DashboardDb): db is DbClient => "engine" in db && db.engine === "postgres";

/** Runs SQL whose placeholders are already in the database's own style. */
async function rows(db: DashboardDb, sql: string, params: unknown[]): Promise<Row[]> {
  if (isPg(db)) return (await db.query<Row>(sql, params)).rows;
  return (await db.prepare(sql).bind(...params).all<Row>()).results;
}
/** Runs SQL written with `?` placeholders. */
function run(db: DashboardDb, sql: string, params: unknown[]) {
  let index = 0;
  return rows(db, isPg(db) ? sql.replace(/\?/g, () => `$${++index}`) : sql, params);
}

const addDays = (day: string, offset: number) => new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const weekday = (day: string) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${day}T00:00:00Z`).getUTCDay()]!;

export async function loadDashboard(db: DashboardDb, scope: DashboardScope, today: string, days: number) {
  const pg = isPg(db);
  const { vendorId, staffBranchId } = scope;
  const stockScope = { vendorId, branchId: staffBranchId, defaultBranchId: scope.defaultBranchId };
  const istDay = (column: string) => (pg ? `to_char(${column} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')` : `date(${column}, '+330 minutes')`);

  const inventoryWhere = buildInventoryWhere(pg, vendorId, staffBranchId, parseInventoryListQuery(new URLSearchParams()), "all");
  const orders = buildUnifiedOrdersSql(pg, vendorId, staffBranchId, parseOrdersListQuery(new URLSearchParams()), false);
  const prescriptionBranch = staffBranchId !== null && (await detectPrescriptionCapabilities(db)).hasBranchId;
  const expiryDay = pg ? "i.expiry_date" : "date(i.expiry_date)";
  const bound = pg ? "?::date" : "date(?)";

  const [sales, stock, stockSummary, orderDays, prescriptions, recent, expiring, store] = await Promise.all([
    loadSalesOverview(db, stockScope, { from: addDays(today, 1 - days), to: today, days }),
    rows(db, inventoryCountsSql(pg, inventoryWhere.where), inventoryWhere.params),
    loadStockSummary(db, stockScope, today),
    run(db, `SELECT ${istDay("created_at")} AS day, COUNT(*) AS count FROM orders
      WHERE vendor_id = ? AND order_type = 'online' AND ${istDay("created_at")} IN (?, ?) GROUP BY ${istDay("created_at")}`,
    [vendorId, today, addDays(today, -1)]),
    run(db, `SELECT COUNT(*) AS count FROM prescriptions WHERE vendor_id = ? AND status = 'uploaded'${prescriptionBranch ? " AND branch_id = ?" : ""}`,
      prescriptionBranch ? [vendorId, staffBranchId] : [vendorId]),
    rows(db, `SELECT u.* FROM (${orders.sql}) u ORDER BY ${pg ? "u.created_at" : "datetime(u.created_at)"} DESC, u.id DESC LIMIT 8`, orders.params),
    run(db, `SELECT i.id AS id, p.name AS name, i.batch_number AS batch, ${pg ? "i.expiry_date::text" : "i.expiry_date"} AS expiry, i.quantity AS quantity
      FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
      WHERE i.vendor_id = ? AND i.active = ${pg ? "TRUE" : "1"} AND i.quantity > 0 AND i.expiry_date IS NOT NULL
        AND ${expiryDay} >= ${bound} AND ${expiryDay} <= ${bound}${staffBranchId !== null ? " AND i.branch_id = ?" : ""}
      ORDER BY i.expiry_date ASC, i.id ASC LIMIT 5`,
    [vendorId, today, nearExpiryEnd(today), ...(staffBranchId !== null ? [staffBranchId] : [])]),
    run(db, "SELECT business_name AS name, address FROM vendors WHERE id = ?", [vendorId]),
  ]);

  // Ranges offered by the dashboard are at most 31 days, so the report returns one point per day.
  const trend = sales.trend.points.map((point) => ({ day: point.from, revenuePaise: point.offlinePaise + point.onlinePaise }));
  const revenueOn = (day: string) => trend.find((point) => point.day === day)?.revenuePaise ?? 0;
  const ordersOn = (day: string) => num(orderDays.find((row) => String(row.day) === day)?.count);

  return {
    kpis: {
      todaysOrders: ordersOn(today),
      yesterdaysOrders: ordersOn(addDays(today, -1)),
      todaysRevenuePaise: revenueOn(today),
      yesterdaysRevenuePaise: revenueOn(addDays(today, -1)),
      pendingReview: num(prescriptions[0]?.count),
      totalItems: num(stock[0]?.total),
      inStockItems: num(stock[0]?.in_stock),
      lowStockAlerts: num(stock[0]?.low),
      zeroStock: stockSummary.zeroStockProducts,
      nearExpiry: num(stock[0]?.near_expiry),
    },
    dailyTrend: trend.map((point) => ({ day: weekday(point.day), revenuePaise: point.revenuePaise })),
    recentOrders: recent.map((row) => ({
      id: num(row.id), orderNumber: String(row.number), customerName: String(row.customer_name ?? ""), totalPaise: num(row.total_paise),
      orderStatus: String(row.order_status), prescriptionStatus: String(row.prescription_status), orderType: String(row.kind),
    })),
    expiryAlerts: expiring.map((row) => ({ id: num(row.id), productName: String(row.name), batchNumber: String(row.batch), expiryDate: String(row.expiry).slice(0, 10), quantity: num(row.quantity) })),
    store: store[0] ? { businessName: String(store[0].name ?? ""), address: String(store[0].address ?? "") } : null,
    days,
  };
}
