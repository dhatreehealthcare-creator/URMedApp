import type { DbClient, DbTransaction } from "../db/client.ts";
import { appendAuditEvent, appendAuditEventInTransaction } from "./audit.ts";
import { istDateString } from "./date-controls.ts";
import { resolveVendorAccountingMode } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import { buildRequestFingerprint, GlDomainError, hasTableColumn, isUniqueConstraintError } from "./gl-shared.ts";
import { preparePurchaseReceiptGlStatements } from "./procurement-gl.ts";
import { resolveProcurementTaxContext, splitTaxPaiseBySupplyType } from "./procurement-gst.ts";
import { hasConflictingPurchaseBatch } from "./purchase-conflicts.ts";
import { PURCHASE_STATUS, nextPurchaseStatuses, type StoredPurchaseStatus } from "./purchase-status.ts";
import { allocateEntityId } from "./sequence.ts";
import {
  detectStockLedgerCapabilities,
  insertStockLedgerFromInventoryPg,
} from "./stock-ledger.ts";
import { ensureVendorDefaultBranch } from "./vendor-branches.ts";

export type PurchaseLifecycleDb = D1Database | DbClient | DbTransaction;

function isPgPurchaseDb(db: PurchaseLifecycleDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

function isPgTransaction(db: DbClient | DbTransaction): db is DbTransaction {
  return "isTransaction" in db && db.isTransaction === true;
}

async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (isPgTransaction(db)) {
    return fn(db);
  }
  return db.transaction(fn);
}

export class PurchaseTransitionError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "PurchaseTransitionError";
    this.status = status;
  }
}

type PurchaseTransitionInput = {
  db: PurchaseLifecycleDb;
  vendorId: number;
  actorProfileId: number;
  purchaseOrderId: number;
  action: "submit" | "approve" | "reject" | "cancel";
  reason?: string;
  requestId?: string;
};

type PurchaseReceiveLine = {
  purchaseOrderItemId: number;
  quantity: number;
  freeQuantity?: number;
  batchNumber?: string;
  expiryDate?: string;
};

type PurchaseReceiptInput = {
  db: PurchaseLifecycleDb;
  vendorId: number;
  actorProfileId: number;
  purchaseOrderId: number;
  receivedOn: string;
  notes?: string;
  items: PurchaseReceiveLine[];
  idempotencyKey?: string;
  requestId?: string;
};

type PurchaseRow = {
  id: number;
  purchaseNumber: string;
  supplierId: number;
  supplierName: string;
  supplierGstin: string;
  supplierMasterGstNumber: string;
  vendorGstNumber: string;
  placeOfSupplyStateCode: string;
  supplyType: string;
  invoiceNumber: string;
  invoiceDate: string;
  status: StoredPurchaseStatus;
};

type PurchaseItemRow = {
  id: number;
  inventoryId: number | null;
  productId: number;
  productName: string;
  batchNumber: string;
  expiryDate: string;
  manufacturingDate: string | null;
  dosage: string;
  orderedQuantity: number;
  orderedFreeQuantity: number;
  receivedQuantity: number;
  receivedFreeQuantity: number;
  purchasePricePaise: number;
  salePricePaise: number;
  mrpPaise: number;
  gstPercent: number;
  lineTaxablePaise: number;
  lineTaxPaise: number;
  existingBatchId: number | null;
  existingBatchExpiryDate: string | null;
  existingBatchManufacturingDate: string | null;
  existingBatchQuantity: number | null;
  existingBatchPurchasePricePaise: number | null;
};

function cumulativeProRataAmount(totalPaise: number, cumulativeQty: number, totalQty: number): number {
  if (totalPaise <= 0 || cumulativeQty <= 0 || totalQty <= 0) return 0;
  if (cumulativeQty >= totalQty) return totalPaise;
  const total = BigInt(totalPaise);
  const qty = BigInt(cumulativeQty);
  const denom = BigInt(totalQty);
  return Number((total * qty + denom / BigInt(2)) / denom);
}

function isoDate(value: string, label: string) {
  const date = value.trim();
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new PurchaseTransitionError(`${label} is invalid`, 400);
  }
  return date;
}

async function purchaseForVendor(db: D1Database, vendorId: number, purchaseOrderId: number) {
  const purchase = await db.prepare(`
    SELECT purchase.id, purchase.purchase_number AS purchaseNumber,
      purchase.supplier_id AS supplierId, supplier.business_name AS supplierName,
      COALESCE(purchase.supplier_gstin, '') AS supplierGstin,
      COALESCE(supplier.gst_number, '') AS supplierMasterGstNumber,
      COALESCE(vendor.gst_number, '') AS vendorGstNumber,
      COALESCE(purchase.place_of_supply_state_code, '') AS placeOfSupplyStateCode,
      COALESCE(purchase.supply_type, '') AS supplyType,
      purchase.invoice_number AS invoiceNumber, purchase.invoice_date AS invoiceDate,
      purchase.status
    FROM purchase_orders purchase
    JOIN suppliers supplier ON supplier.id = purchase.supplier_id
    JOIN vendors vendor ON vendor.id = purchase.vendor_id
    WHERE purchase.id = ? AND purchase.vendor_id = ? AND supplier.vendor_id = ?
    LIMIT 1
  `).bind(purchaseOrderId, vendorId, vendorId).first<PurchaseRow>();
  if (!purchase) throw new PurchaseTransitionError("Purchase order not found", 404);
  return purchase;
}

async function purchaseForVendorPg(tx: DbTransaction, vendorId: number, purchaseOrderId: number) {
  const purchase = await tx.queryOne<PurchaseRow>(
    `
      SELECT
        purchase.id,
        purchase.purchase_number AS "purchaseNumber",
        purchase.supplier_id AS "supplierId",
        supplier.business_name AS "supplierName",
        COALESCE(purchase.supplier_gstin, '') AS "supplierGstin",
        COALESCE(supplier.gst_number, '') AS "supplierMasterGstNumber",
        COALESCE(vendor.gst_number, '') AS "vendorGstNumber",
        COALESCE(purchase.place_of_supply_state_code, '') AS "placeOfSupplyStateCode",
        COALESCE(purchase.supply_type, '') AS "supplyType",
        purchase.invoice_number AS "invoiceNumber",
        purchase.invoice_date AS "invoiceDate",
        purchase.status
      FROM purchase_orders purchase
      JOIN suppliers supplier ON supplier.id = purchase.supplier_id
      JOIN vendors vendor ON vendor.id = purchase.vendor_id
      WHERE purchase.id = $1 AND purchase.vendor_id = $2 AND supplier.vendor_id = $2
      FOR UPDATE OF purchase
    `,
    [purchaseOrderId, vendorId],
  );
  if (!purchase) throw new PurchaseTransitionError("Purchase order not found", 404);
  return purchase;
}

