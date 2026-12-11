import type { DbClient, DbTransaction } from "../db/client.ts";
import { istDateString } from "./date-controls.ts";
import { assertNoLegacyDualPosting, resolveVendorAccountingMode } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import { GlDomainError, hasTableColumn } from "./gl-shared.ts";
import { prepareOnlineProviderRefundGlStatements } from "./sales-gl.ts";
import { sha256Hex } from "./signatures.ts";
import { detectStockLedgerCapabilities, insertStockLedgerFromInventoryPg } from "./stock-ledger.ts";

export type RefundActorRole = "customer" | "vendor" | "admin";
export type ProviderRefundStatus = "pending" | "processed" | "failed";
export type PaymentDb = D1Database | DbClient | DbTransaction;

function isPgPaymentDb(db: PaymentDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if ("isTransaction" in db && db.isTransaction === true) {
    return fn(db);
  }
  return (db as DbClient).transaction(fn);
}

export type RefundRecord = {
  id: number;
  orderId: number;
  orderNumber: string;
  vendorId: number;
  customerProfileId: number;
  salesReturnId: number | null;
  providerPaymentId: string;
  providerRefundId: string | null;
  refundReceipt: string;
  amountPaise: number;
  status: ProviderRefundStatus;
  reason: string;
  failureReason: string;
};

export type OrderRefundSummary = {
  processedPaise: number;
  pendingPaise: number;
  failedCount: number;
  refundCount: number;
  remainingRefundablePaise: number;
};

type RefundableOrder = {
  id: number;
  orderNumber: string;
  vendorId: number;
  customerProfileId: number;
  totalPaise: number;
  paymentMethod: string;
  paymentStatus: string;
  inventoryStatus: string;
  orderStatus: string;
  deliveryStatus: string;
  providerPaymentId: string;
};

const CUSTOMER_REFUNDABLE_DELIVERY_STATUSES = new Set(["awaiting_confirmation"]);
const OPERATOR_REFUNDABLE_DELIVERY_STATUSES = new Set([
  "awaiting_confirmation", "confirmed", "packed", "ready_for_pickup", "assigned", "delivery_failed",
]);

export class PaymentLifecycleError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "PaymentLifecycleError";
    this.status = status;
  }
}

export function canRequestFullRefund(order: Pick<RefundableOrder,
  "paymentMethod" | "paymentStatus" | "inventoryStatus" | "orderStatus" | "deliveryStatus" | "providerPaymentId">,
actorRole: RefundActorRole) {
  if (order.paymentMethod !== "online" || order.paymentStatus !== "paid" || !order.providerPaymentId
    || order.inventoryStatus !== "committed" || ["completed", "cancelled"].includes(order.orderStatus)) return false;
  return (actorRole === "customer" ? CUSTOMER_REFUNDABLE_DELIVERY_STATUSES : OPERATOR_REFUNDABLE_DELIVERY_STATUSES)
    .has(order.deliveryStatus);
}

export function canRequestPartialRefund(
  order: Pick<RefundableOrder,
    "paymentMethod" | "paymentStatus" | "inventoryStatus" | "orderStatus" | "providerPaymentId">,
  actorRole: RefundActorRole,
  remainingRefundablePaise: number,
) {
  if (actorRole === "customer") return false;
  if (order.paymentMethod !== "online" || !order.providerPaymentId) return false;
  if (!["paid", "partially_refunded"].includes(order.paymentStatus)) return false;
  if (order.inventoryStatus !== "committed" || order.orderStatus === "cancelled") return false;
  return remainingRefundablePaise > 0;
}

