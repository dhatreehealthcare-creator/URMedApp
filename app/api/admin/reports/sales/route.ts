import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { errorResponse } from "../../../../../lib/auth-server";
import { AdminReportError, csvResponse, loadAdminSalesReport, wantsCsv } from "../../../../../lib/admin-reporting";

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const url = new URL(request.url);
    // A download holds every matching row, not just the page on screen.
    const download = wantsCsv(url);
    const result = await withDomainDb((db) => loadAdminSalesReport(db, url, { exportAll: download }));
    if (download) {
      return csvResponse("medby-sales-report.csv", [
        "Date", "Channel", "Medicine", "Manufacturer", "Sale transactions", "Return transactions",
        "Sold quantity", "Returned quantity", "Gross sales paise", "Returns paise", "Net sales paise",
      ], result.rows.map((row) => [
        row.activityDate, row.channel, row.medicineName, row.manufacturerName, row.transactions,
        row.returnTransactions, row.soldQuantity, row.returnedQuantity, row.grossSalesPaise,
        row.returnedPaise, row.netSalesPaise,
      ]));
    }
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AdminReportError) return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
    return errorResponse(error);
  }
}
