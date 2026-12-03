import { getD1 } from "../../../../../db/d1";
import { listAccountingAuditLog } from "../../../../../lib/gl-posting";
import { glErrorResponse, glJson } from "../../../../../lib/gl-route";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "accounts.audit.read");
    const url = new URL(request.url);
    const action = url.searchParams.get("action")?.trim() || undefined;
    const limitParam = url.searchParams.get("limit");
    const events = await listAccountingAuditLog(getD1(), {
      entityScope: "vendor",
      vendorId,
      action,
      limit: limitParam ? Number(limitParam) : undefined,
    });
    return glJson({ vendorId, events });
  } catch (error) {
    return glErrorResponse(error);
  }
}