export async function transitionPurchaseOrder(input: PurchaseTransitionInput) {
  const { db, vendorId, actorProfileId, purchaseOrderId, action, requestId = "" } = input;
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) throw new PurchaseTransitionError("Purchase order is invalid", 400);
  const targetStatus = action === "approve"
    ? PURCHASE_STATUS.APPROVED
    : action === "submit"
      ? PURCHASE_STATUS.DRAFT
      : PURCHASE_STATUS.CANCELLED;
  const targetIntakeStage = action === "submit"
    ? "submitted"
    : action === "approve"
      ? "approved"
      : action === "reject"
        ? "rejected"
        : "cancelled";
  const reason = (input.reason ?? "").trim().slice(0, 300);
  const hasGroup3Workflow = await hasTableColumn(db, "purchase_orders", "intake_stage");

  if (isPgPurchaseDb(db)) {
    return runInOptionalPgTransaction(db, async (tx) => {
      const purchase = await purchaseForVendorPg(tx, vendorId, purchaseOrderId);
      const currentIntakeStage = hasGroup3Workflow
        ? (await tx.queryOne<{ intakeStage: string }>(
            `SELECT intake_stage AS "intakeStage" FROM purchase_orders WHERE id = $1 LIMIT 1`,
            [purchaseOrderId],
          ))?.intakeStage ?? purchase.status
        : purchase.status;

      if (action === "submit") {
        if (purchase.status === PURCHASE_STATUS.DRAFT && currentIntakeStage === "submitted") {
          return { updated: false as const, unchanged: true as const, status: PURCHASE_STATUS.DRAFT, intakeStage: "submitted" as const };
        }
        if (purchase.status !== PURCHASE_STATUS.DRAFT || currentIntakeStage === "rejected") {
          throw new PurchaseTransitionError(`A ${currentIntakeStage.replaceAll("_", " ")} purchase cannot be submitted`);
        }
        if (hasGroup3Workflow) {
          const submitted = await tx.execute(
            `UPDATE purchase_orders
             SET intake_stage = 'submitted', submitted_by_profile_id = $1, submitted_at = CURRENT_TIMESTAMP
             WHERE id = $2 AND vendor_id = $3 AND status = 'draft' AND intake_stage <> 'rejected'`,
            [actorProfileId, purchaseOrderId, vendorId],
          );
          if (submitted.rowCount !== 1) throw new PurchaseTransitionError("Purchase order changed. Refresh before retrying");
        }
        await appendAuditEventInTransaction(tx, {
          vendorId,
          actorProfileId,
          action: "purchase.submitted",
          entityType: "purchase_order",
          entityId: purchaseOrderId,
          before: { status: purchase.status, intakeStage: currentIntakeStage },
          after: { status: PURCHASE_STATUS.DRAFT, intakeStage: "submitted" },
          requestId,
        });
        return { updated: true as const, status: PURCHASE_STATUS.DRAFT, intakeStage: "submitted" as const };
      }

      if (action === "reject" || action === "cancel") {
        const pastAction = action === "reject" ? "rejected" : "cancelled";
        if (purchase.status === PURCHASE_STATUS.CANCELLED) {
          if (action === "reject" && currentIntakeStage === "rejected") {
            return { updated: false as const, unchanged: true as const, status: PURCHASE_STATUS.CANCELLED, intakeStage: "rejected" as const };
          }
          if (action === "cancel" && currentIntakeStage !== "rejected") {
            return { updated: false as const, unchanged: true as const, status: PURCHASE_STATUS.CANCELLED, intakeStage: "cancelled" as const };
          }
          throw new PurchaseTransitionError(`A ${currentIntakeStage.replaceAll("_", " ")} purchase cannot be ${pastAction}`);
        }
        if (!["draft", "approved"].includes(purchase.status)) {
          throw new PurchaseTransitionError(`A ${purchase.status.replaceAll("_", " ")} purchase cannot be ${pastAction}`);
        }
        if (reason.length < 5) {
          throw new PurchaseTransitionError(`Enter a clear ${action === "reject" ? "rejection" : "cancellation"} reason`, 400);
        }
        const updated = hasGroup3Workflow && action === "reject"
          ? await tx.execute(
              `UPDATE purchase_orders
               SET status = 'cancelled', intake_stage = 'rejected',
                 rejected_by_profile_id = $1, rejected_at = CURRENT_TIMESTAMP, rejection_reason = $2,
                 cancelled_by_profile_id = $1, cancelled_at = CURRENT_TIMESTAMP, cancellation_reason = $2
               WHERE id = $3 AND vendor_id = $4 AND status IN ('draft', 'approved')`,
              [actorProfileId, reason, purchaseOrderId, vendorId],
            )
          : await tx.execute(
              `UPDATE purchase_orders
               SET status = 'cancelled',${hasGroup3Workflow ? " intake_stage = 'cancelled'," : ""}
                 cancelled_by_profile_id = $1, cancelled_at = CURRENT_TIMESTAMP, cancellation_reason = $2
               WHERE id = $3 AND vendor_id = $4 AND status IN ('draft', 'approved')`,
              [actorProfileId, reason, purchaseOrderId, vendorId],
            );
        if (updated.rowCount !== 1) throw new PurchaseTransitionError("Purchase order changed. Refresh before retrying");
        await appendAuditEventInTransaction(tx, {
          vendorId,
          actorProfileId,
          action: action === "reject" ? "purchase.rejected" : "purchase.cancelled",
          entityType: "purchase_order",
          entityId: purchaseOrderId,
          before: { status: purchase.status, intakeStage: currentIntakeStage },
          after: { status: PURCHASE_STATUS.CANCELLED, intakeStage: targetIntakeStage, reason },
          requestId,
        });
        return { updated: true as const, status: PURCHASE_STATUS.CANCELLED, intakeStage: targetIntakeStage };
      }

      if (purchase.status === targetStatus) {
        return { updated: false as const, unchanged: true as const, status: targetStatus, intakeStage: "approved" as const };
      }
      if (!nextPurchaseStatuses(purchase.status).includes(targetStatus) || currentIntakeStage === "rejected") {
        throw new PurchaseTransitionError(`A ${(currentIntakeStage || purchase.status).replaceAll("_", " ")} purchase cannot be approved`);
      }
      const updated = await tx.execute(
        `UPDATE purchase_orders
         SET status = 'approved',${hasGroup3Workflow ? " intake_stage = 'approved'," : ""}
           approved_by_profile_id = $1, approved_at = CURRENT_TIMESTAMP
         WHERE id = $2 AND vendor_id = $3 AND status = 'draft'`,
        [actorProfileId, purchaseOrderId, vendorId],
      );
      if (updated.rowCount !== 1) {
        throw new PurchaseTransitionError("Purchase order changed. Refresh before retrying");
      }
      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: `purchase.${targetStatus}`,
        entityType: "purchase_order",
        entityId: purchaseOrderId,
        before: { status: purchase.status, intakeStage: currentIntakeStage },
        after: { status: targetStatus, intakeStage: "approved", reason },
        requestId,
      });
      return { updated: true as const, status: targetStatus, intakeStage: "approved" as const };
    });
  }

  const d1 = db;
  const purchase = await purchaseForVendor(d1, vendorId, purchaseOrderId);
  const currentIntakeStage = hasGroup3Workflow
    ? (await d1.prepare(`SELECT intake_stage AS intakeStage FROM purchase_orders WHERE id = ? LIMIT 1`)
        .bind(purchaseOrderId).first<{ intakeStage: string }>())?.intakeStage ?? purchase.status
    : purchase.status;

  if (action === "submit") {
    if (purchase.status === PURCHASE_STATUS.DRAFT && currentIntakeStage === "submitted") {
      return { updated: false as const, unchanged: true as const, status: PURCHASE_STATUS.DRAFT, intakeStage: "submitted" as const };
    }
    if (purchase.status !== PURCHASE_STATUS.DRAFT || currentIntakeStage === "rejected") {
      throw new PurchaseTransitionError(`A ${currentIntakeStage.replaceAll("_", " ")} purchase cannot be submitted`);
    }
    if (hasGroup3Workflow) {
      const res = await d1.prepare(`UPDATE purchase_orders SET intake_stage = 'submitted',
          submitted_by_profile_id = ?, submitted_at = CURRENT_TIMESTAMP
          WHERE id = ? AND vendor_id = ? AND status = 'draft' AND intake_stage <> 'rejected'`)
        .bind(actorProfileId, purchaseOrderId, vendorId).run();
      if (!res.meta.changes) throw new PurchaseTransitionError("Purchase order changed. Refresh before retrying");
    }
    await appendAuditEvent({
      vendorId,
      actorProfileId,
      action: "purchase.submitted",
      entityType: "purchase_order",
      entityId: purchaseOrderId,
      before: { status: purchase.status, intakeStage: currentIntakeStage },
      after: { status: PURCHASE_STATUS.DRAFT, intakeStage: "submitted" },
      requestId,
    }, d1);
    return { updated: true as const, status: PURCHASE_STATUS.DRAFT, intakeStage: "submitted" as const };
  }

  if (action === "reject" || action === "cancel") {
    const pastAction = action === "reject" ? "rejected" : "cancelled";
    if (purchase.status === PURCHASE_STATUS.CANCELLED) {
      if (action === "reject" && currentIntakeStage === "rejected") {
        return { updated: false as const, unchanged: true as const, status: PURCHASE_STATUS.CANCELLED, intakeStage: "rejected" as const };
      }
      if (action === "cancel" && currentIntakeStage !== "rejected") {
        return { updated: false as const, unchanged: true as const, status: PURCHASE_STATUS.CANCELLED, intakeStage: "cancelled" as const };
      }
      throw new PurchaseTransitionError(`A ${currentIntakeStage.replaceAll("_", " ")} purchase cannot be ${pastAction}`);
    }
    if (!["draft", "approved"].includes(purchase.status)) {
      throw new PurchaseTransitionError(`A ${purchase.status.replaceAll("_", " ")} purchase cannot be ${pastAction}`);
    }
    if (reason.length < 5) throw new PurchaseTransitionError(`Enter a clear ${action === "reject" ? "rejection" : "cancellation"} reason`, 400);
    const result = hasGroup3Workflow && action === "reject"
      ? await d1.prepare(`UPDATE purchase_orders SET status = 'cancelled', intake_stage = 'rejected',
          rejected_by_profile_id = ?, rejected_at = CURRENT_TIMESTAMP, rejection_reason = ?,
          cancelled_by_profile_id = ?, cancelled_at = CURRENT_TIMESTAMP, cancellation_reason = ?
          WHERE id = ? AND vendor_id = ? AND status IN ('draft', 'approved')`)
        .bind(actorProfileId, reason, actorProfileId, reason, purchaseOrderId, vendorId).run()
      : await d1.prepare(`UPDATE purchase_orders SET status = 'cancelled',${hasGroup3Workflow ? " intake_stage = 'cancelled'," : ""}
          cancelled_by_profile_id = ?, cancelled_at = CURRENT_TIMESTAMP, cancellation_reason = ?
          WHERE id = ? AND vendor_id = ? AND status IN ('draft', 'approved')`)
        .bind(actorProfileId, reason, purchaseOrderId, vendorId).run();
    if (!result.meta.changes) throw new PurchaseTransitionError("Purchase order changed. Refresh before retrying");
    await appendAuditEvent({
      vendorId,
      actorProfileId,
      action: action === "reject" ? "purchase.rejected" : "purchase.cancelled",
      entityType: "purchase_order",
      entityId: purchaseOrderId,
      before: { status: purchase.status, intakeStage: currentIntakeStage },
      after: { status: PURCHASE_STATUS.CANCELLED, intakeStage: targetIntakeStage, reason },
      requestId,
    }, d1);
    return { updated: true as const, status: PURCHASE_STATUS.CANCELLED, intakeStage: targetIntakeStage };
  }

  if (purchase.status === targetStatus) return { updated: false as const, unchanged: true as const, status: targetStatus, intakeStage: "approved" as const };
  if (!nextPurchaseStatuses(purchase.status).includes(targetStatus) || currentIntakeStage === "rejected") {
    throw new PurchaseTransitionError(`A ${(currentIntakeStage || purchase.status).replaceAll("_", " ")} purchase cannot be approved`);
  }
  const result = await d1.prepare(`UPDATE purchase_orders SET status = 'approved',${hasGroup3Workflow ? " intake_stage = 'approved'," : ""}
      approved_by_profile_id = ?, approved_at = CURRENT_TIMESTAMP WHERE id = ? AND vendor_id = ? AND status = 'draft'`)
    .bind(actorProfileId, purchaseOrderId, vendorId).run();
  if (!result.meta.changes) throw new PurchaseTransitionError("Purchase order changed. Refresh before retrying");
  await appendAuditEvent({
    vendorId,
    actorProfileId,
    action: `purchase.${targetStatus}`,
    entityType: "purchase_order",
    entityId: purchaseOrderId,
    before: { status: purchase.status, intakeStage: currentIntakeStage },
    after: { status: targetStatus, intakeStage: "approved", reason },
    requestId,
  }, d1);
  return { updated: true as const, status: targetStatus, intakeStage: "approved" as const };
}

type ExistingReceiptRow = {
  id: number;
  receiptNumber: string;
  purchaseOrderId: number;
  requestFingerprint: string;
  status: string;
};

async function findExistingReceiptPg(
  db: DbClient | DbTransaction,
  vendorId: number,
  idempotencyKey: string,
): Promise<ExistingReceiptRow | null> {
  return db.queryOne<ExistingReceiptRow>(
    `
      SELECT
        receipt.id,
        receipt.receipt_number AS "receiptNumber",
        receipt.purchase_order_id AS "purchaseOrderId",
        receipt.request_fingerprint AS "requestFingerprint",
        purchase.status
      FROM purchase_receipts receipt
      JOIN purchase_orders purchase ON purchase.id = receipt.purchase_order_id
      WHERE receipt.vendor_id = $1 AND receipt.idempotency_key = $2
      LIMIT 1
    `,
    [vendorId, idempotencyKey],
  );
}

