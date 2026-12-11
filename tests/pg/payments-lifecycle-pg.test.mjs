import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";
import { hmacHex } from "../../lib/signatures.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".mjs") &&
      !specifier.endsWith(".js") &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
      if (existsSync(tsCandidate)) {
        return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const { POST: postOrdersRoute } = await import("../../app/api/orders/route.ts");
const { POST: postRazorpayOrderRoute } = await import("../../app/api/payments/razorpay/order/route.ts");
const { POST: postRazorpayVerifyRoute } = await import("../../app/api/payments/razorpay/verify/route.ts");
const { POST: postRazorpayRefundRoute } = await import("../../app/api/payments/razorpay/refund/route.ts");
const { POST: postRazorpayWebhookRoute } = await import("../../app/api/webhooks/razorpay/route.ts");
const { GET: getCustomerOrderReceiptRoute } = await import(
  "../../app/api/customer/orders/[id]/receipt/route.ts"
);
const { POST: postVendorManufacturers } = await import("../../app/api/vendor/manufacturers/route.ts");
const { PATCH: patchAdminManufacturers } = await import("../../app/api/admin/manufacturers/route.ts");
const { POST: postVendorProducts } = await import("../../app/api/vendor/products/route.ts");
const { PATCH: patchAdminProducts } = await import("../../app/api/admin/products/route.ts");

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.payments-pg-test.invalid";
const SUPABASE_ANON_KEY = "payments-pg-test-anon-key";
const RAZORPAY_KEY_ID = "rzp_test_pg16_key";
const RAZORPAY_KEY_SECRET = "rzp_test_pg16_secret_987654321";
const RAZORPAY_WEBHOOK_SECRET = "rzp_webhook_pg16_secret_123456";

function exportDrizzleSchemaSql() {
  return execFileSync(
    process.execPath,
    ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    },
  );
}

function authedReq(url, method, token, body, extraHeaders = {}) {
  return new Request(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "cf-ray": "ray-pg-impl-16",
      ...extraHeaders,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function signedWebhookReq(payload) {
  const raw = JSON.stringify(payload);
  const sig = await hmacHex(RAZORPAY_WEBHOOK_SECRET, raw);
  return new Request("https://urmed.test/api/webhooks/razorpay", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-razorpay-signature": sig,
      "cf-ray": "ray-pg-impl-16-wh",
    },
    body: raw,
  });
}

