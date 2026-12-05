// Shared-local-db acceptance harness. Requires --run; never reaches Razorpay.
// Creates synthetic orders and uses the real route handlers with a strict fetch double.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";

if (process.argv.length !== 3 || process.argv[2] !== "--run") {
  throw new Error("Usage: node --import tsx scripts/pg-local-prepaid-acceptance.mjs --run");
}
const vars = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/)
  .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
  .filter(Boolean).map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, "")]));
const connectionString = vars.URMED_PG_DATABASE_URL || vars.DATABASE_URL;
if (!/^(1|true)$/i.test(vars.URMED_USE_POSTGRES ?? "")
  || vars.APP_STAGE !== "integration" || vars.URMED_LOCAL_TEST_AUTH !== "1"
  || !connectionString || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(connectionString).hostname)) {
  throw new Error("Explicit loopback PostgreSQL integration mode is required");
}
const db = new pg.Client({ connectionString });
await db.connect();
const guard = (await db.query(`SELECT
  (SELECT COUNT(*)::int FROM accounting_cutover_configs WHERE gl_enabled OR cutover_date IS NOT NULL) AS cutover,
  (SELECT COUNT(*)::int FROM journal_entries) AS journals`)).rows[0];
if (guard.cutover || guard.journals) {
  await db.end();
  throw new Error("GL/T0 boundary is active");
}

const base = "http://127.0.0.1:5175";
const originalFetch = globalThis.fetch;
const priorRuntime = globalThis.__URMED_RUNTIME__;
const priorPgFlag = process.env.URMED_USE_POSTGRES;
const priorPgUrl = process.env.URMED_PG_DATABASE_URL;
const keyId = "rzp_test_local_acceptance";
const keySecret = `local-${randomUUID()}`;
const webhookSecret = `local-${randomUUID()}`;
const suffix = randomUUID().slice(0, 8);
const providerOrderId = `order_pg02_${suffix}`;
const providerPaymentId = `pay_pg02_${suffix}`;
const failedProviderOrderId = `order_pg02_failed_${suffix}`;
const failedPaymentId = `pay_pg02_failed_${suffix}`;
const refundId = `rfnd_pg02_${suffix}`;
let providerOrderCalls = 0;
let providerPaymentCalls = 0;
let providerRefundCalls = 0;
let paymentResponse = null;
let customerToken = "";
let otherToken = "";
const sign = (secret, message) => createHmac("sha256", secret).update(message).digest("hex");
const safe = (response) => ({ status: response.status });

