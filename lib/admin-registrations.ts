import type { DbClient } from "../db/client.ts";

function isPostgres(database: D1Database | DbClient): database is DbClient {
  return "engine" in database && database.engine === "postgres";
}

export const REGISTRATION_ROLES = ["all", "vendor", "customer", "delivery", "admin"] as const;
export const REGISTRATION_STATUSES = ["all", "active", "inactive", "suspended"] as const;

/**
 * The one status shown for a registration. Approval applies only to pharmacies;
 * customers have no approval step, only verification.
 *   suspended   the account or its pharmacy is suspended
 *   inactive    the account is switched off
 *   rejected    pharmacy: approval or compliance was rejected
 *   approved    pharmacy: approved and compliance verified
 *   pending     pharmacy: submitted and waiting for review
 *   incomplete  pharmacy: registration not submitted
 *   unverified  customer: email or phone not yet verified
 *   active      everyone else
 */
export const REGISTRATION_STATES = ["approved", "pending", "rejected", "incomplete", "active", "unverified", "suspended", "inactive"] as const;
export type RegistrationState = typeof REGISTRATION_STATES[number];
export const REGISTRATION_STATE_BADGES: Record<RegistrationState, { label: string; tone: string }> = {
  approved: { label: "Approved", tone: "green" },
  pending: { label: "Pending", tone: "amber" },
  rejected: { label: "Rejected", tone: "red" },
  incomplete: { label: "Incomplete", tone: "grey" },
  active: { label: "Active", tone: "green" },
  unverified: { label: "Unverified", tone: "amber" },
  suspended: { label: "Suspended", tone: "red" },
  inactive: { label: "Inactive", tone: "grey" },
};

/** The town or area at the end of a free-text address, without PIN code or country. */
export function shortLocation(address: unknown) {
  const parts = String(address ?? "").split(/[,\n]/)
    .map((part) => part.replace(/\b\d{3}\s?\d{3}\b/g, "").replace(/[-–\s]+$/g, "").trim())
    .filter((part) => part && !/^india$/i.test(part));
  return parts.at(-1)?.slice(0, 40) ?? "";
}

export class AdminRegistrationFilterError extends Error {
  readonly status = 400;

  constructor(message = "A registration filter is invalid") {
    super(message);
    this.name = "AdminRegistrationFilterError";
  }
}

function enumFilter<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  if (!value) return fallback;
  if (!allowed.includes(value as T)) throw new AdminRegistrationFilterError();
  return value as T;
}

function integer(value: string | null, fallback: number, minimum: number, maximum: number) {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) throw new AdminRegistrationFilterError();
  return parsed;
}

