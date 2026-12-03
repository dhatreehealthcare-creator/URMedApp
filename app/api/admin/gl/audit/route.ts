import { getD1 } from "../../../../../db/d1";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { listAccountingAuditLog } from "../../../../../lib/gl-posting";
import { glErrorResponse, glJson, resolveAdminScopeFromQuery } from "../../../../../lib/gl-route";

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const url = new URL(request.url);
    const scope = resolveAdminScopeFromQuery(url);
    const action = url.searchParams.get("action")?.trim() || undefined;
    const limitParam = url.searchParams.get("limit");
    const events = await listAccountingAuditLog(getD1(), {
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      action,
      limit: limitParam ? Number(limitParam) : undefined,
    });
    return glJson({ ...scope, events });
  } catch (error) {
    return glErrorResponse(error);
  }
}
