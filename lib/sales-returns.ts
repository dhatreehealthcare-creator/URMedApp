import type { DbClient, DbTransaction } from "../db/client.ts";
import { isPgDomainTriggerError, isPgUniqueViolation } from "../db/pg-errors.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";
import { istDateString, isStrictIsoDate } from "./date-controls.ts";
import { assertNoLegacyDualPosting, resolveVendorAccountingMode } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import { GlDomainError, hasTableColumn } from "./gl-shared.ts";
import { prepareOfflineRefundPayoutGlStatements, prepareSalesReturnGlStatements } from "./sales-gl.ts";
import { allocateEntityId } from "./sequence.ts";
import { sha256Hex } from "./signatures.ts";
import {
  detectStockLedgerCapabilities,
  insertStockLedgerFromInventoryPg,
  prepareStockLedgerFromInventoryD1,
} from "./stock-ledger.ts";

export type SalesReturnDb = D1Database | DbClient | DbTransaction;

function isPgSalesReturnDb(db: SalesReturnDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

async function runInPgSalesReturnTx<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  return db.isTransaction ? fn(db) : db.transaction(fn);
}

export type SalesReturnSourceType = "online" | "offline";
export type SalesReturnCondition = "sealed" | "damaged" | "expired";

export type OriginalReturnLine = {
  originalQuantity: number;
  grossPaise: number;
  discountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  lineTotalPaise: number;
};

export type PriorReturnTotals = {
  returnedQuantity: number;
  returnedAmountPaise: number;
};

export type CalculatedSalesReturn = {
  quantity: number;
  grossPaise: number;
  discountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  refundPaise: number;
};

export class SalesReturnError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "SalesReturnError";
    this.status = status;
  }
}

/**
 * Computes half-up integer pro-rata cumulative allocation for k units out of totalQuantity.
 * Guaranteed monotonically non-decreasing in k and exact when k === totalQuantity.
 */
function cumulativeProRata(totalAmountPaise: number, cumulativeQty: number, originalQty: number): number {
  if (cumulativeQty <= 0 || totalAmountPaise <= 0) return 0;
  if (cumulativeQty >= originalQty) return totalAmountPaise;
  const total = BigInt(totalAmountPaise);
  const qty = BigInt(cumulativeQty);
  const denom = BigInt(originalQty);
  return Number((total * qty + denom / BigInt(2)) / denom);
}

function componentDelta(totalAmountPaise: number, priorQty: number, nextQty: number, originalQty: number): number {
  if (totalAmountPaise <= 0) return 0;
  return cumulativeProRata(totalAmountPaise, nextQty, originalQty)
    - cumulativeProRata(totalAmountPaise, priorQty, originalQty);
}

/**
 * Calculates refund breakdown for a partial or full return against an original sale line.
 * Uses cumulative subtraction over post-discount taxable value and CGST/SGST/IGST components
 * so repeated partial returns sum cleanly to the exact original line amount without rounding drift.
 */
export function calculateSalesReturnComponents(input: {
  line: OriginalReturnLine;
  priorReturnedQuantity: number;
  priorReturnedAmountPaise?: number;
  returnQuantity: number;
}): CalculatedSalesReturn {
  const { line, priorReturnedQuantity, returnQuantity } = input;
  if (!Number.isInteger(returnQuantity) || returnQuantity < 1) {
    throw new SalesReturnError("Return quantity is invalid", 400);
  }
  if (!Number.isInteger(line.originalQuantity) || line.originalQuantity < 1) {
    throw new SalesReturnError("Original sold line quantity is invalid", 409);
  }
  const remainingQty = line.originalQuantity - priorReturnedQuantity;
  if (remainingQty < 1 || returnQuantity > remainingQty) {
    throw new SalesReturnError("Return quantity exceeds the unreturned sold quantity", 409);
  }

  const nextCumQty = priorReturnedQuantity + returnQuantity;
  const grossPaise = componentDelta(line.grossPaise, priorReturnedQuantity, nextCumQty, line.originalQuantity);
  const discountPaise = componentDelta(line.discountPaise, priorReturnedQuantity, nextCumQty, line.originalQuantity);
  const taxablePaise = componentDelta(line.taxablePaise, priorReturnedQuantity, nextCumQty, line.originalQuantity);
  const cgstPaise = componentDelta(line.cgstPaise, priorReturnedQuantity, nextCumQty, line.originalQuantity);
  const sgstPaise = componentDelta(line.sgstPaise, priorReturnedQuantity, nextCumQty, line.originalQuantity);
  const igstPaise = componentDelta(line.igstPaise, priorReturnedQuantity, nextCumQty, line.originalQuantity);
  const taxPaise = cgstPaise + sgstPaise + igstPaise;
  const refundPaise = taxablePaise + taxPaise;

  if (refundPaise < 0) {
    throw new SalesReturnError("Calculated refund amount cannot be negative", 409);
  }
  if (typeof input.priorReturnedAmountPaise === "number"
    && input.priorReturnedAmountPaise + refundPaise > line.lineTotalPaise) {
    throw new SalesReturnError("Calculated refund exceeds the remaining line refundable balance", 409);
  }

  return {
    quantity: returnQuantity,
    grossPaise,
    discountPaise,
    taxablePaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    taxPaise,
    refundPaise,
  };
}

type ExistingSalesReturnRow = {
  returnId: number;
  returnNumber: string;
  creditNoteNumber: string;
  refundPaise: number;
  grossPaise: number;
  taxablePaise: number;
  taxPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  discountPaise: number;
  receivableOffsetPaise: number;
  requestFingerprint: string;
  costPaise: number;
  paidQuantity: number;
  freeQuantity: number;
  disposition: string;
};

function formatReplaySalesReturn(existingReturn: ExistingSalesReturnRow) {
  return {
    created: false as const,
    replayed: true as const,
    returnId: existingReturn.returnId,
    returnNumber: existingReturn.returnNumber,
    creditNote: existingReturn.creditNoteNumber,
    creditNoteNumber: existingReturn.creditNoteNumber,
    refundPaise: Number(existingReturn.refundPaise),
    receivableOffsetPaise: Number(existingReturn.receivableOffsetPaise ?? 0),
    grossPaise: Number(existingReturn.grossPaise),
    taxablePaise: Number(existingReturn.taxablePaise),
    taxPaise: Number(existingReturn.taxPaise),
    cgstPaise: Number(existingReturn.cgstPaise),
    sgstPaise: Number(existingReturn.sgstPaise),
    igstPaise: Number(existingReturn.igstPaise),
    discountPaise: Number(existingReturn.discountPaise),
    costPaise: Number(existingReturn.costPaise),
    paidQuantity: Number(existingReturn.paidQuantity ?? 0),
    freeQuantity: Number(existingReturn.freeQuantity ?? 0),
    disposition: existingReturn.disposition,
  };
}

async function findExistingSalesReturnPg(db: DbClient | DbTransaction, vendorId: number, normalizedKey: string) {
  if (!normalizedKey) return null;
  return db.queryOne<ExistingSalesReturnRow>(`
    SELECT r.id AS "returnId", r.return_number AS "returnNumber", r.credit_note_number AS "creditNoteNumber",
       r.refund_paise AS "refundPaise", r.gross_paise AS "grossPaise", r.taxable_paise AS "taxablePaise",
       r.tax_paise AS "taxPaise", r.cgst_paise AS "cgstPaise", r.sgst_paise AS "sgstPaise",
       r.igst_paise AS "igstPaise", r.discount_paise AS "discountPaise",
       r.receivable_offset_paise AS "receivableOffsetPaise",
       r.request_fingerprint AS "requestFingerprint",
       COALESCE((SELECT ri.cost_paise FROM sales_return_items ri WHERE ri.sales_return_id = r.id LIMIT 1), 0) AS "costPaise",
       COALESCE((SELECT ri.paid_quantity FROM sales_return_items ri WHERE ri.sales_return_id = r.id LIMIT 1), 0) AS "paidQuantity",
       COALESCE((SELECT ri.free_quantity FROM sales_return_items ri WHERE ri.sales_return_id = r.id LIMIT 1), 0) AS "freeQuantity",
       COALESCE((SELECT ri.disposition FROM sales_return_items ri WHERE ri.sales_return_id = r.id LIMIT 1), 'restocked') AS disposition
    FROM sales_returns r
    WHERE r.vendor_id = $1 AND r.idempotency_key = $2
    LIMIT 1
  `, [vendorId, normalizedKey]);
}

