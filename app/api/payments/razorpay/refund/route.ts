import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../../../lib/auth-server";
import {
  beginFullOrderRefund,
  beginOrderRefund,
  PaymentLifecycleError,
  reconcileProviderRefund,
  type RefundActorRole,
} from "../../../../../lib/payment-lifecycle";
import { createRazorpayRefund, RazorpayProviderError } from "../../../../../lib/razorpay";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

function isPgClient(value: D1Database | DbClient): value is DbClient {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

export async function POST(request: Request) {
  try {
    const authenticated = await requireLocalProfile(request, ["customer", "vendor", "admin"]);
    const { profile } = authenticated;
    const vendorAccess = profile.role === "vendor"
      ? await requireVendorPermission(request, "sale.write", authenticated)
      : null;

    const body = await request.json() as Record<string, unknown>;
    const orderId = Number(body.orderId);
    const reason = String(body.reason ?? "").trim();
    const rawAmountPaise = body.amountPaise;
    const amountPaise = rawAmountPaise === undefined || rawAmountPaise === null || rawAmountPaise === ""
      ? undefined
      : Number(rawAmountPaise);
    const rawSalesReturnId = body.salesReturnId;
    const salesReturnId = rawSalesReturnId === undefined || rawSalesReturnId === null || rawSalesReturnId === ""
      ? null
      : Number(rawSalesReturnId);
    const idempotencyKey = String(
      request.headers.get("x-refund-idempotency")
      ?? request.headers.get("x-idempotency-key")
      ?? body.idempotencyKey
      ?? "",
    ).trim();

    if (!Number.isInteger(orderId) || orderId < 1) {
      return Response.json({ error: "Order is invalid" }, { status: 400 });
    }
    if (amountPaise !== undefined && (!Number.isInteger(amountPaise) || amountPaise < 1)) {
      return Response.json({ error: "Refund amount must be a positive integer in paise" }, { status: 400 });
    }
    if (salesReturnId !== null && (!Number.isInteger(salesReturnId) || salesReturnId < 1)) {
      return Response.json({ error: "Sales return is invalid" }, { status: 400 });
    }

    const requestId = request.headers.get("cf-ray") ?? "";
    const beginOutcome = await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          const order = await tx.queryOne<{ id: number; vendorId: number; customerProfileId: number }>(
            `SELECT id, vendor_id AS "vendorId", customer_profile_id AS "customerProfileId" FROM orders WHERE id = $1 LIMIT 1`,
            [orderId],
          );
          const permitted = order && (profile.role === "admin" || order.customerProfileId === profile.id
            || (profile.role === "vendor" && order.vendorId === vendorAccess!.vendorId));
          if (!permitted) return { notFound: true as const };

          const refund = amountPaise === undefined && salesReturnId === null && !idempotencyKey
            ? await beginFullOrderRefund({
                db: tx,
                orderId,
                actorProfileId: profile.id,
                actorRole: profile.role as RefundActorRole,
                reason,
              })
            : await beginOrderRefund({
                db: tx,
                orderId,
                actorProfileId: profile.id,
                actorRole: profile.role as RefundActorRole,
                reason,
                amountPaise,
                salesReturnId,
                idempotencyKey,
              });
          if (!refund.duplicate || refund.retry) {
            await appendAuditEventInTransaction(tx, {
              vendorId: refund.vendorId,
              actorProfileId: profile.id,
              action: refund.retry ? "payment.refund_retried" : "payment.refund_requested",
              entityType: "payment_refund",
              entityId: refund.id,
              after: { orderId, amountPaise: refund.amountPaise, status: "pending" },
              reason,
              requestId,
            });
          }
          return { notFound: false as const, refund };
        });
      }

      const db = conn as D1Database;
      const order = await db.prepare(`SELECT id,vendor_id AS vendorId,customer_profile_id AS customerProfileId
        FROM orders WHERE id=? LIMIT 1`).bind(orderId)
        .first<{ id: number; vendorId: number; customerProfileId: number }>();
      const permitted = order && (profile.role === "admin" || order.customerProfileId === profile.id
        || (profile.role === "vendor" && order.vendorId === vendorAccess!.vendorId));
      if (!permitted) return { notFound: true as const };

      const refund = amountPaise === undefined && salesReturnId === null && !idempotencyKey
        ? await beginFullOrderRefund({
            db,
            orderId,
            actorProfileId: profile.id,
            actorRole: profile.role as RefundActorRole,
            reason,
          })
        : await beginOrderRefund({
            db,
            orderId,
            actorProfileId: profile.id,
            actorRole: profile.role as RefundActorRole,
            reason,
            amountPaise,
            salesReturnId,
            idempotencyKey,
          });
      if (!refund.duplicate || refund.retry) {
        await appendAuditEvent({
          vendorId: refund.vendorId,
          actorProfileId: profile.id,
          action: refund.retry ? "payment.refund_retried" : "payment.refund_requested",
          entityType: "payment_refund",
          entityId: refund.id,
          after: { orderId, amountPaise: refund.amountPaise, status: "pending" },
          reason,
          requestId,
        }, db);
      }
      return { notFound: false as const, refund };
    });

    if (beginOutcome.notFound) return Response.json({ error: "Order not found" }, { status: 404 });
    const { refund } = beginOutcome;
    if (refund.status === "processed") {
      return Response.json({ refund: { id: refund.id, status: refund.status, amountPaise: refund.amountPaise }, duplicate: true });
    }

    try {
      const providerRefund = await createRazorpayRefund({
        paymentId: refund.providerPaymentId,
        amountPaise: refund.amountPaise,
        receipt: refund.refundReceipt,
        orderId,
        reason: refund.reason,
      });
      const reconciled = await withDomainDb(async (conn) => {
        if (isPgClient(conn)) {
          return conn.transaction(async (tx) => {
            const res = await reconcileProviderRefund({
              db: tx,
              providerPaymentId: providerRefund.payment_id,
              providerRefundId: providerRefund.id,
              amountPaise: providerRefund.amount,
              status: providerRefund.status,
              failureReason: providerRefund.status === "failed" ? "Razorpay reported that the refund failed" : "",
              actorProfileId: profile.id,
            });
            if (res.changed) {
              await appendAuditEventInTransaction(tx, {
                vendorId: res.vendorId,
                actorProfileId: profile.id,
                action: `payment.refund_${res.status}`,
                entityType: "payment_refund",
                entityId: res.refundId,
                after: { providerRefundId: providerRefund.id, status: res.status, amountPaise: refund.amountPaise },
                reason,
                requestId,
              });
            }
            return res;
          });
        }
        const db = conn as D1Database;
        const res = await reconcileProviderRefund({
          db,
          providerPaymentId: providerRefund.payment_id,
          providerRefundId: providerRefund.id,
          amountPaise: providerRefund.amount,
          status: providerRefund.status,
          failureReason: providerRefund.status === "failed" ? "Razorpay reported that the refund failed" : "",
          actorProfileId: profile.id,
        });
        if (res.changed) {
          await appendAuditEvent({
            vendorId: res.vendorId,
            actorProfileId: profile.id,
            action: `payment.refund_${res.status}`,
            entityType: "payment_refund",
            entityId: res.refundId,
            after: { providerRefundId: providerRefund.id, status: res.status, amountPaise: refund.amountPaise },
            reason,
            requestId,
          }, db);
        }
        return res;
      });
      return Response.json({
        refund: { id: refund.id, providerRefundId: providerRefund.id, status: reconciled.status, amountPaise: refund.amountPaise },
        duplicate: refund.duplicate && !reconciled.changed,
      }, { status: reconciled.status === "pending" ? 202 : 200 });
    } catch (error) {
      if (!(error instanceof RazorpayProviderError)) throw error;
      await withDomainDb(async (conn) => {
        if (isPgClient(conn)) {
          await conn.transaction(async (tx) => {
            const reconciled = await reconcileProviderRefund({
              db: tx,
              providerPaymentId: refund.providerPaymentId,
              providerRefundId: "",
              amountPaise: refund.amountPaise,
              status: "failed",
              failureReason: error.message,
              actorProfileId: profile.id,
            });
            await appendAuditEventInTransaction(tx, {
              vendorId: reconciled.vendorId,
              actorProfileId: profile.id,
              action: "payment.refund_failed",
              entityType: "payment_refund",
              entityId: reconciled.refundId,
              after: { status: "failed" },
              reason: error.message,
              requestId,
            });
          });
          return;
        }
        const db = conn as D1Database;
        const reconciled = await reconcileProviderRefund({
          db,
          providerPaymentId: refund.providerPaymentId,
          providerRefundId: "",
          amountPaise: refund.amountPaise,
          status: "failed",
          failureReason: error.message,
          actorProfileId: profile.id,
        });
        await appendAuditEvent({
          vendorId: reconciled.vendorId,
          actorProfileId: profile.id,
          action: "payment.refund_failed",
          entityType: "payment_refund",
          entityId: reconciled.refundId,
          after: { status: "failed" },
          reason: error.message,
          requestId,
        }, db);
      });
      return Response.json({ error: error.message, refund: { id: refund.id, status: "failed", amountPaise: refund.amountPaise } }, { status: error.status });
    }
  } catch (error) {
    if (error instanceof PaymentLifecycleError) return Response.json({ error: error.message }, { status: error.status });
    return errorResponse(error);
  }
}
