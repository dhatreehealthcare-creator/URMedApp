import { withPgClient } from "../../../../../db/client";
import { getD1 } from "../../../../../db/d1";
import { resolveDomainPgConnectionString } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

const privateResponseHeaders = { "Cache-Control": "private, no-store" };

type SummaryRow = {
  totalValuationPaise: number;
  totalStockItems: number;
  lowStockItems: number;
  nearExpiryItems: number;
  zeroStockItems: number;
};

const emptySummary: SummaryRow = { totalValuationPaise: 0, totalStockItems: 0, lowStockItems: 0, nearExpiryItems: 0, zeroStockItems: 0 };

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "inventory.read");
    const pgUrl = resolveDomainPgConnectionString();

    if (pgUrl) {
      const summary = await withPgClient(pgUrl, (pgDb) => pgDb.queryOne<SummaryRow>(
        `SELECT
          COALESCE(SUM(i.quantity * COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise)), 0) AS "totalValuationPaise",
          COALESCE(SUM(i.quantity), 0) AS "totalStockItems",
          COUNT(*) FILTER (WHERE i.quantity > 0 AND i.quantity <= i.reorder_level) AS "lowStockItems",
          COUNT(*) FILTER (WHERE i.expiry_date IS NOT NULL
            AND i.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            AND i.expiry_date <= (((NOW() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '3 months')::date) AS "nearExpiryItems",
          COUNT(*) FILTER (WHERE GREATEST(0, i.quantity - i.reserved_quantity) = 0) AS "zeroStockItems"
        FROM pharmacy_inventory i WHERE i.vendor_id = $1 AND i.active = TRUE`,
        [vendorId],
      ));
      return Response.json(summary ?? emptySummary, { headers: privateResponseHeaders });
    }

    const db = getD1();
    const summary = await db.prepare(
      `SELECT
        COALESCE(SUM(i.quantity * COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise)), 0) AS totalValuationPaise,
        COALESCE(SUM(i.quantity), 0) AS totalStockItems,
        COALESCE(SUM(CASE WHEN i.quantity > 0 AND i.quantity <= i.reorder_level THEN 1 ELSE 0 END), 0) AS lowStockItems,
        COALESCE(SUM(CASE WHEN i.expiry_date IS NOT NULL
          AND date(i.expiry_date) >= date('now') AND date(i.expiry_date) <= date('now', '+3 months') THEN 1 ELSE 0 END), 0) AS nearExpiryItems,
        COALESCE(SUM(CASE WHEN MAX(0, i.quantity - i.reserved_quantity) = 0 THEN 1 ELSE 0 END), 0) AS zeroStockItems
      FROM pharmacy_inventory i WHERE i.vendor_id = ? AND i.active = 1`,
    ).bind(vendorId).first<SummaryRow>();
    return Response.json(summary ?? emptySummary, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