async function processVendorSalesReturnPg(input: {
  db: DbClient | DbTransaction;
  vendorId: number;
  actorProfileId: number;
  branchId?: number | null;
  sourceType: SalesReturnSourceType;
  sourceId: number;
  inventoryId: number;
  quantity: number;
  condition: SalesReturnCondition;
  reason: string;
  normalizedKey: string;
  today: string;
  entryDate: string;
  requestId: string;
}) {
  const {
    db, vendorId, actorProfileId, sourceType, sourceId, inventoryId,
    quantity, condition, reason, normalizedKey, today, entryDate, requestId,
  } = input;
  const requestFingerprint = await sha256Hex(JSON.stringify({
    vendorId, sourceType, sourceId, inventoryId, quantity, condition, reason,
  }));

  if (normalizedKey) {
    const existing = await findExistingSalesReturnPg(db, vendorId, normalizedKey);
    if (existing) {
      if (existing.requestFingerprint !== requestFingerprint) {
        throw new SalesReturnError("This idempotency key was already used for a different sales return", 409);
      }
      return formatReplaySalesReturn(existing);
    }
  }

  try {
    return await runInPgSalesReturnTx(db, async (tx) => {
      let sourceTotalPaise = 0;
      let offlineCreditRemainingBeforeReturnPaise = 0;

      if (sourceType === "online") {
        const order = await tx.queryOne<{
          id: number;
          orderStatus: string;
          deliveryStatus: string;
          paymentStatus: string;
          totalPaise: number;
        }>(`
          SELECT id, order_status AS "orderStatus", delivery_status AS "deliveryStatus",
            payment_status AS "paymentStatus", total_paise AS "totalPaise"
          FROM orders
          WHERE id = $1 AND vendor_id = $2
          FOR UPDATE
        `, [sourceId, vendorId]);
        if (!order) {
          throw new SalesReturnError("Source order not found", 404);
        }
        if (order.orderStatus === "cancelled") {
          throw new SalesReturnError("Cancelled orders cannot record manual item returns", 409);
        }
        if (order.deliveryStatus !== "delivered" || !["paid", "partially_refunded"].includes(order.paymentStatus)) {
          throw new SalesReturnError("Only delivered paid online orders can record item returns", 409);
        }
        sourceTotalPaise = Number(order.totalPaise);
      } else {
        const sale = await tx.queryOne<{
          id: number;
          totalPaise: number;
          paymentMode: string;
        }>(`
          SELECT sale.id, sale.total_paise AS "totalPaise", COALESCE(sale.payment_mode, 'cash') AS "paymentMode"
          FROM offline_sales sale
          JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
          WHERE sale.id = $1 AND sale.vendor_id = $2
          FOR UPDATE OF sale
        `, [sourceId, vendorId]);
        if (!sale) {
          throw new SalesReturnError("Completed counter sale not found", 404);
        }
        sourceTotalPaise = Number(sale.totalPaise);
        if (sale.paymentMode === "credit") {
          const creditTotals = await tx.queryOne<{ priorReturnsPaise: number; priorCollectionsPaise: number }>(`
            SELECT
              COALESCE((SELECT SUM(r.receivable_offset_paise) FROM sales_returns r
                WHERE r.vendor_id = $1 AND r.source_type = 'offline' AND r.source_id = $2 AND r.status <> 'cancelled'), 0)::bigint AS "priorReturnsPaise",
              COALESCE((SELECT SUM(c.amount_paise) FROM customer_credit_collections c
                WHERE c.vendor_id = $1 AND c.offline_sale_id = $2 AND c.status = 'completed'), 0)::bigint AS "priorCollectionsPaise"
          `, [vendorId, sourceId]);
          offlineCreditRemainingBeforeReturnPaise = Math.max(
            0,
            sourceTotalPaise - Number(creditTotals?.priorReturnsPaise ?? 0) - Number(creditTotals?.priorCollectionsPaise ?? 0),
          );
        }
      }

      if (normalizedKey) {
        const prior = await findExistingSalesReturnPg(tx, vendorId, normalizedKey);
        if (prior) {
          if (prior.requestFingerprint !== requestFingerprint) {
            throw new SalesReturnError("This idempotency key was already used for a different sales return", 409);
          }
          return formatReplaySalesReturn(prior);
        }
      }

      let accountingMode;
      try {
        accountingMode = await resolveVendorAccountingMode(tx, vendorId, entryDate);
      } catch (error) {
        if (error instanceof GlDomainError) {
          throw new SalesReturnError(error.message, error.status);
        }
        throw error;
      }
      if (accountingMode.mode === "gl") {
        throw new SalesReturnError("GL accounting mode is not yet enabled on PostgreSQL for sales returns", 409);
      }
      assertNoLegacyDualPosting(accountingMode.mode, "legacy", "sales return");

      const [hasInvBranch, hasReturnBranch, hasNonSaleableCols] = await Promise.all([
        hasTableColumn(tx, "pharmacy_inventory", "branch_id"),
        hasTableColumn(tx, "sales_returns", "branch_id"),
        hasTableColumn(tx, "pharmacy_inventory", "damaged_quantity"),
      ]);
      const inventory = await tx.queryOne<{
        id: number;
        productId: number;
        branchId: number | null;
        quantity: number;
        reservedQuantity: number;
        expiryDate: string | null;
        purchasePricePaise: number;
        freeQuantity: number;
      }>(`
        SELECT id, product_id AS "productId",
          ${hasInvBranch ? 'branch_id AS "branchId",' : 'NULL::bigint AS "branchId",'}
          quantity, reserved_quantity AS "reservedQuantity", expiry_date AS "expiryDate",
          COALESCE(purchase_price_paise, 0) AS "purchasePricePaise",
          COALESCE(free_quantity, 0) AS "freeQuantity"
        FROM pharmacy_inventory
        WHERE id = $1 AND vendor_id = $2
        FOR UPDATE
      `, [inventoryId, vendorId]);
      if (!inventory) {
        throw new SalesReturnError("Return inventory batch not found", 404);
      }
      if (hasInvBranch && input.branchId && inventory.branchId && Number(inventory.branchId) !== Number(input.branchId)) {
        throw new SalesReturnError("Return inventory batch belongs to a different branch", 403);
      }

      const itemTable = sourceType === "online" ? "order_items" : "offline_sale_items";
      const itemFk = sourceType === "online" ? "order_id" : "offline_sale_id";
      const soldRow = await tx.queryOne<{
        originalQuantity: number;
        rawPaidQuantity: number;
        rawFreeQuantity: number;
        rawGrossPaise: number;
        discountPaise: number;
        rawTaxablePaise: number;
        cgstPaise: number;
        sgstPaise: number;
        igstPaise: number;
        rawLineTotalPaise: number;
        rawCostPaise: number;
      }>(`
        SELECT COALESCE(SUM(quantity), 0)::int AS "originalQuantity",
          COALESCE(SUM(paid_quantity), 0)::int AS "rawPaidQuantity",
          COALESCE(SUM(free_quantity), 0)::int AS "rawFreeQuantity",
          COALESCE(SUM(unit_price_paise * quantity), 0)::bigint AS "rawGrossPaise",
          COALESCE(SUM(discount_paise), 0)::bigint AS "discountPaise",
          COALESCE(SUM(taxable_paise), 0)::bigint AS "rawTaxablePaise",
          COALESCE(SUM(cgst_paise), 0)::bigint AS "cgstPaise",
          COALESCE(SUM(sgst_paise), 0)::bigint AS "sgstPaise",
          COALESCE(SUM(igst_paise), 0)::bigint AS "igstPaise",
          COALESCE(SUM(line_total_paise), 0)::bigint AS "rawLineTotalPaise",
          COALESCE(SUM(cost_paise), 0)::bigint AS "rawCostPaise"
        FROM ${itemTable}
        WHERE ${itemFk} = $1 AND inventory_id = $2
      `, [sourceId, inventoryId]);

      if (!soldRow || Number(soldRow.originalQuantity) <= 0) {
        throw new SalesReturnError("The selected inventory batch was not part of this sale", 404);
      }

      const origQty = Number(soldRow.originalQuantity);
      const taxSum = Number(soldRow.cgstPaise) + Number(soldRow.sgstPaise) + Number(soldRow.igstPaise);
      const taxablePaise = sourceType === "online"
        ? (Number(soldRow.rawTaxablePaise) > 0 ? Number(soldRow.rawTaxablePaise) : Math.max(Number(soldRow.rawLineTotalPaise) - taxSum, 0))
        : Number(soldRow.rawTaxablePaise);
      const originalLineCostPaise = Number(soldRow.rawCostPaise) > 0
        ? Number(soldRow.rawCostPaise)
        : origQty * Number(inventory.purchasePricePaise ?? 0);
      const storedSplitSum = Number(soldRow.rawPaidQuantity ?? 0) + Number(soldRow.rawFreeQuantity ?? 0);
      let originalPaidQty: number;
      let originalFreeQty: number;
      if (storedSplitSum === origQty) {
        originalPaidQty = Number(soldRow.rawPaidQuantity);
        originalFreeQty = Number(soldRow.rawFreeQuantity);
      } else if (inventory.purchasePricePaise > 0) {
        originalPaidQty = Math.min(origQty, Math.round(originalLineCostPaise / inventory.purchasePricePaise));
        originalFreeQty = Math.max(0, origQty - originalPaidQty);
      } else {
        originalPaidQty = origQty;
        originalFreeQty = 0;
      }

      const originalLine: OriginalReturnLine = {
        originalQuantity: origQty,
        grossPaise: sourceType === "online"
          ? (Number(soldRow.rawGrossPaise) > 0 ? Number(soldRow.rawGrossPaise) : taxablePaise + Number(soldRow.discountPaise))
          : Number(soldRow.rawGrossPaise),
        discountPaise: Number(soldRow.discountPaise),
        taxablePaise,
        cgstPaise: Number(soldRow.cgstPaise),
        sgstPaise: Number(soldRow.sgstPaise),
        igstPaise: Number(soldRow.igstPaise),
        lineTotalPaise: sourceType === "online"
          ? (Number(soldRow.rawLineTotalPaise) > 0 ? Number(soldRow.rawLineTotalPaise) : taxablePaise + taxSum)
          : Number(soldRow.rawLineTotalPaise),
      };

      const priorLine = await tx.queryOne<PriorReturnTotals & {
        returnedPaidQuantity: number;
        returnedFreeQuantity: number;
        returnedCostPaise: number;
      }>(`
        SELECT COALESCE(SUM(ri.quantity), 0)::int AS "returnedQuantity",
          COALESCE(SUM(ri.amount_paise), 0)::bigint AS "returnedAmountPaise",
          COALESCE(SUM(ri.paid_quantity), 0)::int AS "returnedPaidQuantity",
          COALESCE(SUM(ri.free_quantity), 0)::int AS "returnedFreeQuantity",
          COALESCE(SUM(ri.cost_paise), 0)::bigint AS "returnedCostPaise"
        FROM sales_return_items ri
        JOIN sales_returns r ON r.id = ri.sales_return_id
        WHERE r.vendor_id = $1 AND r.source_type = $2 AND r.source_id = $3
          AND r.status <> 'cancelled' AND ri.inventory_id = $4
      `, [vendorId, sourceType, sourceId, inventoryId]);

      const calculated = calculateSalesReturnComponents({
        line: originalLine,
        priorReturnedQuantity: Number(priorLine?.returnedQuantity ?? 0),
        priorReturnedAmountPaise: Number(priorLine?.returnedAmountPaise ?? 0),
        returnQuantity: quantity,
      });

      if (sourceType === "online") {
        const priorOnlineSettlements = await tx.queryOne<{ returnedPaise: number; standaloneRefundPaise: number }>(`
          SELECT
            COALESCE((SELECT SUM(r.refund_paise) FROM sales_returns r
              WHERE r.vendor_id = $1 AND r.source_type = 'online' AND r.source_id = $2 AND r.status <> 'cancelled'), 0)::bigint AS "returnedPaise",
            COALESCE((SELECT SUM(pr.amount_paise) FROM payment_refunds pr
              WHERE pr.order_id = $2 AND pr.status IN ('pending', 'processed') AND pr.sales_return_id IS NULL), 0)::bigint AS "standaloneRefundPaise"
        `, [vendorId, sourceId]);
        const totalCommitted = Number(priorOnlineSettlements?.returnedPaise ?? 0)
          + Number(priorOnlineSettlements?.standaloneRefundPaise ?? 0);
        if (totalCommitted + calculated.refundPaise > sourceTotalPaise) {
          throw new SalesReturnError("Return amount exceeds the remaining refundable order balance", 409);
        }
      }

      const saleable = condition === "sealed" && Boolean(inventory.expiryDate) && inventory.expiryDate! >= today;
      const disposition = saleable ? "restocked" : "quarantined";
      const priorReturnedQuantity = Number(priorLine?.returnedQuantity ?? 0);
      const priorStoredSplit = Number(priorLine?.returnedPaidQuantity ?? 0) + Number(priorLine?.returnedFreeQuantity ?? 0);
      const priorPaidQuantity = priorStoredSplit === priorReturnedQuantity
        ? Number(priorLine?.returnedPaidQuantity ?? 0)
        : (inventory.purchasePricePaise > 0
            ? Math.min(priorReturnedQuantity, Math.round(Number(priorLine?.returnedCostPaise ?? 0) / inventory.purchasePricePaise))
            : priorReturnedQuantity);
      const priorFreeQuantity = Math.max(0, priorReturnedQuantity - priorPaidQuantity);
      const remainingPaid = Math.max(0, originalPaidQty - priorPaidQuantity);
      const remainingFree = Math.max(0, originalFreeQty - priorFreeQuantity);
      const targetCumPaid = cumulativeProRata(originalPaidQty, priorReturnedQuantity + quantity, originalLine.originalQuantity);
      const paidUnitsReturned = Math.max(
        Math.max(0, quantity - remainingFree),
        Math.min(quantity, Math.min(remainingPaid, targetCumPaid - priorPaidQuantity)),
      );
      const freeUnitsReturned = quantity - paidUnitsReturned;
      const freeUnitsToRestore = saleable ? freeUnitsReturned : 0;
      const returnedCostPaise = originalPaidQty > 0
        ? componentDelta(originalLineCostPaise, priorPaidQuantity, priorPaidQuantity + paidUnitsReturned, originalPaidQty)
        : 0;
      const nonce = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const returnNumber = `RET-${nonce}`;
      const creditNote = `CN-${nonce}`;
      const receivableOffsetPaise = sourceType === "offline"
        ? Math.min(calculated.refundPaise, offlineCreditRemainingBeforeReturnPaise)
        : 0;
      const customerRefundCreditPaise = calculated.refundPaise - receivableOffsetPaise;

      const insertedReturn = await tx.queryOne<{ id: number }>(
        hasReturnBranch
          ? `
              INSERT INTO sales_returns (return_number, vendor_id, branch_id, source_type, source_id, return_category,
                receivable_offset_paise, idempotency_key, request_fingerprint, reason, credit_note_number,
                gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
                refund_paise, status, created_by_profile_id)
              VALUES ($1, $2, $19, $3, $4, 'post_delivery_return', $5, $6, $7, $8, $9,
                $10, $11, $12, $13, $14, $15, $16, $17, 'completed', $18)
              RETURNING id
            `
          : `
              INSERT INTO sales_returns (return_number, vendor_id, source_type, source_id, return_category,
                receivable_offset_paise, idempotency_key, request_fingerprint, reason, credit_note_number,
                gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
                refund_paise, status, created_by_profile_id)
              VALUES ($1, $2, $3, $4, 'post_delivery_return', $5, $6, $7, $8, $9,
                $10, $11, $12, $13, $14, $15, $16, $17, 'completed', $18)
              RETURNING id
            `,
        hasReturnBranch
          ? [
              returnNumber, vendorId, sourceType, sourceId, receivableOffsetPaise,
              normalizedKey, normalizedKey ? requestFingerprint : "", reason, creditNote,
              calculated.grossPaise, calculated.discountPaise, calculated.taxablePaise,
              calculated.cgstPaise, calculated.sgstPaise, calculated.igstPaise, calculated.taxPaise,
              calculated.refundPaise, actorProfileId, inventory.branchId ?? input.branchId ?? null,
            ]
          : [
              returnNumber, vendorId, sourceType, sourceId, receivableOffsetPaise,
              normalizedKey, normalizedKey ? requestFingerprint : "", reason, creditNote,
              calculated.grossPaise, calculated.discountPaise, calculated.taxablePaise,
              calculated.cgstPaise, calculated.sgstPaise, calculated.igstPaise, calculated.taxPaise,
              calculated.refundPaise, actorProfileId,
            ],
      );
      const returnId = insertedReturn?.id;
      if (!returnId || !Number.isInteger(returnId) || returnId < 1) {
        throw new Error("Sales return identifier could not be created");
      }

      await tx.execute(`
        INSERT INTO sales_return_items (sales_return_id, inventory_id, quantity, paid_quantity, free_quantity, condition, disposition,
          gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
          cost_paise, amount_paise)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
      `, [
        returnId, inventoryId, quantity, paidUnitsReturned, freeUnitsReturned, condition, disposition,
        calculated.grossPaise, calculated.discountPaise, calculated.taxablePaise,
        calculated.cgstPaise, calculated.sgstPaise, calculated.igstPaise, calculated.taxPaise,
        returnedCostPaise, calculated.refundPaise,
      ]);

      const damagedDelta = !saleable && condition === "damaged" ? quantity : 0;
      const expiredDelta = !saleable && (condition === "expired" || (condition === "sealed" && Boolean(inventory.expiryDate) && inventory.expiryDate! < today)) ? quantity : 0;
      const updatedInventory = await tx.queryOne<{ quantity: number; reservedQuantity: number; branchId: number | null; batchNumber: string }>(
        hasNonSaleableCols
          ? `
              UPDATE pharmacy_inventory
              SET quantity = quantity + $1,
                  free_quantity = COALESCE(free_quantity, 0) + $2,
                  damaged_quantity = COALESCE(damaged_quantity, 0) + $6,
                  expired_quantity = COALESCE(expired_quantity, 0) + $7,
                  quarantine_status = CASE WHEN $3 THEN quarantine_status ELSE 'returned_quarantine' END,
                  updated_at = NOW()
              WHERE id = $4 AND vendor_id = $5
              RETURNING quantity, reserved_quantity AS "reservedQuantity", branch_id AS "branchId", batch_number AS "batchNumber"
            `
          : `
              UPDATE pharmacy_inventory
              SET quantity = quantity + $1,
                  free_quantity = COALESCE(free_quantity, 0) + $2,
                  quarantine_status = CASE WHEN $3 THEN quarantine_status ELSE 'returned_quarantine' END,
                  updated_at = NOW()
              WHERE id = $4 AND vendor_id = $5
              RETURNING quantity, reserved_quantity AS "reservedQuantity", branch_id AS "branchId", batch_number AS "batchNumber"
            `,
        hasNonSaleableCols
          ? [saleable ? quantity : 0, freeUnitsToRestore, saleable, inventoryId, vendorId, damagedDelta, expiredDelta]
          : [saleable ? quantity : 0, freeUnitsToRestore, saleable, inventoryId, vendorId],
      );
      if (!updatedInventory) {
        throw new SalesReturnError("Return inventory batch not found", 404);
      }

      const ledgerDelta = saleable ? quantity : 0;
      await insertStockLedgerFromInventoryPg(tx, {
        vendorId,
        inventoryId,
        branchId: updatedInventory.branchId,
        productId: inventory.productId,
        batchNumber: updatedInventory.batchNumber,
        movementType: saleable ? "sale_return_restock" : "sale_return_quarantine",
        physicalDelta: ledgerDelta,
        reservedDelta: 0,
        physicalAfter: updatedInventory.quantity,
        reservedAfter: updatedInventory.reservedQuantity,
        referenceType: "sales_return",
        referenceId: returnId,
        reason: `${condition.toUpperCase()} return: ${reason}`,
        actorProfileId,
      });

      await tx.execute(`
        INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
          reference_type, reference_id, created_by_profile_id)
        VALUES ($1, 'SALES_RETURNS', $2::date, $3, $4, 0, 'sales_return', $5, $6)
      `, [vendorId, entryDate, `Credit note ${creditNote}`, calculated.taxablePaise, returnId, actorProfileId]);

      if (sourceType === "offline") {
        for (const [accountCode, amountPaise] of [
          ["CGST_PAYABLE", calculated.cgstPaise],
          ["SGST_PAYABLE", calculated.sgstPaise],
          ["IGST_PAYABLE", calculated.igstPaise],
        ] as const) {
          if (amountPaise > 0) {
            await tx.execute(`
              INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
                reference_type, reference_id, created_by_profile_id)
              VALUES ($1, $2, $3::date, $4, $5, 0, 'sales_return', $6, $7)
            `, [vendorId, accountCode, entryDate, `GST reversal ${creditNote}`, amountPaise, returnId, actorProfileId]);
          }
        }
      } else if (calculated.taxPaise > 0) {
        await tx.execute(`
          INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
            reference_type, reference_id, created_by_profile_id)
          VALUES ($1, 'GST_PAYABLE', $2::date, $3, $4, 0, 'sales_return', $5, $6)
        `, [vendorId, entryDate, `GST reversal ${creditNote}`, calculated.taxPaise, returnId, actorProfileId]);
      }

      if (receivableOffsetPaise > 0) {
        await tx.execute(`
          INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
            reference_type, reference_id, created_by_profile_id)
          VALUES ($1, 'ACCOUNTS_RECEIVABLE', $2::date, $3, 0, $4, 'sales_return', $5, $6)
        `, [vendorId, entryDate, `Receivable adjusted ${creditNote}`, receivableOffsetPaise, returnId, actorProfileId]);
      }
      if (customerRefundCreditPaise > 0) {
        await tx.execute(`
          INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
            reference_type, reference_id, created_by_profile_id)
          VALUES ($1, 'CUSTOMER_REFUNDS', $2::date, $3, 0, $4, 'sales_return', $5, $6)
        `, [vendorId, entryDate, `Refund ${creditNote}`, customerRefundCreditPaise, returnId, actorProfileId]);
      }

      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: "sales_return.completed",
        entityType: "sales_return",
        entityId: returnId,
        after: {
          sourceType,
          sourceId,
          inventoryId,
          quantity,
          condition,
          disposition,
          accountingMode: accountingMode.mode,
          discountPaise: calculated.discountPaise,
          taxablePaise: calculated.taxablePaise,
          cgstPaise: calculated.cgstPaise,
          sgstPaise: calculated.sgstPaise,
          igstPaise: calculated.igstPaise,
          taxPaise: calculated.taxPaise,
          costPaise: returnedCostPaise,
          receivableOffsetPaise,
          refundPaise: calculated.refundPaise,
        },
        reason,
        requestId,
      });

      return {
        created: true as const,
        replayed: false as const,
        returnId,
        returnNumber,
        creditNote,
        creditNoteNumber: creditNote,
        refundPaise: calculated.refundPaise,
        receivableOffsetPaise,
        grossPaise: calculated.grossPaise,
        taxablePaise: calculated.taxablePaise,
        taxPaise: calculated.taxPaise,
        cgstPaise: calculated.cgstPaise,
        sgstPaise: calculated.sgstPaise,
        igstPaise: calculated.igstPaise,
        discountPaise: calculated.discountPaise,
        costPaise: returnedCostPaise,
        paidQuantity: paidUnitsReturned,
        freeQuantity: freeUnitsReturned,
        disposition,
      };
    });
  } catch (error) {
    if (error instanceof SalesReturnError) throw error;
    if (normalizedKey) {
      const raced = await findExistingSalesReturnPg(db, vendorId, normalizedKey).catch(() => null);
      if (raced) {
        if (raced.requestFingerprint !== requestFingerprint) {
          throw new SalesReturnError("This idempotency key was already used for a different sales return", 409);
        }
        return formatReplaySalesReturn(raced);
      }
    }
    if (isPgDomainTriggerError(error, /sales_return_quantity_invalid|inventory_allocation_bounds_invalid/i)) {
      throw new SalesReturnError("Return quantity changed or exceeds the unreturned sold quantity", 409);
    }
    if (isPgDomainTriggerError(error, /sales_return_receivable_offset_invalid/i)) {
      throw new SalesReturnError("Customer receivable balance changed before this return completed. Refresh and retry.", 409);
    }
    if (isPgDomainTriggerError(error) || isPgUniqueViolation(error)) {
      throw new SalesReturnError("Sales return could not be completed", 409);
    }
    throw error;
  }
}

