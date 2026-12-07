import { withPgClient } from "../../../../../db/client";
import { getD1 } from "../../../../../db/d1";
import { resolveDomainPgConnectionString } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

const privateResponseHeaders = { "Cache-Control": "private, no-store" };

type SummaryRow = {
  totalPosThisMonth: number;
  pendingDeliveries: number;
  supplierPaymentsDuePaise: number;
  recentGrnsThisMonth: number;
};

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "purchase.write");
    const pgUrl = resolveDomainPgConnectionString();

    if (pgUrl) {
      const summary = await withPgClient(pgUrl, (pgDb) => pgDb.queryOne<SummaryRow>(
        `SELECT
          (SELECT COUNT(*) FROM purchase_orders WHERE vendor_id = $1
            AND date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata')) AS "totalPosThisMonth",
          (SELECT COUNT(*) FROM purchase_orders WHERE vendor_id = $1 AND status IN ('approved', 'partially_received')) AS "pendingDeliveries",
          (SELECT COALESCE(SUM(total_paise - paid_paise), 0) FROM purchase_orders WHERE vendor_id = $1
            AND status <> 'cancelled' AND payment_status <> 'paid') AS "supplierPaymentsDuePaise",
          (SELECT COUNT(*) FROM purchase_receipts WHERE vendor_id = $1
            AND date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', NOW() AT TIME ZONE 'Asia/Kolkata')) AS "recentGrnsThisMonth"`,
        [vendorId],
      ));
      return Response.json(summary ?? { totalPosThisMonth: 0, pendingDeliveries: 0, supplierPaymentsDuePaise: 0, recentGrnsThisMonth: 0 }, { headers: privateResponseHeaders });
    }

    const db = getD1();
    const summary = await db.prepare(
      `SELECT
        (SELECT COUNT(*) FROM purchase_orders WHERE vendor_id = ? AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')) AS totalPosThisMonth,
        (SELECT COUNT(*) FROM purchase_orders WHERE vendor_id = ? AND status IN ('approved', 'partially_received')) AS pendingDeliveries,
        (SELECT COALESCE(SUM(total_paise - paid_paise), 0) FROM purchase_orders WHERE vendor_id = ? AND status <> 'cancelled' AND payment_status <> 'paid') AS supplierPaymentsDuePaise,
        (SELECT COUNT(*) FROM purchase_receipts WHERE vendor_id = ? AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')) AS recentGrnsThisMonth`,
    ).bind(vendorId, vendorId, vendorId, vendorId).first<SummaryRow>();
    return Response.json(summary ?? { totalPosThisMonth: 0, pendingDeliveries: 0, supplierPaymentsDuePaise: 0, recentGrnsThisMonth: 0 }, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
