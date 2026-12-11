import type { DbClient, DbTransaction } from "../db/client.ts";
import { UnsupportedD1TransactionError } from "../db/pg-errors.ts";
import { withDomainDb } from "../db/runtime.ts";
import {
  getIdentityVerificationStatus,
  getVendorAccessStatus,
  providerVerificationState,
  type IdentityVerificationStatus,
  type VendorAccessStatus,
} from "./identity-verification.ts";
import { claimRiderInvite } from "./riders.ts";
import { getRequiredRuntimeValue } from "./runtime-env.ts";
import { isTestAuthenticationEnabled, sha256, TEST_TOKEN_PREFIX } from "./test-auth.ts";
export { errorResponse } from "./api-errors.ts";

export type AuthDb = D1Database | DbClient | DbTransaction;
export type AuthDbOptions = {
  db?: AuthDb;
  connectionString?: string;
};

export type AuthUser = {
  id: string;
  email?: string;
  phone?: string;
  email_confirmed_at?: string | null;
  phone_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
};

export type LocalProfile = {
  id: number;
  authUserId: string;
  role: "customer" | "vendor" | "admin" | "delivery";
  name: string;
  email: string;
  phone: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  identityVerificationStatus: IdentityVerificationStatus;
  status: string;
  vendorId: number | null;
  vendorRegistrationStatus: string | null;
  vendorApprovalStatus: string | null;
  vendorComplianceStatus: string | null;
  vendorAccessStatus: VendorAccessStatus | null;
};

type StoredLocalProfile = Omit<LocalProfile,
  "emailVerified" | "phoneVerified" | "identityVerificationStatus" | "vendorAccessStatus"
> & {
  emailVerified: number | boolean;
  phoneVerified: number | boolean;
};

function isDbQueryable(db: AuthDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && typeof db.query === "function");
}

function isPgQueryable(db: AuthDb): db is DbClient | DbTransaction {
  return isDbQueryable(db) && db.engine === "postgres";
}

function assertD1Database(db: AuthDb): D1Database {
  if (isDbQueryable(db)) {
    throw new UnsupportedD1TransactionError(
      "D1 DbClient wrapper does not support direct D1 operations; pass D1Database or a PostgreSQL DbClient.",
    );
  }
  return db;
}

async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if ("isTransaction" in db && db.isTransaction === true) {
    return fn(db);
  }
  return (db as DbClient).transaction(fn);
}

export async function withResolvedAuthDb<T>(
  fn: (db: AuthDb) => Promise<T>,
  options?: AuthDbOptions,
): Promise<T> {
  if (options?.db) {
    return fn(options.db);
  }
  return withDomainDb((db) => fn(db), { connectionString: options?.connectionString });
}

function bearerToken(request: Request): string {
  const value = request.headers.get("authorization") ?? "";
  if (!value.startsWith("Bearer ")) throw new Response("Authentication required", { status: 401 });
  return value.slice(7).trim();
}

