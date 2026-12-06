import type { DbClient, DbTransaction } from "../db/client.ts";
import { appendAuditEvent, appendAuditEventInTransaction } from "./audit.ts";
import { istDateString } from "./date-controls.ts";
import { resolveVendorAccountingMode } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import { buildRequestFingerprint, GlDomainError, hasTableColumn, isUniqueConstraintError } from "./gl-shared.ts";
import { validateSupplierReturn } from "./operations-controls.ts";
import { prepareSupplierReturnGlStatements } from "./procurement-gl.ts";
import { resolveProcurementTaxContext, splitTaxPaiseBySupplyType } from "./procurement-gst.ts";
import { RETURNABLE_PURCHASE_STATUSES } from "./purchase-status.ts";
import { allocateEntityId } from "./sequence.ts";

export type SupplierReturnDb = D1Database | DbClient | DbTransaction;

function isPgSupplierReturnDb(db: SupplierReturnDb): db is DbClient | DbTransaction {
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

async function runInOptionalPgReadOnly<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (isPgTransaction(db)) {
    return fn(db);
  }
  return db.transaction(fn, { isolationLevel: "repeatable_read", readOnly: true });
}

export type ReturnablePurchase = {
  purchaseOrderItemId: number;
  purchaseOrderId: number;
  inventoryId: number;
  productId: number;
  productName: string;
  batchNumber: string;
  purchasedQuantity: number;
  paidQuantity: number;
  freeQuantity: number;
  gstPercent: number;
  purchasePricePaise: number;
  purchaseNumber: string;
  supplierId: number;
  supplierName: string;
  currentQuantity: number;
  returnedQuantity: number;
  returnedFreeQuantity: number;
};

type SupplierReturnInput = {
  db: SupplierReturnDb;
  vendorId: number;
  actorProfileId: number;
  purchaseOrderItemId: number;
  quantity: number;
  freeQuantity?: number;
  reason: string;
  idempotencyKey?: string;
  requestId?: string;
};

type SupplierReturnItem = {
  id: number;
  purchaseOrderId: number;
  inventoryId: number;
  purchasePricePaise: number;
  gstPercent: number;
  receivedQuantity: number;
  receivedFreeQuantity: number;
  lineTaxablePaise: number;
  lineTaxPaise: number;
  orderedQuantity: number;
  purchasedQuantity: number;
  supplierId: number;
  supplierName: string;
  supplierGstin: string;
  supplierMasterGstNumber: string;
  vendorGstNumber: string;
  placeOfSupplyStateCode: string;
  supplyType: string;
  quarantineStatus: string;
  currentQuantity: number;
  currentFreeQuantity: number;
  returnedQuantity: number;
  returnedFreeQuantity: number;
};

export class PurchaseLifecycleError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "PurchaseLifecycleError";
    this.status = status;
  }
}

function cumulativeProRataAmount(totalPaise: number, cumulativeQty: number, totalQty: number): number {
  if (totalPaise <= 0 || cumulativeQty <= 0 || totalQty <= 0) return 0;
  if (cumulativeQty >= totalQty) return totalPaise;
  const total = BigInt(totalPaise);
  const qty = BigInt(cumulativeQty);
  const denom = BigInt(totalQty);
  return Number((total * qty + denom / BigInt(2)) / denom);
}

