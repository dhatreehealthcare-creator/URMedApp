import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { listStoreLedgers, StoreLedgerError } from "../../../../lib/admin-store-ledgers";
import { errorResponse } from "../../../../lib/auth-server";

const noStore = { "Cache-Control": "private, no-store" };

/** Read-only: stores and a summary of their ledger entries. */
export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const result = await withDomainDb((db) => listStoreLedgers(db, new URL(request.url)));
    return Response.json(result, { headers: noStore });
  } catch (error) {
    if (error instanceof StoreLedgerError) return Response.json({ error: error.message }, { status: error.status, headers: noStore });
    return errorResponse(error);
  }
}