export async function processVendorSalesReturn(input: {
  db: SalesReturnDb;
  vendorId: number;
  actorProfileId: number;
  branchId?: number | null;
  sourceType: unknown;
  sourceId: unknown;
  inventoryId: unknown;
  quantity: unknown;
  condition: unknown;
  reason: unknown;
  idempotencyKey?: string;
  todayIso?: string;
  requestId?: string;
}) {
  const { db, vendorId, actorProfileId, branchId = null } = input;
  const sourceType = String(input.sourceType ?? "online") as SalesReturnSourceType;
  const sourceId = Number(input.sourceId);
  const inventoryId = Number(input.inventoryId);
  const quantity = Number(input.quantity);
  const condition = String(input.condition ?? "sealed") as SalesReturnCondition;
  const reason = String(input.reason ?? "").trim().slice(0, 300);
  const normalizedKey = String(input.idempotencyKey ?? "").trim();
  if (normalizedKey && (normalizedKey.length < 8 || normalizedKey.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(normalizedKey))) {
    throw new SalesReturnError("Sales return idempotency key is invalid", 400);
  }

  if (!Number.isInteger(sourceId) || sourceId < 1
    || !Number.isInteger(inventoryId) || inventoryId < 1
    || !Number.isInteger(quantity) || quantity < 1
    || !reason
    || !["online", "offline"].includes(sourceType)
    || !["sealed", "damaged", "expired"].includes(condition)) {
    throw new SalesReturnError("Return details are invalid", 400);
  }

  const today = input.todayIso ?? istDateString();
  const entryDate = input.todayIso ?? istDateString();

  if (isPgSalesReturnDb(db)) {
    return processVendorSalesReturnPg({
      db,
      vendorId,
      actorProfileId,
      branchId,
      sourceType,
      sourceId,
      inventoryId,
      quantity,
      condition,
      reason,
      normalizedKey,
      today,
      entryDate,
      requestId: input.requestId ?? "",
    });
  }

  let accountingMode;
  try {
    accountingMode = await resolveVendorAccountingMode(db, vendorId, entryDate);
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new SalesReturnError(error.message, error.status);
    }
    throw error;
  }

  const [hasReturnExtensions, hasReturnItemAlloc, hasReceivableOffsetCol, hasReturnBranch, hasInvBranch, hasNonSaleableCols, ledgerCaps] = await Promise.all([
    hasTableColumn(db, "sales_returns", "return_category"),
    hasTableColumn(db, "sales_return_items", "paid_quantity"),
    hasTableColumn(db, "sales_returns", "receivable_offset_paise"),
    hasTableColumn(db, "sales_returns", "branch_id"),
    hasTableColumn(db, "pharmacy_inventory", "branch_id"),
    hasTableColumn(db, "pharmacy_inventory", "damaged_quantity"),
    detectStockLedgerCapabilities(db),
  ]);
  const findExistingReturn = async () => {
    if (!normalizedKey || !hasReturnExtensions) return null;
    return db.prepare(
      `SELECT r.id AS returnId, r.return_number AS returnNumber, r.credit_note_number AS creditNoteNumber,
         r.refund_paise AS refundPaise, r.gross_paise AS grossPaise, r.taxable_paise AS taxablePaise,
         r.tax_paise AS taxPaise, r.cgst_paise AS cgstPaise, r.sgst_paise AS sgstPaise,
         r.igst_paise AS igstPaise, r.discount_paise AS discountPaise,
         r.receivable_offset_paise AS receivableOffsetPaise,
         r.request_fingerprint AS requestFingerprint,
         COALESCE((SELECT ri.cost_paise FROM sales_return_items ri WHERE ri.sales_return_id = r.id LIMIT 1), 0) AS costPaise,
         ${hasReturnItemAlloc ? "COALESCE((SELECT ri.paid_quantity FROM sales_return_items ri WHERE ri.sales_return_id = r.id LIMIT 1), 0)" : "0"} AS paidQuantity,
         ${hasReturnItemAlloc ? "COALESCE((SELECT ri.free_quantity FROM sales_return_items ri WHERE ri.sales_return_id = r.id LIMIT 1), 0)" : "0"} AS freeQuantity,
         COALESCE((SELECT ri.disposition FROM sales_return_items ri WHERE ri.sales_return_id = r.id LIMIT 1), 'restocked') AS disposition
       FROM sales_returns r
       WHERE r.vendor_id = ? AND r.idempotency_key = ?
       LIMIT 1`,
    ).bind(vendorId, normalizedKey).first<{
      returnId: number; returnNumber: string; creditNoteNumber: string;
      refundPaise: number; grossPaise: number; taxablePaise: number; taxPaise: number;
      cgstPaise: number; sgstPaise: number; igstPaise: number; discountPaise: number;
      receivableOffsetPaise: number; requestFingerprint: string; costPaise: number;
      paidQuantity: number; freeQuantity: number; disposition: string;
    }>();
  };
  const formatReplayReturn = (existingReturn: NonNullable<Awaited<ReturnType<typeof findExistingReturn>>>) => ({
    created: false as const,
    replayed: true as const,
    returnId: existingReturn.returnId,
    returnNumber: existingReturn.returnNumber,
    creditNote: existingReturn.creditNoteNumber,
    creditNoteNumber: existingReturn.creditNoteNumber,
    refundPaise: Number(existingReturn.refundPaise),
    receivableOffsetPaise: Number(existingReturn.receivableOffsetPaise ?? 0),
    grossPaise: Number(existingReturn.grossPaise),
    taxablePaise: Number(existingReturn.taxablePaise),
    taxPaise: Number(existingReturn.taxPaise),
    cgstPaise: Number(existingReturn.cgstPaise),
    sgstPaise: Number(existingReturn.sgstPaise),
    igstPaise: Number(existingReturn.igstPaise),
    discountPaise: Number(existingReturn.discountPaise),
    costPaise: Number(existingReturn.costPaise),
    paidQuantity: Number(existingReturn.paidQuantity ?? 0),
    freeQuantity: Number(existingReturn.freeQuantity ?? 0),
    disposition: existingReturn.disposition,
  });

  const requestFingerprint = await sha256Hex(JSON.stringify({
    vendorId, sourceType, sourceId, inventoryId, quantity, condition, reason,
  }));
  const existingReturn = await findExistingReturn();
  if (existingReturn) {
    if (existingReturn.requestFingerprint !== requestFingerprint) {
      throw new SalesReturnError("This idempotency key was already used for a different sales return", 409);
    }
    return formatReplayReturn(existingReturn);
  }

  const inventory = await db.prepare(
    `SELECT id, quantity, expiry_date AS expiryDate,
       COALESCE(purchase_price_paise, 0) AS purchasePricePaise,
       COALESCE(free_quantity, 0) AS freeQuantity
     FROM pharmacy_inventory WHERE id = ? AND vendor_id = ? LIMIT 1`,
  ).bind(inventoryId, vendorId).first<{
    id: number; quantity: number; expiryDate: string | null; purchasePricePaise: number; freeQuantity: number;
  }>();
  if (!inventory) {
    throw new SalesReturnError("Return inventory batch not found", 404);
  }

  let sourceTotalPaise = 0;
  let offlineCreditRemainingBeforeReturnPaise = 0;
  let originalLineCostPaise = 0;
  let originalPaidQty = 0;
  let originalFreeQty = 0;
  let originalLine: OriginalReturnLine | null = null;
  let sellerGstin = "";
  let counterpartyGstin = "";
  let placeOfSupplyStateCode = "00";
  let sourceCustomerProfileId: number | null = null;

  if (accountingMode.mode === "gl") {
    const vendorRow = await db.prepare("SELECT gst_number AS gstNumber FROM vendors WHERE id = ? LIMIT 1")
      .bind(vendorId).first<{ gstNumber: string }>();
    sellerGstin = String(vendorRow?.gstNumber ?? "");
  }

  if (sourceType === "online") {
    const [hasOrderPos, hasOrderItemAlloc] = await Promise.all([
      hasTableColumn(db, "orders", "place_of_supply_state_code"),
      hasTableColumn(db, "order_items", "paid_quantity"),
    ]);
    const order = await db.prepare(
      `SELECT id, order_status AS orderStatus, delivery_status AS deliveryStatus,
        payment_status AS paymentStatus, total_paise AS totalPaise
        ${hasOrderPos ? ", place_of_supply_state_code AS placeOfSupplyStateCode" : ""}
       FROM orders WHERE id = ? AND vendor_id = ? LIMIT 1`,
    ).bind(sourceId, vendorId).first<{
      id: number; orderStatus: string; deliveryStatus: string; paymentStatus: string; totalPaise: number;
      placeOfSupplyStateCode?: string;
    }>();
    if (!order) {
      throw new SalesReturnError("Source order not found", 404);
    }
    if (order.orderStatus === "cancelled") {
      throw new SalesReturnError("Cancelled orders cannot record manual item returns", 409);
    }
    if (order.deliveryStatus !== "delivered" || !["paid", "partially_refunded"].includes(order.paymentStatus)) {
      throw new SalesReturnError("Only delivered paid online orders can record item returns", 409);
    }
    sourceTotalPaise = Number(order.totalPaise);
    placeOfSupplyStateCode = String(order.placeOfSupplyStateCode ?? "00");

    const row = await db.prepare(
      `SELECT COALESCE(SUM(quantity), 0) AS originalQuantity,
         ${hasOrderItemAlloc ? "COALESCE(SUM(paid_quantity), 0)" : "0"} AS rawPaidQuantity,
         ${hasOrderItemAlloc ? "COALESCE(SUM(free_quantity), 0)" : "0"} AS rawFreeQuantity,
         COALESCE(SUM(unit_price_paise * quantity), 0) AS rawGrossPaise,
         COALESCE(SUM(discount_paise), 0) AS discountPaise,
         COALESCE(SUM(taxable_paise), 0) AS rawTaxablePaise,
         COALESCE(SUM(cgst_paise), 0) AS cgstPaise,
         COALESCE(SUM(sgst_paise), 0) AS sgstPaise,
         COALESCE(SUM(igst_paise), 0) AS igstPaise,
         COALESCE(SUM(line_total_paise), 0) AS rawLineTotalPaise,
         COALESCE(SUM(cost_paise), 0) AS rawCostPaise
       FROM order_items WHERE order_id = ? AND inventory_id = ?`,
    ).bind(sourceId, inventoryId).first<{
      originalQuantity: number;
      rawPaidQuantity: number;
      rawFreeQuantity: number;
      rawGrossPaise: number;
      discountPaise: number;
      rawTaxablePaise: number;
      cgstPaise: number;
      sgstPaise: number;
      igstPaise: number;
      rawLineTotalPaise: number;
      rawCostPaise: number;
    }>();
    if (row && Number(row.originalQuantity) > 0) {
      const taxSum = Number(row.cgstPaise) + Number(row.sgstPaise) + Number(row.igstPaise);
      const taxablePaise = Number(row.rawTaxablePaise) > 0
        ? Number(row.rawTaxablePaise)
        : Math.max(Number(row.rawLineTotalPaise) - taxSum, 0);
      originalLineCostPaise = accountingMode.mode === "gl"
        ? Number(row.rawCostPaise)
        : Number(row.rawCostPaise) > 0
          ? Number(row.rawCostPaise)
          : Number(row.originalQuantity) * Number(inventory.purchasePricePaise ?? 0);
      const origQty = Number(row.originalQuantity);
      const storedSplitSum = Number(row.rawPaidQuantity ?? 0) + Number(row.rawFreeQuantity ?? 0);
      if (hasOrderItemAlloc && storedSplitSum === origQty) {
        originalPaidQty = Number(row.rawPaidQuantity);
        originalFreeQty = Number(row.rawFreeQuantity);
      } else if (inventory.purchasePricePaise > 0) {
        originalPaidQty = Math.min(origQty, Math.round(originalLineCostPaise / inventory.purchasePricePaise));
        originalFreeQty = Math.max(0, origQty - originalPaidQty);
      } else {
        originalPaidQty = origQty;
        originalFreeQty = 0;
      }
      originalLine = {
        originalQuantity: origQty,
        grossPaise: Number(row.rawGrossPaise) > 0 ? Number(row.rawGrossPaise) : taxablePaise + Number(row.discountPaise),
        discountPaise: Number(row.discountPaise),
        taxablePaise,
        cgstPaise: Number(row.cgstPaise),
        sgstPaise: Number(row.sgstPaise),
        igstPaise: Number(row.igstPaise),
        lineTotalPaise: Number(row.rawLineTotalPaise) > 0 ? Number(row.rawLineTotalPaise) : taxablePaise + taxSum,
      };
    }
  } else {
    const [hasOfflineCustomer, hasOfflinePos, hasOfflineItemAlloc] = await Promise.all([
      hasTableColumn(db, "offline_sales", "customer_profile_id"),
      hasTableColumn(db, "offline_sales", "place_of_supply_state_code"),
      hasTableColumn(db, "offline_sale_items", "paid_quantity"),
    ]);
    const sale = await db.prepare(
      `SELECT sale.id, sale.total_paise AS totalPaise, COALESCE(sale.payment_mode, 'cash') AS paymentMode
         ${hasOfflineCustomer ? ", sale.customer_profile_id AS customerProfileId" : ""}
         ${hasOfflinePos ? ", COALESCE(sale.place_of_supply_state_code, '00') AS placeOfSupplyStateCode, COALESCE(sale.buyer_gstin, '') AS buyerGstin" : ""}
       FROM offline_sales sale
       JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
       WHERE sale.id = ? AND sale.vendor_id = ? LIMIT 1`,
    ).bind(sourceId, vendorId).first<{
      id: number; totalPaise: number; paymentMode: string;
      customerProfileId?: number | null; placeOfSupplyStateCode?: string; buyerGstin?: string;
    }>();
    if (!sale) {
      throw new SalesReturnError("Completed counter sale not found", 404);
    }
    sourceTotalPaise = Number(sale.totalPaise);
    sourceCustomerProfileId = sale.customerProfileId ?? null;
    placeOfSupplyStateCode = String(sale.placeOfSupplyStateCode ?? "00");
    counterpartyGstin = String(sale.buyerGstin ?? "");

    if (sale.paymentMode === "credit") {
      const returnOffsetCol = hasReceivableOffsetCol ? "r.receivable_offset_paise" : "r.refund_paise";
      const creditTotals = await db.prepare(
        `SELECT
           COALESCE((SELECT SUM(${returnOffsetCol}) FROM sales_returns r
             WHERE r.vendor_id = ? AND r.source_type = 'offline' AND r.source_id = ? AND r.status <> 'cancelled'), 0) AS priorReturnsPaise,
           COALESCE((SELECT SUM(c.amount_paise) FROM customer_credit_collections c
             WHERE c.vendor_id = ? AND c.offline_sale_id = ? AND c.status = 'completed'), 0) AS priorCollectionsPaise`,
      ).bind(vendorId, sourceId, vendorId, sourceId)
        .first<{ priorReturnsPaise: number; priorCollectionsPaise: number }>()
        .catch(() => ({ priorReturnsPaise: 0, priorCollectionsPaise: 0 }));
      offlineCreditRemainingBeforeReturnPaise = Math.max(
        0,
        sourceTotalPaise - Number(creditTotals?.priorReturnsPaise ?? 0) - Number(creditTotals?.priorCollectionsPaise ?? 0),
      );
    }

    const row = await db.prepare(
      `SELECT COALESCE(SUM(quantity), 0) AS originalQuantity,
         ${hasOfflineItemAlloc ? "COALESCE(SUM(paid_quantity), 0)" : "0"} AS rawPaidQuantity,
         ${hasOfflineItemAlloc ? "COALESCE(SUM(free_quantity), 0)" : "0"} AS rawFreeQuantity,
         COALESCE(SUM(unit_price_paise * quantity), 0) AS rawGrossPaise,
         COALESCE(SUM(discount_paise), 0) AS discountPaise,
         COALESCE(SUM(taxable_paise), 0) AS taxablePaise,
         COALESCE(SUM(cgst_paise), 0) AS cgstPaise,
         COALESCE(SUM(sgst_paise), 0) AS sgstPaise,
         COALESCE(SUM(igst_paise), 0) AS igstPaise,
         COALESCE(SUM(line_total_paise), 0) AS lineTotalPaise,
         COALESCE(SUM(cost_paise), 0) AS rawCostPaise
       FROM offline_sale_items WHERE offline_sale_id = ? AND inventory_id = ?`,
    ).bind(sourceId, inventoryId).first<{
      originalQuantity: number;
      rawPaidQuantity: number;
      rawFreeQuantity: number;
      rawGrossPaise: number;
      discountPaise: number;
      taxablePaise: number;
      cgstPaise: number;
      sgstPaise: number;
      igstPaise: number;
      lineTotalPaise: number;
      rawCostPaise: number;
    }>();
    if (row && Number(row.originalQuantity) > 0) {
      originalLineCostPaise = accountingMode.mode === "gl"
        ? Number(row.rawCostPaise)
        : Number(row.rawCostPaise) > 0
          ? Number(row.rawCostPaise)
          : Number(row.originalQuantity) * Number(inventory.purchasePricePaise ?? 0);
      const origQty = Number(row.originalQuantity);
      const storedSplitSum = Number(row.rawPaidQuantity ?? 0) + Number(row.rawFreeQuantity ?? 0);
      if (hasOfflineItemAlloc && storedSplitSum === origQty) {
        originalPaidQty = Number(row.rawPaidQuantity);
        originalFreeQty = Number(row.rawFreeQuantity);
      } else if (inventory.purchasePricePaise > 0) {
        originalPaidQty = Math.min(origQty, Math.round(originalLineCostPaise / inventory.purchasePricePaise));
        originalFreeQty = Math.max(0, origQty - originalPaidQty);
      } else {
        originalPaidQty = origQty;
        originalFreeQty = 0;
      }
      originalLine = {
        originalQuantity: origQty,
        grossPaise: Number(row.rawGrossPaise),
        discountPaise: Number(row.discountPaise),
        taxablePaise: Number(row.taxablePaise),
        cgstPaise: Number(row.cgstPaise),
        sgstPaise: Number(row.sgstPaise),
        igstPaise: Number(row.igstPaise),
        lineTotalPaise: Number(row.lineTotalPaise),
      };
    }
  }

  if (!originalLine) {
    throw new SalesReturnError("The selected inventory batch was not part of this sale", 404);
  }

  const priorLine = await db.prepare(
    `SELECT COALESCE(SUM(ri.quantity), 0) AS returnedQuantity,
       COALESCE(SUM(ri.amount_paise), 0) AS returnedAmountPaise,
       ${hasReturnItemAlloc ? "COALESCE(SUM(ri.paid_quantity), 0)" : "0"} AS returnedPaidQuantity,
       ${hasReturnItemAlloc ? "COALESCE(SUM(ri.free_quantity), 0)" : "0"} AS returnedFreeQuantity,
       COALESCE(SUM(ri.cost_paise), 0) AS returnedCostPaise
     FROM sales_return_items ri
     JOIN sales_returns r ON r.id = ri.sales_return_id
     WHERE r.vendor_id = ? AND r.source_type = ? AND r.source_id = ?
       AND r.status <> 'cancelled' AND ri.inventory_id = ?`,
  ).bind(vendorId, sourceType, sourceId, inventoryId).first<PriorReturnTotals & {
    returnedPaidQuantity: number;
    returnedFreeQuantity: number;
    returnedCostPaise: number;
  }>();

  const calculated = calculateSalesReturnComponents({
    line: originalLine,
    priorReturnedQuantity: Number(priorLine?.returnedQuantity ?? 0),
    priorReturnedAmountPaise: Number(priorLine?.returnedAmountPaise ?? 0),
    returnQuantity: quantity,
  });

  if (sourceType === "online") {
    const priorOnlineSettlements = await db.prepare(
      `SELECT
         COALESCE((SELECT SUM(r.refund_paise) FROM sales_returns r
           WHERE r.vendor_id = ? AND r.source_type = 'online' AND r.source_id = ? AND r.status <> 'cancelled'), 0) AS returnedPaise,
         COALESCE((SELECT SUM(pr.amount_paise) FROM payment_refunds pr
           WHERE pr.order_id = ? AND pr.status IN ('pending', 'processed') AND pr.sales_return_id IS NULL), 0) AS standaloneRefundPaise`,
    ).bind(vendorId, sourceId, sourceId).first<{ returnedPaise: number; standaloneRefundPaise: number }>();
    const totalCommitted = Number(priorOnlineSettlements?.returnedPaise ?? 0)
      + Number(priorOnlineSettlements?.standaloneRefundPaise ?? 0);
    if (totalCommitted + calculated.refundPaise > sourceTotalPaise) {
      throw new SalesReturnError("Return amount exceeds the remaining refundable order balance", 409);
    }
  }

  const saleable = condition === "sealed" && Boolean(inventory.expiryDate) && inventory.expiryDate! >= today;
  const disposition = saleable ? "restocked" : "quarantined";
  const priorReturnedQuantity = Number(priorLine?.returnedQuantity ?? 0);
  const priorStoredSplit = Number(priorLine?.returnedPaidQuantity ?? 0) + Number(priorLine?.returnedFreeQuantity ?? 0);
  const priorPaidQuantity = hasReturnItemAlloc && priorStoredSplit === priorReturnedQuantity
    ? Number(priorLine?.returnedPaidQuantity ?? 0)
    : (inventory.purchasePricePaise > 0
        ? Math.min(priorReturnedQuantity, Math.round(Number(priorLine?.returnedCostPaise ?? 0) / inventory.purchasePricePaise))
        : priorReturnedQuantity);
  const priorFreeQuantity = Math.max(0, priorReturnedQuantity - priorPaidQuantity);
  const remainingPaid = Math.max(0, originalPaidQty - priorPaidQuantity);
  const remainingFree = Math.max(0, originalFreeQty - priorFreeQuantity);
  const targetCumPaid = cumulativeProRata(originalPaidQty, priorReturnedQuantity + quantity, originalLine.originalQuantity);
  const paidUnitsReturned = Math.max(
    Math.max(0, quantity - remainingFree),
    Math.min(quantity, Math.min(remainingPaid, targetCumPaid - priorPaidQuantity)),
  );
  const freeUnitsReturned = quantity - paidUnitsReturned;
  const freeUnitsToRestore = saleable ? freeUnitsReturned : 0;
  const returnedCostPaise = originalPaidQty > 0
    ? componentDelta(originalLineCostPaise, priorPaidQuantity, priorPaidQuantity + paidUnitsReturned, originalPaidQty)
    : 0;
  const nonce = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const returnNumber = `RET-${nonce}`;
  const creditNote = `CN-${nonce}`;
  const returnId = await allocateEntityId(db, "sales_returns");

  const receivableOffsetPaise = sourceType === "offline"
    ? Math.min(calculated.refundPaise, offlineCreditRemainingBeforeReturnPaise)
    : 0;
  const customerRefundCreditPaise = calculated.refundPaise - receivableOffsetPaise;

  const ledgerStatements: D1PreparedStatement[] = [];

  if (accountingMode.mode === "gl") {
    assertNoLegacyDualPosting(accountingMode.mode, "gl", "sales return");
    try {
      const glPrepared = await prepareSalesReturnGlStatements({
        db,
        vendorId,
        actorProfileId,
        returnId,
        returnNumber,
        creditNoteNumber: creditNote,
        entryDate,
        sourceType,
        condition,
        saleable,
        sellerGstin,
        counterpartyGstin,
        placeOfSupplyStateCode,
        taxablePaise: calculated.taxablePaise,
        cgstPaise: calculated.cgstPaise,
        sgstPaise: calculated.sgstPaise,
        igstPaise: calculated.igstPaise,
        taxPaise: calculated.taxPaise,
        refundPaise: calculated.refundPaise,
        receivableOffsetPaise,
        customerProfileId: sourceCustomerProfileId,
        costPaise: returnedCostPaise,
        idempotencyKey: normalizedKey || returnNumber,
        requestId: input.requestId,
      });
      ledgerStatements.push(...glPrepared.statements);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new SalesReturnError(error.message, error.status);
      }
      throw error;
    }
  } else {
    assertNoLegacyDualPosting(accountingMode.mode, "legacy", "sales return");
    ledgerStatements.push(
      db.prepare(
        `INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
           reference_type, reference_id, created_by_profile_id)
         VALUES (?, 'SALES_RETURNS', ?, ?, ?, 0, 'sales_return', ?, ?)`,
      ).bind(vendorId, entryDate, `Credit note ${creditNote}`, calculated.taxablePaise, returnId, actorProfileId),
    );

    if (sourceType === "offline") {
      for (const [accountCode, amountPaise] of [
        ["CGST_PAYABLE", calculated.cgstPaise],
        ["SGST_PAYABLE", calculated.sgstPaise],
        ["IGST_PAYABLE", calculated.igstPaise],
      ] as const) {
        if (amountPaise > 0) {
          ledgerStatements.push(
            db.prepare(
              `INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
                 reference_type, reference_id, created_by_profile_id)
               VALUES (?, ?, ?, ?, ?, 0, 'sales_return', ?, ?)`,
            ).bind(vendorId, accountCode, entryDate, `GST reversal ${creditNote}`, amountPaise, returnId, actorProfileId),
          );
        }
      }
    } else if (calculated.taxPaise > 0) {
      ledgerStatements.push(
        db.prepare(
          `INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
             reference_type, reference_id, created_by_profile_id)
           VALUES (?, 'GST_PAYABLE', ?, ?, ?, 0, 'sales_return', ?, ?)`,
        ).bind(vendorId, entryDate, `GST reversal ${creditNote}`, calculated.taxPaise, returnId, actorProfileId),
      );
    }

  if (receivableOffsetPaise > 0) {
    ledgerStatements.push(
      db.prepare(
        `INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
           reference_type, reference_id, created_by_profile_id)
         VALUES (?, 'ACCOUNTS_RECEIVABLE', ?, ?, 0, ?, 'sales_return', ?, ?)`,
      ).bind(vendorId, entryDate, `Receivable adjusted ${creditNote}`, receivableOffsetPaise, returnId, actorProfileId),
    );
  }
  if (customerRefundCreditPaise > 0) {
    ledgerStatements.push(
      db.prepare(
        `INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
           reference_type, reference_id, created_by_profile_id)
         VALUES (?, 'CUSTOMER_REFUNDS', ?, ?, 0, ?, 'sales_return', ?, ?)`,
      ).bind(vendorId, entryDate, `Refund ${creditNote}`, customerRefundCreditPaise, returnId, actorProfileId),
    );
  }
  }

  const audit = await prepareAuditEventStatement({
    vendorId,
    actorProfileId,
    action: "sales_return.completed",
    entityType: "sales_return",
    entityId: returnId,
    after: {
      sourceType,
      sourceId,
      inventoryId,
      quantity,
      condition,
      disposition,
      accountingMode: accountingMode.mode,
      discountPaise: calculated.discountPaise,
      taxablePaise: calculated.taxablePaise,
      cgstPaise: calculated.cgstPaise,
      sgstPaise: calculated.sgstPaise,
      igstPaise: calculated.igstPaise,
      taxPaise: calculated.taxPaise,
      costPaise: returnedCostPaise,
      receivableOffsetPaise,
      refundPaise: calculated.refundPaise,
    },
    reason,
    requestId: input.requestId ?? "",
  }, db);

  const invBranchRow = hasInvBranch
    ? await db.prepare(`SELECT branch_id AS branchId FROM pharmacy_inventory WHERE id = ? AND vendor_id = ? LIMIT 1`)
        .bind(inventoryId, vendorId).first<{ branchId: number | null }>()
    : null;
  if (hasInvBranch && branchId && invBranchRow?.branchId && Number(invBranchRow.branchId) !== Number(branchId)) {
    throw new SalesReturnError("Return inventory batch belongs to a different branch", 403);
  }

  const insertReturnStatement = hasReturnExtensions
    ? db.prepare(
      `INSERT INTO sales_returns (id, return_number, vendor_id, ${hasReturnBranch ? "branch_id, " : ""}source_type, source_id, return_category,
         receivable_offset_paise, idempotency_key, request_fingerprint, reason, credit_note_number,
         gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
         refund_paise, status, created_by_profile_id)
       VALUES (?, ?, ?, ${hasReturnBranch ? "?, " : ""}?, ?, 'post_delivery_return', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)`,
    ).bind(
      returnId, returnNumber, vendorId,
      ...(hasReturnBranch ? [invBranchRow?.branchId ?? branchId ?? null] : []),
      sourceType, sourceId, receivableOffsetPaise,
      normalizedKey, normalizedKey ? requestFingerprint : "", reason, creditNote,
      calculated.grossPaise, calculated.discountPaise, calculated.taxablePaise,
      calculated.cgstPaise, calculated.sgstPaise, calculated.igstPaise, calculated.taxPaise,
      calculated.refundPaise, actorProfileId,
    )
    : db.prepare(
      `INSERT INTO sales_returns (id, return_number, vendor_id, source_type, source_id, reason, credit_note_number,
         gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
         refund_paise, status, created_by_profile_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)`,
    ).bind(
      returnId, returnNumber, vendorId, sourceType, sourceId, reason, creditNote,
      calculated.grossPaise, calculated.discountPaise, calculated.taxablePaise,
      calculated.cgstPaise, calculated.sgstPaise, calculated.igstPaise, calculated.taxPaise,
      calculated.refundPaise, actorProfileId,
    );

  const damagedDeltaD1 = !saleable && condition === "damaged" ? quantity : 0;
  const expiredDeltaD1 = !saleable && condition !== "damaged" ? quantity : 0;
  const nonSaleableSetD1 = hasNonSaleableCols
    ? ", damaged_quantity = COALESCE(damaged_quantity, 0) + ?, expired_quantity = COALESCE(expired_quantity, 0) + ?"
    : "";
  const nonSaleableBindsD1 = hasNonSaleableCols ? [damagedDeltaD1, expiredDeltaD1] : [];

  const inventoryUpdateStatement = saleable && freeUnitsToRestore > 0
    ? db.prepare(
      `UPDATE pharmacy_inventory
       SET quantity = quantity + ?,
           free_quantity = COALESCE(free_quantity, 0) + ?,
           quarantine_status = quarantine_status,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND vendor_id = ?`,
    ).bind(quantity, freeUnitsToRestore, inventoryId, vendorId)
    : db.prepare(
      `UPDATE pharmacy_inventory
       SET quantity = quantity + ?${nonSaleableSetD1},
           quarantine_status = CASE WHEN ? THEN quarantine_status ELSE 'returned_quarantine' END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND vendor_id = ?`,
    ).bind(saleable ? quantity : 0, ...nonSaleableBindsD1, saleable ? 1 : 0, inventoryId, vendorId);

  const insertReturnItemStmt = hasReturnItemAlloc
    ? db.prepare(
      `INSERT INTO sales_return_items (sales_return_id, inventory_id, quantity, paid_quantity, free_quantity, condition, disposition,
         gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
         cost_paise, amount_paise)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      returnId, inventoryId, quantity, paidUnitsReturned, freeUnitsReturned, condition, disposition,
      calculated.grossPaise, calculated.discountPaise, calculated.taxablePaise,
      calculated.cgstPaise, calculated.sgstPaise, calculated.igstPaise, calculated.taxPaise,
      returnedCostPaise, calculated.refundPaise,
    )
    : db.prepare(
      `INSERT INTO sales_return_items (sales_return_id, inventory_id, quantity, condition, disposition,
         gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
         cost_paise, amount_paise)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      returnId, inventoryId, quantity, condition, disposition,
      calculated.grossPaise, calculated.discountPaise, calculated.taxablePaise,
      calculated.cgstPaise, calculated.sgstPaise, calculated.igstPaise, calculated.taxPaise,
      returnedCostPaise, calculated.refundPaise,
    );

  try {
    await db.batch([
      insertReturnStatement,
      insertReturnItemStmt,
      inventoryUpdateStatement,
      prepareStockLedgerFromInventoryD1(db, ledgerCaps, {
        vendorId,
        inventoryId,
        movementType: saleable ? "sale_return_restock" : "sale_return_quarantine",
        physicalDelta: saleable ? quantity : 0,
        reservedDelta: 0,
        referenceType: "sales_return",
        referenceId: returnId,
        reason,
        actorProfileId,
      }),
      ...ledgerStatements,
      audit,
    ]);
  } catch (error) {
    const raced = await findExistingReturn().catch(() => null);
    if (raced) {
      if (raced.requestFingerprint !== requestFingerprint) {
        throw new SalesReturnError("This idempotency key was already used for a different sales return", 409);
      }
      return formatReplayReturn(raced);
    }
    const message = error instanceof Error ? error.message : "";
    if (/sales_return_quantity_invalid|inventory_allocation_bounds_invalid/i.test(message)) {
      throw new SalesReturnError("Return quantity changed or exceeds the unreturned sold quantity", 409);
    }
    if (/sales_return_receivable_offset_invalid/i.test(message)) {
      throw new SalesReturnError("Customer receivable balance changed before this return completed. Refresh and retry.", 409);
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new SalesReturnError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }

  return {
    created: true as const,
    replayed: false as const,
    returnId,
    returnNumber,
    creditNote,
    creditNoteNumber: creditNote,
    refundPaise: calculated.refundPaise,
    receivableOffsetPaise,
    grossPaise: calculated.grossPaise,
    taxablePaise: calculated.taxablePaise,
    taxPaise: calculated.taxPaise,
    cgstPaise: calculated.cgstPaise,
    sgstPaise: calculated.sgstPaise,
    igstPaise: calculated.igstPaise,
    discountPaise: calculated.discountPaise,
    costPaise: returnedCostPaise,
    paidQuantity: paidUnitsReturned,
    freeQuantity: freeUnitsReturned,
    disposition,
  };
}

