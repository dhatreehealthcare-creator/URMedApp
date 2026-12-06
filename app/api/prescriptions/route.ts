import type { DbClient, DbTransaction } from "../../../db/client";
import { withDomainDb } from "../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../lib/auth-server";
import { requireVendorPermission } from "../../../lib/vendor-access";
import { requireIsoDate } from "../../../lib/date-controls";
import { currentOperationalVendorPredicate } from "../../../lib/operational-vendor";

function isPgClient(db: D1Database | DbClient | DbTransaction): db is DbClient | DbTransaction {
  return "engine" in db && db.engine === "postgres";
}

function text(value: unknown, maximum: number) {
  return String(value ?? "").trim().slice(0, maximum);
}

function date(value: unknown) {
  const result = requireIsoDate(value, "Prescription date", true);
  if (!result) return null;
  if (result > new Date().toISOString().slice(0, 10)) throw new Response("Prescription date cannot be in the future", { status: 400 });
  return result;
}

function prescriptionNumber() {
  return `RX-${Date.now().toString(36).toUpperCase()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
}

function prescriptionStatusLabel(status: string): string {
  if (status === "uploaded") return "Under Review";
  if (status === "clarification_required") return "Clearer Copy Required";
  if (status === "approved" || status === "rejected") return "Reviewed";
  return status.replaceAll("_", " ");
}

function prescriptionReviewDecision(status: string): string | null {
  if (status === "approved" || status === "rejected" || status === "clarification_required") return status;
  return null;
}

type EnrichedPrescriptionItem = {
  id: number;
  prescriptionId: number;
  productId: number | null;
  medicineText: string;
  dosageText: string;
  durationText: string;
  quantityApproved: number | null;
  productName: string | null;
  composition: string | null;
  dosageForm: string | null;
  packaging: string | null;
  unitsPerPack: number;
  inventoryId: number | null;
  salePricePaise: number | null;
  mrpPaise: number | null;
  unitPricePaise: number | null;
  availableQuantity: number | null;
  inStock: boolean;
};

async function attachPrescriptionItems(
  conn: D1Database | DbClient | DbTransaction,
  rows: Array<Record<string, unknown>>,
) {
  if (!rows.length) return rows;
  const ids = rows.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
  const itemsByPrescription = new Map<number, EnrichedPrescriptionItem[]>();

  if (ids.length) {
    if (isPgClient(conn)) {
      const itemRes = await conn.query<Record<string, unknown>>(
        `
          SELECT pi.id, pi.prescription_id AS "prescriptionId", pi.product_id AS "productId",
            pi.medicine_text AS "medicineText", pi.dosage_text AS "dosageText",
            pi.duration_text AS "durationText", pi.quantity_approved AS "quantityApproved",
            prod.name AS "productName", prod.composition, COALESCE(df.name, '') AS "dosageForm",
            prod.packaging, GREATEST(COALESCE(prod.units_per_pack, 1), 1) AS "unitsPerPack",
            inv.id AS "inventoryId", inv.sale_price_paise AS "salePricePaise",
            COALESCE(NULLIF(inv.mrp_paise, 0), inv.sale_price_paise) AS "mrpPaise",
            (inv.quantity - inv.reserved_quantity) AS "availableQuantity"
          FROM prescription_items pi
          JOIN prescriptions pr ON pr.id = pi.prescription_id
          LEFT JOIN products prod ON prod.id = pi.product_id
          LEFT JOIN dosage_forms df ON df.id = prod.dosage_form_id
          LEFT JOIN pharmacy_inventory inv ON inv.id = (
            SELECT offer.id FROM pharmacy_inventory offer
            WHERE offer.product_id = pi.product_id AND offer.vendor_id = pr.vendor_id
              AND offer.active = TRUE AND offer.quarantine_status = 'available'
              AND offer.cold_chain_status IN ('not_applicable', 'within_range')
              AND offer.expiry_date IS NOT NULL
              AND offer.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
              AND (offer.quantity - offer.reserved_quantity) > 0
            ORDER BY offer.sale_price_paise ASC, offer.expiry_date ASC, offer.id ASC
            LIMIT 1
          )
          WHERE pi.prescription_id = ANY($1::bigint[])
          ORDER BY pi.id ASC
        `,
        [ids],
      );
      for (const item of itemRes.rows) {
        const pid = Number(item.prescriptionId);
        const unitsPerPack = Math.max(1, Number(item.unitsPerPack ?? 1));
        const salePricePaise = item.salePricePaise === null || item.salePricePaise === undefined ? null : Number(item.salePricePaise);
        const mrpPaise = item.mrpPaise === null || item.mrpPaise === undefined ? salePricePaise : Number(item.mrpPaise);
        const availableQuantity = item.availableQuantity === null || item.availableQuantity === undefined ? null : Number(item.availableQuantity);
        const list = itemsByPrescription.get(pid) ?? [];
        list.push({
          id: Number(item.id),
          prescriptionId: pid,
          productId: item.productId ? Number(item.productId) : null,
          medicineText: String(item.medicineText ?? ""),
          dosageText: String(item.dosageText ?? ""),
          durationText: String(item.durationText ?? ""),
          quantityApproved: item.quantityApproved === null || item.quantityApproved === undefined ? null : Number(item.quantityApproved),
          productName: item.productName ? String(item.productName) : null,
          composition: item.composition ? String(item.composition) : null,
          dosageForm: item.dosageForm ? String(item.dosageForm) : null,
          packaging: item.packaging ? String(item.packaging) : null,
          unitsPerPack,
          inventoryId: item.inventoryId ? Number(item.inventoryId) : null,
          salePricePaise,
          mrpPaise,
          unitPricePaise: salePricePaise === null ? null : Math.round(salePricePaise / unitsPerPack),
          availableQuantity,
          inStock: Boolean(item.inventoryId && availableQuantity && availableQuantity > 0),
        });
        itemsByPrescription.set(pid, list);
      }
    } else {
      const placeholders = ids.map(() => "?").join(",");
      const itemRes = await conn.prepare(
        `
          SELECT pi.id, pi.prescription_id AS prescriptionId, pi.product_id AS productId,
            pi.medicine_text AS medicineText, pi.dosage_text AS dosageText,
            pi.duration_text AS durationText, pi.quantity_approved AS quantityApproved,
            prod.name AS productName, prod.composition, COALESCE(df.name, '') AS dosageForm,
            prod.packaging, CASE WHEN COALESCE(prod.units_per_pack, 1) > 1 THEN prod.units_per_pack ELSE 1 END AS unitsPerPack,
            inv.id AS inventoryId, inv.sale_price_paise AS salePricePaise,
            COALESCE(NULLIF(inv.mrp_paise, 0), inv.sale_price_paise) AS mrpPaise,
            (inv.quantity - inv.reserved_quantity) AS availableQuantity
          FROM prescription_items pi
          JOIN prescriptions pr ON pr.id = pi.prescription_id
          LEFT JOIN products prod ON prod.id = pi.product_id
          LEFT JOIN dosage_forms df ON df.id = prod.dosage_form_id
          LEFT JOIN pharmacy_inventory inv ON inv.id = (
            SELECT offer.id FROM pharmacy_inventory offer
            WHERE offer.product_id = pi.product_id AND offer.vendor_id = pr.vendor_id
              AND offer.active = 1 AND offer.quarantine_status = 'available'
              AND offer.cold_chain_status IN ('not_applicable', 'within_range')
              AND offer.expiry_date IS NOT NULL AND date(offer.expiry_date) >= date('now')
              AND (offer.quantity - offer.reserved_quantity) > 0
            ORDER BY offer.sale_price_paise ASC, date(offer.expiry_date) ASC, offer.id ASC
            LIMIT 1
          )
          WHERE pi.prescription_id IN (${placeholders})
          ORDER BY pi.id ASC
        `,
      ).bind(...ids).all<Record<string, unknown>>();
      for (const item of itemRes.results) {
        const pid = Number(item.prescriptionId);
        const unitsPerPack = Math.max(1, Number(item.unitsPerPack ?? 1));
        const salePricePaise = item.salePricePaise === null || item.salePricePaise === undefined ? null : Number(item.salePricePaise);
        const mrpPaise = item.mrpPaise === null || item.mrpPaise === undefined ? salePricePaise : Number(item.mrpPaise);
        const availableQuantity = item.availableQuantity === null || item.availableQuantity === undefined ? null : Number(item.availableQuantity);
        const list = itemsByPrescription.get(pid) ?? [];
        list.push({
          id: Number(item.id),
          prescriptionId: pid,
          productId: item.productId ? Number(item.productId) : null,
          medicineText: String(item.medicineText ?? ""),
          dosageText: String(item.dosageText ?? ""),
          durationText: String(item.durationText ?? ""),
          quantityApproved: item.quantityApproved === null || item.quantityApproved === undefined ? null : Number(item.quantityApproved),
          productName: item.productName ? String(item.productName) : null,
          composition: item.composition ? String(item.composition) : null,
          dosageForm: item.dosageForm ? String(item.dosageForm) : null,
          packaging: item.packaging ? String(item.packaging) : null,
          unitsPerPack,
          inventoryId: item.inventoryId ? Number(item.inventoryId) : null,
          salePricePaise,
          mrpPaise,
          unitPricePaise: salePricePaise === null ? null : Math.round(salePricePaise / unitsPerPack),
          availableQuantity,
          inStock: Boolean(item.inventoryId && availableQuantity && availableQuantity > 0),
        });
        itemsByPrescription.set(pid, list);
      }
    }
  }

  return rows.map((row) => {
    const status = String(row.status ?? "");
    return {
      ...row,
      statusLabel: prescriptionStatusLabel(status),
      reviewDecision: prescriptionReviewDecision(status),
      canReplaceBeforeReview: status === "uploaded" || status === "clarification_required",
      items: itemsByPrescription.get(Number(row.id)) ?? [],
    };
  });
}

async function listForCustomer(conn: D1Database | DbClient | DbTransaction, profileId: number) {
  if (isPgClient(conn)) {
    const res = await conn.query<Record<string, unknown>>(
      `
        SELECT p.id, p.prescription_number AS "prescriptionNumber", p.vendor_id AS "vendorId",
          v.business_name AS "businessName", p.document_id AS "documentId",
          d.original_filename AS "documentName", p.patient_name AS "patientName",
          p.patient_address AS "patientAddress", p.prescriber_name AS "prescriberName",
          p.prescriber_address AS "prescriberAddress", p.prescribed_on::text AS "prescribedOn",
          p.serial_number AS "serialNumber", p.status, p.rejection_reason AS "rejectionReason",
          p.created_at::text AS "createdAt", p.reviewed_at::text AS "reviewedAt",
          (SELECT notes FROM prescription_reviews r WHERE r.prescription_id = p.id ORDER BY r.id DESC LIMIT 1) AS "reviewNotes",
          (SELECT string_agg(o.order_number, ', ' ORDER BY o.id) FROM orders o WHERE o.prescription_id = p.id) AS "orderNumbers"
        FROM prescriptions p
        LEFT JOIN vendors v ON v.id = p.vendor_id
        JOIN stored_documents d ON d.id = p.document_id
        WHERE p.customer_profile_id = $1
        ORDER BY p.created_at DESC
        LIMIT 100
      `,
      [profileId],
    );
    return attachPrescriptionItems(
      conn,
      res.rows.map((row) => ({
        ...row,
        id: Number(row.id),
        vendorId: row.vendorId === null ? null : Number(row.vendorId),
        documentId: Number(row.documentId),
      })),
    );
  }
  const result = await conn.prepare(`
    SELECT p.id, p.prescription_number AS prescriptionNumber, p.vendor_id AS vendorId,
      v.business_name AS businessName, p.document_id AS documentId,
      d.original_filename AS documentName, p.patient_name AS patientName,
      p.patient_address AS patientAddress, p.prescriber_name AS prescriberName,
      p.prescriber_address AS prescriberAddress, p.prescribed_on AS prescribedOn,
      p.serial_number AS serialNumber, p.status, p.rejection_reason AS rejectionReason,
      p.created_at AS createdAt, p.reviewed_at AS reviewedAt,
      (SELECT notes FROM prescription_reviews r WHERE r.prescription_id = p.id ORDER BY r.id DESC LIMIT 1) AS reviewNotes,
      (SELECT group_concat(o.order_number, ', ') FROM orders o WHERE o.prescription_id = p.id) AS orderNumbers
    FROM prescriptions p
    LEFT JOIN vendors v ON v.id = p.vendor_id
    JOIN stored_documents d ON d.id = p.document_id
    WHERE p.customer_profile_id = ? ORDER BY p.created_at DESC LIMIT 100
  `).bind(profileId).all();
  return attachPrescriptionItems(conn, result.results as Array<Record<string, unknown>>);
}

async function listForVendor(conn: D1Database | DbClient | DbTransaction, vendorId: number) {
  if (isPgClient(conn)) {
    const res = await conn.query<Record<string, unknown>>(
      `
        SELECT p.id, p.prescription_number AS "prescriptionNumber", p.vendor_id AS "vendorId",
          v.business_name AS "businessName", p.document_id AS "documentId",
          d.original_filename AS "documentName", p.patient_name AS "patientName",
          p.patient_address AS "patientAddress", p.prescriber_name AS "prescriberName",
          p.prescriber_address AS "prescriberAddress", p.prescribed_on::text AS "prescribedOn",
          p.serial_number AS "serialNumber", p.status, p.rejection_reason AS "rejectionReason",
          p.created_at::text AS "createdAt", p.reviewed_at::text AS "reviewedAt",
          c.name AS "customerName", c.phone AS "customerPhone",
          (SELECT notes FROM prescription_reviews r WHERE r.prescription_id = p.id ORDER BY r.id DESC LIMIT 1) AS "reviewNotes",
          (SELECT string_agg(o.order_number, ', ' ORDER BY o.id) FROM orders o WHERE o.prescription_id = p.id) AS "orderNumbers"
        FROM prescriptions p
        JOIN vendors v ON v.id = p.vendor_id
        JOIN account_profiles c ON c.id = p.customer_profile_id
        JOIN stored_documents d ON d.id = p.document_id
        WHERE p.vendor_id = $1
        ORDER BY CASE p.status WHEN 'uploaded' THEN 0 WHEN 'clarification_required' THEN 1 ELSE 2 END, p.created_at DESC
        LIMIT 100
      `,
      [vendorId],
    );
    return attachPrescriptionItems(
      conn,
      res.rows.map((row) => ({
        ...row,
        id: Number(row.id),
        vendorId: Number(row.vendorId),
        documentId: Number(row.documentId),
      })),
    );
  }
  const result = await conn.prepare(`
    SELECT p.id, p.prescription_number AS prescriptionNumber, p.vendor_id AS vendorId,
      v.business_name AS businessName, p.document_id AS documentId,
      d.original_filename AS documentName, p.patient_name AS patientName,
      p.patient_address AS patientAddress, p.prescriber_name AS prescriberName,
      p.prescriber_address AS prescriberAddress, p.prescribed_on AS prescribedOn,
      p.serial_number AS serialNumber, p.status, p.rejection_reason AS rejectionReason,
      p.created_at AS createdAt, p.reviewed_at AS reviewedAt,
      c.name AS customerName, c.phone AS customerPhone,
      (SELECT notes FROM prescription_reviews r WHERE r.prescription_id = p.id ORDER BY r.id DESC LIMIT 1) AS reviewNotes,
      (SELECT group_concat(o.order_number, ', ') FROM orders o WHERE o.prescription_id = p.id) AS orderNumbers
    FROM prescriptions p
    JOIN vendors v ON v.id = p.vendor_id
    JOIN account_profiles c ON c.id = p.customer_profile_id
    JOIN stored_documents d ON d.id = p.document_id
    WHERE p.vendor_id = ? ORDER BY CASE p.status WHEN 'uploaded' THEN 0 WHEN 'clarification_required' THEN 1 ELSE 2 END, p.created_at DESC LIMIT 100
  `).bind(vendorId).all();
  return attachPrescriptionItems(conn, result.results as Array<Record<string, unknown>>);
}

export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer", "vendor"]);
    if (profile.role === "vendor") {
      const { vendorId } = await requireVendorPermission(request, "prescription.review");
      const prescriptions = await withDomainDb((conn) => listForVendor(conn, vendorId));
      return Response.json({ prescriptions }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const prescriptions = await withDomainDb((conn) => listForCustomer(conn, profile.id));
    return Response.json({ prescriptions }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const body = await request.json() as Record<string, unknown>;
    const documentId = Number(body.documentId);
    const vendorId = Number(body.vendorId);
    const replacePrescriptionId = Number(body.replacePrescriptionId || 0);
    const patientName = text(body.patientName || profile.name, 140);
    const patientAddress = text(body.patientAddress, 500);
    const prescriberName = text(body.prescriberName, 140);
    const prescriberAddress = text(body.prescriberAddress, 500);
    const prescribedOn = date(body.prescribedOn);
    const serialNumber = text(body.serialNumber, 80);
    if (!Number.isInteger(documentId) || documentId < 1 || !Number.isInteger(vendorId) || vendorId < 1) return Response.json({ error: "Choose a pharmacy and upload the prescription document first" }, { status: 400 });
    if (!patientName || !patientAddress || !prescriberName || !prescribedOn) return Response.json({ error: "Patient name, address, prescriber and prescription date are required" }, { status: 400 });

    return await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        const requestId = request.headers.get("cf-ray") ?? "";
        const operationalVendor = currentOperationalVendorPredicate("v", { dialect: "postgres" });
        return conn.transaction(async (tx) => {
          const vendor = await tx.queryOne<{ id: number }>(
            `SELECT v.id FROM vendors v WHERE v.id = $1 AND ${operationalVendor} LIMIT 1`,
            [vendorId],
          );
          if (!vendor) return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
          const document = await tx.queryOne<{ id: number }>(
            `
              SELECT id FROM stored_documents
              WHERE id = $1 AND owner_profile_id = $2
                AND purpose = 'prescription' AND status = 'active' AND malware_status = 'content_validated'
              LIMIT 1
              FOR UPDATE
            `,
            [documentId, profile.id],
          );
          if (!document) return Response.json({ error: "The uploaded prescription document could not be verified" }, { status: 400 });

          let prescriptionId: number;
          let number: string;
          if (replacePrescriptionId) {
            const existing = await tx.queryOne<{ id: number; prescriptionNumber: string; vendorId: number }>(
              `
                SELECT id, prescription_number AS "prescriptionNumber", vendor_id AS "vendorId"
                FROM prescriptions
                WHERE id = $1 AND customer_profile_id = $2 AND status IN ('uploaded', 'clarification_required')
                LIMIT 1
                FOR UPDATE
              `,
              [replacePrescriptionId, profile.id],
            );
            if (!existing || Number(existing.vendorId) !== vendorId) {
              return Response.json({ error: "Only an unreviewed prescription or one awaiting clarification can be replaced" }, { status: 409 });
            }
            prescriptionId = Number(existing.id);
            number = existing.prescriptionNumber;
            const replaced = await tx.execute(
              `
                UPDATE prescriptions
                SET document_id = $1, patient_name = $2, patient_address = $3, prescriber_name = $4,
                    prescriber_address = $5, prescribed_on = $6::date, serial_number = $7,
                    status = 'uploaded', rejection_reason = '', reviewed_at = NULL
                WHERE id = $8 AND EXISTS (SELECT 1 FROM vendors v WHERE v.id = prescriptions.vendor_id AND ${operationalVendor})
              `,
              [documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber, prescriptionId],
            );
            if (!replaced.rowCount) {
              return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
            }
            await tx.execute(
              `UPDATE stored_documents SET vendor_id = $1 WHERE id = $2`,
              [vendorId, documentId],
            );
            await tx.execute(
              `
                UPDATE orders
                SET prescription_status = 'pending_review',
                    order_status = 'awaiting_prescription_review',
                    delivery_status = 'pharmacist_review',
                    updated_at = CURRENT_TIMESTAMP
                WHERE prescription_id = $1 AND order_status <> 'cancelled'
              `,
              [prescriptionId],
            );
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "prescription.resubmitted",
              entityType: "prescription",
              entityId: prescriptionId,
              after: { documentId, patientName, prescriberName, prescribedOn },
              requestId,
            });
          } else {
            number = prescriptionNumber();
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO prescriptions (
                  prescription_number, customer_profile_id, vendor_id, document_id,
                  patient_name, patient_address, prescriber_name, prescriber_address,
                  prescribed_on, serial_number, status
                )
                SELECT $1, $2, v.id, $3, $4, $5, $6, $7, $8::date, $9, 'uploaded'
                FROM vendors v
                WHERE v.id = $10 AND ${operationalVendor}
                RETURNING id
              `,
              [number, profile.id, documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber, vendorId],
            );
            if (!inserted) {
              return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
            }
            prescriptionId = Number(inserted.id);
            await tx.execute(`UPDATE stored_documents SET vendor_id = $1 WHERE id = $2`, [vendorId, documentId]);
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "prescription.uploaded",
              entityType: "prescription",
              entityId: prescriptionId,
              after: { number, documentId, patientName, prescriberName, prescribedOn },
              requestId,
            });
          }
          return Response.json(
            {
              prescription: {
                id: prescriptionId,
                prescriptionNumber: number,
                status: "uploaded",
                statusLabel: prescriptionStatusLabel("uploaded"),
              },
              prescriptions: await listForCustomer(tx, profile.id),
            },
            { status: replacePrescriptionId ? 200 : 201 },
          );
        });
      }

      const db = conn as D1Database;
      const operationalVendor = currentOperationalVendorPredicate("v");
      const vendor = await db.prepare(`SELECT v.id FROM vendors v WHERE v.id = ? AND ${operationalVendor} LIMIT 1`).bind(vendorId).first();
      if (!vendor) return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
      const document = await db.prepare(`SELECT id FROM stored_documents WHERE id = ? AND owner_profile_id = ?
        AND purpose = 'prescription' AND status = 'active' AND malware_status = 'content_validated' LIMIT 1`).bind(documentId, profile.id).first();
      if (!document) return Response.json({ error: "The uploaded prescription document could not be verified" }, { status: 400 });

      let prescriptionId: number;
      let number: string;
      if (replacePrescriptionId) {
        const existing = await db.prepare(`SELECT id, prescription_number AS prescriptionNumber, vendor_id AS vendorId
          FROM prescriptions WHERE id = ? AND customer_profile_id = ? AND status IN ('uploaded', 'clarification_required') LIMIT 1`)
          .bind(replacePrescriptionId, profile.id).first<{ id: number; prescriptionNumber: string; vendorId: number }>();
        if (!existing || existing.vendorId !== vendorId) return Response.json({ error: "Only an unreviewed prescription or one awaiting clarification can be replaced" }, { status: 409 });
        prescriptionId = existing.id; number = existing.prescriptionNumber;
        const replacement = await db.batch([
          db.prepare(`UPDATE prescriptions SET document_id = ?, patient_name = ?, patient_address = ?, prescriber_name = ?,
            prescriber_address = ?, prescribed_on = ?, serial_number = ?, status = 'uploaded', rejection_reason = '', reviewed_at = NULL
            WHERE id = ? AND EXISTS (SELECT 1 FROM vendors v WHERE v.id = prescriptions.vendor_id AND ${operationalVendor})`)
            .bind(documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber, prescriptionId),
          db.prepare(`UPDATE stored_documents SET vendor_id = ? WHERE id = ?
            AND EXISTS (SELECT 1 FROM prescriptions refreshed WHERE refreshed.id = ? AND refreshed.document_id = ? AND refreshed.status = 'uploaded')`)
            .bind(vendorId, documentId, prescriptionId, documentId),
          db.prepare(`UPDATE orders SET prescription_status = 'pending_review', order_status = 'awaiting_prescription_review',
            delivery_status = 'pharmacist_review', updated_at = CURRENT_TIMESTAMP
            WHERE prescription_id = ? AND order_status <> 'cancelled'
              AND EXISTS (SELECT 1 FROM prescriptions refreshed WHERE refreshed.id = ? AND refreshed.document_id = ? AND refreshed.status = 'uploaded')`)
            .bind(prescriptionId, prescriptionId, documentId),
        ]);
        if (!replacement[0]?.meta.changes) return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
        await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "prescription.resubmitted", entityType: "prescription", entityId: prescriptionId, after: { documentId, patientName, prescriberName, prescribedOn }, requestId: request.headers.get("cf-ray") ?? "" });
      } else {
        number = prescriptionNumber();
        const inserted = await db.prepare(`INSERT INTO prescriptions (prescription_number, customer_profile_id, vendor_id,
          document_id, patient_name, patient_address, prescriber_name, prescriber_address, prescribed_on, serial_number, status)
          SELECT ?, ?, v.id, ?, ?, ?, ?, ?, ?, ?, 'uploaded' FROM vendors v
          WHERE v.id = ? AND ${operationalVendor}`)
          .bind(number, profile.id, documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber, vendorId).run();
        if (!inserted.meta.changes) return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
        prescriptionId = Number(inserted.meta.last_row_id);
        await db.prepare("UPDATE stored_documents SET vendor_id = ? WHERE id = ?").bind(vendorId, documentId).run();
        await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "prescription.uploaded", entityType: "prescription", entityId: prescriptionId, after: { number, documentId, patientName, prescriberName, prescribedOn }, requestId: request.headers.get("cf-ray") ?? "" });
      }
      return Response.json({
        prescription: {
          id: prescriptionId,
          prescriptionNumber: number,
          status: "uploaded",
          statusLabel: prescriptionStatusLabel("uploaded"),
        },
        prescriptions: await listForCustomer(db, profile.id),
      }, { status: replacePrescriptionId ? 200 : 201 });
    });
  } catch (error) {
    return errorResponse(error);
  }
}
