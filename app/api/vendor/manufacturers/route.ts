import type { DbClient, DbQueryable } from "../../../../db/client";
import { isPgUniqueViolation } from "../../../../db/pg-errors";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import {
  listCanonicalManufacturers,
  listManufacturerRequests,
  parseManufacturerGovernanceQuery,
  parseManufacturerProposal,
} from "../../../../lib/manufacturer-governance";
import { requireVendorPermission } from "../../../../lib/vendor-access";

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "product.submit");
    const filters = parseManufacturerGovernanceQuery(new URL(request.url));
    const payload = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(
          async (tx) => {
            const [manufacturers, requests] = await Promise.all([
              listCanonicalManufacturers(tx, filters.query),
              listManufacturerRequests(tx, filters, { role: "vendor", vendorId }),
            ]);
            return { manufacturers, ...requests };
          },
          { isolationLevel: "repeatable_read", readOnly: true },
        );
      }
      const db = conn as D1Database;
      const [manufacturers, requests] = await Promise.all([
        listCanonicalManufacturers(db, filters.query),
        listManufacturerRequests(db, filters, { role: "vendor", vendorId }),
      ]);
      return { manufacturers, ...requests };
    });
    return Response.json(payload, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "product.submit");
    const proposal = parseManufacturerProposal(await request.json() as Record<string, unknown>);
    const requestId = request.headers.get("cf-ray") ?? "";

    const outcome = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        try {
          return await (conn as DbClient).transaction(async (tx) => {
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO manufacturer_change_requests (
                  request_type, submitted_vendor_id, created_by_profile_id, manufacturer_id,
                  target_manufacturer_id, proposed_name, normalized_proposed_name
                )
                SELECT $1::text, $2, $3, $4::bigint, $5::bigint, $6::text, $7::text
                WHERE
                  ($1::text = 'new' OR EXISTS (SELECT 1 FROM manufacturer_canonical_state
                    WHERE manufacturer_id = $4 AND status = 'active'))
                  AND ($1::text <> 'merge' OR EXISTS (SELECT 1 FROM manufacturer_canonical_state
                    WHERE manufacturer_id = $5 AND status = 'active'))
                  AND ($1::text <> 'rename' OR $7::text <> (SELECT normalized_name FROM manufacturers WHERE id = $4))
                  AND ($1::text = 'merge' OR (
                    NOT EXISTS (SELECT 1 FROM manufacturers WHERE normalized_name = $7::text)
                    AND NOT EXISTS (SELECT 1 FROM manufacturer_aliases WHERE normalized_alias = $7::text)
                  ))
                RETURNING id
              `,
              [
                proposal.requestType,
                vendorId,
                profile.id,
                proposal.manufacturerId,
                proposal.targetManufacturerId,
                proposal.proposedName,
                proposal.normalizedProposedName,
              ],
            );
            if (!inserted) {
              return { status: 409 as const, error: "Choose active canonical manufacturers and a unique proposed name" };
            }
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: `manufacturer.${proposal.requestType}.proposed`,
              entityType: "manufacturer_change_request",
              entityId: inserted.id,
              after: { ...proposal, status: "pending" },
              requestId,
            });
            return { status: 201 as const, id: inserted.id };
          });
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            return { status: 409 as const, error: "A conflicting manufacturer or pending governance request already exists" };
          }
          throw error;
        }
      }

      const db = conn as D1Database;
      let inserted: { id: number } | null;
      try {
        inserted = await db.prepare(`
          INSERT INTO manufacturer_change_requests (
            request_type, submitted_vendor_id, created_by_profile_id, manufacturer_id,
            target_manufacturer_id, proposed_name, normalized_proposed_name
          )
          SELECT ?, ?, ?, ?, ?, ?, ?
          WHERE
            (? = 'new' OR EXISTS (SELECT 1 FROM manufacturer_canonical_state
              WHERE manufacturer_id = ? AND status = 'active'))
            AND (? <> 'merge' OR EXISTS (SELECT 1 FROM manufacturer_canonical_state
              WHERE manufacturer_id = ? AND status = 'active'))
            AND (? <> 'rename' OR ? <> (SELECT normalized_name FROM manufacturers WHERE id = ?))
            AND (? = 'merge' OR (
              NOT EXISTS (SELECT 1 FROM manufacturers WHERE normalized_name = ?)
              AND NOT EXISTS (SELECT 1 FROM manufacturer_aliases WHERE normalized_alias = ?)
            ))
          RETURNING id
        `).bind(
          proposal.requestType, vendorId, profile.id, proposal.manufacturerId,
          proposal.targetManufacturerId, proposal.proposedName, proposal.normalizedProposedName,
          proposal.requestType, proposal.manufacturerId,
          proposal.requestType, proposal.targetManufacturerId,
          proposal.requestType, proposal.normalizedProposedName, proposal.manufacturerId,
          proposal.requestType, proposal.normalizedProposedName, proposal.normalizedProposedName,
        ).first<{ id: number }>();
      } catch (error) {
        if (error instanceof Error && /unique|constraint|manufacturer request/i.test(error.message)) {
          return { status: 409 as const, error: "A conflicting manufacturer or pending governance request already exists" };
        }
        throw error;
      }
      if (!inserted) return { status: 409 as const, error: "Choose active canonical manufacturers and a unique proposed name" };
      await appendAuditEvent({
        vendorId, actorProfileId: profile.id, action: `manufacturer.${proposal.requestType}.proposed`,
        entityType: "manufacturer_change_request", entityId: inserted.id,
        after: { ...proposal, status: "pending" }, requestId,
      }, db);
      return { status: 201 as const, id: inserted.id };
    });

    if (outcome.status !== 201) {
      return Response.json({ error: outcome.error }, { status: outcome.status });
    }
    return Response.json({ saved: true, request: { id: outcome.id, ...proposal, status: "pending" }, message: "Manufacturer change submitted for administrator governance review" }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "product.submit");
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Choose a valid manufacturer request" }, { status: 400 });
    const requestId = request.headers.get("cf-ray") ?? "";

    const found = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          const withdrawn = await tx.queryOne<{ id: number }>(
            `
              UPDATE manufacturer_change_requests
              SET status = 'withdrawn', reviewed_by_profile_id = $1,
                review_reason = 'Withdrawn by submitting vendor', reviewed_at = CURRENT_TIMESTAMP,
                version = version + 1, updated_at = CURRENT_TIMESTAMP
              WHERE id = $2 AND submitted_vendor_id = $3 AND status = 'pending'
              RETURNING id
            `,
            [profile.id, id, vendorId],
          );
          if (!withdrawn) return false;
          await tx.execute(
            `
              INSERT INTO manufacturer_governance_events (request_id, event_type, actor_profile_id, detail_json)
              VALUES ($1, 'withdrawn', $2, '{"reason":"vendor withdrawal"}'::jsonb)
            `,
            [id, profile.id],
          );
          await appendAuditEventInTransaction(tx, {
            vendorId,
            actorProfileId: profile.id,
            action: "manufacturer.request.withdrawn",
            entityType: "manufacturer_change_request",
            entityId: id,
            after: { status: "withdrawn" },
            reason: "Withdrawn by submitting vendor",
            requestId,
          });
          return true;
        });
      }

      const db = conn as D1Database;
      const results = await db.batch([
        db.prepare(`UPDATE manufacturer_change_requests SET status='withdrawn', reviewed_by_profile_id=?,
          review_reason='Withdrawn by submitting vendor', reviewed_at=CURRENT_TIMESTAMP,
          version=version+1, updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND submitted_vendor_id=? AND status='pending'`).bind(profile.id, id, vendorId),
        db.prepare(`INSERT INTO manufacturer_governance_events (request_id, event_type, actor_profile_id, detail_json)
          SELECT id, 'withdrawn', ?, '{"reason":"vendor withdrawal"}' FROM manufacturer_change_requests
          WHERE id=? AND submitted_vendor_id=? AND status='withdrawn' AND reviewed_by_profile_id=?`).bind(profile.id, id, vendorId, profile.id),
      ]);
      if (!results[0].meta.changes) return false;
      await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "manufacturer.request.withdrawn", entityType: "manufacturer_change_request", entityId: id, after: { status: "withdrawn" }, reason: "Withdrawn by submitting vendor", requestId }, db);
      return true;
    });

    if (!found) return Response.json({ error: "Only your tenant's pending request can be withdrawn" }, { status: 404 });
    return Response.json({ saved: true, request: { id, status: "withdrawn" } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