export const OFFLINE_REFUND_PAYOUT_MODES = ["cash", "upi", "card", "bank_transfer"] as const;
export type OfflineRefundPayoutMode = typeof OFFLINE_REFUND_PAYOUT_MODES[number];

/**
 * Settles `2120` Customer Refunds Payable (`refund_payouts`) for a completed counter POS return
 * OR a delivered online COD order return (`COD-OD-08` Approved Option A).
 * Strictly enforces a non-delivery actor and never modifies `1120`, `cod_collections`, or `cod_remittances`.
 */
type ExistingRefundPayoutRow = {
  id: number;
  payoutNumber: string;
  salesReturnId: number;
  amountPaise: number;
  paymentMode: string;
  referenceNumber: string;
  payoutDate: string;
  notes: string;
  status: string;
  requestFingerprint: string;
  proofDocumentId?: number | null;
};

async function findExistingRefundPayoutPg(db: DbClient | DbTransaction, vendorId: number, idempotencyKey: string) {
  return db.queryOne<ExistingRefundPayoutRow>(`
    SELECT id, payout_number AS "payoutNumber", sales_return_id AS "salesReturnId",
      amount_paise AS "amountPaise", payment_mode AS "paymentMode", reference_number AS "referenceNumber",
      payout_date AS "payoutDate", notes, status, request_fingerprint AS "requestFingerprint",
      proof_document_id AS "proofDocumentId"
    FROM refund_payouts
    WHERE vendor_id = $1 AND idempotency_key = $2
    LIMIT 1
  `, [vendorId, idempotencyKey]);
}