export async function requireAuthUser(request: Request, options?: AuthDbOptions): Promise<AuthUser> {
  const token = bearerToken(request);
  if (token.startsWith(TEST_TOKEN_PREFIX)) {
    if (!isTestAuthenticationEnabled()) {
      throw new Response("Your sign-in session is invalid or expired", { status: 401 });
    }
    const tokenHash = await sha256(token);
    const testUser = await withResolvedAuthDb(async (db) => {
      if (isPgQueryable(db)) {
        return db.queryOne<{
          id: string;
          email: string;
          phone: string;
          role: string;
          emailConfirmed: boolean;
          phoneConfirmed: boolean;
        }>(
          `
            SELECT p.auth_user_id AS "id", account.email, account.phone, p.role,
              account.email_confirmed AS "emailConfirmed", account.phone_confirmed AS "phoneConfirmed"
            FROM test_sessions session
            JOIN test_accounts account ON account.id = session.test_account_id
            JOIN account_profiles p ON p.id = account.profile_id
            WHERE session.token_hash = $1
              AND account.active = TRUE
              AND p.status = 'active'
              AND session.expires_at > NOW()
            LIMIT 1
          `,
          [tokenHash],
        );
      }
      const d1 = assertD1Database(db);
      return d1.prepare(`
        SELECT p.auth_user_id AS id, account.email, account.phone, p.role,
          account.email_confirmed AS emailConfirmed, account.phone_confirmed AS phoneConfirmed
        FROM test_sessions session
        JOIN test_accounts account ON account.id = session.test_account_id
        JOIN account_profiles p ON p.id = account.profile_id
        WHERE session.token_hash = ? AND account.active = 1 AND p.status = 'active'
          AND datetime(session.expires_at) > datetime('now') LIMIT 1
      `).bind(tokenHash).first<{
        id: string; email: string; phone: string; role: string;
        emailConfirmed: number; phoneConfirmed: number;
      }>();
    }, options);
    if (!testUser) throw new Response("Your test session is invalid or expired", { status: 401 });
    return {
      id: testUser.id, email: testUser.email, phone: testUser.phone ? `+91${testUser.phone}` : "",
      email_confirmed_at: testUser.emailConfirmed ? new Date().toISOString() : null,
      phone_confirmed_at: testUser.phoneConfirmed ? new Date().toISOString() : null,
      user_metadata: { role: testUser.role, test_account: true },
    };
  }
  let url: string;
  let anonKey: string;
  try {
    url = getRequiredRuntimeValue("SUPABASE_URL");
    anonKey = getRequiredRuntimeValue("SUPABASE_ANON_KEY");
  } catch (error) {
    throw new Response(error instanceof Error ? error.message : "Authentication is not configured", { status: 503 });
  }
  const response = await fetch(`${url.replace(/\/$/, "")}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Response("Your sign-in session is invalid or expired", { status: 401 });
  return response.json() as Promise<AuthUser>;
}

function hydrateLocalProfile(result: StoredLocalProfile): LocalProfile {
  const emailVerified = Boolean(result.emailVerified);
  const phoneVerified = Boolean(result.phoneVerified);
  return {
    ...result,
    vendorId: result.vendorId === null || result.vendorId === undefined ? null : Number(result.vendorId),
    emailVerified,
    phoneVerified,
    identityVerificationStatus: getIdentityVerificationStatus(emailVerified, phoneVerified),
    vendorAccessStatus: result.role === "vendor" ? getVendorAccessStatus({
      ...result,
      emailVerified,
      phoneVerified,
    }) : null,
  };
}

export async function getLocalProfile(authUserId: string, options?: AuthDbOptions): Promise<LocalProfile | null> {
  const result = await withResolvedAuthDb(async (db) => {
    if (isPgQueryable(db)) {
      return db.queryOne<StoredLocalProfile>(
        `
          SELECT p.id, p.auth_user_id AS "authUserId", p.role, p.name, p.email, p.phone,
            p.email_verified AS "emailVerified", p.phone_verified AS "phoneVerified", p.status,
            COALESCE(v.id, vs.vendor_id) AS "vendorId",
            COALESCE(v.registration_status, staff_vendor.registration_status) AS "vendorRegistrationStatus",
            COALESCE(v.approval_status, staff_vendor.approval_status) AS "vendorApprovalStatus",
            COALESCE(v.compliance_status, staff_vendor.compliance_status) AS "vendorComplianceStatus"
          FROM account_profiles p
          LEFT JOIN vendors v ON v.profile_id = p.id
          LEFT JOIN vendor_staff vs ON vs.profile_id = p.id AND vs.status = 'active'
          LEFT JOIN vendors staff_vendor ON staff_vendor.id = vs.vendor_id
          WHERE p.auth_user_id = $1
          LIMIT 1
        `,
        [authUserId],
      );
    }
    const d1 = assertD1Database(db);
    return d1.prepare(`
      SELECT p.id, p.auth_user_id AS authUserId, p.role, p.name, p.email, p.phone,
        p.email_verified AS emailVerified, p.phone_verified AS phoneVerified, p.status,
        COALESCE(v.id, vs.vendor_id) AS vendorId,
        COALESCE(v.registration_status, staff_vendor.registration_status) AS vendorRegistrationStatus,
        COALESCE(v.approval_status, staff_vendor.approval_status) AS vendorApprovalStatus,
        COALESCE(v.compliance_status, staff_vendor.compliance_status) AS vendorComplianceStatus
      FROM account_profiles p
      LEFT JOIN vendors v ON v.profile_id = p.id
      LEFT JOIN vendor_staff vs ON vs.profile_id = p.id AND vs.status = 'active'
      LEFT JOIN vendors staff_vendor ON staff_vendor.id = vs.vendor_id
      WHERE p.auth_user_id = ? LIMIT 1
    `).bind(authUserId).first<StoredLocalProfile>();
  }, options);
  if (!result) return null;
  return hydrateLocalProfile(result);
}

export async function synchronizeProviderIdentity(
  user: AuthUser,
  options?: AuthDbOptions,
): Promise<LocalProfile | null> {
  return withResolvedAuthDb(async (db) => {
    let profile = await getLocalProfile(user.id, { db });
    // A rider added by an administrator is linked the first time they sign in.
    if (!profile && await claimRiderInvite(db, user)) profile = await getLocalProfile(user.id, { db });
    if (!profile) return null;
    const verified = providerVerificationState(user);
    // Riders sign in by email, so the mobile number the administrator entered is kept.
    const provider = !verified.phone && profile.role === "delivery" ? { ...verified, phone: profile.phone } : verified;
    if (
      profile.email === provider.email
      && profile.phone === provider.phone
      && profile.emailVerified === provider.emailVerified
      && profile.phoneVerified === provider.phoneVerified
    ) return profile;

    if (isPgQueryable(db)) {
      return runInOptionalPgTransaction(db, async (tx) => {
        await tx.execute(
          `
            UPDATE account_profiles
            SET email = $1, phone = $2, email_verified = $3, phone_verified = $4, updated_at = NOW()
            WHERE auth_user_id = $5 AND status = 'active'
          `,
          [
            provider.email,
            provider.phone,
            provider.emailVerified,
            provider.phoneVerified,
            user.id,
          ],
        );
        return getLocalProfile(user.id, { db: tx });
      });
    }

    const d1 = assertD1Database(db);
    await d1.prepare(`UPDATE account_profiles SET email=?,phone=?,email_verified=?,phone_verified=?,updated_at=CURRENT_TIMESTAMP
      WHERE auth_user_id=? AND status='active'`).bind(
      provider.email,
      provider.phone,
      provider.emailVerified ? 1 : 0,
      provider.phoneVerified ? 1 : 0,
      user.id,
    ).run();
    return getLocalProfile(user.id, { db: d1 });
  }, options);
}

export async function requireLocalProfile(
  request: Request,
  allowedRoles?: LocalProfile["role"][],
  options: { allowIncompleteVendor?: boolean; db?: AuthDb; connectionString?: string } = {},
) {
  const token = bearerToken(request);
  const { user, profile } = await (async () => {
    if (token.startsWith(TEST_TOKEN_PREFIX)) {
      return withResolvedAuthDb(async (db) => {
        const resolvedUser = await requireAuthUser(request, { db });
        const resolvedProfile = await synchronizeProviderIdentity(resolvedUser, { db });
        return { user: resolvedUser, profile: resolvedProfile };
      }, options);
    }
    const resolvedUser = await requireAuthUser(request, options);
    const resolvedProfile = await synchronizeProviderIdentity(resolvedUser, options);
    return { user: resolvedUser, profile: resolvedProfile };
  })();

  if (!profile) throw new Response("Complete your Medby account profile first", { status: 403 });
  if (allowedRoles && !allowedRoles.includes(profile.role)) throw new Response("This account cannot perform that action", { status: 403 });
  if (profile.status !== "active") throw new Response("This account is not active", { status: 403 });
  if (profile.role === "customer" && (!profile.emailVerified || !profile.phoneVerified)) {
    throw new Response("Verify both the account email and mobile number before using customer operations", { status: 403 });
  }
  if (profile.role === "vendor" && profile.vendorAccessStatus !== "operational" && !options.allowIncompleteVendor) {
    throw new Response("Complete verified vendor onboarding and administrator review before using pharmacy operations", { status: 403 });
  }
  return { user, profile };
}
