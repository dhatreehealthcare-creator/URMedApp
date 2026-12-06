import type { DbClient, DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import { cleanText } from "../../../../lib/product-master";
import { listAdminAlternateQueue, loadCompatibleAlternatePair, parseAlternateQuery } from "../../../../lib/product-alternates";

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const data = await withDomainDb((conn) =>
      listAdminAlternateQueue(conn, parseAlternateQuery(new URL(request.url))),
    );
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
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
    if (!Number.isInteger(id) || id < 1 || !["approve", "reject", "deactivate"].includes(action)) {
      return Response.json({ error: "Choose a valid alternate governance action" }, { status: 400 });
    }
    if (["reject", "deactivate"].includes(action) && reason.length < 5) {
      return Response.json({ error: "Add a clear clinical-governance reason" }, { status: 400 });
    }
    const expected = action === "deactivate" ? "approved" : "pending";
    const nextStatus = action === "deactivate" ? "inactive" : action === "approve" ? "approved" : "rejected";
    const reviewReason = action === "approve" ? "Approved after D-09 clinical compatibility review" : reason;
    const actionLabel = action === "approve" ? "approved" : action === "reject" ? "rejected" : "deactivated";
    const requestId = request.headers.get("cf-ray") ?? "";

    const outcome = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          const before = await tx.queryOne<{
            id: number; productId: number; alternateProductId: number;
            submittedVendorId: number | null; governanceStatus: string;
          }>(
            `
              SELECT id, product_id AS "productId", alternate_product_id AS "alternateProductId",
                submitted_vendor_id AS "submittedVendorId", governance_status AS "governanceStatus"
              FROM product_alternates
              WHERE id = $1
              FOR UPDATE
            `,
            [id],
          );
          if (!before) return { status: 404 as const, error: "Alternate proposal was not found" };
          const compatible = action === "approve" ? await loadCompatibleAlternatePair(tx, before.productId, before.alternateProductId) : null;
          const verifStatus = action === "approve" ? "clinical_verified" : action === "reject" ? "rejected" : "unverified";
          const isActive = action === "approve";
          const evidenceJson = JSON.stringify(compatible?.matchingEvidence ?? {});
          const updated = await tx.queryOne<{ id: number }>(
            `
              UPDATE product_alternates
              SET governance_status = $1, reviewed_by_profile_id = $2,
                review_reason = $3, verification_status = $4, active = $5,
                matching_evidence_json = CASE WHEN $6 <> '{}' THEN $6 ELSE matching_evidence_json END,
                reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
              WHERE id = $7 AND governance_status = $8
              RETURNING id
            `,
            [nextStatus, profile.id, reviewReason, verifStatus, isActive, evidenceJson, id, expected],
          );
          if (!updated) return { status: 409 as const, error: `Only a ${expected} alternate can be ${actionLabel}` };
          await appendAuditEventInTransaction(tx, {
            vendorId: before.submittedVendorId,
            actorProfileId: profile.id,
            action: `admin.product_alternate.${action}`,
            entityType: "product_alternate",
            entityId: id,
            before,
            after: { governanceStatus: nextStatus },
            reason: reviewReason,
            requestId,
          });
          return { status: 200 as const };
        });
      }

      const db = conn as D1Database;
      const before = await db.prepare(`
        SELECT id, product_id AS productId, alternate_product_id AS alternateProductId,
          submitted_vendor_id AS submittedVendorId, governance_status AS governanceStatus
        FROM product_alternates WHERE id = ? LIMIT 1
      `).bind(id).first<{ id: number; productId: number; alternateProductId: number; submittedVendorId: number | null; governanceStatus: string }>();
      if (!before) return { status: 404 as const, error: "Alternate proposal was not found" };
      const compatible = action === "approve" ? await loadCompatibleAlternatePair(db, before.productId, before.alternateProductId) : null;
      const verifStatus = action === "approve" ? "clinical_verified" : action === "reject" ? "rejected" : "unverified";
      const isActive = action === "approve" ? 1 : 0;
      const evidenceJson = JSON.stringify(compatible?.matchingEvidence ?? {});
      const result = await db.prepare(`
        UPDATE product_alternates SET governance_status = ?, reviewed_by_profile_id = ?,
          review_reason = ?, verification_status = ?, active = ?,
          matching_evidence_json = CASE WHEN ? <> '{}' THEN ? ELSE matching_evidence_json END,
          reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND governance_status = ?
      `).bind(nextStatus, profile.id, reviewReason, verifStatus, isActive, evidenceJson, evidenceJson, id, expected).run();
      if (!result.meta.changes) {
        return { status: 409 as const, error: `Only a ${expected} alternate can be ${actionLabel}` };
      }
      await appendAuditEvent({
        vendorId: before.submittedVendorId,
        actorProfileId: profile.id,
        action: `admin.product_alternate.${action}`,
        entityType: "product_alternate",
        entityId: id,
        before,
        after: { governanceStatus: nextStatus },
        reason: reviewReason,
        requestId,
      }, db);
      return { status: 200 as const };
    });

    if (outcome.status !== 200) {
      return Response.json({ error: outcome.error }, { status: outcome.status });
    }
    return Response.json({ saved: true, alternate: { id, governanceStatus: nextStatus }, automaticSubstitution: false }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
