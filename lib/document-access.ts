import type { DbClient, DbTransaction } from "../db/client.ts";
import type { LocalProfile } from "./auth-server.ts";
import { hasTableColumn } from "./gl-shared.ts";
import { requireVendorOnboardingAccess, requireVendorPermission } from "./vendor-access.ts";
import { queryStaffAssignedBranchId } from "./vendor-branches.ts";

export type DocumentAccessDb = D1Database | DbClient | DbTransaction;

export type StoredDocumentAccessRow = {
  id: number;
  ownerProfileId: number | null;
  vendorId: number | null;
  purpose: string;
};

function isPgQueryable(db: DocumentAccessDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

async function linkedPrescriptionAccess(
  request: Request,
  profile: LocalProfile,
  document: StoredDocumentAccessRow,
  database: DocumentAccessDb,
) {
  if (profile.role === "customer") {
    // The customer must be able to inspect a just-uploaded prescription before
    // the separate metadata submission links it to a prescriptions row.
    return document.ownerProfileId === profile.id;
  }
  if (profile.role !== "vendor") return false;
  const { vendorId } = await requireVendorPermission(request, "prescription.review");
  if (document.vendorId !== vendorId) return false;
  const [staffBranchId, hasPrescriptionBranch] = await Promise.all([
    queryStaffAssignedBranchId(database, vendorId, profile.id),
    hasTableColumn(database, "prescriptions", "branch_id"),
  ]);
  if (isPgQueryable(database)) {
    return Boolean(
      await database.queryOne(
        staffBranchId !== null && hasPrescriptionBranch
          ? `
              SELECT 1 AS "found" FROM prescriptions
              WHERE document_id = $1 AND vendor_id = $2 AND branch_id = $3
              LIMIT 1
            `
          : `
              SELECT 1 AS "found" FROM prescriptions
              WHERE document_id = $1 AND vendor_id = $2
              LIMIT 1
            `,
        staffBranchId !== null && hasPrescriptionBranch
          ? [document.id, vendorId, staffBranchId]
          : [document.id, vendorId],
      ),
    );
  }
  if (staffBranchId !== null && hasPrescriptionBranch) {
    return Boolean(await database.prepare(`
      SELECT 1 FROM prescriptions
      WHERE document_id = ? AND vendor_id = ? AND branch_id = ? LIMIT 1
    `).bind(document.id, vendorId, staffBranchId).first());
  }
  return Boolean(await database.prepare(`
    SELECT 1 FROM prescriptions
    WHERE document_id = ? AND vendor_id = ? LIMIT 1
  `).bind(document.id, vendorId).first());
}

async function complianceDocumentAccess(
  request: Request,
  profile: LocalProfile,
  document: StoredDocumentAccessRow,
) {
  if (profile.role !== "vendor") return false;
  const { profile: owner, vendorId } = await requireVendorOnboardingAccess(request);
  return owner.id === profile.id && document.ownerProfileId === profile.id && document.vendorId === vendorId;
}

async function offlinePrescriptionAccess(
  request: Request,
  profile: LocalProfile,
  document: StoredDocumentAccessRow,
  database: DocumentAccessDb,
) {
  if (profile.role !== "vendor" || !document.vendorId || profile.vendorId !== document.vendorId) return false;
  const capture = isPgQueryable(database)
    ? await database.queryOne<{ capturedByProfileId: number }>(
        `
          SELECT captured_by_profile_id AS "capturedByProfileId"
          FROM offline_prescriptions
          WHERE document_id = $1 AND vendor_id = $2
          LIMIT 1
        `,
        [document.id, document.vendorId],
      )
    : await database.prepare(`SELECT captured_by_profile_id AS capturedByProfileId
        FROM offline_prescriptions WHERE document_id = ? AND vendor_id = ? LIMIT 1`)
        .bind(document.id, document.vendorId).first<{ capturedByProfileId: number }>();
  if (!capture) {
    const { vendorId } = await requireVendorPermission(request, "sale.write");
    return vendorId === document.vendorId && document.ownerProfileId === profile.id;
  }
  if (capture.capturedByProfileId === profile.id) {
    const { vendorId } = await requireVendorPermission(request, "sale.write");
    return vendorId === document.vendorId;
  }
  const { vendorId } = await requireVendorPermission(request, "prescription.review");
  return vendorId === document.vendorId;
}

async function deliveryProofAccess(
  request: Request,
  profile: LocalProfile,
  document: StoredDocumentAccessRow,
  database: DocumentAccessDb,
) {
  if (profile.role === "customer") {
    if (isPgQueryable(database)) {
      return Boolean(
        await database.queryOne(
          `
            SELECT 1 AS "found" FROM delivery_assignments assignment
            JOIN orders current_order ON current_order.id = assignment.order_id
            WHERE assignment.proof_document_id = $1 AND current_order.customer_profile_id = $2
            LIMIT 1
          `,
          [document.id, profile.id],
        ),
      );
    }
    return Boolean(await database.prepare(`
      SELECT 1 FROM delivery_assignments assignment
      JOIN orders current_order ON current_order.id = assignment.order_id
      WHERE assignment.proof_document_id = ? AND current_order.customer_profile_id = ? LIMIT 1
    `).bind(document.id, profile.id).first());
  }
  if (profile.role === "delivery") {
    if (isPgQueryable(database)) {
      return Boolean(
        await database.queryOne(
          `
            SELECT 1 AS "found" FROM delivery_assignments assignment
            JOIN delivery_agents agent ON agent.id = assignment.agent_id
            JOIN orders current_order ON current_order.id = assignment.order_id
            WHERE assignment.proof_document_id = $1 AND agent.profile_id = $2 AND assignment.status <> 'cancelled'
              AND current_order.order_status <> 'cancelled' AND current_order.delivery_status <> 'cancelled'
            LIMIT 1
          `,
          [document.id, profile.id],
        ),
      );
    }
    return Boolean(await database.prepare(`
      SELECT 1 FROM delivery_assignments assignment
      JOIN delivery_agents agent ON agent.id = assignment.agent_id
      JOIN orders current_order ON current_order.id = assignment.order_id
      WHERE assignment.proof_document_id = ? AND agent.profile_id = ? AND assignment.status <> 'cancelled'
        AND current_order.order_status <> 'cancelled' AND current_order.delivery_status <> 'cancelled' LIMIT 1
    `).bind(document.id, profile.id).first());
  }
  if (profile.role !== "vendor") return false;
  const { vendorId } = await requireVendorPermission(request, "sale.write");
  if (isPgQueryable(database)) {
    return Boolean(
      await database.queryOne(
        `
          SELECT 1 AS "found" FROM delivery_assignments assignment
          JOIN orders current_order ON current_order.id = assignment.order_id
          WHERE assignment.proof_document_id = $1 AND current_order.vendor_id = $2
          LIMIT 1
        `,
        [document.id, vendorId],
      ),
    );
  }
  return Boolean(await database.prepare(`
    SELECT 1 FROM delivery_assignments assignment
    JOIN orders current_order ON current_order.id = assignment.order_id
    WHERE assignment.proof_document_id = ? AND current_order.vendor_id = ? LIMIT 1
  `).bind(document.id, vendorId).first());
}

export async function canDownloadStoredDocument(input: {
  request: Request;
  profile: LocalProfile;
  document: StoredDocumentAccessRow;
  database: DocumentAccessDb;
}) {
  const { request, profile, document, database } = input;
  if (profile.role === "admin") return true;
  if (document.purpose === "prescription") {
    return linkedPrescriptionAccess(request, profile, document, database);
  }
  if (document.purpose === "offline_prescription") {
    return offlinePrescriptionAccess(request, profile, document, database);
  }
  if (["drug_licence", "pharmacist_registration"].includes(document.purpose)) {
    return complianceDocumentAccess(request, profile, document);
  }
  if (document.purpose === "delivery_proof") {
    return deliveryProofAccess(request, profile, document, database);
  }
  if (document.purpose === "cod_deposit_proof") {
    return profile.role === "delivery" && document.ownerProfileId === profile.id;
  }
  if (document.purpose === "refund_payout_proof") {
    if (profile.role !== "vendor" || !document.vendorId) return false;
    const { vendorId } = await requireVendorPermission(request, "sale.write");
    return vendorId === document.vendorId;
  }
  if (document.purpose === "purchase_order_document") {
    if (profile.role !== "vendor" || !document.vendorId) return false;
    const { vendorId } = await requireVendorPermission(request, "purchase.write");
    return vendorId === document.vendorId;
  }
  if (document.purpose === "product_image") {
    return Boolean(profile.id);
  }
  if (document.purpose === "opening_balance_schedule") {
    return false;
  }
  return false;
}
