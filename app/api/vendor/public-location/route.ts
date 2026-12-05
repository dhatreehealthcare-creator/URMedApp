import type { DbClient, DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import { requireVendorOnboardingAccess } from "../../../../lib/vendor-access";
import {
  validateVendorPublicLocation,
  VendorPublicLocationValidationError,
} from "../../../../lib/vendor-public-location";

type PublicLocationRow = {
  id: number;
  label: string;
  address: string;
  latitude: string;
  longitude: string;
  pickupEnabled: number | boolean;
  serviceEnabled: number | boolean;
  serviceRadiusKm: number;
  publicationStatus: "draft" | "published";
  publicationConsentAt: string | null;
  publishedAt: string | null;
  updatedAt: string;
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

async function loadPublicLocation(
  conn: D1Database | DbQueryable,
  vendorId: number,
  forUpdate = false,
): Promise<PublicLocationRow | null> {
  if (isPgQueryable(conn)) {
    const lockClause = forUpdate ? " FOR UPDATE" : "";
    return conn.queryOne<PublicLocationRow>(
      `
        SELECT id, label, address, latitude, longitude,
          pickup_enabled AS "pickupEnabled", service_enabled AS "serviceEnabled",
          service_radius_km AS "serviceRadiusKm", publication_status AS "publicationStatus",
          publication_consent_at AS "publicationConsentAt", published_at AS "publishedAt",
          updated_at AS "updatedAt"
        FROM vendor_public_locations
        WHERE vendor_id = $1
        LIMIT 1${lockClause}
      `,
      [vendorId],
    );
  }
  return (conn as D1Database).prepare(`
    SELECT id, label, address, latitude, longitude,
      pickup_enabled AS pickupEnabled, service_enabled AS serviceEnabled,
      service_radius_km AS serviceRadiusKm, publication_status AS publicationStatus,
      publication_consent_at AS publicationConsentAt, published_at AS publishedAt,
      updated_at AS updatedAt
    FROM vendor_public_locations WHERE vendor_id = ? LIMIT 1
  `).bind(vendorId).first<PublicLocationRow>();
}

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorOnboardingAccess(request);
    const publicLocation = await withDomainDb((conn) => loadPublicLocation(conn, vendorId));
    return Response.json({ publicLocation: publicLocation ?? null }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorOnboardingAccess(request);
    const body = await request.json() as Record<string, unknown>;
    const action = body.action === "publish" ? "publish" : body.action === "unpublish" ? "unpublish" : "save";
    const requestId = request.headers.get("cf-ray") ?? "";

    if (action !== "unpublish") {
      let location;
      try {
        location = validateVendorPublicLocation(body);
      } catch (error) {
        if (error instanceof VendorPublicLocationValidationError) {
          return Response.json({ error: error.message }, { status: 400 });
        }
        throw error;
      }

      if (action === "publish") {
        if (profile.vendorAccessStatus !== "operational") {
          return Response.json({ error: "Administrator-approved operational vendors can publish a customer location" }, { status: 403 });
        }
        if (body.publicationConsent !== true) {
          return Response.json({ error: "Confirm that this address and map pin may be shown publicly" }, { status: 400 });
        }
      }

      const publicationStatus = action === "publish" ? "published" : "draft";
      const outcome = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          return (conn as DbClient).transaction(async (tx) => {
            const before = await loadPublicLocation(tx, vendorId, true);
            await tx.execute(
              `
                INSERT INTO vendor_public_locations
                  (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled,
                   service_radius_km, publication_status, publication_consent_at, published_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
                  CASE WHEN $9 = 'published' THEN NOW() ELSE NULL END,
                  CASE WHEN $9 = 'published' THEN NOW() ELSE NULL END)
                ON CONFLICT (vendor_id) DO UPDATE SET
                  label = EXCLUDED.label,
                  address = EXCLUDED.address,
                  latitude = EXCLUDED.latitude,
                  longitude = EXCLUDED.longitude,
                  pickup_enabled = EXCLUDED.pickup_enabled,
                  service_enabled = EXCLUDED.service_enabled,
                  service_radius_km = EXCLUDED.service_radius_km,
                  publication_status = EXCLUDED.publication_status,
                  publication_consent_at = CASE WHEN EXCLUDED.publication_status = 'published'
                    THEN NOW() ELSE vendor_public_locations.publication_consent_at END,
                  published_at = CASE WHEN EXCLUDED.publication_status = 'published'
                    THEN COALESCE(vendor_public_locations.published_at, NOW()) ELSE NULL END,
                  updated_at = NOW()
              `,
              [
                vendorId,
                location.label,
                location.address,
                location.latitude,
                location.longitude,
                location.pickupEnabled,
                location.serviceEnabled,
                location.serviceRadiusKm,
                publicationStatus,
              ],
            );
            const after = await loadPublicLocation(tx, vendorId);
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: action === "publish" ? "vendor.public_location.published" : "vendor.public_location.saved",
              entityType: "vendor_public_location",
              entityId: after?.id ?? vendorId,
              before,
              after,
              reason: action === "publish" ? "Vendor owner explicitly approved this location for customer visibility" : "Private public-location draft saved",
              requestId,
            });
            return { before, after };
          });
        }

        const d1 = conn as D1Database;
        const before = await loadPublicLocation(d1, vendorId);
        await d1.prepare(`
          INSERT INTO vendor_public_locations
            (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled,
             service_radius_km, publication_status, publication_consent_at, published_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
            CASE WHEN ? = 'published' THEN CURRENT_TIMESTAMP ELSE NULL END,
            CASE WHEN ? = 'published' THEN CURRENT_TIMESTAMP ELSE NULL END)
          ON CONFLICT(vendor_id) DO UPDATE SET
            label = excluded.label,
            address = excluded.address,
            latitude = excluded.latitude,
            longitude = excluded.longitude,
            pickup_enabled = excluded.pickup_enabled,
            service_enabled = excluded.service_enabled,
            service_radius_km = excluded.service_radius_km,
            publication_status = excluded.publication_status,
            publication_consent_at = CASE WHEN excluded.publication_status = 'published'
              THEN CURRENT_TIMESTAMP ELSE vendor_public_locations.publication_consent_at END,
            published_at = CASE WHEN excluded.publication_status = 'published'
              THEN COALESCE(vendor_public_locations.published_at, CURRENT_TIMESTAMP) ELSE NULL END,
            updated_at = CURRENT_TIMESTAMP
        `).bind(
          vendorId,
          location.label,
          location.address,
          location.latitude,
          location.longitude,
          location.pickupEnabled ? 1 : 0,
          location.serviceEnabled ? 1 : 0,
          location.serviceRadiusKm,
          publicationStatus,
          publicationStatus,
          publicationStatus,
        ).run();
        const after = await loadPublicLocation(d1, vendorId);
        await appendAuditEvent({
          vendorId,
          actorProfileId: profile.id,
          action: action === "publish" ? "vendor.public_location.published" : "vendor.public_location.saved",
          entityType: "vendor_public_location",
          entityId: after?.id ?? vendorId,
          before,
          after,
          reason: action === "publish" ? "Vendor owner explicitly approved this location for customer visibility" : "Private public-location draft saved",
          requestId,
        }, d1);
        return { before, after };
      });
      return Response.json({ publicLocation: outcome.after }, { status: outcome.before ? 200 : 201 });
    }

    const unpublished = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          const before = await loadPublicLocation(tx, vendorId, true);
          if (before) {
            await tx.execute(
              `UPDATE vendor_public_locations
               SET publication_status = 'draft', published_at = NULL, updated_at = NOW()
               WHERE vendor_id = $1`,
              [vendorId],
            );
            const after = await loadPublicLocation(tx, vendorId);
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "vendor.public_location.unpublished",
              entityType: "vendor_public_location",
              entityId: before.id,
              before,
              after: after ?? { ...before, publicationStatus: "draft", publishedAt: null },
              reason: "Vendor owner removed the customer-facing location from public use",
              requestId,
            });
            return after;
          }
          return null;
        });
      }

      const d1 = conn as D1Database;
      const before = await loadPublicLocation(d1, vendorId);
      if (before) {
        await d1.prepare(`UPDATE vendor_public_locations
          SET publication_status = 'draft', published_at = NULL, updated_at = CURRENT_TIMESTAMP
          WHERE vendor_id = ?`).bind(vendorId).run();
        await appendAuditEvent({
          vendorId,
          actorProfileId: profile.id,
          action: "vendor.public_location.unpublished",
          entityType: "vendor_public_location",
          entityId: before.id,
          before,
          after: { ...before, publicationStatus: "draft", publishedAt: null },
          reason: "Vendor owner removed the customer-facing location from public use",
          requestId,
        }, d1);
      }
      return loadPublicLocation(d1, vendorId);
    });

    return Response.json({ publicLocation: unpublished ?? null });
  } catch (error) {
    return errorResponse(error);
  }
}
