import { withDomainDb } from "../../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../../lib/admin-access";
import { errorResponse } from "../../../../../../lib/auth-server";
import { recordCashReceipt } from "../../../../../../lib/cod-receipts";
import { GlDomainError } from "../../../../../../lib/gl-shared";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdminProfile(request);
    const remittanceId = Number((await context.params).id);
    const body = (await request.json()) as Record<string, unknown>;
    const receipt = await withDomainDb((db) => recordCashReceipt({
      db,
      adminProfileId: admin.id,
      remittanceId,
      receivedAmountPaise: body.receivedAmountPaise,
      notes: body.notes,
      requestId: request.headers.get("cf-ray") ?? "",
    }));
    return Response.json(receipt, { status: 201, headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