async function recordOfflineRefundPayoutPg(input: {
  db: DbClient | DbTransaction;
  vendorId: number;
  actorProfileId: number;
  salesReturnId: number;
  amountPaise: number;
  paymentMode: OfflineRefundPayoutMode;
  referenceNumber: string;
  payoutDate: string;
  proofDocumentId: number | null;
  notes: string;
  idempotencyKey: string;
  requestId: string;
}) {
  const {
    db, vendorId, actorProfileId, salesReturnId, amountPaise, paymentMode,
    referenceNumber, payoutDate, proofDocumentId, notes, idempotencyKey, requestId,
  } = input;

  const actorRow = await db.queryOne<{ id: number; role: string; status: string; isDeliveryAgent: boolean }>(`
    SELECT ap.id, ap.role, ap.status,
      EXISTS (SELECT 1 FROM delivery_agents da WHERE da.profile_id = ap.id) AS "isDeliveryAgent"
    FROM account_profiles ap
    WHERE ap.id = $1
    LIMIT 1
  `, [actorProfileId]);
  if (!actorRow || actorRow.status !== "active" || actorRow.role === "delivery" || actorRow.isDeliveryAgent) {
    throw new SalesReturnError("Delivery agents cannot disburse customer refund payouts", 403);
  }

  if (proofDocumentId !== null) {
    const doc = await db.queryOne<{ id: number }>(`
      SELECT id FROM stored_documents
      WHERE id = $1 AND owner_profile_id = $2 AND vendor_id = $3 AND purpose = 'refund_payout_proof'
        AND status = 'active' AND malware_status = 'content_validated'
      LIMIT 1
    `, [proofDocumentId, actorProfileId, vendorId]);
    if (!doc) {
      throw new SalesReturnError("Refund payout proof document could not be verified", 403);
    }
  }

  const fingerprint = await sha256Hex(JSON.stringify({
    vendorId, salesReturnId, amountPaise, paymentMode, referenceNumber, payoutDate, proofDocumentId, notes,
  }));

  const quickPrior = await findExistingRefundPayoutPg(db, vendorId, idempotencyKey);
  if (quickPrior) {
    if (quickPrior.requestFingerprint !== fingerprint) {
      throw new SalesReturnError("This idempotency key was already used for a different refund payout", 409);
    }
    return { payout: quickPrior, replayed: true as const };
  }

  try {
    return await runInPgSalesReturnTx(db, async (tx) => {
      const sr = await tx.queryOne<{
        id: number;
        returnNumber: string;
        sourceType: string;
        sourceId: number;
        returnCategory: string;
        status: string;
        refundPaise: number;
        receivableOffsetPaise: number;
      }>(`
        SELECT sr.id, sr.return_number AS "returnNumber", sr.source_type AS "sourceType", sr.source_id AS "sourceId",
          sr.return_category AS "returnCategory", sr.status, sr.refund_paise AS "refundPaise",
          sr.receivable_offset_paise AS "receivableOffsetPaise"
        FROM sales_returns sr
        WHERE sr.id = $1 AND sr.vendor_id = $2
        FOR UPDATE
      `, [salesReturnId, vendorId]);

      const existing = await findExistingRefundPayoutPg(tx, vendorId, idempotencyKey);
      if (existing) {
        if (existing.requestFingerprint !== fingerprint) {
          throw new SalesReturnError("This idempotency key was already used for a different refund payout", 409);
        }
        return { payout: existing, replayed: true as const };
      }

      if (!sr) {
        throw new SalesReturnError("Sales return was not found", 404);
      }
      if (sr.returnCategory !== "post_delivery_return" || sr.status !== "completed") {
        throw new SalesReturnError("Only completed post-delivery sales returns support refund payouts", 409);
      }
      if (sr.sourceType === "online") {
        const codOrder = await tx.queryOne<{ id: number }>(`
          SELECT id FROM orders
          WHERE id = $1 AND vendor_id = $2 AND payment_method = 'cod' AND delivery_status = 'delivered'
          LIMIT 1
        `, [sr.sourceId, vendorId]);
        if (!codOrder) {
          throw new SalesReturnError(
            "Online prepaid returns use Razorpay provider refunds; only delivered COD online returns allow cash/bank payout",
            409,
          );
        }
      } else if (sr.sourceType !== "offline") {
        throw new SalesReturnError("Sales return source channel does not support cash/bank refund payouts", 409);
      }

      const paidRow = await tx.queryOne<{ priorPaidPaise: number }>(`
        SELECT COALESCE(SUM(rp.amount_paise), 0)::bigint AS "priorPaidPaise"
        FROM refund_payouts rp
        WHERE rp.sales_return_id = $1 AND rp.vendor_id = $2 AND rp.status = 'completed'
      `, [sr.id, vendorId]);

      const refundableCapPaise = Math.max(0, Number(sr.refundPaise) - Number(sr.receivableOffsetPaise ?? 0));
      const remainingPayablePaise = Math.max(0, refundableCapPaise - Number(paidRow?.priorPaidPaise ?? 0));
      if (remainingPayablePaise <= 0) {
        throw new SalesReturnError("This sales return has already been fully settled", 409);
      }
      if (amountPaise > remainingPayablePaise) {
        throw new SalesReturnError("Payout amount exceeds the remaining customer refund payable balance", 409);
      }

      let accountingMode;
      try {
        accountingMode = await resolveVendorAccountingMode(tx, vendorId, payoutDate);
      } catch (error) {
        if (error instanceof GlDomainError) {
          throw new SalesReturnError(error.message, error.status);
        }
        throw error;
      }
      if (accountingMode.mode === "gl") {
        throw new SalesReturnError("GL accounting mode is not yet enabled on PostgreSQL for refund payouts", 409);
      }
      assertNoLegacyDualPosting(accountingMode.mode, "legacy", "offline refund payout");

      const payoutNumber = `RPO-${payoutDate.replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
      const inserted = await tx.queryOne<{ id: number }>(`
        INSERT INTO refund_payouts
          (payout_number, vendor_id, sales_return_id, idempotency_key, request_fingerprint,
           payment_mode, amount_paise, reference_number, payout_date, proof_document_id, notes, status, created_by_profile_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11, 'completed', $12)
        RETURNING id
      `, [
        payoutNumber, vendorId, salesReturnId, idempotencyKey, fingerprint,
        paymentMode, amountPaise, referenceNumber, payoutDate, proofDocumentId, notes, actorProfileId,
      ]);
      const payoutId = inserted?.id;
      if (!payoutId || !Number.isInteger(payoutId) || payoutId < 1) {
        throw new Error("Refund payout identifier could not be created");
      }

      const creditAccount = paymentMode === "cash" ? "CASH_ON_HAND" : "BANK_CLEARING";
      await tx.execute(`
        INSERT INTO ledger_entries
          (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
           reference_type, reference_id, created_by_profile_id)
        VALUES
          ($1, 'CUSTOMER_REFUNDS', $2::date, $3, $4, 0, 'refund_payout', $5, $6),
          ($1, $7, $2::date, $8, 0, $4, 'refund_payout', $5, $6)
      `, [
        vendorId,
        payoutDate,
        `Counter refund payout ${payoutNumber} (${sr.returnNumber})`,
        amountPaise,
        payoutId,
        actorProfileId,
        creditAccount,
        `Paid ${payoutNumber} (${paymentMode})`,
      ]);

      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: "refund_payout.completed",
        entityType: "refund_payout",
        entityId: payoutId,
        after: {
          payoutNumber,
          salesReturnId,
          amountPaise,
          paymentMode,
          referenceNumber,
          payoutDate,
          accountingMode: accountingMode.mode,
        },
        reason: notes || `Counter refund payout for ${sr.returnNumber}`,
        requestId,
      });

      const saved = await findExistingRefundPayoutPg(tx, vendorId, idempotencyKey);
      if (!saved) throw new Error("Refund payout could not be loaded");
      return { payout: saved, replayed: false as const };
    });
  } catch (error) {
    if (error instanceof SalesReturnError) throw error;
    const raced = await findExistingRefundPayoutPg(db, vendorId, idempotencyKey).catch(() => null);
    if (raced) {
      if (raced.requestFingerprint !== fingerprint) {
        throw new SalesReturnError("This idempotency key was already used for a different refund payout", 409);
      }
      return { payout: raced, replayed: true as const };
    }
    if (isPgDomainTriggerError(error) || isPgUniqueViolation(error)) {
      throw new SalesReturnError("Refund payable balance changed while saving payout. Refresh and retry.", 409);
    }
    throw error;
  }
}

export async function recordOfflineRefundPayout(input: {
  db: SalesReturnDb;
  vendorId: number;
  actorProfileId: number;
  salesReturnId: number;
  amountPaise: number;
  paymentMode: unknown;
  referenceNumber?: unknown;
  payoutDate?: unknown;
  proofDocumentId?: unknown;
  notes?: unknown;
  idempotencyKey: string;
  requestId?: string;
}) {
  const { db, vendorId, actorProfileId, requestId = "" } = input;
  const salesReturnId = Number(input.salesReturnId);
  const amountPaise = Number(input.amountPaise);
  const paymentMode = String(input.paymentMode ?? "").trim().toLowerCase() as OfflineRefundPayoutMode;
  const referenceNumber = String(input.referenceNumber ?? "").trim().slice(0, 80);
  const payoutDate = String(input.payoutDate ?? istDateString()).trim();
  const notes = String(input.notes ?? "").trim().slice(0, 300);
  const idempotencyKey = String(input.idempotencyKey ?? "").trim();

  let proofDocumentId: number | null = null;
  if (input.proofDocumentId !== undefined && input.proofDocumentId !== null && input.proofDocumentId !== "") {
    const parsedProof = Number(input.proofDocumentId);
    if (!Number.isInteger(parsedProof) || parsedProof < 1) {
      throw new SalesReturnError("Refund payout proof document ID is invalid", 400);
    }
    proofDocumentId = parsedProof;
  }

  if (!Number.isInteger(salesReturnId) || salesReturnId < 1) {
    throw new SalesReturnError("Sales return reference is invalid", 400);
  }
  if (!Number.isInteger(amountPaise) || amountPaise < 1 || amountPaise > 1_000_000_000) {
    throw new SalesReturnError("Refund payout amount is invalid", 400);
  }
  if (!OFFLINE_REFUND_PAYOUT_MODES.includes(paymentMode)) {
    throw new SalesReturnError("Refund payout payment mode is invalid", 400);
  }
  if (paymentMode !== "cash" && referenceNumber.length < 3) {
    throw new SalesReturnError("A payment reference is required for non-cash refund payouts", 400);
  }
  if (!isStrictIsoDate(payoutDate) || payoutDate > istDateString()) {
    throw new SalesReturnError("Payout date must be a valid calendar date not in the future", 400);
  }
  if (idempotencyKey.length < 8 || idempotencyKey.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
    throw new SalesReturnError("A valid idempotency key is required", 400);
  }

  if (isPgSalesReturnDb(db)) {
    return recordOfflineRefundPayoutPg({
      db,
      vendorId,
      actorProfileId,
      salesReturnId,
      amountPaise,
      paymentMode,
      referenceNumber,
      payoutDate,
      proofDocumentId,
      notes,
      idempotencyKey,
      requestId,
    });
  }

  // COD-OD-08: Delivery agents / riders must never pay customer refunds from unremitted COD cash.
  const actorRow = await db.prepare(`
    SELECT ap.id, ap.role, ap.status,
      EXISTS (SELECT 1 FROM delivery_agents da WHERE da.profile_id = ap.id) AS isDeliveryAgent
    FROM account_profiles ap
    WHERE ap.id = ?
    LIMIT 1
  `).bind(actorProfileId).first<{ id: number; role: string; status: string; isDeliveryAgent: number }>();
  if (!actorRow || actorRow.status !== "active" || actorRow.role === "delivery" || Number(actorRow.isDeliveryAgent) === 1) {
    throw new SalesReturnError("Delivery agents cannot disburse customer refund payouts", 403);
  }

  if (proofDocumentId !== null) {
    const doc = await db.prepare(`
      SELECT id FROM stored_documents
      WHERE id = ? AND owner_profile_id = ? AND vendor_id = ? AND purpose = 'refund_payout_proof'
        AND status = 'active' AND malware_status = 'content_validated'
      LIMIT 1
    `).bind(proofDocumentId, actorProfileId, vendorId).first<{ id: number }>();
    if (!doc) {
      throw new SalesReturnError("Refund payout proof document could not be verified", 403);
    }
  }

  let accountingMode;
  try {
    accountingMode = await resolveVendorAccountingMode(db, vendorId, payoutDate);
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new SalesReturnError(error.message, error.status);
    }
    throw error;
  }

  const fingerprint = await sha256Hex(JSON.stringify({
    vendorId, salesReturnId, amountPaise, paymentMode, referenceNumber, payoutDate, proofDocumentId, notes,
  }));
  const hasProofColumn = await hasTableColumn(db, "refund_payouts", "proof_document_id");
  const findExisting = async () => db.prepare(`
    SELECT id, payout_number AS payoutNumber, sales_return_id AS salesReturnId,
      amount_paise AS amountPaise, payment_mode AS paymentMode, reference_number AS referenceNumber,
      payout_date AS payoutDate, notes, status, request_fingerprint AS requestFingerprint
      ${hasProofColumn ? ", proof_document_id AS proofDocumentId" : ""}
    FROM refund_payouts
    WHERE vendor_id = ? AND idempotency_key = ?
    LIMIT 1
  `).bind(vendorId, idempotencyKey).first<{
    id: number; payoutNumber: string; salesReturnId: number; amountPaise: number;
    paymentMode: string; referenceNumber: string; payoutDate: string; notes: string;
    status: string; requestFingerprint: string; proofDocumentId?: number | null;
  }>();

  const existing = await findExisting();
  if (existing) {
    if (existing.requestFingerprint !== fingerprint) {
      throw new SalesReturnError("This idempotency key was already used for a different refund payout", 409);
    }
    return { payout: existing, replayed: true as const };
  }

  const sr = await db.prepare(`
    SELECT sr.id, sr.return_number AS returnNumber, sr.source_type AS sourceType, sr.source_id AS sourceId,
      sr.return_category AS returnCategory, sr.status, sr.refund_paise AS refundPaise,
      sr.receivable_offset_paise AS receivableOffsetPaise,
      COALESCE((SELECT SUM(rp.amount_paise) FROM refund_payouts rp
        WHERE rp.sales_return_id = sr.id AND rp.vendor_id = sr.vendor_id AND rp.status = 'completed'), 0) AS priorPaidPaise
    FROM sales_returns sr
    WHERE sr.id = ? AND sr.vendor_id = ?
    LIMIT 1
  `).bind(salesReturnId, vendorId).first<{
    id: number; returnNumber: string; sourceType: string; sourceId: number; returnCategory: string;
    status: string; refundPaise: number; receivableOffsetPaise: number; priorPaidPaise: number;
  }>();
  if (!sr) {
    throw new SalesReturnError("Sales return was not found", 404);
  }
  if (sr.returnCategory !== "post_delivery_return" || sr.status !== "completed") {
    throw new SalesReturnError("Only completed post-delivery sales returns support refund payouts", 409);
  }
  if (sr.sourceType === "online") {
    const codOrder = await db.prepare(`
      SELECT id FROM orders
      WHERE id = ? AND vendor_id = ? AND payment_method = 'cod' AND delivery_status = 'delivered'
      LIMIT 1
    `).bind(sr.sourceId, vendorId).first<{ id: number }>();
    if (!codOrder) {
      throw new SalesReturnError("Online prepaid returns use Razorpay provider refunds; only delivered COD online returns allow cash/bank payout", 409);
    }
  } else if (sr.sourceType !== "offline") {
    throw new SalesReturnError("Sales return source channel does not support cash/bank refund payouts", 409);
  }

  const refundableCapPaise = Math.max(0, Number(sr.refundPaise) - Number(sr.receivableOffsetPaise ?? 0));
  const remainingPayablePaise = Math.max(0, refundableCapPaise - Number(sr.priorPaidPaise ?? 0));
  if (remainingPayablePaise <= 0) {
    throw new SalesReturnError("This sales return has already been fully settled", 409);
  }
  if (amountPaise > remainingPayablePaise) {
    throw new SalesReturnError("Payout amount exceeds the remaining customer refund payable balance", 409);
  }

  const payoutId = await allocateEntityId(db, "refund_payouts");
  const payoutNumber = `RPO-${payoutDate.replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  const accountingStatements: D1PreparedStatement[] = [];
  if (accountingMode.mode === "gl") {
    assertNoLegacyDualPosting(accountingMode.mode, "gl", "offline refund payout");
    try {
      const glPrepared = await prepareOfflineRefundPayoutGlStatements({
        db,
        vendorId,
        actorProfileId,
        payoutId,
        payoutNumber,
        payoutDate,
        returnNumber: sr.returnNumber,
        paymentMode,
        amountPaise,
        referenceNumber,
        idempotencyKey,
        requestId,
      });
      accountingStatements.push(...glPrepared.statements);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new SalesReturnError(error.message, error.status);
      }
      throw error;
    }
  } else {
    assertNoLegacyDualPosting(accountingMode.mode, "legacy", "offline refund payout");
    const creditAccount = paymentMode === "cash" ? "CASH_ON_HAND" : "BANK_CLEARING";
    accountingStatements.push(
      db.prepare(`
        INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
          reference_type, reference_id, created_by_profile_id)
        VALUES (?, 'CUSTOMER_REFUNDS', ?, ?, ?, 0, 'refund_payout', ?, ?)
      `).bind(vendorId, payoutDate, `Counter refund payout ${payoutNumber} (${sr.returnNumber})`, amountPaise, payoutId, actorProfileId),
      db.prepare(`
        INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
          reference_type, reference_id, created_by_profile_id)
        VALUES (?, ?, ?, ?, 0, ?, 'refund_payout', ?, ?)
      `).bind(vendorId, creditAccount, payoutDate, `Paid ${payoutNumber} (${paymentMode})`, amountPaise, payoutId, actorProfileId),
    );
  }

  const audit = await prepareAuditEventStatement({
    vendorId,
    actorProfileId,
    action: "refund_payout.completed",
    entityType: "refund_payout",
    entityId: payoutId,
    after: {
      payoutNumber,
      salesReturnId,
      amountPaise,
      paymentMode,
      referenceNumber,
      payoutDate,
      accountingMode: accountingMode.mode,
    },
    reason: notes || `Counter refund payout for ${sr.returnNumber}`,
    requestId,
  }, db);

  try {
    await db.batch([
      hasProofColumn
        ? db.prepare(`
            INSERT INTO refund_payouts
              (id, payout_number, vendor_id, sales_return_id, idempotency_key, request_fingerprint,
               payment_mode, amount_paise, reference_number, payout_date, proof_document_id, notes, status, created_by_profile_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)
          `).bind(
            payoutId, payoutNumber, vendorId, salesReturnId, idempotencyKey, fingerprint,
            paymentMode, amountPaise, referenceNumber, payoutDate, proofDocumentId, notes, actorProfileId,
          )
        : db.prepare(`
            INSERT INTO refund_payouts
              (id, payout_number, vendor_id, sales_return_id, idempotency_key, request_fingerprint,
               payment_mode, amount_paise, reference_number, payout_date, notes, status, created_by_profile_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)
          `).bind(
            payoutId, payoutNumber, vendorId, salesReturnId, idempotencyKey, fingerprint,
            paymentMode, amountPaise, referenceNumber, payoutDate, notes, actorProfileId,
          ),
      ...accountingStatements,
      audit,
    ]);
  } catch (error) {
    const raced = await findExisting().catch(() => null);
    if (raced) {
      if (raced.requestFingerprint !== fingerprint) {
        throw new SalesReturnError("This idempotency key was already used for a different refund payout", 409);
      }
      return { payout: raced, replayed: true as const };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/refund_payout_invalid/i.test(message)) {
      throw new SalesReturnError("Refund payable balance changed while saving payout. Refresh and retry.", 409);
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new SalesReturnError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }

  const saved = await findExisting();
  if (!saved) throw new Error("Refund payout could not be loaded");
  return { payout: saved, replayed: false as const };
}
