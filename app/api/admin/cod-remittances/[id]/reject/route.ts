import { withDomainDb } from "../../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../../lib/admin-access";
import { errorResponse } from "../../../../../../lib/auth-server";
import { rejectCodRemittanceBatch } from "../../../../../../lib/cod-custody";
import { GlDomainError } from "../../../../../../lib/gl-shared";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdminProfile(request);
    const remittanceId = Number((await context.params).id);
    const body = (await request.json()) as Record<string, unknown>;
    const result = await withDomainDb((db) =>
      rejectCodRemittanceBatch({
        db,
        actorProfileId: admin.id,
        remittanceId,
        idempotencyKey: body.idempotencyKey ?? request.headers.get("idempotency-key") ?? "",
        reason: body.reason,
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
