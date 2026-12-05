import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse, requireLocalProfile } from "../../../../../lib/auth-server";
import { ensureOnlineReservationPayable, InventoryReservationError } from "../../../../../lib/inventory-reservations";
import { getRequiredRuntimeValue } from "../../../../../lib/runtime-env";

type OrderPaymentRow = {
  id: number;
  orderNumber: string;
  totalPaise: number;
  paymentMethod: string;
  paymentStatus: string;
  razorpayOrderId: string;
  prescriptionStatus: string;
  orderStatus: string;
};

function isPgClient(value: D1Database | DbClient): value is DbClient {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const body = await request.json() as { orderId?: unknown };
    const orderId = Number(body.orderId);
    if (!Number.isInteger(orderId)) return Response.json({ error: "Order is invalid" }, { status: 400 });

    const precheck = await withDomainDb(async (conn) => {
      const order = isPgClient(conn)
        ? await conn.queryOne<OrderPaymentRow>(
            `
              SELECT id, order_number AS "orderNumber", total_paise AS "totalPaise",
                payment_method AS "paymentMethod", payment_status AS "paymentStatus",
                razorpay_order_id AS "razorpayOrderId", prescription_status AS "prescriptionStatus",
                order_status AS "orderStatus"
              FROM orders
              WHERE id = $1 AND customer_profile_id = $2
              LIMIT 1
            `,
            [orderId, profile.id],
          )
        : await (conn as D1Database).prepare(`SELECT id, order_number AS orderNumber, total_paise AS totalPaise,
            payment_method AS paymentMethod, payment_status AS paymentStatus, razorpay_order_id AS razorpayOrderId,
            prescription_status AS prescriptionStatus, order_status AS orderStatus
            FROM orders WHERE id = ? AND customer_profile_id = ? LIMIT 1`).bind(orderId, profile.id).first<OrderPaymentRow>();

      if (!order) return { errorResponse: Response.json({ error: "Order not found" }, { status: 404 }) };
      if (order.paymentMethod !== "online") return { errorResponse: Response.json({ error: "This is a cash-on-delivery order" }, { status: 409 }) };
      if (order.orderStatus === "cancelled") return { errorResponse: Response.json({ error: "A cancelled order cannot be paid" }, { status: 409 }) };
      if (!["not_required", "approved"].includes(order.prescriptionStatus)) {
        return { errorResponse: Response.json({ error: "Payment opens after pharmacist prescription approval" }, { status: 409 }) };
      }
      try {
        await ensureOnlineReservationPayable(conn, order.id);
      } catch (error) {
        if (error instanceof InventoryReservationError) {
          return { errorResponse: Response.json({ error: error.message }, { status: error.status }) };
        }
        throw error;
      }
      return { order };
    });

    if ("errorResponse" in precheck) {
      return precheck.errorResponse;
    }
    const { order } = precheck;
    const keyId = getRequiredRuntimeValue("RAZORPAY_KEY_ID");
    if (order.razorpayOrderId) return Response.json({ id: order.razorpayOrderId, amount: order.totalPaise, currency: "INR", keyId });

    const keySecret = getRequiredRuntimeValue("RAZORPAY_KEY_SECRET");
    const response = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ amount: order.totalPaise, currency: "INR", receipt: order.orderNumber, notes: { urmed_order_id: String(order.id) } }),
    });
    const payload = await response.json() as { id?: string; amount?: number; currency?: string; receipt?: string; error?: { description?: string } };
    if (!response.ok || !payload.id) return Response.json({ error: payload.error?.description || "Razorpay could not create the payment" }, { status: 502 });
    if (payload.amount !== order.totalPaise || payload.currency !== "INR" || payload.receipt !== order.orderNumber) {
      return Response.json({ error: "Razorpay returned an inconsistent payment order" }, { status: 502 });
    }

    await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        await conn.execute(
          `UPDATE orders SET razorpay_order_id = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND razorpay_order_id = ''`,
          [payload.id, order.id],
        );
        return;
      }
      await (conn as D1Database).prepare("UPDATE orders SET razorpay_order_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(payload.id, order.id).run();
    });
    return Response.json({ id: payload.id, amount: order.totalPaise, currency: "INR", keyId });
  } catch (error) {
    return errorResponse(error);
  }
}
