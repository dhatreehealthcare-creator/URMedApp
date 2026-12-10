import type { DbClient } from "../db/client.ts";
import { istDateString } from "./date-controls.ts";
import { listAdminRegistrations } from "./admin-registrations.ts";
import { loadAdminDeliveryReport, loadAdminSalesReport, loadAdminStockReport } from "./admin-reporting.ts";
import { loadAdminStoreMap } from "./admin-store-map.ts";
import { listProductMaster, parseProductMasterQuery } from "./product-master.ts";

/**
 * Admin dashboard figures. Wherever an admin screen already shows a number, the
 * dashboard calls the same function, so the two cannot disagree:
 *   total registrations   Registrations
 *   registered stores     Registered Stores
 *   stock units, low      Stock Reports
 *   sales and trend       Sales Reports (net of returns)
 *   home delivery orders  Home Delivery report (its default 30 days)
 *   product approvals     Product Categories ("pending")
 * "Today" is the Indian calendar day.
 */
export type AdminDashboardDb = D1Database | DbClient;
export const DASHBOARD_RANGES = ["7d", "30d", "month"] as const;
export type DashboardRange = typeof DASHBOARD_RANGES[number];

export class AdminDashboardError extends Error {
  readonly status = 400;
}

type Row = Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);
// PostgreSQL returns timestamps as Date objects; D1 returns text.
const isoText = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value));
const isPg = (db: AdminDashboardDb): db is DbClient => "engine" in db && db.engine === "postgres";

/** Runs SQL written with `?` placeholders on either database. */
async function run(db: AdminDashboardDb, sql: string, params: unknown[] = []): Promise<Row[]> {
  if (isPg(db)) {
    let index = 0;
    return (await db.query<Row>(sql.replace(/\?/g, () => `$${++index}`), params)).rows;
  }
  return (await db.prepare(sql).bind(...params).all<Row>()).results;
}

export const addDays = (day: string, offset: number) => new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

export function dashboardRangeStart(range: DashboardRange, day: string) {
  return range === "month" ? `${day.slice(0, 8)}01` : addDays(day, range === "30d" ? -29 : -6);
}

export function parseDashboardQuery(parameters: URLSearchParams, today = istDateString()) {
  const range = (parameters.get("range") || "7d") as DashboardRange;
  if (!DASHBOARD_RANGES.includes(range)) throw new AdminDashboardError("Choose 7 days, 30 days or this month");
  const date = parameters.get("date") || today;
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && addDays(date, 0) === date;
  if (!valid || date > today || date < "2000-01-01") throw new AdminDashboardError("Choose a date up to today");
  return { range, date, today };
}

/** The town or area at the end of a free-text address, without PIN code or country. */
export function shortLocation(address: unknown) {
  const parts = String(address ?? "").split(/[,\n]/)
    .map((part) => part.replace(/\b\d{3}\s?\d{3}\b/g, "").replace(/[-–\s]+$/g, "").trim())
    .filter((part) => part && !/^india$/i.test(part));
  return parts.at(-1)?.slice(0, 40) ?? "";
}

export function registrationBadge(row: { role: string; accountStatus: string; verificationStatus: string; registrationStatus: string; approvalStatus: string; complianceStatus: string }) {
  if (row.accountStatus === "suspended") return { label: "Suspended", tone: "red" };
  if (row.accountStatus !== "active") return { label: "Inactive", tone: "grey" };
  if (row.role === "vendor") {
    if (row.approvalStatus === "rejected" || row.complianceStatus === "rejected") return { label: "Rejected", tone: "red" };
    if (row.approvalStatus === "approved" && row.complianceStatus === "verified") return { label: "Approved", tone: "green" };
    return row.registrationStatus === "submitted" ? { label: "Pending", tone: "amber" } : { label: "Incomplete", tone: "grey" };
  }
  return row.verificationStatus === "verified" || row.role !== "customer" ? { label: "Active", tone: "green" } : { label: "Unverified", tone: "amber" };
}

const ORDER_STATUS: Record<string, { label: string; tone: string }> = {
  completed: { label: "Completed", tone: "green" },
  cancelled: { label: "Cancelled", tone: "red" },
};

export function orderBadge(orderStatus: string, deliveryStatus: string) {
  if (orderStatus === "cancelled" || deliveryStatus === "cancelled") return ORDER_STATUS.cancelled!;
  if (deliveryStatus === "delivered") return { label: "Delivered", tone: "green" };
  if (ORDER_STATUS[orderStatus]) return ORDER_STATUS[orderStatus]!;
  if (deliveryStatus === "pharmacist_review") return { label: "In review", tone: "amber" };
  if (deliveryStatus === "out_for_delivery" || deliveryStatus === "picked_up") return { label: "On the way", tone: "purple" };
  if (deliveryStatus === "ready_for_pickup") return { label: "Ready", tone: "purple" };
  if (deliveryStatus === "awaiting_confirmation") return { label: "New", tone: "amber" };
  return { label: "Processing", tone: "amber" };
}

const reportUrl = (values: Record<string, string>) => new URL(`https://dashboard.internal/?${new URLSearchParams(values)}`);

