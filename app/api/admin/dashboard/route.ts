import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { AdminDashboardError, loadAdminDashboard, parseDashboardQuery } from "../../../../lib/admin-dashboard-metrics";
import { errorResponse } from "../../../../lib/auth-server";

const noStore = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const query = parseDashboardQuery(new URL(request.url).searchParams);
    const result = await withDomainDb((db) => loadAdminDashboard(db, query));
    return Response.json(result, { headers: noStore });
  } catch (error) {
    if (error instanceof AdminDashboardError) return Response.json({ error: error.message }, { status: error.status, headers: noStore });
    return errorResponse(error);
  }
}
