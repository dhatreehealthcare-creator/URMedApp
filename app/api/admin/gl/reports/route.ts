import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import {
  accountLedger, balanceSheet, profitAndLoss, readiness, requireReportDate, trialBalance,
} from "../../../../../lib/accounting-reports";
import { glErrorResponse, glJson, resolveAdminScopeFromQuery } from "../../../../../lib/gl-route";
import { GlDomainError } from "../../../../../lib/gl-shared";

/** Read-only accounting reports. Nothing here posts, changes or closes anything. */
export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const url = new URL(request.url);
    const scope = resolveAdminScopeFromQuery(url);
    const today = new Date().toISOString().slice(0, 10);
    const monthStart = `${today.slice(0, 8)}01`;
    const report = url.searchParams.get("report")?.trim() || "overview";
    const fromDate = requireReportDate(url.searchParams.get("fromDate"), "From date", monthStart);
    const toDate = requireReportDate(url.searchParams.get("toDate"), "To date", today);
    if (fromDate > toDate) throw new GlDomainError("The start date is after the end date", 400, "report_invalid_range");

    const payload = await withDomainDb(async (db) => {
      const ready = await readiness(db, scope, toDate);
      if (report === "overview") return { report, ready };
      if (report === "trial_balance") return { report, ready, trialBalance: await trialBalance(db, scope, toDate) };
      if (report === "profit_loss") return { report, ready, profitAndLoss: await profitAndLoss(db, scope, fromDate, toDate) };
      if (report === "balance_sheet") {
        // Locked is an answer, not an error: the screen shows what is missing and no figures.
        if (ready.reports.balanceSheet === "locked") return { report, ready };
        return { report, ready, balanceSheet: await balanceSheet(db, scope, toDate) };
      }
      if (report === "ledger") {
        const code = url.searchParams.get("accountCode")?.trim() ?? "";
        if (!code) throw new GlDomainError("Choose an account", 400, "report_account_required");
        return { report, ready, ledger: await accountLedger(db, scope, code, fromDate, toDate) };
      }
      throw new GlDomainError("That report does not exist", 400, "report_unknown");
    });
    return glJson({ ...scope, fromDate, toDate, ...payload });
  } catch (error) {
    return glErrorResponse(error);
  }
}
