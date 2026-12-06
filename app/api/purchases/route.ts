import type { DbClient, DbTransaction } from "../../../db/client";
import { withDomainDb } from "../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../lib/audit";
import { errorResponse } from "../../../lib/auth-server";
import { istDateString } from "../../../lib/date-controls";
import { GlDomainError } from "../../../lib/gl-shared";
import { hasTableColumn } from "../../../lib/gl-shared";
import { asPositiveInteger, rupeesToPaise } from "../../../lib/money";
import { resolveProcurementTaxContext, splitTaxPaiseBySupplyType } from "../../../lib/procurement-gst";
import { calculatePurchaseLineAmounts, hasConflictingPurchaseBatch, isDuplicateSupplierInvoiceError } from "../../../lib/purchase-conflicts";
import {
  LEGACY_RECEIVED_PURCHASE_STATUS,
  PURCHASE_STATUS,
  resolvePurchaseWorkflowStage,
  type StoredPurchaseStatus,
} from "../../../lib/purchase-status";
import { PurchaseTransitionError, receivePurchaseOrder, transitionPurchaseOrder } from "../../../lib/purchase-lifecycle";
import { requireVendorPermission } from "../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../lib/vendor-branches";

function isPgClient(value: D1Database | DbClient | DbTransaction): value is DbClient | DbTransaction {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

const gstRates = new Set([0, 5, 12, 18, 28]);

function clean(value: unknown, maximum: number) {
  return String(value ?? "").trim().slice(0, maximum);
}

function isoDate(value: unknown, label: string, required = true) {
  const date = clean(value, 10);
  if (!date && !required) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) throw new Response(`${label} is invalid`, { status: 400 });
  return date;
}

type PurchaseInput = {
  legacyId: number;
  productId: number;
  productName: string;
  batchNumber: string;
  expiryDate: string;
  manufacturingDate: string | null;
  dosage: string;
  quantity: number;
  freeQuantity: number;
  orderedPackCount: number;
  unitsPerPack: number;
  packLabel: string;
  discountPaise: number;
  purchasePricePaise: number;
  salePricePaise: number;
  mrpPaise: number;
  gstPercent: number;
  taxablePaise: number;
  taxPaise: number;
  lineTotalPaise: number;
};

