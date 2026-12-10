import { withDomainDb } from "../../../../../db/runtime";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import { loadStoreLedger, StoreLedgerError } from "../../../../../lib/admin-store-ledgers";
import { errorResponse } from "../../../../../lib/auth-server";

const noStore = { "Cache-Control": "private, no-store" };

/** Read-only: one store's ledger entries. Id 0 is the entries with no store. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdminProfile(request);
    const text = (await context.params).id;
    const id = Number(text);
    if (!/^\d{1,10}$/.test(text)) return Response.json({ error: "Choose a valid store" }, { status: 400, headers: noStore });
    const result = await withDomainDb((db) => loadStoreLedger(db, id, new URL(request.url)));
    return Response.json(result, { headers: noStore });
  } catch (error) {
    if (error instanceof StoreLedgerError) return Response.json({ error: error.message }, { status: error.status, headers: noStore });
    return errorResponse(error);
  }
}
