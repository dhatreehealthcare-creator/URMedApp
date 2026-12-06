import type { DbClient, DbTransaction } from "../../../db/client";
import { withDomainDb } from "../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../lib/auth-server";
import { requireVendorPermission } from "../../../lib/vendor-access";
import { requireIsoDate } from "../../../lib/date-controls";
import { currentOperationalVendorPredicate } from "../../../lib/operational-vendor";
import { listVendorBranches, queryStaffAssignedBranchId } from "../../../lib/vendor-branches";
import {
  appendPreviousDocumentId,
  applyPrescriptionDashboardFilters,
  detectPrescriptionCapabilities,
  enrichPrescriptionRecords,
  getVerifiedPharmacistForProfile,
  parsePrescriptionDashboardFilters,
  summarizePrescriptionQueue,
} from "../../../lib/prescription-management";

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
  if (status === "uploaded" || status === "under_review") return "Under Review";
  if (status === "clarification_required") return "Clearer Copy Required";
  if (status === "approved") return "Reviewed & Approved";
  if (status === "rejected") return "Reviewed (Rejected)";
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
      canWithdrawBeforeReview: status === "uploaded" && !row.orderNumbers,
      items: itemsByPrescription.get(Number(row.id)) ?? [],
    };
  });
}

async function listForCustomer(conn: D1Database | DbClient | DbTransaction, profileId: number) {
  const caps = await detectPrescriptionCapabilities(conn);
  if (isPgClient(conn)) {
    const res = await conn.query<Record<string, unknown>>(
      `
        SELECT p.id, p.prescription_number AS "prescriptionNumber", p.vendor_id AS "vendorId",
          ${caps.hasBranchId ? 'p.branch_id AS "branchId", b.name AS "branchName",' : 'NULL::bigint AS "branchId", NULL::text AS "branchName",'}
          ${caps.hasAssignedPharmacistId ? 'p.assigned_pharmacist_id AS "assignedPharmacistId", aph.full_name AS "assignedPharmacistName",' : 'NULL::bigint AS "assignedPharmacistId", NULL::text AS "assignedPharmacistName",'}
          ${caps.hasReviewStartedAt ? 'p.review_started_at::text AS "reviewStartedAt",' : 'NULL::text AS "reviewStartedAt",'}
          ${caps.hasReplacementHistory ? 'p.replaced_count AS "replacedCount", p.previous_document_ids_json AS "previousDocumentIdsJson", p.last_replaced_at::text AS "lastReplacedAt",' : '0 AS "replacedCount", \'[]\' AS "previousDocumentIdsJson", NULL::text AS "lastReplacedAt",'}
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
        ${caps.hasBranchId ? "LEFT JOIN vendor_branches b ON b.id = p.branch_id" : ""}
        ${caps.hasAssignedPharmacistId ? "LEFT JOIN pharmacists aph ON aph.id = p.assigned_pharmacist_id" : ""}
        JOIN stored_documents d ON d.id = p.document_id
        WHERE p.customer_profile_id = $1 AND p.status <> 'cancelled'
        ORDER BY p.created_at DESC
        LIMIT 100
      `,
      [profileId],
    );
    const withItems = await attachPrescriptionItems(
      conn,
      res.rows.map((row) => ({
        ...row,
        id: Number(row.id),
        vendorId: row.vendorId === null ? null : Number(row.vendorId),
        documentId: Number(row.documentId),
      })),
    );
    return enrichPrescriptionRecords(conn, withItems, caps);
  }
  const result = await conn.prepare(`
    SELECT p.id, p.prescription_number AS prescriptionNumber, p.vendor_id AS vendorId,
      ${caps.hasBranchId ? "p.branch_id AS branchId, b.name AS branchName," : "NULL AS branchId, NULL AS branchName,"}
      ${caps.hasAssignedPharmacistId ? "p.assigned_pharmacist_id AS assignedPharmacistId, aph.full_name AS assignedPharmacistName," : "NULL AS assignedPharmacistId, NULL AS assignedPharmacistName,"}
      ${caps.hasReviewStartedAt ? "p.review_started_at AS reviewStartedAt," : "NULL AS reviewStartedAt,"}
      ${caps.hasReplacementHistory ? "p.replaced_count AS replacedCount, p.previous_document_ids_json AS previousDocumentIdsJson, p.last_replaced_at AS lastReplacedAt," : "0 AS replacedCount, '[]' AS previousDocumentIdsJson, NULL AS lastReplacedAt,"}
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
    ${caps.hasBranchId ? "LEFT JOIN vendor_branches b ON b.id = p.branch_id" : ""}
    ${caps.hasAssignedPharmacistId ? "LEFT JOIN pharmacists aph ON aph.id = p.assigned_pharmacist_id" : ""}
    JOIN stored_documents d ON d.id = p.document_id
    WHERE p.customer_profile_id = ? AND p.status <> 'cancelled'
    ORDER BY p.created_at DESC LIMIT 100
  `).bind(profileId).all();
  const withItems = await attachPrescriptionItems(conn, result.results as Array<Record<string, unknown>>);
  return enrichPrescriptionRecords(conn, withItems, caps);
}