export async function getOrderRefundSummary(
  db: D1Database | DbClient | DbTransaction,
  orderId: number,
  totalPaise: number,
): Promise<OrderRefundSummary> {
  type RefundSummaryRow = {
    processedPaise: number;
    pendingPaise: number;
    failedCount: number;
    refundCount: number;
  };
  const isPg = Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
  const row = isPg
    ? await (db as DbClient | DbTransaction).queryOne<RefundSummaryRow>(
        `
          SELECT
            COALESCE(SUM(CASE WHEN status = 'processed' THEN amount_paise ELSE 0 END), 0)::bigint AS "processedPaise",
            COALESCE(SUM(CASE WHEN status = 'pending' THEN amount_paise ELSE 0 END), 0)::bigint AS "pendingPaise",
            COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0)::bigint AS "failedCount",
            COUNT(*)::bigint AS "refundCount"
          FROM payment_refunds
          WHERE order_id = $1
        `,
        [orderId],
      )
    : await (db as D1Database).prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN status = 'processed' THEN amount_paise ELSE 0 END), 0) AS processedPaise,
      COALESCE(SUM(CASE WHEN status = 'pending' THEN amount_paise ELSE 0 END), 0) AS pendingPaise,
      COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failedCount,
      COUNT(*) AS refundCount
    FROM payment_refunds
    WHERE order_id = ?
  `).bind(orderId).first<RefundSummaryRow>();
  const processedPaise = Number(row?.processedPaise ?? 0);
  const pendingPaise = Number(row?.pendingPaise ?? 0);
  return {
    processedPaise,
    pendingPaise,
    failedCount: Number(row?.failedCount ?? 0),
    refundCount: Number(row?.refundCount ?? 0),
    remainingRefundablePaise: Math.max(totalPaise - processedPaise - pendingPaise, 0),
  };
}

async function loadRefundById(db: PaymentDb, refundId: number) {
  if (isPgPaymentDb(db)) {
    return db.queryOne<RefundRecord>(
      `
        SELECT refund.id, refund.order_id AS "orderId", current_order.order_number AS "orderNumber",
          refund.vendor_id AS "vendorId", refund.customer_profile_id AS "customerProfileId",
          refund.sales_return_id AS "salesReturnId", refund.provider_payment_id AS "providerPaymentId",
          refund.provider_refund_id AS "providerRefundId", refund.refund_receipt AS "refundReceipt",
          refund.amount_paise AS "amountPaise", refund.status, refund.reason, refund.failure_reason AS "failureReason"
        FROM payment_refunds refund
        JOIN orders current_order ON current_order.id = refund.order_id
        WHERE refund.id = $1
        LIMIT 1
      `,
      [refundId],
    );
  }
  return (db as D1Database).prepare(`SELECT refund.id,refund.order_id AS orderId,current_order.order_number AS orderNumber,
    refund.vendor_id AS vendorId,refund.customer_profile_id AS customerProfileId,
    refund.sales_return_id AS salesReturnId,refund.provider_payment_id AS providerPaymentId,
    refund.provider_refund_id AS providerRefundId,refund.refund_receipt AS refundReceipt,
    refund.amount_paise AS amountPaise,refund.status,refund.reason,refund.failure_reason AS failureReason
    FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
    WHERE refund.id=? LIMIT 1`).bind(refundId).first<RefundRecord>();
}

async function loadRefundsForOrder(db: PaymentDb, orderId: number, forUpdate = false) {
  if (isPgPaymentDb(db)) {
    const res = await db.query<RefundRecord>(
      `
        SELECT refund.id, refund.order_id AS "orderId", current_order.order_number AS "orderNumber",
          refund.vendor_id AS "vendorId", refund.customer_profile_id AS "customerProfileId",
          refund.sales_return_id AS "salesReturnId", refund.provider_payment_id AS "providerPaymentId",
          refund.provider_refund_id AS "providerRefundId", refund.refund_receipt AS "refundReceipt",
          refund.amount_paise AS "amountPaise", refund.status, refund.reason, refund.failure_reason AS "failureReason"
        FROM payment_refunds refund
        JOIN orders current_order ON current_order.id = refund.order_id
        WHERE refund.order_id = $1
        ORDER BY refund.id DESC
        ${forUpdate ? "FOR UPDATE OF refund" : ""}
      `,
      [orderId],
    );
    return res.rows;
  }
  const result = await (db as D1Database).prepare(`SELECT refund.id,refund.order_id AS orderId,current_order.order_number AS orderNumber,
    refund.vendor_id AS vendorId,refund.customer_profile_id AS customerProfileId,
    refund.sales_return_id AS salesReturnId,refund.provider_payment_id AS providerPaymentId,
    refund.provider_refund_id AS providerRefundId,refund.refund_receipt AS refundReceipt,
    refund.amount_paise AS amountPaise,refund.status,refund.reason,refund.failure_reason AS failureReason
    FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
    WHERE refund.order_id=? ORDER BY refund.id DESC`).bind(orderId).all<RefundRecord>();
  return result.results;
}

async function loadOrder(db: PaymentDb, orderId: number, forUpdate = false) {
  if (isPgPaymentDb(db)) {
    return db.queryOne<RefundableOrder>(
      `
        SELECT id, order_number AS "orderNumber", vendor_id AS "vendorId",
          customer_profile_id AS "customerProfileId", total_paise AS "totalPaise", payment_method AS "paymentMethod",
          payment_status AS "paymentStatus", inventory_status AS "inventoryStatus", order_status AS "orderStatus",
          delivery_status AS "deliveryStatus", razorpay_payment_id AS "providerPaymentId"
        FROM orders
        WHERE id = $1
        LIMIT 1
        ${forUpdate ? "FOR UPDATE" : ""}
      `,
      [orderId],
    );
  }
  return (db as D1Database).prepare(`SELECT id,order_number AS orderNumber,vendor_id AS vendorId,
    customer_profile_id AS customerProfileId,total_paise AS totalPaise,payment_method AS paymentMethod,
    payment_status AS paymentStatus,inventory_status AS inventoryStatus,order_status AS orderStatus,
    delivery_status AS deliveryStatus,razorpay_payment_id AS providerPaymentId
    FROM orders WHERE id=? LIMIT 1`).bind(orderId).first<RefundableOrder>();
}

function identifier(prefix: string, orderNumber: string) {
  return `${prefix}-${orderNumber.replace(/[^A-Za-z0-9_-]/g, "").slice(-48)}`;
}

async function idempotencyReceipt(orderId: number, idempotencyKey: string) {
  const digest = await sha256Hex(`${orderId}:${idempotencyKey.trim()}`);
  return `URMED-RF-${orderId}-${digest.slice(0, 16).toUpperCase()}`;
}

async function beginPgOrderRefund(
  pgDb: DbClient | DbTransaction,
  input: {
    orderId: number;
    actorProfileId: number;
    actorRole: RefundActorRole;
    reason: string;
    amountPaise?: number;
    salesReturnId?: number | null;
    idempotencyKey?: string;
  },
) {
  const reason = input.reason.trim().slice(0, 300);
  const normalizedKey = input.idempotencyKey?.trim() ?? "";
  const candidateKeyReceipt = normalizedKey ? await idempotencyReceipt(input.orderId, normalizedKey) : "";

  return runInOptionalPgTransaction(pgDb, async (tx) => {
    // Tier E canonical lock order: orders FOR UPDATE -> payment_refunds -> sales_returns -> pharmacy_inventory
    const order = await loadOrder(tx, input.orderId, true);
    if (!order) throw new PaymentLifecycleError("Order not found", 404);

    const existingRefunds = await loadRefundsForOrder(tx, order.id, true);
    const fullRefundReceipt = identifier("URMED-RF", order.orderNumber);

    const matchedExisting = candidateKeyReceipt
      ? existingRefunds.find((item) => item.refundReceipt === candidateKeyReceipt)
      : existingRefunds.find((item) => {
        if (input.amountPaise === undefined) {
          return item.refundReceipt === fullRefundReceipt
            || (item.amountPaise === order.totalPaise && existingRefunds.length === 1);
        }
        return item.amountPaise === input.amountPaise && item.reason === reason
          && item.status !== "processed";
      });

    if (matchedExisting) {
      if (candidateKeyReceipt && input.amountPaise !== undefined && matchedExisting.amountPaise !== input.amountPaise) {
        throw new PaymentLifecycleError("This refund idempotency key was already used for a different amount", 409);
      }
      if (matchedExisting.status === "failed") {
        const otherCommitted = existingRefunds
          .filter((item) => item.id !== matchedExisting.id && (item.status === "pending" || item.status === "processed"))
          .reduce((sum, item) => sum + item.amountPaise, 0);
        if (matchedExisting.amountPaise > order.totalPaise - otherCommitted) {
          throw new PaymentLifecycleError("Refund retry exceeds the remaining refundable balance", 409);
        }
        if (existingRefunds.some((item) => item.id !== matchedExisting.id && item.status === "pending")) {
          throw new PaymentLifecycleError("Another refund is already pending for this order", 409);
        }

        const retryNote = matchedExisting.amountPaise === order.totalPaise
          ? "Refund retry requested"
          : `Refund retry requested (${matchedExisting.refundReceipt})`;

        await tx.execute(
          `
            UPDATE payment_refunds
            SET status = 'pending', failure_reason = '', failed_at = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND status = 'failed'
          `,
          [matchedExisting.id],
        );
        if (matchedExisting.salesReturnId !== null) {
          await tx.execute(
            `UPDATE sales_returns SET status = 'pending' WHERE id = $1 AND status = 'failed'`,
            [matchedExisting.salesReturnId],
          );
        }
        await tx.execute(
          `
            UPDATE orders
            SET payment_status = 'refund_pending', updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND payment_status IN ('paid', 'partially_refunded')
          `,
          [matchedExisting.orderId],
        );
        await tx.execute(
          `
            INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
            SELECT $1, 'refund_retry', $2, $3
            WHERE NOT EXISTS (
              SELECT 1 FROM delivery_events WHERE order_id = $1 AND status = 'refund_retry' AND note = $3
            )
          `,
          [matchedExisting.orderId, input.actorProfileId, retryNote],
        );
        return { ...(await loadRefundById(tx, matchedExisting.id))!, duplicate: false, retry: true };
      }
      return { ...matchedExisting, duplicate: true, retry: false };
    }

    const activePending = existingRefunds.find((item) => item.status === "pending");
    if (activePending) {
      throw new PaymentLifecycleError("Another refund is already pending confirmation for this order", 409);
    }

    const processedPaise = existingRefunds
      .filter((item) => item.status === "processed")
      .reduce((sum, item) => sum + item.amountPaise, 0);
    const remainingRefundablePaise = Math.max(order.totalPaise - processedPaise, 0);
    if (remainingRefundablePaise < 1) {
      throw new PaymentLifecycleError("This order has already been fully refunded", 409);
    }

    const requestedAmountPaise = input.amountPaise ?? remainingRefundablePaise;
    if (requestedAmountPaise > remainingRefundablePaise) {
      throw new PaymentLifecycleError("Refund amount exceeds the remaining refundable balance", 409);
    }

    const isFullCancellationRefund = existingRefunds.length === 0
      && requestedAmountPaise === order.totalPaise
      && !input.salesReturnId
      && canRequestFullRefund(order, input.actorRole);

    if (input.actorRole === "customer") {
      if (requestedAmountPaise < order.totalPaise) {
        throw new PaymentLifecycleError("Partial refunds must be initiated by the pharmacy or administrator", 403);
      }
      if (!isFullCancellationRefund) {
        throw new PaymentLifecycleError("A paid order can be refunded only before the pharmacy accepts it", 409);
      }
    } else if (!isFullCancellationRefund && !canRequestPartialRefund(order, input.actorRole, remainingRefundablePaise)) {
      throw new PaymentLifecycleError("This order is not eligible for a refund", 409);
    }

    let beginAccountingMode;
    try {
      beginAccountingMode = await resolveVendorAccountingMode(tx, order.vendorId, istDateString());
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new PaymentLifecycleError(error.message, error.status);
      }
      throw error;
    }
    if (beginAccountingMode.mode === "gl") {
      throw new PaymentLifecycleError("PostgreSQL GL posting for online provider refunds is deferred while gl_enabled=0", 409);
    }

    let validatedSalesReturnId: number | null = null;
    if (input.salesReturnId) {
      if (isFullCancellationRefund) {
        throw new PaymentLifecycleError("Full pre-acceptance cancellation creates its own sales return record", 400);
      }
      const returnRecord = await tx.queryOne<{ id: number; status: string; refundPaise: number }>(
        `
          SELECT id, status, refund_paise AS "refundPaise"
          FROM sales_returns
          WHERE id = $1 AND vendor_id = $2 AND source_type = 'online' AND source_id = $3
          LIMIT 1
          FOR UPDATE
        `,
        [input.salesReturnId, order.vendorId, order.id],
      );
      if (!returnRecord || returnRecord.status !== "completed" || Number(returnRecord.refundPaise) !== requestedAmountPaise) {
        throw new PaymentLifecycleError("The linked sales return does not match this refund amount", 409);
      }
      const alreadyLinked = existingRefunds.find(
        (item) => item.salesReturnId === returnRecord.id && item.status !== "failed",
      );
      if (alreadyLinked) {
        throw new PaymentLifecycleError("This sales return already has an active or completed payment refund", 409);
      }
      validatedSalesReturnId = returnRecord.id;
    }

    const refundReceipt = candidateKeyReceipt
      || (isFullCancellationRefund
        ? fullRefundReceipt
        : `URMED-RF-${order.id}-${Date.now()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`);

    try {
      if (isFullCancellationRefund) {
        const returnNumber = identifier("RET", order.orderNumber);
        const creditNoteNumber = identifier("CN", order.orderNumber);
        const insertedRefund = await tx.queryOne<{ id: number }>(
          `
            INSERT INTO payment_refunds (
              order_id, vendor_id, customer_profile_id, provider_payment_id,
              refund_receipt, amount_paise, status, reason, requested_by_profile_id
            )
            SELECT id, vendor_id, customer_profile_id, razorpay_payment_id,
              $1, $2, 'pending', $3, $4
            FROM orders
            WHERE id = $5 AND payment_method = 'online' AND payment_status = 'paid'
              AND inventory_status = 'committed' AND razorpay_payment_id <> ''
              AND order_status NOT IN ('completed', 'cancelled')
              AND (${input.actorRole === "customer"
                ? "delivery_status = 'awaiting_confirmation'"
                : "delivery_status IN ('awaiting_confirmation', 'confirmed', 'packed', 'ready_for_pickup', 'assigned', 'delivery_failed')"})
            RETURNING id
          `,
          [refundReceipt, order.totalPaise, reason, input.actorProfileId, order.id],
        );
        if (!insertedRefund) {
          throw new PaymentLifecycleError("The order changed before the refund could start", 409);
        }

        const insertedReturn = await tx.queryOne<{ id: number }>(
          `
            INSERT INTO sales_returns (
              return_number, vendor_id, source_type, source_id, return_category, reason,
              credit_note_number, gross_paise, discount_paise, taxable_paise,
              cgst_paise, sgst_paise, igst_paise, tax_paise, refund_paise, status, created_by_profile_id
            )
            SELECT $1, refund.vendor_id, 'online', refund.order_id, 'pre_delivery_cancel', $2, $3,
              COALESCE((SELECT SUM(item.unit_price_paise * item.quantity) FROM order_items item WHERE item.order_id = refund.order_id), 0),
              COALESCE((SELECT SUM(item.discount_paise) FROM order_items item WHERE item.order_id = refund.order_id), 0),
              COALESCE((SELECT SUM(item.taxable_paise) FROM order_items item WHERE item.order_id = refund.order_id), 0),
              COALESCE((SELECT SUM(item.cgst_paise) FROM order_items item WHERE item.order_id = refund.order_id), 0),
              COALESCE((SELECT SUM(item.sgst_paise) FROM order_items item WHERE item.order_id = refund.order_id), 0),
              COALESCE((SELECT SUM(item.igst_paise) FROM order_items item WHERE item.order_id = refund.order_id), 0),
              COALESCE((SELECT SUM(item.cgst_paise + item.sgst_paise + item.igst_paise) FROM order_items item WHERE item.order_id = refund.order_id), 0),
              refund.amount_paise, 'pending', $4
            FROM payment_refunds refund
            WHERE refund.id = $5
            RETURNING id
          `,
          [returnNumber, reason, creditNoteNumber, input.actorProfileId, insertedRefund.id],
        );
        if (!insertedReturn) {
          throw new Error("Pre-delivery sales return could not be created");
        }

        // Tier E: lock pharmacy_inventory ascending by id before mutating return items / restoring stock
        await tx.query(
          `
            SELECT id FROM pharmacy_inventory
            WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id = $1)
            ORDER BY id
            FOR UPDATE
          `,
          [order.id],
        );

        await tx.execute(
          `UPDATE payment_refunds SET sales_return_id = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
          [insertedReturn.id, insertedRefund.id],
        );

        await tx.execute(
          `
            INSERT INTO sales_return_items (
              sales_return_id, inventory_id, quantity, paid_quantity, free_quantity,
              condition, disposition, gross_paise, discount_paise, taxable_paise,
              cgst_paise, sgst_paise, igst_paise, tax_paise, cost_paise, amount_paise
            )
            SELECT $1, item.inventory_id, SUM(item.quantity),
              SUM(item.paid_quantity), SUM(item.free_quantity),
              'unopened', 'restocked',
              SUM(item.unit_price_paise * item.quantity), SUM(item.discount_paise), SUM(item.taxable_paise),
              SUM(item.cgst_paise), SUM(item.sgst_paise), SUM(item.igst_paise),
              SUM(item.cgst_paise + item.sgst_paise + item.igst_paise), SUM(item.cost_paise), SUM(item.line_total_paise)
            FROM order_items item
            WHERE item.order_id = $2
            GROUP BY item.inventory_id
            ORDER BY item.inventory_id
          `,
          [insertedReturn.id, order.id],
        );

        const aggregates = await tx.query<{ inventoryId: number; restoreQty: number; restoreFreeQty: number }>(
          `
            SELECT inventory_id AS "inventoryId",
              COALESCE(SUM(quantity), 0)::bigint AS "restoreQty",
              COALESCE(SUM(free_quantity), 0)::bigint AS "restoreFreeQty"
            FROM order_items
            WHERE order_id = $1
            GROUP BY inventory_id
            ORDER BY inventory_id
          `,
          [order.id],
        );
        const pgLedgerCaps = await detectStockLedgerCapabilities(tx);
        for (const item of aggregates.rows) {
          const restored = await tx.queryOne<{ vendorId: number; branchId: number | null; quantity: number; batchNumber: string }>(
            `
              UPDATE pharmacy_inventory
              SET quantity = quantity + $1,
                  free_quantity = free_quantity + $2,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $3
              RETURNING vendor_id AS "vendorId", branch_id AS "branchId", quantity, batch_number AS "batchNumber"
            `,
            [item.restoreQty, item.restoreFreeQty, item.inventoryId],
          );
          if (restored) {
            if (pgLedgerCaps.hasGroup2Snapshots) {
              await insertStockLedgerFromInventoryPg(tx, {
                vendorId: restored.vendorId,
                inventoryId: item.inventoryId,
                branchId: restored.branchId,
                batchNumber: restored.batchNumber,
                movementType: "payment_refund_restore",
                physicalDelta: Number(item.restoreQty),
                reservedDelta: 0,
                referenceType: "payment_refund",
                referenceId: insertedRefund.id,
                reason,
                actorProfileId: input.actorProfileId,
                physicalAfter: restored.quantity,
                dedupeByMovementAndRef: true,
              });
            } else {
              await tx.execute(
                `
                  INSERT INTO stock_ledger (
                    vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
                    batch_number, reference_type, reference_id, reason, actor_profile_id
                  )
                  VALUES ($1, $2, $3, 'payment_refund_restore', $4, $5, $6, $7, 'payment_refund', $8, $9, $10)
                `,
                [restored.vendorId, restored.branchId, item.inventoryId, restored.quantity - item.restoreQty, item.restoreQty, restored.quantity, restored.batchNumber, insertedRefund.id, reason, input.actorProfileId],
              );
            }
          }
        }

        await tx.execute(
          `INSERT INTO delivery_events (order_id, status, actor_profile_id, note) VALUES ($1, 'refund_requested', $2, $3)`,
          [order.id, input.actorProfileId, reason],
        );

        await tx.execute(
          `
            UPDATE orders
            SET order_status = 'cancelled',
                delivery_status = 'cancelled',
                payment_status = 'refund_pending',
                inventory_status = 'released',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND payment_status = 'paid' AND inventory_status = 'committed'
          `,
          [order.id],
        );

        const created = await loadRefundById(tx, insertedRefund.id);
        if (!created) throw new PaymentLifecycleError("The order changed before the refund could start");
        return { ...created, duplicate: false, retry: false };
      }

      const insertedRefund = await tx.queryOne<{ id: number }>(
        `
          INSERT INTO payment_refunds (
            order_id, vendor_id, customer_profile_id, sales_return_id, provider_payment_id,
            refund_receipt, amount_paise, status, reason, requested_by_profile_id
          )
          SELECT id, vendor_id, customer_profile_id, $1, razorpay_payment_id,
            $2, $3, 'pending', $4, $5
          FROM orders
          WHERE id = $6 AND payment_method = 'online' AND payment_status IN ('paid', 'partially_refunded')
            AND inventory_status = 'committed' AND razorpay_payment_id <> '' AND order_status <> 'cancelled'
          RETURNING id
        `,
        [validatedSalesReturnId, refundReceipt, requestedAmountPaise, reason, input.actorProfileId, order.id],
      );
      if (!insertedRefund) {
        throw new PaymentLifecycleError("The order changed before the refund could start", 409);
      }

      await tx.execute(
        `
          UPDATE orders
          SET payment_status = 'refund_pending', updated_at = CURRENT_TIMESTAMP
          WHERE id = $1 AND payment_status IN ('paid', 'partially_refunded')
        `,
        [order.id],
      );
      await tx.execute(
        `
          INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
          VALUES ($1, 'refund_requested', $2, $3)
        `,
        [order.id, input.actorProfileId, `${reason} (${refundReceipt})`],
      );

      const created = await loadRefundById(tx, insertedRefund.id);
      if (!created) throw new PaymentLifecycleError("The order changed before the refund could start");
      return { ...created, duplicate: false, retry: false };
    } catch (error) {
      if (error instanceof PaymentLifecycleError) throw error;
      if (/payment_refund_order_mismatch/i.test(error instanceof Error ? error.message : "")) {
        throw new PaymentLifecycleError("The order changed or another refund is already pending", 409);
      }
      throw error;
    }
  });
}

