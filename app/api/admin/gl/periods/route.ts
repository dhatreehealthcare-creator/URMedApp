import { getD1 } from "../../../../../db/d1";
import {
  type AccountingPeriodStatus,
  createAccountingPeriod,
  listAccountingPeriods,
  transitionAccountingPeriodStatus,
} from "../../../../../lib/accounting-periods";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import {
  glErrorResponse,
  glJson,
  parsePositiveInt,
  resolveAdminScopeFromBody,
  resolveAdminScopeFromQuery,
} from "../../../../../lib/gl-route";

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const url = new URL(request.url);
    const scope = resolveAdminScopeFromQuery(url);
    const statusParam = url.searchParams.get("status")?.trim();
    const periods = await listAccountingPeriods(getD1(), {
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      status: statusParam ? (statusParam as AccountingPeriodStatus) : undefined,
    });
    return glJson({ ...scope, periods });
  } catch (error) {
    return glErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const profile = await requireAdminProfile(request);
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "create").trim();
    const scope = resolveAdminScopeFromBody(body);
    const requestId = request.headers.get("cf-ray") ?? "";
    const db = getD1();

    if (action === "create") {
      const period = await createAccountingPeriod({
        db,
        entityScope: scope.entityScope,
        vendorId: scope.vendorId,
        periodCode: String(body.periodCode ?? ""),
        startDate: body.startDate ? String(body.startDate) : undefined,
        endDate: body.endDate ? String(body.endDate) : undefined,
        actorProfileId: profile.id,
        requestId,
      });
      return glJson({ period }, 201);
    }

    const statusMap: Record<string, AccountingPeriodStatus> = {
      soft_close: "soft_closed",
      close: "closed",
      reopen: "open",
    };
    const targetStatus = statusMap[action];
    if (!targetStatus) {
      return glJson({ error: "Accounting period action is invalid" }, 400);
    }

    const periodId = parsePositiveInt(String(body.periodId ?? ""), "periodId");
    const period = await transitionAccountingPeriodStatus({
      db,
      periodId,
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      targetStatus,
      reason: body.reason ? String(body.reason) : "",
      actorProfileId: profile.id,
      requestId,
    });
    return glJson({ period });
  } catch (error) {
    return glErrorResponse(error);
  }
}
