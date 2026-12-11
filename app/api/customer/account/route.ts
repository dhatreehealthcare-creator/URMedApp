import { withDomainDb } from "../../../../db/runtime";
import { AccountDeletionError, deleteCustomerAccount } from "../../../../lib/account-deletion";
import { errorResponse, requireAuthUser, synchronizeProviderIdentity } from "../../../../lib/auth-server";

const privateJson = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** Deletes the signed-in customer's own account. Works even if their phone or email is not yet verified. */
export async function DELETE(request: Request) {
  try {
    const user = await requireAuthUser(request);
    const profile = await synchronizeProviderIdentity(user);
    if (!profile || profile.status !== "active") return privateJson({ error: "There is no active account to delete" }, 403);
    if (profile.role !== "customer") return privateJson({ error: "Only customer accounts can be deleted here. Ask a Medby administrator." }, 403);
    const body = await request.json().catch(() => ({})) as Record<string, unknown>;
    if (body.confirm !== "DELETE") return privateJson({ error: "Type DELETE to confirm" }, 400);
    await withDomainDb((db) => deleteCustomerAccount(db, profile, request.headers.get("cf-ray") ?? ""));
    return privateJson({ deleted: true });
  } catch (error) {
    if (error instanceof AccountDeletionError) return privateJson({ error: error.message }, error.status);
    return errorResponse(error);
  }
}