export async function beginOrderRefund(input: {
  db: PaymentDb;
  orderId: number;
  actorProfileId: number;
  actorRole: RefundActorRole;
  reason: string;
  amountPaise?: number;
  salesReturnId?: number | null;
  idempotencyKey?: string;
}) {
  const reason = input.reason.trim().slice(0, 300);
  if (reason.length < 5) throw new PaymentLifecycleError("Enter a clear refund reason", 400);

  const normalizedKey = input.idempotencyKey?.trim() ?? "";
  if (input.amountPaise !== undefined && (!Number.isInteger(input.amountPaise) || input.amountPaise < 1)) {
    throw new PaymentLifecycleError("Refund amount must be a positive integer in paise", 400);
  }
  if (input.salesReturnId !== undefined && input.salesReturnId !== null
    && (!Number.isInteger(input.salesReturnId) || input.salesReturnId < 1)) {
    throw new PaymentLifecycleError("Sales return reference is invalid", 400);
  }

  if (isPgPaymentDb(input.db)) {
    return beginPgOrderRefund(input.db, input);
  }

  const db = input.db as D1Database;

  const order = await loadOrder(db, input.orderId);
  if (!order) throw new PaymentLifecycleError("Order not found", 404);

  const existingRefunds = await loadRefundsForOrder(db, order.id);
  const fullRefundReceipt = identifier("URMED-RF", order.orderNumber);
  const candidateKeyReceipt = normalizedKey ? await idempotencyReceipt(order.id, normalizedKey) : "";

  const matchedExisting = candidateKeyReceipt
    ? existingRefunds.find((item) => item.refundReceipt === candidateKeyReceipt)
    : existingRefunds.find((item) => {
      if (input.amountPaise === undefined) {
        return item.refundReceipt === fullRefundReceipt
          || (item.amountPaise === order.totalPaise && existingRefunds.length === 1);
      }
      return item.amountPaise === input.amountPaise && item.reason === reason
        && item.status !== "processed";
    });

  if (matchedExisting) {
    if (candidateKeyReceipt && input.amountPaise !== undefined && matchedExisting.amountPaise !== input.amountPaise) {
      throw new PaymentLifecycleError("This refund idempotency key was already used for a different amount", 409);
    }
    if (matchedExisting.status === "failed") {
      const otherCommitted = existingRefunds
        .filter((item) => item.id !== matchedExisting.id && (item.status === "pending" || item.status === "processed"))
        .reduce((sum, item) => sum + item.amountPaise, 0);
      if (matchedExisting.amountPaise > order.totalPaise - otherCommitted) {
        throw new PaymentLifecycleError("Refund retry exceeds the remaining refundable balance", 409);
      }
      if (existingRefunds.some((item) => item.id !== matchedExisting.id && item.status === "pending")) {
        throw new PaymentLifecycleError("Another refund is already pending for this order", 409);
      }
      await db.batch([
        db.prepare(`UPDATE payment_refunds SET status='pending',failure_reason='',failed_at=NULL,updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND status='failed'`).bind(matchedExisting.id),
        db.prepare("UPDATE sales_returns SET status='pending' WHERE id=? AND status='failed'").bind(matchedExisting.salesReturnId),
        db.prepare(`UPDATE orders SET payment_status='refund_pending',updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND payment_status IN ('paid','partially_refunded')`).bind(matchedExisting.orderId),
        db.prepare(`INSERT INTO delivery_events (order_id,status,actor_profile_id,note)
          SELECT ?,'refund_retry',?,? WHERE NOT EXISTS
            (SELECT 1 FROM delivery_events WHERE order_id=? AND status='refund_retry' AND note=?)`)
          .bind(
            matchedExisting.orderId,
            input.actorProfileId,
            matchedExisting.amountPaise === order.totalPaise ? "Refund retry requested" : `Refund retry requested (${matchedExisting.refundReceipt})`,
            matchedExisting.orderId,
            matchedExisting.amountPaise === order.totalPaise ? "Refund retry requested" : `Refund retry requested (${matchedExisting.refundReceipt})`,
          ),
      ]);
      return { ...(await loadRefundById(db, matchedExisting.id))!, duplicate: false, retry: true };
    }
    return { ...matchedExisting, duplicate: true, retry: false };
  }

  const activePending = existingRefunds.find((item) => item.status === "pending");
  if (activePending) {
    throw new PaymentLifecycleError("Another refund is already pending confirmation for this order", 409);
  }

  const processedPaise = existingRefunds
    .filter((item) => item.status === "processed")
    .reduce((sum, item) => sum + item.amountPaise, 0);
  const remainingRefundablePaise = Math.max(order.totalPaise - processedPaise, 0);
  if (remainingRefundablePaise < 1) {
    throw new PaymentLifecycleError("This order has already been fully refunded", 409);
  }

  const requestedAmountPaise = input.amountPaise ?? remainingRefundablePaise;
  if (requestedAmountPaise > remainingRefundablePaise) {
    throw new PaymentLifecycleError("Refund amount exceeds the remaining refundable balance", 409);
  }

  const isFullCancellationRefund = existingRefunds.length === 0
    && requestedAmountPaise === order.totalPaise
    && !input.salesReturnId
    && canRequestFullRefund(order, input.actorRole);

  if (input.actorRole === "customer") {
    if (requestedAmountPaise < order.totalPaise) {
      throw new PaymentLifecycleError("Partial refunds must be initiated by the pharmacy or administrator", 403);
    }
    if (!isFullCancellationRefund) {
      throw new PaymentLifecycleError("A paid order can be refunded only before the pharmacy accepts it", 409);
    }
  } else if (!isFullCancellationRefund && !canRequestPartialRefund(order, input.actorRole, remainingRefundablePaise)) {
    throw new PaymentLifecycleError("This order is not eligible for a refund", 409);
  }

  let beginAccountingMode;
  try {
    beginAccountingMode = await resolveVendorAccountingMode(db, order.vendorId, istDateString());
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new PaymentLifecycleError(error.message, error.status);
    }
    throw error;
  }
  if (beginAccountingMode.mode === "gl" && order.deliveryStatus === "delivered" && !input.salesReturnId) {
    throw new PaymentLifecycleError(
      "Standalone post-delivery refunds without a linked sales return require CA approval of Section 34 GST treatment (OD-06)",
      409,
    );
  }

  let validatedSalesReturnId: number | null = null;
  if (input.salesReturnId) {
    if (isFullCancellationRefund) {
      throw new PaymentLifecycleError("Full pre-acceptance cancellation creates its own sales return record", 400);
    }
    const returnRecord = await db.prepare(`
      SELECT id, status, refund_paise AS refundPaise
      FROM sales_returns
      WHERE id = ? AND vendor_id = ? AND source_type = 'online' AND source_id = ?
      LIMIT 1
    `).bind(input.salesReturnId, order.vendorId, order.id)
      .first<{ id: number; status: string; refundPaise: number }>();
    if (!returnRecord || returnRecord.status !== "completed" || Number(returnRecord.refundPaise) !== requestedAmountPaise) {
      throw new PaymentLifecycleError("The linked sales return does not match this refund amount", 409);
    }
    const alreadyLinked = existingRefunds.find(
      (item) => item.salesReturnId === returnRecord.id && item.status !== "failed",
    );
    if (alreadyLinked) {
      throw new PaymentLifecycleError("This sales return already has an active or completed payment refund", 409);
    }
    validatedSalesReturnId = returnRecord.id;
  }

  const refundReceipt = candidateKeyReceipt
    || (isFullCancellationRefund
      ? fullRefundReceipt
      : `URMED-RF-${order.id}-${Date.now()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`);

  const allowedStatuses = input.actorRole === "customer"
    ? "'awaiting_confirmation'"
    : "'awaiting_confirmation','confirmed','packed','ready_for_pickup','assigned','delivery_failed'";

  if (isFullCancellationRefund) {
    const [
      hasReturnCategory,
      hasFreeQuantity,
      hasPurchasePrice,
      hasOrderItemFree,
      hasOrderItemPaid,
      hasReturnItemAlloc,
      hasLedgerBranch,
    ] = await Promise.all([
      hasTableColumn(db, "sales_returns", "return_category"),
      hasTableColumn(db, "pharmacy_inventory", "free_quantity"),
      hasTableColumn(db, "pharmacy_inventory", "purchase_price_paise"),
      hasTableColumn(db, "order_items", "free_quantity"),
      hasTableColumn(db, "order_items", "paid_quantity"),
      hasTableColumn(db, "sales_return_items", "paid_quantity"),
      hasTableColumn(db, "stock_ledger", "branch_id"),
    ]);
    const returnNumber = identifier("RET", order.orderNumber);
    const creditNoteNumber = identifier("CN", order.orderNumber);
    const insertSalesReturnStmt = hasReturnCategory
      ? db.prepare(`INSERT INTO sales_returns (return_number,vendor_id,source_type,source_id,return_category,reason,
          credit_note_number,gross_paise,discount_paise,taxable_paise,cgst_paise,sgst_paise,igst_paise,tax_paise,refund_paise,status,created_by_profile_id)
          SELECT ?,refund.vendor_id,'online',refund.order_id,'pre_delivery_cancel',?,?,
            COALESCE((SELECT SUM(item.unit_price_paise * item.quantity) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.discount_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.taxable_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.cgst_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.sgst_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.igst_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.cgst_paise + item.sgst_paise + item.igst_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            refund.amount_paise,'pending',?
          FROM payment_refunds refund WHERE refund.order_id=? AND refund.refund_receipt=? AND refund.sales_return_id IS NULL`)
          .bind(returnNumber, reason, creditNoteNumber, input.actorProfileId, order.id, refundReceipt)
      : db.prepare(`INSERT INTO sales_returns (return_number,vendor_id,source_type,source_id,reason,
          credit_note_number,gross_paise,discount_paise,taxable_paise,cgst_paise,sgst_paise,igst_paise,tax_paise,refund_paise,status,created_by_profile_id)
          SELECT ?,refund.vendor_id,'online',refund.order_id,?,?,
            COALESCE((SELECT SUM(item.unit_price_paise * item.quantity) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.discount_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.taxable_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.cgst_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.sgst_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.igst_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            COALESCE((SELECT SUM(item.cgst_paise + item.sgst_paise + item.igst_paise) FROM order_items item WHERE item.order_id=refund.order_id),0),
            refund.amount_paise,'pending',?
          FROM payment_refunds refund WHERE refund.order_id=? AND refund.refund_receipt=? AND refund.sales_return_id IS NULL`)
          .bind(returnNumber, reason, creditNoteNumber, input.actorProfileId, order.id, refundReceipt);
    const restoreInventoryStmt = hasFreeQuantity && hasOrderItemFree
      ? db.prepare(`UPDATE pharmacy_inventory SET quantity=quantity+COALESCE((
          SELECT SUM(item.quantity) FROM order_items item WHERE item.order_id=?
            AND item.inventory_id=pharmacy_inventory.id),0),
          free_quantity=free_quantity+COALESCE((
            SELECT SUM(item.free_quantity) FROM order_items item WHERE item.order_id=?
              AND item.inventory_id=pharmacy_inventory.id),0),
          updated_at=CURRENT_TIMESTAMP
          WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id=?)
            AND EXISTS (SELECT 1 FROM orders current_order JOIN payment_refunds refund ON refund.order_id=current_order.id
              WHERE current_order.id=? AND current_order.inventory_status='committed' AND refund.refund_receipt=? AND refund.status='pending')`)
          .bind(order.id, order.id, order.id, order.id, refundReceipt)
      : hasFreeQuantity && hasPurchasePrice
      ? db.prepare(`UPDATE pharmacy_inventory SET quantity=quantity+COALESCE((
          SELECT SUM(item.quantity) FROM order_items item WHERE item.order_id=?
            AND item.inventory_id=pharmacy_inventory.id),0),
          free_quantity=free_quantity+COALESCE((
            SELECT MAX(0, SUM(item.quantity) - CASE
              WHEN COALESCE(pharmacy_inventory.purchase_price_paise, 0) > 0
                THEN MIN(SUM(item.quantity), CAST(ROUND(SUM(item.cost_paise) * 1.0 / pharmacy_inventory.purchase_price_paise) AS INTEGER))
              ELSE 0
            END)
            FROM order_items item WHERE item.order_id=? AND item.inventory_id=pharmacy_inventory.id),0),
          updated_at=CURRENT_TIMESTAMP
          WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id=?)
            AND EXISTS (SELECT 1 FROM orders current_order JOIN payment_refunds refund ON refund.order_id=current_order.id
              WHERE current_order.id=? AND current_order.inventory_status='committed' AND refund.refund_receipt=? AND refund.status='pending')`)
          .bind(order.id, order.id, order.id, order.id, refundReceipt)
      : db.prepare(`UPDATE pharmacy_inventory SET quantity=quantity+COALESCE((
          SELECT SUM(item.quantity) FROM order_items item WHERE item.order_id=?
            AND item.inventory_id=pharmacy_inventory.id),0),updated_at=CURRENT_TIMESTAMP
          WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id=?)
            AND EXISTS (SELECT 1 FROM orders current_order JOIN payment_refunds refund ON refund.order_id=current_order.id
              WHERE current_order.id=? AND current_order.inventory_status='committed' AND refund.refund_receipt=? AND refund.status='pending')`)
          .bind(order.id, order.id, order.id, refundReceipt);
    try {
      const ledgerCaps = await detectStockLedgerCapabilities(db);
      await db.batch([
        db.prepare(`INSERT INTO payment_refunds (order_id,vendor_id,customer_profile_id,provider_payment_id,
          refund_receipt,amount_paise,status,reason,requested_by_profile_id)
          SELECT id,vendor_id,customer_profile_id,razorpay_payment_id,?,?, 'pending',?,?
          FROM orders WHERE id=? AND payment_method='online' AND payment_status='paid'
            AND inventory_status='committed' AND razorpay_payment_id<>''
            AND order_status NOT IN ('completed','cancelled') AND delivery_status IN (${allowedStatuses})`)
          .bind(refundReceipt, order.totalPaise, reason, input.actorProfileId, order.id),
        insertSalesReturnStmt,
        db.prepare(`UPDATE payment_refunds SET sales_return_id=(SELECT id FROM sales_returns WHERE return_number=?),
          updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND refund_receipt=? AND sales_return_id IS NULL`)
          .bind(returnNumber, order.id, refundReceipt),
        db.prepare(`INSERT INTO sales_return_items (sales_return_id,inventory_id,quantity,${
          hasReturnItemAlloc ? "paid_quantity,free_quantity," : ""
        }condition,disposition,
          gross_paise,discount_paise,taxable_paise,cgst_paise,sgst_paise,igst_paise,tax_paise,cost_paise,amount_paise)
          SELECT refund.sales_return_id,item.inventory_id,SUM(item.quantity),${
            hasReturnItemAlloc
              ? hasOrderItemPaid && hasOrderItemFree
                ? "SUM(item.paid_quantity),SUM(item.free_quantity),"
                : "SUM(item.quantity),0,"
              : ""
          }'unopened','restocked',
            SUM(item.unit_price_paise * item.quantity),SUM(item.discount_paise),SUM(item.taxable_paise),
            SUM(item.cgst_paise),SUM(item.sgst_paise),SUM(item.igst_paise),
            SUM(item.cgst_paise + item.sgst_paise + item.igst_paise),SUM(item.cost_paise),SUM(item.line_total_paise)
          FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
          JOIN order_items item ON item.order_id=current_order.id
          WHERE refund.order_id=? AND refund.refund_receipt=? AND current_order.inventory_status='committed'
          GROUP BY refund.sales_return_id,item.inventory_id`).bind(order.id, refundReceipt),
        restoreInventoryStmt,
        ledgerCaps.hasGroup2Snapshots
          ? db.prepare(`INSERT INTO stock_ledger (vendor_id,branch_id,inventory_id,product_id,movement_type,
              quantity_before,quantity_delta,balance_after,
              physical_before,physical_after,reserved_before,reserved_after,available_before,available_after,
              batch_number,reference_type,reference_id,reason,actor_profile_id)
              SELECT inventory.vendor_id,inventory.branch_id,inventory.id,inventory.product_id,'payment_refund_restore',
                inventory.quantity-SUM(item.quantity),SUM(item.quantity),inventory.quantity,
                inventory.quantity-SUM(item.quantity),inventory.quantity,
                inventory.reserved_quantity,inventory.reserved_quantity,
                (inventory.quantity-SUM(item.quantity))-inventory.reserved_quantity,inventory.quantity-inventory.reserved_quantity,
                inventory.batch_number,'payment_refund',refund.id,?,?
              FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
              JOIN order_items item ON item.order_id=current_order.id
              JOIN pharmacy_inventory inventory ON inventory.id=item.inventory_id
              WHERE refund.order_id=? AND refund.refund_receipt=? AND current_order.inventory_status='committed'
                AND NOT EXISTS (SELECT 1 FROM stock_ledger existing WHERE existing.reference_type='payment_refund'
                  AND existing.reference_id=refund.id AND existing.inventory_id=inventory.id)
              GROUP BY inventory.vendor_id,inventory.branch_id,inventory.id,inventory.product_id,inventory.quantity,inventory.reserved_quantity,inventory.batch_number,refund.id`)
              .bind(reason, input.actorProfileId, order.id, refundReceipt)
          : hasLedgerBranch
          ? db.prepare(`INSERT INTO stock_ledger (vendor_id,branch_id,inventory_id,movement_type,quantity_before,quantity_delta,balance_after,
            batch_number,reference_type,reference_id,reason,actor_profile_id)
            SELECT inventory.vendor_id,inventory.branch_id,inventory.id,'payment_refund_restore',inventory.quantity-SUM(item.quantity),SUM(item.quantity),inventory.quantity,
              inventory.batch_number,'payment_refund',refund.id,?,?
            FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
            JOIN order_items item ON item.order_id=current_order.id
            JOIN pharmacy_inventory inventory ON inventory.id=item.inventory_id
            WHERE refund.order_id=? AND refund.refund_receipt=? AND current_order.inventory_status='committed'
              AND NOT EXISTS (SELECT 1 FROM stock_ledger existing WHERE existing.reference_type='payment_refund'
                AND existing.reference_id=refund.id AND existing.inventory_id=inventory.id)
            GROUP BY inventory.vendor_id,inventory.branch_id,inventory.id,inventory.quantity,inventory.batch_number,refund.id`)
              .bind(reason, input.actorProfileId, order.id, refundReceipt)
          : db.prepare(`INSERT INTO stock_ledger (vendor_id,inventory_id,movement_type,quantity_delta,balance_after,
            reference_type,reference_id,reason,actor_profile_id)
            SELECT inventory.vendor_id,inventory.id,'payment_refund_restore',SUM(item.quantity),inventory.quantity,
              'payment_refund',refund.id,?,?
            FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
            JOIN order_items item ON item.order_id=current_order.id
            JOIN pharmacy_inventory inventory ON inventory.id=item.inventory_id
            WHERE refund.order_id=? AND refund.refund_receipt=? AND current_order.inventory_status='committed'
              AND NOT EXISTS (SELECT 1 FROM stock_ledger existing WHERE existing.reference_type='payment_refund'
                AND existing.reference_id=refund.id AND existing.inventory_id=inventory.id)
            GROUP BY inventory.vendor_id,inventory.id,inventory.quantity,refund.id`)
              .bind(reason, input.actorProfileId, order.id, refundReceipt),
        db.prepare(`INSERT INTO delivery_events (order_id,status,actor_profile_id,note)
          SELECT ?,'refund_requested',?,? WHERE EXISTS
            (SELECT 1 FROM payment_refunds WHERE order_id=? AND refund_receipt=? AND status='pending')`)
          .bind(order.id, input.actorProfileId, reason, order.id, refundReceipt),
        db.prepare(`UPDATE orders SET order_status='cancelled',delivery_status='cancelled',
          payment_status='refund_pending',inventory_status='released',updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND payment_status='paid' AND inventory_status='committed'
            AND order_status NOT IN ('completed','cancelled') AND delivery_status IN (${allowedStatuses})`)
          .bind(order.id),
      ]);
    } catch (error) {
      const raced = (await loadRefundsForOrder(db, order.id)).find(
        (item) => item.refundReceipt === refundReceipt,
      );
      if (raced) return { ...raced, duplicate: true, retry: false };
      throw error;
    }
  } else {
    try {
      await db.batch([
        db.prepare(`INSERT INTO payment_refunds (order_id,vendor_id,customer_profile_id,sales_return_id,provider_payment_id,
          refund_receipt,amount_paise,status,reason,requested_by_profile_id)
          SELECT id,vendor_id,customer_profile_id,?,razorpay_payment_id,?,?, 'pending',?,?
          FROM orders WHERE id=? AND payment_method='online' AND payment_status IN ('paid','partially_refunded')
            AND inventory_status='committed' AND razorpay_payment_id<>'' AND order_status<>'cancelled'`)
          .bind(validatedSalesReturnId, refundReceipt, requestedAmountPaise, reason, input.actorProfileId, order.id),
        db.prepare(`UPDATE orders SET payment_status='refund_pending',updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND payment_status IN ('paid','partially_refunded')`).bind(order.id),
        db.prepare(`INSERT INTO delivery_events (order_id,status,actor_profile_id,note)
          SELECT ?,'refund_requested',?,? WHERE EXISTS
            (SELECT 1 FROM payment_refunds WHERE refund_receipt=? AND status='pending')`)
          .bind(order.id, input.actorProfileId, `${reason} (${refundReceipt})`, refundReceipt),
      ]);
    } catch (error) {
      const raced = (await loadRefundsForOrder(db, order.id)).find(
        (item) => item.refundReceipt === refundReceipt,
      );
      if (raced) return { ...raced, duplicate: true, retry: false };
      if (/payment_refund_order_mismatch|UNIQUE constraint failed/i.test(error instanceof Error ? error.message : "")) {
        throw new PaymentLifecycleError("The order changed or another refund is already pending", 409);
      }
      throw error;
    }
  }

  const created = (await loadRefundsForOrder(db, order.id)).find(
    (item) => item.refundReceipt === refundReceipt,
  );
  if (!created) throw new PaymentLifecycleError("The order changed before the refund could start");
  return { ...created, duplicate: false, retry: false };
}