function validateAndComputeReceiptLines(
  itemRows: PurchaseItemRow[],
  lines: Map<number, { quantity: number; freeQuantity: number; batchNumber?: string; expiryDate?: string }>,
  receivedOn: string,
) {
  if (itemRows.length !== lines.size) {
    throw new PurchaseTransitionError("A selected purchase line was not found", 404);
  }
  for (const item of itemRows) {
    const receipt = lines.get(item.id)!;
    if (item.receivedQuantity + receipt.quantity > item.orderedQuantity
      || item.receivedFreeQuantity + receipt.freeQuantity > item.orderedFreeQuantity) {
      throw new PurchaseTransitionError(`${item.productName}: receipt exceeds the remaining ordered quantity`);
    }
    if (item.expiryDate <= receivedOn) {
      throw new PurchaseTransitionError(`${item.productName}: expired stock cannot be received`);
    }
    if (item.existingBatchId && hasConflictingPurchaseBatch(
      { expiryDate: item.existingBatchExpiryDate, manufacturingDate: item.existingBatchManufacturingDate },
      { expiryDate: item.expiryDate, manufacturingDate: item.manufacturingDate },
    )) {
      throw new PurchaseTransitionError(`${item.productName}: this batch has conflicting manufacturing or expiry dates`);
    }
    if (
      item.existingBatchId
      && Number(item.existingBatchQuantity ?? 0) > 0
      && item.existingBatchPurchasePricePaise !== null
      && Number(item.existingBatchPurchasePricePaise) !== item.purchasePricePaise
    ) {
      throw new PurchaseTransitionError(
        `${item.productName}: active batch ${item.batchNumber} already carries a different unit cost; enter a distinct batch or settle existing stock first`,
      );
    }
  }

  let totalReceiptTaxablePaise = 0;
  let totalReceiptTaxPaise = 0;
  const computedLines = itemRows.map((item) => {
    const receipt = lines.get(item.id)!;
    const totalQuantity = receipt.quantity + receipt.freeQuantity;
    const orderedTaxable = Number(item.lineTaxablePaise) > 0
      ? Number(item.lineTaxablePaise)
      : item.purchasePricePaise * item.orderedQuantity;
    const orderedTax = Number(item.lineTaxPaise) > 0 || item.gstPercent === 0
      ? Number(item.lineTaxPaise)
      : Number((BigInt(orderedTaxable) * BigInt(item.gstPercent) + BigInt(50)) / BigInt(100));
    const priorQty = item.receivedQuantity;
    const nextQty = priorQty + receipt.quantity;
    const lineTaxablePaise = receipt.quantity > 0
      ? cumulativeProRataAmount(orderedTaxable, nextQty, item.orderedQuantity)
        - cumulativeProRataAmount(orderedTaxable, priorQty, item.orderedQuantity)
      : 0;
    const lineTaxPaise = receipt.quantity > 0
      ? cumulativeProRataAmount(orderedTax, nextQty, item.orderedQuantity)
        - cumulativeProRataAmount(orderedTax, priorQty, item.orderedQuantity)
      : 0;
    const lineTotalPaise = lineTaxablePaise + lineTaxPaise;
    totalReceiptTaxablePaise += lineTaxablePaise;
    totalReceiptTaxPaise += lineTaxPaise;
    return { item, receipt, totalQuantity, lineTaxablePaise, lineTaxPaise, lineTotalPaise };
  });

  return { computedLines, totalReceiptTaxablePaise, totalReceiptTaxPaise };
}

function replayExistingReceipt(existingReceipt: ExistingReceiptRow, purchaseOrderId: number, receiptFingerprint: string) {
  if (existingReceipt.purchaseOrderId !== purchaseOrderId || existingReceipt.requestFingerprint !== receiptFingerprint) {
    throw new PurchaseTransitionError("This idempotency key was already used for a different goods receipt", 409);
  }
  return {
    received: true as const,
    replayed: true as const,
    receiptId: existingReceipt.id,
    receiptNumber: existingReceipt.receiptNumber,
    status: existingReceipt.status,
  };
}

