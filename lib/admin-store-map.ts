import type { DbClient } from "../db/client.ts";
import { shortLocation } from "./admin-registrations.ts";
import { currentOperationalVendorPredicate } from "./operational-vendor.ts";

/**
 * Registered stores for administrators: the list and the map read the same data.
 *
 *   Active    the store meets the rule customers are served by: registration
 *             submitted, approved, compliance verified, not suspended, with a
 *             current verified drug licence and pharmacist.
 *   Inactive  every other registered store.
 *   Location  the town at the end of the registered address.
 */
function isPostgres(database: D1Database | DbClient): database is DbClient {
  return "engine" in database && database.engine === "postgres";
}

export const STORE_MAP_STATUSES = ["all", "approved", "pending", "testing", "rejected", "suspended"] as const;
export const STORE_MAP_STATES = ["all", "active", "inactive"] as const;
export const STORE_MAP_LOCATION_FILTERS = ["all", "published", "unpublished", "private_missing"] as const;
export const STORE_MAP_LIMIT = 500;
const SCAN_LIMIT = 5_000;

export class AdminStoreMapFilterError extends Error {
  readonly status = 400;
  constructor(message = "A store-map filter is invalid") {
    super(message);
    this.name = "AdminStoreMapFilterError";
  }
}

function enumFilter<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  if (!value) return fallback;
  if (!allowed.includes(value as T)) throw new AdminStoreMapFilterError();
  return value as T;
}

function integer(value: string | null, minimum: number, maximum: number) {
  if (!value) return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) throw new AdminStoreMapFilterError();
  return parsed;
}

