import { getRuntimeEnv } from "./runtime-env.ts";

export type LoginRemoval = "removed" | "not_configured" | "failed";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Removes a person's sign-in from the identity provider, so the email and mobile
 * number are free to use again and the old password stops working.
 *
 * Needs the provider's service key, set as the SUPABASE_SERVICE_ROLE_KEY secret.
 * It never leaves this function and is never logged. A login that is already
 * gone counts as removed. Any other trouble returns "failed" and the caller keeps
 * going: the account data is already anonymised, so the old login reaches nothing.
 */
export async function removeProviderLogin(authUserId: string): Promise<LoginRemoval> {
  const env = getRuntimeEnv();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const baseUrl = env.SUPABASE_URL?.trim();
  if (!serviceKey || !baseUrl) return "not_configured";
  // The id goes into a URL, so only a real UUID is allowed through.
  if (!UUID.test(authUserId)) return "failed";
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/auth/v1/admin/users/${authUserId}`, {
      method: "DELETE",
      // The newer "secret" keys (sb_secret_...) go in apikey only; the older service_role key also goes in Authorization.
      headers: serviceKey.startsWith("sb_secret_") ? { apikey: serviceKey } : { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      signal: AbortSignal.timeout(8000),
    });
    return response.ok || response.status === 404 ? "removed" : "failed";
  } catch {
    return "failed";
  }
}
