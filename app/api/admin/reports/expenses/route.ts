import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { errorResponse } from "../../../../../lib/auth-server";
import { AdminReportError, csvResponse, loadAdminExpenseReport, wantsCsv } from "../../../../../lib/admin-reporting";

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const url = new URL(request.url);
    // A download holds every matching row, not just the page on screen.
    const download = wantsCsv(url);
    const result = await withDomainDb((db) => loadAdminExpenseReport(db, url, { exportAll: download }));
    if (download) {
      return csvResponse("medby-expense-report.csv", [
        "Label", "Date", "Expense head", "Store", "Purpose", "Payment mode", "Entries", "Amount paise", "Reference",
      ], result.rows.map((row) => [
        row.label, row.expenseDate, row.expenseHead, row.businessName, row.purpose,
        row.paymentMode, row.entryCount, row.amountPaise, row.referenceNumber,
      ]));
    }
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof AdminReportError) return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
    return errorResponse(error);
  }
}
