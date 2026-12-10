import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { loadAdminRegistrationDetail } from "../../../../../lib/admin-registration-detail";
import { errorResponse } from "../../../../../lib/auth-server";

const noStore = { "Cache-Control": "private, no-store" };

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdminProfile(request);
    const id = Number((await context.params).id);
    if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Choose a valid registration" }, { status: 400, headers: noStore });
    const detail = await withDomainDb((db) => loadAdminRegistrationDetail(db, id));
    if (!detail) return Response.json({ error: "Registration was not found" }, { status: 404, headers: noStore });
    return Response.json(detail, { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}