try {
  process.env.URMED_USE_POSTGRES = "1";
  process.env.URMED_PG_DATABASE_URL = connectionString;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "integration", URMED_USE_POSTGRES: "1", URMED_PG_DATABASE_URL: connectionString,
    URMED_LOCAL_TEST_AUTH: "1", INTEGRATION_TEST_AUTH_SECRET: vars.INTEGRATION_TEST_AUTH_SECRET,
    RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: keySecret, RAZORPAY_WEBHOOK_SECRET: webhookSecret,
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://api.razorpay.com/v1/orders" && init?.method === "POST") {
      providerOrderCalls++;
      const request = JSON.parse(String(init.body));
      return Response.json({ id: providerOrderCalls === 1 ? providerOrderId : failedProviderOrderId,
        amount: request.amount, currency: request.currency, receipt: request.receipt });
    }
    if (url === `https://api.razorpay.com/v1/payments/${providerPaymentId}`) {
      providerPaymentCalls++;
      return paymentResponse?.error
        ? Response.json({ error: { description: "Synthetic provider outage" } }, { status: 502 })
        : Response.json(paymentResponse);
    }
    if (url === `https://api.razorpay.com/v1/payments/${providerPaymentId}/refund` && init?.method === "POST") {
      providerRefundCalls++;
      const request = JSON.parse(String(init.body));
      return Response.json({ id: refundId, payment_id: providerPaymentId, amount: request.amount,
        currency: "INR", receipt: request.receipt, status: "pending" });
    }
    throw new Error(`Unexpected outbound request blocked: ${new URL(url).host}`);
  };

  const { POST: paymentOrder } = await import("../app/api/payments/razorpay/order/route.ts");
  const { POST: verify } = await import("../app/api/payments/razorpay/verify/route.ts");
  const { POST: webhook } = await import("../app/api/webhooks/razorpay/route.ts");
  const { POST: refund } = await import("../app/api/payments/razorpay/refund/route.ts");

  async function login(role) {
    const response = await originalFetch(base + "/api/auth/local-test-login", {
      method: "POST", headers: { Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({ email: `pglocal01-${role}@urmed.test`, password: vars.URMED_LOCAL_FIXTURE_PASSWORD }),
    });
    assert.equal(response.status, 200, `local ${role} login`);
    return (await response.json()).token;
  }
  customerToken = await login("customer");
  otherToken = await login("other-customer");

  const request = (path, token, body) => new Request(base + path, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  async function signedWebhook(event, entity) {
    const payload = { event, payload: {
      ...(event.startsWith("payment.") ? { payment: { entity } } : { refund: { entity } }),
    } };
    const raw = JSON.stringify(payload);
    return webhook(new Request(base + "/api/webhooks/razorpay", {
      method: "POST", headers: { "Content-Type": "application/json", "x-razorpay-signature": sign(webhookSecret, raw) },
      body: raw,
    }));
  }

  const fixtureBatches = (await db.query(`
    SELECT inventory.id, inventory.expiry_date::text AS expiry_date
    FROM pharmacy_inventory inventory
    JOIN products product ON product.id = inventory.product_id
    JOIN vendors vendor ON vendor.id = inventory.vendor_id
    JOIN account_profiles owner ON owner.id = vendor.profile_id
    WHERE owner.auth_user_id = 'test:pglocal01:vendor'
      AND product.name = 'PG Local Acceptance OTC Tablet'
      AND product.active = TRUE AND inventory.active = TRUE
      AND inventory.quarantine_status = 'available'
      AND inventory.cold_chain_status IN ('not_applicable', 'within_range')
      AND inventory.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
      AND inventory.quantity > inventory.reserved_quantity
    ORDER BY inventory.expiry_date, inventory.id
  `)).rows;
  assert.ok(fixtureBatches.length > 0, "fixture must have sellable stock");
  // The request identifies the product/store; checkout independently chooses FEFO batches.
  const anchorInventoryId = Number(fixtureBatches.at(-1).id);
  const customerAddress = (await db.query(`
    SELECT address.id FROM customer_addresses address
    JOIN account_profiles customer ON customer.id = address.profile_id
    WHERE customer.auth_user_id = 'test:pglocal01:customer' AND address.label = 'PG Local Home'
    ORDER BY address.id LIMIT 1
  `)).rows[0];
  assert.ok(customerAddress, "fixture customer address is required");

  async function reservationSnapshot(orderId) {
    const rows = (await db.query(`
      SELECT reservation.inventory_id, reservation.quantity AS allocated_quantity, reservation.status,
        inventory.quantity, inventory.reserved_quantity, inventory.expiry_date::text AS expiry_date
      FROM inventory_reservations reservation
      JOIN pharmacy_inventory inventory ON inventory.id = reservation.inventory_id
      WHERE reservation.order_id = $1
      ORDER BY inventory.expiry_date, inventory.id
    `, [orderId])).rows;
    assert.ok(rows.length > 0, `order ${orderId} must have reservation evidence`);
    return rows.map((row) => ({
      inventoryId: Number(row.inventory_id), allocatedQuantity: Number(row.allocated_quantity),
      status: row.status, quantity: Number(row.quantity), reservedQuantity: Number(row.reserved_quantity),
      expiryDate: row.expiry_date,
    }));
  }

  function assertReservationTransition(before, after, expectedStatus, quantityDelta, reservedDelta) {
    assert.deepEqual(after.map((row) => row.inventoryId), before.map((row) => row.inventoryId));
    for (let index = 0; index < before.length; index++) {
      const prior = before[index];
      const current = after[index];
      assert.equal(current.status, expectedStatus);
      assert.equal(current.allocatedQuantity, prior.allocatedQuantity);
      assert.equal(current.quantity, prior.quantity + quantityDelta * prior.allocatedQuantity);
      assert.equal(current.reservedQuantity, prior.reservedQuantity + reservedDelta * prior.allocatedQuantity);
    }
  }

  async function placeOrder() {
    const response = await originalFetch(base + "/api/orders", {
      method: "POST", headers: { Origin: base, Authorization: `Bearer ${customerToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ customerAddressId: Number(customerAddress.id), deliveryMethod: "pickup", paymentMethod: "online",
        placeOfSupplyStateCode: "36", items: [{ inventoryId: anchorInventoryId, quantity: 1 }] }),
    });
    assert.equal(response.status, 201, `place synthetic online order: ${response.status}`);
    return (await response.json()).order;
  }

  const order = await placeOrder();
  const beforeCapture = await reservationSnapshot(order.id);
  assert.deepEqual(beforeCapture.map((row) => row.inventoryId), [Number(fixtureBatches[0].id)],
    "checkout must reserve the earliest eligible expiry, independent of the requested batch ID");
  assert.ok(beforeCapture.every((row) => row.status === "active"));
  const cross = await paymentOrder(request("/api/payments/razorpay/order", otherToken, { orderId: order.id }));
  assert.equal(cross.status, 404);
  const created = await paymentOrder(request("/api/payments/razorpay/order", customerToken, { orderId: order.id }));
  assert.equal(created.status, 200);
  assert.equal((await created.json()).id, providerOrderId);
  const replayOrder = await paymentOrder(request("/api/payments/razorpay/order", customerToken, { orderId: order.id }));
  assert.equal(replayOrder.status, 200);
  assert.equal(providerOrderCalls, 1);
  const confirm = { razorpay_order_id: providerOrderId, razorpay_payment_id: providerPaymentId,
    razorpay_signature: sign(keySecret, `${providerOrderId}|${providerPaymentId}`) };
  const badSignature = await verify(request("/api/payments/razorpay/verify", customerToken,
    { ...confirm, razorpay_signature: "0".repeat(64) }));
  assert.equal(badSignature.status, 400);
  paymentResponse = { id: providerPaymentId, order_id: providerOrderId, amount: order.totalPaise - 100,
    currency: "INR", status: "captured" };
  const mismatch = await verify(request("/api/payments/razorpay/verify", customerToken, confirm));
  assert.equal(mismatch.status, 409);
  paymentResponse = { error: true };
  const outage = await verify(request("/api/payments/razorpay/verify", customerToken, confirm));
  assert.equal(outage.status, 502);
  assert.deepEqual(await reservationSnapshot(order.id), beforeCapture,
    "rejected or unavailable provider checks must leave the FEFO reservation unchanged");
  paymentResponse = { id: providerPaymentId, order_id: providerOrderId, amount: order.totalPaise,
    currency: "INR", status: "captured" };
  const captured = await verify(request("/api/payments/razorpay/verify", customerToken, confirm));
  assert.equal(captured.status, 200, await captured.clone().text());
  assert.equal((await captured.json()).duplicate, false);
  const afterCapture = await reservationSnapshot(order.id);
  assertReservationTransition(beforeCapture, afterCapture, "committed", -1, -1);
  const captureReplay = await verify(request("/api/payments/razorpay/verify", customerToken, confirm));
  assert.equal(captureReplay.status, 200);
  assert.equal((await captureReplay.json()).duplicate, true);
  assert.deepEqual(await reservationSnapshot(order.id), afterCapture);
  const captureEvent = { id: providerPaymentId, order_id: providerOrderId, amount: order.totalPaise,
    currency: "INR", status: "captured" };
  const wh1 = await signedWebhook("payment.captured", captureEvent);
  const wh2 = await signedWebhook("payment.captured", captureEvent);
  assert.equal(wh1.status, 200);
  assert.equal(wh2.status, 200);
  assert.deepEqual(await reservationSnapshot(order.id), afterCapture);

  const refundRequest = { orderId: order.id, reason: "Synthetic pre-acceptance cancellation" };
  const refundStart = await refund(request("/api/payments/razorpay/refund", customerToken, refundRequest));
  assert.equal(refundStart.status, 202, await refundStart.clone().text());
  const refundEntity = { id: refundId, payment_id: providerPaymentId, amount: order.totalPaise,
    currency: "INR", status: "processed", receipt: "" };
  const refundWh1 = await signedWebhook("refund.processed", refundEntity);
  const refundWh2 = await signedWebhook("refund.processed", refundEntity);
  assert.equal(refundWh1.status, 200);
  assert.equal(refundWh2.status, 200);
  const afterRefund = await reservationSnapshot(order.id);
  assertReservationTransition(afterCapture, afterRefund, "committed", 1, 0);

  const failedOrder = await placeOrder();
  const beforeFailure = await reservationSnapshot(failedOrder.id);
  assert.ok(beforeFailure.every((row) => row.status === "active"));
  const failedProviderOrder = await paymentOrder(request("/api/payments/razorpay/order", customerToken,
    { orderId: failedOrder.id }));
  assert.equal(failedProviderOrder.status, 200);
  assert.equal((await failedProviderOrder.json()).id, failedProviderOrderId);
  const failedEvent = { id: failedPaymentId, order_id: failedProviderOrderId, amount: failedOrder.totalPaise,
    currency: "INR", status: "failed", error_description: "Synthetic failed payment" };
  const failureWh1 = await signedWebhook("payment.failed", failedEvent);
  const afterFailure = await reservationSnapshot(failedOrder.id);
  const failureWh2 = await signedWebhook("payment.failed", failedEvent);
  assert.equal(failureWh1.status, 200);
  assert.equal(failureWh2.status, 200);
  assertReservationTransition(beforeFailure, afterFailure, "released", 0, -1);
  assert.deepEqual(await reservationSnapshot(failedOrder.id), afterFailure);

  const rows = (await db.query(`SELECT id,order_status,payment_status,inventory_status,razorpay_payment_id
    FROM orders WHERE id = ANY($1::bigint[]) ORDER BY id`, [[order.id, failedOrder.id]])).rows;
  const refunds = (await db.query("SELECT status,amount_paise FROM payment_refunds WHERE order_id=$1", [order.id])).rows;
  const reservations = (await db.query(`SELECT order_id,status,quantity FROM inventory_reservations
    WHERE order_id = ANY($1::bigint[]) ORDER BY order_id`, [[order.id, failedOrder.id]])).rows;
  const audits = (await db.query(`SELECT action,COUNT(*)::int n FROM audit_events
    WHERE entity_id = ANY($1::text[]) AND action LIKE 'payment.%' GROUP BY action ORDER BY action`,
    [[String(order.id), String(failedOrder.id)]])).rows;
  assert.equal(rows.length, 2);
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].status, "processed");
  assert.equal(Number(refunds[0].amount_paise), order.totalPaise);
  assert.ok(audits.length > 0);
  console.log(JSON.stringify({
    orderId: order.id, failedOrderId: failedOrder.id,
    checks: { crossOwner: safe(cross), badSignature: safe(badSignature), amountMismatch: safe(mismatch),
      providerOutage: safe(outage), capture: safe(captured), captureReplay: safe(captureReplay),
      duplicateCaptureWebhook: [wh1.status, wh2.status], refundStart: safe(refundStart),
      duplicateRefundWebhook: [refundWh1.status, refundWh2.status],
      duplicateFailureWebhook: [failureWh1.status, failureWh2.status] },
    providerCalls: { orders: providerOrderCalls, payments: providerPaymentCalls, refunds: providerRefundCalls },
    inventory: { anchorInventoryId, beforeCapture, afterCapture, afterRefund, beforeFailure, afterFailure },
    orders: rows, refunds, reservations, audits,
  }));
} finally {
  globalThis.fetch = originalFetch;
  if (priorRuntime === undefined) delete globalThis.__URMED_RUNTIME__;
  else globalThis.__URMED_RUNTIME__ = priorRuntime;
  if (priorPgFlag === undefined) delete process.env.URMED_USE_POSTGRES;
  else process.env.URMED_USE_POSTGRES = priorPgFlag;
  if (priorPgUrl === undefined) delete process.env.URMED_PG_DATABASE_URL;
  else process.env.URMED_PG_DATABASE_URL = priorPgUrl;
  for (const token of [customerToken, otherToken].filter(Boolean)) {
    await originalFetch(base + "/api/auth/local-test-login", {
      method: "DELETE", headers: { Origin: base, Authorization: `Bearer ${token}` },
    }).catch(() => {});
  }
  await db.end();
}
