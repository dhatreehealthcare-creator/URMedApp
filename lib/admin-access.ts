import { requireLocalProfile, type AuthDbOptions, type LocalProfile } from "./auth-server.ts";

export async function requireAdminProfile(request: Request, options?: AuthDbOptions): Promise<LocalProfile> {
  return (await requireLocalProfile(request, ["admin"], options)).profile;
}