async function loadPurchases(
  database: D1Database | DbClient | DbTransaction,
  vendorId: number,
  options?: { branchId?: number | null; query?: string; status?: string; documentType?: string },
) {
  const branchId = options?.branchId ?? null;
  const searchQuery = (options?.query ?? "").trim().toLowerCase().slice(0, 80);
  const statusFilter = (options?.status ?? "").trim().toLowerCase().slice(0, 40);
  const docTypeFilter = (options?.documentType ?? "").trim().slice(0, 40);
  const hasGroup3Workflow = await hasTableColumn(database, "purchase_orders", "intake_stage");

  if (isPgClient(database)) {
    const runRead = async (tx: DbClient | DbTransaction) => {
      const poParams: unknown[] = [LEGACY_RECEIVED_PURCHASE_STATUS, PURCHASE_STATUS.RECEIVED, vendorId];
      let poWhere = "po.vendor_id = $3";
      if (branchId) {
        poParams.push(branchId);
        poWhere += ` AND COALESCE(po.branch_id, $${poParams.length}) = $${poParams.length}`;
      }
      if (searchQuery) {
        poParams.push(`%${searchQuery}%`);
        const pIdx = `$${poParams.length}`;
        poWhere += hasGroup3Workflow
          ? ` AND (LOWER(po.purchase_number) LIKE ${pIdx} OR LOWER(po.invoice_number) LIKE ${pIdx} OR LOWER(COALESCE(po.po_reference_number, '')) LIKE ${pIdx} OR LOWER(s.business_name) LIKE ${pIdx})`
          : ` AND (LOWER(po.purchase_number) LIKE ${pIdx} OR LOWER(po.invoice_number) LIKE ${pIdx} OR LOWER(s.business_name) LIKE ${pIdx})`;
      }
      if (hasGroup3Workflow && docTypeFilter && (docTypeFilter === "purchase_order" || docTypeFilter === "supplier_invoice")) {
        poParams.push(docTypeFilter);
        poWhere += ` AND po.document_type = $${poParams.length}`;
      }
      if (statusFilter && statusFilter !== "all") {
        if (hasGroup3Workflow && ["uploaded", "ocr_processing", "review_required", "submitted", "rejected"].includes(statusFilter)) {
          poParams.push(statusFilter);
          poWhere += ` AND po.intake_stage = $${poParams.length}`;
        } else if (statusFilter === "received" || statusFilter === "posted") {
          poWhere += ` AND po.status IN ($1, $2)`;
        } else {
          poParams.push(statusFilter);
          poWhere += ` AND po.status = $${poParams.length}`;
        }
      }
      const g3ColsPg = hasGroup3Workflow
        ? `po.branch_id AS "branchId", COALESCE(vb.name, 'Main Branch') AS "branchName",
           COALESCE(po.document_type, 'supplier_invoice') AS "documentType",
           COALESCE(po.intake_stage, po.status) AS "intakeStage",
           COALESCE(po.po_reference_number, '') AS "poReferenceNumber",
           po.po_date::text AS "poDate",
           po.source_document_id AS "sourceDocumentId",
           po.created_at::text AS "createdAt",
           po.submitted_at::text AS "submittedAt",
           po.approved_at::text AS "approvedAt",
           po.rejected_at::text AS "rejectedAt",
           po.cancelled_at::text AS "cancelledAt",
           COALESCE(po.rejection_reason, '') AS "rejectionReason",`
        : `po.branch_id AS "branchId", COALESCE(vb.name, 'Main Branch') AS "branchName",
           'supplier_invoice' AS "documentType",
           po.status AS "intakeStage",
           '' AS "poReferenceNumber",
           NULL::text AS "poDate",
           po.source_document_id AS "sourceDocumentId",
           po.created_at::text AS "createdAt",
           NULL::text AS "submittedAt",
           po.approved_at::text AS "approvedAt",
           NULL::text AS "rejectedAt",
           po.cancelled_at::text AS "cancelledAt",
           '' AS "rejectionReason",`;

      const [orders, ledger] = await Promise.all([
        tx.query<Record<string, unknown>>(
          `
            SELECT
              po.id,
              po.purchase_number AS "purchaseNumber",
              po.invoice_number AS "invoiceNumber",
              po.invoice_date::text AS "invoiceDate",
              ${g3ColsPg}
              po.subtotal_paise AS "subtotalPaise",
              po.tax_paise AS "taxPaise",
              po.total_paise AS "totalPaise",
              po.payment_status AS "paymentStatus",
              CASE
                WHEN po.status = $1 THEN $2
                WHEN po.status = 'posting' THEN 'draft'
                ELSE po.status
              END AS status,
              po.posted_at::text AS "postedAt",
              s.business_name AS "supplierName",
              COUNT(poi.id)::int AS "lineCount",
              COALESCE(SUM(poi.received_quantity + poi.received_free_quantity), 0)::int AS "receivedUnitCount",
              COALESCE(SUM(poi.quantity + poi.free_quantity), 0)::int AS "orderedUnitCount"
            FROM purchase_orders po
            JOIN suppliers s ON s.id = po.supplier_id
            LEFT JOIN vendor_branches vb ON vb.id = po.branch_id
            LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
            WHERE ${poWhere}
            GROUP BY po.id, s.business_name, vb.name
            ORDER BY po.invoice_date DESC, po.id DESC
            LIMIT 100
          `,
          poParams,
        ),
        tx.query(
          `
            SELECT
              id,
              account_code AS "accountCode",
              entry_date AS "entryDate",
              description,
              debit_paise AS "debitPaise",
              credit_paise AS "creditPaise",
              reference_type AS "referenceType",
              reference_id AS "referenceId"
            FROM ledger_entries
            WHERE vendor_id = $1 AND reference_type IN ('purchase_order', 'purchase_receipt')
            ORDER BY entry_date DESC, id DESC
            LIMIT 200
          `,
          [vendorId],
        ),
      ]);
      const purchases = orders.rows.map((row) => ({
        ...row,
        workflowStage: resolvePurchaseWorkflowStage(String(row.status) as StoredPurchaseStatus, String(row.intakeStage ?? "")),
      }));
      return { purchases, ledger: ledger.rows };
    };
    if ("isTransaction" in database && database.isTransaction === true) {
      return runRead(database);
    }
    return database.transaction(runRead, { isolationLevel: "repeatable_read", readOnly: true });
  }

  const db = database;
  const d1Binds: unknown[] = [LEGACY_RECEIVED_PURCHASE_STATUS, PURCHASE_STATUS.RECEIVED, vendorId];
  let d1Where = "po.vendor_id = ?";
  if (branchId) {
    d1Where += " AND COALESCE(po.branch_id, ?) = ?";
    d1Binds.push(branchId, branchId);
  }
  if (searchQuery) {
    const qLike = `%${searchQuery}%`;
    if (hasGroup3Workflow) {
      d1Where += " AND (LOWER(po.purchase_number) LIKE ? OR LOWER(po.invoice_number) LIKE ? OR LOWER(COALESCE(po.po_reference_number, '')) LIKE ? OR LOWER(s.business_name) LIKE ?)";
      d1Binds.push(qLike, qLike, qLike, qLike);
    } else {
      d1Where += " AND (LOWER(po.purchase_number) LIKE ? OR LOWER(po.invoice_number) LIKE ? OR LOWER(s.business_name) LIKE ?)";
      d1Binds.push(qLike, qLike, qLike);
    }
  }
  if (hasGroup3Workflow && docTypeFilter && (docTypeFilter === "purchase_order" || docTypeFilter === "supplier_invoice")) {
    d1Where += " AND po.document_type = ?";
    d1Binds.push(docTypeFilter);
  }
  if (statusFilter && statusFilter !== "all") {
    if (hasGroup3Workflow && ["uploaded", "ocr_processing", "review_required", "submitted", "rejected"].includes(statusFilter)) {
      d1Where += " AND po.intake_stage = ?";
      d1Binds.push(statusFilter);
    } else if (statusFilter === "received" || statusFilter === "posted") {
      d1Where += " AND po.status IN (?, ?)";
      d1Binds.push(LEGACY_RECEIVED_PURCHASE_STATUS, PURCHASE_STATUS.RECEIVED);
    } else {
      d1Where += " AND po.status = ?";
      d1Binds.push(statusFilter);
    }
  }
  const g3ColsD1 = hasGroup3Workflow
    ? `po.branch_id AS branchId, COALESCE(vb.name, 'Main Branch') AS branchName,
       COALESCE(po.document_type, 'supplier_invoice') AS documentType,
       COALESCE(po.intake_stage, po.status) AS intakeStage,
       COALESCE(po.po_reference_number, '') AS poReferenceNumber,
       po.po_date AS poDate,
       po.source_document_id AS sourceDocumentId,
       po.created_at AS createdAt,
       po.submitted_at AS submittedAt,
       po.approved_at AS approvedAt,
       po.rejected_at AS rejectedAt,
       po.cancelled_at AS cancelledAt,
       COALESCE(po.rejection_reason, '') AS rejectionReason,`
    : `po.branch_id AS branchId, COALESCE(vb.name, 'Main Branch') AS branchName,
       'supplier_invoice' AS documentType,
       po.status AS intakeStage,
       '' AS poReferenceNumber,
       NULL AS poDate,
       po.source_document_id AS sourceDocumentId,
       po.created_at AS createdAt,
       NULL AS submittedAt,
       po.approved_at AS approvedAt,
       NULL AS rejectedAt,
       po.cancelled_at AS cancelledAt,
       '' AS rejectionReason,`;

  const [orders, ledger] = await db.batch([
    db.prepare(`
      SELECT po.id, po.purchase_number AS purchaseNumber, po.invoice_number AS invoiceNumber,
        po.invoice_date AS invoiceDate, ${g3ColsD1} po.subtotal_paise AS subtotalPaise, po.tax_paise AS taxPaise,
        po.total_paise AS totalPaise, po.payment_status AS paymentStatus,
        CASE WHEN po.status = ? THEN ? WHEN po.status = 'posting' THEN 'draft' ELSE po.status END AS status,
        po.posted_at AS postedAt, s.business_name AS supplierName, COUNT(poi.id) AS lineCount,
        COALESCE(SUM(poi.received_quantity + poi.received_free_quantity), 0) AS receivedUnitCount,
        COALESCE(SUM(poi.quantity + poi.free_quantity), 0) AS orderedUnitCount
      FROM purchase_orders po
      JOIN suppliers s ON s.id = po.supplier_id
      LEFT JOIN vendor_branches vb ON vb.id = po.branch_id
      LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
      WHERE ${d1Where} GROUP BY po.id, s.business_name ORDER BY po.invoice_date DESC, po.id DESC LIMIT 100
    `).bind(...d1Binds),
    db.prepare(`
      SELECT id, account_code AS accountCode, entry_date AS entryDate, description,
        debit_paise AS debitPaise, credit_paise AS creditPaise,
        reference_type AS referenceType, reference_id AS referenceId
      FROM ledger_entries WHERE vendor_id = ? AND reference_type IN ('purchase_order', 'purchase_receipt')
      ORDER BY entry_date DESC, id DESC LIMIT 200
    `).bind(vendorId),
  ]);
  const purchases = orders.results.map((row) => ({
    ...row,
    workflowStage: resolvePurchaseWorkflowStage(String(row.status) as StoredPurchaseStatus, String(row.intakeStage ?? "")),
  }));
  return { purchases, ledger: ledger.results };
}

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId") ? Number(url.searchParams.get("branchId")) : null;
    const query = url.searchParams.get("q") ?? "";
    const status = url.searchParams.get("status") ?? "";
    const documentType = url.searchParams.get("documentType") ?? "";
    const purchases = await withDomainDb(async (conn) => {
      const branchCtx = await resolveVendorBranchContext(conn, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId,
      });
      const filterBranchId = branchCtx.staffBranchId ?? requestedBranchId;
      return loadPurchases(conn, vendorId, { branchId: filterBranchId, query, status, documentType });
    });
    return Response.json(purchases, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const body = await request.json() as Record<string, unknown>;
    const workflow = body.workflow === "draft" ? "draft" : "immediate_receipt";
    const documentType = body.documentType === "purchase_order" ? "purchase_order" : "supplier_invoice";
    const requestedIntakeStage = body.intakeStage === "uploaded" || body.intakeStage === "ocr_processing"
      || body.intakeStage === "review_required" || body.intakeStage === "submitted"
      ? body.intakeStage
      : "draft";
    const supplierId = asPositiveInteger(body.supplierId, "Supplier", 1000000000);
    const invoiceNumber = clean(body.invoiceNumber, 100).toUpperCase();
    const poReferenceNumber = clean(body.poReferenceNumber ?? body.purchaseOrderNumber, 100).toUpperCase();
    const invoiceDate = isoDate(body.invoiceDate, "Invoice date")!;
    const poDate = isoDate(body.poDate, "Purchase order date", false);
    const requestedBranchId = body.branchId ? Number(body.branchId) : null;
    const sourceDocumentId = body.sourceDocumentId ? asPositiveInteger(body.sourceDocumentId, "PO document", 1000000000) : null;
    const additionalDocumentIds: number[] = Array.isArray(body.additionalDocumentIds)
      ? body.additionalDocumentIds
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0 && n !== sourceDocumentId)
          .slice(0, 10)
      : [];
    const ocrExtractedJson = typeof body.ocrExtractedJson === "string" ? body.ocrExtractedJson.slice(0, 12000) : "";
    const ocrCorrectionsJson = typeof body.ocrCorrectionsJson === "string"
      ? body.ocrCorrectionsJson.slice(0, 12000)
      : (body.ocrCorrections && typeof body.ocrCorrections === "object"
          ? JSON.stringify(body.ocrCorrections).slice(0, 12000)
          : "{}");
    const ocrProcessedAt = typeof body.ocrProcessedAt === "string" && body.ocrProcessedAt.trim()
      ? clean(body.ocrProcessedAt, 40)
      : null;
    const today = istDateString();
    const rawItems = Array.isArray(body.items) ? body.items as Array<Record<string, unknown>> : [];
    if (!invoiceNumber) return Response.json({ error: "Invoice number is required" }, { status: 400 });
    if (invoiceDate > today) return Response.json({ error: "Invoice date cannot be in the future" }, { status: 400 });
    if (poDate && poDate > today) return Response.json({ error: "Purchase order date cannot be in the future" }, { status: 400 });
    if (rawItems.length < 1 || rawItems.length > 30) return Response.json({ error: "A purchase must contain between 1 and 30 product rows" }, { status: 400 });

    const requestId = request.headers.get("cf-ray") ?? "";

    const response = await withDomainDb(async (conn) => {
      const [branchCtx, hasGroup3Workflow] = await Promise.all([
        resolveVendorBranchContext(conn, {
          vendorId,
          actorProfileId: profile.id,
          requestedBranchId,
        }),
        hasTableColumn(conn, "purchase_orders", "intake_stage"),
      ]);
      const branchId = branchCtx.activeBranchId;
      const allDocIds = [...new Set([sourceDocumentId ?? 0, ...additionalDocumentIds].filter((n) => n > 0))];
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          for (const docId of allDocIds) {
            const doc = await tx.queryOne<{ id: number }>(
              `SELECT id FROM stored_documents WHERE id = $1 AND vendor_id = $2 AND purpose = 'purchase_order_document' AND status = 'active' LIMIT 1`,
              [docId, vendorId],
            );
            if (!doc) return Response.json({ error: "Purchase order document not found for this pharmacy" }, { status: 400 });
          }
          const [supplier, vendor] = await Promise.all([
            tx.queryOne<{ id: number; businessName: string; gstNumber: string }>(
              `SELECT id, business_name AS "businessName", COALESCE(gst_number, '') AS "gstNumber"
               FROM suppliers WHERE id = $1 AND vendor_id = $2 AND status = 'active' LIMIT 1`,
              [supplierId, vendorId],
            ),
            tx.queryOne<{ gstNumber: string }>(
              `SELECT COALESCE(gst_number, '') AS "gstNumber" FROM vendors WHERE id = $1 LIMIT 1`,
              [vendorId],
            ),
          ]);
          if (!supplier) return Response.json({ error: "Choose an active supplier belonging to this pharmacy" }, { status: 400 });

          const duplicate = await tx.queryOne<{ id: number }>(
            `SELECT id FROM purchase_orders
             WHERE vendor_id = $1 AND supplier_id = $2 AND LOWER(invoice_number) = LOWER($3)
             LIMIT 1`,
            [vendorId, supplierId, invoiceNumber],
          );
          if (duplicate) return Response.json({ error: "This supplier invoice is already recorded" }, { status: 409 });

          const items: PurchaseInput[] = [];
          const batchKeys = new Set<string>();
          for (let index = 0; index < rawItems.length; index += 1) {
            const row = rawItems[index];
            const rowLabel = `Row ${index + 1}`;
            const legacyId = asPositiveInteger(row.legacyId, `${rowLabel} product ID`, 1000000000);
            const product = await tx.queryOne<{ id: number; name: string }>(
              `SELECT id, name FROM products WHERE legacy_id = $1 AND active = TRUE LIMIT 1`,
              [legacyId],
            );
            if (!product) return Response.json({ error: `${rowLabel}: recovered product ID was not found` }, { status: 404 });
            const batchNumber = clean(row.batchNumber, 80).toUpperCase();
            if (!batchNumber) return Response.json({ error: `${rowLabel}: batch number is required` }, { status: 400 });
            const batchKey = `${product.id}:${batchNumber}`;
            if (batchKeys.has(batchKey)) return Response.json({ error: `${rowLabel}: the same product and batch appears twice` }, { status: 400 });
            batchKeys.add(batchKey);
            const expiryDate = isoDate(row.expiryDate, `${rowLabel} expiry date`)!;
            const manufacturingDate = isoDate(row.manufacturingDate, `${rowLabel} manufacturing date`, false);
            if (manufacturingDate && manufacturingDate > expiryDate) return Response.json({ error: `${rowLabel}: expiry must be after manufacturing date` }, { status: 400 });
            if (expiryDate <= invoiceDate || expiryDate <= today) return Response.json({ error: `${rowLabel}: expired stock cannot be received` }, { status: 400 });
            if (manufacturingDate && manufacturingDate > invoiceDate) return Response.json({ error: `${rowLabel}: manufacturing date cannot be after the invoice date` }, { status: 400 });
            const existingBatch = await tx.queryOne<{ expiryDate: string | null; manufacturingDate: string | null }>(
              `SELECT expiry_date AS "expiryDate", manufacturing_date AS "manufacturingDate"
               FROM pharmacy_inventory WHERE vendor_id = $1 AND product_id = $2 AND batch_number = $3 LIMIT 1`,
              [vendorId, product.id, batchNumber],
            );
            if (existingBatch && hasConflictingPurchaseBatch(existingBatch, { expiryDate, manufacturingDate })) {
              return Response.json({ error: `${rowLabel}: this product and batch already exists with different manufacturing or expiry dates` }, { status: 409 });
            }
            const orderedPackCount = Math.max(0, Math.min(Number(row.orderedPackCount ?? 0) || 0, 100000));
            const unitsPerPack = Math.max(1, Math.min(Number(row.unitsPerPack ?? 1) || 1, 10000));
            const packLabel = clean(row.packLabel, 32);
            const discountPaise = row.discount !== undefined && row.discount !== ""
              ? Math.max(0, rupeesToPaise(row.discount, `${rowLabel} discount`))
              : Math.max(0, Math.min(Number(row.discountPaise ?? 0) || 0, 100000000));
            if (!Number.isInteger(orderedPackCount) || !Number.isInteger(unitsPerPack)) {
              return Response.json({ error: `${rowLabel}: pack count and units per pack must be integers` }, { status: 400 });
            }
            const derivedQuantity = row.quantity !== undefined && row.quantity !== ""
              ? row.quantity
              : orderedPackCount > 0
                ? orderedPackCount * unitsPerPack
                : row.quantity;
            const quantity = asPositiveInteger(derivedQuantity, `${rowLabel} quantity`, 1000000);
            const freeQuantity = Math.max(0, Math.min(Number(row.freeQuantity ?? 0) || 0, 1000000));
            if (!Number.isInteger(freeQuantity)) return Response.json({ error: `${rowLabel}: free quantity is invalid` }, { status: 400 });
            const purchasePricePaise = rupeesToPaise(row.purchasePrice, `${rowLabel} purchase price`);
            const salePricePaise = rupeesToPaise(row.salePrice, `${rowLabel} sale price`);
            const mrpPaise = rupeesToPaise(row.mrp ?? row.salePrice, `${rowLabel} MRP`);
            if (purchasePricePaise < 1 || salePricePaise < 1) return Response.json({ error: `${rowLabel}: purchase and sale prices must be more than zero` }, { status: 400 });
            if (salePricePaise > mrpPaise) return Response.json({ error: `${rowLabel}: sale price cannot exceed MRP` }, { status: 400 });
            const gstPercent = Number(row.gstPercent);
            if (!gstRates.has(gstPercent)) return Response.json({ error: `${rowLabel}: GST must be 0, 5, 12, 18 or 28 percent` }, { status: 400 });
            const amounts = calculatePurchaseLineAmounts(purchasePricePaise, quantity, gstPercent);
            items.push({
              legacyId, productId: product.id, productName: product.name, batchNumber, expiryDate, manufacturingDate,
              dosage: clean(row.dosage, 80), quantity, freeQuantity, orderedPackCount, unitsPerPack, packLabel, discountPaise,
              purchasePricePaise, salePricePaise, mrpPaise, gstPercent, ...amounts,
            });
          }

          const subtotalPaise = items.reduce((sum, item) => sum + item.taxablePaise, 0);
          const taxPaise = items.reduce((sum, item) => sum + item.taxPaise, 0);
          const totalPaise = subtotalPaise + taxPaise;
          const taxContext = resolveProcurementTaxContext({
            supplierGstin: body.supplierGstin ? String(body.supplierGstin) : supplier.gstNumber,
            vendorGstin: vendor?.gstNumber ?? "",
            placeOfSupplyStateCode: body.placeOfSupplyStateCode ? String(body.placeOfSupplyStateCode) : "",
            supplyType: body.supplyType ? String(body.supplyType) : "",
            taxPaise,
            requireForGl: false,
          });
          const itemSplits = items.map((item) => splitTaxPaiseBySupplyType(item.taxPaise, taxContext.supplyType));
          const headerCgstPaise = itemSplits.reduce((sum, split) => sum + split.cgstPaise, 0);
          const headerSgstPaise = itemSplits.reduce((sum, split) => sum + split.sgstPaise, 0);
          const headerIgstPaise = itemSplits.reduce((sum, split) => sum + split.igstPaise, 0);
          const purchaseNumber = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;

          const insertedPo = hasGroup3Workflow
            ? await tx.queryOne<{ id: number }>(
                `
                  INSERT INTO purchase_orders (
                    purchase_number, vendor_id, branch_id, supplier_id, source_document_id, ocr_extracted_json,
                    document_type, intake_stage, po_reference_number, po_date,
                    additional_document_ids_json, ocr_corrections_json, ocr_processed_at,
                    submitted_by_profile_id, submitted_at,
                    invoice_number, invoice_date,
                    supplier_gstin, place_of_supply_state_code, supply_type,
                    subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise,
                    payment_status, status, created_by_profile_id
                  )
                  VALUES (
                    $1, $2, $3, $4, $5, $6,
                    $7, $8, $9, $10::date,
                    $11, $12, $13::timestamptz,
                    $14, $15::timestamptz,
                    $16, $17::date,
                    $18, $19, $20,
                    $21, $22, $23, $24, $25, $26,
                    'unpaid', 'draft', $27
                  )
                  RETURNING id
                `,
                [
                  purchaseNumber, vendorId, branchId, supplierId, sourceDocumentId, ocrExtractedJson,
                  documentType, requestedIntakeStage, poReferenceNumber, poDate,
                  JSON.stringify(additionalDocumentIds), ocrCorrectionsJson, ocrProcessedAt,
                  requestedIntakeStage === "submitted" ? profile.id : null,
                  requestedIntakeStage === "submitted" ? new Date().toISOString() : null,
                  invoiceNumber, invoiceDate,
                  taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
                  subtotalPaise, headerCgstPaise, headerSgstPaise, headerIgstPaise, taxPaise, totalPaise, profile.id,
                ],
              )
            : await tx.queryOne<{ id: number }>(
                `
                  INSERT INTO purchase_orders (
                    purchase_number, vendor_id, branch_id, supplier_id, source_document_id, ocr_extracted_json,
                    invoice_number, invoice_date,
                    supplier_gstin, place_of_supply_state_code, supply_type,
                    subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise,
                    payment_status, status, created_by_profile_id
                  )
                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'unpaid', 'draft', $18)
                  RETURNING id
                `,
                [
                  purchaseNumber, vendorId, branchId, supplierId, sourceDocumentId, ocrExtractedJson,
                  invoiceNumber, invoiceDate,
                  taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
                  subtotalPaise, headerCgstPaise, headerSgstPaise, headerIgstPaise, taxPaise, totalPaise, profile.id,
                ],
              );
          if (!insertedPo) throw new Error("Purchase order could not be created");

          const savedItems: Array<{ id: number; quantity: number; freeQuantity: number }> = [];
          for (let idx = 0; idx < items.length; idx += 1) {
            const item = items[idx];
            const split = itemSplits[idx];
            const insertedItem = await tx.queryOne<{ id: number; quantity: number; freeQuantity: number }>(
              `
                INSERT INTO purchase_order_items (
                  purchase_order_id, product_id, inventory_id, batch_number,
                  expiry_date, manufacturing_date, dosage, quantity, free_quantity,
                  ordered_pack_count, units_per_pack, pack_label, discount_paise,
                  purchase_price_paise, sale_price_paise, mrp_paise, gst_percent,
                  taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise
                )
                VALUES ($1, $2, NULL, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
                RETURNING id, quantity, free_quantity AS "freeQuantity"
              `,
              [
                insertedPo.id, item.productId, item.batchNumber, item.expiryDate, item.manufacturingDate, item.dosage,
                item.quantity, item.freeQuantity, item.orderedPackCount, item.unitsPerPack, item.packLabel, item.discountPaise,
                item.purchasePricePaise, item.salePricePaise, item.mrpPaise,
                item.gstPercent, item.taxablePaise, split.cgstPaise, split.sgstPaise, split.igstPaise, item.taxPaise, item.lineTotalPaise,
              ],
            );
            if (!insertedItem) throw new Error("Purchase order item could not be created");
            savedItems.push(insertedItem);
          }

          await appendAuditEventInTransaction(tx, {
            vendorId,
            actorProfileId: profile.id,
            action: "purchase.draft_created",
            entityType: "purchase_order",
            entityId: insertedPo.id,
            after: {
              purchaseNumber,
              supplierId,
              invoiceNumber,
              invoiceDate,
              subtotalPaise,
              taxPaise,
              totalPaise,
              workflow,
              items: items.map(({ productId, productName, batchNumber, quantity, freeQuantity }) => ({
                productId,
                productName,
                batchNumber,
                quantity,
                freeQuantity,
              })),
            },
            requestId,
          });

          if (workflow === "immediate_receipt") {
            await transitionPurchaseOrder({
              db: tx,
              vendorId,
              actorProfileId: profile.id,
              purchaseOrderId: insertedPo.id,
              action: "approve",
              requestId,
            });
            await receivePurchaseOrder({
              db: tx,
              vendorId,
              actorProfileId: profile.id,
              purchaseOrderId: insertedPo.id,
              receivedOn: invoiceDate,
              notes: "Compatibility immediate receipt",
              requestId,
              items: savedItems.map((item) => ({
                purchaseOrderItemId: item.id,
                quantity: item.quantity,
                freeQuantity: item.freeQuantity,
              })),
            });
          }

          return Response.json(
            {
              saved: true,
              purchaseOrderId: insertedPo.id,
              purchaseNumber,
              status: workflow === "immediate_receipt" ? PURCHASE_STATUS.RECEIVED : PURCHASE_STATUS.DRAFT,
              intakeStage: workflow === "immediate_receipt" ? "received" : requestedIntakeStage,
              ...(await loadPurchases(tx, vendorId)),
            },
            { status: 201 },
          );
        });
      }

      const db = conn;
      for (const docId of allDocIds) {
        const doc = await db.prepare(`SELECT id FROM stored_documents WHERE id = ? AND vendor_id = ? AND purpose = 'purchase_order_document' AND status = 'active' LIMIT 1`)
          .bind(docId, vendorId).first();
        if (!doc) return Response.json({ error: "Purchase order document not found for this pharmacy" }, { status: 400 });
      }
      const [supplier, vendor] = await Promise.all([
        db.prepare("SELECT id, business_name AS businessName, COALESCE(gst_number, '') AS gstNumber FROM suppliers WHERE id = ? AND vendor_id = ? AND status = 'active' LIMIT 1").bind(supplierId, vendorId).first<{ id: number; businessName: string; gstNumber: string }>(),
        db.prepare("SELECT COALESCE(gst_number, '') AS gstNumber FROM vendors WHERE id = ? LIMIT 1").bind(vendorId).first<{ gstNumber: string }>(),
      ]);
      if (!supplier) return Response.json({ error: "Choose an active supplier belonging to this pharmacy" }, { status: 400 });
      const duplicate = await db.prepare(`SELECT id FROM purchase_orders
        WHERE vendor_id = ? AND supplier_id = ? AND invoice_number = ? COLLATE NOCASE LIMIT 1`)
        .bind(vendorId, supplierId, invoiceNumber).first();
      if (duplicate) return Response.json({ error: "This supplier invoice is already recorded" }, { status: 409 });

      const items: PurchaseInput[] = [];
      const batchKeys = new Set<string>();
      for (let index = 0; index < rawItems.length; index += 1) {
        const row = rawItems[index];
        const rowLabel = `Row ${index + 1}`;
        const legacyId = asPositiveInteger(row.legacyId, `${rowLabel} product ID`, 1000000000);
        const product = await db.prepare("SELECT id, name FROM products WHERE legacy_id = ? AND active = 1 LIMIT 1").bind(legacyId).first<{ id: number; name: string }>();
        if (!product) return Response.json({ error: `${rowLabel}: recovered product ID was not found` }, { status: 404 });
        const batchNumber = clean(row.batchNumber, 80).toUpperCase();
        if (!batchNumber) return Response.json({ error: `${rowLabel}: batch number is required` }, { status: 400 });
        const batchKey = `${product.id}:${batchNumber}`;
        if (batchKeys.has(batchKey)) return Response.json({ error: `${rowLabel}: the same product and batch appears twice` }, { status: 400 });
        batchKeys.add(batchKey);
        const expiryDate = isoDate(row.expiryDate, `${rowLabel} expiry date`)!;
        const manufacturingDate = isoDate(row.manufacturingDate, `${rowLabel} manufacturing date`, false);
        if (manufacturingDate && manufacturingDate > expiryDate) return Response.json({ error: `${rowLabel}: expiry must be after manufacturing date` }, { status: 400 });
        if (expiryDate <= invoiceDate || expiryDate <= today) return Response.json({ error: `${rowLabel}: expired stock cannot be received` }, { status: 400 });
        if (manufacturingDate && manufacturingDate > invoiceDate) return Response.json({ error: `${rowLabel}: manufacturing date cannot be after the invoice date` }, { status: 400 });
        const existingBatch = await db.prepare(`SELECT expiry_date AS expiryDate, manufacturing_date AS manufacturingDate
          FROM pharmacy_inventory WHERE vendor_id = ? AND product_id = ? AND batch_number = ? LIMIT 1`)
          .bind(vendorId, product.id, batchNumber)
          .first<{ expiryDate: string | null; manufacturingDate: string | null }>();
        if (existingBatch && hasConflictingPurchaseBatch(existingBatch, { expiryDate, manufacturingDate })) {
          return Response.json({ error: `${rowLabel}: this product and batch already exists with different manufacturing or expiry dates` }, { status: 409 });
        }
        const orderedPackCount = Math.max(0, Math.min(Number(row.orderedPackCount ?? 0) || 0, 100000));
        const unitsPerPack = Math.max(1, Math.min(Number(row.unitsPerPack ?? 1) || 1, 10000));
        const packLabel = clean(row.packLabel, 32);
        const discountPaise = row.discount !== undefined && row.discount !== ""
          ? Math.max(0, rupeesToPaise(row.discount, `${rowLabel} discount`))
          : Math.max(0, Math.min(Number(row.discountPaise ?? 0) || 0, 100000000));
        if (!Number.isInteger(orderedPackCount) || !Number.isInteger(unitsPerPack)) {
          return Response.json({ error: `${rowLabel}: pack count and units per pack must be integers` }, { status: 400 });
        }
        const derivedQuantity = row.quantity !== undefined && row.quantity !== ""
          ? row.quantity
          : orderedPackCount > 0
            ? orderedPackCount * unitsPerPack
            : row.quantity;
        const quantity = asPositiveInteger(derivedQuantity, `${rowLabel} quantity`, 1000000);
        const freeQuantity = Math.max(0, Math.min(Number(row.freeQuantity ?? 0) || 0, 1000000));
        if (!Number.isInteger(freeQuantity)) return Response.json({ error: `${rowLabel}: free quantity is invalid` }, { status: 400 });
        const purchasePricePaise = rupeesToPaise(row.purchasePrice, `${rowLabel} purchase price`);
        const salePricePaise = rupeesToPaise(row.salePrice, `${rowLabel} sale price`);
        const mrpPaise = rupeesToPaise(row.mrp ?? row.salePrice, `${rowLabel} MRP`);
        if (purchasePricePaise < 1 || salePricePaise < 1) return Response.json({ error: `${rowLabel}: purchase and sale prices must be more than zero` }, { status: 400 });
        if (salePricePaise > mrpPaise) return Response.json({ error: `${rowLabel}: sale price cannot exceed MRP` }, { status: 400 });
        const gstPercent = Number(row.gstPercent);
        if (!gstRates.has(gstPercent)) return Response.json({ error: `${rowLabel}: GST must be 0, 5, 12, 18 or 28 percent` }, { status: 400 });
        const amounts = calculatePurchaseLineAmounts(purchasePricePaise, quantity, gstPercent);
        items.push({
          legacyId, productId: product.id, productName: product.name, batchNumber, expiryDate, manufacturingDate,
          dosage: clean(row.dosage, 80), quantity, freeQuantity, orderedPackCount, unitsPerPack, packLabel, discountPaise,
          purchasePricePaise, salePricePaise, mrpPaise, gstPercent, ...amounts,
        });
      }

      const subtotalPaise = items.reduce((sum, item) => sum + item.taxablePaise, 0);
      const taxPaise = items.reduce((sum, item) => sum + item.taxPaise, 0);
      const totalPaise = subtotalPaise + taxPaise;
      const taxContext = resolveProcurementTaxContext({
        supplierGstin: body.supplierGstin ? String(body.supplierGstin) : supplier.gstNumber,
        vendorGstin: vendor?.gstNumber ?? "",
        placeOfSupplyStateCode: body.placeOfSupplyStateCode ? String(body.placeOfSupplyStateCode) : "",
        supplyType: body.supplyType ? String(body.supplyType) : "",
        taxPaise,
        requireForGl: false,
      });
      const itemSplits = items.map((item) => splitTaxPaiseBySupplyType(item.taxPaise, taxContext.supplyType));
      const headerCgstPaise = itemSplits.reduce((sum, split) => sum + split.cgstPaise, 0);
      const headerSgstPaise = itemSplits.reduce((sum, split) => sum + split.sgstPaise, 0);
      const headerIgstPaise = itemSplits.reduce((sum, split) => sum + split.igstPaise, 0);
      const purchaseNumber = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
      const submittedAtIso = requestedIntakeStage === "submitted" ? new Date().toISOString() : null;
      const statements: D1PreparedStatement[] = [
        hasGroup3Workflow
          ? db.prepare(`INSERT INTO purchase_orders (purchase_number, vendor_id, branch_id, supplier_id, source_document_id, ocr_extracted_json,
              document_type, intake_stage, po_reference_number, po_date, additional_document_ids_json, ocr_corrections_json, ocr_processed_at,
              submitted_by_profile_id, submitted_at,
              invoice_number, invoice_date, supplier_gstin, place_of_supply_state_code, supply_type,
              subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise, payment_status, status, created_by_profile_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 'draft', ?)`)
              .bind(
                purchaseNumber, vendorId, branchId, supplierId, sourceDocumentId, ocrExtractedJson,
                documentType, requestedIntakeStage, poReferenceNumber, poDate,
                JSON.stringify(additionalDocumentIds), ocrCorrectionsJson, ocrProcessedAt,
                requestedIntakeStage === "submitted" ? profile.id : null, submittedAtIso,
                invoiceNumber, invoiceDate,
                taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
                subtotalPaise, headerCgstPaise, headerSgstPaise, headerIgstPaise, taxPaise, totalPaise, profile.id,
              )
          : db.prepare(`INSERT INTO purchase_orders (purchase_number, vendor_id, branch_id, supplier_id, source_document_id, ocr_extracted_json, invoice_number, invoice_date,
              supplier_gstin, place_of_supply_state_code, supply_type,
              subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise, payment_status, status, created_by_profile_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 'draft', ?)`)
              .bind(
                purchaseNumber, vendorId, branchId, supplierId, sourceDocumentId, ocrExtractedJson, invoiceNumber, invoiceDate,
                taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
                subtotalPaise, headerCgstPaise, headerSgstPaise, headerIgstPaise, taxPaise, totalPaise, profile.id,
              ),
      ];
      for (let idx = 0; idx < items.length; idx += 1) {
        const item = items[idx];
        const split = itemSplits[idx];
        statements.push(db.prepare(`INSERT INTO purchase_order_items (purchase_order_id, product_id, inventory_id, batch_number,
            expiry_date, manufacturing_date, dosage, quantity, free_quantity,
            ordered_pack_count, units_per_pack, pack_label, discount_paise, purchase_price_paise,
            sale_price_paise, mrp_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise)
            SELECT po.id, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM purchase_orders po WHERE po.purchase_number = ?`)
          .bind(item.productId, item.batchNumber, item.expiryDate, item.manufacturingDate, item.dosage,
            item.quantity, item.freeQuantity, item.orderedPackCount, item.unitsPerPack, item.packLabel, item.discountPaise,
            item.purchasePricePaise, item.salePricePaise, item.mrpPaise,
            item.gstPercent, item.taxablePaise, split.cgstPaise, split.sgstPaise, split.igstPaise, item.taxPaise, item.lineTotalPaise, purchaseNumber));
      }
      await db.batch(statements);
      const saved = await db.prepare("SELECT id FROM purchase_orders WHERE purchase_number = ? LIMIT 1").bind(purchaseNumber).first<{ id: number }>();
      if (!saved) throw new Error("Purchase order could not be loaded");
      await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "purchase.draft_created", entityType: "purchase_order", entityId: saved.id, after: { purchaseNumber, supplierId, invoiceNumber, invoiceDate, subtotalPaise, taxPaise, totalPaise, workflow, items: items.map(({ productId, productName, batchNumber, quantity, freeQuantity }) => ({ productId, productName, batchNumber, quantity, freeQuantity })) }, requestId });
      if (workflow === "immediate_receipt") {
        await transitionPurchaseOrder({ db, vendorId, actorProfileId: profile.id, purchaseOrderId: saved.id, action: "approve", requestId });
        const savedItems = await db.prepare(`SELECT id, quantity, free_quantity AS freeQuantity
          FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id`).bind(saved.id)
          .all<{ id: number; quantity: number; freeQuantity: number }>();
        await receivePurchaseOrder({
          db, vendorId, actorProfileId: profile.id, purchaseOrderId: saved.id, receivedOn: invoiceDate,
          notes: "Compatibility immediate receipt", requestId,
          items: savedItems.results.map((item) => ({ purchaseOrderItemId: item.id, quantity: item.quantity, freeQuantity: item.freeQuantity })),
        });
      }
      return Response.json({
        saved: true,
        purchaseOrderId: saved.id,
        purchaseNumber,
        status: workflow === "immediate_receipt" ? PURCHASE_STATUS.RECEIVED : PURCHASE_STATUS.DRAFT,
        intakeStage: workflow === "immediate_receipt" ? "received" : requestedIntakeStage,
        ...(await loadPurchases(db, vendorId)),
      }, { status: 201 });
    });

    return response;
  } catch (error) {
    if (error instanceof PurchaseTransitionError || error instanceof GlDomainError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (isDuplicateSupplierInvoiceError(error)) {
      return Response.json({ error: "This supplier invoice is already recorded" }, { status: 409 });
    }
    return errorResponse(error);
  }
}