export async function listReturnablePurchases(db: SupplierReturnDb, vendorId: number): Promise<ReturnablePurchase[]> {
  if (isPgSupplierReturnDb(db)) {
    return runInOptionalPgReadOnly(db, async (tx) => {
      const result = await tx.query<ReturnablePurchase>(
        `
          SELECT
            item.id AS "purchaseOrderItemId",
            item.purchase_order_id AS "purchaseOrderId",
            item.inventory_id AS "inventoryId",
            item.product_id AS "productId",
            p.name AS "productName",
            item.batch_number AS "batchNumber",
            (item.received_quantity + item.received_free_quantity)::int AS "purchasedQuantity",
            item.received_quantity::int AS "paidQuantity",
            item.received_free_quantity::int AS "freeQuantity",
            COALESCE(item.gst_percent, 0)::int AS "gstPercent",
            item.purchase_price_paise AS "purchasePricePaise",
            po.purchase_number AS "purchaseNumber",
            po.supplier_id AS "supplierId",
            s.business_name AS "supplierName",
            i.quantity::int AS "currentQuantity",
            COALESCE((
              SELECT SUM(ri.quantity)::int
              FROM supplier_return_items ri
              JOIN supplier_returns r ON r.id = ri.supplier_return_id
              WHERE ri.purchase_order_item_id = item.id AND r.status <> 'cancelled'
            ), 0) AS "returnedQuantity",
            COALESCE((
              SELECT SUM(ri.free_quantity)::int
              FROM supplier_return_items ri
              JOIN supplier_returns r ON r.id = ri.supplier_return_id
              WHERE ri.purchase_order_item_id = item.id AND r.status <> 'cancelled'
            ), 0) AS "returnedFreeQuantity"
          FROM purchase_order_items item
          JOIN purchase_orders po ON po.id = item.purchase_order_id
          JOIN suppliers s ON s.id = po.supplier_id
          JOIN products p ON p.id = item.product_id
          JOIN pharmacy_inventory i ON i.id = item.inventory_id
          WHERE po.vendor_id = $1
            AND po.status IN ($2, $3, $4)
            AND i.quantity > 0
            AND item.received_quantity + item.received_free_quantity > 0
          ORDER BY po.invoice_date DESC, item.id DESC
          LIMIT 250
        `,
        [vendorId, ...RETURNABLE_PURCHASE_STATUSES],
      );
      return result.rows;
    });
  }

  const d1 = db;
  const result = await d1.prepare(`SELECT item.id AS purchaseOrderItemId,item.purchase_order_id AS purchaseOrderId,
    item.inventory_id AS inventoryId,item.product_id AS productId,p.name AS productName,
    item.batch_number AS batchNumber,
    item.received_quantity + item.received_free_quantity AS purchasedQuantity,
    item.received_quantity AS paidQuantity,
    item.received_free_quantity AS freeQuantity,
    COALESCE(item.gst_percent, 0) AS gstPercent,
    item.purchase_price_paise AS purchasePricePaise,po.purchase_number AS purchaseNumber,
    po.supplier_id AS supplierId,s.business_name AS supplierName,i.quantity AS currentQuantity,
    COALESCE((SELECT SUM(ri.quantity) FROM supplier_return_items ri JOIN supplier_returns r ON r.id=ri.supplier_return_id
      WHERE ri.purchase_order_item_id=item.id AND r.status<>'cancelled'),0) AS returnedQuantity,
    COALESCE((SELECT SUM(ri.free_quantity) FROM supplier_return_items ri JOIN supplier_returns r ON r.id=ri.supplier_return_id
      WHERE ri.purchase_order_item_id=item.id AND r.status<>'cancelled'),0) AS returnedFreeQuantity
    FROM purchase_order_items item JOIN purchase_orders po ON po.id=item.purchase_order_id
    JOIN suppliers s ON s.id=po.supplier_id JOIN products p ON p.id=item.product_id
    JOIN pharmacy_inventory i ON i.id=item.inventory_id
    WHERE po.vendor_id=? AND po.status IN (?,?,?) AND i.quantity>0
      AND item.received_quantity + item.received_free_quantity > 0
    ORDER BY po.invoice_date DESC,item.id DESC LIMIT 250`)
    .bind(vendorId, ...RETURNABLE_PURCHASE_STATUSES).all<ReturnablePurchase>();
  return result.results;
}

type ExistingSupplierReturnRow = {
  returnNumber: string;
  debitNoteNumber: string;
  taxablePaise: number;
  taxPaise: number;
  totalPaise: number;
  requestFingerprint: string;
};

async function findExistingSupplierReturnPg(
  db: DbClient | DbTransaction,
  vendorId: number,
  idempotencyKey: string,
): Promise<ExistingSupplierReturnRow | null> {
  return db.queryOne<ExistingSupplierReturnRow>(
    `
      SELECT
        return_number AS "returnNumber",
        debit_note_number AS "debitNoteNumber",
        taxable_paise AS "taxablePaise",
        tax_paise AS "taxPaise",
        total_paise AS "totalPaise",
        request_fingerprint AS "requestFingerprint"
      FROM supplier_returns
      WHERE vendor_id = $1 AND idempotency_key = $2
      LIMIT 1
    `,
    [vendorId, idempotencyKey],
  );
}

function replayExistingSupplierReturn(
  existing: ExistingSupplierReturnRow,
  returnFingerprint: string,
  freeQuantity: number,
) {
  if (existing.requestFingerprint !== returnFingerprint) {
    throw new PurchaseLifecycleError("This idempotency key was already used for a different supplier return", 409);
  }
  return {
    created: true as const,
    replayed: true as const,
    returnNumber: existing.returnNumber,
    debitNoteNumber: existing.debitNoteNumber,
    taxablePaise: Number(existing.taxablePaise),
    taxPaise: Number(existing.taxPaise),
    totalPaise: Number(existing.totalPaise),
    freeQuantity,
  };
}

