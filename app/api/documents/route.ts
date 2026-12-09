import type { DbClient, DbQueryable } from "../../../db/client";
import { withDomainDb } from "../../../db/runtime";
import { getR2 } from "../../../db/storage";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../lib/auth-server";
import { DocumentUploadQuotaError, documentUploadQuotaResponse, reserveDocumentUpload } from "../../../lib/document-upload-quota";
import { requireVendorOnboardingAccess, requireVendorPermission } from "../../../lib/vendor-access";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const allowedPurposes = new Set([
  "drug_licence",
  "pharmacist_registration",
  "prescription",
  "offline_prescription",
  "delivery_proof",
  "cod_deposit_proof",
  "refund_payout_proof",
  "opening_balance_schedule",
  "purchase_order_document",
  "product_image",
]);
const proofExtensions = new Set(["jpg", "jpeg", "png", "pdf"]);
const mimeByExtension: Record<string, string[]> = {
  jpg: ["image/jpeg"], jpeg: ["image/jpeg"], png: ["image/png"], pdf: ["application/pdf"],
  doc: ["application/msword", "application/octet-stream"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip", "application/octet-stream"],
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

function matchesSignature(extension: string, bytes: Uint8Array) {
  if (extension === "jpg" || extension === "jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (extension === "png") return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => bytes[index] === value);
  if (extension === "pdf") return String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-";
  if (extension === "doc") return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((value, index) => bytes[index] === value);
  if (extension === "docx") return bytes[0] === 0x50 && bytes[1] === 0x4b && [0x03, 0x05, 0x07].includes(bytes[2]) && [0x04, 0x06, 0x08].includes(bytes[3]);
  return false;
}

async function sha256Hex(buffer: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function POST(request: Request) {
  let objectKey = "";
  let documentId = 0;
  try {
    const { profile } = await requireLocalProfile(request, ["customer", "vendor", "delivery", "admin"], { allowIncompleteVendor: true });
    const form = await request.formData();
    const file = form.get("file");
    const purpose = String(form.get("purpose") ?? "").trim();
    if (!(file instanceof File)) return Response.json({ error: "Choose a document to upload" }, { status: 400 });
    if (!allowedPurposes.has(purpose)) return Response.json({ error: "Document purpose is invalid" }, { status: 400 });
    if (!file.size || file.size > MAX_FILE_BYTES) return Response.json({ error: "Document must be smaller than 8 MB" }, { status: 400 });
    const filename = file.name.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 160);
    const extension = filename.split(".").pop()?.toLowerCase() ?? "";
    if (!mimeByExtension[extension]) return Response.json({ error: "Only JPG, JPEG, PNG, PDF, DOC and DOCX documents are accepted" }, { status: 400 });
    if ((purpose === "delivery_proof" || purpose === "cod_deposit_proof" || purpose === "refund_payout_proof" || purpose === "opening_balance_schedule") && !proofExtensions.has(extension)) {
      return Response.json({ error: "Proof documents must be a JPG, JPEG, PNG or PDF file" }, { status: 400 });
    }
    if ((purpose === "prescription" || purpose === "offline_prescription") && !proofExtensions.has(extension)) {
      return Response.json({ error: "Prescriptions must be a JPG, JPEG, PNG or PDF file" }, { status: 400 });
    }
    const declaredMime = file.type || "application/octet-stream";
    if (!mimeByExtension[extension].includes(declaredMime)) return Response.json({ error: "The filename and document type do not match" }, { status: 400 });

    let vendorId: number | null = null;
    let deliveryAssignment: { id: number; agentId: number; orderId: number; vendorId: number } | null = null;
    if (purpose === "delivery_proof") {
      if (profile.role !== "delivery") return Response.json({ error: "Only an assigned delivery rider may upload delivery proof" }, { status: 403 });
      const orderId = Number(form.get("orderId"));
      if (!Number.isInteger(orderId) || orderId < 1) return Response.json({ error: "Select the active delivery order first" }, { status: 400 });
      const assignment = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          return conn.queryOne<{
            id: number; agentId: number; orderId: number; proofDocumentId: number | null; vendorId: number;
          }>(
            `
              SELECT assignment.id, assignment.agent_id AS "agentId", assignment.order_id AS "orderId",
                assignment.proof_document_id AS "proofDocumentId", current_order.vendor_id AS "vendorId"
              FROM delivery_assignments assignment
              JOIN delivery_agents agent ON agent.id = assignment.agent_id
              JOIN orders current_order ON current_order.id = assignment.order_id
              WHERE assignment.order_id = $1 AND agent.profile_id = $2
                AND current_order.delivery_method = 'urmed'
                AND assignment.status IN ('assigned', 'picked_up', 'out_for_delivery')
                AND current_order.order_status NOT IN ('completed', 'cancelled')
              ORDER BY assignment.id DESC LIMIT 1
            `,
            [orderId, profile.id],
          );
        }
        return (conn as D1Database).prepare(`
          SELECT assignment.id, assignment.agent_id AS agentId, assignment.order_id AS orderId,
            assignment.proof_document_id AS proofDocumentId, current_order.vendor_id AS vendorId
          FROM delivery_assignments assignment
          JOIN delivery_agents agent ON agent.id = assignment.agent_id
          JOIN orders current_order ON current_order.id = assignment.order_id
          WHERE assignment.order_id = ? AND agent.profile_id = ?
            AND current_order.delivery_method = 'urmed'
            AND assignment.status IN ('assigned', 'picked_up', 'out_for_delivery')
            AND current_order.order_status NOT IN ('completed', 'cancelled')
          ORDER BY assignment.id DESC LIMIT 1
        `).bind(orderId, profile.id).first<{
          id: number; agentId: number; orderId: number; proofDocumentId: number | null; vendorId: number;
        }>();
      });
      if (!assignment) return Response.json({ error: "Only the rider assigned to an active delivery may upload proof" }, { status: 403 });
      if (assignment.proofDocumentId !== null) return Response.json({ error: "Delivery proof is already attached to this assignment" }, { status: 409 });
      vendorId = assignment.vendorId;
      deliveryAssignment = { id: assignment.id, agentId: assignment.agentId, orderId: assignment.orderId, vendorId: assignment.vendorId };
    } else if (purpose === "cod_deposit_proof") {
      if (profile.role !== "delivery") {
        return Response.json({ error: "Only an active delivery agent may upload COD deposit proof" }, { status: 403 });
      }
      const agentRow = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          return conn.queryOne<{ id: number }>(
            "SELECT id FROM delivery_agents WHERE profile_id = $1 LIMIT 1",
            [profile.id],
          );
        }
        return (conn as D1Database)
          .prepare("SELECT id FROM delivery_agents WHERE profile_id = ? LIMIT 1")
          .bind(profile.id)
          .first<{ id: number }>();
      });
      if (!agentRow) {
        return Response.json({ error: "Delivery-agent profile not found" }, { status: 404 });
      }
    } else if (purpose === "refund_payout_proof") {
      if (profile.role !== "vendor") {
        return Response.json({ error: "Only an authorized pharmacy operator may upload refund payout proof" }, { status: 403 });
      }
      vendorId = (await requireVendorPermission(request, "sale.write", { profile })).vendorId;
    } else if (purpose === "opening_balance_schedule") {
      if (profile.role !== "admin") {
        return Response.json({ error: "Only an active administrator may upload opening balance schedules" }, { status: 403 });
      }
      const rawVendorId = form.get("vendorId");
      if (rawVendorId !== null && String(rawVendorId).trim() !== "") {
        const parsedVendorId = Number(rawVendorId);
        if (!Number.isInteger(parsedVendorId) || parsedVendorId < 1) {
          return Response.json({ error: "Selected vendorId is invalid" }, { status: 400 });
        }
        const vendorRow = await withDomainDb(async (conn) => {
          if (isPgQueryable(conn)) {
            return conn.queryOne<{ id: number }>(
              "SELECT id FROM vendors WHERE id = $1 LIMIT 1",
              [parsedVendorId],
            );
          }
          return (conn as D1Database)
            .prepare("SELECT id FROM vendors WHERE id = ? LIMIT 1")
            .bind(parsedVendorId)
            .first<{ id: number }>();
        });
        if (!vendorRow) {
          return Response.json({ error: "Vendor not found" }, { status: 404 });
        }
        vendorId = vendorRow.id;
      }
    } else if (purpose === "drug_licence" || purpose === "pharmacist_registration") {
      if (profile.role !== "vendor") return Response.json({ error: "Only a pharmacy may upload this document" }, { status: 403 });
      vendorId = (await requireVendorOnboardingAccess(request)).vendorId;
    } else if (purpose === "offline_prescription") {
      if (profile.role !== "vendor") return Response.json({ error: "Only an operational pharmacy may capture a counter prescription" }, { status: 403 });
      vendorId = (await requireVendorPermission(request, "sale.write", { profile })).vendorId;
    } else if (purpose === "purchase_order_document") {
      if (profile.role !== "vendor") return Response.json({ error: "Only an authorized pharmacy operator may upload purchase order documents" }, { status: 403 });
      vendorId = (await requireVendorPermission(request, "purchase.write", { profile })).vendorId;
    } else if (purpose === "product_image") {
      if (profile.role === "vendor") {
        vendorId = (await requireVendorPermission(request, "product.submit", { profile })).vendorId;
      } else if (profile.role !== "admin") {
        return Response.json({ error: "Only an administrator or authorized vendor may upload product images" }, { status: 403 });
      }
    } else if (purpose === "prescription" && profile.role !== "customer") {
      return Response.json({ error: "Only a customer may upload a prescription" }, { status: 403 });
    }

    // Read bytes and verify file signatures only after role & tenant authorization passes.
    // Note: magic-byte validation verifies format signatures; no external malware scanner is configured.
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer.slice(0, 16));
    if (!matchesSignature(extension, bytes)) return Response.json({ error: "The document contents do not match its file type" }, { status: 400 });

    const checksum = await sha256Hex(buffer);
    const candidateObjectKey = `${purpose}/${vendorId ?? profile.id}/${crypto.randomUUID()}.${extension}`;
    documentId = await withDomainDb(async (db) => {
      const reservedId = await reserveDocumentUpload(db, {
        ownerProfileId: profile.id,
        vendorId,
        purpose,
        objectKey: candidateObjectKey,
        filename,
        mimeType: declaredMime,
        sizeBytes: file.size,
        checksum,
      });
      return reservedId;
    });
    objectKey = candidateObjectKey;
    await getR2().put(objectKey, buffer, {
      httpMetadata: { contentType: declaredMime, contentDisposition: `inline; filename="${filename.replaceAll('"', "")}"` },
      customMetadata: { purpose, sha256: checksum, ownerProfileId: String(profile.id), vendorId: String(vendorId ?? "") },
    });

    const requestId = request.headers.get("cf-ray") ?? "";
    const auditAfter = {
      purpose,
      filename,
      sizeBytes: file.size,
      sha256: checksum,
      ...(deliveryAssignment ? { orderId: deliveryAssignment.orderId, assignmentId: deliveryAssignment.id } : {}),
    };

    await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        await (conn as DbClient).transaction(async (tx) => {
          if (deliveryAssignment) {
            const docActivated = await tx.execute(
              `UPDATE stored_documents SET status = 'active'
               WHERE id = $1 AND owner_profile_id = $2 AND status = 'upload_pending'`,
              [documentId, profile.id],
            );
            const assignmentLinked = await tx.execute(
              `UPDATE delivery_assignments SET proof_document_id = $1
               WHERE id = $2 AND agent_id = $3 AND status IN ('assigned','picked_up','out_for_delivery')
                 AND proof_document_id IS NULL`,
              [documentId, deliveryAssignment.id, deliveryAssignment.agentId],
            );
            if (docActivated.rowCount !== 1 || assignmentLinked.rowCount !== 1) {
              throw new Error("Delivery assignment changed before proof upload activation");
            }
          } else {
            const docActivated = await tx.execute(
              `UPDATE stored_documents SET status = 'active'
               WHERE id = $1 AND owner_profile_id = $2 AND status = 'upload_pending'`,
              [documentId, profile.id],
            );
            if (docActivated.rowCount !== 1) {
              throw new Error("Document metadata changed before upload activation");
            }
          }
          await appendAuditEventInTransaction(tx, {
            vendorId,
            actorProfileId: profile.id,
            action: "document.uploaded",
            entityType: "stored_document",
            entityId: documentId,
            after: auditAfter,
            requestId,
          });
        });
        return;
      }

      const db = conn as D1Database;
      if (deliveryAssignment) {
        const activationResults = await db.batch([
          db.prepare(`UPDATE stored_documents SET status='active'
            WHERE id=? AND owner_profile_id=? AND status='upload_pending'`).bind(documentId, profile.id),
          db.prepare(`UPDATE delivery_assignments SET proof_document_id=?
            WHERE id=? AND agent_id=? AND status IN ('assigned','picked_up','out_for_delivery')
              AND proof_document_id IS NULL`).bind(documentId, deliveryAssignment.id, deliveryAssignment.agentId),
        ]);
        if (!activationResults[0]?.meta.changes || !activationResults[1]?.meta.changes) {
          throw new Error("Delivery assignment changed before proof upload activation");
        }
      } else {
        const activated = await db.prepare(`UPDATE stored_documents SET status='active'
          WHERE id=? AND owner_profile_id=? AND status='upload_pending'`).bind(documentId, profile.id).run();
        if (!activated.meta.changes) throw new Error("Document metadata changed before upload activation");
      }
      await appendAuditEvent({
        vendorId,
        actorProfileId: profile.id,
        action: "document.uploaded",
        entityType: "stored_document",
        entityId: documentId,
        after: auditAfter,
        requestId,
      }, db);
    });

    return Response.json({
      document: {
        id: documentId,
        filename,
        purpose,
        sizeBytes: file.size,
        status: "content_validated",
        ...(deliveryAssignment ? { orderId: deliveryAssignment.orderId, assignmentId: deliveryAssignment.id } : {}),
      },
    }, { status: 201 });
  } catch (error) {
    if (objectKey) {
      try { await getR2().delete(objectKey); } catch { /* best-effort R2 rollback */ }
    }
    if (documentId) {
      try {
        await withDomainDb(async (conn) => {
          if (isPgQueryable(conn)) {
            await conn.execute("DELETE FROM stored_documents WHERE id = $1", [documentId]);
            return;
          }
          await (conn as D1Database).prepare("DELETE FROM stored_documents WHERE id=?").bind(documentId).run();
        });
      } catch { /* best-effort metadata rollback */ }
    }
    if (error instanceof DocumentUploadQuotaError) {
      return documentUploadQuotaResponse(error);
    }
    return errorResponse(error);
  }
}