export async function beginFullOrderRefund(input: {
  db: PaymentDb;
  orderId: number;
  actorProfileId: number;
  actorRole: RefundActorRole;
  reason: string;
}) {
  return beginOrderRefund(input);
}

function cumulativeProRataAmount(totalPaise: number, cumulativeNumerator: number, denominator: number): number {
  if (totalPaise <= 0 || cumulativeNumerator <= 0 || denominator <= 0) return 0;
  if (cumulativeNumerator >= denominator) return totalPaise;
  const total = BigInt(totalPaise);
  const num = BigInt(cumulativeNumerator);
  const den = BigInt(denominator);
  return Number((total * num + den / BigInt(2)) / den);
}

type LocalRefundCandidate = Pick<RefundRecord, "id" | "orderId" | "orderNumber" | "vendorId" | "customerProfileId"
  | "salesReturnId" | "providerPaymentId" | "providerRefundId" | "refundReceipt" | "amountPaise" | "status"> & {
    orderTotalPaise: number;
    orderTaxPaise: number;
    deliveryStatus: string;
    requestedByProfileId: number;
  };

async function findPgRefundCandidate(
  tx: DbTransaction,
  input: { providerRefundId: string; refundReceipt?: string; providerPaymentId: string; amountPaise: number },
): Promise<LocalRefundCandidate | null> {
  const selectSql = `
    SELECT refund.id, refund.order_id AS "orderId", current_order.order_number AS "orderNumber",
      refund.vendor_id AS "vendorId", refund.customer_profile_id AS "customerProfileId",
      refund.sales_return_id AS "salesReturnId", refund.provider_payment_id AS "providerPaymentId",
      refund.provider_refund_id AS "providerRefundId", refund.refund_receipt AS "refundReceipt",
      refund.amount_paise AS "amountPaise", refund.status,
      refund.requested_by_profile_id AS "requestedByProfileId",
      current_order.total_paise AS "orderTotalPaise",
      COALESCE(current_order.tax_paise, 0) AS "orderTaxPaise",
      COALESCE(current_order.delivery_status, '') AS "deliveryStatus"
    FROM payment_refunds refund
    JOIN orders current_order ON current_order.id = refund.order_id
  `;
  if (input.providerRefundId) {
    const row = await tx.queryOne<LocalRefundCandidate>(
      `${selectSql} WHERE refund.provider_refund_id = $1 LIMIT 1`,
      [input.providerRefundId],
    );
    if (row) return row;
  }
  if (input.refundReceipt) {
    const row = await tx.queryOne<LocalRefundCandidate>(
      `${selectSql} WHERE refund.refund_receipt = $1 LIMIT 1`,
      [input.refundReceipt],
    );
    if (row) return row;
  }
  return tx.queryOne<LocalRefundCandidate>(
    `
      ${selectSql}
      WHERE refund.provider_payment_id = $1 AND refund.amount_paise = $2
      ORDER BY CASE refund.status WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, refund.id DESC
      LIMIT 1
    `,
    [input.providerPaymentId, input.amountPaise],
  );
}