async function completeSupplierReturnPg(
  db: DbClient | DbTransaction,
  params: {
    vendorId: number;
    actorProfileId: number;
    purchaseOrderItemId: number;
    quantity: number;
    freeQuantity: number;
    reason: string;
    entryDate: string;
    idempotencyKey: string;
    returnFingerprint: string;
    requestId: string;
  },
) {
  const {
    vendorId,
    actorProfileId,
    purchaseOrderItemId,
    quantity,
    freeQuantity,
    reason,
    entryDate,
    idempotencyKey,
    returnFingerprint,
    requestId,
  } = params;

  if (idempotencyKey) {
    const existing = await findExistingSupplierReturnPg(db, vendorId, idempotencyKey);
    if (existing) {
      return replayExistingSupplierReturn(existing, returnFingerprint, freeQuantity);
    }
  }

  try {
    return await runInOptionalPgTransaction(db, async (tx) => {
      const item = await tx.queryOne<SupplierReturnItem>(
        `
          SELECT
            item.id,
            item.purchase_order_id AS "purchaseOrderId",
            item.inventory_id AS "inventoryId",
            item.purchase_price_paise AS "purchasePricePaise",
            COALESCE(item.gst_percent, 0)::int AS "gstPercent",
            item.received_quantity::int AS "receivedQuantity",
            item.received_free_quantity::int AS "receivedFreeQuantity",
            COALESCE(item.taxable_paise, item.purchase_price_paise * item.received_quantity) AS "lineTaxablePaise",
            COALESCE(item.tax_paise, 0) AS "lineTaxPaise",
            COALESCE(item.quantity, item.received_quantity)::int AS "orderedQuantity",
            (item.received_quantity + item.received_free_quantity)::int AS "purchasedQuantity",
            po.supplier_id AS "supplierId",
            COALESCE(s.business_name, 'Supplier') AS "supplierName",
            COALESCE(po.supplier_gstin, '') AS "supplierGstin",
            COALESCE(s.gst_number, '') AS "supplierMasterGstNumber",
            COALESCE(v.gst_number, '') AS "vendorGstNumber",
            COALESCE(po.place_of_supply_state_code, '') AS "placeOfSupplyStateCode",
            COALESCE(po.supply_type, '') AS "supplyType",
            COALESCE(i.quarantine_status, 'available') AS "quarantineStatus",
            i.quantity::int AS "currentQuantity",
            COALESCE(i.free_quantity, 0)::int AS "currentFreeQuantity",
            COALESCE((
              SELECT SUM(ri.quantity)::int
              FROM supplier_return_items ri
              JOIN supplier_returns r ON r.id = ri.supplier_return_id
              WHERE ri.purchase_order_item_id = item.id AND r.status <> 'cancelled'
            ), 0) AS "returnedQuantity",
            COALESCE((
              SELECT SUM(ri.free_quantity)::int
              FROM supplier_return_items ri
              JOIN supplier_returns r ON r.id = ri.supplier_return_id
              WHERE ri.purchase_order_item_id = item.id AND r.status <> 'cancelled'
            ), 0) AS "returnedFreeQuantity"
          FROM purchase_order_items item
          JOIN purchase_orders po ON po.id = item.purchase_order_id
          JOIN suppliers s ON s.id = po.supplier_id
          JOIN vendors v ON v.id = po.vendor_id
          JOIN pharmacy_inventory i ON i.id = item.inventory_id
          WHERE item.id = $1
            AND po.vendor_id = $2
            AND po.status IN ($3, $4, $5)
            AND item.received_quantity + item.received_free_quantity > 0
          FOR UPDATE OF po, item, i
        `,
        [purchaseOrderItemId, vendorId, ...RETURNABLE_PURCHASE_STATUSES],
      );
      if (idempotencyKey) {
        const existingInTx = await findExistingSupplierReturnPg(tx, vendorId, idempotencyKey);
        if (existingInTx) {
          return replayExistingSupplierReturn(existingInTx, returnFingerprint, freeQuantity);
        }
      }
      if (!item) throw new PurchaseLifecycleError("Received purchase item not found", 404);

      const totalReturnQty = quantity + freeQuantity;
      try {
        validateSupplierReturn({
          quantity: totalReturnQty,
          currentQuantity: item.currentQuantity,
          purchasedQuantity: item.purchasedQuantity,
          returnedQuantity: item.returnedQuantity + item.returnedFreeQuantity,
        });
      } catch (error) {
        throw new PurchaseLifecycleError(error instanceof Error ? error.message : "Return quantity is invalid", 409);
      }
      const returnablePaid = Math.max(0, Number(item.receivedQuantity) - Number(item.returnedQuantity));
      const returnableFree = Math.max(0, Number(item.receivedFreeQuantity) - Number(item.returnedFreeQuantity));
      if (quantity > returnablePaid) {
        throw new PurchaseLifecycleError(
          returnableFree > 0
            ? `Paid return quantity exceeds returnable paid stock (${returnableFree} free units must be returned via freeQuantity at zero cost)`
            : "Return quantity exceeds returnable paid stock",
          409,
        );
      }
      if (freeQuantity > returnableFree || freeQuantity > Number(item.currentFreeQuantity)) {
        throw new PurchaseLifecycleError("Free return quantity exceeds remaining received free stock on hand", 409);
      }

      const orderedQty = Math.max(1, Number(item.orderedQuantity));
      const orderedTaxable = Number(item.lineTaxablePaise) > 0
        ? Number(item.lineTaxablePaise)
        : Number(item.purchasePricePaise) * orderedQty;
      const orderedTax = Number(item.lineTaxPaise) > 0 || Number(item.gstPercent) === 0
        ? Number(item.lineTaxPaise)
        : Number((BigInt(orderedTaxable) * BigInt(item.gstPercent) + BigInt(50)) / BigInt(100));

      const priorPaid = Number(item.returnedQuantity);
      const nextPaid = priorPaid + quantity;
      const taxablePaise = quantity > 0
        ? cumulativeProRataAmount(orderedTaxable, nextPaid, orderedQty) - cumulativeProRataAmount(orderedTaxable, priorPaid, orderedQty)
        : 0;
      const taxPaise = quantity > 0
        ? cumulativeProRataAmount(orderedTax, nextPaid, orderedQty) - cumulativeProRataAmount(orderedTax, priorPaid, orderedQty)
        : 0;
      const totalPaise = taxablePaise + taxPaise;

      let accountingMode: Awaited<ReturnType<typeof resolveVendorAccountingMode>>;
      let taxContext: ReturnType<typeof resolveProcurementTaxContext>;
      try {
        accountingMode = await resolveVendorAccountingMode(tx, vendorId, entryDate);
        taxContext = resolveProcurementTaxContext({
          supplierGstin: item.supplierGstin || item.supplierMasterGstNumber,
          vendorGstin: item.vendorGstNumber,
          placeOfSupplyStateCode: item.placeOfSupplyStateCode,
          supplyType: item.supplyType,
          taxPaise,
          requireForGl: accountingMode.mode === "gl",
        });
      } catch (error) {
        if (error instanceof GlDomainError) {
          throw new PurchaseLifecycleError(error.message, error.status);
        }
        throw error;
      }
      if (accountingMode.mode === "gl") {
        throw new PurchaseLifecycleError(
          "PostgreSQL GL supplier return posting is deferred while gl_enabled=0",
          409,
        );
      }
      const gstSplit = splitTaxPaiseBySupplyType(taxPaise, taxContext.supplyType);

      const nonce = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const returnNumber = `SRET-${nonce}`;
      const debitNoteNumber = `DN-${nonce}`;

      const insertedReturn = await tx.queryOne<{ id: number }>(
        `
          INSERT INTO supplier_returns (
            return_number, vendor_id, supplier_id, purchase_order_id, debit_note_number, reason,
            idempotency_key, request_fingerprint, supplier_gstin, place_of_supply_state_code, supply_type,
            taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise, status, created_by_profile_id
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'completed', $18)
          RETURNING id
        `,
        [
          returnNumber, vendorId, item.supplierId, item.purchaseOrderId, debitNoteNumber, reason,
          idempotencyKey, returnFingerprint, taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
          taxablePaise, gstSplit.cgstPaise, gstSplit.sgstPaise, gstSplit.igstPaise, taxPaise, totalPaise, actorProfileId,
        ],
      );
      if (!insertedReturn) {
        throw new Error("Supplier return could not be inserted");
      }
      const returnId = insertedReturn.id;

      await tx.execute(
        `
          INSERT INTO supplier_return_items (
            supplier_return_id, purchase_order_item_id, inventory_id, quantity, free_quantity,
            gst_percent, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, amount_paise, disposition
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'returned_to_supplier')
        `,
        [
          returnId, purchaseOrderItemId, item.inventoryId, quantity, freeQuantity, item.gstPercent,
          taxablePaise, gstSplit.cgstPaise, gstSplit.sgstPaise, gstSplit.igstPaise, taxPaise, totalPaise,
        ],
      );

      const updatedInv = await tx.queryOne<{ quantity: number; branchId: number | null; batchNumber: string }>(
        `
          UPDATE pharmacy_inventory
          SET quantity = quantity - $1,
              free_quantity = GREATEST(0, free_quantity - $2),
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $3
            AND vendor_id = $4
            AND quantity >= $1
            AND COALESCE(free_quantity, 0) >= $2
          RETURNING quantity, branch_id AS "branchId", batch_number AS "batchNumber"
        `,
        [totalReturnQty, freeQuantity, item.inventoryId, vendorId],
      );
      if (!updatedInv) {
        throw new PurchaseLifecycleError("Stock changed during return processing. Refresh and retry", 409);
      }

      await tx.execute(
        `
          INSERT INTO stock_ledger (
            vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
            batch_number, reference_type, reference_id, reason, actor_profile_id
          )
          VALUES ($1, $2, $3, 'supplier_return', $4, $5, $6, $7, 'supplier_return', $8, $9, $10)
        `,
        [vendorId, updatedInv.branchId, item.inventoryId, updatedInv.quantity + totalReturnQty, -totalReturnQty, updatedInv.quantity, updatedInv.batchNumber, returnId, reason, actorProfileId],
      );

      if (totalPaise > 0) {
        await tx.execute(
          `
            INSERT INTO ledger_entries (
              vendor_id, account_code, entry_date, description,
              debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
            )
            VALUES ($1, 'ACCOUNTS_PAYABLE', $2::date, $3, $4, 0, 'supplier_return', $5, $6)
          `,
          [vendorId, entryDate, `Debit note ${debitNoteNumber}`, totalPaise, returnId, actorProfileId],
        );
        if (taxablePaise > 0) {
          await tx.execute(
            `
              INSERT INTO ledger_entries (
                vendor_id, account_code, entry_date, description,
                debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
              )
              VALUES ($1, 'PURCHASE_RETURNS', $2::date, $3, 0, $4, 'supplier_return', $5, $6)
            `,
            [vendorId, entryDate, `Purchase return ${returnNumber}`, taxablePaise, returnId, actorProfileId],
          );
        }
        if (taxPaise > 0) {
          await tx.execute(
            `
              INSERT INTO ledger_entries (
                vendor_id, account_code, entry_date, description,
                debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
              )
              VALUES ($1, 'GST_INPUT', $2::date, $3, 0, $4, 'supplier_return', $5, $6)
            `,
            [vendorId, entryDate, `Input GST reversed on debit note ${debitNoteNumber}`, taxPaise, returnId, actorProfileId],
          );
        }
      }

      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: "supplier_return.completed",
        entityType: "supplier_return",
        entityId: returnId,
        after: {
          returnNumber,
          debitNoteNumber,
          purchaseOrderItemId,
          quantity,
          freeQuantity,
          taxablePaise,
          cgstPaise: gstSplit.cgstPaise,
          sgstPaise: gstSplit.sgstPaise,
          igstPaise: gstSplit.igstPaise,
          taxPaise,
          totalPaise,
          accountingMode: accountingMode.mode,
          reason,
        },
        requestId,
      });

      return {
        created: true as const,
        replayed: false as const,
        returnNumber,
        debitNoteNumber,
        taxablePaise,
        taxPaise,
        totalPaise,
        freeQuantity,
      };
    });
  } catch (error) {
    if (error instanceof PurchaseLifecycleError) throw error;
    if (idempotencyKey && isUniqueConstraintError(error) && !isPgTransaction(db)) {
      const raced = await findExistingSupplierReturnPg(db, vendorId, idempotencyKey).catch(() => null);
      if (raced) {
        return replayExistingSupplierReturn(raced, returnFingerprint, freeQuantity);
      }
    }
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (/supplier_return_quantity_invalid/i.test(message)) {
      throw new PurchaseLifecycleError("Stock or returnable quantity changed. Refresh and retry", 409);
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new PurchaseLifecycleError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }
}