async function receivePurchaseOrderPg(
  db: DbClient | DbTransaction,
  params: {
    vendorId: number;
    actorProfileId: number;
    purchaseOrderId: number;
    receivedOn: string;
    todayIst: string;
    notes: string;
    lines: Map<number, { quantity: number; freeQuantity: number; batchNumber?: string; expiryDate?: string }>;
    idempotencyKey: string;
    receiptFingerprint: string;
    requestId: string;
  },
) {
  const {
    vendorId,
    actorProfileId,
    purchaseOrderId,
    receivedOn,
    todayIst,
    notes,
    lines,
    idempotencyKey,
    receiptFingerprint,
    requestId,
  } = params;

  if (idempotencyKey) {
    const existing = await findExistingReceiptPg(db, vendorId, idempotencyKey);
    if (existing) {
      return replayExistingReceipt(existing, purchaseOrderId, receiptFingerprint);
    }
  }

  try {
    return await runInOptionalPgTransaction(db, async (tx) => {
      const purchase = await purchaseForVendorPg(tx, vendorId, purchaseOrderId);
      if (idempotencyKey) {
        const existingInTx = await findExistingReceiptPg(tx, vendorId, idempotencyKey);
        if (existingInTx) {
          return replayExistingReceipt(existingInTx, purchaseOrderId, receiptFingerprint);
        }
      }
      if (purchase.status !== PURCHASE_STATUS.APPROVED && purchase.status !== PURCHASE_STATUS.PARTIALLY_RECEIVED) {
        throw new PurchaseTransitionError("Only an approved or partially received purchase can receive stock");
      }
      if (receivedOn < purchase.invoiceDate) {
        throw new PurchaseTransitionError("Receipt date cannot be before the supplier invoice date", 400);
      }

      const hasPurchaseBranch = await hasTableColumn(tx, "purchase_orders", "branch_id");
      const hasInventoryBranchUnique = await hasTableColumn(tx, "pharmacy_inventory", "damaged_quantity");
      const hasPoPackColumn = await hasTableColumn(tx, "purchase_order_items", "received_pack_count");
      const hasReceiptPackColumn = await hasTableColumn(tx, "purchase_receipt_items", "received_pack_count");
      const hasGroup3Workflow = await hasTableColumn(tx, "purchase_orders", "intake_stage");
      const targetBranchId = hasPurchaseBranch
        ? Number((await tx.queryOne<{ branchId: number | null }>(`SELECT branch_id AS "branchId" FROM purchase_orders WHERE id = $1`, [purchaseOrderId]))?.branchId ?? 0) || await ensureVendorDefaultBranch(tx, vendorId)
        : await ensureVendorDefaultBranch(tx, vendorId);

      const itemIds = [...lines.keys()];
      const rawItems = await tx.query<PurchaseItemRow & { unitsPerPack?: number }>(
        `
          SELECT
            item.id,
            item.inventory_id AS "inventoryId",
            item.product_id AS "productId",
            product.name AS "productName",
            item.batch_number AS "batchNumber",
            item.expiry_date AS "expiryDate",
            item.manufacturing_date AS "manufacturingDate",
            item.dosage,
            item.quantity AS "orderedQuantity",
            item.free_quantity AS "orderedFreeQuantity",
            item.received_quantity AS "receivedQuantity",
            item.received_free_quantity AS "receivedFreeQuantity",
            item.purchase_price_paise AS "purchasePricePaise",
            item.sale_price_paise AS "salePricePaise",
            item.mrp_paise AS "mrpPaise",
            item.gst_percent AS "gstPercent",
            ${hasPoPackColumn ? "COALESCE(item.units_per_pack, 1)" : "1"} AS "unitsPerPack",
            COALESCE(item.taxable_paise, item.purchase_price_paise * item.quantity) AS "lineTaxablePaise",
            COALESCE(item.tax_paise, 0) AS "lineTaxPaise",
            NULL::bigint AS "existingBatchId",
            NULL::text AS "existingBatchExpiryDate",
            NULL::text AS "existingBatchManufacturingDate",
            NULL::integer AS "existingBatchQuantity",
            NULL::bigint AS "existingBatchPurchasePricePaise"
          FROM purchase_order_items item
          JOIN purchase_orders purchase ON purchase.id = item.purchase_order_id
          JOIN products product ON product.id = item.product_id
          WHERE item.purchase_order_id = $1
            AND purchase.vendor_id = $2
            AND item.id = ANY($3::bigint[])
          ORDER BY item.id
          FOR UPDATE OF item
        `,
        [purchaseOrderId, vendorId, itemIds],
      );

      if (rawItems.rows.length > 0) {
        const productIds = [...new Set(rawItems.rows.map((r) => r.productId))];
        const lockedBatches = await tx.query<{
          id: number;
          productId: number;
          batchNumber: string;
          expiryDate: string | null;
          manufacturingDate: string | null;
          quantity: number;
          purchasePricePaise: number;
        }>(
          hasInventoryBranchUnique
            ? `
                SELECT
                  id,
                  product_id AS "productId",
                  batch_number AS "batchNumber",
                  expiry_date AS "expiryDate",
                  manufacturing_date AS "manufacturingDate",
                  quantity,
                  purchase_price_paise AS "purchasePricePaise"
                FROM pharmacy_inventory
                WHERE vendor_id = $1 AND product_id = ANY($2::bigint[])
                  AND branch_id = $3
                ORDER BY id
                FOR UPDATE
              `
            : `
                SELECT
                  id,
                  product_id AS "productId",
                  batch_number AS "batchNumber",
                  expiry_date AS "expiryDate",
                  manufacturing_date AS "manufacturingDate",
                  quantity,
                  purchase_price_paise AS "purchasePricePaise"
                FROM pharmacy_inventory
                WHERE vendor_id = $1 AND product_id = ANY($2::bigint[])
                ORDER BY id
                FOR UPDATE
              `,
          hasInventoryBranchUnique ? [vendorId, productIds, targetBranchId] : [vendorId, productIds],
        );
        const batchMap = new Map(lockedBatches.rows.map((b) => [`${b.productId}:${b.batchNumber}`, b]));
        for (const item of rawItems.rows) {
          const rec = lines.get(item.id);
          const nextBatch = rec?.batchNumber ? rec.batchNumber : item.batchNumber;
          const nextExpiry = rec?.expiryDate ? rec.expiryDate : item.expiryDate;
          if (rec && (nextBatch !== item.batchNumber || nextExpiry !== item.expiryDate)) {
            if (item.receivedQuantity > 0 || item.receivedFreeQuantity > 0 || item.inventoryId !== null) {
              throw new PurchaseTransitionError(
                `${item.productName}: batch and expiry cannot be modified after stock has already been received`,
                409,
              );
            }
            if (nextExpiry <= purchase.invoiceDate) {
              throw new PurchaseTransitionError(`${item.productName}: expiry date must be after the supplier invoice date`, 400);
            }
            await tx.execute(
              `UPDATE purchase_order_items SET batch_number = $1, expiry_date = $2::date WHERE id = $3 AND received_quantity = 0 AND received_free_quantity = 0`,
              [nextBatch, nextExpiry, item.id],
            );
            item.batchNumber = nextBatch;
            item.expiryDate = nextExpiry;
          }
          const existing = batchMap.get(`${item.productId}:${item.batchNumber}`);
          if (existing) {
            item.existingBatchId = existing.id;
            item.existingBatchExpiryDate = existing.expiryDate;
            item.existingBatchManufacturingDate = existing.manufacturingDate;
            item.existingBatchQuantity = existing.quantity;
            item.existingBatchPurchasePricePaise = existing.purchasePricePaise;
          } else {
            const overrideExisting = nextBatch ? await tx.queryOne<{
              id: number;
              expiryDate: string | null;
              manufacturingDate: string | null;
              quantity: number;
              purchasePricePaise: number;
            }>(
              hasInventoryBranchUnique
                ? `SELECT id, expiry_date AS "expiryDate", manufacturing_date AS "manufacturingDate", quantity, purchase_price_paise AS "purchasePricePaise"
                   FROM pharmacy_inventory WHERE vendor_id = $1 AND branch_id = $2 AND product_id = $3 AND batch_number = $4 LIMIT 1 FOR UPDATE`
                : `SELECT id, expiry_date AS "expiryDate", manufacturing_date AS "manufacturingDate", quantity, purchase_price_paise AS "purchasePricePaise"
                   FROM pharmacy_inventory WHERE vendor_id = $1 AND product_id = $2 AND batch_number = $3 LIMIT 1 FOR UPDATE`,
              hasInventoryBranchUnique ? [vendorId, targetBranchId, item.productId, nextBatch] : [vendorId, item.productId, nextBatch],
            ) : null;
            if (overrideExisting) {
              item.existingBatchId = overrideExisting.id;
              item.existingBatchExpiryDate = overrideExisting.expiryDate;
              item.existingBatchManufacturingDate = overrideExisting.manufacturingDate;
              item.existingBatchQuantity = overrideExisting.quantity;
              item.existingBatchPurchasePricePaise = overrideExisting.purchasePricePaise;
            }
          }
        }
      }

      const { computedLines, totalReceiptTaxablePaise, totalReceiptTaxPaise } =
        validateAndComputeReceiptLines(rawItems.rows, lines, receivedOn);

      let accountingMode: Awaited<ReturnType<typeof resolveVendorAccountingMode>>;
      let taxContext: ReturnType<typeof resolveProcurementTaxContext>;
      try {
        accountingMode = await resolveVendorAccountingMode(tx, vendorId, receivedOn);
        taxContext = resolveProcurementTaxContext({
          supplierGstin: purchase.supplierGstin || purchase.supplierMasterGstNumber,
          vendorGstin: purchase.vendorGstNumber,
          placeOfSupplyStateCode: purchase.placeOfSupplyStateCode,
          supplyType: purchase.supplyType,
          taxPaise: totalReceiptTaxPaise,
          requireForGl: accountingMode.mode === "gl",
        });
      } catch (error) {
        if (error instanceof GlDomainError) {
          throw new PurchaseTransitionError(error.message, error.status);
        }
        throw error;
      }

      if (accountingMode.mode === "gl") {
        throw new PurchaseTransitionError(
          "PostgreSQL GL goods receipt posting is deferred while gl_enabled=0",
          409,
        );
      }

      let receiptCgstPaise = 0;
      let receiptSgstPaise = 0;
      let receiptIgstPaise = 0;
      const lineWithSplits = computedLines.map((entry) => {
        const gstSplit = splitTaxPaiseBySupplyType(entry.lineTaxPaise, taxContext.supplyType);
        receiptCgstPaise += gstSplit.cgstPaise;
        receiptSgstPaise += gstSplit.sgstPaise;
        receiptIgstPaise += gstSplit.igstPaise;
        return { ...entry, ...gstSplit };
      });
      const totalReceiptPayablePaise = totalReceiptTaxablePaise + totalReceiptTaxPaise;
      const receiptNumber = `GRN-${todayIst.replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;

      const insertedReceipt = await tx.queryOne<{ id: number }>(
        `
          INSERT INTO purchase_receipts (
            receipt_number, vendor_id, branch_id, purchase_order_id, source_document_id, received_on, notes,
            idempotency_key, request_fingerprint, supplier_gstin, place_of_supply_state_code, supply_type,
            subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise, received_by_profile_id
          )
          SELECT $1, $2, COALESCE(po.branch_id, (SELECT id FROM vendor_branches vb WHERE vb.vendor_id = $2 AND vb.is_default = TRUE LIMIT 1)),
            $3, po.source_document_id, $4::date, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
          FROM purchase_orders po WHERE po.id = $3
          RETURNING id
        `,
        [
          receiptNumber, vendorId, purchaseOrderId, receivedOn, notes,
          idempotencyKey, receiptFingerprint, taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
          totalReceiptTaxablePaise, receiptCgstPaise, receiptSgstPaise, receiptIgstPaise, totalReceiptTaxPaise,
          totalReceiptPayablePaise, actorProfileId,
        ],
      );
      if (!insertedReceipt) {
        throw new Error("Goods receipt could not be inserted");
      }
      const receiptId = insertedReceipt.id;

      for (const { item, receipt, totalQuantity, lineTaxablePaise, cgstPaise, sgstPaise, igstPaise, lineTaxPaise, lineTotalPaise } of lineWithSplits) {
        const upsertedInv = await tx.queryOne<{ id: number; quantity: number; reservedQuantity: number; branchId: number | null; batchNumber: string }>(
          hasInventoryBranchUnique
            ? `
                INSERT INTO pharmacy_inventory (
                  vendor_id, branch_id, product_id, batch_number, expiry_date, manufacturing_date,
                  dosage, purchase_price_paise, sale_price_paise, mrp_paise,
                  quantity, free_quantity, gst_percent, quarantine_status, active
                )
                VALUES (
                  $1, $13, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11, $12, 'available', TRUE
                )
                ON CONFLICT (vendor_id, branch_id, product_id, batch_number) DO UPDATE SET
                  quantity = pharmacy_inventory.quantity + EXCLUDED.quantity,
                  free_quantity = pharmacy_inventory.free_quantity + EXCLUDED.free_quantity,
                  manufacturing_date = COALESCE(pharmacy_inventory.manufacturing_date, EXCLUDED.manufacturing_date),
                  purchase_price_paise = EXCLUDED.purchase_price_paise,
                  sale_price_paise = EXCLUDED.sale_price_paise,
                  mrp_paise = EXCLUDED.mrp_paise,
                  gst_percent = EXCLUDED.gst_percent,
                  updated_at = CURRENT_TIMESTAMP
                WHERE pharmacy_inventory.expiry_date IS NOT DISTINCT FROM EXCLUDED.expiry_date
                  AND (pharmacy_inventory.manufacturing_date IS NULL OR EXCLUDED.manufacturing_date IS NULL
                    OR pharmacy_inventory.manufacturing_date = EXCLUDED.manufacturing_date)
                  AND (pharmacy_inventory.quantity = 0 OR pharmacy_inventory.purchase_price_paise = EXCLUDED.purchase_price_paise)
                RETURNING id, quantity, reserved_quantity AS "reservedQuantity", branch_id AS "branchId", batch_number AS "batchNumber"
              `
            : `
                INSERT INTO pharmacy_inventory (
                  vendor_id, branch_id, product_id, batch_number, expiry_date, manufacturing_date,
                  dosage, purchase_price_paise, sale_price_paise, mrp_paise,
                  quantity, free_quantity, gst_percent, quarantine_status, active
                )
                VALUES (
                  $1, $13, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11, $12, 'available', TRUE
                )
                ON CONFLICT (vendor_id, product_id, batch_number) DO UPDATE SET
                  branch_id = COALESCE(pharmacy_inventory.branch_id, EXCLUDED.branch_id),
                  quantity = pharmacy_inventory.quantity + EXCLUDED.quantity,
                  free_quantity = pharmacy_inventory.free_quantity + EXCLUDED.free_quantity,
                  manufacturing_date = COALESCE(pharmacy_inventory.manufacturing_date, EXCLUDED.manufacturing_date),
                  purchase_price_paise = EXCLUDED.purchase_price_paise,
                  sale_price_paise = EXCLUDED.sale_price_paise,
                  mrp_paise = EXCLUDED.mrp_paise,
                  gst_percent = EXCLUDED.gst_percent,
                  updated_at = CURRENT_TIMESTAMP
                WHERE pharmacy_inventory.expiry_date IS NOT DISTINCT FROM EXCLUDED.expiry_date
                  AND (pharmacy_inventory.manufacturing_date IS NULL OR EXCLUDED.manufacturing_date IS NULL
                    OR pharmacy_inventory.manufacturing_date = EXCLUDED.manufacturing_date)
                  AND (pharmacy_inventory.quantity = 0 OR pharmacy_inventory.purchase_price_paise = EXCLUDED.purchase_price_paise)
                RETURNING id, quantity, reserved_quantity AS "reservedQuantity", branch_id AS "branchId", batch_number AS "batchNumber"
              `,
          [
            vendorId, item.productId, item.batchNumber, item.expiryDate, item.manufacturingDate,
            item.dosage, item.purchasePricePaise, item.salePricePaise, item.mrpPaise,
            totalQuantity, receipt.freeQuantity, item.gstPercent, targetBranchId,
          ],
        );
        if (!upsertedInv) {
          throw new PurchaseTransitionError("A purchase line changed while the receipt was being saved", 409);
        }

        const unitsPerPack = Math.max(1, Number((item as { unitsPerPack?: number }).unitsPerPack ?? 1));
        const receivedPackInc = hasPoPackColumn
          ? Math.floor((item.receivedQuantity + receipt.quantity) / unitsPerPack) - Math.floor(item.receivedQuantity / unitsPerPack)
          : 0;
        const itemUpdate = await tx.execute(
          hasPoPackColumn
            ? `
                UPDATE purchase_order_items
                SET inventory_id = $1,
                    received_quantity = received_quantity + $2,
                    received_free_quantity = received_free_quantity + $3,
                    received_pack_count = FLOOR((received_quantity + $2) / $6)
                WHERE id = $4
                  AND purchase_order_id = $5
                  AND received_quantity + $2 <= quantity
                  AND received_free_quantity + $3 <= free_quantity
              `
            : `
                UPDATE purchase_order_items
                SET inventory_id = $1,
                    received_quantity = received_quantity + $2,
                    received_free_quantity = received_free_quantity + $3
                WHERE id = $4
                  AND purchase_order_id = $5
                  AND received_quantity + $2 <= quantity
                  AND received_free_quantity + $3 <= free_quantity
              `,
          hasPoPackColumn
            ? [upsertedInv.id, receipt.quantity, receipt.freeQuantity, item.id, purchaseOrderId, unitsPerPack]
            : [upsertedInv.id, receipt.quantity, receipt.freeQuantity, item.id, purchaseOrderId],
        );
        if (itemUpdate.rowCount !== 1) {
          throw new PurchaseTransitionError("Purchase quantities changed. Refresh before receiving again", 409);
        }

        await tx.execute(
          hasReceiptPackColumn
            ? `
                INSERT INTO purchase_receipt_items (
                  purchase_receipt_id, purchase_order_item_id, inventory_id, quantity, free_quantity,
                  received_pack_count, units_per_pack,
                  purchase_price_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise
                )
                VALUES ($1, $2, $3, $4, $5, $14, $15, $6, $7, $8, $9, $10, $11, $12, $13)
              `
            : `
                INSERT INTO purchase_receipt_items (
                  purchase_receipt_id, purchase_order_item_id, inventory_id, quantity, free_quantity,
                  purchase_price_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
              `,
          hasReceiptPackColumn
            ? [
                receiptId, item.id, upsertedInv.id, receipt.quantity, receipt.freeQuantity,
                item.purchasePricePaise, item.gstPercent, lineTaxablePaise, cgstPaise, sgstPaise, igstPaise,
                lineTaxPaise, lineTotalPaise, receivedPackInc, Number((item as { unitsPerPack?: number }).unitsPerPack ?? 1),
              ]
            : [
                receiptId, item.id, upsertedInv.id, receipt.quantity, receipt.freeQuantity,
                item.purchasePricePaise, item.gstPercent, lineTaxablePaise, cgstPaise, sgstPaise, igstPaise,
                lineTaxPaise, lineTotalPaise,
              ],
        );

        await insertStockLedgerFromInventoryPg(tx, {
          vendorId,
          inventoryId: upsertedInv.id,
          branchId: upsertedInv.branchId,
          productId: item.productId,
          batchNumber: upsertedInv.batchNumber,
          movementType: "purchase_received",
          physicalDelta: totalQuantity,
          reservedDelta: 0,
          physicalAfter: upsertedInv.quantity,
          reservedAfter: upsertedInv.reservedQuantity,
          referenceType: "purchase_receipt",
          referenceId: receiptId,
          reason: `Goods receipt for ${purchase.purchaseNumber}`,
          actorProfileId,
        });
      }

      const updatedPurchase = await tx.queryOne<{ status: string }>(
        `
          UPDATE purchase_orders
          SET status = CASE
              WHEN NOT EXISTS (
                SELECT 1 FROM purchase_order_items item
                WHERE item.purchase_order_id = purchase_orders.id
                  AND (item.received_quantity < item.quantity OR item.received_free_quantity < item.free_quantity)
              )
              THEN 'received' ELSE 'partially_received'
            END,${hasGroup3Workflow ? `
            intake_stage = CASE
              WHEN NOT EXISTS (
                SELECT 1 FROM purchase_order_items item
                WHERE item.purchase_order_id = purchase_orders.id
                  AND (item.received_quantity < item.quantity OR item.received_free_quantity < item.free_quantity)
              )
              THEN 'received' ELSE 'partially_received'
            END,` : ""}
            posted_at = CASE
              WHEN NOT EXISTS (
                SELECT 1 FROM purchase_order_items item
                WHERE item.purchase_order_id = purchase_orders.id
                  AND (item.received_quantity < item.quantity OR item.received_free_quantity < item.free_quantity)
              )
              THEN CURRENT_TIMESTAMP ELSE posted_at
            END
          WHERE id = $1 AND vendor_id = $2 AND status IN ('approved', 'partially_received')
          RETURNING status
        `,
        [purchaseOrderId, vendorId],
      );
      if (!updatedPurchase) {
        throw new Error("Goods receipt could not update purchase order status");
      }

      if (totalReceiptTaxablePaise > 0) {
        await tx.execute(
          `
            INSERT INTO ledger_entries (
              vendor_id, account_code, entry_date, description,
              debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
            )
            VALUES ($1, 'PURCHASES', $2::date, $3, $4, 0, 'purchase_receipt', $5, $6)
          `,
          [
            vendorId, receivedOn, `Goods receipt ${receiptNumber} · ${purchase.supplierName}`,
            totalReceiptTaxablePaise, receiptId, actorProfileId,
          ],
        );
      }
      if (totalReceiptTaxPaise > 0) {
        await tx.execute(
          `
            INSERT INTO ledger_entries (
              vendor_id, account_code, entry_date, description,
              debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
            )
            VALUES ($1, 'GST_INPUT', $2::date, $3, $4, 0, 'purchase_receipt', $5, $6)
          `,
          [
            vendorId, receivedOn, `Input GST for goods receipt ${receiptNumber} · ${purchase.supplierName}`,
            totalReceiptTaxPaise, receiptId, actorProfileId,
          ],
        );
      }
      if (totalReceiptPayablePaise > 0) {
        await tx.execute(
          `
            INSERT INTO ledger_entries (
              vendor_id, account_code, entry_date, description,
              debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
            )
            VALUES ($1, 'ACCOUNTS_PAYABLE', $2::date, $3, 0, $4, 'purchase_receipt', $5, $6)
          `,
          [
            vendorId, receivedOn, `Payable for goods receipt ${receiptNumber} · ${purchase.supplierName}`,
            totalReceiptPayablePaise, receiptId, actorProfileId,
          ],
        );
      }

      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: "purchase.receipt.completed",
        entityType: "purchase_receipt",
        entityId: receiptId,
        before: { purchaseStatus: purchase.status },
        after: {
          purchaseOrderId,
          purchaseStatus: updatedPurchase.status,
          receiptNumber,
          receivedOn,
          notes,
          accountingMode: accountingMode.mode,
          taxablePaise: totalReceiptTaxablePaise,
          cgstPaise: receiptCgstPaise,
          sgstPaise: receiptSgstPaise,
          igstPaise: receiptIgstPaise,
          taxPaise: totalReceiptTaxPaise,
          totalPaise: totalReceiptPayablePaise,
          items: [...lines].map(([purchaseOrderItemId, quantities]) => ({ purchaseOrderItemId, ...quantities })),
        },
        requestId,
      });

      return {
        received: true as const,
        replayed: false as const,
        receiptId,
        receiptNumber,
        status: updatedPurchase.status,
      };
    });
  } catch (error) {
    if (error instanceof PurchaseTransitionError) throw error;
    if (idempotencyKey && isUniqueConstraintError(error) && !isPgTransaction(db)) {
      const raced = await findExistingReceiptPg(db, vendorId, idempotencyKey).catch(() => null);
      if (raced) {
        return replayExistingReceipt(raced, purchaseOrderId, receiptFingerprint);
      }
    }
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (/purchase receipt (quantity|scope)|purchase receipt item scope|purchase_receipt_items\.inventory_id|chk_purchase_order_items_received_bounds/i.test(message)) {
      throw new PurchaseTransitionError("Purchase quantities changed. Refresh before receiving again");
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new PurchaseTransitionError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }
}

export async function receivePurchaseOrder(input: PurchaseReceiptInput) {
  const { db, vendorId, actorProfileId, purchaseOrderId, requestId = "" } = input;
  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) throw new PurchaseTransitionError("Purchase order is invalid", 400);
  const receivedOn = isoDate(input.receivedOn, "Receipt date");
  const todayIst = istDateString();
  if (receivedOn > todayIst) throw new PurchaseTransitionError("Receipt date cannot be in the future", 400);
  const idempotencyKey = String(input.idempotencyKey ?? "").trim().slice(0, 128);
  const notes = (input.notes ?? "").trim().slice(0, 300);

  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 30) {
    throw new PurchaseTransitionError("Choose between 1 and 30 purchase lines to receive", 400);
  }
  const lines = new Map<number, { quantity: number; freeQuantity: number; batchNumber?: string; expiryDate?: string }>();
  for (const raw of input.items) {
    const purchaseOrderItemId = Number(raw.purchaseOrderItemId);
    const quantity = Number(raw.quantity);
    const freeQuantity = Number(raw.freeQuantity ?? 0);
    if (!Number.isInteger(purchaseOrderItemId) || purchaseOrderItemId < 1
      || !Number.isInteger(quantity) || quantity < 0
      || !Number.isInteger(freeQuantity) || freeQuantity < 0
      || quantity + freeQuantity < 1) {
      throw new PurchaseTransitionError("Receipt quantities are invalid", 400);
    }
    if (lines.has(purchaseOrderItemId)) throw new PurchaseTransitionError("A purchase line appears twice in the receipt", 400);
    const batchNumber = raw.batchNumber !== undefined ? String(raw.batchNumber).trim().toUpperCase().slice(0, 80) : undefined;
    if (batchNumber !== undefined && !batchNumber) {
      throw new PurchaseTransitionError("Batch number cannot be blank", 400);
    }
    const expiryDate = raw.expiryDate !== undefined && String(raw.expiryDate).trim() !== ""
      ? isoDate(String(raw.expiryDate), "Expiry date")
      : undefined;
    lines.set(purchaseOrderItemId, { quantity, freeQuantity, batchNumber, expiryDate });
  }

  const receiptFingerprint = idempotencyKey
    ? await buildRequestFingerprint({
        purchaseOrderId,
        receivedOn,
        notes,
        items: [...lines.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([purchaseOrderItemId, q]) => ({
            purchaseOrderItemId,
            quantity: q.quantity,
            freeQuantity: q.freeQuantity,
            ...(q.batchNumber ? { batchNumber: q.batchNumber } : {}),
            ...(q.expiryDate ? { expiryDate: q.expiryDate } : {}),
          })),
      })
    : "";

  if (isPgPurchaseDb(db)) {
    return receivePurchaseOrderPg(db, {
      vendorId,
      actorProfileId,
      purchaseOrderId,
      receivedOn,
      todayIst,
      notes,
      lines,
      idempotencyKey,
      receiptFingerprint,
      requestId,
    });
  }

  const d1 = db;
  if (idempotencyKey) {
    const existingReceipt = await d1.prepare(`
      SELECT receipt.id, receipt.receipt_number AS receiptNumber,
        receipt.purchase_order_id AS purchaseOrderId,
        receipt.request_fingerprint AS requestFingerprint,
        purchase.status
      FROM purchase_receipts receipt
      JOIN purchase_orders purchase ON purchase.id = receipt.purchase_order_id
      WHERE receipt.vendor_id = ? AND receipt.idempotency_key = ?
      LIMIT 1
    `).bind(vendorId, idempotencyKey).first<{
      id: number;
      receiptNumber: string;
      purchaseOrderId: number;
      requestFingerprint: string;
      status: string;
    }>();
    if (existingReceipt) {
      if (existingReceipt.purchaseOrderId !== purchaseOrderId || existingReceipt.requestFingerprint !== receiptFingerprint) {
        throw new PurchaseTransitionError("This idempotency key was already used for a different goods receipt", 409);
      }
      return {
        received: true as const,
        replayed: true as const,
        receiptId: existingReceipt.id,
        receiptNumber: existingReceipt.receiptNumber,
        status: existingReceipt.status,
      };
    }
  }

  const purchase = await purchaseForVendor(db, vendorId, purchaseOrderId);
  if (purchase.status !== PURCHASE_STATUS.APPROVED && purchase.status !== PURCHASE_STATUS.PARTIALLY_RECEIVED) {
    throw new PurchaseTransitionError("Only an approved or partially received purchase can receive stock");
  }
  if (receivedOn < purchase.invoiceDate) throw new PurchaseTransitionError("Receipt date cannot be before the supplier invoice date", 400);

  const [hasReceiptBranch, hasInventoryBranch, hasOrderBranch, hasBranchBatchUidx, hasPoPackCol, hasReceiptPackCol, hasGroup3Workflow, ledgerCaps] = await Promise.all([
    hasTableColumn(db, "purchase_receipts", "branch_id"),
    hasTableColumn(db, "pharmacy_inventory", "branch_id"),
    hasTableColumn(db, "purchase_orders", "branch_id"),
    hasTableColumn(db, "pharmacy_inventory", "damaged_quantity"),
    hasTableColumn(db, "purchase_order_items", "received_pack_count"),
    hasTableColumn(db, "purchase_receipt_items", "received_pack_count"),
    hasTableColumn(db, "purchase_orders", "intake_stage"),
    detectStockLedgerCapabilities(db),
  ]);
  const targetBranchIdD1 = hasInventoryBranch
    ? (hasOrderBranch
        ? Number((await db.prepare(`SELECT branch_id AS branchId FROM purchase_orders WHERE id = ?`).bind(purchaseOrderId).first<{ branchId: number | null }>())?.branchId ?? 0)
        : 0) || await ensureVendorDefaultBranch(db, vendorId)
    : null;

  const placeholders = [...lines].map(() => "?").join(",");
  const existingInvJoinCondition = hasInventoryBranch && hasBranchBatchUidx && targetBranchIdD1
    ? `ON existing_inventory.vendor_id = purchase.vendor_id
      AND existing_inventory.branch_id = ${targetBranchIdD1}
      AND existing_inventory.product_id = item.product_id
      AND existing_inventory.batch_number = item.batch_number`
    : `ON existing_inventory.vendor_id = purchase.vendor_id
      AND existing_inventory.product_id = item.product_id
      AND existing_inventory.batch_number = item.batch_number`;
  const itemResult = await db.prepare(`
    SELECT item.id, item.inventory_id AS inventoryId, item.product_id AS productId,
      product.name AS productName, item.batch_number AS batchNumber,
      item.expiry_date AS expiryDate, item.manufacturing_date AS manufacturingDate,
      item.dosage, item.quantity AS orderedQuantity,
      item.free_quantity AS orderedFreeQuantity,
      item.received_quantity AS receivedQuantity,
      item.received_free_quantity AS receivedFreeQuantity,
      item.purchase_price_paise AS purchasePricePaise,
      item.sale_price_paise AS salePricePaise, item.mrp_paise AS mrpPaise,
      item.gst_percent AS gstPercent,
      ${hasPoPackCol ? "COALESCE(item.units_per_pack, 1)" : "1"} AS unitsPerPack,
      COALESCE(item.taxable_paise, item.purchase_price_paise * item.quantity) AS lineTaxablePaise,
      COALESCE(item.tax_paise, 0) AS lineTaxPaise,
      existing_inventory.id AS existingBatchId,
      existing_inventory.expiry_date AS existingBatchExpiryDate,
      existing_inventory.manufacturing_date AS existingBatchManufacturingDate,
      existing_inventory.quantity AS existingBatchQuantity,
      existing_inventory.purchase_price_paise AS existingBatchPurchasePricePaise
    FROM purchase_order_items item
    JOIN purchase_orders purchase ON purchase.id = item.purchase_order_id
    JOIN products product ON product.id = item.product_id
    LEFT JOIN pharmacy_inventory existing_inventory
      ${existingInvJoinCondition}
    WHERE item.purchase_order_id = ? AND purchase.vendor_id = ?
      AND item.id IN (${placeholders})
    ORDER BY item.id
  `).bind(purchaseOrderId, vendorId, ...lines.keys()).all<PurchaseItemRow & { unitsPerPack?: number }>();
  if (itemResult.results.length !== lines.size) throw new PurchaseTransitionError("A selected purchase line was not found", 404);
  const preReceiptItemOverrides: Array<{ id: number; batchNumber: string; expiryDate: string }> = [];
  for (const item of itemResult.results) {
    const receipt = lines.get(item.id)!;
    const nextBatch = receipt.batchNumber ?? item.batchNumber;
    const nextExpiry = receipt.expiryDate ?? item.expiryDate;
    if (nextBatch !== item.batchNumber || nextExpiry !== item.expiryDate) {
      if (item.receivedQuantity > 0 || item.receivedFreeQuantity > 0 || item.inventoryId !== null) {
        throw new PurchaseTransitionError(
          `${item.productName}: batch and expiry cannot be modified after stock has already been received`,
          409,
        );
      }
      if (nextExpiry <= purchase.invoiceDate) {
        throw new PurchaseTransitionError(`${item.productName}: expiry date must be after the supplier invoice date`, 400);
      }
      if (nextBatch !== item.batchNumber) {
        const overrideInv = await (
          hasInventoryBranch && hasBranchBatchUidx && targetBranchIdD1
            ? db.prepare(`SELECT id, expiry_date AS expiryDate, manufacturing_date AS manufacturingDate, quantity, purchase_price_paise AS purchasePricePaise
                FROM pharmacy_inventory WHERE vendor_id = ? AND branch_id = ? AND product_id = ? AND batch_number = ? LIMIT 1`)
              .bind(vendorId, targetBranchIdD1, item.productId, nextBatch)
            : db.prepare(`SELECT id, expiry_date AS expiryDate, manufacturing_date AS manufacturingDate, quantity, purchase_price_paise AS purchasePricePaise
                FROM pharmacy_inventory WHERE vendor_id = ? AND product_id = ? AND batch_number = ? LIMIT 1`)
              .bind(vendorId, item.productId, nextBatch)
        ).first<{
          id: number;
          expiryDate: string | null;
          manufacturingDate: string | null;
          quantity: number;
          purchasePricePaise: number;
        }>();
        item.existingBatchId = overrideInv?.id ?? null;
        item.existingBatchExpiryDate = overrideInv?.expiryDate ?? null;
        item.existingBatchManufacturingDate = overrideInv?.manufacturingDate ?? null;
        item.existingBatchQuantity = overrideInv?.quantity ?? null;
        item.existingBatchPurchasePricePaise = overrideInv?.purchasePricePaise ?? null;
      }
      item.batchNumber = nextBatch;
      item.expiryDate = nextExpiry;
      preReceiptItemOverrides.push({ id: item.id, batchNumber: nextBatch, expiryDate: nextExpiry });
    }
    if (item.receivedQuantity + receipt.quantity > item.orderedQuantity
      || item.receivedFreeQuantity + receipt.freeQuantity > item.orderedFreeQuantity) {
      throw new PurchaseTransitionError(`${item.productName}: receipt exceeds the remaining ordered quantity`);
    }
    if (item.expiryDate <= receivedOn) throw new PurchaseTransitionError(`${item.productName}: expired stock cannot be received`);
    if (item.existingBatchId && hasConflictingPurchaseBatch(
      { expiryDate: item.existingBatchExpiryDate, manufacturingDate: item.existingBatchManufacturingDate },
      { expiryDate: item.expiryDate, manufacturingDate: item.manufacturingDate },
    )) {
      throw new PurchaseTransitionError(`${item.productName}: this batch has conflicting manufacturing or expiry dates`);
    }
    if (
      item.existingBatchId
      && Number(item.existingBatchQuantity ?? 0) > 0
      && item.existingBatchPurchasePricePaise !== null
      && Number(item.existingBatchPurchasePricePaise) !== item.purchasePricePaise
    ) {
      throw new PurchaseTransitionError(
        `${item.productName}: active batch ${item.batchNumber} already carries a different unit cost; enter a distinct batch or settle existing stock first`,
      );
    }
  }

  const receiptId = await allocateEntityId(db, "purchase_receipts");
  const receiptNumber = `GRN-${todayIst.replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  const guardedConditions: string[] = [];
  const guardedBindings: Array<number> = [];
  for (const item of itemResult.results) {
    const receipt = lines.get(item.id)!;
    guardedConditions.push("(item.id = ? AND item.received_quantity + ? <= item.quantity AND item.received_free_quantity + ? <= item.free_quantity)");
    guardedBindings.push(item.id, receipt.quantity, receipt.freeQuantity);
  }
  const preflightResult = await db.prepare(`
    SELECT COUNT(*) AS selectedCount
    FROM purchase_order_items item JOIN purchase_orders purchase ON purchase.id = item.purchase_order_id
    WHERE item.purchase_order_id = ? AND purchase.vendor_id = ?
      AND purchase.status IN ('approved', 'partially_received')
      AND (${guardedConditions.join(" OR ")})
  `).bind(purchaseOrderId, vendorId, ...guardedBindings).first<{ selectedCount: number }>();
  if (!preflightResult || Number(preflightResult.selectedCount) !== lines.size) {
    throw new PurchaseTransitionError("Purchase quantities changed. Refresh before receiving again");
  }

  let totalReceiptTaxablePaise = 0;
  let totalReceiptTaxPaise = 0;
  const computedLines = itemResult.results.map((item) => {
    const receipt = lines.get(item.id)!;
    const totalQuantity = receipt.quantity + receipt.freeQuantity;
    const orderedTaxable = Number(item.lineTaxablePaise) > 0
      ? Number(item.lineTaxablePaise)
      : item.purchasePricePaise * item.orderedQuantity;
    const orderedTax = Number(item.lineTaxPaise) > 0 || item.gstPercent === 0
      ? Number(item.lineTaxPaise)
      : Number((BigInt(orderedTaxable) * BigInt(item.gstPercent) + BigInt(50)) / BigInt(100));
    const priorQty = item.receivedQuantity;
    const nextQty = priorQty + receipt.quantity;
    const lineTaxablePaise = receipt.quantity > 0
      ? cumulativeProRataAmount(orderedTaxable, nextQty, item.orderedQuantity)
        - cumulativeProRataAmount(orderedTaxable, priorQty, item.orderedQuantity)
      : 0;
    const lineTaxPaise = receipt.quantity > 0
      ? cumulativeProRataAmount(orderedTax, nextQty, item.orderedQuantity)
        - cumulativeProRataAmount(orderedTax, priorQty, item.orderedQuantity)
      : 0;
    const lineTotalPaise = lineTaxablePaise + lineTaxPaise;
    totalReceiptTaxablePaise += lineTaxablePaise;
    totalReceiptTaxPaise += lineTaxPaise;
    return { item, receipt, totalQuantity, lineTaxablePaise, lineTaxPaise, lineTotalPaise };
  });

  let accountingMode: Awaited<ReturnType<typeof resolveVendorAccountingMode>>;
  let taxContext: ReturnType<typeof resolveProcurementTaxContext>;
  try {
    accountingMode = await resolveVendorAccountingMode(db, vendorId, receivedOn);
    taxContext = resolveProcurementTaxContext({
      supplierGstin: purchase.supplierGstin || purchase.supplierMasterGstNumber,
      vendorGstin: purchase.vendorGstNumber,
      placeOfSupplyStateCode: purchase.placeOfSupplyStateCode,
      supplyType: purchase.supplyType,
      taxPaise: totalReceiptTaxPaise,
      requireForGl: accountingMode.mode === "gl",
    });
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new PurchaseTransitionError(error.message, error.status);
    }
    throw error;
  }

  let receiptCgstPaise = 0;
  let receiptSgstPaise = 0;
  let receiptIgstPaise = 0;
  const lineWithSplits = computedLines.map((entry) => {
    const gstSplit = splitTaxPaiseBySupplyType(entry.lineTaxPaise, taxContext.supplyType);
    receiptCgstPaise += gstSplit.cgstPaise;
    receiptSgstPaise += gstSplit.sgstPaise;
    receiptIgstPaise += gstSplit.igstPaise;
    return { ...entry, ...gstSplit };
  });
  const totalReceiptPayablePaise = totalReceiptTaxablePaise + totalReceiptTaxPaise;

  const statements: D1PreparedStatement[] = [
    hasReceiptBranch
      ? db.prepare(`INSERT INTO purchase_receipts
        (id, receipt_number, vendor_id, branch_id, purchase_order_id, source_document_id, received_on, notes,
         idempotency_key, request_fingerprint, supplier_gstin, place_of_supply_state_code, supply_type,
         subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise, received_by_profile_id)
        SELECT ?, ?, ?, ?, ?, po.source_document_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        FROM purchase_orders po WHERE po.id = ?`).bind(
        receiptId, receiptNumber, vendorId, targetBranchIdD1, purchaseOrderId, receivedOn, notes,
        idempotencyKey, receiptFingerprint, taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
        totalReceiptTaxablePaise, receiptCgstPaise, receiptSgstPaise, receiptIgstPaise, totalReceiptTaxPaise, totalReceiptPayablePaise, actorProfileId, purchaseOrderId,
      )
      : db.prepare(`INSERT INTO purchase_receipts
        (id, receipt_number, vendor_id, purchase_order_id, received_on, notes,
         idempotency_key, request_fingerprint, supplier_gstin, place_of_supply_state_code, supply_type,
         subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise, received_by_profile_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
        receiptId, receiptNumber, vendorId, purchaseOrderId, receivedOn, notes,
        idempotencyKey, receiptFingerprint, taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
        totalReceiptTaxablePaise, receiptCgstPaise, receiptSgstPaise, receiptIgstPaise, totalReceiptTaxPaise, totalReceiptPayablePaise, actorProfileId,
      ),
  ];
  // Keep exact batch result positions for item guards. The batch also contains
  // inventory, receipt-item, status and ledger/GL statements, so pattern-based
  // result slicing can silently inspect the wrong result as the batch evolves.
  const guardedUpdateResultIndexes: number[] = [];
  for (const ov of preReceiptItemOverrides) {
    statements.push(
      db.prepare(`UPDATE purchase_order_items SET batch_number = ?, expiry_date = ?
        WHERE id = ? AND purchase_order_id = ? AND received_quantity = 0 AND received_free_quantity = 0`)
        .bind(ov.batchNumber, ov.expiryDate, ov.id, purchaseOrderId),
    );
  }
  for (const { item, receipt, totalQuantity, lineTaxablePaise, cgstPaise, sgstPaise, igstPaise, lineTaxPaise, lineTotalPaise } of lineWithSplits) {
    const unitsPerPack = Math.max(1, Number(item.unitsPerPack ?? 1));
    const receivedPackInc = hasPoPackCol
      ? Math.floor((item.receivedQuantity + receipt.quantity) / unitsPerPack) - Math.floor(item.receivedQuantity / unitsPerPack)
      : 0;
    const conflictTarget = hasInventoryBranch && hasBranchBatchUidx
      ? "ON CONFLICT(vendor_id, branch_id, product_id, batch_number) DO UPDATE SET"
      : "ON CONFLICT(vendor_id, product_id, batch_number) DO UPDATE SET branch_id = COALESCE(pharmacy_inventory.branch_id, excluded.branch_id),";
    statements.push(
      hasInventoryBranch
        ? db.prepare(`INSERT INTO pharmacy_inventory (vendor_id, branch_id, product_id, batch_number, expiry_date, manufacturing_date,
            dosage, purchase_price_paise, sale_price_paise, mrp_paise, quantity, free_quantity, gst_percent, quarantine_status, active)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', 1)
            ${conflictTarget}
              quantity = pharmacy_inventory.quantity + excluded.quantity,
              free_quantity = pharmacy_inventory.free_quantity + excluded.free_quantity,
              manufacturing_date = COALESCE(pharmacy_inventory.manufacturing_date, excluded.manufacturing_date),
              purchase_price_paise = excluded.purchase_price_paise,
              sale_price_paise = excluded.sale_price_paise, mrp_paise = excluded.mrp_paise,
              gst_percent = excluded.gst_percent, updated_at = CURRENT_TIMESTAMP
            WHERE COALESCE(pharmacy_inventory.expiry_date, '') = COALESCE(excluded.expiry_date, '')
              AND (pharmacy_inventory.manufacturing_date IS NULL OR excluded.manufacturing_date IS NULL
                OR pharmacy_inventory.manufacturing_date = excluded.manufacturing_date)
              AND (pharmacy_inventory.quantity = 0 OR pharmacy_inventory.purchase_price_paise = excluded.purchase_price_paise)`)
            .bind(vendorId, targetBranchIdD1, item.productId, item.batchNumber, item.expiryDate, item.manufacturingDate,
              item.dosage, item.purchasePricePaise, item.salePricePaise, item.mrpPaise, totalQuantity, receipt.freeQuantity, item.gstPercent)
        : db.prepare(`INSERT INTO pharmacy_inventory (vendor_id, product_id, batch_number, expiry_date, manufacturing_date,
            dosage, purchase_price_paise, sale_price_paise, mrp_paise, quantity, free_quantity, gst_percent, quarantine_status, active)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', 1)
            ON CONFLICT(vendor_id, product_id, batch_number) DO UPDATE SET
              quantity = pharmacy_inventory.quantity + excluded.quantity,
              free_quantity = pharmacy_inventory.free_quantity + excluded.free_quantity,
              manufacturing_date = COALESCE(pharmacy_inventory.manufacturing_date, excluded.manufacturing_date),
              purchase_price_paise = excluded.purchase_price_paise,
              sale_price_paise = excluded.sale_price_paise, mrp_paise = excluded.mrp_paise,
              gst_percent = excluded.gst_percent, updated_at = CURRENT_TIMESTAMP
            WHERE COALESCE(pharmacy_inventory.expiry_date, '') = COALESCE(excluded.expiry_date, '')
              AND (pharmacy_inventory.manufacturing_date IS NULL OR excluded.manufacturing_date IS NULL
                OR pharmacy_inventory.manufacturing_date = excluded.manufacturing_date)
              AND (pharmacy_inventory.quantity = 0 OR pharmacy_inventory.purchase_price_paise = excluded.purchase_price_paise)`)
            .bind(vendorId, item.productId, item.batchNumber, item.expiryDate, item.manufacturingDate,
              item.dosage, item.purchasePricePaise, item.salePricePaise, item.mrpPaise, totalQuantity, receipt.freeQuantity, item.gstPercent),
    );
    guardedUpdateResultIndexes.push(statements.length);
    const invBranchFilter = hasInventoryBranch && hasBranchBatchUidx && targetBranchIdD1
      ? `AND branch_id = ${targetBranchIdD1}`
      : "";
    const invJoinBranchFilter = hasInventoryBranch && hasBranchBatchUidx && targetBranchIdD1
      ? `AND inventory.branch_id = ${targetBranchIdD1}`
      : "";
    const poPackSetSql = hasPoPackCol ? ", received_pack_count = CAST((received_quantity + ?) / ? AS INTEGER)" : "";
    const poPackBinds = hasPoPackCol ? [receipt.quantity, unitsPerPack] : [];
    statements.push(db.prepare(`UPDATE purchase_order_items SET
        inventory_id = (SELECT id FROM pharmacy_inventory WHERE vendor_id = ? ${invBranchFilter} AND product_id = ? AND batch_number = ?),
        received_quantity = received_quantity + ?, received_free_quantity = received_free_quantity + ?${poPackSetSql}
        WHERE id = ? AND purchase_order_id = ?
          AND EXISTS (SELECT 1 FROM pharmacy_inventory inventory
            WHERE inventory.vendor_id = ? ${invJoinBranchFilter} AND inventory.product_id = ? AND inventory.batch_number = ?
              AND COALESCE(inventory.expiry_date, '') = COALESCE(purchase_order_items.expiry_date, '')
              AND (inventory.manufacturing_date IS NULL OR purchase_order_items.manufacturing_date IS NULL
                OR inventory.manufacturing_date = purchase_order_items.manufacturing_date))`)
        .bind(vendorId, item.productId, item.batchNumber, receipt.quantity, receipt.freeQuantity,
          ...poPackBinds, item.id, purchaseOrderId, vendorId, item.productId, item.batchNumber));
    statements.push(
      hasReceiptPackCol
        ? db.prepare(`INSERT INTO purchase_receipt_items
            (purchase_receipt_id, purchase_order_item_id, inventory_id, quantity, free_quantity,
             received_pack_count, units_per_pack,
             purchase_price_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise)
            SELECT receipt.id, item.id,
              CASE WHEN EXISTS (SELECT 1 FROM pharmacy_inventory inventory
                WHERE inventory.id = item.inventory_id
                  AND inventory.vendor_id = ? AND inventory.product_id = item.product_id
                  AND inventory.batch_number = item.batch_number
                  AND COALESCE(inventory.expiry_date, '') = COALESCE(item.expiry_date, '')
                  AND (inventory.manufacturing_date IS NULL OR item.manufacturing_date IS NULL
                    OR inventory.manufacturing_date = item.manufacturing_date))
                THEN item.inventory_id ELSE NULL END,
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM purchase_receipts receipt JOIN purchase_order_items item ON item.id = ?
            WHERE receipt.id = ? AND item.purchase_order_id = ?`)
            .bind(
              vendorId, receipt.quantity, receipt.freeQuantity, receivedPackInc, Number(item.unitsPerPack ?? 1),
              item.purchasePricePaise, item.gstPercent, lineTaxablePaise, cgstPaise, sgstPaise, igstPaise, lineTaxPaise, lineTotalPaise,
              item.id, receiptId, purchaseOrderId,
            )
        : db.prepare(`INSERT INTO purchase_receipt_items
            (purchase_receipt_id, purchase_order_item_id, inventory_id, quantity, free_quantity,
             purchase_price_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise)
            SELECT receipt.id, item.id,
              CASE WHEN EXISTS (SELECT 1 FROM pharmacy_inventory inventory
                WHERE inventory.id = item.inventory_id
                  AND inventory.vendor_id = ? AND inventory.product_id = item.product_id
                  AND inventory.batch_number = item.batch_number
                  AND COALESCE(inventory.expiry_date, '') = COALESCE(item.expiry_date, '')
                  AND (inventory.manufacturing_date IS NULL OR item.manufacturing_date IS NULL
                    OR inventory.manufacturing_date = item.manufacturing_date))
                THEN item.inventory_id ELSE NULL END,
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM purchase_receipts receipt JOIN purchase_order_items item ON item.id = ?
            WHERE receipt.id = ? AND item.purchase_order_id = ?`)
            .bind(
              vendorId, receipt.quantity, receipt.freeQuantity,
              item.purchasePricePaise, item.gstPercent, lineTaxablePaise, cgstPaise, sgstPaise, igstPaise, lineTaxPaise, lineTotalPaise,
              item.id, receiptId, purchaseOrderId,
            ),
      ledgerCaps.hasGroup2Snapshots
        ? db.prepare(`INSERT INTO stock_ledger (
              vendor_id, branch_id, inventory_id, product_id, movement_type,
              quantity_before, quantity_delta, balance_after,
              physical_before, physical_after,
              reserved_before, reserved_after,
              available_before, available_after,
              batch_number, reference_type, reference_id, reason, actor_profile_id
            )
            SELECT ?, inventory.branch_id, item.inventory_id, inventory.product_id, 'purchase_received',
              inventory.quantity - ?, ?, inventory.quantity,
              inventory.quantity - ?, inventory.quantity,
              inventory.reserved_quantity, inventory.reserved_quantity,
              (inventory.quantity - ?) - inventory.reserved_quantity, inventory.quantity - inventory.reserved_quantity,
              inventory.batch_number, 'purchase_receipt', ?, ?, ?
            FROM purchase_order_items item
            JOIN pharmacy_inventory inventory ON inventory.id = item.inventory_id
            WHERE item.id = ? AND item.purchase_order_id = ?`)
            .bind(vendorId, totalQuantity, totalQuantity, totalQuantity, totalQuantity,
              receiptId, `Goods receipt for ${purchase.purchaseNumber}`, actorProfileId,
              item.id, purchaseOrderId)
        : ledgerCaps.hasBranchColumns
          ? db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta,
              balance_after, batch_number, reference_type, reference_id, reason, actor_profile_id)
              SELECT ?, inventory.branch_id, item.inventory_id, 'purchase_received', inventory.quantity - ?, ?, inventory.quantity,
                inventory.batch_number, 'purchase_receipt', ?, ?, ?
              FROM purchase_order_items item
              JOIN pharmacy_inventory inventory ON inventory.id = item.inventory_id
              WHERE item.id = ? AND item.purchase_order_id = ?`)
              .bind(vendorId, totalQuantity, totalQuantity, receiptId, `Goods receipt for ${purchase.purchaseNumber}`, actorProfileId,
                item.id, purchaseOrderId)
          : db.prepare(`INSERT INTO stock_ledger (vendor_id, inventory_id, movement_type, quantity_delta,
              balance_after, reference_type, reference_id, reason, actor_profile_id)
              SELECT ?, item.inventory_id, 'purchase_received', ?, inventory.quantity,
                'purchase_receipt', ?, ?, ?
              FROM purchase_order_items item
              JOIN pharmacy_inventory inventory ON inventory.id = item.inventory_id
              WHERE item.id = ? AND item.purchase_order_id = ?`)
              .bind(vendorId, totalQuantity, receiptId, `Goods receipt for ${purchase.purchaseNumber}`, actorProfileId,
                item.id, purchaseOrderId),
    );
  }
  statements.push(
    db.prepare(`UPDATE purchase_orders SET status = CASE
        WHEN NOT EXISTS (SELECT 1 FROM purchase_order_items item
          WHERE item.purchase_order_id = purchase_orders.id
            AND (item.received_quantity < item.quantity OR item.received_free_quantity < item.free_quantity))
        THEN 'received' ELSE 'partially_received' END,${hasGroup3Workflow ? `
      intake_stage = CASE
        WHEN NOT EXISTS (SELECT 1 FROM purchase_order_items item
          WHERE item.purchase_order_id = purchase_orders.id
            AND (item.received_quantity < item.quantity OR item.received_free_quantity < item.free_quantity))
        THEN 'received' ELSE 'partially_received' END,` : ""}
      posted_at = CASE WHEN NOT EXISTS (SELECT 1 FROM purchase_order_items item
          WHERE item.purchase_order_id = purchase_orders.id
            AND (item.received_quantity < item.quantity OR item.received_free_quantity < item.free_quantity))
        THEN CURRENT_TIMESTAMP ELSE posted_at END
      WHERE id = ? AND vendor_id = ? AND status IN ('approved', 'partially_received')`)
      .bind(purchaseOrderId, vendorId),
  );

  if (accountingMode.mode === "gl") {
    try {
      const glResult = await preparePurchaseReceiptGlStatements({
        db,
        vendorId,
        actorProfileId,
        receiptId,
        receiptNumber,
        receivedOn,
        supplierId: purchase.supplierId,
        supplierName: purchase.supplierName,
        invoiceNumber: purchase.invoiceNumber,
        invoiceDate: purchase.invoiceDate,
        supplierGstin: taxContext.supplierGstin,
        vendorGstin: taxContext.vendorGstin,
        placeOfSupplyStateCode: taxContext.placeOfSupplyStateCode,
        supplyType: taxContext.supplyType,
        taxablePaise: totalReceiptTaxablePaise,
        cgstPaise: receiptCgstPaise,
        sgstPaise: receiptSgstPaise,
        igstPaise: receiptIgstPaise,
        taxPaise: totalReceiptTaxPaise,
        totalPaise: totalReceiptPayablePaise,
        idempotencyKey: idempotencyKey || undefined,
        requestId,
      });
      statements.push(...glResult.statements);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new PurchaseTransitionError(error.message, error.status);
      }
      throw error;
    }
  } else {
    if (totalReceiptTaxablePaise > 0) {
      statements.push(
        db.prepare(`INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description,
          debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id)
          VALUES (?, 'PURCHASES', ?, ?, ?, 0, 'purchase_receipt', ?, ?)`)
          .bind(vendorId, receivedOn, `Goods receipt ${receiptNumber} · ${purchase.supplierName}`, totalReceiptTaxablePaise, receiptId, actorProfileId),
      );
    }
    if (totalReceiptTaxPaise > 0) {
      statements.push(
        db.prepare(`INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description,
          debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id)
          VALUES (?, 'GST_INPUT', ?, ?, ?, 0, 'purchase_receipt', ?, ?)`)
          .bind(vendorId, receivedOn, `Input GST for goods receipt ${receiptNumber} · ${purchase.supplierName}`, totalReceiptTaxPaise, receiptId, actorProfileId),
      );
    }
    if (totalReceiptPayablePaise > 0) {
      statements.push(
        db.prepare(`INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description,
          debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id)
          VALUES (?, 'ACCOUNTS_PAYABLE', ?, ?, 0, ?, 'purchase_receipt', ?, ?)`)
          .bind(vendorId, receivedOn, `Payable for goods receipt ${receiptNumber} · ${purchase.supplierName}`, totalReceiptPayablePaise, receiptId, actorProfileId),
      );
    }
  }

  let batchResults: D1Result<unknown>[];
  try {
    batchResults = await db.batch(statements);
  } catch (error) {
    if (idempotencyKey && isUniqueConstraintError(error)) {
      const raced = await db.prepare(`
        SELECT receipt.id, receipt.receipt_number AS receiptNumber,
          receipt.purchase_order_id AS purchaseOrderId,
          receipt.request_fingerprint AS requestFingerprint,
          purchase.status
        FROM purchase_receipts receipt
        JOIN purchase_orders purchase ON purchase.id = receipt.purchase_order_id
        WHERE receipt.vendor_id = ? AND receipt.idempotency_key = ?
        LIMIT 1
      `).bind(vendorId, idempotencyKey).first<{
        id: number;
        receiptNumber: string;
        purchaseOrderId: number;
        requestFingerprint: string;
        status: string;
      }>().catch(() => null);
      if (raced) {
        if (raced.purchaseOrderId !== purchaseOrderId || raced.requestFingerprint !== receiptFingerprint) {
          throw new PurchaseTransitionError("This idempotency key was already used for a different goods receipt", 409);
        }
        return {
          received: true as const,
          replayed: true as const,
          receiptId: raced.id,
          receiptNumber: raced.receiptNumber,
          status: raced.status,
        };
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/purchase receipt (quantity|scope)|purchase receipt item scope|purchase_receipt_items\.inventory_id/i.test(message)) {
      throw new PurchaseTransitionError("Purchase quantities changed. Refresh before receiving again");
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new PurchaseTransitionError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }
  if (guardedUpdateResultIndexes.some((index) => Number(batchResults[index]?.meta.changes ?? 0) !== 1)) {
    throw new PurchaseTransitionError("A purchase line changed while the receipt was being saved");
  }
  const saved = await db.prepare(`SELECT receipt.id, purchase.status FROM purchase_receipts receipt
    JOIN purchase_orders purchase ON purchase.id = receipt.purchase_order_id
    WHERE receipt.id = ? AND receipt.vendor_id = ? LIMIT 1`)
    .bind(receiptId, vendorId).first<{ id: number; status: string }>();
  if (!saved) throw new Error("Goods receipt could not be loaded");
  await appendAuditEvent({
    vendorId,
    actorProfileId,
    action: "purchase.receipt.completed",
    entityType: "purchase_receipt",
    entityId: saved.id,
    before: { purchaseStatus: purchase.status },
    after: {
      purchaseOrderId,
      purchaseStatus: saved.status,
      receiptNumber,
      receivedOn,
      notes,
      accountingMode: accountingMode.mode,
      taxablePaise: totalReceiptTaxablePaise,
      cgstPaise: receiptCgstPaise,
      sgstPaise: receiptSgstPaise,
      igstPaise: receiptIgstPaise,
      taxPaise: totalReceiptTaxPaise,
      totalPaise: totalReceiptPayablePaise,
      items: [...lines].map(([purchaseOrderItemId, quantities]) => ({ purchaseOrderItemId, ...quantities })),
    },
    requestId,
  }, db);
  return { received: true as const, replayed: false as const, receiptId: saved.id, receiptNumber, status: saved.status };
}
