import { withDomainDb } from "../../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../../lib/admin-access";
import { errorResponse } from "../../../../../../lib/auth-server";
import { GlDomainError } from "../../../../../../lib/gl-shared";
import { verifyAndPostRazorpaySettlement } from "../../../../../../lib/razorpay-settlement";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdminProfile(request);
    const settlementId = Number((await context.params).id);
    if (!Number.isInteger(settlementId) || settlementId < 1) {
      return Response.json({ error: "Invalid settlement ID" }, { status: 400, headers: NO_STORE });
    }
    const body = (await request.json()) as Record<string, unknown>;
    const result = await withDomainDb((db) =>
      verifyAndPostRazorpaySettlement({
        db,
        actorProfileId: admin.id,
        settlementId,
        idempotencyKey: body.idempotencyKey
          ? String(body.idempotencyKey)
          : (request.headers.get("idempotency-key") ?? undefined),
        bankStatementRef: String(body.bankStatementRef ?? ""),
        verificationDate: body.verificationDate ? String(body.verificationDate) : undefined,
        taxInvoiceNumber: body.taxInvoiceNumber ? String(body.taxInvoiceNumber) : undefined,
        taxInvoiceDate: body.taxInvoiceDate ? String(body.taxInvoiceDate) : undefined,
        notes: body.notes ? String(body.notes) : undefined,
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
