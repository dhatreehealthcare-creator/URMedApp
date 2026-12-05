import { withDomainDb } from "../../../../../../db/runtime";
import { errorResponse } from "../../../../../../lib/auth-server";
import { recordOfflineRefundPayout, SalesReturnError } from "../../../../../../lib/sales-returns";
import { requireVendorPermission } from "../../../../../../lib/vendor-access";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "sale.write");
    const salesReturnId = Number((await context.params).id);
    const body = (await request.json()) as Record<string, unknown>;
    const result = await withDomainDb((db) => recordOfflineRefundPayout({
      db,
      vendorId,
      actorProfileId: profile.id,
      salesReturnId,
      amountPaise: Number(body.amountPaise),
      paymentMode: body.paymentMode,
      referenceNumber: body.referenceNumber,
      payoutDate: body.payoutDate,
      proofDocumentId: body.proofDocumentId,
      notes: body.notes,
      idempotencyKey: body.idempotencyKey
        ? String(body.idempotencyKey)
        : (request.headers.get("idempotency-key") ?? ""),
      requestId: request.headers.get("cf-ray") ?? "",
    }));
    return Response.json(result, {
      status: result.replayed ? 200 : 201,
      headers: NO_STORE,
    });
  } catch (error) {
    if (error instanceof SalesReturnError) {
      return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
