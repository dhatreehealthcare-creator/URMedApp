import { withDomainDb } from "../../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../../lib/admin-access";
import { errorResponse } from "../../../../../../lib/auth-server";
import { GlDomainError } from "../../../../../../lib/gl-shared";
import { rejectRazorpaySettlement } from "../../../../../../lib/razorpay-settlement";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdminProfile(request);
    const settlementId = Number((await context.params).id);
    if (!Number.isInteger(settlementId) || settlementId < 1) {
      return Response.json({ error: "Invalid settlement ID" }, { status: 400, headers: NO_STORE });
    }
    const body = (await request.json()) as Record<string, unknown>;
    const settlement = await withDomainDb((db) =>
      rejectRazorpaySettlement({
        db,
        actorProfileId: admin.id,
        settlementId,
        reason: String(body.reason ?? ""),
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json({ settlement }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
