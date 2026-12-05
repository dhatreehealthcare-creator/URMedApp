import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { errorResponse } from "../../../../../lib/auth-server";
import { getAdminCodRemittanceDetail } from "../../../../../lib/cod-custody";
import { GlDomainError } from "../../../../../lib/gl-shared";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdminProfile(request);
    const remittanceId = Number((await context.params).id);
    const detail = await withDomainDb((db) => getAdminCodRemittanceDetail(db, remittanceId));
    if (!detail) {
      return Response.json({ error: "COD remittance was not found" }, { status: 404, headers: NO_STORE });
    }
    return Response.json(detail, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
