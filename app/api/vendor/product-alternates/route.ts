import type { DbClient, DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import {
  canonicalProductPair,
  listVendorAlternateCandidates,
  loadCompatibleAlternatePair,
  parseAlternateQuery,
  requireAlternateSubmissionAccess,
} from "../../../../lib/product-alternates";

const ALTERNATE_PAIR_LOCK_NAMESPACE = 1095521360; // 'ALTP'

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireAlternateSubmissionAccess(request);
    const data = await withDomainDb((conn) =>
      listVendorAlternateCandidates(conn, vendorId, parseAlternateQuery(new URL(request.url))),
    );
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireAlternateSubmissionAccess(request);
    const body = await request.json() as Record<string, unknown>;
    const pair = canonicalProductPair(body.productId, body.alternateProductId);
    const requestId = request.headers.get("cf-ray") ?? "";

    const outcome = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          await tx.execute(
            "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
            [ALTERNATE_PAIR_LOCK_NAMESPACE, `${pair.productId}:${pair.alternateProductId}`],
          );
          const compatible = await loadCompatibleAlternatePair(tx, pair.productId, pair.alternateProductId);
          const before = await tx.queryOne<{
            id: number; submittedVendorId: number | null; governanceStatus: string;
          }>(
            `
              SELECT id, submitted_vendor_id AS "submittedVendorId", governance_status AS "governanceStatus"
              FROM product_alternates
              WHERE product_id = $1 AND alternate_product_id = $2
              FOR UPDATE
            `,
            [pair.productId, pair.alternateProductId],
          );
          let id: number;
          let action = "product_alternate.proposed";
          if (!before) {
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO product_alternates (
                  product_id, alternate_product_id, submitted_vendor_id, created_by_profile_id,
                  governance_status, review_reason
                )
                VALUES ($1, $2, $3, $4, 'pending', '')
                RETURNING id
              `,
              [pair.productId, pair.alternateProductId, vendorId, profile.id],
            );
            if (!inserted) return { status: 409 as const, error: "Alternate proposal could not be created" };
            id = inserted.id;
          } else {
            if (!["rejected", "inactive", "withdrawn"].includes(before.governanceStatus)) {
              return {
                status: 409 as const,
                error: before.governanceStatus === "approved"
                  ? "This governed alternate is already approved"
                  : "This alternate proposal is already awaiting review",
              };
            }
            const updated = await tx.queryOne<{ id: number }>(
              `
                UPDATE product_alternates
                SET submitted_vendor_id = $1, created_by_profile_id = $2,
                  governance_status = 'pending', reviewed_by_profile_id = NULL, review_reason = '',
                  reviewed_at = NULL, updated_at = CURRENT_TIMESTAMP
                WHERE id = $3 AND governance_status IN ('rejected', 'inactive', 'withdrawn')
                RETURNING id
              `,
              [vendorId, profile.id, before.id],
            );
            if (!updated) return { status: 409 as const, error: "The proposal changed; refresh and retry" };
            id = updated.id;
            action = "product_alternate.resubmitted";
          }
          await appendAuditEventInTransaction(tx, {
            vendorId,
            actorProfileId: profile.id,
            action,
            entityType: "product_alternate",
            entityId: id,
            before,
            after: { ...pair, governanceStatus: "pending", compatibility: compatible },
            requestId,
          });
          return { status: before ? (200 as const) : (201 as const), id };
        });
      }

      const db = conn as D1Database;
      const compatible = await loadCompatibleAlternatePair(db, pair.productId, pair.alternateProductId);
      const before = await db.prepare(`
        SELECT id, submitted_vendor_id AS submittedVendorId, governance_status AS governanceStatus
        FROM product_alternates WHERE product_id = ? AND alternate_product_id = ? LIMIT 1
      `).bind(pair.productId, pair.alternateProductId).first<{
        id: number; submittedVendorId: number | null; governanceStatus: string;
      }>();
      let id: number;
      let action = "product_alternate.proposed";
      if (!before) {
        const inserted = await db.prepare(`
          INSERT INTO product_alternates (
            product_id, alternate_product_id, submitted_vendor_id, created_by_profile_id,
            governance_status, review_reason
          ) VALUES (?, ?, ?, ?, 'pending', '') RETURNING id
        `).bind(pair.productId, pair.alternateProductId, vendorId, profile.id).first<{ id: number }>();
        if (!inserted) return { status: 409 as const, error: "Alternate proposal could not be created" };
        id = inserted.id;
      } else {
        if (!["rejected", "inactive", "withdrawn"].includes(before.governanceStatus)) {
          return {
            status: 409 as const,
            error: before.governanceStatus === "approved"
              ? "This governed alternate is already approved"
              : "This alternate proposal is already awaiting review",
          };
        }
        const result = await db.prepare(`
          UPDATE product_alternates SET submitted_vendor_id = ?, created_by_profile_id = ?,
            governance_status = 'pending', reviewed_by_profile_id = NULL, review_reason = '',
            reviewed_at = NULL, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND governance_status IN ('rejected', 'inactive', 'withdrawn')
        `).bind(vendorId, profile.id, before.id).run();
        if (!result.meta.changes) return { status: 409 as const, error: "The proposal changed; refresh and retry" };
        id = before.id;
        action = "product_alternate.resubmitted";
      }
      await appendAuditEvent({
        vendorId, actorProfileId: profile.id, action, entityType: "product_alternate", entityId: id,
        before, after: { ...pair, governanceStatus: "pending", compatibility: compatible },
        requestId,
      }, db);
      return { status: before ? (200 as const) : (201 as const), id };
    });

    if (outcome.status === 409) {
      return Response.json({ error: outcome.error }, { status: 409 });
    }
    return Response.json({
      saved: true,
      alternate: { id: outcome.id, ...pair, governanceStatus: "pending" },
      message: "Alternate proposed for administrator review; no automatic substitution is enabled.",
    }, { status: outcome.status, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const { profile, vendorId } = await requireAlternateSubmissionAccess(request);
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Choose a valid proposal" }, { status: 400 });
    const reason = "Withdrawn by submitting vendor";
    const requestId = request.headers.get("cf-ray") ?? "";

    const outcome = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          const before = await tx.queryOne<Record<string, unknown>>(
            `
              SELECT id, product_id AS "productId", alternate_product_id AS "alternateProductId",
                submitted_vendor_id AS "submittedVendorId", governance_status AS "governanceStatus"
              FROM product_alternates
              WHERE id = $1 AND submitted_vendor_id = $2 AND governance_status = 'pending'
              FOR UPDATE
            `,
            [id, vendorId],
          );
          if (!before) return { status: 404 as const, error: "Only your tenant's pending proposal can be withdrawn" };
          const updated = await tx.queryOne<{ id: number }>(
            `
              UPDATE product_alternates
              SET governance_status = 'withdrawn', reviewed_by_profile_id = $1,
                review_reason = $2, reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
              WHERE id = $3 AND submitted_vendor_id = $4 AND governance_status = 'pending'
              RETURNING id
            `,
            [profile.id, reason, id, vendorId],
          );
          if (!updated) return { status: 409 as const, error: "The proposal changed; refresh and retry" };
          await appendAuditEventInTransaction(tx, {
            vendorId,
            actorProfileId: profile.id,
            action: "product_alternate.withdrawn",
            entityType: "product_alternate",
            entityId: id,
            before,
            after: { governanceStatus: "withdrawn" },
            reason,
            requestId,
          });
          return { status: 200 as const };
        });
      }

      const db = conn as D1Database;
      const before = await db.prepare(`
        SELECT id, product_id AS productId, alternate_product_id AS alternateProductId,
          submitted_vendor_id AS submittedVendorId, governance_status AS governanceStatus
        FROM product_alternates
        WHERE id = ? AND submitted_vendor_id = ? AND governance_status = 'pending'
        LIMIT 1
      `).bind(id, vendorId).first<Record<string, unknown>>();
      if (!before) return { status: 404 as const, error: "Only your tenant's pending proposal can be withdrawn" };
      const result = await db.prepare(`
        UPDATE product_alternates SET governance_status = 'withdrawn', reviewed_by_profile_id = ?,
          review_reason = ?, reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND submitted_vendor_id = ? AND governance_status = 'pending'
      `).bind(profile.id, reason, id, vendorId).run();
      if (!result.meta.changes) return { status: 409 as const, error: "The proposal changed; refresh and retry" };
      await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "product_alternate.withdrawn", entityType: "product_alternate", entityId: id, before, after: { governanceStatus: "withdrawn" }, reason, requestId }, db);
      return { status: 200 as const };
    });

    if (outcome.status !== 200) {
      return Response.json({ error: outcome.error }, { status: outcome.status });
    }
    return Response.json({ saved: true, alternate: { id, governanceStatus: "withdrawn" } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
