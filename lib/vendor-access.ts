import type { DbClient, DbTransaction } from "../db/client.ts";
import { UnsupportedD1TransactionError } from "../db/pg-errors.ts";
import {
  requireLocalProfile,
  withResolvedAuthDb,
  type AuthDb,
  type AuthDbOptions,
  type LocalProfile,
} from "./auth-server.ts";

export type VendorPermission =
  | "profile.manage"
  | "licence.manage"
  | "staff.manage"
  | "inventory.read"
  | "inventory.write"
  | "product.submit"
  | "purchase.write"
  | "sale.write"
  | "prescription.review"
  | "reports.read"
  | "accounts.read"
  | "accounts.write"
  | "accounts.periods.manage"
  | "accounts.reverse"
  | "accounts.audit.read";

const rolePermissions: Record<string, VendorPermission[]> = {
  owner: [
    "profile.manage",
    "licence.manage",
    "staff.manage",
    "inventory.read",
    "inventory.write",
    "product.submit",
    "purchase.write",
    "sale.write",
    "prescription.review",
    "reports.read",
    "accounts.read",
    "accounts.write",
    "accounts.periods.manage",
    "accounts.reverse",
    "accounts.audit.read",
  ],
  pharmacist: ["inventory.read", "product.submit", "sale.write", "prescription.review", "reports.read"],
  counter_staff: ["inventory.read", "sale.write"],
  inventory_manager: ["inventory.read", "inventory.write", "purchase.write", "reports.read"],
  delivery_coordinator: ["reports.read"],
};

type StaffAccess = { staffRole: string; permissionsJson: unknown };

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

function parseExtraPermissions(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === "string");
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      return [];
    }
  }
  return [];
}

async function queryVendorOwnerProfileId(db: AuthDb, vendorId: number): Promise<number | null> {
  if (isPgQueryable(db)) {
    const row = await db.queryOne<{ profileId: number | null }>(
      `SELECT profile_id AS "profileId" FROM vendors WHERE id = $1 LIMIT 1`,
      [vendorId],
    );
    return row?.profileId ?? null;
  }
  const d1 = assertD1Database(db);
  const vendor = await d1
    .prepare("SELECT profile_id AS profileId FROM vendors WHERE id = ? LIMIT 1")
    .bind(vendorId)
    .first<{ profileId: number | null }>();
  return vendor?.profileId ?? null;
}

async function queryActiveVendorStaff(
  db: AuthDb,
  vendorId: number,
  profileId: number,
): Promise<StaffAccess | null> {
  if (isPgQueryable(db)) {
    return db.queryOne<StaffAccess>(
      `
        SELECT staff_role AS "staffRole", permissions_json AS "permissionsJson"
        FROM vendor_staff
        WHERE vendor_id = $1 AND profile_id = $2 AND status = 'active'
        LIMIT 1
      `,
      [vendorId, profileId],
    );
  }
  const d1 = assertD1Database(db);
  return d1.prepare(`
    SELECT staff_role AS staffRole, permissions_json AS permissionsJson
    FROM vendor_staff WHERE vendor_id = ? AND profile_id = ? AND status = 'active' LIMIT 1
  `).bind(vendorId, profileId).first<StaffAccess>();
}

export async function requireVendorOnboardingAccess(
  request: Request,
  options?: AuthDbOptions,
): Promise<{ profile: LocalProfile; vendorId: number }> {
  return withResolvedAuthDb(async (db) => {
    const { profile } = await requireLocalProfile(request, ["vendor"], {
      allowIncompleteVendor: true,
      db,
    });
    if (!profile.vendorId) throw new Response("This account is not attached to a pharmacy", { status: 403 });
    const ownerProfileId = await queryVendorOwnerProfileId(db, profile.vendorId);
    if (ownerProfileId !== profile.id) throw new Response("Only the pharmacy owner can complete vendor onboarding", { status: 403 });
    return { profile, vendorId: profile.vendorId };
  }, options);
}

export async function requireVendorPermission(
  request: Request,
  permission: VendorPermission,
  authenticated?: { profile: LocalProfile },
  options?: AuthDbOptions,
): Promise<{ profile: LocalProfile; vendorId: number; staffRole: string }> {
  const resolvedAuth = options
    ? authenticated ?? await requireLocalProfile(request, ["vendor"], options)
    : authenticated ?? await requireLocalProfile(request, ["vendor"]);

  return withResolvedAuthDb(async (db) => {
    const { profile } = resolvedAuth;
    if (profile.role !== "vendor" || profile.status !== "active") {
      throw new Response("This account cannot perform that action", { status: 403 });
    }
    if (!profile.vendorId) throw new Response("This account is not attached to a pharmacy", { status: 403 });
    if (profile.vendorAccessStatus !== "operational") {
      throw new Response("Complete verified vendor onboarding and administrator review before using pharmacy operations", { status: 403 });
    }
    const ownerProfileId = await queryVendorOwnerProfileId(db, profile.vendorId);
    if (ownerProfileId === profile.id) return { profile, vendorId: profile.vendorId, staffRole: "owner" };
    const staff = await queryActiveVendorStaff(db, profile.vendorId, profile.id);
    if (!staff) throw new Response("Your pharmacy staff access is inactive", { status: 403 });
    const extra = parseExtraPermissions(staff.permissionsJson);
    if (![...(rolePermissions[staff.staffRole] ?? []), ...extra].includes(permission)) {
      throw new Response("Your pharmacy role cannot perform that action", { status: 403 });
    }
    return { profile, vendorId: profile.vendorId, staffRole: staff.staffRole };
  }, options);
}
