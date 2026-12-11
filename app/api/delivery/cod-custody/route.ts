import { withDomainDb } from "../../../../db/runtime";
import { errorResponse, requireLocalProfile } from "../../../../lib/auth-server";
import { getDeliveryAgentCodCustodySummary } from "../../../../lib/cod-custody";
import { GlDomainError } from "../../../../lib/gl-shared";
import { listCashReceipts } from "../../../../lib/cod-receipts";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["delivery"]);
    const url = new URL(request.url);
    const limitParam = url.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : undefined;
    const summary = await withDomainDb((db) => getDeliveryAgentCodCustodySummary(db, profile.id, { limit }));
    const receipts = await withDomainDb((db) => listCashReceipts(db, profile.id));
    return Response.json({ ...summary, receipts }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