function pattern(value: string) {
  return `%${value.toLowerCase().replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
}

type StoreRow = {
  vendorId: number; profileId: number | null; businessName: string; ownerName: string; phone: string; email: string;
  address: string; registrationStatus: string; approvalStatus: string; complianceStatus: string; suspendedAt: string | null;
  homeDelivery: unknown; privateLatitude: string; privateLongitude: string; publicLabel: string; publicAddress: string;
  publicLatitude: string; publicLongitude: string; publicationStatus: string; pickupEnabled: unknown; serviceEnabled: unknown; operational: unknown;
};

/** A usable point, or null. Blank text and 0,0 (a placeholder in the sea) are not locations. */
export function storePoint(latitude: unknown, longitude: unknown) {
  const [latitudeText, longitudeText] = [String(latitude ?? "").trim(), String(longitude ?? "").trim()];
  if (!latitudeText || !longitudeText) return null;
  const point = { latitude: Number(latitudeText), longitude: Number(longitudeText) };
  if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)
    || Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180
    || (point.latitude === 0 && point.longitude === 0)) return null;
  return point;
}

type Filters = { status: string; location: string; homeDelivery: string; query: string };

async function queryStores(database: D1Database | DbClient, { status, location, homeDelivery, query }: Filters): Promise<StoreRow[]> {
  const pg = isPostgres(database);
  const yes = pg ? "TRUE" : "1";
  const no = pg ? "FALSE" : "0";
  const sql = `WITH stores AS (
    SELECT vendor.id AS "vendorId", vendor.profile_id AS "profileId", vendor.business_name AS "businessName",
      vendor.owner_name AS "ownerName", vendor.phone AS "phone", vendor.email AS "email", vendor.address AS "address",
      vendor.registration_status AS "registrationStatus", vendor.approval_status AS "approvalStatus",
      vendor.compliance_status AS "complianceStatus", vendor.suspended_at AS "suspendedAt",
      vendor.home_delivery AS "homeDelivery", vendor.latitude AS "privateLatitude", vendor.longitude AS "privateLongitude",
      COALESCE(location.label,'') AS "publicLabel", COALESCE(location.address,'') AS "publicAddress",
      COALESCE(location.latitude,'') AS "publicLatitude", COALESCE(location.longitude,'') AS "publicLongitude",
      COALESCE(location.publication_status,'unpublished') AS "publicationStatus",
      COALESCE(location.pickup_enabled,${no}) AS "pickupEnabled", COALESCE(location.service_enabled,${no}) AS "serviceEnabled",
      CASE WHEN ${currentOperationalVendorPredicate("vendor", { dialect: pg ? "postgres" : "sqlite" })} THEN 1 ELSE 0 END AS "operational",
      CASE WHEN vendor.suspended_at IS NOT NULL THEN 'suspended' ELSE vendor.approval_status END AS "effectiveStatus"
    FROM vendors vendor LEFT JOIN vendor_public_locations location ON location.vendor_id=vendor.id
  )
  SELECT * FROM stores WHERE (CAST(? AS TEXT)='all' OR "effectiveStatus"=?)
    AND (CAST(? AS TEXT)='all' OR (?='yes' AND "homeDelivery"=${yes}) OR (?='no' AND "homeDelivery"=${no}))
    AND (CAST(? AS TEXT)='all' OR (?='published' AND "publicationStatus"='published')
      OR (?='unpublished' AND "publicationStatus"<>'published')
      OR (?='private_missing' AND (trim("privateLatitude")='' OR trim("privateLongitude")='')))
    AND (CAST(? AS TEXT)='' OR lower("businessName") LIKE ? ESCAPE '\\' OR lower("ownerName") LIKE ? ESCAPE '\\'
      OR lower("publicAddress") LIKE ? ESCAPE '\\' OR lower("address") LIKE ? ESCAPE '\\'
      OR lower("phone") LIKE ? ESCAPE '\\' OR lower("email") LIKE ? ESCAPE '\\')
  ORDER BY lower("businessName"), "vendorId" LIMIT ${SCAN_LIMIT}`;
  const search = pattern(query);
  const binds = [status, status, homeDelivery, homeDelivery, homeDelivery, location, location, location, location,
    query, search, search, search, search, search, search];
  if (isPostgres(database)) {
    let index = 0;
    return (await database.query<StoreRow>(sql.replace(/\?(?!')/g, () => `$${++index}`), binds)).rows;
  }
  return (await database.prepare(sql).bind(...binds).all<StoreRow>()).results;
}

function inactiveReason(row: StoreRow) {
  if (row.suspendedAt) return "Suspended";
  if (row.approvalStatus === "rejected" || row.complianceStatus === "rejected") return "Rejected";
  if (row.registrationStatus !== "submitted") return "Registration not submitted";
  if (row.approvalStatus !== "approved" || row.complianceStatus !== "verified") return "Awaiting review";
  return "Licence or pharmacist not current";
}

function toStore(row: StoreRow) {
  const privatePoint = storePoint(row.privateLatitude, row.privateLongitude);
  const publicPoint = row.publicationStatus === "published" ? storePoint(row.publicLatitude, row.publicLongitude) : null;
  const active = Number(row.operational) === 1;
  return {
    vendorId: Number(row.vendorId),
    profileId: row.profileId === null || row.profileId === undefined ? null : Number(row.profileId),
    businessName: row.businessName,
    ownerName: row.ownerName,
    phone: row.phone ?? "",
    email: row.email ?? "",
    city: shortLocation(row.address) || shortLocation(row.publicationStatus === "published" ? row.publicAddress : ""),
    active,
    inactiveReason: active ? "" : inactiveReason(row),
    registrationStatus: row.registrationStatus,
    approvalStatus: row.approvalStatus,
    complianceStatus: row.complianceStatus,
    effectiveStatus: row.suspendedAt ? "suspended" : row.approvalStatus,
    homeDelivery: Boolean(row.homeDelivery),
    privatePoint,
    publicLocation: publicPoint ? {
      label: row.publicLabel,
      address: row.publicAddress,
      ...publicPoint,
      pickupEnabled: Boolean(row.pickupEnabled),
      serviceEnabled: Boolean(row.serviceEnabled),
    } : null,
  };
}

export async function loadAdminStoreMap(database: D1Database | DbClient, url: URL) {
  const status = enumFilter(url.searchParams.get("status"), STORE_MAP_STATUSES, "all");
  const state = enumFilter(url.searchParams.get("state"), STORE_MAP_STATES, "all");
  const location = enumFilter(url.searchParams.get("location"), STORE_MAP_LOCATION_FILTERS, "all");
  const homeDelivery = enumFilter(url.searchParams.get("homeDelivery"), ["all", "yes", "no"] as const, "all");
  const query = String(url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const city = String(url.searchParams.get("city") ?? "").trim().slice(0, 60);
  const pageSize = integer(url.searchParams.get("pageSize"), 5, 100);
  const page = integer(url.searchParams.get("page"), 1, 100_000) ?? 1;

  const unfiltered = status === "all" && location === "all" && homeDelivery === "all" && !query;
  const everything = (await queryStores(database, { status: "all", location: "all", homeDelivery: "all", query: "" })).map(toStore);
  const found = unfiltered ? everything : (await queryStores(database, { status, location, homeDelivery, query })).map(toStore);
  const matched = found.filter((store) => (state === "all" || store.active === (state === "active"))
    && (!city || store.city.toLowerCase() === city.toLowerCase()));

  const cities = [...new Map(everything.filter((store) => store.city).map((store) => [store.city.toLowerCase(), store.city])).values()]
    .sort((a, b) => a.localeCompare(b));
  const activeCount = everything.filter((store) => store.active).length;
  const total = matched.length;
  // Markers for every match, whichever page of the list is open. A published point is preferred.
  const points = matched.flatMap((store) => {
    const point = store.publicLocation ?? store.privatePoint;
    return point ? [{
      vendorId: store.vendorId, profileId: store.profileId, businessName: store.businessName, city: store.city,
      active: store.active, published: Boolean(store.publicLocation), latitude: point.latitude, longitude: point.longitude,
    }] : [];
  });
  const stores = pageSize ? matched.slice((page - 1) * pageSize, page * pageSize) : matched.slice(0, STORE_MAP_LIMIT);

  return {
    privacy: "Private legal coordinates are returned only by this administrator-authenticated endpoint. The admin map loads OpenStreetMap street tiles, which reveal the area being viewed but no store records.",
    filters: { status, state, location, homeDelivery, query, city },
    // Whole-directory figures, whatever is being filtered.
    summary: { total: everything.length, active: activeCount, inactive: everything.length - activeCount, cities: cities.length },
    cities,
    stores,
    points: points.slice(0, STORE_MAP_LIMIT),
    withoutLocation: total - points.length,
    counts: {
      total,
      published: matched.filter((store) => store.publicLocation).length,
      privateLocated: matched.filter((store) => store.privatePoint).length,
      approved: matched.filter((store) => store.effectiveStatus === "approved").length,
      suspended: matched.filter((store) => store.effectiveStatus === "suspended").length,
    },
    pagination: { page, pageSize: pageSize ?? total, total, totalPages: Math.max(1, Math.ceil(total / (pageSize ?? Math.max(1, total)))) },
    truncated: points.length > STORE_MAP_LIMIT,
  };
}
