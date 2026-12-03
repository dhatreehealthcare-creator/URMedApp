import type { DbClient, DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import {
  approveManufacturerRequest,
  listCanonicalManufacturers,
  listManufacturerRequests,
  loadManufacturerRequest,
  parseManufacturerGovernanceQuery,
} from "../../../../lib/manufacturer-governance";
import { cleanText } from "../../../../lib/product-master";

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const filters = parseManufacturerGovernanceQuery(new URL(request.url));
    const payload = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(
          async (tx) => {
            const [manufacturers, requests] = await Promise.all([
              listCanonicalManufacturers(tx, filters.query),
              listManufacturerRequests(tx, filters, { role: "admin" }),
            ]);
            return { manufacturers, ...requests };
          },
          { isolationLevel: "repeatable_read", readOnly: true },
        );
      }
      const db = conn as D1Database;
      const [manufacturers, requests] = await Promise.all([
        listCanonicalManufacturers(db, filters.query),
        listManufacturerRequests(db, filters, { role: "admin" }),
      ]);
      return { manufacturers, ...requests };
    });
    return Response.json(payload, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const profile = await requireAdminProfile(request);
    const body = await request.json() as Record<string, unknown>;
    const id = Number(body.id);
    const action = cleanText(body.action, 20);
    const reason = cleanText(body.reason, 500);
    if (!Number.isInteger(id) || id < 1 || !["approve", "reject"].includes(action)) {
      return Response.json({ error: "Choose a valid manufacturer governance action" }, { status: 400 });
    }
    if (reason.length < 5) return Response.json({ error: "Add a clear governance reason" }, { status: 400 });
    const requestId = request.headers.get("cf-ray") ?? "";

    const outcome = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          const manufacturerRequest = await loadManufacturerRequest(tx, id);
          if (!manufacturerRequest) return { status: 404 as const, error: "Manufacturer request was not found" };
          if (manufacturerRequest.status !== "pending") {
            return { status: 409 as const, error: "Only a pending manufacturer request can be reviewed" };
          }
          if (action === "approve") {
            const detail = await approveManufacturerRequest(tx, manufacturerRequest, profile.id, reason, requestId);
            return { status: 200 as const, action: "approve" as const, detail };
          }
          const rejected = await tx.queryOne<{ id: number }>(
            `
              UPDATE manufacturer_change_requests
              SET status = 'rejected', reviewed_by_profile_id = $1, review_reason = $2,
                reviewed_at = CURRENT_TIMESTAMP, version = version + 1, updated_at = CURRENT_TIMESTAMP
              WHERE id = $3 AND status = 'pending' AND version = $4
              RETURNING id
            `,
            [profile.id, reason, id, manufacturerRequest.version],
          );
          if (!rejected) {
            return { status: 409 as const, error: "The manufacturer request changed; refresh and retry" };
          }
          await tx.execute(
            `
              INSERT INTO manufacturer_governance_events (
                request_id, event_type, actor_profile_id, manufacturer_id, target_manufacturer_id, detail_json
              )
              SELECT id, 'rejected', $1, manufacturer_id, target_manufacturer_id, $2::jsonb
              FROM manufacturer_change_requests
              WHERE id = $3 AND status = 'rejected' AND reviewed_by_profile_id = $1
            `,
            [profile.id, JSON.stringify({ reason }), id],
          );
          await appendAuditEventInTransaction(tx, {
            vendorId: manufacturerRequest.submittedVendorId,
            actorProfileId: profile.id,
            action: `admin.manufacturer.${manufacturerRequest.requestType}.rejected`,
            entityType: "manufacturer_change_request",
            entityId: id,
            before: manufacturerRequest,
            after: { status: "rejected" },
            reason,
            requestId,
          });
          return { status: 200 as const, action: "reject" as const };
        });
      }

      const db = conn as D1Database;
      const manufacturerRequest = await loadManufacturerRequest(db, id);
      if (!manufacturerRequest) return { status: 404 as const, error: "Manufacturer request was not found" };
      if (manufacturerRequest.status !== "pending") return { status: 409 as const, error: "Only a pending manufacturer request can be reviewed" };
      if (action === "approve") {
        const detail = await approveManufacturerRequest(db, manufacturerRequest, profile.id, reason, requestId);
        return { status: 200 as const, action: "approve" as const, detail };
      }
      const results = await db.batch([
        db.prepare(`UPDATE manufacturer_change_requests SET status='rejected', reviewed_by_profile_id=?,
          review_reason=?, reviewed_at=CURRENT_TIMESTAMP, version=version+1, updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND status='pending' AND version=?`).bind(profile.id, reason, id, manufacturerRequest.version),
        db.prepare(`INSERT INTO manufacturer_governance_events (request_id, event_type, actor_profile_id, manufacturer_id, target_manufacturer_id, detail_json)
          SELECT id, 'rejected', ?, manufacturer_id, target_manufacturer_id, ? FROM manufacturer_change_requests
          WHERE id=? AND status='rejected' AND reviewed_by_profile_id=?`).bind(profile.id, JSON.stringify({ reason }), id, profile.id),
      ]);
      if (!results[0].meta.changes) return { status: 409 as const, error: "The manufacturer request changed; refresh and retry" };
      await appendAuditEvent({
        vendorId: manufacturerRequest.submittedVendorId,
        actorProfileId: profile.id,
        action: `admin.manufacturer.${manufacturerRequest.requestType}.rejected`,
        entityType: "manufacturer_change_request",
        entityId: id,
        before: manufacturerRequest,
        after: { status: "rejected" },
        reason,
        requestId,
      }, db);
      return { status: 200 as const, action: "reject" as const };
    });

    if (outcome.status !== 200) {
      return Response.json({ error: outcome.error }, { status: outcome.status });
    }
    if (outcome.action === "approve") {
      return Response.json({ saved: true, request: { id, status: "approved" }, manufacturer: outcome.detail }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({ saved: true, request: { id, status: "rejected" } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
