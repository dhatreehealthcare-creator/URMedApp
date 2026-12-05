import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { errorResponse } from "../../../../../lib/auth-server";
import { GlDomainError } from "../../../../../lib/gl-shared";
import {
  getAdminRazorpaySettlementDetail,
  type SettlementGstr2bStatus,
  updateSettlementGstr2bStatus,
} from "../../../../../lib/razorpay-settlement";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdminProfile(request);
    const settlementId = Number((await context.params).id);
    if (!Number.isInteger(settlementId) || settlementId < 1) {
      return Response.json({ error: "Invalid settlement ID" }, { status: 400, headers: NO_STORE });
    }
    const detail = await withDomainDb((conn) => getAdminRazorpaySettlementDetail(conn, settlementId));
    return Response.json(detail, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdminProfile(request);
    const settlementId = Number((await context.params).id);
    if (!Number.isInteger(settlementId) || settlementId < 1) {
      return Response.json({ error: "Invalid settlement ID" }, { status: 400, headers: NO_STORE });
    }
    const body = (await request.json()) as Record<string, unknown>;
    const updated = await withDomainDb((conn) =>
      updateSettlementGstr2bStatus({
        db: conn,
        actorProfileId: admin.id,
        settlementId,
        gstr2bStatus: String(body.gstr2bStatus ?? "") as SettlementGstr2bStatus,
        taxInvoiceNumber: body.taxInvoiceNumber !== undefined ? String(body.taxInvoiceNumber) : undefined,
        taxInvoiceDate: body.taxInvoiceDate !== undefined ? (body.taxInvoiceDate ? String(body.taxInvoiceDate) : null) : undefined,
        reason: body.reason ? String(body.reason) : undefined,
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json({ settlement: updated }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
