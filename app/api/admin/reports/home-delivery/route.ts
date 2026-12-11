import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { errorResponse } from "../../../../../lib/auth-server";
import { AdminReportError, csvResponse, loadAdminDeliveryReport, wantsCsv } from "../../../../../lib/admin-reporting";

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const url = new URL(request.url);
    // A download holds every matching order, not just the page on screen.
    const download = wantsCsv(url);
    const result = await withDomainDb((db) => loadAdminDeliveryReport(db, url, new Date(), { exportAll: download }));
    if (download) {
      return csvResponse("medby-home-delivery-report.csv", [
        "Order", "Store", "Method", "Status", "Status group", "Rider", "Assignment status", "Payment method",
        "Payment status", "Delivery fee paise", "Order total paise", "Created at", "Assigned at",
        "Picked up at", "Delivered at", "Estimated straight-line distance km",
      ], result.rows.map((row) => [
        row.orderNumber, row.businessName, row.deliveryMethod, row.deliveryStatus, row.statusGroup, row.riderName,
        row.assignmentStatus, row.paymentMethod, row.paymentStatus, row.deliveryFeePaise, row.orderTotalPaise,
        row.createdAt, row.assignedAt ?? "", row.pickedUpAt ?? "", row.deliveredAt ?? "",
        row.estimatedDistanceKm ?? "",
      ]));
    }
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AdminReportError) return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
    return errorResponse(error);
  }
}
