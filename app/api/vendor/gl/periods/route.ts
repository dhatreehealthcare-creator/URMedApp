import { getD1 } from "../../../../../db/d1";
import {
  type AccountingPeriodStatus,
  createAccountingPeriod,
  getAccountingPeriodById,
  listAccountingPeriods,
  transitionAccountingPeriodStatus,
} from "../../../../../lib/accounting-periods";
import { glErrorResponse, glJson, parsePositiveInt } from "../../../../../lib/gl-route";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

function assertVendorPayloadScope(body: Record<string, unknown>, vendorId: number) {
  if (body.entityScope && body.entityScope !== "vendor") {
    throw new Response("Vendor endpoints can only operate on vendor-scope accounting records", { status: 403 });
  }
  if (body.vendorId !== undefined && body.vendorId !== null && Number(body.vendorId) !== vendorId) {
    throw new Response("Cross-tenant vendorId is forbidden", { status: 403 });
  }
}

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "accounts.read");
    const statusParam = new URL(request.url).searchParams.get("status")?.trim();
    const periods = await listAccountingPeriods(getD1(), {
      entityScope: "vendor",
      vendorId,
      status: statusParam ? (statusParam as AccountingPeriodStatus) : undefined,
    });
    return glJson({ vendorId, periods });
  } catch (error) {
    return glErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "accounts.periods.manage");
    const body = (await request.json()) as Record<string, unknown>;
    assertVendorPayloadScope(body, vendorId);
    const action = String(body.action ?? "create").trim();
    const requestId = request.headers.get("cf-ray") ?? "";
    const db = getD1();

    if (action === "create") {
      const period = await createAccountingPeriod({
        db,
        entityScope: "vendor",
        vendorId,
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
    if (action === "reopen") {
      const existing = await getAccountingPeriodById(db, periodId, { entityScope: "vendor", vendorId });
      if (existing?.status === "closed") {
        throw new Response(
          "Closed accounting periods can only be reopened by an authorized company owner/admin",
          { status: 403 },
        );
      }
    }

    const period = await transitionAccountingPeriodStatus({
      db,
      periodId,
      entityScope: "vendor",
      vendorId,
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
