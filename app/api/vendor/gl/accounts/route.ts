import { getD1 } from "../../../../../db/d1";
import { listChartOfAccounts } from "../../../../../lib/chart-of-accounts";
import { glErrorResponse, glJson } from "../../../../../lib/gl-route";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

export async function GET(request: Request) {
  try {
    await requireVendorPermission(request, "accounts.read");
    const url = new URL(request.url);
    const activeOnly = url.searchParams.get("activeOnly") !== "false";
    const includeGroups = url.searchParams.get("includeGroups") !== "false";
    const accounts = await listChartOfAccounts(getD1(), {
      entityScope: "vendor",
      activeOnly,
      includeGroups,
    });
    return glJson({ accounts });
  } catch (error) {
    return glErrorResponse(error);
  }
}
