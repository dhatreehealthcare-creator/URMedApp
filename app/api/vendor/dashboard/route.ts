import { withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { istDateString } from "../../../../lib/date-controls";
import { requireVendorPermission } from "../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../lib/vendor-branches";
import { loadDashboard } from "../../../../lib/vendor-dashboard-metrics";

const privateResponseHeaders = { "Cache-Control": "private, no-store" };
const ALLOWED_DAYS = [7, 14, 30];

export async function GET(request: Request) {
  try {
    const { vendorId, profile } = await requireVendorPermission(request, "reports.read");
    const requestedDays = Number(new URL(request.url).searchParams.get("days") ?? 7);
    const days = ALLOWED_DAYS.includes(requestedDays) ? requestedDays : 7;

    const payload = await withDomainDb(async (db) => {
      const context = await resolveVendorBranchContext(db, { vendorId, actorProfileId: profile.id });
      const fallback = context.branches.find((branch) => branch.isDefault) ?? context.branches[0];
      const scope = { vendorId, staffBranchId: context.staffBranchId, defaultBranchId: fallback?.id ?? context.activeBranchId };
      return loadDashboard(db, scope, istDateString(), days);
    });
    return Response.json(payload, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