async function reconcilePgProviderRefund(
  pgDb: DbClient | DbTransaction,
  input: {
    providerPaymentId: string;
    providerRefundId: string;
    refundReceipt?: string;
    amountPaise: number;
    status: ProviderRefundStatus;
    failureReason?: string;
    actorProfileId?: number | null;
  },
) {
  return runInOptionalPgTransaction(pgDb, async (tx) => {
    const preLookup = await findPgRefundCandidate(tx, input);
    if (!preLookup) throw new PaymentLifecycleError("Refund record not found", 404);

    // Tier E canonical lock order: lock orders FOR UPDATE -> sales_returns -> payment_refunds
    await tx.queryOne(`SELECT id FROM orders WHERE id = $1 FOR UPDATE`, [preLookup.orderId]);
    if (preLookup.salesReturnId !== null) {
      await tx.queryOne(`SELECT id FROM sales_returns WHERE id = $1 FOR UPDATE`, [preLookup.salesReturnId]);
    }
    const local = await tx.queryOne<LocalRefundCandidate>(
      `
        SELECT refund.id, refund.order_id AS "orderId", current_order.order_number AS "orderNumber",
          refund.vendor_id AS "vendorId", refund.customer_profile_id AS "customerProfileId",
          refund.sales_return_id AS "salesReturnId", refund.provider_payment_id AS "providerPaymentId",
          refund.provider_refund_id AS "providerRefundId", refund.refund_receipt AS "refundReceipt",
          refund.amount_paise AS "amountPaise", refund.status,
          refund.requested_by_profile_id AS "requestedByProfileId",
          current_order.total_paise AS "orderTotalPaise",
          COALESCE(current_order.tax_paise, 0) AS "orderTaxPaise",
          COALESCE(current_order.delivery_status, '') AS "deliveryStatus"
        FROM payment_refunds refund
        JOIN orders current_order ON current_order.id = refund.order_id
        WHERE refund.id = $1
        LIMIT 1
        FOR UPDATE OF refund
      `,
      [preLookup.id],
    );
    if (!local) throw new PaymentLifecycleError("Refund record not found", 404);

    if (
      local.providerPaymentId !== input.providerPaymentId
      || local.amountPaise !== input.amountPaise
      || (local.providerRefundId && input.providerRefundId && local.providerRefundId !== input.providerRefundId)
    ) {
      throw new PaymentLifecycleError("Provider refund does not match the local order", 409);
    }

    if (local.status === "processed") {
      return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: false, status: local.status };
    }

    const failureReason = String(input.failureReason ?? "").trim().slice(0, 300);
    const isPartialAmount = local.amountPaise < local.orderTotalPaise;

    if (input.status === "processed") {
      if (!input.providerRefundId.trim()) {
        throw new PaymentLifecycleError("Provider refund ID is required to complete refund", 409);
      }
      const processedNote = isPartialAmount
        ? `Partial payment refund processed (${local.refundReceipt})`
        : "Payment refund processed";
      const entryDate = istDateString();
      let accountingMode;
      try {
        accountingMode = await resolveVendorAccountingMode(tx, local.vendorId, entryDate);
      } catch (error) {
        if (error instanceof GlDomainError) {
          throw new PaymentLifecycleError(error.message, error.status);
        }
        throw error;
      }
      if (accountingMode.mode === "gl") {
        throw new PaymentLifecycleError("PostgreSQL GL posting for online provider refunds is deferred while gl_enabled=0", 409);
      }
      assertNoLegacyDualPosting(accountingMode.mode, "legacy", "online provider refund");

      let hasSalesReturnRecord = false;
      if (local.salesReturnId) {
        const srRow = await tx.queryOne<{ returnCategory: string }>(
          `SELECT return_category AS "returnCategory" FROM sales_returns WHERE id = $1 LIMIT 1`,
          [local.salesReturnId],
        );
        hasSalesReturnRecord = srRow?.returnCategory === "post_delivery_return";
      }

      const isDeliveredOrder = local.deliveryStatus === "delivered";
      const updatedRefund = await tx.queryOne<{ id: number }>(
        `
          UPDATE payment_refunds
          SET provider_refund_id = $1,
              status = 'processed',
              failure_reason = '',
              processed_at = COALESCE(processed_at, CURRENT_TIMESTAMP),
              failed_at = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $2 AND status <> 'processed'
          RETURNING id
        `,
        [input.providerRefundId, local.id],
      );

      if (local.salesReturnId !== null) {
        await tx.execute(
          `UPDATE sales_returns SET status = 'completed' WHERE id = $1 AND status <> 'completed'`,
          [local.salesReturnId],
        );
      }

      await tx.execute(
        `
          UPDATE orders
          SET payment_status = CASE
            WHEN COALESCE((SELECT SUM(r.amount_paise) FROM payment_refunds r WHERE r.order_id = $1 AND r.status = 'processed'), 0) >= total_paise THEN 'refunded'
            WHEN COALESCE((SELECT SUM(r.amount_paise) FROM payment_refunds r WHERE r.order_id = $1 AND r.status = 'processed'), 0) > 0 THEN 'partially_refunded'
            WHEN EXISTS (SELECT 1 FROM payment_refunds r WHERE r.order_id = $1 AND r.status = 'pending') THEN 'refund_pending'
            ELSE 'paid'
          END,
          updated_at = CURRENT_TIMESTAMP
          WHERE id = $1
        `,
        [local.orderId],
      );

      const actorId = input.actorProfileId ?? null;
      if (hasSalesReturnRecord) {
        await tx.execute(
          `
            INSERT INTO ledger_entries (
              vendor_id, account_code, entry_date, description, debit_paise,
              credit_paise, reference_type, reference_id, created_by_profile_id
            )
            SELECT vendor_id, 'CUSTOMER_REFUNDS', $1::date, 'Refund settled for linked sales return',
                   amount_paise, 0, 'payment_refund', id, $2
            FROM payment_refunds refund
            WHERE id = $3 AND status = 'processed'
              AND NOT EXISTS (
                SELECT 1 FROM ledger_entries entry
                WHERE entry.reference_type = 'payment_refund' AND entry.reference_id = refund.id
                  AND entry.account_code = 'CUSTOMER_REFUNDS'
              )
          `,
          [entryDate, actorId, local.id],
        );
      } else if (!isDeliveredOrder) {
        await tx.execute(
          `
            INSERT INTO ledger_entries (
              vendor_id, account_code, entry_date, description, debit_paise,
              credit_paise, reference_type, reference_id, created_by_profile_id
            )
            SELECT vendor_id, 'CUSTOMER_ADVANCES', $1::date, 'Pre-delivery cancellation refund',
                   amount_paise, 0, 'payment_refund', id, $2
            FROM payment_refunds refund
            WHERE id = $3 AND status = 'processed'
              AND NOT EXISTS (
                SELECT 1 FROM ledger_entries entry
                WHERE entry.reference_type = 'payment_refund' AND entry.reference_id = refund.id
                  AND entry.account_code = 'CUSTOMER_ADVANCES'
              )
          `,
          [entryDate, actorId, local.id],
        );
      } else {
        const priorStandalone = await tx.queryOne<{ priorAmountPaise: number }>(
          `
            SELECT COALESCE(SUM(amount_paise), 0)::bigint AS "priorAmountPaise"
            FROM payment_refunds
            WHERE order_id = $1 AND status = 'processed' AND id <> $2 AND sales_return_id IS NULL
          `,
          [local.orderId, local.id],
        );
        const priorPaise = Number(priorStandalone?.priorAmountPaise ?? 0);
        const gstReversalPaise = Math.min(
          local.amountPaise,
          Math.max(
            0,
            cumulativeProRataAmount(local.orderTaxPaise, priorPaise + local.amountPaise, local.orderTotalPaise)
              - cumulativeProRataAmount(local.orderTaxPaise, priorPaise, local.orderTotalPaise),
          ),
        );
        const revenueReversalPaise = local.amountPaise - gstReversalPaise;
        if (revenueReversalPaise > 0) {
          await tx.execute(
            `
              INSERT INTO ledger_entries (
                vendor_id, account_code, entry_date, description, debit_paise,
                credit_paise, reference_type, reference_id, created_by_profile_id
              )
              SELECT vendor_id, 'SALES_RETURNS', $1::date, 'Post-delivery standalone refund',
                     $2, 0, 'payment_refund', id, $3
              FROM payment_refunds refund
              WHERE id = $4 AND status = 'processed'
                AND NOT EXISTS (
                  SELECT 1 FROM ledger_entries entry
                  WHERE entry.reference_type = 'payment_refund' AND entry.reference_id = refund.id
                    AND entry.account_code = 'SALES_RETURNS'
                )
            `,
            [entryDate, revenueReversalPaise, actorId, local.id],
          );
        }
        if (gstReversalPaise > 0) {
          await tx.execute(
            `
              INSERT INTO ledger_entries (
                vendor_id, account_code, entry_date, description, debit_paise,
                credit_paise, reference_type, reference_id, created_by_profile_id
              )
              SELECT vendor_id, 'GST_PAYABLE', $1::date, 'GST reversal on standalone refund',
                     $2, 0, 'payment_refund', id, $3
              FROM payment_refunds refund
              WHERE id = $4 AND status = 'processed'
                AND NOT EXISTS (
                  SELECT 1 FROM ledger_entries entry
                  WHERE entry.reference_type = 'payment_refund' AND entry.reference_id = refund.id
                    AND entry.account_code = 'GST_PAYABLE'
                )
            `,
            [entryDate, gstReversalPaise, actorId, local.id],
          );
        }
      }

      await tx.execute(
        `
          INSERT INTO ledger_entries (
            vendor_id, account_code, entry_date, description, debit_paise,
            credit_paise, reference_type, reference_id, created_by_profile_id
          )
          SELECT vendor_id, 'RAZORPAY_CLEARING', $1::date, 'Razorpay refund settlement',
                 0, amount_paise, 'payment_refund', id, $2
          FROM payment_refunds refund
          WHERE id = $3 AND status = 'processed'
            AND NOT EXISTS (
              SELECT 1 FROM ledger_entries entry
              WHERE entry.reference_type = 'payment_refund' AND entry.reference_id = refund.id
                AND entry.account_code = 'RAZORPAY_CLEARING'
            )
        `,
        [entryDate, actorId, local.id],
      );

      await tx.execute(
        `
          INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
          SELECT $1, 'refund_processed', $2, $3
          WHERE NOT EXISTS (
            SELECT 1 FROM delivery_events WHERE order_id = $1 AND status = 'refund_processed' AND note = $3
          )
        `,
        [local.orderId, actorId, processedNote],
      );

      await tx.execute(
        `
          INSERT INTO notifications (
            profile_id, vendor_id, notification_type, severity, title, message, reference_type, reference_id
          )
          SELECT customer_profile_id, vendor_id, 'refund_processed', 'info', $1, $2, 'payment_refund', id
          FROM payment_refunds refund
          WHERE id = $3
            AND NOT EXISTS (
              SELECT 1 FROM notifications notification
              WHERE notification.reference_type = 'payment_refund'
                AND notification.reference_id = refund.id
                AND notification.notification_type = 'refund_processed'
            )
        `,
        [
          isPartialAmount ? "Partial refund processed" : "Refund processed",
          isPartialAmount
            ? `Your partial payment refund of ${(local.amountPaise / 100).toFixed(2)} INR has been processed by Razorpay.`
            : "Your payment refund has been processed by Razorpay.",
          local.id,
        ],
      );

      return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: Boolean(updatedRefund?.id), status: "processed" as const };
    }

    if (input.status === "failed") {
      if (local.status === "failed") {
        return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: false, status: "failed" as const };
      }
      const normalizedFailure = (failureReason || "Razorpay refund failed").trim();
      const failedReasonText = normalizedFailure.length >= 3 ? normalizedFailure : "Razorpay refund failed";
      const failedNote = isPartialAmount ? `${failedReasonText} (${local.refundReceipt})` : failedReasonText;

      const updatedRefund = await tx.queryOne<{ id: number }>(
        `
          UPDATE payment_refunds
          SET provider_refund_id = COALESCE(provider_refund_id, NULLIF($1, '')),
              status = 'failed',
              failure_reason = $2,
              failed_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $3 AND status = 'pending'
          RETURNING id
        `,
        [input.providerRefundId, failedReasonText, local.id],
      );
      if (local.salesReturnId !== null) {
        await tx.execute(
          `UPDATE sales_returns SET status = 'failed' WHERE id = $1 AND status <> 'completed'`,
          [local.salesReturnId],
        );
      }
      await tx.execute(
        `
          UPDATE orders
          SET payment_status = CASE
            WHEN COALESCE((SELECT SUM(r.amount_paise) FROM payment_refunds r WHERE r.order_id = $1 AND r.status = 'processed'), 0) > 0 THEN 'partially_refunded'
            ELSE 'paid'
          END,
          updated_at = CURRENT_TIMESTAMP
          WHERE id = $1 AND payment_status = 'refund_pending'
        `,
        [local.orderId],
      );
      await tx.execute(
        `
          INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
          SELECT $1, 'refund_failed', $2, $3
          WHERE NOT EXISTS (
            SELECT 1 FROM delivery_events WHERE order_id = $1 AND status = 'refund_failed' AND note = $3
          )
        `,
        [local.orderId, input.actorProfileId ?? null, failedNote],
      );
      return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: Boolean(updatedRefund?.id), status: "failed" as const };
    }

    const updatedPending = await tx.queryOne<{ id: number }>(
      `
        UPDATE payment_refunds
        SET provider_refund_id = $1,
            status = 'pending',
            failure_reason = '',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND status = 'pending' AND (provider_refund_id IS NULL OR provider_refund_id = $1)
        RETURNING id
      `,
      [input.providerRefundId, local.id],
    );
    if (updatedPending) {
      return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: true, status: "pending" as const };
    }
    const persisted = await tx.queryOne<{ status: ProviderRefundStatus }>(
      `SELECT status FROM payment_refunds WHERE id = $1`,
      [local.id],
    );
    return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: false, status: persisted?.status ?? local.status };
  });
}