export async function completeSupplierReturn(input: SupplierReturnInput) {
  const { db, vendorId, actorProfileId, purchaseOrderItemId, quantity, requestId = "" } = input;
  const freeQuantity = Number(input.freeQuantity ?? 0);
  const reason = input.reason.trim().slice(0, 300);
  const idempotencyKey = String(input.idempotencyKey ?? "").trim().slice(0, 128);
  if (
    !Number.isInteger(purchaseOrderItemId)
    || !Number.isInteger(quantity)
    || !Number.isInteger(freeQuantity)
    || quantity < 0
    || freeQuantity < 0
    || quantity + freeQuantity < 1
    || reason.length < 5
  ) {
    throw new PurchaseLifecycleError("Purchase item, quantity and a clear return reason are required", 400);
  }

  const entryDate = istDateString();
  const returnFingerprint = idempotencyKey
    ? await buildRequestFingerprint({ purchaseOrderItemId, quantity, freeQuantity, reason })
    : "";

  if (isPgSupplierReturnDb(db)) {
    return completeSupplierReturnPg(db, {
      vendorId,
      actorProfileId,
      purchaseOrderItemId,
      quantity,
      freeQuantity,
      reason,
      entryDate,
      idempotencyKey,
      returnFingerprint,
      requestId,
    });
  }

  if (idempotencyKey) {
    const existing = await db.prepare(`
      SELECT return_number AS returnNumber, debit_note_number AS debitNoteNumber,
        taxable_paise AS taxablePaise, tax_paise AS taxPaise, total_paise AS totalPaise,
        request_fingerprint AS requestFingerprint
      FROM supplier_returns
      WHERE vendor_id = ? AND idempotency_key = ?
      LIMIT 1
    `).bind(vendorId, idempotencyKey).first<{
      returnNumber: string;
      debitNoteNumber: string;
      taxablePaise: number;
      taxPaise: number;
      totalPaise: number;
      requestFingerprint: string;
    }>();
    if (existing) {
      if (existing.requestFingerprint !== returnFingerprint) {
        throw new PurchaseLifecycleError("This idempotency key was already used for a different supplier return", 409);
      }
      return {
        created: true as const,
        replayed: true as const,
        returnNumber: existing.returnNumber,
        debitNoteNumber: existing.debitNoteNumber,
        taxablePaise: Number(existing.taxablePaise),
        taxPaise: Number(existing.taxPaise),
        totalPaise: Number(existing.totalPaise),
        freeQuantity,
      };
    }
  }

  const item = await db.prepare(`SELECT item.id,item.purchase_order_id AS purchaseOrderId,item.inventory_id AS inventoryId,
    item.purchase_price_paise AS purchasePricePaise,
    COALESCE(item.gst_percent, 0) AS gstPercent,
    item.received_quantity AS receivedQuantity,
    item.received_free_quantity AS receivedFreeQuantity,
    COALESCE(item.taxable_paise, item.purchase_price_paise * item.received_quantity) AS lineTaxablePaise,
    COALESCE(item.tax_paise, 0) AS lineTaxPaise,
    COALESCE(item.quantity, item.received_quantity) AS orderedQuantity,
    item.received_quantity+item.received_free_quantity AS purchasedQuantity,
    po.supplier_id AS supplierId,
    COALESCE(s.business_name, 'Supplier') AS supplierName,
    COALESCE(po.supplier_gstin, '') AS supplierGstin,
    COALESCE(s.gst_number, '') AS supplierMasterGstNumber,
    COALESCE(v.gst_number, '') AS vendorGstNumber,
    COALESCE(po.place_of_supply_state_code, '') AS placeOfSupplyStateCode,
    COALESCE(po.supply_type, '') AS supplyType,
    COALESCE(i.quarantine_status, 'available') AS quarantineStatus,
    i.quantity AS currentQuantity,
    COALESCE(i.free_quantity, 0) AS currentFreeQuantity,
    COALESCE((SELECT SUM(ri.quantity) FROM supplier_return_items ri JOIN supplier_returns r ON r.id=ri.supplier_return_id
      WHERE ri.purchase_order_item_id=item.id AND r.status<>'cancelled'),0) AS returnedQuantity,
    COALESCE((SELECT SUM(ri.free_quantity) FROM supplier_return_items ri JOIN supplier_returns r ON r.id=ri.supplier_return_id
      WHERE ri.purchase_order_item_id=item.id AND r.status<>'cancelled'),0) AS returnedFreeQuantity
    FROM purchase_order_items item JOIN purchase_orders po ON po.id=item.purchase_order_id
    JOIN suppliers s ON s.id=po.supplier_id
    JOIN vendors v ON v.id=po.vendor_id
    JOIN pharmacy_inventory i ON i.id=item.inventory_id
    WHERE item.id=? AND po.vendor_id=? AND po.status IN (?,?,?)
      AND item.received_quantity + item.received_free_quantity > 0`)
    .bind(purchaseOrderItemId, vendorId, ...RETURNABLE_PURCHASE_STATUSES).first<SupplierReturnItem>();
  if (!item) throw new PurchaseLifecycleError("Received purchase item not found", 404);

  const totalReturnQty = quantity + freeQuantity;
  try {
    validateSupplierReturn({
      quantity: totalReturnQty,
      currentQuantity: item.currentQuantity,
      purchasedQuantity: item.purchasedQuantity,
      returnedQuantity: item.returnedQuantity + item.returnedFreeQuantity,
    });
  } catch (error) {
    throw new PurchaseLifecycleError(error instanceof Error ? error.message : "Return quantity is invalid", 409);
  }
  const returnablePaid = Math.max(0, Number(item.receivedQuantity) - Number(item.returnedQuantity));
  const returnableFree = Math.max(0, Number(item.receivedFreeQuantity) - Number(item.returnedFreeQuantity));
  if (quantity > returnablePaid) {
    throw new PurchaseLifecycleError(
      returnableFree > 0
        ? `Paid return quantity exceeds returnable paid stock (${returnableFree} free units must be returned via freeQuantity at zero cost)`
        : "Return quantity exceeds returnable paid stock",
      409,
    );
  }
  if (freeQuantity > returnableFree || freeQuantity > Number(item.currentFreeQuantity)) {
    throw new PurchaseLifecycleError("Free return quantity exceeds remaining received free stock on hand", 409);
  }

  const orderedQty = Math.max(1, Number(item.orderedQuantity));
  const orderedTaxable = Number(item.lineTaxablePaise) > 0
    ? Number(item.lineTaxablePaise)
    : Number(item.purchasePricePaise) * orderedQty;
  const orderedTax = Number(item.lineTaxPaise) > 0 || Number(item.gstPercent) === 0
    ? Number(item.lineTaxPaise)
    : Number((BigInt(orderedTaxable) * BigInt(item.gstPercent) + BigInt(50)) / BigInt(100));

  const priorPaid = Number(item.returnedQuantity);
  const nextPaid = priorPaid + quantity;
  const taxablePaise = quantity > 0
    ? cumulativeProRataAmount(orderedTaxable, nextPaid, orderedQty) - cumulativeProRataAmount(orderedTaxable, priorPaid, orderedQty)
    : 0;
  const taxPaise = quantity > 0
    ? cumulativeProRataAmount(orderedTax, nextPaid, orderedQty) - cumulativeProRataAmount(orderedTax, priorPaid, orderedQty)
    : 0;
  const totalPaise = taxablePaise + taxPaise;

  let accountingMode: Awaited<ReturnType<typeof resolveVendorAccountingMode>>;
  let taxContext: ReturnType<typeof resolveProcurementTaxContext>;
  try {
    accountingMode = await resolveVendorAccountingMode(db, vendorId, entryDate);
    taxContext = resolveProcurementTaxContext({
      supplierGstin: item.supplierGstin || item.supplierMasterGstNumber,
      vendorGstin: item.vendorGstNumber,
      placeOfSupplyStateCode: item.placeOfSupplyStateCode,
      supplyType: item.supplyType,
      taxPaise,
      requireForGl: accountingMode.mode === "gl",
    });
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new PurchaseLifecycleError(error.message, error.status);
    }
    throw error;
  }
  const gstSplit = splitTaxPaiseBySupplyType(taxPaise, taxContext.supplyType);

  const hasLedgerBranch = await hasTableColumn(db, "stock_ledger", "branch_id");
  const returnId = await allocateEntityId(db, "supplier_returns");
  const nonce = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const returnNumber = `SRET-${nonce}`;
  const debitNoteNumber = `DN-${nonce}`;

  const statements: D1PreparedStatement[] = [
    db.prepare(`INSERT INTO supplier_returns
      (id,return_number,vendor_id,supplier_id,purchase_order_id,debit_note_number,reason,
       idempotency_key,request_fingerprint,supplier_gstin,place_of_supply_state_code,supply_type,
       taxable_paise,cgst_paise,sgst_paise,igst_paise,tax_paise,total_paise,status,created_by_profile_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'completed',?)`)
      .bind(
        returnId, returnNumber, vendorId, item.supplierId, item.purchaseOrderId, debitNoteNumber, reason,
        idempotencyKey, returnFingerprint, taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
        taxablePaise, gstSplit.cgstPaise, gstSplit.sgstPaise, gstSplit.igstPaise, taxPaise, totalPaise, actorProfileId,
      ),
    db.prepare(`INSERT INTO supplier_return_items
      (supplier_return_id,purchase_order_item_id,inventory_id,quantity,free_quantity,gst_percent,
       taxable_paise,cgst_paise,sgst_paise,igst_paise,tax_paise,amount_paise,disposition)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'returned_to_supplier')`)
      .bind(
        returnId, purchaseOrderItemId, item.inventoryId, quantity, freeQuantity, item.gstPercent,
        taxablePaise, gstSplit.cgstPaise, gstSplit.sgstPaise, gstSplit.igstPaise, taxPaise, totalPaise,
      ),
    db.prepare(`UPDATE pharmacy_inventory
      SET quantity=quantity-?,
          free_quantity=MAX(0,free_quantity-?),
          updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND vendor_id=? AND quantity>=? AND COALESCE(free_quantity,0)>=?`)
      .bind(totalReturnQty, freeQuantity, item.inventoryId, vendorId, totalReturnQty, freeQuantity),
    hasLedgerBranch
      ? db.prepare(`INSERT INTO stock_ledger (vendor_id,branch_id,inventory_id,movement_type,quantity_before,quantity_delta,balance_after,batch_number,reference_type,reference_id,reason,actor_profile_id)
        SELECT ?,i.branch_id,?,'supplier_return',i.quantity+?,-?,i.quantity,i.batch_number,'supplier_return',?,?,?
        FROM pharmacy_inventory i WHERE i.id=?`)
        .bind(vendorId, item.inventoryId, totalReturnQty, totalReturnQty, returnId, reason, actorProfileId, item.inventoryId)
      : db.prepare(`INSERT INTO stock_ledger (vendor_id,inventory_id,movement_type,quantity_delta,balance_after,reference_type,reference_id,reason,actor_profile_id)
        SELECT ?,?,'supplier_return',-?,i.quantity,'supplier_return',?,?,?
        FROM pharmacy_inventory i WHERE i.id=?`)
        .bind(vendorId, item.inventoryId, totalReturnQty, returnId, reason, actorProfileId, item.inventoryId),
  ];

  if (accountingMode.mode === "gl") {
    try {
      const glResult = await prepareSupplierReturnGlStatements({
        db,
        vendorId,
        actorProfileId,
        returnId,
        returnNumber,
        entryDate,
        supplierId: item.supplierId,
        supplierName: item.supplierName,
        supplierGstin: taxContext.supplierGstin,
        vendorGstin: taxContext.vendorGstin,
        placeOfSupplyStateCode: taxContext.placeOfSupplyStateCode,
        supplyType: taxContext.supplyType,
        quarantineStatus: item.quarantineStatus,
        subtotalPaise: taxablePaise,
        cgstPaise: gstSplit.cgstPaise,
        sgstPaise: gstSplit.sgstPaise,
        igstPaise: gstSplit.igstPaise,
        taxPaise,
        totalPaise,
        reason,
        idempotencyKey: idempotencyKey || undefined,
        requestId,
      });
      statements.push(...glResult.statements);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new PurchaseLifecycleError(error.message, error.status);
      }
      throw error;
    }
  } else if (totalPaise > 0) {
    statements.push(
      db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
        VALUES (?,'ACCOUNTS_PAYABLE',?,?,?,0,'supplier_return',?,?)`)
        .bind(vendorId, entryDate, `Debit note ${debitNoteNumber}`, totalPaise, returnId, actorProfileId),
    );
    if (taxablePaise > 0) {
      statements.push(
        db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
          VALUES (?,'PURCHASE_RETURNS',?,?,0,?,'supplier_return',?,?)`)
          .bind(vendorId, entryDate, `Purchase return ${returnNumber}`, taxablePaise, returnId, actorProfileId),
      );
    }
    if (taxPaise > 0) {
      statements.push(
        db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
          VALUES (?,'GST_INPUT',?,?,0,?,'supplier_return',?,?)`)
          .bind(vendorId, entryDate, `Input GST reversed on debit note ${debitNoteNumber}`, taxPaise, returnId, actorProfileId),
      );
    }
  }

  try {
    const results = await db.batch(statements);
    if (!results[2]?.meta.changes) {
      throw new PurchaseLifecycleError("Stock changed during return processing. Refresh and retry", 409);
    }
  } catch (error) {
    if (error instanceof PurchaseLifecycleError) throw error;
    if (idempotencyKey && isUniqueConstraintError(error)) {
      const raced = await db.prepare(`
        SELECT return_number AS returnNumber, debit_note_number AS debitNoteNumber,
          taxable_paise AS taxablePaise, tax_paise AS taxPaise, total_paise AS totalPaise,
          request_fingerprint AS requestFingerprint
        FROM supplier_returns WHERE vendor_id = ? AND idempotency_key = ? LIMIT 1
      `).bind(vendorId, idempotencyKey).first<{
        returnNumber: string;
        debitNoteNumber: string;
        taxablePaise: number;
        taxPaise: number;
        totalPaise: number;
        requestFingerprint: string;
      }>().catch(() => null);
      if (raced) {
        if (raced.requestFingerprint !== returnFingerprint) {
          throw new PurchaseLifecycleError("This idempotency key was already used for a different supplier return", 409);
        }
        return {
          created: true as const,
          replayed: true as const,
          returnNumber: raced.returnNumber,
          debitNoteNumber: raced.debitNoteNumber,
          taxablePaise: Number(raced.taxablePaise),
          taxPaise: Number(raced.taxPaise),
          totalPaise: Number(raced.totalPaise),
          freeQuantity,
        };
      }
    }
    if (/supplier_return_quantity_invalid/i.test(error instanceof Error ? error.message : "")) {
      throw new PurchaseLifecycleError("Stock or returnable quantity changed. Refresh and retry", 409);
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new PurchaseLifecycleError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }

  await appendAuditEvent({
    vendorId,
    actorProfileId,
    action: "supplier_return.completed",
    entityType: "supplier_return",
    entityId: returnId,
    after: {
      returnNumber,
      debitNoteNumber,
      purchaseOrderItemId,
      quantity,
      freeQuantity,
      taxablePaise,
      cgstPaise: gstSplit.cgstPaise,
      sgstPaise: gstSplit.sgstPaise,
      igstPaise: gstSplit.igstPaise,
      taxPaise,
      totalPaise,
      accountingMode: accountingMode.mode,
      reason,
    },
    requestId,
  }, db);
  return { created: true as const, replayed: false as const, returnNumber, debitNoteNumber, taxablePaise, taxPaise, totalPaise, freeQuantity };
}
