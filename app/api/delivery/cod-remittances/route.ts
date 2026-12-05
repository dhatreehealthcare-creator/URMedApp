import { withDomainDb } from "../../../../db/runtime";
import { errorResponse, requireLocalProfile } from "../../../../lib/auth-server";
import { submitCodRemittanceBatch } from "../../../../lib/cod-custody";
import { GlDomainError } from "../../../../lib/gl-shared";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["delivery"]);
    const body = (await request.json()) as Record<string, unknown>;
    const result = await withDomainDb((db) =>
      submitCodRemittanceBatch({
        db,
        actorProfileId: profile.id,
        idempotencyKey: body.idempotencyKey ?? request.headers.get("idempotency-key") ?? "",
        collectionIds: Array.isArray(body.collectionIds) ? body.collectionIds : [],
        claimedAmountPaise: body.claimedAmountPaise,
        depositMode: body.depositMode,
        depositReference: body.depositReference,
        depositTimestamp: body.depositTimestamp,
        proofDocumentId: body.proofDocumentId,
        notes: body.notes,
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json(result, {
      status: result.replayed ? 200 : 201,
      headers: NO_STORE,
    });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
