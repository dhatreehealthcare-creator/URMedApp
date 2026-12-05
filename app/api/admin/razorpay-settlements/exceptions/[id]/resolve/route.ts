import { withDomainDb } from "../../../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../../../lib/admin-access";
import { errorResponse } from "../../../../../../../lib/auth-server";
import { GlDomainError } from "../../../../../../../lib/gl-shared";
import { resolveRazorpaySettlementException } from "../../../../../../../lib/razorpay-settlement";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdminProfile(request);
    const exceptionId = Number((await context.params).id);
    if (!Number.isInteger(exceptionId) || exceptionId < 1) {
      return Response.json({ error: "Invalid exception ID" }, { status: 400, headers: NO_STORE });
    }
    const body = (await request.json()) as Record<string, unknown>;
    const settlement = await withDomainDb((conn) =>
      resolveRazorpaySettlementException({
        db: conn,
        actorProfileId: admin.id,
        exceptionId,
        resolutionAction: String(body.resolutionAction ?? "") as
          | "matched_manually"
          | "adjusted_to_5990"
          | "adjusted_to_4330"
          | "gst_evidence_verified"
          | "dismissed_rejected",
        reason: String(body.reason ?? ""),
        resolutionDate: body.resolutionDate ? String(body.resolutionDate) : undefined,
        orderId: body.orderId !== undefined && body.orderId !== null && body.orderId !== "" ? Number(body.orderId) : null,
        paymentRefundId:
          body.paymentRefundId !== undefined && body.paymentRefundId !== null && body.paymentRefundId !== ""
            ? Number(body.paymentRefundId)
            : null,
        supplierGstin: body.supplierGstin ? String(body.supplierGstin) : null,
        taxInvoiceNumber: body.taxInvoiceNumber ? String(body.taxInvoiceNumber) : null,
        taxInvoiceDate: body.taxInvoiceDate ? String(body.taxInvoiceDate) : null,
        cgstFeePaise:
          body.cgstFeePaise !== undefined && body.cgstFeePaise !== null && body.cgstFeePaise !== ""
            ? Number(body.cgstFeePaise)
            : undefined,
        sgstFeePaise:
          body.sgstFeePaise !== undefined && body.sgstFeePaise !== null && body.sgstFeePaise !== ""
            ? Number(body.sgstFeePaise)
            : undefined,
        igstFeePaise:
          body.igstFeePaise !== undefined && body.igstFeePaise !== null && body.igstFeePaise !== ""
            ? Number(body.igstFeePaise)
            : undefined,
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
