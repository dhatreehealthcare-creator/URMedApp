import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../../lib/audit";
import { errorResponse } from "../../../../../lib/auth-server";
import { istDateString } from "../../../../../lib/date-controls";
import { indiaDateTime } from "../../../../../lib/india-time";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../../lib/vendor-branches";
import { offlineTables, onlineTables, overviewTables, salesCsv, salesPdf, type ExportDocument } from "../../../../../lib/vendor-sales-export";
import {
  MAX_EXPORT_ROWS, SalesReportError, loadOfflineSales, loadOnlineSales, loadSalesOverview, parseSalesListQuery, parseSalesPeriod, type SalesDb,
} from "../../../../../lib/vendor-sales-report";

const headers = { "Cache-Control": "private, no-store" };
const isPg = (db: SalesDb): db is DbClient => "engine" in db && db.engine === "postgres";
const TITLES = { overview: "Sales Report - Overview", offline: "Offline Sales Report", online: "Online Sales Report" };

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "reports.read");
    const parameters = new URL(request.url).searchParams;
    const view = parameters.get("view") ?? "overview";
    if (view !== "overview" && view !== "offline" && view !== "online") throw new SalesReportError("Unknown report");
    const format = parameters.get("format") ?? "";
    if (format && format !== "csv" && format !== "pdf") throw new SalesReportError("Export format must be csv or pdf");
    const today = istDateString();
    const period = parseSalesPeriod(parameters, today);
    const branchParameter = parameters.get("branchId") ?? "";
    const requestedBranchId = branchParameter && branchParameter !== "all" ? Number(branchParameter) : null;

    return await withDomainDb(async (db) => {
      // Rejects a branch that is not this pharmacy's, or not the staff member's.
      const context = await resolveVendorBranchContext(db, { vendorId, actorProfileId: profile.id, requestedBranchId });
      const branchId = context.staffBranchId ?? requestedBranchId;
      const defaultBranch = context.branches.find((branch) => branch.isDefault) ?? context.branches[0];
      const scope = { vendorId, branchId, defaultBranchId: defaultBranch?.id ?? context.activeBranchId };
      const branches = context.branches.map((branch) => ({ id: branch.id, name: branch.name }));
      const common = { branches, branchId, canViewAllBranches: context.staffBranchId === null, today };

      const overview = view === "overview" ? await loadSalesOverview(db, scope, period) : null;
      const offline = view === "offline" ? await loadOfflineSales(db, scope, period, parseSalesListQuery(parameters, "offline"), Boolean(format)) : null;
      const online = view === "online" ? await loadOnlineSales(db, scope, period, parseSalesListQuery(parameters, "online"), Boolean(format)) : null;

      if (!format) return Response.json({ ...common, period, ...(overview ?? offline ?? online) }, { headers });

      const count = offline?.summary.count ?? online?.summary.count ?? 0;
      if (count > MAX_EXPORT_ROWS) throw new SalesReportError(`This report has ${count} rows. Choose a shorter date range (up to ${MAX_EXPORT_ROWS} rows can be exported).`, 413);
      const filters = [
        parameters.get("q") && `search "${parameters.get("q")}"`,
        parameters.get("payment") && parameters.get("payment") !== "all" && `payment ${parameters.get("payment")}`,
        parameters.get("status") && parameters.get("status") !== "all" && `status ${parameters.get("status")}`,
      ].filter(Boolean).join(", ");
      const document: ExportDocument = {
        title: TITLES[view],
        meta: [
          ["Period", `${period.from} to ${period.to}`],
          ["Branch", branchId === null ? "All branches" : branches.find((branch) => branch.id === branchId)?.name ?? String(branchId)],
          ...(view !== "overview" && filters ? [["Filters", filters] as [string, string]] : []),
          ["Currency", "INR"],
          ["Generated", `${indiaDateTime(new Date().toISOString())} IST`],
        ],
        tables: overview ? overviewTables(overview) : offline ? offlineTables(offline) : onlineTables(online!),
      };
      const audit = {
        vendorId, actorProfileId: profile.id, action: "sales_report.exported", entityType: "sales_report", entityId: view,
        after: { format, from: period.from, to: period.to, branchId }, requestId: request.headers.get("cf-ray") ?? "",
      };
      if (isPg(db)) await db.transaction((tx) => appendAuditEventInTransaction(tx, audit));
      else await appendAuditEvent(audit, db);

      const filename = `medby-${view}-sales-${period.from}-to-${period.to}.${format}`;
      const body = format === "csv" ? salesCsv(document) : (await salesPdf(document)) as unknown as BodyInit;
      return new Response(body, {
        headers: {
          ...headers,
          "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "X-Content-Type-Options": "nosniff",
        },
      });
    });
  } catch (error) {
    if (error instanceof SalesReportError) return Response.json({ error: error.message }, { status: error.status, headers });
    return errorResponse(error);
  }
}