function optionalDate(value: string | null) {
  const normalized = String(value ?? "").trim();
  if (!normalized) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) throw new AdminRegistrationFilterError("Registration dates must use YYYY-MM-DD");
  const date = new Date(`${normalized}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== normalized) {
    throw new AdminRegistrationFilterError("Registration dates must use YYYY-MM-DD");
  }
  return normalized;
}

function searchPattern(value: string) {
  return `%${value.toLowerCase().replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
}

type RegistrationRow = {
  profileId: number;
  role: "vendor" | "customer" | "delivery" | "admin";
  name: string;
  email: string;
  phone: string;
  emailVerified: number;
  phoneVerified: number;
  accountStatus: string;
  registeredAt: string;
  vendorId: number | null;
  businessName: string;
  registrationStatus: string;
  approvalStatus: string;
  complianceStatus: string;
  state: RegistrationState;
  address: string;
};

export async function listAdminRegistrations(database: D1Database | DbClient, url: URL, only: { profileId?: number } = {}) {
  const role = enumFilter(url.searchParams.get("role"), REGISTRATION_ROLES, "all");
  const status = enumFilter(url.searchParams.get("status"), REGISTRATION_STATUSES, "all");
  const query = String(url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const state = enumFilter(url.searchParams.get("state"), ["all", ...REGISTRATION_STATES] as const, "all");
  const location = String(url.searchParams.get("location") ?? "").trim().slice(0, 60);
  const profileId = only.profileId ?? 0;
  const dateFrom = optionalDate(url.searchParams.get("dateFrom"));
  const dateTo = optionalDate(url.searchParams.get("dateTo"));
  if (dateFrom && dateTo && dateFrom > dateTo) throw new AdminRegistrationFilterError("Registration start date must not be after its end date");
  const page = integer(url.searchParams.get("page"), 1, 1, 100_000);
  const pageSize = integer(url.searchParams.get("pageSize"), 25, 5, 100);
  const search = searchPattern(query);
  const place = searchPattern(location);
  const common = `WITH base AS (
      SELECT profile.id AS profileId,profile.role,profile.name,profile.email,profile.phone,
        profile.email_verified AS emailVerified,profile.phone_verified AS phoneVerified,
        profile.status AS profileStatus,profile.created_at AS registeredAt,
        COALESCE(owner_vendor.id,(SELECT staff.vendor_id FROM vendor_staff staff
          WHERE staff.profile_id=profile.id AND staff.status='active' ORDER BY staff.id DESC LIMIT 1)) AS vendorId
      FROM account_profiles profile LEFT JOIN vendors owner_vendor ON owner_vendor.profile_id=profile.id
    ), registrations AS (
      SELECT base.profileId,base.role,base.name,base.email,base.phone,base.emailVerified,base.phoneVerified,
        CASE WHEN base.profileStatus<>'active' THEN base.profileStatus
          WHEN vendor.suspended_at IS NOT NULL THEN 'suspended' ELSE 'active' END AS accountStatus,
        base.registeredAt,base.vendorId,COALESCE(vendor.business_name,'') AS businessName,
        COALESCE(vendor.registration_status,'') AS registrationStatus,
        COALESCE(vendor.approval_status,'') AS approvalStatus,
        COALESCE(vendor.compliance_status,'') AS complianceStatus,
        CASE WHEN base.role='vendor' THEN COALESCE(vendor.address,'')
          ELSE COALESCE((SELECT home.address FROM customer_addresses home WHERE home.profile_id=base.profileId
            ORDER BY home.is_default DESC,home.id DESC LIMIT 1),'') END AS address
      FROM base LEFT JOIN vendors vendor ON vendor.id=base.vendorId
    ), stated AS (
      SELECT registrations.*, CASE
          WHEN accountStatus='suspended' THEN 'suspended'
          WHEN accountStatus<>'active' THEN 'inactive'
          WHEN role='vendor' AND (approvalStatus='rejected' OR complianceStatus='rejected') THEN 'rejected'
          WHEN role='vendor' AND approvalStatus='approved' AND complianceStatus='verified' THEN 'approved'
          WHEN role='vendor' AND registrationStatus='submitted' THEN 'pending'
          WHEN role='vendor' THEN 'incomplete'
          WHEN role='customer' AND NOT (emailVerified AND phoneVerified) THEN 'unverified'
          ELSE 'active' END AS state
      FROM registrations
    ), matched AS (
      SELECT * FROM stated WHERE (?='all' OR role=?) AND (?='all' OR accountStatus=?)
        AND (?='' OR date(registeredAt,'+330 minutes')>=date(?)) AND (?='' OR date(registeredAt,'+330 minutes')<=date(?))
        AND (?='' OR lower(name) LIKE ? ESCAPE '\\' OR lower(email) LIKE ? ESCAPE '\\'
          OR lower(phone) LIKE ? ESCAPE '\\' OR lower(businessName) LIKE ? ESCAPE '\\')
        AND (?='' OR lower(address) LIKE ? ESCAPE '\\')
        AND (?=0 OR profileId=?)
    ), filtered AS (
      SELECT * FROM matched WHERE (?='all' OR state=?)
    )`;
  const binds = [role, role, status, status, dateFrom, dateFrom, dateTo, dateTo,
    query, search, search, search, search, location, place, profileId, profileId, state, state];
  let rows: { results: RegistrationRow[] };
  let totalRow: { total: number } | null;
  let counts: Record<string, number> | null;
  let stateRows: { state: string; total: number }[];
  let roleRows: { role: string; total: number }[];
  if (isPostgres(database)) {
    const pgCommon = `WITH base AS (
      SELECT profile.id AS profile_id, profile.role, profile.name, profile.email, profile.phone,
        profile.email_verified, profile.phone_verified, profile.status AS profile_status,
        profile.created_at AS registered_at,
        COALESCE(owner_vendor.id, (SELECT staff.vendor_id FROM vendor_staff staff
          WHERE staff.profile_id = profile.id AND staff.status = 'active'
          ORDER BY staff.id DESC LIMIT 1)) AS vendor_id
      FROM account_profiles profile LEFT JOIN vendors owner_vendor ON owner_vendor.profile_id = profile.id
    ), registrations AS (
      SELECT base.*, CASE WHEN base.profile_status <> 'active' THEN base.profile_status
        WHEN vendor.suspended_at IS NOT NULL THEN 'suspended' ELSE 'active' END AS account_status,
        COALESCE(vendor.business_name, '') AS business_name,
        COALESCE(vendor.registration_status, '') AS registration_status,
        COALESCE(vendor.approval_status, '') AS approval_status,
        COALESCE(vendor.compliance_status, '') AS compliance_status,
        CASE WHEN base.role = 'vendor' THEN COALESCE(vendor.address, '')
          ELSE COALESCE((SELECT home.address FROM customer_addresses home WHERE home.profile_id = base.profile_id
            ORDER BY home.is_default DESC, home.id DESC LIMIT 1), '') END AS address
      FROM base LEFT JOIN vendors vendor ON vendor.id = base.vendor_id
    ), stated AS (
      SELECT registrations.*, CASE
          WHEN account_status = 'suspended' THEN 'suspended'
          WHEN account_status <> 'active' THEN 'inactive'
          WHEN role = 'vendor' AND (approval_status = 'rejected' OR compliance_status = 'rejected') THEN 'rejected'
          WHEN role = 'vendor' AND approval_status = 'approved' AND compliance_status = 'verified' THEN 'approved'
          WHEN role = 'vendor' AND registration_status = 'submitted' THEN 'pending'
          WHEN role = 'vendor' THEN 'incomplete'
          WHEN role = 'customer' AND NOT (email_verified AND phone_verified) THEN 'unverified'
          ELSE 'active' END AS state
      FROM registrations
    ), matched AS (
      SELECT * FROM stated WHERE ($1::text = 'all' OR role = $1)
        AND ($2::text = 'all' OR account_status = $2)
        AND ($3::text = '' OR (registered_at AT TIME ZONE 'Asia/Kolkata')::date >= NULLIF($3, '')::date)
        AND ($4::text = '' OR (registered_at AT TIME ZONE 'Asia/Kolkata')::date <= NULLIF($4, '')::date)
        AND ($5::text = '' OR lower(name) LIKE $6 ESCAPE '\\'
          OR lower(email) LIKE $6 ESCAPE '\\' OR lower(phone) LIKE $6 ESCAPE '\\'
          OR lower(business_name) LIKE $6 ESCAPE '\\')
        AND ($7::text = '' OR lower(address) LIKE $8 ESCAPE '\\')
        AND ($9::bigint = 0 OR profile_id = $9)
    ), filtered AS (
      SELECT * FROM matched WHERE ($10::text = 'all' OR state = $10)
    )`;
    const pgBinds = [role, status, dateFrom, dateTo, query, search, location, place, profileId, state];
    const pgRows = await database.query<RegistrationRow>(`${pgCommon}
      SELECT profile_id AS "profileId", role, name, email, phone,
        email_verified::integer AS "emailVerified", phone_verified::integer AS "phoneVerified",
        account_status AS "accountStatus", registered_at AS "registeredAt",
        vendor_id AS "vendorId", business_name AS "businessName",
        registration_status AS "registrationStatus", approval_status AS "approvalStatus",
        compliance_status AS "complianceStatus", state, address
      FROM filtered ORDER BY registered_at DESC, profile_id DESC LIMIT $11 OFFSET $12`,
      [...pgBinds, pageSize, (page - 1) * pageSize]);
    rows = { results: pgRows.rows };
    counts = await database.queryOne<Record<string, number>>(`${pgCommon} SELECT COUNT(*)::integer AS total,
      COUNT(*) FILTER (WHERE role = 'vendor')::integer AS vendors,
      COUNT(*) FILTER (WHERE role = 'customer')::integer AS customers,
      COUNT(*) FILTER (WHERE role = 'delivery')::integer AS delivery,
      COUNT(*) FILTER (WHERE role = 'admin')::integer AS administrators,
      COUNT(*) FILTER (WHERE account_status = 'active')::integer AS active,
      COUNT(*) FILTER (WHERE account_status = 'inactive')::integer AS inactive,
      COUNT(*) FILTER (WHERE account_status = 'suspended')::integer AS suspended
      FROM filtered`, pgBinds);
    totalRow = counts ? { total: counts.total } : null;
    stateRows = (await database.query<{ state: string; total: number }>(`${pgCommon}
      SELECT state, COUNT(*)::integer AS total FROM matched GROUP BY state`, pgBinds)).rows;
    roleRows = (await database.query<{ role: string; total: number }>("SELECT role, COUNT(*)::integer AS total FROM account_profiles GROUP BY role")).rows;
  } else {
    [rows, totalRow, counts] = await Promise.all([
      database.prepare(`${common} SELECT * FROM filtered ORDER BY datetime(registeredAt) DESC,profileId DESC LIMIT ? OFFSET ?`)
        .bind(...binds, pageSize, (page - 1) * pageSize).all<RegistrationRow>(),
      database.prepare(`${common} SELECT COUNT(*) AS total FROM filtered`).bind(...binds).first<{ total: number }>(),
      database.prepare(`${common} SELECT COUNT(*) AS total,
      SUM(CASE WHEN role='vendor' THEN 1 ELSE 0 END) AS vendors,
      SUM(CASE WHEN role='customer' THEN 1 ELSE 0 END) AS customers,
      SUM(CASE WHEN role='delivery' THEN 1 ELSE 0 END) AS delivery,
      SUM(CASE WHEN role='admin' THEN 1 ELSE 0 END) AS administrators,
      SUM(CASE WHEN accountStatus='active' THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN accountStatus='inactive' THEN 1 ELSE 0 END) AS inactive,
      SUM(CASE WHEN accountStatus='suspended' THEN 1 ELSE 0 END) AS suspended
      FROM filtered`).bind(...binds).first<Record<string, number>>(),
    ]);
    stateRows = (await database.prepare(`${common} SELECT state,COUNT(*) AS total FROM matched GROUP BY state`)
      .bind(...binds).all<{ state: string; total: number }>()).results;
    roleRows = (await database.prepare("SELECT role,COUNT(*) AS total FROM account_profiles GROUP BY role").all<{ role: string; total: number }>()).results;
  }
  const total = Number(totalRow?.total ?? 0);
  return {
    categoryDefinition: "Account category means the live account role: vendor, customer, delivery, or administrator. Product categories are governed separately.",
    filters: { role, status, state, location, query, dateFrom, dateTo },
    // Each tab's size, whatever is being filtered.
    tabs: {
      all: roleRows.reduce((sum, row) => sum + Number(row.total), 0),
      vendors: Number(roleRows.find((row) => row.role === "vendor")?.total ?? 0),
      customers: Number(roleRows.find((row) => row.role === "customer")?.total ?? 0),
    },
    // Status breakdown of everything matching the other filters, so choosing a status does not zero the rest.
    summary: {
      total: stateRows.reduce((sum, row) => sum + Number(row.total), 0),
      ...Object.fromEntries(REGISTRATION_STATES.map((key) => [key, Number(stateRows.find((row) => row.state === key)?.total ?? 0)])) as Record<RegistrationState, number>,
    },
    // The full address stays on the server; the list only needs the town.
    registrations: rows.results.map(({ address, ...row }) => ({
      ...row,
      ...REGISTRATION_STATE_BADGES[row.state],
      location: shortLocation(address),
      verificationStatus: row.emailVerified && row.phoneVerified
        ? "verified"
        : row.emailVerified ? "phone_pending" : row.phoneVerified ? "email_pending" : "email_and_phone_pending",
    })),
    counts: {
      total: Number(counts?.total ?? 0),
      vendors: Number(counts?.vendors ?? 0),
      customers: Number(counts?.customers ?? 0),
      delivery: Number(counts?.delivery ?? 0),
      administrators: Number(counts?.administrators ?? 0),
      active: Number(counts?.active ?? 0),
      inactive: Number(counts?.inactive ?? 0),
      suspended: Number(counts?.suspended ?? 0),
    },
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}
