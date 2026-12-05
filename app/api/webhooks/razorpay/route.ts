import type { DbClient, DbTransaction } from "../../../../db/client.ts";
import { getD1 } from "../../../../db/d1.ts";
import { withDomainDb } from "../../../../db/runtime.ts";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit.ts";
import { errorResponse } from "../../../../lib/auth-server.ts";
import {
  captureOnlineOrderPayment,
  InventoryReservationError,
  prepareOrderReservationReleaseStatements,
  releaseOrderReservations,
} from "../../../../lib/inventory-reservations.ts";
import { PaymentLifecycleError, reconcileProviderRefund, type ProviderRefundStatus } from "../../../../lib/payment-lifecycle.ts";
import { istDateString } from "../../../../lib/date-controls.ts";
import { GlDomainError } from "../../../../lib/gl-shared.ts";
import { fetchRazorpaySettlementRecon } from "../../../../lib/razorpay.ts";
import { ingestRazorpaySettlementBatch, type SettlementLineInput } from "../../../../lib/razorpay-settlement.ts";
import { getRequiredRuntimeValue } from "../../../../lib/runtime-env.ts";
import { constantTimeEqual, hmacHex, sha256Hex } from "../../../../lib/signatures.ts";
import {
  RAZORPAY_WEBHOOK_MAX_BYTES,
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../lib/bounded-request-body.ts";

type PaymentEntity = {
  id?: string;
  order_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  error_description?: string;
};

type RefundEntity = {
  id?: string;
  payment_id?: string;
  amount?: number;
  currency?: string;
  receipt?: string;
  status?: string;
  notes?: { urmed_order_id?: string };
};

type SettlementEntity = {
  id?: string;
  amount?: number;
  fees?: number;
  tax?: number;
  utr?: string;
  status?: string;
  created_at?: number;
  supplier_gstin?: string;
  tax_invoice_number?: string;
  tax_invoice_date?: string;
  items?: Array<{
    entity_id?: string;
    type?: string;
    amount?: number;
    debit?: number;
    credit?: number;
    fee?: number;
    tax?: number;
    order_id?: string;
    description?: string;
  }>;
};

type RazorpayWebhook = {
  event?: string;
  payload?: {
    payment?: { entity?: PaymentEntity };
    refund?: { entity?: RefundEntity };
    settlement?: { entity?: SettlementEntity };
  };
};

function refundStatus(eventType: string, refund: RefundEntity): ProviderRefundStatus | null {
  if (eventType === "refund.processed") return "processed";
  if (eventType === "refund.failed") return "failed";
  if (eventType === "refund.created" && refund.status === "pending") return "pending";
  return null;
}

function isPgClient(value: D1Database | DbClient): value is DbClient {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

async function appendWebhookAudit(input: {
  db: D1Database;
  vendorId: number | null;
  action: string;
  entityType: string;
  entityId: string | number;
  after: unknown;
  reason?: string;
  requestId: string;
}) {
  const exists = await input.db.prepare(`SELECT id FROM audit_events
    WHERE action=? AND entity_type=? AND entity_id=? LIMIT 1`)
    .bind(input.action, input.entityType, String(input.entityId)).first<{ id: number }>();
  if (exists) return;
  await appendAuditEvent(input, input.db);
}

async function appendPgWebhookAudit(tx: DbTransaction, input: {
  vendorId: number | null;
  action: string;
  entityType: string;
  entityId: string | number;
  after: unknown;
  reason?: string;
  requestId: string;
}) {
  const exists = await tx.queryOne<{ id: number }>(
    `SELECT id
     FROM audit_events
     WHERE action = $1 AND entity_type = $2 AND entity_id = $3
     LIMIT 1`,
    [input.action, input.entityType, String(input.entityId)],
  );
  if (exists) return;
  await appendAuditEventInTransaction(tx, input);
}

type WebhookMatchedRefund = {
  id: number;
  amountPaise: number;
  orderId: number;
  vendorId: number;
  totalPaise: number;
  providerOrderId: string;
};

type WebhookOrder = {
  id: number;
  vendorId: number;
  totalPaise: number;
  providerOrderId: string;
};

async function prepareSettlementWebhookIngestionArgs(settlement: SettlementEntity) {
  const sDate = settlement.created_at
    ? istDateString(new Date(Number(settlement.created_at) * 1000))
    : istDateString();
  let rawItems = Array.isArray(settlement.items) ? settlement.items : null;
  if (!rawItems) {
    try {
      const [y, m, d] = sDate.split("-").map(Number);
      const fetched = await fetchRazorpaySettlementRecon({ year: y!, month: m!, day: d!, count: 100 });
      rawItems = fetched.filter((row) => row.settlement_id === settlement.id);
    } catch {
      rawItems = [];
    }
  }
  let grossCapture = 0;
  let refundDeduction = 0;
  let adjustment = 0;
  const lines: SettlementLineInput[] = [];
  for (const item of rawItems) {
    const itemType = String(item.type ?? "").toLowerCase();
    const eid = String(item.entity_id ?? "").trim();
    if (!eid) continue;
    const feeVal = Number(item.fee ?? 0);
    const taxVal = Number(item.tax ?? 0);
    if (itemType === "payment") {
      const amt = Math.abs(Number(item.amount ?? item.credit ?? 0));
      grossCapture += amt;
      lines.push({
        entityType: "payment",
        providerEntityId: eid,
        providerOrderId: String(item.order_id ?? ""),
        grossAmountPaise: amt,
        feePaise: feeVal,
        taxPaise: taxVal,
      });
    } else if (itemType === "refund") {
      const amt = Math.abs(Number(item.amount ?? item.debit ?? 0));
      refundDeduction += amt;
      lines.push({
        entityType: "refund",
        providerEntityId: eid,
        providerOrderId: String(item.order_id ?? ""),
        grossAmountPaise: -amt,
        feePaise: feeVal,
        taxPaise: taxVal,
      });
    } else {
      const signed = Number(item.credit ?? 0) > 0
        ? Number(item.credit ?? 0)
        : -Math.abs(Number(item.debit ?? item.amount ?? 0));
      adjustment += signed;
      lines.push({
        entityType: "adjustment",
        providerEntityId: eid,
        providerOrderId: String(item.order_id ?? ""),
        grossAmountPaise: signed,
        feePaise: feeVal,
        taxPaise: taxVal,
        notes: item.description ? String(item.description) : "",
      });
    }
  }
  const feePaise = Number(settlement.fees ?? 0);
  const feeTaxPaise = Number(settlement.tax ?? 0);
  const netSettlementPaise = Number(settlement.amount ?? 0);
  if (lines.length === 0 && grossCapture === 0 && refundDeduction === 0 && adjustment === 0) {
    grossCapture = Math.max(0, netSettlementPaise + feePaise + feeTaxPaise);
    if (netSettlementPaise + feePaise + feeTaxPaise < 0) {
      refundDeduction = Math.abs(netSettlementPaise + feePaise + feeTaxPaise);
    }
  }

  return {
    providerSettlementId: settlement.id!,
    utr: String(settlement.utr ?? ""),
    settlementDate: sDate,
    grossCapturePaise: grossCapture,
    refundDeductionPaise: refundDeduction,
    adjustmentPaise: adjustment,
    feePaise,
    feeTaxPaise,
    netSettlementPaise,
    supplierGstin: settlement.supplier_gstin,
    taxInvoiceNumber: settlement.tax_invoice_number,
    taxInvoiceDate: settlement.tax_invoice_date,
    rawSummary: settlement,
    items: lines,
  };
}

async function processPgWebhook(conn: DbClient, input: {
  raw: string;
  payloadHash: string;
  eventType: string;
  providerEventId: string;
  requestId: string;
  payment: PaymentEntity | undefined;
  refund: RefundEntity | undefined;
  settlement: SettlementEntity | undefined;
}): Promise<Response> {
  const { eventType, payment, refund, settlement, providerEventId, payloadHash, requestId } = input;
  if (eventType === "settlement.processed" && (!settlement || !settlement.id || settlement.status !== "processed"
    || !Number.isInteger(settlement.amount) || !Number.isInteger(settlement.fees ?? 0) || !Number.isInteger(settlement.tax ?? 0))) {
    return Response.json({ error: "Webhook settlement payload is incomplete or invalid" }, { status: 409 });
  }

  // Keep external Razorpay recon API fetches strictly outside open DB transactions.
  let preparedSettlement: Awaited<ReturnType<typeof prepareSettlementWebhookIngestionArgs>> | null = null;
  if (settlement && eventType === "settlement.processed") {
    const existingEvent = await conn.queryOne<{ id: number }>(
      `SELECT id FROM payment_events WHERE provider_event_id = $1 LIMIT 1`,
      [providerEventId],
    );
    if (existingEvent) {
      return Response.json({ received: true, duplicate: true });
    }
    preparedSettlement = await prepareSettlementWebhookIngestionArgs(settlement);
  }

  try {
    return await conn.transaction(async (tx) => {
      const matchedRefund = refund
        ? (refund.id
          ? await tx.queryOne<WebhookMatchedRefund>(
            `SELECT refund.id,
                    refund.amount_paise AS "amountPaise",
                    current_order.id AS "orderId",
                    current_order.vendor_id AS "vendorId",
                    current_order.total_paise AS "totalPaise",
                    current_order.razorpay_order_id AS "providerOrderId"
             FROM payment_refunds refund
             JOIN orders current_order ON current_order.id = refund.order_id
             WHERE refund.provider_refund_id = $1
             LIMIT 1`,
            [refund.id],
          )
          : null)
          ?? (refund.receipt
            ? await tx.queryOne<WebhookMatchedRefund>(
              `SELECT refund.id,
                      refund.amount_paise AS "amountPaise",
                      current_order.id AS "orderId",
                      current_order.vendor_id AS "vendorId",
                      current_order.total_paise AS "totalPaise",
                      current_order.razorpay_order_id AS "providerOrderId"
               FROM payment_refunds refund
               JOIN orders current_order ON current_order.id = refund.order_id
               WHERE refund.refund_receipt = $1
               LIMIT 1`,
              [refund.receipt],
            )
            : null)
          ?? (refund.payment_id && Number.isInteger(refund.amount)
            ? await tx.queryOne<WebhookMatchedRefund>(
              `SELECT refund.id,
                      refund.amount_paise AS "amountPaise",
                      current_order.id AS "orderId",
                      current_order.vendor_id AS "vendorId",
                      current_order.total_paise AS "totalPaise",
                      current_order.razorpay_order_id AS "providerOrderId"
               FROM payment_refunds refund
               JOIN orders current_order ON current_order.id = refund.order_id
               WHERE refund.provider_payment_id = $1
                 AND refund.amount_paise = $2
               ORDER BY CASE refund.status WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, refund.id DESC
               LIMIT 1`,
              [refund.payment_id, refund.amount],
            )
            : null)
        : null;

      const order: WebhookOrder | null = payment?.order_id
        ? await tx.queryOne<WebhookOrder>(
          `SELECT id,
                  vendor_id AS "vendorId",
                  total_paise AS "totalPaise",
                  razorpay_order_id AS "providerOrderId"
           FROM orders
           WHERE razorpay_order_id = $1
           LIMIT 1`,
          [payment.order_id],
        )
        : matchedRefund
          ? {
            id: matchedRefund.orderId,
            vendorId: matchedRefund.vendorId,
            totalPaise: matchedRefund.totalPaise,
            providerOrderId: matchedRefund.providerOrderId,
          }
          : null;

      if (order && payment && (payment.amount !== order.totalPaise || payment.currency !== "INR"
        || payment.order_id !== order.providerOrderId)) {
        return Response.json({ error: "Webhook payment does not match the local order" }, { status: 409 });
      }
      if (refund && (!refund.id || !refund.payment_id || refund.currency !== "INR"
        || !Number.isInteger(refund.amount) || refund.amount! < 1
        || (matchedRefund && (refund.amount !== matchedRefund.amountPaise || refund.amount! > matchedRefund.totalPaise)))) {
        return Response.json({ error: "Webhook refund does not match the local order" }, { status: 409 });
      }

      const inserted = await tx.queryOne<{ id: number }>(
        `INSERT INTO payment_events (provider_event_id, order_id, event_type, payload_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (provider_event_id) DO NOTHING
         RETURNING id`,
        [providerEventId, order?.id ?? null, eventType, payloadHash],
      );
      if (!inserted) {
        return Response.json({ received: true, duplicate: true });
      }

      if (order && payment && eventType === "payment.captured") {
        if (payment.status !== "captured") {
          throw new PaymentLifecycleError("Captured-payment webhook has an invalid provider status", 409);
        }
        const result = await captureOnlineOrderPayment({
          db: tx,
          orderId: order.id,
          paymentId: payment.id ?? "",
          note: "Online payment captured",
        });
        await appendPgWebhookAudit(tx, {
          vendorId: order.vendorId,
          action: "payment.captured",
          entityType: "order",
          entityId: order.id,
          after: { providerPaymentId: payment.id, amountPaise: payment.amount, duplicate: result.duplicate },
          requestId,
        });
      }

      if (order && payment && eventType === "payment.failed") {
        // Tier A canonical lock order: releaseOrderReservations locks orders FOR UPDATE before pharmacy_inventory/reservations
        await releaseOrderReservations({
          db: tx,
          orderId: order.id,
          status: "released",
          reason: "Online payment failed",
        });
        await tx.execute(
          `UPDATE orders
           SET payment_status = 'failed',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1
             AND payment_status NOT IN ('paid', 'refunded', 'refund_pending')`,
          [order.id],
        );
        await tx.execute(
          `INSERT INTO delivery_events (order_id, status, note)
           SELECT $1::bigint, 'payment_failed', $2::text
           WHERE NOT EXISTS (
             SELECT 1 FROM delivery_events WHERE order_id = $1::bigint AND status = 'payment_failed'
           )`,
          [order.id, String(payment.error_description ?? "Online payment failed").slice(0, 300)],
        );
        await appendPgWebhookAudit(tx, {
          vendorId: order.vendorId,
          action: "payment.failed",
          entityType: "order",
          entityId: order.id,
          after: { providerPaymentId: payment.id, amountPaise: payment.amount },
          reason: payment.error_description ?? "Online payment failed",
          requestId,
        });
      }

      const normalizedRefundStatus = refund ? refundStatus(eventType, refund) : null;
      if (order && refund && normalizedRefundStatus) {
        const reconciled = await reconcileProviderRefund({
          db: tx,
          providerPaymentId: refund.payment_id!,
          providerRefundId: refund.id!,
          refundReceipt: refund.receipt,
          amountPaise: refund.amount!,
          status: normalizedRefundStatus,
          failureReason: normalizedRefundStatus === "failed" ? "Razorpay reported that the refund failed" : "",
        });
        await appendPgWebhookAudit(tx, {
          vendorId: reconciled.vendorId,
          action: `payment.refund_${reconciled.status}`,
          entityType: "payment_refund",
          entityId: reconciled.refundId,
          after: { providerRefundId: refund.id, status: reconciled.status, amountPaise: refund.amount },
          requestId,
        });
      }

      if (settlement && eventType === "settlement.processed" && preparedSettlement) {
        const ingested = await ingestRazorpaySettlementBatch({
          db: tx,
          actorProfileId: null,
          source: "webhook",
          idempotencyKey: `rzp-wh:${providerEventId}`,
          ...preparedSettlement,
          requestId,
        });
        await appendPgWebhookAudit(tx, {
          vendorId: null,
          action: "razorpay.settlement_webhook_ingested",
          entityType: "razorpay_settlement",
          entityId: ingested.settlement.id,
          after: {
            providerSettlementId: settlement.id,
            status: ingested.settlement.status,
            duplicate: ingested.duplicate,
          },
          requestId,
        });
      }

      return Response.json({ received: true });
    });
  } catch (error) {
    if (error instanceof InventoryReservationError || error instanceof PaymentLifecycleError || error instanceof GlDomainError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}

export async function POST(request: Request) {
  try {
    const raw = await readBoundedRequestText(request, RAZORPAY_WEBHOOK_MAX_BYTES);
    const received = request.headers.get("x-razorpay-signature") ?? "";
    const expected = await hmacHex(getRequiredRuntimeValue("RAZORPAY_WEBHOOK_SECRET"), raw);
    if (!constantTimeEqual(expected, received)) return Response.json({ error: "Invalid webhook signature" }, { status: 401 });
    const payload = JSON.parse(raw) as RazorpayWebhook;
    const eventType = payload.event ?? "unknown";
    const payment = payload.payload?.payment?.entity;
    const refund = payload.payload?.refund?.entity;
    const settlement = payload.payload?.settlement?.entity;
    const entityId = settlement?.id ?? refund?.id ?? payment?.id;
    const payloadHash = await sha256Hex(raw);
    const providerEventId = `${eventType}:${entityId ?? payloadHash}`;
    const requestId = request.headers.get("cf-ray") ?? "";

    return await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        return processPgWebhook(conn, {
          raw,
          payloadHash,
          eventType,
          providerEventId,
          requestId,
          payment,
          refund,
          settlement,
        });
      }

      const db = getD1();
    const matchedRefund = refund
      ? (refund.id
        ? await db.prepare(`SELECT refund.id,refund.amount_paise AS amountPaise,current_order.id AS orderId,
            current_order.vendor_id AS vendorId,current_order.total_paise AS totalPaise,
            current_order.razorpay_order_id AS providerOrderId
            FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
            WHERE refund.provider_refund_id=? LIMIT 1`).bind(refund.id)
          .first<{ id: number; amountPaise: number; orderId: number; vendorId: number; totalPaise: number; providerOrderId: string }>()
        : null)
        ?? (refund.receipt
          ? await db.prepare(`SELECT refund.id,refund.amount_paise AS amountPaise,current_order.id AS orderId,
              current_order.vendor_id AS vendorId,current_order.total_paise AS totalPaise,
              current_order.razorpay_order_id AS providerOrderId
              FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
              WHERE refund.refund_receipt=? LIMIT 1`).bind(refund.receipt)
            .first<{ id: number; amountPaise: number; orderId: number; vendorId: number; totalPaise: number; providerOrderId: string }>()
          : null)
        ?? (refund.payment_id && Number.isInteger(refund.amount)
          ? await db.prepare(`SELECT refund.id,refund.amount_paise AS amountPaise,current_order.id AS orderId,
              current_order.vendor_id AS vendorId,current_order.total_paise AS totalPaise,
              current_order.razorpay_order_id AS providerOrderId
              FROM payment_refunds refund JOIN orders current_order ON current_order.id=refund.order_id
              WHERE refund.provider_payment_id=? AND refund.amount_paise=?
              ORDER BY CASE refund.status WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, refund.id DESC LIMIT 1`)
            .bind(refund.payment_id, refund.amount)
            .first<{ id: number; amountPaise: number; orderId: number; vendorId: number; totalPaise: number; providerOrderId: string }>()
          : null)
      : null;

    const order = payment?.order_id
      ? await db.prepare(`SELECT id,vendor_id AS vendorId,total_paise AS totalPaise,
          razorpay_order_id AS providerOrderId FROM orders WHERE razorpay_order_id=? LIMIT 1`)
        .bind(payment.order_id).first<{ id: number; vendorId: number; totalPaise: number; providerOrderId: string }>()
      : matchedRefund
        ? {
          id: matchedRefund.orderId,
          vendorId: matchedRefund.vendorId,
          totalPaise: matchedRefund.totalPaise,
          providerOrderId: matchedRefund.providerOrderId,
        }
        : null;

    if (order && payment && (payment.amount !== order.totalPaise || payment.currency !== "INR"
      || payment.order_id !== order.providerOrderId)) {
      return Response.json({ error: "Webhook payment does not match the local order" }, { status: 409 });
    }
    if (refund && (!refund.id || !refund.payment_id || refund.currency !== "INR"
      || !Number.isInteger(refund.amount) || refund.amount! < 1
      || (matchedRefund && (refund.amount !== matchedRefund.amountPaise || refund.amount! > matchedRefund.totalPaise)))) {
      return Response.json({ error: "Webhook refund does not match the local order" }, { status: 409 });
    }
    if (eventType === "settlement.processed" && (!settlement || !settlement.id || settlement.status !== "processed"
      || !Number.isInteger(settlement.amount) || !Number.isInteger(settlement.fees ?? 0) || !Number.isInteger(settlement.tax ?? 0))) {
      return Response.json({ error: "Webhook settlement payload is incomplete or invalid" }, { status: 409 });
    }

    const inserted = await db.prepare("INSERT OR IGNORE INTO payment_events (provider_event_id, order_id, event_type, payload_hash) VALUES (?, ?, ?, ?)")
      .bind(providerEventId, order?.id ?? null, eventType, await sha256Hex(raw)).run();
    if (!inserted.meta.changes) return Response.json({ received: true, duplicate: true });

    try {
      if (order && payment && eventType === "payment.captured") {
        if (payment.status !== "captured") throw new PaymentLifecycleError("Captured-payment webhook has an invalid provider status", 409);
        const result = await captureOnlineOrderPayment({
          db,
          orderId: order.id,
          paymentId: payment.id ?? "",
          note: "Online payment captured",
        });
        await appendWebhookAudit({
          db,
          vendorId: order.vendorId,
          action: "payment.captured",
          entityType: "order",
          entityId: order.id,
          after: { providerPaymentId: payment.id, amountPaise: payment.amount, duplicate: result.duplicate },
          requestId: request.headers.get("cf-ray") ?? "",
        });
      }
      if (order && payment && eventType === "payment.failed") {
        await db.batch([
          ...prepareOrderReservationReleaseStatements(db, {
            orderId: order.id,
            status: "released",
            reason: "Online payment failed",
          }),
          db.prepare("UPDATE orders SET payment_status='failed',updated_at=CURRENT_TIMESTAMP WHERE id=? AND payment_status NOT IN ('paid','refunded','refund_pending')")
            .bind(order.id),
          db.prepare(`INSERT INTO delivery_events (order_id,status,note)
            SELECT ?,'payment_failed',? WHERE NOT EXISTS
              (SELECT 1 FROM delivery_events WHERE order_id=? AND status='payment_failed')`)
            .bind(order.id, String(payment.error_description ?? "Online payment failed").slice(0, 300), order.id),
        ]);
        await appendWebhookAudit({
          db,
          vendorId: order.vendorId,
          action: "payment.failed",
          entityType: "order",
          entityId: order.id,
          after: { providerPaymentId: payment.id, amountPaise: payment.amount },
          reason: payment.error_description ?? "Online payment failed",
          requestId: request.headers.get("cf-ray") ?? "",
        });
      }
      const normalizedRefundStatus = refund ? refundStatus(eventType, refund) : null;
      if (order && refund && normalizedRefundStatus) {
        const reconciled = await reconcileProviderRefund({
          db,
          providerPaymentId: refund.payment_id!,
          providerRefundId: refund.id!,
          refundReceipt: refund.receipt,
          amountPaise: refund.amount!,
          status: normalizedRefundStatus,
          failureReason: normalizedRefundStatus === "failed" ? "Razorpay reported that the refund failed" : "",
        });
        await appendWebhookAudit({
          db,
          vendorId: reconciled.vendorId,
          action: `payment.refund_${reconciled.status}`,
          entityType: "payment_refund",
          entityId: reconciled.refundId,
          after: { providerRefundId: refund.id, status: reconciled.status, amountPaise: refund.amount },
          requestId: request.headers.get("cf-ray") ?? "",
        });
      }
      if (settlement && eventType === "settlement.processed") {
        const prepared = await prepareSettlementWebhookIngestionArgs(settlement);
        const ingested = await ingestRazorpaySettlementBatch({
          db,
          actorProfileId: null,
          source: "webhook",
          idempotencyKey: `rzp-wh:${providerEventId}`,
          ...prepared,
          requestId: request.headers.get("cf-ray") ?? "",
        });
        await appendWebhookAudit({
          db,
          vendorId: null,
          action: "razorpay.settlement_webhook_ingested",
          entityType: "razorpay_settlement",
          entityId: ingested.settlement.id,
          after: {
            providerSettlementId: settlement.id,
            status: ingested.settlement.status,
            duplicate: ingested.duplicate,
          },
          requestId: request.headers.get("cf-ray") ?? "",
        });
      }
    } catch (error) {
      await db.prepare("DELETE FROM payment_events WHERE provider_event_id=?").bind(providerEventId).run();
      if (error instanceof InventoryReservationError || error instanceof PaymentLifecycleError || error instanceof GlDomainError) {
        return Response.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }
    return Response.json({ received: true });
    });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json({
        error: "Razorpay webhook payload exceeds the 256 KiB limit",
        code: "webhook_payload_too_large",
      }, { status: 413, headers: { "Cache-Control": "no-store" } });
    }
    return errorResponse(error);
  }
}
