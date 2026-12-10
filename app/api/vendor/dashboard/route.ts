import { withPgClient } from "../../../../db/client";
import { getD1 } from "../../../../db/d1";
import { resolveDomainPgConnectionString, withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { istDateString } from "../../../../lib/date-controls";
import { nearExpiryEnd } from "../../../../lib/expiry-window";
import { requireVendorPermission } from "../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../lib/vendor-branches";
import { loadStockSummary } from "../../../../lib/vendor-stock-alerts";

const privateResponseHeaders = { "Cache-Control": "private, no-store" };

type KpiRow = {
  todaysOrders: number;
  todaysRevenuePaise: number;
  inventoryItems: number;
  lowStockAlerts: number;
  expiredProducts: number;
  totalOrders: number;
  pendingReview: number;
  approvedOrders: number;
  outForDelivery: number;
  totalSalesPaise: number;
  totalProducts: number;
  nearExpiry: number;
  zeroStock: number;
  yesterdaysOrders: number;
  yesterdaysRevenuePaise: number;
};
type ExpiryAlertRow = { id: number; productName: string; batchNumber: string; expiryDate: string; quantity: number };
const ALLOWED_DAYS = [7, 14, 30];

type DailyTrendRow = { day: string; revenuePaise: number };
type WeeklyOrdersRow = { day: string; onlineCount: number; offlineCount: number };
type RecentOrderRow = {
  id: number;
  orderNumber: string;
  customerName: string;
  itemPreview: string;
  totalPaise: number;
  orderStatus: string;
  prescriptionStatus: string;
  orderType: string;
};

export async function GET(request: Request) {
  try {
    const { vendorId, profile } = await requireVendorPermission(request, "reports.read");
    const pgUrl = resolveDomainPgConnectionString();
    const requestedDays = Number(new URL(request.url).searchParams.get("days") ?? 7);
    const days = ALLOWED_DAYS.includes(requestedDays) ? requestedDays : 7;
    const back = days - 1;
    // Same three-month rule as Stock Alerts. Both are server-made YYYY-MM-DD strings.
    const today = istDateString();
    const zeroStock = await withDomainDb(async (db) => {
      const context = await resolveVendorBranchContext(db, { vendorId, actorProfileId: profile.id });
      const fallback = context.branches.find((branch) => branch.isDefault) ?? context.branches[0];
      const scope = { vendorId, branchId: context.staffBranchId, defaultBranchId: fallback?.id ?? context.activeBranchId };
      return (await loadStockSummary(db, scope, today)).zeroStockProducts;
    });
    const nearEnd = nearExpiryEnd(today);

    if (pgUrl) {
      const payload = await withPgClient(pgUrl, async (pgDb) => {
        const [kpis, dailyTrend, weeklyOrders, recentOrders, expiryAlerts, store] = await Promise.all([
          pgDb.queryOne<KpiRow>(
            `SELECT
              (SELECT COUNT(*) FROM orders WHERE vendor_id = $1 AND order_type = 'online'
                AND (created_at AT TIME ZONE 'UTC')::date = (NOW() AT TIME ZONE 'UTC')::date) AS "todaysOrders",
              (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = $1
                AND (created_at AT TIME ZONE 'UTC')::date = (NOW() AT TIME ZONE 'UTC')::date
                AND order_status <> 'cancelled') AS "todaysRevenuePaise",
              (SELECT COUNT(*) FROM orders WHERE vendor_id = $1 AND order_type = 'online'
                AND (created_at AT TIME ZONE 'UTC')::date = (NOW() AT TIME ZONE 'UTC')::date - 1) AS "yesterdaysOrders",
              (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = $1
                AND (created_at AT TIME ZONE 'UTC')::date = (NOW() AT TIME ZONE 'UTC')::date - 1
                AND order_status <> 'cancelled') AS "yesterdaysRevenuePaise",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE AND quantity > 0) AS "inventoryItems",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE AND quantity > 0 AND quantity <= reorder_level) AS "lowStockAlerts",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE
                AND expiry_date IS NOT NULL AND expiry_date < (NOW() AT TIME ZONE 'UTC')::date) AS "expiredProducts",
              (SELECT COUNT(*) FROM orders WHERE vendor_id = $1 AND order_type = 'online') AS "totalOrders",
              (SELECT COUNT(*) FROM orders WHERE vendor_id = $1 AND order_type = 'online' AND prescription_status = 'pending_review') AS "pendingReview",
              (SELECT COUNT(*) FROM orders WHERE vendor_id = $1 AND order_type = 'online' AND prescription_status = 'approved') AS "approvedOrders",
              (SELECT COUNT(*) FROM orders WHERE vendor_id = $1 AND order_type = 'online' AND delivery_status = 'out_for_delivery') AS "outForDelivery",
              (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = $1 AND order_status <> 'cancelled') AS "totalSalesPaise",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE) AS "totalProducts",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE AND quantity > 0 AND expiry_date IS NOT NULL
                AND expiry_date >= '${today}'::date AND expiry_date <= '${nearEnd}'::date) AS "nearExpiry",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE AND quantity = 0) AS "zeroStock"`,
            [vendorId],
          ),
          pgDb.query<DailyTrendRow>(
            `SELECT TO_CHAR(d.day, 'Dy') AS "day", COALESCE(SUM(o.total_paise), 0) AS "revenuePaise"
            FROM generate_series((NOW() AT TIME ZONE 'UTC')::date - ${back}, (NOW() AT TIME ZONE 'UTC')::date, '1 day'::interval) AS d(day)
            LEFT JOIN orders o ON o.vendor_id = $1 AND (o.created_at AT TIME ZONE 'UTC')::date = d.day AND o.order_status <> 'cancelled'
            GROUP BY d.day ORDER BY d.day ASC`,
            [vendorId],
          ),
          pgDb.query<WeeklyOrdersRow>(
            `SELECT TO_CHAR(d.day, 'Dy') AS "day",
              COALESCE(SUM(CASE WHEN o.order_type = 'online' THEN 1 ELSE 0 END), 0) AS "onlineCount",
              COALESCE(SUM(CASE WHEN o.order_type <> 'online' THEN 1 ELSE 0 END), 0) AS "offlineCount"
            FROM generate_series((NOW() AT TIME ZONE 'UTC')::date - ${back}, (NOW() AT TIME ZONE 'UTC')::date, '1 day'::interval) AS d(day)
            LEFT JOIN orders o ON o.vendor_id = $1 AND (o.created_at AT TIME ZONE 'UTC')::date = d.day AND o.order_status <> 'cancelled'
            GROUP BY d.day ORDER BY d.day ASC`,
            [vendorId],
          ),
          pgDb.query<RecentOrderRow>(
            `SELECT o.id, o.order_number AS "orderNumber", o.customer_name AS "customerName",
              COALESCE((SELECT string_agg(item.product_name, ', ' ORDER BY item.id) FROM order_items item WHERE item.order_id = o.id), '') AS "itemPreview",
              o.total_paise AS "totalPaise", o.order_status AS "orderStatus", o.prescription_status AS "prescriptionStatus", o.order_type AS "orderType"
            FROM orders o WHERE o.vendor_id = $1
            ORDER BY o.created_at DESC LIMIT 8`,
            [vendorId],
          ),
          pgDb.query<ExpiryAlertRow>(
            `SELECT i.id, p.name AS "productName", i.batch_number AS "batchNumber", i.expiry_date::text AS "expiryDate", i.quantity
            FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
            WHERE i.vendor_id = $1 AND i.active = TRUE AND i.quantity > 0 AND i.expiry_date IS NOT NULL
              AND i.expiry_date >= '${today}'::date AND i.expiry_date <= '${nearEnd}'::date
            ORDER BY i.expiry_date ASC, i.id ASC LIMIT 5`,
            [vendorId],
          ),
          pgDb.queryOne<{ businessName: string; address: string }>(
            `SELECT business_name AS "businessName", address FROM vendors WHERE id = $1`,
            [vendorId],
          ),
        ]);
        return { kpis: kpis && { ...kpis, zeroStock }, dailyTrend: dailyTrend.rows, weeklyOrders: weeklyOrders.rows, recentOrders: recentOrders.rows, expiryAlerts: expiryAlerts.rows, store: store ?? null, days };
      });
      return Response.json(payload, { headers: privateResponseHeaders });
    }

    const db = getD1();
    const [kpis, dailyTrendResult, weeklyOrdersResult, recentOrdersResult, expiryResult, storeRow] = await Promise.all([
      db.prepare(
        `SELECT
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND date(created_at) = date('now')) AS todaysOrders,
          (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = ? AND date(created_at) = date('now') AND order_status <> 'cancelled') AS todaysRevenuePaise,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND date(created_at) = date('now', '-1 day')) AS yesterdaysOrders,
          (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = ? AND date(created_at) = date('now', '-1 day') AND order_status <> 'cancelled') AS yesterdaysRevenuePaise,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND quantity > 0) AS inventoryItems,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND quantity > 0 AND quantity <= reorder_level) AS lowStockAlerts,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND expiry_date IS NOT NULL AND date(expiry_date) < date('now')) AS expiredProducts,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online') AS totalOrders,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND prescription_status = 'pending_review') AS pendingReview,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND prescription_status = 'approved') AS approvedOrders,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND delivery_status = 'out_for_delivery') AS outForDelivery,
          (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = ? AND order_status <> 'cancelled') AS totalSalesPaise,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1) AS totalProducts,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND quantity > 0 AND expiry_date IS NOT NULL
            AND date(expiry_date) >= '${today}' AND date(expiry_date) <= '${nearEnd}') AS nearExpiry,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND quantity = 0) AS zeroStock`,
      ).bind(vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId).first<KpiRow>(),
      db.prepare(
        `WITH RECURSIVE days(day, n) AS (
          SELECT date('now', '-${back} days'), 0
          UNION ALL SELECT date(day, '+1 day'), n + 1 FROM days WHERE n < ${back}
        )
        SELECT strftime('%w', days.day) AS dow, days.day AS day,
          COALESCE(SUM(o.total_paise), 0) AS revenuePaise
        FROM days LEFT JOIN orders o ON o.vendor_id = ? AND date(o.created_at) = days.day AND o.order_status <> 'cancelled'
        GROUP BY days.day ORDER BY days.day ASC`,
      ).bind(vendorId).all<{ day: string; revenuePaise: number }>(),
      db.prepare(
        `WITH RECURSIVE days(day, n) AS (
          SELECT date('now', '-${back} days'), 0
          UNION ALL SELECT date(day, '+1 day'), n + 1 FROM days WHERE n < ${back}
        )
        SELECT days.day AS day,
          COALESCE(SUM(CASE WHEN o.order_type = 'online' THEN 1 ELSE 0 END), 0) AS onlineCount,
          COALESCE(SUM(CASE WHEN o.order_type <> 'online' THEN 1 ELSE 0 END), 0) AS offlineCount
        FROM days LEFT JOIN orders o ON o.vendor_id = ? AND date(o.created_at) = days.day AND o.order_status <> 'cancelled'
        GROUP BY days.day ORDER BY days.day ASC`,
      ).bind(vendorId).all<{ day: string; onlineCount: number; offlineCount: number }>(),
      db.prepare(
        `SELECT o.id, o.order_number AS orderNumber, o.customer_name AS customerName,
          (SELECT group_concat(item.product_name, ', ') FROM order_items item WHERE item.order_id = o.id) AS itemPreview,
          o.total_paise AS totalPaise, o.order_status AS orderStatus, o.prescription_status AS prescriptionStatus, o.order_type AS orderType
        FROM orders o WHERE o.vendor_id = ?
        ORDER BY o.created_at DESC LIMIT 8`,
      ).bind(vendorId).all<RecentOrderRow>(),
      db.prepare(
        `SELECT i.id, p.name AS productName, i.batch_number AS batchNumber, i.expiry_date AS expiryDate, i.quantity
        FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
        WHERE i.vendor_id = ? AND i.active = 1 AND i.quantity > 0 AND i.expiry_date IS NOT NULL
          AND date(i.expiry_date) >= '${today}' AND date(i.expiry_date) <= '${nearEnd}'
        ORDER BY i.expiry_date ASC, i.id ASC LIMIT 5`,
      ).bind(vendorId).all<ExpiryAlertRow>(),
      db.prepare(`SELECT business_name AS businessName, address FROM vendors WHERE id = ?`).bind(vendorId).first<{ businessName: string; address: string }>(),
    ]);

    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const toDayLabel = (isoDay: string) => dayNames[new Date(`${isoDay}T00:00:00Z`).getUTCDay()] ?? isoDay;

    return Response.json({
      kpis: kpis ? { ...kpis, zeroStock } : null,
      dailyTrend: dailyTrendResult.results.map((row) => ({ day: toDayLabel(row.day), revenuePaise: row.revenuePaise })),
      weeklyOrders: weeklyOrdersResult.results.map((row) => ({ day: toDayLabel(row.day), onlineCount: row.onlineCount, offlineCount: row.offlineCount })),
      recentOrders: recentOrdersResult.results.map((row) => ({ ...row, itemPreview: row.itemPreview ?? "" })),
      expiryAlerts: expiryResult.results,
      store: storeRow ?? null,
      days,
    }, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
