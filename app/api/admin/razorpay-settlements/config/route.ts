import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { errorResponse } from "../../../../../lib/auth-server";
import { GlDomainError } from "../../../../../lib/gl-shared";
import {
  getRazorpaySettlementConfig,
  updateRazorpaySettlementConfig,
} from "../../../../../lib/razorpay-settlement";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const config = await withDomainDb((conn) => getRazorpaySettlementConfig(conn));
    return Response.json({ config }, { headers: NO_STORE });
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
    const config = await withDomainDb((conn) =>
      updateRazorpaySettlementConfig({
        db: conn,
        actorProfileId: admin.id,
        platformStateCode: body.platformStateCode !== undefined ? String(body.platformStateCode) : undefined,
        razorpaySupplierGstin: body.razorpaySupplierGstin !== undefined ? String(body.razorpaySupplierGstin) : undefined,
        autoSyncEnabled: body.autoSyncEnabled !== undefined ? Boolean(body.autoSyncEnabled) : undefined,
        reason: body.reason ? String(body.reason) : undefined,
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json({ config }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof GlDomainError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    }
    return errorResponse(error);
  }
}