function futureDate(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

test("PG-IMPL-16 Razorpay Orders, Verify/Capture, Webhooks, Refunds, Receipts & GL Boundary on PostgreSQL 16", async (t) => {
  const pool = createPgPool(DATABASE_URL, 10);
  // Dropping the test database at the end closes idle connections; that is not a failure of the test.
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });

  const prevUsePg = process.env.URMED_USE_POSTGRES;
  const prevDatabaseUrl = process.env.DATABASE_URL;
  const prevPgUrl = process.env.URMED_PG_DATABASE_URL;
  const prevD1 = globalThis.__URMED_D1__;
  const prevRuntime = globalThis.__URMED_RUNTIME__;
  const prevFetch = globalThis.fetch;

  const mockUsers = new Map();
  let rzpOrderSeq = 0;
  let rzpRefundSeq = 0;
  const razorpayOrdersById = new Map();
  const razorpayPaymentsById = new Map();
  let nextRefundOutcome = { mode: "success", status: "pending" };
  let razorpayOrderFetchMode = "ok";

  t.after(async () => {
    if (prevUsePg === undefined) delete process.env.URMED_USE_POSTGRES;
    else process.env.URMED_USE_POSTGRES = prevUsePg;

    if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDatabaseUrl;

    if (prevPgUrl === undefined) delete process.env.URMED_PG_DATABASE_URL;
    else process.env.URMED_PG_DATABASE_URL = prevPgUrl;

    if (prevD1 === undefined) delete globalThis.__URMED_D1__;
    else globalThis.__URMED_D1__ = prevD1;

    if (prevRuntime === undefined) delete globalThis.__URMED_RUNTIME__;
    else globalThis.__URMED_RUNTIME__ = prevRuntime;

    globalThis.fetch = prevFetch;
    await db.close();
  });

  await db.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await pool.query(exportDrizzleSchemaSql());
  await pool.query(readFileSync("db/pg/0001_extensions_and_constraints.sql", "utf8"));
  await pool.query(readFileSync("db/pg/0002_triggers.sql", "utf8"));
  await pool.query(readFileSync("db/pg/0004_search_indexes.sql", "utf8"));

  // Poison D1 binding to guarantee pure PostgreSQL execution
  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "testing",
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET,
  };

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const headers = new Headers(init?.headers);
      const token = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const user = mockUsers.get(token);
      if (!user) return Response.json({ message: "invalid" }, { status: 401 });
      return Response.json(user);
    }

    if (url === "https://api.razorpay.com/v1/orders" && (init?.method ?? "GET") === "POST") {
      if (razorpayOrderFetchMode === "502") {
        return Response.json({ error: { description: "Simulated Razorpay outage" } }, { status: 502 });
      }
      const reqBody = JSON.parse(String(init?.body ?? "{}"));
      rzpOrderSeq += 1;
      const orderRec = {
        id: `order_pg16_${rzpOrderSeq}`,
        amount: reqBody.amount,
        currency: reqBody.currency,
        receipt: reqBody.receipt,
      };
      razorpayOrdersById.set(orderRec.id, orderRec);
      return Response.json(orderRec, { status: 200 });
    }

    const paymentMatch = url.match(/^https:\/\/api\.razorpay\.com\/v1\/payments\/([^/]+)$/);
    if (paymentMatch && (init?.method ?? "GET") === "GET") {
      const pid = decodeURIComponent(paymentMatch[1]);
      const mocked = razorpayPaymentsById.get(pid);
      if (!mocked) {
        return Response.json({ error: { description: "Payment not found on provider" } }, { status: 404 });
      }
      if (mocked.httpStatus && mocked.httpStatus >= 400) {
        return Response.json({ error: { description: mocked.errorDescription ?? "Provider error" } }, { status: mocked.httpStatus });
      }
      return Response.json(mocked, { status: 200 });
    }

    const refundMatch = url.match(/^https:\/\/api\.razorpay\.com\/v1\/payments\/([^/]+)\/refund$/);
    if (refundMatch && (init?.method ?? "GET") === "POST") {
      const paymentId = decodeURIComponent(refundMatch[1]);
      if (nextRefundOutcome.mode === "502") {
        return Response.json({ error: { description: "Razorpay refund API timed out" } }, { status: 502 });
      }
      const reqBody = JSON.parse(String(init?.body ?? "{}"));
      rzpRefundSeq += 1;
      return Response.json({
        id: nextRefundOutcome.fixedRefundId ?? `rfnd_pg16_${rzpRefundSeq}`,
        payment_id: paymentId,
        amount: reqBody.amount,
        currency: "INR",
        receipt: reqBody.receipt,
        status: nextRefundOutcome.status ?? "pending",
      });
    }

    return prevFetch(input, init);
  };

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin One', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-cust-1', 'customer', 'Customer One', 'cust1@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-cust-2', 'customer', 'Customer Two', 'cust2@urmed.test', '9000000003', TRUE, TRUE, 'active'),
      (4, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000004', TRUE, TRUE, 'active');

    INSERT INTO notification_preferences (profile_id, category, in_app_enabled, email_enabled, sms_enabled)
    VALUES
      (2, 'transactional', TRUE, TRUE, FALSE),
      (3, 'transactional', TRUE, TRUE, FALSE);

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, phone, email,
      gst_number, home_delivery, registration_status, approval_status, compliance_status
    )
    VALUES
      (10, 4, 'Jubilee Hub Pharmacy', 'Owner One', '9000000004', 'owner1@urmed.test', '36ABCDE1234F1Z5', TRUE, 'submitted', 'approved', 'verified');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES
      (10, 4, 'Owner One Pharm', 'TS Pharmacy Council', 'REG-100', '2025-01-01', '2029-12-31', 'verified', TRUE);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES
      (10, 'Jubilee Hub', 'Road 36 Jubilee Hills', '17.431800', '78.407300', TRUE, TRUE, 5, 'published');

    INSERT INTO customer_addresses (id, profile_id, label, address, latitude, longitude, is_default)
    VALUES
      (1, 2, 'Home', 'Plot 12 Jubilee Hills', '17.435000', '78.410000', TRUE);

    INSERT INTO categories (id, name, status)
    VALUES
      (1, 'OTC Analgesics', 'active');

    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order)
    VALUES
      (1, 'TAB', 'tablet', 'Tablet', 'active', 1);

    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('customer_addresses', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('categories', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('dosage_forms', 'id'), 10, true);
  `);

  for (const [tok, id, email, phone] of [
    ["tok-admin", "auth-admin", "admin@urmed.test", "+919000000001"],
    ["tok-cust1", "auth-cust-1", "cust1@urmed.test", "+919000000002"],
    ["tok-cust2", "auth-cust-2", "cust2@urmed.test", "+919000000003"],
    ["tok-owner1", "auth-owner-1", "owner1@urmed.test", "+919000000004"],
  ]) {
    mockUsers.set(tok, {
      id,
      email,
      phone,
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
  }

  // Govern approved manufacturer & product
  const mfgReqRes = await postVendorManufacturers(
    authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
      requestType: "new",
      proposedName: "Dhatree Pharma Labs",
    }),
  );
  assert.equal(mfgReqRes.status, 201);
  const mfgReqId = (await mfgReqRes.json()).request.id;

  const mfgApproveRes = await patchAdminManufacturers(
    authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
      id: mfgReqId,
      action: "approve",
      reason: "Verified incorporated manufacturer",
    }),
  );
  assert.equal(mfgApproveRes.status, 200);
  const mfgId = (await mfgApproveRes.json()).manufacturer.manufacturerId;

  const prodReqRes = await postVendorProducts(
    authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", {
      genericName: "Paracetamol",
      tradeName: "Dhatree Relief 500",
      dosageFormId: 1,
      manufacturerId: mfgId,
      strengthValue: "500",
      strengthUnit: "mg",
      packType: "Strip",
      packSizeValue: "10",
      packSizeUnit: "tablet",
      dispensingUom: "tablet",
      prescriptionRequired: false,
      gstPercent: 12,
      hsnCode: "30049099",
      productInformation: "OTC payment lifecycle test medicine",
    }),
  );
  assert.equal(prodReqRes.status, 201);
  const prodId = (await prodReqRes.json()).product.id;
  const prodApproveRes = await patchAdminProducts(
    authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
      id: prodId,
      action: "approve",
      reason: "Approved OTC",
    }),
  );
  assert.equal(prodApproveRes.status, 200);

  const invInsert = await db.queryOne(
    `INSERT INTO pharmacy_inventory (
       vendor_id, product_id, batch_number, expiry_date,
       purchase_price_paise, sale_price_paise, quantity, free_quantity,
       gst_percent, reorder_level, quarantine_status, active
     )
     VALUES (10, $1, 'BATCH-PAY-01', $2::date, 6000, 10000, 20, 0, 12, 2, 'available', TRUE)
     RETURNING id`,
    [prodId, futureDate(240)],
  );
  const invId = Number(invInsert.id);

  async function placeOnlineOrder(qty = 2, paymentMethod = "online") {
    const res = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invId, quantity: qty }],
        customerAddressId: 1,
        paymentMethod,
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(res.status, 201);
    const json = await res.json();
    return {
      orderId: Number(json.order.id),
      totalPaise: Number(json.order.totalPaise),
    };
  }

  let orderAId;
  let orderARzpId;
  let orderBId;
  let orderBRzpId;

  await t.test("1. Razorpay order creation enforces ownership, COD/expired guards & idempotency", async () => {
    const orderA = await placeOnlineOrder(2, "online");
    orderAId = orderA.orderId;
    const codOrder = await placeOnlineOrder(1, "cod");

    const crossCust = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust2", { orderId: orderAId }),
    );
    assert.equal(crossCust.status, 404);

    const codDenied = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: codOrder.orderId }),
    );
    assert.equal(codDenied.status, 409);

    const rzpRes = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: orderAId }),
    );
    assert.equal(rzpRes.status, 200);
    const rzpBody = await rzpRes.json();
    orderARzpId = rzpBody.id;
    assert.equal(rzpBody.amount, orderA.totalPaise);
    assert.equal(rzpBody.currency, "INR");

    // Idempotent repeat does not call Razorpay API a second time
    const seqBefore = rzpOrderSeq;
    const repeatRes = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: orderAId }),
    );
    assert.equal(repeatRes.status, 200);
    assert.equal((await repeatRes.json()).id, orderARzpId);
    assert.equal(rzpOrderSeq, seqBefore);

    // Expired reservation blocks payment order creation and releases reservation cleanly
    const expOrder = await placeOnlineOrder(1, "online");
    await db.execute(
      `UPDATE inventory_reservations SET expires_at = NOW() - INTERVAL '1 minute' WHERE order_id = $1`,
      [expOrder.orderId],
    );
    const expRes = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: expOrder.orderId }),
    );
    assert.equal(expRes.status, 409);
    const invAfterExp = await db.queryOne(`SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1`, [invId]);
    assert.equal(Number(invAfterExp.reserved_quantity), 2);
  });

  await t.test("2. Signature verification, provider validation, trigger stock deduction, legacy ledger & duplicate idempotency", async () => {
    const orderRow = await db.queryOne(`SELECT total_paise FROM orders WHERE id = $1`, [orderAId]);
    const totalPaise = Number(orderRow.total_paise);
    const payIdA = "pay_pg16_A1";
    const validSig = await hmacHex(RAZORPAY_KEY_SECRET, `${orderARzpId}|${payIdA}`);

    const badSigRes = await postRazorpayVerifyRoute(
      authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
        razorpay_order_id: orderARzpId,
        razorpay_payment_id: payIdA,
        razorpay_signature: "0".repeat(64),
      }),
    );
    assert.equal(badSigRes.status, 400);

    // Amount mismatch from Razorpay provider rejects with 409 without marking paid
    razorpayPaymentsById.set(payIdA, {
      id: payIdA,
      order_id: orderARzpId,
      amount: totalPaise - 100,
      currency: "INR",
      status: "captured",
    });
    const mismatchRes = await postRazorpayVerifyRoute(
      authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
        razorpay_order_id: orderARzpId,
        razorpay_payment_id: payIdA,
        razorpay_signature: validSig,
      }),
    );
    assert.equal(mismatchRes.status, 409);

    // Provider error 502 keeps reservation intact
    razorpayPaymentsById.set(payIdA, { httpStatus: 502, errorDescription: "Upstream unavailable" });
    const upstreamErr = await postRazorpayVerifyRoute(
      authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
        razorpay_order_id: orderARzpId,
        razorpay_payment_id: payIdA,
        razorpay_signature: validSig,
      }),
    );
    assert.equal(upstreamErr.status, 502);

    // Valid capture commits reservation via trigger (single deduction!), posts balanced legacy ledger & online_sale
    razorpayPaymentsById.set(payIdA, {
      id: payIdA,
      order_id: orderARzpId,
      amount: totalPaise,
      currency: "INR",
      status: "captured",
    });
    const verifyOk = await postRazorpayVerifyRoute(
      authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
        razorpay_order_id: orderARzpId,
        razorpay_payment_id: payIdA,
        razorpay_signature: validSig,
      }),
    );
    assert.equal(verifyOk.status, 200);
    assert.deepEqual(await verifyOk.json(), { verified: true, duplicate: false, orderId: orderAId });

    const invAfterCapture = await db.queryOne(
      `SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = $1`,
      [invId],
    );
    assert.equal(Number(invAfterCapture.quantity), 17); // 20 - 1(cod) - 2(orderA) (no double deduction!)
    assert.equal(Number(invAfterCapture.reserved_quantity), 0);

    const orderAfterCapture = await db.queryOne(
      `SELECT payment_status, inventory_status, razorpay_payment_id FROM orders WHERE id = $1`,
      [orderAId],
    );
    assert.equal(orderAfterCapture.payment_status, "paid");
    assert.equal(orderAfterCapture.inventory_status, "committed");
    assert.equal(orderAfterCapture.razorpay_payment_id, payIdA);

    const stockLedgerCount = await db.queryOne(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(quantity_delta), 0) AS net FROM stock_ledger WHERE reference_id = $1 AND movement_type = 'online_sale'`,
      [String(orderAId)],
    );
    assert.equal(Number(stockLedgerCount.cnt), 1);
    assert.equal(Number(stockLedgerCount.net), -2);

    const ledgerSum = await db.queryOne(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(debit_paise), 0) AS dr, COALESCE(SUM(credit_paise), 0) AS cr
       FROM ledger_entries WHERE reference_type = 'online_payment_capture' AND reference_id = $1`,
      [orderAId],
    );
    assert.equal(Number(ledgerSum.cnt), 2);
    assert.equal(Number(ledgerSum.dr), totalPaise);
    assert.equal(Number(ledgerSum.cr), totalPaise);

    // Repeat verify & replay webhook payment.captured are idempotent
    const verifyDup = await postRazorpayVerifyRoute(
      authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
        razorpay_order_id: orderARzpId,
        razorpay_payment_id: payIdA,
        razorpay_signature: validSig,
      }),
    );
    assert.equal(verifyDup.status, 200);
    assert.deepEqual(await verifyDup.json(), { verified: true, duplicate: true, orderId: orderAId });

    const capWebhookRes = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "payment.captured",
        payload: {
          payment: { entity: { id: payIdA, order_id: orderARzpId, amount: totalPaise, currency: "INR", status: "captured" } },
        },
      }),
    );
    assert.equal(capWebhookRes.status, 200);
    const invCheckNoDouble = await db.queryOne(`SELECT quantity FROM pharmacy_inventory WHERE id = $1`, [invId]);
    assert.equal(Number(invCheckNoDouble.quantity), 17);

    // Conflicting payment ID on already-paid order fails with 409
    const payIdConflict = "pay_pg16_conflict";
    razorpayPaymentsById.set(payIdConflict, {
      id: payIdConflict,
      order_id: orderARzpId,
      amount: totalPaise,
      currency: "INR",
      status: "captured",
    });
    const conflictRes = await postRazorpayVerifyRoute(
      authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
        razorpay_order_id: orderARzpId,
        razorpay_payment_id: payIdConflict,
        razorpay_signature: await hmacHex(RAZORPAY_KEY_SECRET, `${orderARzpId}|${payIdConflict}`),
      }),
    );
    assert.equal(conflictRes.status, 409);
  });

  await t.test("3. Concurrent webhooks, payment.failed release & Stage 2C.2E fail-closed boundary", async () => {
    const orderB = await placeOnlineOrder(3, "online");
    orderBId = orderB.orderId;
    const orderBRzpRes = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: orderBId }),
    );
    orderBRzpId = (await orderBRzpRes.json()).id;
    const payIdB = "pay_pg16_B1";
    const sigB = await hmacHex(RAZORPAY_KEY_SECRET, `${orderBRzpId}|${payIdB}`);
    razorpayPaymentsById.set(payIdB, {
      id: payIdB,
      order_id: orderBRzpId,
      amount: orderB.totalPaise,
      currency: "INR",
      status: "captured",
    });

    // Race 3 webhooks (same payment event) + 1 /verify simultaneously
    const whPayloadB = {
      event: "payment.captured",
      payload: {
        payment: { entity: { id: payIdB, order_id: orderBRzpId, amount: orderB.totalPaise, currency: "INR", status: "captured" } },
      },
    };
    const [w1, w2, w3, v1] = await Promise.all([
      postRazorpayWebhookRoute(await signedWebhookReq(whPayloadB)),
      postRazorpayWebhookRoute(await signedWebhookReq(whPayloadB)),
      postRazorpayWebhookRoute(await signedWebhookReq(whPayloadB)),
      postRazorpayVerifyRoute(
        authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
          razorpay_order_id: orderBRzpId,
          razorpay_payment_id: payIdB,
          razorpay_signature: sigB,
        }),
      ),
    ]);
    assert.equal(w1.status, 200);
    assert.equal(w2.status, 200);
    assert.equal(w3.status, 200);
    assert.equal(v1.status, 200);

    const invAfterB = await db.queryOne(`SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = $1`, [invId]);
    assert.equal(Number(invAfterB.quantity), 14); // 17 - 3
    assert.equal(Number(invAfterB.reserved_quantity), 0);

    const evCountB = await db.queryOne(`SELECT COUNT(*) AS cnt FROM payment_events WHERE order_id = $1`, [orderBId]);
    assert.equal(Number(evCountB.cnt), 1);

    // payment.failed releases reservations cleanly
    const orderC = await placeOnlineOrder(2, "online");
    const orderCRzpRes = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: orderC.orderId }),
    );
    const orderCRzpId = (await orderCRzpRes.json()).id;
    const failedWh = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "payment.failed",
        payload: {
          payment: {
            entity: {
              id: "pay_pg16_C_fail",
              order_id: orderCRzpId,
              amount: orderC.totalPaise,
              currency: "INR",
              status: "failed",
              error_description: "Card declined by issuer",
            },
          },
        },
      }),
    );
    assert.equal(failedWh.status, 200);
    const invAfterFail = await db.queryOne(`SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = $1`, [invId]);
    assert.equal(Number(invAfterFail.quantity), 14);
    assert.equal(Number(invAfterFail.reserved_quantity), 0);
    const orderCAfter = await db.queryOne(`SELECT payment_status, inventory_status FROM orders WHERE id = $1`, [orderC.orderId]);
    assert.equal(orderCAfter.payment_status, "failed");
    assert.equal(orderCAfter.inventory_status, "released");

    // Invalid signature -> 401
    const badWh = new Request("https://urmed.test/api/webhooks/razorpay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-razorpay-signature": "bad" },
      body: JSON.stringify({ event: "payment.captured" }),
    });
    assert.equal((await postRazorpayWebhookRoute(badWh)).status, 401);

    // Incomplete settlement webhook payload fails cleanly with 409 without dirtying payment_events
    const incompleteSettlementWh = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: {
          settlement: {
            entity: { id: "setl_pg16_incomplete", status: "created", amount: 5000, fees: 100, tax: 18 },
          },
        },
      }),
    );
    assert.equal(incompleteSettlementWh.status, 409);
    const settlementEv = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM payment_events WHERE provider_event_id = 'settlement.processed:setl_pg16_incomplete'`,
    );
    assert.equal(Number(settlementEv.cnt), 0);
  });

  await t.test("4. Full customer refund, partial operator refund, failed retry & customer receipt", async () => {
    // 4a. Customer pre-acceptance full refund on Order A (starts pending, rejects duplicate 409, reconciles via webhook)
    nextRefundOutcome = { mode: "success", status: "pending", fixedRefundId: "rfnd_pg16_full_A" };
    const fullRefundRes = await postRazorpayRefundRoute(
      authedReq("https://urmed.test/api/payments/razorpay/refund", "POST", "tok-cust1", {
        orderId: orderAId,
        reason: "Customer changed mind before acceptance",
      }),
    );
    assert.equal(fullRefundRes.status, 202);
    const fullRefundJson = await fullRefundRes.json();
    assert.equal(fullRefundJson.refund.status, "pending");

    const dupPending = await postRazorpayRefundRoute(
      authedReq("https://urmed.test/api/payments/razorpay/refund", "POST", "tok-cust1", {
        orderId: orderAId,
        reason: "Duplicate refund click",
      }),
    );
    assert.equal(dupPending.status, 202);
    const dupPendingJson = await dupPending.json();
    assert.equal(dupPendingJson.refund.id, fullRefundJson.refund.id);
    const refundRowsWhilePending = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM payment_refunds WHERE order_id = $1`,
      [orderAId],
    );
    assert.equal(Number(refundRowsWhilePending.cnt), 1);

    const conflictingPending = await postRazorpayRefundRoute(
      authedReq("https://urmed.test/api/payments/razorpay/refund", "POST", "tok-owner1", {
        orderId: orderAId,
        amountPaise: 5000,
        reason: "Conflicting partial refund while pending",
      }),
    );
    assert.equal(conflictingPending.status, 409);

    const orderARow = await db.queryOne(`SELECT total_paise FROM orders WHERE id = $1`, [orderAId]);
    const whRefundProcessed = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "refund.processed",
        payload: {
          refund: {
            entity: {
              id: "rfnd_pg16_full_A",
              payment_id: "pay_pg16_A1",
              amount: Number(orderARow.total_paise),
              currency: "INR",
              status: "processed",
            },
          },
        },
      }),
    );
    assert.equal(whRefundProcessed.status, 200);

    const orderAAfterRefund = await db.queryOne(
      `SELECT payment_status, order_status FROM orders WHERE id = $1`,
      [orderAId],
    );
    assert.equal(orderAAfterRefund.payment_status, "refunded");
    assert.equal(orderAAfterRefund.order_status, "cancelled");

    const ledgerNetA = await db.queryOne(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(debit_paise), 0) AS dr, COALESCE(SUM(credit_paise), 0) AS cr
       FROM ledger_entries
       WHERE (reference_type = 'online_payment_capture' AND reference_id = $1)
          OR (reference_type = 'payment_refund' AND reference_id IN (SELECT id FROM payment_refunds WHERE order_id = $1))`,
      [orderAId],
    );
    assert.equal(Number(ledgerNetA.cnt), 4);
    assert.equal(Number(ledgerNetA.dr), Number(ledgerNetA.cr));

    // 4b. Operator partial refund failure (502) -> retry with X-Refund-Idempotency succeeds
    nextRefundOutcome = { mode: "502" };
    const failedTry = await postRazorpayRefundRoute(
      authedReq(
        "https://urmed.test/api/payments/razorpay/refund",
        "POST",
        "tok-owner1",
        { orderId: orderBId, amountPaise: 5000, reason: "Out of one strip adjustment" },
        { "x-refund-idempotency": "retry-partial-B-1" },
      ),
    );
    assert.equal(failedTry.status, 502);

    const failedRow = await db.queryOne(
      `SELECT status FROM payment_refunds WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
      [orderBId],
    );
    assert.equal(failedRow.status, "failed");

    nextRefundOutcome = { mode: "success", status: "processed", fixedRefundId: "rfnd_pg16_part_B1" };
    const retryOk = await postRazorpayRefundRoute(
      authedReq(
        "https://urmed.test/api/payments/razorpay/refund",
        "POST",
        "tok-owner1",
        { orderId: orderBId, amountPaise: 5000, reason: "Out of one strip adjustment" },
        { "x-refund-idempotency": "retry-partial-B-1" },
      ),
    );
    assert.equal(retryOk.status, 200);
    const retryJson = await retryOk.json();
    assert.equal(retryJson.refund.status, "processed");

    const orderBAfterPartial = await db.queryOne(`SELECT payment_status FROM orders WHERE id = $1`, [orderBId]);
    assert.equal(orderBAfterPartial.payment_status, "partially_refunded");

    // 4c. Receipt HTML endpoint enforces ownership and renders GST/payment details
    const receiptRes = await getCustomerOrderReceiptRoute(
      authedReq(`https://urmed.test/api/customer/orders/${orderBId}/receipt`, "GET", "tok-cust1"),
      { params: Promise.resolve({ id: String(orderBId) }) },
    );
    assert.equal(receiptRes.status, 200);
    assert.match(receiptRes.headers.get("content-type") ?? "", /text\/html/);
    const html = await receiptRes.text();
    assert.match(html, /Jubilee Hub Pharmacy/);
    assert.match(html, /pay_pg16_B1/);
    assert.match(html, /rfnd_pg16_part_B1/);
    assert.match(html, /partially refunded/);
    assert.match(html, /₹50\.00/);

    const otherReceipt = await getCustomerOrderReceiptRoute(
      authedReq(`https://urmed.test/api/customer/orders/${orderBId}/receipt`, "GET", "tok-cust2"),
      { params: Promise.resolve({ id: String(orderBId) }) },
    );
    assert.equal(otherReceipt.status, 404);
  });

  await t.test("5. GL boundary fails closed when gl_enabled=TRUE & audit hash chain remains unbroken", async () => {
    const orderD = await placeOnlineOrder(1, "online");
    const orderDRzpRes = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: orderD.orderId }),
    );
    const orderDRzpId = (await orderDRzpRes.json()).id;
    const payIdD = "pay_pg16_D_gl";
    const sigD = await hmacHex(RAZORPAY_KEY_SECRET, `${orderDRzpId}|${payIdD}`);
    razorpayPaymentsById.set(payIdD, {
      id: payIdD,
      order_id: orderDRzpId,
      amount: orderD.totalPaise,
      currency: "INR",
      status: "captured",
    });

    await db.execute(
      `INSERT INTO accounting_cutover_configs (
         entity_scope, vendor_id, cutover_date, gl_enabled, approved_by_profile_id, approval_note, activated_at
       )
       VALUES ('vendor', 10, '2020-01-01'::date, TRUE, 1, 'PG-IMPL-16 test fail-closed', NOW())
       ON CONFLICT (vendor_id) WHERE entity_scope = 'vendor'
       DO UPDATE SET gl_enabled = TRUE, cutover_date = '2020-01-01'::date, approved_by_profile_id = 1`,
    );

    const glBlockedCapture = await postRazorpayVerifyRoute(
      authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
        razorpay_order_id: orderDRzpId,
        razorpay_payment_id: payIdD,
        razorpay_signature: sigD,
      }),
    );
    assert.equal(glBlockedCapture.status, 409);

    const glBlockedRefund = await postRazorpayRefundRoute(
      authedReq("https://urmed.test/api/payments/razorpay/refund", "POST", "tok-owner1", {
        orderId: orderBId,
        amountPaise: 1000,
        reason: "Blocked while GL enabled",
      }),
    );
    assert.equal(glBlockedRefund.status, 409);

    await db.execute(
      `UPDATE accounting_cutover_configs
       SET gl_enabled = FALSE, cutover_date = NULL
       WHERE entity_scope = 'vendor' AND vendor_id = 10`,
    );

    const eventsRes = await db.query(
      `SELECT id, vendor_id, previous_event_hash, event_hash FROM audit_events ORDER BY id ASC`,
    );
    assert.ok(eventsRes.rows.length >= 6);
    const lastHashByVendor = new Map();
    for (const evt of eventsRes.rows) {
      const chainKey = evt.vendor_id ?? "platform";
      assert.equal(evt.previous_event_hash, lastHashByVendor.get(chainKey) ?? "");
      assert.match(evt.event_hash, /^[0-9a-f]{64}$/);
      lastHashByVendor.set(chainKey, evt.event_hash);
    }
  });
});