export async function loadAdminDashboard(db: AdminDashboardDb, query: { range: DashboardRange; date: string; today: string }) {
  const { range, date, today } = query;
  const pg = isPg(db);
  const istDay = (column: string) => (pg ? `to_char(${column} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')` : `date(${column}, '+330 minutes')`);
  const yesterday = addDays(date, -1);
  const from = dashboardRangeStart(range, date);
  // One sales query covers the chart and the day-before comparison.
  const salesFrom = from < yesterday ? from : yesterday;

  // Product Master reads inside its own transaction, which a single PostgreSQL
  // connection cannot share with other queries, so it runs first on its own.
  const products = await listProductMaster(db, parseProductMasterQuery(reportUrl({ status: "pending" })), { role: "admin" });
  const [registrations, stores, stock, lowStock, sales, delivery, deliveryDay, counts, recentOrders] = await Promise.all([
    listAdminRegistrations(db, reportUrl({ pageSize: "5" })),
    loadAdminStoreMap(db, reportUrl({})),
    loadAdminStockReport(db, reportUrl({ pageSize: "5" })),
    loadAdminStockReport(db, reportUrl({ stockState: "low", pageSize: "5" })),
    loadAdminSalesReport(db, reportUrl({ groupBy: "date", dateFrom: salesFrom, dateTo: date, pageSize: "100" })),
    loadAdminDeliveryReport(db, reportUrl({ dateFrom: addDays(date, -29), dateTo: date, pageSize: "5" })),
    loadAdminDeliveryReport(db, reportUrl({ dateFrom: date, dateTo: date, pageSize: "5" })),
    run(db, `SELECT
        (SELECT COUNT(*) FROM account_profiles WHERE ${istDay("created_at")} = ?) AS new_registrations,
        (SELECT COUNT(*) FROM vendors WHERE ${istDay("created_at")} BETWEEN ? AND ?) AS new_stores,
        (SELECT COUNT(*) FROM vendors WHERE registration_status = 'submitted' AND suspended_at IS NULL
          AND approval_status <> 'rejected' AND compliance_status <> 'rejected'
          AND NOT (approval_status = 'approved' AND compliance_status = 'verified')) AS pending_vendors,
        (SELECT COUNT(*) FROM prescriptions WHERE status = 'uploaded') AS pending_prescriptions`,
    [date, addDays(date, -6), date]),
    run(db, `SELECT o.id AS id, o.order_number AS number, v.business_name AS store, o.delivery_method AS method,
        o.total_paise AS total, o.order_status AS order_status, o.delivery_status AS delivery_status, o.created_at AS created_at
      FROM orders o JOIN vendors v ON v.id = o.vendor_id
      ORDER BY ${pg ? "o.created_at" : "datetime(o.created_at)"} DESC, o.id DESC LIMIT 5`),
  ]);

  const recent = registrations.registrations.slice(0, 5);
  const marks = recent.map(() => "?").join(",");
  const addresses = recent.length
    ? await run(db, `SELECT profile.id AS id,
        COALESCE((SELECT vendor.address FROM vendors vendor WHERE vendor.profile_id = profile.id ORDER BY vendor.id DESC LIMIT 1), '') AS store_address,
        COALESCE((SELECT address.address FROM customer_addresses address WHERE address.profile_id = profile.id
          ORDER BY address.is_default DESC, address.id DESC LIMIT 1), '') AS home_address
      FROM account_profiles profile WHERE profile.id IN (${marks})`, recent.map((row) => row.profileId))
    : [];
  const locationOf = (profileId: number) => {
    const row = addresses.find((item) => num(item.id) === num(profileId));
    return shortLocation(row?.store_address || row?.home_address);
  };

  const days: string[] = [];
  for (let day = from; day <= date; day = addDays(day, 1)) days.push(day);
  const netOn = (day: string) => sales.rows.filter((row) => String(row.activityDate).slice(0, 10) === day)
    .reduce((sum, row) => sum + num(row.netSalesPaise), 0);

  return {
    date,
    today,
    range,
    kpis: {
      totalRegistrations: registrations.counts.total,
      newRegistrations: num(counts[0]?.new_registrations),
      registeredStores: stores.counts.total,
      newStoresThisWeek: num(counts[0]?.new_stores),
      stockUnits: num(stock.summary.physicalQuantity),
      availableUnits: num(stock.summary.availableQuantity),
      salesPaise: netOn(date),
      previousSalesPaise: netOn(yesterday),
      homeDeliveryOrders: delivery.summary.total,
      newHomeDeliveryOrders: deliveryDay.summary.total,
    },
    trend: days.map((day) => ({ day, netSalesPaise: netOn(day) })),
    pending: {
      vendorRegistrations: num(counts[0]?.pending_vendors),
      productApprovals: products.pagination.total,
      prescriptionReviews: num(counts[0]?.pending_prescriptions),
      lowStock: num(lowStock.summary.total),
    },
    recentRegistrations: recent.map((row) => ({
      id: num(row.profileId),
      name: row.businessName || row.name,
      type: row.role,
      location: locationOf(row.profileId),
      registeredAt: isoText(row.registeredAt),
      ...registrationBadge(row),
    })),
    recentOrders: recentOrders.map((row) => ({
      id: num(row.id),
      orderNumber: String(row.number),
      store: String(row.store),
      type: row.method === "pickup" ? "Pickup" : "Delivery",
      totalPaise: num(row.total),
      ...orderBadge(String(row.order_status), String(row.delivery_status)),
    })),
  };
}

export type AdminDashboardData = Awaited<ReturnType<typeof loadAdminDashboard>>;