async function listForVendor(
  conn: D1Database | DbClient | DbTransaction,
  vendorId: number,
  staffBranchId: number | null = null,
) {
  const caps = await detectPrescriptionCapabilities(conn);
  const filterByBranch = staffBranchId !== null && caps.hasBranchId;
  if (isPgClient(conn)) {
    const res = await conn.query<Record<string, unknown>>(
      `
        SELECT p.id, p.prescription_number AS "prescriptionNumber", p.vendor_id AS "vendorId",
          ${caps.hasBranchId ? 'p.branch_id AS "branchId", b.name AS "branchName",' : 'NULL::bigint AS "branchId", NULL::text AS "branchName",'}
          ${caps.hasAssignedPharmacistId ? 'p.assigned_pharmacist_id AS "assignedPharmacistId", aph.full_name AS "assignedPharmacistName",' : 'NULL::bigint AS "assignedPharmacistId", NULL::text AS "assignedPharmacistName",'}
          ${caps.hasReviewStartedAt ? 'p.review_started_at::text AS "reviewStartedAt",' : 'NULL::text AS "reviewStartedAt",'}
          ${caps.hasReplacementHistory ? 'p.replaced_count AS "replacedCount", p.previous_document_ids_json AS "previousDocumentIdsJson", p.last_replaced_at::text AS "lastReplacedAt",' : '0 AS "replacedCount", \'[]\' AS "previousDocumentIdsJson", NULL::text AS "lastReplacedAt",'}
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
        ${caps.hasBranchId ? "LEFT JOIN vendor_branches b ON b.id = p.branch_id" : ""}
        ${caps.hasAssignedPharmacistId ? "LEFT JOIN pharmacists aph ON aph.id = p.assigned_pharmacist_id" : ""}
        JOIN stored_documents d ON d.id = p.document_id
        WHERE p.vendor_id = $1 AND p.status <> 'cancelled'
          ${filterByBranch ? "AND p.branch_id = $2" : ""}
        ORDER BY CASE p.status WHEN 'uploaded' THEN 0 WHEN 'under_review' THEN 1 WHEN 'clarification_required' THEN 2 ELSE 3 END, p.created_at DESC
        LIMIT 200
      `,
      filterByBranch ? [vendorId, staffBranchId] : [vendorId],
    );
    const withItems = await attachPrescriptionItems(
      conn,
      res.rows.map((row) => ({
        ...row,
        id: Number(row.id),
        vendorId: Number(row.vendorId),
        documentId: Number(row.documentId),
      })),
    );
    return enrichPrescriptionRecords(conn, withItems, caps);
  }
  const stmt = filterByBranch
    ? conn.prepare(`
        SELECT p.id, p.prescription_number AS prescriptionNumber, p.vendor_id AS vendorId,
          p.branch_id AS branchId, b.name AS branchName,
          ${caps.hasAssignedPharmacistId ? "p.assigned_pharmacist_id AS assignedPharmacistId, aph.full_name AS assignedPharmacistName," : "NULL AS assignedPharmacistId, NULL AS assignedPharmacistName,"}
          ${caps.hasReviewStartedAt ? "p.review_started_at AS reviewStartedAt," : "NULL AS reviewStartedAt,"}
          ${caps.hasReplacementHistory ? "p.replaced_count AS replacedCount, p.previous_document_ids_json AS previousDocumentIdsJson, p.last_replaced_at AS lastReplacedAt," : "0 AS replacedCount, '[]' AS previousDocumentIdsJson, NULL AS lastReplacedAt,"}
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
        LEFT JOIN vendor_branches b ON b.id = p.branch_id
        ${caps.hasAssignedPharmacistId ? "LEFT JOIN pharmacists aph ON aph.id = p.assigned_pharmacist_id" : ""}
        JOIN stored_documents d ON d.id = p.document_id
        WHERE p.vendor_id = ? AND p.status <> 'cancelled' AND p.branch_id = ?
        ORDER BY CASE p.status WHEN 'uploaded' THEN 0 WHEN 'under_review' THEN 1 WHEN 'clarification_required' THEN 2 ELSE 3 END, p.created_at DESC LIMIT 200
      `).bind(vendorId, staffBranchId)
    : conn.prepare(`
        SELECT p.id, p.prescription_number AS prescriptionNumber, p.vendor_id AS vendorId,
          ${caps.hasBranchId ? "p.branch_id AS branchId, b.name AS branchName," : "NULL AS branchId, NULL AS branchName,"}
          ${caps.hasAssignedPharmacistId ? "p.assigned_pharmacist_id AS assignedPharmacistId, aph.full_name AS assignedPharmacistName," : "NULL AS assignedPharmacistId, NULL AS assignedPharmacistName,"}
          ${caps.hasReviewStartedAt ? "p.review_started_at AS reviewStartedAt," : "NULL AS reviewStartedAt,"}
          ${caps.hasReplacementHistory ? "p.replaced_count AS replacedCount, p.previous_document_ids_json AS previousDocumentIdsJson, p.last_replaced_at AS lastReplacedAt," : "0 AS replacedCount, '[]' AS previousDocumentIdsJson, NULL AS lastReplacedAt,"}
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
        ${caps.hasBranchId ? "LEFT JOIN vendor_branches b ON b.id = p.branch_id" : ""}
        ${caps.hasAssignedPharmacistId ? "LEFT JOIN pharmacists aph ON aph.id = p.assigned_pharmacist_id" : ""}
        JOIN stored_documents d ON d.id = p.document_id
        WHERE p.vendor_id = ? AND p.status <> 'cancelled'
        ORDER BY CASE p.status WHEN 'uploaded' THEN 0 WHEN 'under_review' THEN 1 WHEN 'clarification_required' THEN 2 ELSE 3 END, p.created_at DESC LIMIT 200
      `).bind(vendorId);
  const result = await stmt.all();
  const withItems = await attachPrescriptionItems(conn, result.results as Array<Record<string, unknown>>);
  return enrichPrescriptionRecords(conn, withItems, caps);
}

