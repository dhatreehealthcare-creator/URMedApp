import { withPgClient } from "../../../../db/client";
import { getD1 } from "../../../../db/d1";
import { resolveDomainPgConnectionString } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../lib/vendor-access";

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
};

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
};

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "reports.read");
    const pgUrl = resolveDomainPgConnectionString();

    if (pgUrl) {
      const payload = await withPgClient(pgUrl, async (pgDb) => {
        const [kpis, dailyTrend, weeklyOrders, recentOrders] = await Promise.all([
          pgDb.queryOne<KpiRow>(
            `SELECT
              (SELECT COUNT(*) FROM orders WHERE vendor_id = $1 AND order_type = 'online'
                AND (created_at AT TIME ZONE 'UTC')::date = (NOW() AT TIME ZONE 'UTC')::date) AS "todaysOrders",
              (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = $1
                AND (created_at AT TIME ZONE 'UTC')::date = (NOW() AT TIME ZONE 'UTC')::date
                AND order_status <> 'cancelled') AS "todaysRevenuePaise",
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
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE AND expiry_date IS NOT NULL
                AND expiry_date >= (NOW() AT TIME ZONE 'UTC')::date AND expiry_date < ((NOW() AT TIME ZONE 'UTC')::date + INTERVAL '90 days')) AS "nearExpiry",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE AND quantity = 0) AS "zeroStock"`,
            [vendorId],
          ),
          pgDb.query<DailyTrendRow>(
            `SELECT TO_CHAR(d.day, 'Dy') AS "day", COALESCE(SUM(o.total_paise), 0) AS "revenuePaise"
            FROM generate_series((NOW() AT TIME ZONE 'UTC')::date - 6, (NOW() AT TIME ZONE 'UTC')::date, '1 day'::interval) AS d(day)
            LEFT JOIN orders o ON o.vendor_id = $1 AND (o.created_at AT TIME ZONE 'UTC')::date = d.day AND o.order_status <> 'cancelled'
            GROUP BY d.day ORDER BY d.day ASC`,
            [vendorId],
          ),
          pgDb.query<WeeklyOrdersRow>(
            `SELECT TO_CHAR(d.day, 'Dy') AS "day",
              COALESCE(SUM(CASE WHEN o.order_type = 'online' THEN 1 ELSE 0 END), 0) AS "onlineCount",
              COALESCE(SUM(CASE WHEN o.order_type <> 'online' THEN 1 ELSE 0 END), 0) AS "offlineCount"
            FROM generate_series((NOW() AT TIME ZONE 'UTC')::date - 6, (NOW() AT TIME ZONE 'UTC')::date, '1 day'::interval) AS d(day)
            LEFT JOIN orders o ON o.vendor_id = $1 AND (o.created_at AT TIME ZONE 'UTC')::date = d.day AND o.order_status <> 'cancelled'
            GROUP BY d.day ORDER BY d.day ASC`,
            [vendorId],
          ),
          pgDb.query<RecentOrderRow>(
            `SELECT o.id, o.order_number AS "orderNumber", o.customer_name AS "customerName",
              COALESCE((SELECT string_agg(item.product_name, ', ' ORDER BY item.id) FROM order_items item WHERE item.order_id = o.id), '') AS "itemPreview",
              o.total_paise AS "totalPaise", o.order_status AS "orderStatus", o.prescription_status AS "prescriptionStatus"
            FROM orders o WHERE o.vendor_id = $1 AND o.order_type = 'online'
            ORDER BY o.created_at DESC LIMIT 8`,
            [vendorId],
          ),
        ]);
        return { kpis, dailyTrend: dailyTrend.rows, weeklyOrders: weeklyOrders.rows, recentOrders: recentOrders.rows };
      });
      return Response.json(payload, { headers: privateResponseHeaders });
    }

    const db = getD1();
    const [kpis, dailyTrendResult, weeklyOrdersResult, recentOrdersResult] = await Promise.all([
      db.prepare(
        `SELECT
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND date(created_at) = date('now')) AS todaysOrders,
          (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = ? AND date(created_at) = date('now') AND order_status <> 'cancelled') AS todaysRevenuePaise,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND quantity > 0) AS inventoryItems,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND quantity > 0 AND quantity <= reorder_level) AS lowStockAlerts,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND expiry_date IS NOT NULL AND date(expiry_date) < date('now')) AS expiredProducts,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online') AS totalOrders,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND prescription_status = 'pending_review') AS pendingReview,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND prescription_status = 'approved') AS approvedOrders,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_type = 'online' AND delivery_status = 'out_for_delivery') AS outForDelivery,
          (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = ? AND order_status <> 'cancelled') AS totalSalesPaise,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1) AS totalProducts,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND expiry_date IS NOT NULL
            AND date(expiry_date) >= date('now') AND date(expiry_date) < date('now', '+90 days')) AS nearExpiry,
          (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND quantity = 0) AS zeroStock`,
      ).bind(vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId, vendorId).first<KpiRow>(),
      db.prepare(
        `WITH RECURSIVE days(day, n) AS (
          SELECT date('now', '-6 days'), 0
          UNION ALL SELECT date(day, '+1 day'), n + 1 FROM days WHERE n < 6
        )
        SELECT strftime('%w', days.day) AS dow, days.day AS day,
          COALESCE(SUM(o.total_paise), 0) AS revenuePaise
        FROM days LEFT JOIN orders o ON o.vendor_id = ? AND date(o.created_at) = days.day AND o.order_status <> 'cancelled'
        GROUP BY days.day ORDER BY days.day ASC`,
      ).bind(vendorId).all<{ day: string; revenuePaise: number }>(),
      db.prepare(
        `WITH RECURSIVE days(day, n) AS (
          SELECT date('now', '-6 days'), 0
          UNION ALL SELECT date(day, '+1 day'), n + 1 FROM days WHERE n < 6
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
          o.total_paise AS totalPaise, o.order_status AS orderStatus, o.prescription_status AS prescriptionStatus
        FROM orders o WHERE o.vendor_id = ? AND o.order_type = 'online'
        ORDER BY o.created_at DESC LIMIT 8`,
      ).bind(vendorId).all<RecentOrderRow>(),
    ]);

    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const toDayLabel = (isoDay: string) => dayNames[new Date(`${isoDay}T00:00:00Z`).getUTCDay()] ?? isoDay;

    return Response.json({
      kpis: kpis ?? null,
      dailyTrend: dailyTrendResult.results.map((row) => ({ day: toDayLabel(row.day), revenuePaise: row.revenuePaise })),
      weeklyOrders: weeklyOrdersResult.results.map((row) => ({ day: toDayLabel(row.day), onlineCount: row.onlineCount, offlineCount: row.offlineCount })),
      recentOrders: recentOrdersResult.results.map((row) => ({ ...row, itemPreview: row.itemPreview ?? "" })),
    }, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