export async function reconcileProviderRefund(input: {
  db: PaymentDb;
  providerPaymentId: string;
  providerRefundId: string;
  refundReceipt?: string;
  amountPaise: number;
  status: ProviderRefundStatus;
  failureReason?: string;
  actorProfileId?: number | null;
}) {
  if (isPgPaymentDb(input.db)) {
    return reconcilePgProviderRefund(input.db, input);
  }
  return reconcileD1ProviderRefund({ ...input, db: input.db as D1Database });
}

async function reconcileD1ProviderRefund(input: {
  db: D1Database;
  providerPaymentId: string;
  providerRefundId: string;
  refundReceipt?: string;
  amountPaise: number;
  status: ProviderRefundStatus;
  failureReason?: string;
  actorProfileId?: number | null;
}) {

  let local: LocalRefundCandidate | null = null;
  if (input.providerRefundId) {
    local = await input.db.prepare(`SELECT refund.id,refund.order_id AS orderId,current_order.order_number AS orderNumber,
      refund.vendor_id AS vendorId,refund.customer_profile_id AS customerProfileId,refund.sales_return_id AS salesReturnId,
      refund.provider_payment_id AS providerPaymentId,refund.provider_refund_id AS providerRefundId,
      refund.refund_receipt AS refundReceipt,refund.amount_paise AS amountPaise,refund.status,
      refund.requested_by_profile_id AS requestedByProfileId,
      current_order.total_paise AS orderTotalPaise,
      COALESCE(current_order.tax_paise, 0) AS orderTaxPaise,
      COALESCE(current_order.delivery_status, '') AS deliveryStatus
      FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
      WHERE refund.provider_refund_id=? LIMIT 1`)
      .bind(input.providerRefundId).first<LocalRefundCandidate>();
  }
  if (!local && input.refundReceipt) {
    local = await input.db.prepare(`SELECT refund.id,refund.order_id AS orderId,current_order.order_number AS orderNumber,
      refund.vendor_id AS vendorId,refund.customer_profile_id AS customerProfileId,refund.sales_return_id AS salesReturnId,
      refund.provider_payment_id AS providerPaymentId,refund.provider_refund_id AS providerRefundId,
      refund.refund_receipt AS refundReceipt,refund.amount_paise AS amountPaise,refund.status,
      refund.requested_by_profile_id AS requestedByProfileId,
      current_order.total_paise AS orderTotalPaise,
      COALESCE(current_order.tax_paise, 0) AS orderTaxPaise,
      COALESCE(current_order.delivery_status, '') AS deliveryStatus
      FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
      WHERE refund.refund_receipt=? LIMIT 1`)
      .bind(input.refundReceipt).first<LocalRefundCandidate>();
  }
  if (!local) {
    local = await input.db.prepare(`SELECT refund.id,refund.order_id AS orderId,current_order.order_number AS orderNumber,
      refund.vendor_id AS vendorId,refund.customer_profile_id AS customerProfileId,refund.sales_return_id AS salesReturnId,
      refund.provider_payment_id AS providerPaymentId,refund.provider_refund_id AS providerRefundId,
      refund.refund_receipt AS refundReceipt,refund.amount_paise AS amountPaise,refund.status,
      refund.requested_by_profile_id AS requestedByProfileId,
      current_order.total_paise AS orderTotalPaise,
      COALESCE(current_order.tax_paise, 0) AS orderTaxPaise,
      COALESCE(current_order.delivery_status, '') AS deliveryStatus
      FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
      WHERE refund.provider_payment_id=? AND refund.amount_paise=?
      ORDER BY CASE refund.status WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, refund.id DESC LIMIT 1`)
      .bind(input.providerPaymentId, input.amountPaise).first<LocalRefundCandidate>();
  }

  if (!local) throw new PaymentLifecycleError("Refund record not found", 404);
  if (local.providerPaymentId !== input.providerPaymentId || local.amountPaise !== input.amountPaise
    || (local.providerRefundId && input.providerRefundId && local.providerRefundId !== input.providerRefundId)) {
    throw new PaymentLifecycleError("Provider refund does not match the local order", 409);
  }
  if (local.status === "processed") {
    return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: false, status: local.status };
  }

  const failureReason = String(input.failureReason ?? "").trim().slice(0, 300);
  const isPartialAmount = local.amountPaise < local.orderTotalPaise;
  if (input.status === "processed") {
    const processedNote = isPartialAmount
      ? `Partial payment refund processed (${local.refundReceipt})`
      : "Payment refund processed";
    const entryDate = istDateString();
    let accountingMode;
    try {
      accountingMode = await resolveVendorAccountingMode(input.db, local.vendorId, entryDate);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new PaymentLifecycleError(error.message, error.status);
      }
      throw error;
    }

    const isDeliveredOrder = local.deliveryStatus === "delivered";
    let hasSalesReturnRecord = false;
    if (local.salesReturnId) {
      const hasReturnCat = await hasTableColumn(input.db, "sales_returns", "return_category");
      if (hasReturnCat) {
        const srRow = await input.db.prepare(
          `SELECT return_category AS returnCategory FROM sales_returns WHERE id = ? LIMIT 1`,
        ).bind(local.salesReturnId).first<{ returnCategory: string }>();
        hasSalesReturnRecord = srRow?.returnCategory === "post_delivery_return";
      } else if (accountingMode.mode === "gl") {
        hasSalesReturnRecord = Boolean(await input.db.prepare(
          `SELECT 1 AS present FROM journal_entry_sources WHERE source_table='sales_returns' AND source_id=? LIMIT 1`,
        ).bind(local.salesReturnId).first<{ present: number }>());
      } else {
        hasSalesReturnRecord = Boolean(await input.db.prepare(
          `SELECT 1 AS present FROM ledger_entries WHERE reference_type='sales_return' AND reference_id=? LIMIT 1`,
        ).bind(local.salesReturnId).first<{ present: number }>());
      }
    }

    let ledgerStatements: D1PreparedStatement[] = [];
    if (accountingMode.mode === "gl") {
      assertNoLegacyDualPosting(accountingMode.mode, "gl", "online provider refund");
      if (!hasSalesReturnRecord && isDeliveredOrder) {
        throw new PaymentLifecycleError(
          "Standalone post-delivery refunds without a linked sales return require CA approval of Section 34 GST treatment (OD-06)",
          409,
        );
      }
      try {
        const glPrepared = await prepareOnlineProviderRefundGlStatements({
          db: input.db,
          vendorId: local.vendorId,
          actorProfileId: input.actorProfileId ?? local.requestedByProfileId ?? local.customerProfileId,
          refundId: local.id,
          refundReceipt: local.refundReceipt,
          orderNumber: local.orderNumber,
          entryDate,
          kind: hasSalesReturnRecord ? "linked_sales_return" : "pre_delivery_cancel",
          amountPaise: local.amountPaise,
          providerRefundId: input.providerRefundId,
        });
        ledgerStatements = glPrepared.statements;
      } catch (error) {
        if (error instanceof GlDomainError) {
          throw new PaymentLifecycleError(error.message, error.status);
        }
        throw error;
      }
    } else {
      assertNoLegacyDualPosting(accountingMode.mode, "legacy", "online provider refund");
      if (hasSalesReturnRecord) {
        // Linked item-level return already posted SALES_RETURNS / GST_PAYABLE Dr and CUSTOMER_REFUNDS Cr;
        // settle CUSTOMER_REFUNDS against RAZORPAY_CLEARING without duplicate SALES_RETURNS debit.
        ledgerStatements.push(
          input.db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,
            credit_paise,reference_type,reference_id,created_by_profile_id)
            SELECT vendor_id,'CUSTOMER_REFUNDS',?,'Refund settled for linked sales return',amount_paise,0,'payment_refund',id,?
            FROM payment_refunds refund WHERE id=? AND status='processed' AND NOT EXISTS
              (SELECT 1 FROM ledger_entries entry WHERE entry.reference_type='payment_refund'
                AND entry.reference_id=refund.id AND entry.account_code='CUSTOMER_REFUNDS')`)
            .bind(entryDate, input.actorProfileId ?? null, local.id),
        );
      } else if (!isDeliveredOrder) {
        // Pre-delivery cancellation: reverse customer advance liability instead of recording sales returns.
        ledgerStatements.push(
          input.db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,
            credit_paise,reference_type,reference_id,created_by_profile_id)
            SELECT vendor_id,'CUSTOMER_ADVANCES',?,'Pre-delivery cancellation refund',amount_paise,0,'payment_refund',id,?
            FROM payment_refunds refund WHERE id=? AND status='processed' AND NOT EXISTS
              (SELECT 1 FROM ledger_entries entry WHERE entry.reference_type='payment_refund'
                AND entry.reference_id=refund.id AND entry.account_code='CUSTOMER_ADVANCES')`)
            .bind(entryDate, input.actorProfileId ?? null, local.id),
        );
      } else {
        // Post-delivery standalone refund (not linked to an item sales_return): reverse revenue and proportional GST.
        const priorStandalone = await input.db.prepare(
          `SELECT COALESCE(SUM(amount_paise), 0) AS priorAmountPaise
           FROM payment_refunds
           WHERE order_id = ? AND status = 'processed' AND id <> ? AND sales_return_id IS NULL`,
        ).bind(local.orderId, local.id).first<{ priorAmountPaise: number }>();
        const priorPaise = Number(priorStandalone?.priorAmountPaise ?? 0);
        const gstReversalPaise = Math.min(
          local.amountPaise,
          Math.max(
            0,
            cumulativeProRataAmount(local.orderTaxPaise, priorPaise + local.amountPaise, local.orderTotalPaise)
              - cumulativeProRataAmount(local.orderTaxPaise, priorPaise, local.orderTotalPaise),
          ),
        );
        const revenueReversalPaise = local.amountPaise - gstReversalPaise;
        if (revenueReversalPaise > 0) {
          ledgerStatements.push(
            input.db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,
              credit_paise,reference_type,reference_id,created_by_profile_id)
              SELECT vendor_id,'SALES_RETURNS',?,'Post-delivery standalone refund',?,0,'payment_refund',id,?
              FROM payment_refunds refund WHERE id=? AND status='processed' AND NOT EXISTS
                (SELECT 1 FROM ledger_entries entry WHERE entry.reference_type='payment_refund'
                  AND entry.reference_id=refund.id AND entry.account_code='SALES_RETURNS')`)
              .bind(entryDate, revenueReversalPaise, input.actorProfileId ?? null, local.id),
          );
        }
        if (gstReversalPaise > 0) {
          ledgerStatements.push(
            input.db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,
              credit_paise,reference_type,reference_id,created_by_profile_id)
              SELECT vendor_id,'GST_PAYABLE',?,'GST reversal on standalone refund',?,0,'payment_refund',id,?
              FROM payment_refunds refund WHERE id=? AND status='processed' AND NOT EXISTS
                (SELECT 1 FROM ledger_entries entry WHERE entry.reference_type='payment_refund'
                  AND entry.reference_id=refund.id AND entry.account_code='GST_PAYABLE')`)
              .bind(entryDate, gstReversalPaise, input.actorProfileId ?? null, local.id),
          );
        }
      }

      ledgerStatements.push(
        input.db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,
          credit_paise,reference_type,reference_id,created_by_profile_id)
          SELECT vendor_id,'RAZORPAY_CLEARING',?,'Razorpay refund settlement',0,amount_paise,'payment_refund',id,?
          FROM payment_refunds refund WHERE id=? AND status='processed' AND NOT EXISTS
            (SELECT 1 FROM ledger_entries entry WHERE entry.reference_type='payment_refund'
              AND entry.reference_id=refund.id AND entry.account_code='RAZORPAY_CLEARING')`)
          .bind(entryDate, input.actorProfileId ?? null, local.id),
      );
    }

    let results: D1Result<unknown>[];
    try {
      results = await input.db.batch([
        input.db.prepare(`UPDATE payment_refunds SET provider_refund_id=?,status='processed',failure_reason='',
          processed_at=COALESCE(processed_at,CURRENT_TIMESTAMP),failed_at=NULL,updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND status<>'processed'`).bind(input.providerRefundId, local.id),
        input.db.prepare("UPDATE sales_returns SET status='completed' WHERE id=? AND status<>'completed'").bind(local.salesReturnId),
        input.db.prepare(`UPDATE orders SET payment_status = CASE
            WHEN COALESCE((SELECT SUM(r.amount_paise) FROM payment_refunds r WHERE r.order_id = ? AND r.status = 'processed'), 0) >= total_paise THEN 'refunded'
            WHEN COALESCE((SELECT SUM(r.amount_paise) FROM payment_refunds r WHERE r.order_id = ? AND r.status = 'processed'), 0) > 0 THEN 'partially_refunded'
            WHEN EXISTS (SELECT 1 FROM payment_refunds r WHERE r.order_id = ? AND r.status = 'pending') THEN 'refund_pending'
            ELSE 'paid'
          END, updated_at=CURRENT_TIMESTAMP
          WHERE id=?`).bind(local.orderId, local.orderId, local.orderId, local.orderId),
        ...ledgerStatements,
        input.db.prepare(`INSERT INTO delivery_events (order_id,status,actor_profile_id,note)
          SELECT ?,'refund_processed',?,? WHERE NOT EXISTS
            (SELECT 1 FROM delivery_events WHERE order_id=? AND status='refund_processed' AND note=?)`)
          .bind(local.orderId, input.actorProfileId ?? null, processedNote, local.orderId, processedNote),
        input.db.prepare(`INSERT INTO notifications (profile_id,vendor_id,notification_type,severity,title,message,
          reference_type,reference_id)
          SELECT customer_profile_id,vendor_id,'refund_processed','info',?,
            ?,'payment_refund',id
          FROM payment_refunds refund WHERE id=? AND NOT EXISTS
            (SELECT 1 FROM notifications notification WHERE notification.reference_type='payment_refund'
              AND notification.reference_id=refund.id AND notification.notification_type='refund_processed')`)
          .bind(
            isPartialAmount ? "Partial refund processed" : "Refund processed",
            isPartialAmount
              ? `Your partial payment refund of ${(local.amountPaise / 100).toFixed(2)} INR has been processed by Razorpay.`
              : "Your payment refund has been processed by Razorpay.",
            local.id,
          ),
      ]);
    } catch (error) {
      try {
        mapPostingDbError(error);
      } catch (mapped) {
        if (mapped instanceof GlDomainError) {
          throw new PaymentLifecycleError(mapped.message, mapped.status);
        }
        throw mapped;
      }
    }
    return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: Boolean(results[0]?.meta.changes), status: "processed" as const };
  }

  if (input.status === "failed") {
    const failedNote = isPartialAmount
      ? `${failureReason || "Razorpay refund failed"} (${local.refundReceipt})`
      : (failureReason || "Razorpay refund failed");
    const results = await input.db.batch([
      input.db.prepare(`UPDATE payment_refunds SET provider_refund_id=COALESCE(provider_refund_id,?),status='failed',
        failure_reason=?,failed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status<>'processed'`)
        .bind(input.providerRefundId || null, failureReason || "Razorpay refund failed", local.id),
      input.db.prepare("UPDATE sales_returns SET status='failed' WHERE id=? AND status<>'completed'").bind(local.salesReturnId),
      input.db.prepare(`UPDATE orders SET payment_status = CASE
          WHEN COALESCE((SELECT SUM(r.amount_paise) FROM payment_refunds r WHERE r.order_id = ? AND r.status = 'processed'), 0) > 0 THEN 'partially_refunded'
          ELSE 'paid'
        END, updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND payment_status='refund_pending'`).bind(local.orderId, local.orderId),
      input.db.prepare(`INSERT INTO delivery_events (order_id,status,actor_profile_id,note)
        SELECT ?,'refund_failed',?,? WHERE NOT EXISTS
          (SELECT 1 FROM delivery_events WHERE order_id=? AND status='refund_failed' AND note=?)`)
        .bind(local.orderId, input.actorProfileId ?? null, failedNote, local.orderId, failedNote),
    ]);
    return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: Boolean(results[0]?.meta.changes), status: "failed" as const };
  }

  const result = await input.db.prepare(`UPDATE payment_refunds SET provider_refund_id=?,status='pending',
    failure_reason='',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending' AND (provider_refund_id IS NULL OR provider_refund_id=?)`)
    .bind(input.providerRefundId, local.id, input.providerRefundId).run();
  if (result.meta.changes) {
    return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: true, status: "pending" as const };
  }
  const persisted = await input.db.prepare("SELECT status FROM payment_refunds WHERE id=?")
    .bind(local.id).first<{ status: ProviderRefundStatus }>();
  return { refundId: local.id, orderId: local.orderId, vendorId: local.vendorId, changed: false, status: persisted?.status ?? local.status };
}
