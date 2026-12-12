import { withDomainDb } from "../../../../db/runtime";
import { AccountDeletionError, deleteCustomerAccount } from "../../../../lib/account-deletion";
import { appendAuditEvent } from "../../../../lib/audit";
import { errorResponse, requireAuthUser, synchronizeProviderIdentity } from "../../../../lib/auth-server";
import { removeProviderLogin } from "../../../../lib/supabase-admin";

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
    // The data is gone. Now the login itself, so the password stops working and the email can be used again.
    const login = await removeProviderLogin(profile.authUserId);
    await appendAuditEvent({
      actorProfileId: profile.id, action: login === "removed" ? "account.login_removed" : "account.login_removal_pending",
      entityType: "account_profile", entityId: profile.id, after: { result: login }, requestId: request.headers.get("cf-ray") ?? "",
    }).catch(() => {});
    return privateJson({ deleted: true, loginRemoved: login === "removed" });
  } catch (error) {
    if (error instanceof AccountDeletionError) return privateJson({ error: error.message }, error.status);
    return errorResponse(error);
  }
}
