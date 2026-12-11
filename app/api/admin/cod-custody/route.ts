import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { errorResponse } from "../../../../lib/auth-server";
import { getAdminCodCustodyOverview, upsertCodCustodyPolicy } from "../../../../lib/cod-custody";
import { GlDomainError } from "../../../../lib/gl-shared";
import { listCashReceipts } from "../../../../lib/cod-receipts";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const admin = await requireAdminProfile(request);
    const url = new URL(request.url);
    const agentParam = url.searchParams.get("agentId")?.trim();
    const status = url.searchParams.get("status")?.trim() || undefined;
    const limitParam = url.searchParams.get("limit")?.trim();
    const agentId = agentParam ? Number(agentParam) : undefined;
    if (agentParam && (!Number.isInteger(agentId) || (agentId ?? 0) < 1)) {
      return Response.json({ error: "agentId filter is invalid" }, { status: 400, headers: NO_STORE });
    }
    const overview = await withDomainDb((db) =>
      getAdminCodCustodyOverview(db, {
        agentId,
        status,
        limit: limitParam ? Number(limitParam) : undefined,
      }),
    );
    const receipts = await withDomainDb((db) => listCashReceipts(db));
    return Response.json({ ...overview, receipts, viewerProfileId: admin.id }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdminProfile(request);
    const body = (await request.json()) as Record<string, unknown>;
    const policy = await withDomainDb((db) =>
      upsertCodCustodyPolicy({
        db,
        actorProfileId: admin.id,
        agentId: body.agentId === undefined || body.agentId === null || body.agentId === "" ? null : Number(body.agentId),
        maxCodCustodyPaise: Number(body.maxCodCustodyPaise),
        maxRemittanceAgeHours: Number(body.maxRemittanceAgeHours),
        autoBlockDispatch: Boolean(body.autoBlockDispatch),
        reason: body.reason ? String(body.reason) : "",
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json({ policy }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
