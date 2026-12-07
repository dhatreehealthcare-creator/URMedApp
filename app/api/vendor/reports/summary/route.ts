import { withPgClient } from "../../../../../db/client";
import { getD1 } from "../../../../../db/d1";
import { resolveDomainPgConnectionString } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

const privateResponseHeaders = { "Cache-Control": "private, no-store" };

type KpiRow = { totalRevenuePaise: number; totalOrders: number; unitsSold30d: number; currentStockUnits: number };
type RevenueTrendRow = { day: number; currentPaise: number; previousPaise: number };
type TopSellingRow = { productName: string; revenuePaise: number; unitsSold: number };
type CategoryRow = { category: string; revenuePaise: number };
type MoverRow = { productName: string; units: number };
type PeakHourRow = { hour: number; orders: number };
type RepeatRateRow = { week: string; totalOrders: number; repeatOrders: number };

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "reports.read");
    const pgUrl = resolveDomainPgConnectionString();

    if (pgUrl) {
      const payload = await withPgClient(pgUrl, async (pgDb) => {
        const [kpis, revenueTrend, topSelling, salesByCategory, movers, peakHours, repeatRate] = await Promise.all([
          pgDb.queryOne<KpiRow>(
            `SELECT
              (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = $1 AND order_status <> 'cancelled') AS "totalRevenuePaise",
              (SELECT COUNT(*) FROM orders WHERE vendor_id = $1 AND order_status <> 'cancelled') AS "totalOrders",
              (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id
                WHERE o.vendor_id = $1 AND o.order_status <> 'cancelled' AND o.created_at >= NOW() - INTERVAL '30 days') AS "unitsSold30d",
              (SELECT COALESCE(SUM(quantity), 0) FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE) AS "currentStockUnits"`,
            [vendorId],
          ),
          pgDb.query<RevenueTrendRow>(
            `SELECT EXTRACT(DAY FROM (created_at AT TIME ZONE 'Asia/Kolkata'))::int AS "day",
              SUM(CASE WHEN date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata') THEN total_paise ELSE 0 END) AS "currentPaise",
              SUM(CASE WHEN date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '1 month' THEN total_paise ELSE 0 END) AS "previousPaise"
            FROM orders
            WHERE vendor_id = $1 AND order_status <> 'cancelled'
              AND created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata') - INTERVAL '1 month'
            GROUP BY "day" ORDER BY "day"`,
            [vendorId],
          ),
          pgDb.query<TopSellingRow>(
            `SELECT p.name AS "productName", SUM(oi.line_total_paise) AS "revenuePaise", SUM(oi.quantity) AS "unitsSold"
            FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id
            WHERE o.vendor_id = $1 AND o.order_status <> 'cancelled' AND o.created_at >= NOW() - INTERVAL '30 days'
            GROUP BY p.id, p.name ORDER BY "revenuePaise" DESC LIMIT 8`,
            [vendorId],
          ),
          pgDb.query<CategoryRow>(
            `SELECT COALESCE(c.name, 'Uncategorized') AS "category", SUM(oi.line_total_paise) AS "revenuePaise"
            FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id
            LEFT JOIN categories c ON c.id = p.category_id
            WHERE o.vendor_id = $1 AND o.order_status <> 'cancelled' AND o.created_at >= NOW() - INTERVAL '30 days'
            GROUP BY "category" ORDER BY "revenuePaise" DESC LIMIT 6`,
            [vendorId],
          ),
          pgDb.query<MoverRow>(
            `WITH sales AS (
              SELECT oi.product_id, SUM(oi.quantity) AS units
              FROM order_items oi JOIN orders o ON o.id = oi.order_id
              WHERE o.vendor_id = $1 AND o.order_status <> 'cancelled' AND o.created_at >= NOW() - INTERVAL '30 days'
              GROUP BY oi.product_id
            )
            SELECT p.name AS "productName", COALESCE(s.units, 0) AS units
            FROM (SELECT DISTINCT product_id FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE) ai
            JOIN products p ON p.id = ai.product_id
            LEFT JOIN sales s ON s.product_id = p.id
            ORDER BY units DESC LIMIT 500`,
            [vendorId],
          ),
          pgDb.query<PeakHourRow>(
            `SELECT EXTRACT(HOUR FROM (created_at AT TIME ZONE 'Asia/Kolkata'))::int AS "hour", COUNT(*) AS orders
            FROM orders WHERE vendor_id = $1 AND order_status <> 'cancelled' AND created_at >= NOW() - INTERVAL '30 days'
            GROUP BY "hour" ORDER BY "hour"`,
            [vendorId],
          ),
          pgDb.query<RepeatRateRow>(
            `WITH ordered AS (
              SELECT id, created_at, ROW_NUMBER() OVER (PARTITION BY customer_profile_id ORDER BY created_at) AS rn
              FROM orders WHERE vendor_id = $1 AND order_status <> 'cancelled'
            )
            SELECT TO_CHAR(date_trunc('week', created_at AT TIME ZONE 'Asia/Kolkata'), 'DD Mon') AS "week",
              COUNT(*) AS "totalOrders", SUM(CASE WHEN rn > 1 THEN 1 ELSE 0 END) AS "repeatOrders"
            FROM ordered WHERE created_at >= NOW() - INTERVAL '8 weeks'
            GROUP BY date_trunc('week', created_at AT TIME ZONE 'Asia/Kolkata') ORDER BY date_trunc('week', created_at AT TIME ZONE 'Asia/Kolkata')`,
            [vendorId],
          ),
        ]);
        return {
          kpis, revenueTrend: revenueTrend.rows, topSelling: topSelling.rows, salesByCategory: salesByCategory.rows,
          movers: movers.rows, peakHours: peakHours.rows, repeatRate: repeatRate.rows,
        };
      });
      return Response.json(payload, { headers: privateResponseHeaders });
    }

    const db = getD1();
    const [kpis, revenueTrendResult, topSellingResult, salesByCategoryResult, moversResult, peakHoursResult, repeatRateResult] = await Promise.all([
      db.prepare(
        `SELECT
          (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = ? AND order_status <> 'cancelled') AS totalRevenuePaise,
          (SELECT COUNT(*) FROM orders WHERE vendor_id = ? AND order_status <> 'cancelled') AS totalOrders,
          (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE o.vendor_id = ? AND o.order_status <> 'cancelled' AND date(o.created_at) >= date('now', '-30 days')) AS unitsSold30d,
          (SELECT COALESCE(SUM(quantity), 0) FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1) AS currentStockUnits`,
      ).bind(vendorId, vendorId, vendorId, vendorId).first<KpiRow>(),
      db.prepare(
        `SELECT CAST(strftime('%d', created_at) AS INTEGER) AS day,
          SUM(CASE WHEN strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now') THEN total_paise ELSE 0 END) AS currentPaise,
          SUM(CASE WHEN strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now', '-1 month') THEN total_paise ELSE 0 END) AS previousPaise
        FROM orders WHERE vendor_id = ? AND order_status <> 'cancelled' AND date(created_at) >= date('now', 'start of month', '-1 month')
        GROUP BY day ORDER BY day`,
      ).bind(vendorId).all<RevenueTrendRow>(),
      db.prepare(
        `SELECT p.name AS productName, SUM(oi.line_total_paise) AS revenuePaise, SUM(oi.quantity) AS unitsSold
        FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id
        WHERE o.vendor_id = ? AND o.order_status <> 'cancelled' AND date(o.created_at) >= date('now', '-30 days')
        GROUP BY p.id, p.name ORDER BY revenuePaise DESC LIMIT 8`,
      ).bind(vendorId).all<TopSellingRow>(),
      db.prepare(
        `SELECT COALESCE(c.name, 'Uncategorized') AS category, SUM(oi.line_total_paise) AS revenuePaise
        FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id
        LEFT JOIN categories c ON c.id = p.category_id
        WHERE o.vendor_id = ? AND o.order_status <> 'cancelled' AND date(o.created_at) >= date('now', '-30 days')
        GROUP BY category ORDER BY revenuePaise DESC LIMIT 6`,
      ).bind(vendorId).all<CategoryRow>(),
      db.prepare(
        `WITH sales AS (
          SELECT oi.product_id, SUM(oi.quantity) AS units
          FROM order_items oi JOIN orders o ON o.id = oi.order_id
          WHERE o.vendor_id = ? AND o.order_status <> 'cancelled' AND date(o.created_at) >= date('now', '-30 days')
          GROUP BY oi.product_id
        )
        SELECT p.name AS productName, COALESCE(s.units, 0) AS units
        FROM (SELECT DISTINCT product_id FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1) ai
        JOIN products p ON p.id = ai.product_id
        LEFT JOIN sales s ON s.product_id = p.id
        ORDER BY units DESC LIMIT 500`,
      ).bind(vendorId, vendorId).all<MoverRow>(),
      db.prepare(
        `SELECT CAST(strftime('%H', created_at) AS INTEGER) AS hour, COUNT(*) AS orders
        FROM orders WHERE vendor_id = ? AND order_status <> 'cancelled' AND date(created_at) >= date('now', '-30 days')
        GROUP BY hour ORDER BY hour`,
      ).bind(vendorId).all<PeakHourRow>(),
      db.prepare(
        `WITH ordered AS (
          SELECT id, created_at, ROW_NUMBER() OVER (PARTITION BY customer_profile_id ORDER BY created_at) AS rn
          FROM orders WHERE vendor_id = ? AND order_status <> 'cancelled'
        )
        SELECT strftime('%d %b', created_at) AS week, COUNT(*) AS totalOrders,
          SUM(CASE WHEN rn > 1 THEN 1 ELSE 0 END) AS repeatOrders
        FROM ordered WHERE date(created_at) >= date('now', '-56 days')
        GROUP BY strftime('%Y-%W', created_at) ORDER BY strftime('%Y-%W', created_at)`,
      ).bind(vendorId).all<RepeatRateRow>(),
    ]);

    return Response.json({
      kpis: kpis ?? null,
      revenueTrend: revenueTrendResult.results,
      topSelling: topSellingResult.results,
      salesByCategory: salesByCategoryResult.results,
      movers: moversResult.results,
      peakHours: peakHoursResult.results,
      repeatRate: repeatRateResult.results,
    }, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