export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer", "vendor"]);
    const filters = parsePrescriptionDashboardFilters(new URL(request.url));
    if (profile.role === "vendor") {
      const { vendorId, staffRole } = await requireVendorPermission(request, "prescription.review");
      const payload = await withDomainDb(async (conn) => {
        const [staffBranchId, branches, verifiedPharmacist] = await Promise.all([
          queryStaffAssignedBranchId(conn, vendorId, profile.id),
          listVendorBranches(conn, vendorId),
          getVerifiedPharmacistForProfile(conn, vendorId, profile.id),
        ]);
        if (staffBranchId !== null && filters.branchId !== null && filters.branchId !== staffBranchId) {
          return { forbiddenBranch: true as const };
        }
        const allRows = await listForVendor(conn, vendorId, staffBranchId);
        const summary = summarizePrescriptionQueue(allRows);
        const prescriptions = applyPrescriptionDashboardFilters(allRows, filters);
        return {
          forbiddenBranch: false as const,
          prescriptions,
          summary,
          branches,
          staffBranchId,
          viewer: {
            role: profile.role,
            staffRole,
            staffBranchId,
            isVerifiedPharmacist: Boolean(verifiedPharmacist),
            pharmacistId: verifiedPharmacist?.id ?? null,
            pharmacistName: verifiedPharmacist?.fullName ?? null,
          },
        };
      });
      if (payload.forbiddenBranch) {
        return Response.json({ error: "You can only view prescriptions assigned to your branch" }, { status: 403 });
      }
      return Response.json(
        {
          prescriptions: payload.prescriptions,
          summary: payload.summary,
          branches: payload.branches,
          staffBranchId: payload.staffBranchId,
          viewer: payload.viewer,
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const prescriptions = await withDomainDb(async (conn) => {
      const allRows = await listForCustomer(conn, profile.id);
      if (filters.status === "all" && !filters.query && !filters.orderNumber && !filters.fromDate && !filters.toDate) {
        return allRows;
      }
      return applyPrescriptionDashboardFilters(allRows, filters);
    });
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
    const requestedBranchId =
      body.branchId !== undefined && body.branchId !== null && String(body.branchId).trim() !== ""
        ? Number(body.branchId)
        : null;
    const replacePrescriptionId = Number(body.replacePrescriptionId || 0);
    const patientName = text(body.patientName || profile.name, 140);
    const patientAddress = text(body.patientAddress, 500);
    const prescriberName = text(body.prescriberName, 140);
    const prescriberAddress = text(body.prescriberAddress, 500);
    const prescribedOn = date(body.prescribedOn);
    const serialNumber = text(body.serialNumber, 80);
    if (!Number.isInteger(documentId) || documentId < 1 || !Number.isInteger(vendorId) || vendorId < 1) return Response.json({ error: "Choose a pharmacy and upload the prescription document first" }, { status: 400 });
    if (requestedBranchId !== null && (!Number.isInteger(requestedBranchId) || requestedBranchId < 1)) return Response.json({ error: "Selected pharmacy branch is invalid" }, { status: 400 });
    if (!patientName || !patientAddress || !prescriberName || !prescribedOn) return Response.json({ error: "Patient name, address, prescriber and prescription date are required" }, { status: 400 });

    return await withDomainDb(async (conn) => {
      const caps = await detectPrescriptionCapabilities(conn);
      if (isPgClient(conn)) {
        const requestId = request.headers.get("cf-ray") ?? "";
        const operationalVendor = currentOperationalVendorPredicate("v", { dialect: "postgres" });
        return conn.transaction(async (tx) => {
          const vendor = await tx.queryOne<{ id: number }>(
            `SELECT v.id FROM vendors v WHERE v.id = $1 AND ${operationalVendor} LIMIT 1`,
            [vendorId],
          );
          if (!vendor) return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });

          let resolvedBranchId: number | null = null;
          if (caps.hasBranchId && requestedBranchId !== null) {
            const branch = await tx.queryOne<{ id: number }>(
              `SELECT id FROM vendor_branches WHERE id = $1 AND vendor_id = $2 AND status = 'active' LIMIT 1`,
              [requestedBranchId, vendorId],
            );
            if (!branch) return Response.json({ error: "The selected pharmacy branch is unavailable" }, { status: 409 });
            resolvedBranchId = Number(branch.id);
          }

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
            const existing = await tx.queryOne<{
              id: number;
              prescriptionNumber: string;
              vendorId: number;
              documentId: number;
              replacedCount?: number;
              previousDocumentIdsJson?: string;
            }>(
              `
                SELECT id, prescription_number AS "prescriptionNumber", vendor_id AS "vendorId",
                  document_id AS "documentId"
                  ${caps.hasReplacementHistory ? ', replaced_count AS "replacedCount", previous_document_ids_json AS "previousDocumentIdsJson"' : ""}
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
            const previousDocId = Number(existing.documentId);
            const nextPreviousDocs = JSON.stringify(
              appendPreviousDocumentId(existing.previousDocumentIdsJson, previousDocId),
            );
            const replacementSets: string[] = [
              "document_id = $1",
              "patient_name = $2",
              "patient_address = $3",
              "prescriber_name = $4",
              "prescriber_address = $5",
              "prescribed_on = $6::date",
              "serial_number = $7",
              "status = 'uploaded'",
              "rejection_reason = ''",
              "reviewed_at = NULL",
            ];
            const replacementParams: unknown[] = [
              documentId,
              patientName,
              patientAddress,
              prescriberName,
              prescriberAddress,
              prescribedOn,
              serialNumber,
            ];
            if (caps.hasAssignedPharmacistId) replacementSets.push("assigned_pharmacist_id = NULL");
            if (caps.hasReviewStartedAt) replacementSets.push("review_started_at = NULL");
            if (caps.hasReplacementHistory) {
              const idx1 = replacementParams.push(previousDocId !== documentId ? Number(existing.replacedCount ?? 0) + 1 : Number(existing.replacedCount ?? 0));
              const idx2 = replacementParams.push(nextPreviousDocs);
              replacementSets.push(`replaced_count = $${idx1}`, `previous_document_ids_json = $${idx2}`, "last_replaced_at = CURRENT_TIMESTAMP");
            }
            if (caps.hasBranchId && resolvedBranchId !== null) {
              const bIdx = replacementParams.push(resolvedBranchId);
              replacementSets.push(`branch_id = COALESCE(branch_id, $${bIdx})`);
            }
            const idIdx = replacementParams.push(prescriptionId);
            const replaced = await tx.execute(
              `
                UPDATE prescriptions
                SET ${replacementSets.join(", ")}
                WHERE id = $${idIdx} AND EXISTS (SELECT 1 FROM vendors v WHERE v.id = prescriptions.vendor_id AND ${operationalVendor})
              `,
              replacementParams,
            );
            if (!replaced.rowCount) {
              return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
            }
            if (previousDocId > 0 && previousDocId !== documentId) {
              await tx.execute(
                `UPDATE stored_documents SET status = 'replaced' WHERE id = $1 AND owner_profile_id = $2 AND status = 'active'`,
                [previousDocId, profile.id],
              );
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
              after: { prescriptionNumber: number, documentId, previousDocumentId: previousDocId, prescribedOn },
              reason: previousDocId !== documentId ? "Customer uploaded replacement prescription copy" : "Customer updated prescription metadata",
              requestId,
            });
          } else {
            number = prescriptionNumber();
            const insertCols = [
              "prescription_number",
              "customer_profile_id",
              "vendor_id",
              ...(caps.hasBranchId ? ["branch_id"] : []),
              "document_id",
              "patient_name",
              "patient_address",
              "prescriber_name",
              "prescriber_address",
              "prescribed_on",
              "serial_number",
              "status",
            ];
            const insertVals = caps.hasBranchId
              ? "$1, $2, v.id, $3, $4, $5, $6, $7, $8, $9::date, $10, 'uploaded'"
              : "$1, $2, v.id, $3, $4, $5, $6, $7, $8::date, $9, 'uploaded'";
            const insertParams = caps.hasBranchId
              ? [number, profile.id, resolvedBranchId, documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber, vendorId]
              : [number, profile.id, documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber, vendorId];
            const vendorWhereParam = caps.hasBranchId ? "$11" : "$10";
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO prescriptions (${insertCols.join(", ")})
                SELECT ${insertVals}
                FROM vendors v
                WHERE v.id = ${vendorWhereParam} AND ${operationalVendor}
                RETURNING id
              `,
              insertParams,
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
              after: { number, documentId, branchId: resolvedBranchId, prescribedOn },
              reason: "Customer uploaded prescription",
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

      let resolvedBranchId: number | null = null;
      if (caps.hasBranchId && requestedBranchId !== null) {
        const branch = await db
          .prepare(`SELECT id FROM vendor_branches WHERE id = ? AND vendor_id = ? AND status = 'active' LIMIT 1`)
          .bind(requestedBranchId, vendorId)
          .first<{ id: number }>();
        if (!branch) return Response.json({ error: "The selected pharmacy branch is unavailable" }, { status: 409 });
        resolvedBranchId = Number(branch.id);
      }

      const document = await db.prepare(`SELECT id FROM stored_documents WHERE id = ? AND owner_profile_id = ?
        AND purpose = 'prescription' AND status = 'active' AND malware_status = 'content_validated' LIMIT 1`).bind(documentId, profile.id).first();
      if (!document) return Response.json({ error: "The uploaded prescription document could not be verified" }, { status: 400 });

      let prescriptionId: number;
      let number: string;
      if (replacePrescriptionId) {
        const existing = await db.prepare(`
          SELECT id, prescription_number AS prescriptionNumber, vendor_id AS vendorId, document_id AS documentId
            ${caps.hasReplacementHistory ? ", replaced_count AS replacedCount, previous_document_ids_json AS previousDocumentIdsJson" : ""}
          FROM prescriptions WHERE id = ? AND customer_profile_id = ? AND status IN ('uploaded', 'clarification_required') LIMIT 1
        `).bind(replacePrescriptionId, profile.id).first<{
          id: number;
          prescriptionNumber: string;
          vendorId: number;
          documentId: number;
          replacedCount?: number;
          previousDocumentIdsJson?: string;
        }>();
        if (!existing || existing.vendorId !== vendorId) return Response.json({ error: "Only an unreviewed prescription or one awaiting clarification can be replaced" }, { status: 409 });
        prescriptionId = existing.id; number = existing.prescriptionNumber;
        const previousDocId = Number(existing.documentId);
        const nextPreviousDocs = JSON.stringify(appendPreviousDocumentId(existing.previousDocumentIdsJson, previousDocId));
        const d1ReplaceSets: string[] = [
          "document_id = ?",
          "patient_name = ?",
          "patient_address = ?",
          "prescriber_name = ?",
          "prescriber_address = ?",
          "prescribed_on = ?",
          "serial_number = ?",
          "status = 'uploaded'",
          "rejection_reason = ''",
          "reviewed_at = NULL",
        ];
        const d1ReplaceBinds: unknown[] = [documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber];
        if (caps.hasAssignedPharmacistId) d1ReplaceSets.push("assigned_pharmacist_id = NULL");
        if (caps.hasReviewStartedAt) d1ReplaceSets.push("review_started_at = NULL");
        if (caps.hasReplacementHistory) {
          d1ReplaceSets.push("replaced_count = ?", "previous_document_ids_json = ?", "last_replaced_at = CURRENT_TIMESTAMP");
          d1ReplaceBinds.push(previousDocId !== documentId ? Number(existing.replacedCount ?? 0) + 1 : Number(existing.replacedCount ?? 0), nextPreviousDocs);
        }
        if (caps.hasBranchId && resolvedBranchId !== null) {
          d1ReplaceSets.push("branch_id = COALESCE(branch_id, ?)");
          d1ReplaceBinds.push(resolvedBranchId);
        }
        d1ReplaceBinds.push(prescriptionId);
        const batchStatements: D1PreparedStatement[] = [
          db.prepare(`UPDATE prescriptions SET ${d1ReplaceSets.join(", ")}
            WHERE id = ? AND EXISTS (SELECT 1 FROM vendors v WHERE v.id = prescriptions.vendor_id AND ${operationalVendor})`)
            .bind(...d1ReplaceBinds),
          db.prepare(`UPDATE stored_documents SET vendor_id = ? WHERE id = ?
            AND EXISTS (SELECT 1 FROM prescriptions refreshed WHERE refreshed.id = ? AND refreshed.document_id = ? AND refreshed.status = 'uploaded')`)
            .bind(vendorId, documentId, prescriptionId, documentId),
          db.prepare(`UPDATE orders SET prescription_status = 'pending_review', order_status = 'awaiting_prescription_review',
            delivery_status = 'pharmacist_review', updated_at = CURRENT_TIMESTAMP
            WHERE prescription_id = ? AND order_status <> 'cancelled'
              AND EXISTS (SELECT 1 FROM prescriptions refreshed WHERE refreshed.id = ? AND refreshed.document_id = ? AND refreshed.status = 'uploaded')`)
            .bind(prescriptionId, prescriptionId, documentId),
        ];
        if (previousDocId > 0 && previousDocId !== documentId) {
          batchStatements.push(
            db.prepare(`UPDATE stored_documents SET status = 'replaced'
              WHERE id = ? AND owner_profile_id = ? AND status = 'active'
                AND EXISTS (SELECT 1 FROM prescriptions refreshed WHERE refreshed.id = ? AND refreshed.document_id = ?)`)
              .bind(previousDocId, profile.id, prescriptionId, documentId),
          );
        }
        const replacement = await db.batch(batchStatements);
        if (!replacement[0]?.meta.changes) return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
        await appendAuditEvent({
          vendorId,
          actorProfileId: profile.id,
          action: "prescription.resubmitted",
          entityType: "prescription",
          entityId: prescriptionId,
          after: { prescriptionNumber: number, documentId, previousDocumentId: previousDocId, prescribedOn },
          reason: previousDocId !== documentId ? "Customer uploaded replacement prescription copy" : "Customer updated prescription metadata",
          requestId: request.headers.get("cf-ray") ?? "",
        }, db);
      } else {
        number = prescriptionNumber();
        const cols = [
          "prescription_number",
          "customer_profile_id",
          "vendor_id",
          ...(caps.hasBranchId ? ["branch_id"] : []),
          "document_id",
          "patient_name",
          "patient_address",
          "prescriber_name",
          "prescriber_address",
          "prescribed_on",
          "serial_number",
          "status",
        ];
        const placeholders = caps.hasBranchId ? "?, ?, v.id, ?, ?, ?, ?, ?, ?, ?, ?, 'uploaded'" : "?, ?, v.id, ?, ?, ?, ?, ?, ?, ?, 'uploaded'";
        const binds = caps.hasBranchId
          ? [number, profile.id, resolvedBranchId, documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber, vendorId]
          : [number, profile.id, documentId, patientName, patientAddress, prescriberName, prescriberAddress, prescribedOn, serialNumber, vendorId];
        const inserted = await db.prepare(`INSERT INTO prescriptions (${cols.join(", ")})
          SELECT ${placeholders} FROM vendors v
          WHERE v.id = ? AND ${operationalVendor}`)
          .bind(...binds).run();
        if (!inserted.meta.changes) return Response.json({ error: "The selected pharmacy cannot receive prescriptions" }, { status: 409 });
        prescriptionId = Number(inserted.meta.last_row_id);
        await db.prepare("UPDATE stored_documents SET vendor_id = ? WHERE id = ?").bind(vendorId, documentId).run();
        await appendAuditEvent({
          vendorId,
          actorProfileId: profile.id,
          action: "prescription.uploaded",
          entityType: "prescription",
          entityId: prescriptionId,
          after: { number, documentId, branchId: resolvedBranchId, prescribedOn },
          reason: "Customer uploaded prescription",
          requestId: request.headers.get("cf-ray") ?? "",
        }, db);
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

export async function DELETE(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const url = new URL(request.url);
    const prescriptionId = Number(url.searchParams.get("id") ?? 0);
    if (!Number.isInteger(prescriptionId) || prescriptionId < 1) {
      return Response.json({ error: "A valid prescription id is required" }, { status: 400 });
    }
    const requestId = request.headers.get("cf-ray") ?? "";

    return await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          const row = await tx.queryOne<{
            id: number;
            prescriptionNumber: string;
            vendorId: number | null;
            documentId: number;
            status: string;
          }>(
            `
              SELECT id, prescription_number AS "prescriptionNumber", vendor_id AS "vendorId",
                     document_id AS "documentId", status
              FROM prescriptions
              WHERE id = $1 AND customer_profile_id = $2
              LIMIT 1
              FOR UPDATE
            `,
            [prescriptionId, profile.id],
          );
          if (!row) return Response.json({ error: "Prescription not found" }, { status: 404 });
          if (row.status !== "uploaded") {
            return Response.json({ error: "Only an unreviewed prescription before review can be withdrawn" }, { status: 409 });
          }
          const linkedOrder = await tx.queryOne<{ id: number }>(
            `SELECT id FROM orders WHERE prescription_id = $1 LIMIT 1`,
            [prescriptionId],
          );
          if (linkedOrder) {
            return Response.json({ error: "Prescriptions linked to an order cannot be deleted" }, { status: 409 });
          }
          await tx.execute(`UPDATE prescriptions SET status = 'cancelled' WHERE id = $1`, [prescriptionId]);
          await tx.execute(
            `UPDATE stored_documents SET status = 'deleted' WHERE id = $1 AND owner_profile_id = $2 AND status = 'active'`,
            [row.documentId, profile.id],
          );
          await appendAuditEventInTransaction(tx, {
            vendorId: row.vendorId,
            actorProfileId: profile.id,
            action: "prescription.withdrawn",
            entityType: "prescription",
            entityId: prescriptionId,
            after: { prescriptionNumber: row.prescriptionNumber, documentId: row.documentId },
            reason: "Customer withdrew unreviewed prescription before pharmacist review",
            requestId,
          });
          return Response.json({
            deleted: true,
            id: prescriptionId,
            prescriptions: await listForCustomer(tx, profile.id),
          });
        });
      }

      const db = conn as D1Database;
      const row = await db
        .prepare(
          `SELECT id, prescription_number AS prescriptionNumber, vendor_id AS vendorId, document_id AS documentId, status
           FROM prescriptions WHERE id = ? AND customer_profile_id = ? LIMIT 1`,
        )
        .bind(prescriptionId, profile.id)
        .first<{ id: number; prescriptionNumber: string; vendorId: number | null; documentId: number; status: string }>();
      if (!row) return Response.json({ error: "Prescription not found" }, { status: 404 });
      if (row.status !== "uploaded") {
        return Response.json({ error: "Only an unreviewed prescription before review can be withdrawn" }, { status: 409 });
      }
      const linkedOrder = await db.prepare(`SELECT id FROM orders WHERE prescription_id = ? LIMIT 1`).bind(prescriptionId).first();
      if (linkedOrder) {
        return Response.json({ error: "Prescriptions linked to an order cannot be deleted" }, { status: 409 });
      }
      const updated = await db.batch([
        db.prepare(`UPDATE prescriptions SET status = 'cancelled' WHERE id = ? AND customer_profile_id = ? AND status = 'uploaded'`)
          .bind(prescriptionId, profile.id),
        db.prepare(`UPDATE stored_documents SET status = 'deleted' WHERE id = ? AND owner_profile_id = ? AND status = 'active'
          AND EXISTS (SELECT 1 FROM prescriptions p WHERE p.id = ? AND p.status = 'cancelled')`)
          .bind(row.documentId, profile.id, prescriptionId),
      ]);
      if (!updated[0]?.meta.changes) {
        return Response.json({ error: "Only an unreviewed prescription before review can be withdrawn" }, { status: 409 });
      }
      await appendAuditEvent({
        vendorId: row.vendorId,
        actorProfileId: profile.id,
        action: "prescription.withdrawn",
        entityType: "prescription",
        entityId: prescriptionId,
        after: { prescriptionNumber: row.prescriptionNumber, documentId: row.documentId },
        reason: "Customer withdrew unreviewed prescription before pharmacist review",
        requestId,
      }, db);
      return Response.json({
        deleted: true,
        id: prescriptionId,
        prescriptions: await listForCustomer(db, profile.id),
      });
    });
  } catch (error) {
    return errorResponse(error);
  }
}
