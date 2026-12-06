import type { DbClient, DbTransaction } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { hasTableColumn } from "../../../../lib/gl-shared";
import {
  nextPurchaseStatuses,
  nextPurchaseWorkflowActions,
  resolvePurchaseWorkflowStage,
  type StoredPurchaseStatus,
} from "../../../../lib/purchase-status";
import { PurchaseTransitionError, receivePurchaseOrder, transitionPurchaseOrder } from "../../../../lib/purchase-lifecycle";
import { detectStockLedgerCapabilities } from "../../../../lib/stock-ledger";
import { requireVendorPermission } from "../../../../lib/vendor-access";

function isPgClient(value: D1Database | DbClient | DbTransaction): value is DbClient | DbTransaction {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

type PurchaseDetailRow = {
  id: number;
  purchaseNumber: string;
  branchId: number | null;
  branchName: string;
  supplierId: number;
  supplierName: string;
  supplierGstin: string;
  invoiceNumber: string;
  invoiceDate: string;
  poReferenceNumber: string;
  poDate: string | null;
  documentType: string;
  intakeStage: string;
  sourceDocumentId: number | null;
  additionalDocumentIdsJson: string;
  ocrExtractedJson: string;
  ocrCorrectionsJson: string;
  ocrProcessedAt: string | null;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  paymentStatus: string;
  status: string;
  createdAt: string;
  submittedAt: string | null;
  approvedAt: string | null;
  postedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string;
  cancelledAt: string | null;
  cancellationReason: string;
};

async function loadPurchase(database: D1Database | DbClient | DbTransaction, vendorId: number, purchaseOrderId: number) {
  const [hasGroup3Workflow, ledgerCaps] = await Promise.all([
    hasTableColumn(database, "purchase_orders", "intake_stage"),
    detectStockLedgerCapabilities(database),
  ]);

  if (isPgClient(database)) {
    const runRead = async (tx: DbClient | DbTransaction) => {
      const g3Cols = hasGroup3Workflow
        ? `COALESCE(purchase.po_reference_number, '') AS "poReferenceNumber",
           purchase.po_date::text AS "poDate",
           COALESCE(purchase.document_type, 'supplier_invoice') AS "documentType",
           COALESCE(purchase.intake_stage, purchase.status) AS "intakeStage",
           purchase.source_document_id AS "sourceDocumentId",
           COALESCE(purchase.additional_document_ids_json, '[]') AS "additionalDocumentIdsJson",
           COALESCE(purchase.ocr_extracted_json, '') AS "ocrExtractedJson",
           COALESCE(purchase.ocr_corrections_json, '{}') AS "ocrCorrectionsJson",
           purchase.ocr_processed_at::text AS "ocrProcessedAt",
           purchase.submitted_at::text AS "submittedAt",
           purchase.rejected_at::text AS "rejectedAt",
           COALESCE(purchase.rejection_reason, '') AS "rejectionReason",`
        : `'' AS "poReferenceNumber",
           NULL::text AS "poDate",
           'supplier_invoice' AS "documentType",
           purchase.status AS "intakeStage",
           purchase.source_document_id AS "sourceDocumentId",
           '[]' AS "additionalDocumentIdsJson",
           COALESCE(purchase.ocr_extracted_json, '') AS "ocrExtractedJson",
           '{}' AS "ocrCorrectionsJson",
           NULL::text AS "ocrProcessedAt",
           NULL::text AS "submittedAt",
           NULL::text AS "rejectedAt",
           '' AS "rejectionReason",`;

      const purchase = await tx.queryOne<PurchaseDetailRow>(
        `
          SELECT
            purchase.id,
            purchase.purchase_number AS "purchaseNumber",
            purchase.branch_id AS "branchId",
            COALESCE(vb.name, 'Main Branch') AS "branchName",
            purchase.supplier_id AS "supplierId",
            supplier.business_name AS "supplierName",
            COALESCE(purchase.supplier_gstin, supplier.gst_number, '') AS "supplierGstin",
            purchase.invoice_number AS "invoiceNumber",
            purchase.invoice_date::text AS "invoiceDate",
            ${g3Cols}
            purchase.subtotal_paise AS "subtotalPaise",
            purchase.tax_paise AS "taxPaise",
            purchase.total_paise AS "totalPaise",
            purchase.payment_status AS "paymentStatus",
            CASE
              WHEN purchase.status = 'posted' THEN 'received'
              WHEN purchase.status = 'posting' THEN 'draft'
              ELSE purchase.status
            END AS status,
            purchase.created_at::text AS "createdAt",
            purchase.approved_at::text AS "approvedAt",
            purchase.posted_at::text AS "postedAt",
            purchase.cancelled_at::text AS "cancelledAt",
            purchase.cancellation_reason AS "cancellationReason"
          FROM purchase_orders purchase
          JOIN suppliers supplier ON supplier.id = purchase.supplier_id
          LEFT JOIN vendor_branches vb ON vb.id = purchase.branch_id
          WHERE purchase.id = $1 AND purchase.vendor_id = $2 AND supplier.vendor_id = $2
          LIMIT 1
        `,
        [purchaseOrderId, vendorId],
      );
      if (!purchase) return null;

      const [items, receipts] = await Promise.all([
        tx.query(
          `
            SELECT
              item.id,
              item.product_id AS "productId",
              product.name AS "productName",
              product.composition AS composition,
              COALESCE(df.name, '') AS "dosageFormName",
              product.strength_value AS "strengthValue",
              product.strength_unit AS "strengthUnit",
              item.inventory_id AS "inventoryId",
              item.batch_number AS "batchNumber",
              item.expiry_date::text AS "expiryDate",
              item.manufacturing_date::text AS "manufacturingDate",
              item.dosage,
              item.quantity::int,
              item.free_quantity::int AS "freeQuantity",
              item.received_quantity::int AS "receivedQuantity",
              item.received_free_quantity::int AS "receivedFreeQuantity",
              item.ordered_pack_count::int AS "orderedPackCount",
              item.units_per_pack::int AS "unitsPerPack",
              item.received_pack_count::int AS "receivedPackCount",
              item.pack_label AS "packLabel",
              item.discount_paise AS "discountPaise",
              item.purchase_price_paise AS "purchasePricePaise",
              item.sale_price_paise AS "salePricePaise",
              item.mrp_paise AS "mrpPaise",
              item.gst_percent::int AS "gstPercent",
              item.taxable_paise AS "taxablePaise",
              item.tax_paise AS "taxPaise",
              item.line_total_paise AS "lineTotalPaise"
            FROM purchase_order_items item
            JOIN products product ON product.id = item.product_id
            LEFT JOIN dosage_forms df ON df.id = product.dosage_form_id
            WHERE item.purchase_order_id = $1
            ORDER BY item.id
          `,
          [purchaseOrderId],
        ),
        tx.query<{ id: number; receiptNumber: string; receivedOn: string; notes: string; createdAt: string; receivedBy: string; unitCount: number }>(
          `
            SELECT
              receipt.id,
              receipt.receipt_number AS "receiptNumber",
              receipt.received_on::text AS "receivedOn",
              receipt.notes,
              receipt.created_at::text AS "createdAt",
              actor.name AS "receivedBy",
              COALESCE(SUM(item.quantity + item.free_quantity), 0)::int AS "unitCount"
            FROM purchase_receipts receipt
            JOIN account_profiles actor ON actor.id = receipt.received_by_profile_id
            LEFT JOIN purchase_receipt_items item ON item.purchase_receipt_id = receipt.id
            WHERE receipt.purchase_order_id = $1 AND receipt.vendor_id = $2
            GROUP BY receipt.id, actor.name
            ORDER BY receipt.id DESC
          `,
          [purchaseOrderId, vendorId],
        ),
      ]);

      const additionalIds = parseJsonSafe<number[]>(purchase.additionalDocumentIdsJson, [])
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
      const docIds = [...new Set([purchase.sourceDocumentId ?? 0, ...additionalIds].filter((n) => n > 0))];
      const documents = docIds.length
        ? (await tx.query<{ id: number; originalFilename: string; mimeType: string; createdAt: string }>(
            `SELECT id, original_filename AS "originalFilename", mime_type AS "mimeType", uploaded_at::text AS "createdAt"
             FROM stored_documents
             WHERE vendor_id = $1 AND id = ANY($2::bigint[]) AND status = 'active'
             ORDER BY id ASC`,
            [vendorId, docIds],
          )).rows
        : [];

      const receiptIds = receipts.rows.map((r) => r.id);
      const snapCols = ledgerCaps.hasGroup2Snapshots
        ? `COALESCE(sl.physical_before, sl.quantity_before, 0) AS "physicalBefore",
           COALESCE(sl.physical_after, sl.balance_after) AS "physicalAfter",
           COALESCE(sl.reserved_before, 0) AS "reservedBefore",
           COALESCE(sl.reserved_after, 0) AS "reservedAfter",
           COALESCE(sl.available_before, sl.quantity_before, 0) AS "availableBefore",
           COALESCE(sl.available_after, sl.balance_after) AS "availableAfter",`
        : `COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS "physicalBefore",
           sl.balance_after AS "physicalAfter",
           0 AS "reservedBefore", 0 AS "reservedAfter",
           COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS "availableBefore",
           sl.balance_after AS "availableAfter",`;
      const stockMovements = receiptIds.length
        ? (await tx.query(
            `SELECT sl.id, COALESCE(vb.name, 'Main Branch') AS "branchName",
               prod.name AS "medicineName", COALESCE(NULLIF(sl.batch_number, ''), inv.batch_number) AS "batchNumber",
               sl.movement_type AS "movementType", sl.quantity_delta AS "quantityDelta",
               ${snapCols}
               sl.reference_id AS "referenceId", sl.reason, sl.created_at::text AS "createdAt"
             FROM stock_ledger sl
             JOIN pharmacy_inventory inv ON inv.id = sl.inventory_id
             JOIN products prod ON prod.id = inv.product_id
             LEFT JOIN vendor_branches vb ON vb.id = COALESCE(sl.branch_id, inv.branch_id)
             WHERE sl.vendor_id = $1 AND sl.reference_type = 'purchase_receipt' AND sl.reference_id = ANY($2::bigint[])
             ORDER BY sl.id DESC`,
            [vendorId, receiptIds],
          )).rows
        : [];

      const workflowStage = resolvePurchaseWorkflowStage(purchase.status as StoredPurchaseStatus, purchase.intakeStage);
      return {
        ...purchase,
        additionalDocumentIds: additionalIds,
        ocrCorrections: parseJsonSafe<Record<string, unknown>>(purchase.ocrCorrectionsJson, {}),
        workflowStage,
        documents,
        items: items.rows,
        receipts: receipts.rows,
        stockMovements,
        nextStatuses: nextPurchaseStatuses(purchase.status as StoredPurchaseStatus),
        nextWorkflowActions: nextPurchaseWorkflowActions(purchase.status as StoredPurchaseStatus, purchase.intakeStage),
      };
    };
    if ("isTransaction" in database && database.isTransaction === true) {
      return runRead(database);
    }
    return database.transaction(runRead, { isolationLevel: "repeatable_read", readOnly: true });
  }

  const db = database;
  const g3ColsD1 = hasGroup3Workflow
    ? `COALESCE(purchase.po_reference_number, '') AS poReferenceNumber,
       purchase.po_date AS poDate,
       COALESCE(purchase.document_type, 'supplier_invoice') AS documentType,
       COALESCE(purchase.intake_stage, purchase.status) AS intakeStage,
       purchase.source_document_id AS sourceDocumentId,
       COALESCE(purchase.additional_document_ids_json, '[]') AS additionalDocumentIdsJson,
       COALESCE(purchase.ocr_extracted_json, '') AS ocrExtractedJson,
       COALESCE(purchase.ocr_corrections_json, '{}') AS ocrCorrectionsJson,
       purchase.ocr_processed_at AS ocrProcessedAt,
       purchase.submitted_at AS submittedAt,
       purchase.rejected_at AS rejectedAt,
       COALESCE(purchase.rejection_reason, '') AS rejectionReason,`
    : `'' AS poReferenceNumber,
       NULL AS poDate,
       'supplier_invoice' AS documentType,
       purchase.status AS intakeStage,
       purchase.source_document_id AS sourceDocumentId,
       '[]' AS additionalDocumentIdsJson,
       COALESCE(purchase.ocr_extracted_json, '') AS ocrExtractedJson,
       '{}' AS ocrCorrectionsJson,
       NULL AS ocrProcessedAt,
       NULL AS submittedAt,
       NULL AS rejectedAt,
       '' AS rejectionReason,`;

  const purchase = await db.prepare(`
    SELECT purchase.id, purchase.purchase_number AS purchaseNumber,
      purchase.branch_id AS branchId, COALESCE(vb.name, 'Main Branch') AS branchName,
      purchase.supplier_id AS supplierId, supplier.business_name AS supplierName,
      COALESCE(purchase.supplier_gstin, supplier.gst_number, '') AS supplierGstin,
      purchase.invoice_number AS invoiceNumber, purchase.invoice_date AS invoiceDate,
      ${g3ColsD1}
      purchase.subtotal_paise AS subtotalPaise, purchase.tax_paise AS taxPaise,
      purchase.total_paise AS totalPaise, purchase.payment_status AS paymentStatus,
      CASE WHEN purchase.status = 'posted' THEN 'received'
        WHEN purchase.status = 'posting' THEN 'draft' ELSE purchase.status END AS status,
      purchase.created_at AS createdAt, purchase.approved_at AS approvedAt,
      purchase.posted_at AS postedAt, purchase.cancelled_at AS cancelledAt,
      purchase.cancellation_reason AS cancellationReason
    FROM purchase_orders purchase
    JOIN suppliers supplier ON supplier.id = purchase.supplier_id
    LEFT JOIN vendor_branches vb ON vb.id = purchase.branch_id
    WHERE purchase.id = ? AND purchase.vendor_id = ? AND supplier.vendor_id = ? LIMIT 1
  `).bind(purchaseOrderId, vendorId, vendorId).first<PurchaseDetailRow>();
  if (!purchase) return null;
  const [items, receipts] = await Promise.all([
    db.prepare(`
      SELECT item.id, item.product_id AS productId, product.name AS productName,
        product.composition AS composition, COALESCE(df.name, '') AS dosageFormName,
        product.strength_value AS strengthValue, product.strength_unit AS strengthUnit,
        item.inventory_id AS inventoryId, item.batch_number AS batchNumber,
        item.expiry_date AS expiryDate, item.manufacturing_date AS manufacturingDate,
        item.dosage, item.quantity, item.free_quantity AS freeQuantity,
        item.received_quantity AS receivedQuantity,
        item.received_free_quantity AS receivedFreeQuantity,
        item.ordered_pack_count AS orderedPackCount,
        item.units_per_pack AS unitsPerPack,
        item.received_pack_count AS receivedPackCount,
        item.pack_label AS packLabel,
        item.discount_paise AS discountPaise,
        item.purchase_price_paise AS purchasePricePaise,
        item.sale_price_paise AS salePricePaise, item.mrp_paise AS mrpPaise,
        item.gst_percent AS gstPercent, item.taxable_paise AS taxablePaise,
        item.tax_paise AS taxPaise, item.line_total_paise AS lineTotalPaise
      FROM purchase_order_items item
      JOIN products product ON product.id = item.product_id
      LEFT JOIN dosage_forms df ON df.id = product.dosage_form_id
      WHERE item.purchase_order_id = ? ORDER BY item.id
    `).bind(purchaseOrderId).all(),
    db.prepare(`
      SELECT receipt.id, receipt.receipt_number AS receiptNumber,
        receipt.received_on AS receivedOn, receipt.notes, receipt.created_at AS createdAt,
        actor.name AS receivedBy,
        COALESCE(SUM(item.quantity + item.free_quantity), 0) AS unitCount
      FROM purchase_receipts receipt
      JOIN account_profiles actor ON actor.id = receipt.received_by_profile_id
      LEFT JOIN purchase_receipt_items item ON item.purchase_receipt_id = receipt.id
      WHERE receipt.purchase_order_id = ? AND receipt.vendor_id = ?
      GROUP BY receipt.id ORDER BY receipt.id DESC
    `).bind(purchaseOrderId, vendorId).all<{ id: number; receiptNumber: string; receivedOn: string; notes: string; createdAt: string; receivedBy: string; unitCount: number }>(),
  ]);

  const additionalIds = parseJsonSafe<number[]>(purchase.additionalDocumentIdsJson, [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  const docIds = [...new Set([purchase.sourceDocumentId ?? 0, ...additionalIds].filter((n) => n > 0))];
  const documents = docIds.length
    ? (await db.prepare(
        `SELECT id, original_filename AS originalFilename, mime_type AS mimeType, uploaded_at AS createdAt
         FROM stored_documents
         WHERE vendor_id = ? AND id IN (${docIds.map(() => "?").join(",")}) AND status = 'active'
         ORDER BY id ASC`,
      ).bind(vendorId, ...docIds).all()).results
    : [];

  const receiptIds = receipts.results.map((r) => r.id);
  const snapColsD1 = ledgerCaps.hasGroup2Snapshots
    ? `COALESCE(sl.physical_before, sl.quantity_before, 0) AS physicalBefore,
       COALESCE(sl.physical_after, sl.balance_after) AS physicalAfter,
       COALESCE(sl.reserved_before, 0) AS reservedBefore,
       COALESCE(sl.reserved_after, 0) AS reservedAfter,
       COALESCE(sl.available_before, sl.quantity_before, 0) AS availableBefore,
       COALESCE(sl.available_after, sl.balance_after) AS availableAfter,`
    : `COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS physicalBefore,
       sl.balance_after AS physicalAfter,
       0 AS reservedBefore, 0 AS reservedAfter,
       COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS availableBefore,
       sl.balance_after AS availableAfter,`;
  const stockMovements = receiptIds.length
    ? (await db.prepare(
        `SELECT sl.id, COALESCE(vb.name, 'Main Branch') AS branchName,
           prod.name AS medicineName, COALESCE(NULLIF(sl.batch_number, ''), inv.batch_number) AS batchNumber,
           sl.movement_type AS movementType, sl.quantity_delta AS quantityDelta,
           ${snapColsD1}
           sl.reference_id AS referenceId, sl.reason, sl.created_at AS createdAt
         FROM stock_ledger sl
         JOIN pharmacy_inventory inv ON inv.id = sl.inventory_id
         JOIN products prod ON prod.id = inv.product_id
         LEFT JOIN vendor_branches vb ON vb.id = COALESCE(sl.branch_id, inv.branch_id)
         WHERE sl.vendor_id = ? AND sl.reference_type = 'purchase_receipt' AND sl.reference_id IN (${receiptIds.map(() => "?").join(",")})
         ORDER BY sl.id DESC`,
      ).bind(vendorId, ...receiptIds).all()).results
    : [];

  const workflowStage = resolvePurchaseWorkflowStage(purchase.status as StoredPurchaseStatus, purchase.intakeStage);
  return {
    ...purchase,
    additionalDocumentIds: additionalIds,
    ocrCorrections: parseJsonSafe<Record<string, unknown>>(purchase.ocrCorrectionsJson, {}),
    workflowStage,
    documents,
    items: items.results,
    receipts: receipts.results,
    stockMovements,
    nextStatuses: nextPurchaseStatuses(purchase.status as StoredPurchaseStatus),
    nextWorkflowActions: nextPurchaseWorkflowActions(purchase.status as StoredPurchaseStatus, purchase.intakeStage),
  };
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { vendorId } = await requireVendorPermission(request, "purchase.write");
    const purchaseOrderId = Number((await context.params).id);
    if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) return Response.json({ error: "Purchase order is invalid" }, { status: 400 });
    const purchase = await withDomainDb((conn) => loadPurchase(conn, vendorId, purchaseOrderId));
    if (!purchase) return Response.json({ error: "Purchase order not found" }, { status: 404 });
    return Response.json({ purchase }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const purchaseOrderId = Number((await context.params).id);
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action ?? "");
    const requestId = request.headers.get("cf-ray") ?? "";

    const purchase = await withDomainDb(async (conn) => {
      if (action === "submit" || action === "approve" || action === "reject" || action === "cancel") {
        await transitionPurchaseOrder({
          db: conn,
          vendorId,
          actorProfileId: profile.id,
          purchaseOrderId,
          action,
          reason: String(body.reason ?? ""),
          requestId,
        });
      } else if (action === "receive") {
        await receivePurchaseOrder({
          db: conn,
          vendorId,
          actorProfileId: profile.id,
          purchaseOrderId,
          receivedOn: String(body.receivedOn ?? ""),
          notes: String(body.notes ?? ""),
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (request.headers.get("idempotency-key") ?? undefined),
          items: Array.isArray(body.items) ? body.items.map((item) => {
            const value = item as Record<string, unknown>;
            return {
              purchaseOrderItemId: Number(value.purchaseOrderItemId),
              quantity: Number(value.quantity),
              freeQuantity: Number(value.freeQuantity ?? 0),
              ...(value.batchNumber !== undefined ? { batchNumber: String(value.batchNumber) } : {}),
              ...(value.expiryDate !== undefined ? { expiryDate: String(value.expiryDate) } : {}),
            };
          }) : [],
          requestId,
        });
      } else {
        return null;
      }
      return loadPurchase(conn, vendorId, purchaseOrderId);
    });

    if (action !== "submit" && action !== "approve" && action !== "reject" && action !== "cancel" && action !== "receive") {
      return Response.json({ error: "Purchase lifecycle action is invalid" }, { status: 400 });
    }
    return Response.json({ updated: true, purchase });
  } catch (error) {
    if (error instanceof PurchaseTransitionError) return Response.json({ error: error.message }, { status: error.status });
    return errorResponse(error);
  }
}
