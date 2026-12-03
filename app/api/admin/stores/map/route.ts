import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { AdminStoreMapFilterError, loadAdminStoreMap } from "../../../../../lib/admin-store-map";
import { errorResponse } from "../../../../../lib/auth-server";

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const result = await withDomainDb((db) => loadAdminStoreMap(db, new URL(request.url)));
    return Response.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof AdminStoreMapFilterError) {
      return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "private, no-store" } });
    }
    return errorResponse(error);
  }
}
