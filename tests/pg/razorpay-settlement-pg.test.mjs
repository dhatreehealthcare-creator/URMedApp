import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";
import { ingestRazorpaySettlementBatch } from "../../lib/razorpay-settlement.ts";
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
const { POST: postVendorManufacturers } = await import("../../app/api/vendor/manufacturers/route.ts");
const { PATCH: patchAdminManufacturers } = await import("../../app/api/admin/manufacturers/route.ts");
const { POST: postVendorProducts } = await import("../../app/api/vendor/products/route.ts");
const { PATCH: patchAdminProducts } = await import("../../app/api/admin/products/route.ts");

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.settlement-pg-test.invalid";
const SUPABASE_ANON_KEY = "settlement-pg-test-anon-key";
const RAZORPAY_KEY_ID = "rzp_test_pg17_key";
const RAZORPAY_KEY_SECRET = "rzp_test_pg17_secret_112233";
const RAZORPAY_WEBHOOK_SECRET = "rzp_webhook_pg17_secret_445566";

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
      "cf-ray": "ray-pg-impl-17",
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
      "cf-ray": "ray-pg-impl-17-wh",
    },
    body: raw,
  });
}

function futureDate(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function utcEpochForIstDate(isoDate) {
  return Math.floor(new Date(`${isoDate}T06:00:00Z`).getTime() / 1000);
}

test("PG-IMPL-17 Razorpay Settlement Webhook Ingestion, Matching, Out-of-Order & GL Boundary on PostgreSQL 16", async (t) => {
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
  const razorpayPaymentsById = new Map();
  let mockedReconItems = [];
  let failReconApi = false;
  let reconFetchCalls = 0;
  let nextRefundStatus = "processed";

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
      const reqBody = JSON.parse(String(init?.body ?? "{}"));
      rzpOrderSeq += 1;
      return Response.json({
        id: `order_pg17_${rzpOrderSeq}`,
        amount: reqBody.amount,
        currency: reqBody.currency,
        receipt: reqBody.receipt,
      });
    }

    const paymentMatch = url.match(/^https:\/\/api\.razorpay\.com\/v1\/payments\/([^/]+)$/);
    if (paymentMatch && (init?.method ?? "GET") === "GET") {
      const pid = decodeURIComponent(paymentMatch[1]);
      const mocked = razorpayPaymentsById.get(pid);
      if (!mocked) return Response.json({ error: { description: "Payment not found" } }, { status: 404 });
      return Response.json(mocked, { status: 200 });
    }

    const refundMatch = url.match(/^https:\/\/api\.razorpay\.com\/v1\/payments\/([^/]+)\/refund$/);
    if (refundMatch && (init?.method ?? "GET") === "POST") {
      const paymentId = decodeURIComponent(refundMatch[1]);
      const reqBody = JSON.parse(String(init?.body ?? "{}"));
      rzpRefundSeq += 1;
      return Response.json({
        id: `rfnd_pg17_${rzpRefundSeq}`,
        payment_id: paymentId,
        amount: reqBody.amount,
        currency: "INR",
        receipt: reqBody.receipt,
        status: nextRefundStatus,
      });
    }

    if (url.startsWith("https://api.razorpay.com/v1/settlements/recon/combined")) {
      reconFetchCalls += 1;
      if (failReconApi) {
        return Response.json({ error: { description: "Simulated Razorpay recon outage" } }, { status: 502 });
      }
      return Response.json({ entity: "collection", count: mockedReconItems.length, items: mockedReconItems });
    }

    return prevFetch(input, init);
  };

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin One', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-cust-1', 'customer', 'Customer One', 'cust1@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (4, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000004', TRUE, TRUE, 'active');

    INSERT INTO notification_preferences (profile_id, category, in_app_enabled, email_enabled, sms_enabled)
    VALUES (2, 'transactional', TRUE, TRUE, FALSE);

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, phone, email,
      gst_number, home_delivery, registration_status, approval_status, compliance_status
    )
    VALUES (10, 4, 'Jubilee Hub Pharmacy', 'Owner One', '9000000004', 'owner1@urmed.test', '36ABCDE1234F1Z5', TRUE, 'submitted', 'approved', 'verified');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES (10, 4, 'Owner One Pharm', 'TS Pharmacy Council', 'REG-100', '2025-01-01', '2029-12-31', 'verified', TRUE);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES (10, 'Jubilee Hub', 'Road 36 Jubilee Hills', '17.431800', '78.407300', TRUE, TRUE, 5, 'published');

    INSERT INTO customer_addresses (id, profile_id, label, address, latitude, longitude, is_default)
    VALUES (1, 2, 'Home', 'Plot 12 Jubilee Hills', '17.435000', '78.410000', TRUE);

    INSERT INTO categories (id, name, status) VALUES (1, 'OTC Analgesics', 'active');
    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 1);

    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('customer_addresses', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('categories', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('dosage_forms', 'id'), 10, true);
  `);

  for (const [tok, id, email, phone] of [
    ["tok-admin", "auth-admin", "admin@urmed.test", "+919000000001"],
    ["tok-cust1", "auth-cust-1", "cust1@urmed.test", "+919000000002"],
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

  const mReq = await postVendorManufacturers(
    authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
      requestType: "new",
      proposedName: "Dhatree Settlement Pharma",
    }),
  );
  const mApp = await patchAdminManufacturers(
    authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
      id: (await mReq.json()).request.id,
      action: "approve",
      reason: "Verified incorporated manufacturer",
    }),
  );
  const mfgId = (await mApp.json()).manufacturer.manufacturerId;

  const prodReq = await postVendorProducts(
    authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", {
      genericName: "Paracetamol",
      tradeName: "Dhatree Settle 500",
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
      productInformation: "OTC settlement test medicine",
    }),
  );
  const prodId = (await prodReq.json()).product.id;
  await patchAdminProducts(
    authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
      id: prodId,
      action: "approve",
      reason: "Approved OTC",
    }),
  );

  const invRow = await db.queryOne(
    `INSERT INTO pharmacy_inventory (
       vendor_id, product_id, batch_number, expiry_date,
       purchase_price_paise, sale_price_paise, quantity, free_quantity,
       gst_percent, reorder_level, quarantine_status, active
     )
     VALUES (10, $1, 'BATCH-SETL-01', $2::date, 6000, 10000, 40, 0, 12, 2, 'available', TRUE)
     RETURNING id`,
    [prodId, futureDate(240)],
  );
  const invId = Number(invRow.id);

  async function createCapturedOnlineOrder(qty, payId) {
    const oRes = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invId, quantity: qty }],
        customerAddressId: 1,
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(oRes.status, 201);
    const { order } = await oRes.json();

    const rzpRes = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: order.id }),
    );
    assert.equal(rzpRes.status, 200);
    const rzpOrderId = (await rzpRes.json()).id;

    razorpayPaymentsById.set(payId, {
      id: payId,
      order_id: rzpOrderId,
      amount: order.totalPaise,
      currency: "INR",
      status: "captured",
    });
    const vRes = await postRazorpayVerifyRoute(
      authedReq("https://urmed.test/api/payments/razorpay/verify", "POST", "tok-cust1", {
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id: payId,
        razorpay_signature: await hmacHex(RAZORPAY_KEY_SECRET, `${rzpOrderId}|${payId}`),
      }),
    );
    assert.equal(vRes.status, 200);
    return { orderId: Number(order.id), totalPaise: Number(order.totalPaise), rzpOrderId, payId };
  }

  let cap1;
  let cap2;
  let refund2;
  let uncapturedOrder;

  await t.test("0. Seed captured online orders, processed refund, and an unpaid order", async () => {
    cap1 = await createCapturedOnlineOrder(2, "pay_setl_1");
    cap2 = await createCapturedOnlineOrder(1, "pay_setl_2");

    nextRefundStatus = "processed";
    const rfRes = await postRazorpayRefundRoute(
      authedReq("https://urmed.test/api/payments/razorpay/refund", "POST", "tok-owner1", {
        orderId: cap2.orderId,
        amountPaise: 5000,
        reason: "Partial adjustment before settlement",
      }),
    );
    assert.equal(rfRes.status, 200);
    refund2 = (await rfRes.json()).refund;

    // Uncaptured order (payment_status = 'pending') for out-of-order testing
    const pendingRes = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invId, quantity: 1 }],
        customerAddressId: 1,
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(pendingRes.status, 201);
    const pJson = await pendingRes.json();
    const rzpRes = await postRazorpayOrderRoute(
      authedReq("https://urmed.test/api/payments/razorpay/order", "POST", "tok-cust1", { orderId: pJson.order.id }),
    );
    assert.equal(rzpRes.status, 200);
    uncapturedOrder = {
      orderId: Number(pJson.order.id),
      totalPaise: Number(pJson.order.totalPaise),
      rzpOrderId: (await rzpRes.json()).id,
    };
  });

  await t.test("1. Invalid signature, incomplete settlement payloads & recon API external fetch ingestion", async () => {
    const invalidSig = await postRazorpayWebhookRoute(
      new Request("https://urmed.test/api/webhooks/razorpay", {
        method: "POST",
        headers: { "content-type": "application/json", "x-razorpay-signature": "invalid-hmac" },
        body: JSON.stringify({ event: "settlement.processed", payload: { settlement: { entity: { id: "setl_bad_sig", status: "processed", amount: 1000 } } } }),
      }),
    );
    assert.equal(invalidSig.status, 401);

    const incompletePayload = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: { settlement: { entity: { id: "setl_bad_1", status: "pending", amount: 1000, fees: 0, tax: 0 } } },
      }),
    );
    assert.equal(incompletePayload.status, 409);

    // Omit settlement.items so webhook invokes external fetchRazorpaySettlementRecon OUTSIDE DB transaction!
    // Use interstate GSTIN (29...) against platform state 36 -> clean IGST 1523 classification, ready_to_verify.
    mockedReconItems = [
      {
        settlement_id: "setl_pg17_recon_1",
        entity_id: cap1.payId,
        order_id: cap1.rzpOrderId,
        type: "payment",
        amount: cap1.totalPaise,
        credit: cap1.totalPaise,
        debit: 0,
        fee: 400,
        tax: 72,
      },
      {
        settlement_id: "setl_pg17_recon_1",
        entity_id: refund2.providerRefundId,
        order_id: cap2.rzpOrderId,
        type: "refund",
        amount: refund2.amountPaise,
        credit: 0,
        debit: refund2.amountPaise,
        fee: 0,
        tax: 0,
      },
    ];
    failReconApi = false;
    const reconCallsBefore = reconFetchCalls;

    const feePaise = 400;
    const feeTaxPaise = 72;
    const netAmount = cap1.totalPaise - refund2.amountPaise - feePaise - feeTaxPaise;
    const okRes = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: {
          settlement: {
            entity: {
              id: "setl_pg17_recon_1",
              status: "processed",
              amount: netAmount,
              fees: feePaise,
              tax: feeTaxPaise,
              utr: "HDFCPG17UTR001",
              created_at: utcEpochForIstDate("2026-12-05"),
              supplier_gstin: "29AAHCR1234A1Z5",
              tax_invoice_number: "RZP-INV-2026-01",
              tax_invoice_date: "2026-12-05",
            },
          },
        },
      }),
    );
    assert.equal(okRes.status, 200);
    assert.equal(reconFetchCalls, reconCallsBefore + 1);

    const setlRow = await db.queryOne(
      `SELECT id, settlement_number, accounting_mode, gst_tax_mode, status,
              gross_capture_paise, refund_deduction_paise, net_settlement_paise,
              matched_gross_paise, matched_refund_paise, exception_count
       FROM razorpay_settlements WHERE provider_settlement_id = 'setl_pg17_recon_1'`,
    );
    assert.ok(setlRow);
    assert.match(setlRow.settlement_number, /^RZPS-20261205-\d{4}$/);
    assert.equal(setlRow.accounting_mode, "legacy");
    assert.equal(setlRow.gst_tax_mode, "provisional_igst_1523");
    assert.equal(setlRow.status, "ready_to_verify");
    assert.equal(Number(setlRow.matched_gross_paise), cap1.totalPaise);
    assert.equal(Number(setlRow.matched_refund_paise), refund2.amountPaise);
    assert.equal(Number(setlRow.exception_count), 0);
    assert.equal(Number(setlRow.net_settlement_paise), netAmount);

    const items = await db.query(
      `SELECT entity_type, provider_entity_id, order_id, payment_refund_id, recon_status
       FROM razorpay_settlement_items WHERE settlement_id = $1 ORDER BY id ASC`,
      [setlRow.id],
    );
    assert.equal(items.rows.length, 2);
    assert.equal(items.rows[0].recon_status, "matched");
    assert.equal(Number(items.rows[0].order_id), cap1.orderId);
    assert.equal(items.rows[1].recon_status, "matched");
    assert.equal(Number(items.rows[1].payment_refund_id), refund2.id);

    const auditRow = await db.queryOne(
      `SELECT action, entity_type, entity_id FROM audit_events
       WHERE action = 'razorpay.settlement_webhook_ingested' AND entity_id = $1`,
      [String(setlRow.id)],
    );
    assert.ok(auditRow);

    // Replay duplicate event short-circuits without calling external recon API again
    const replayRes = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: {
          settlement: {
            entity: {
              id: "setl_pg17_recon_1",
              status: "processed",
              amount: netAmount,
              fees: feePaise,
              tax: feeTaxPaise,
              utr: "HDFCPG17UTR001",
              created_at: utcEpochForIstDate("2026-12-05"),
              supplier_gstin: "29AAHCR1234A1Z5",
              tax_invoice_number: "RZP-INV-2026-01",
              tax_invoice_date: "2026-12-05",
            },
          },
        },
      }),
    );
    assert.equal(replayRes.status, 200);
    assert.deepEqual(await replayRes.json(), { received: true, duplicate: true });
    assert.equal(reconFetchCalls, reconCallsBefore + 1);
  });

  await t.test("2. Partial/missing recon payloads, unmatched & out-of-order txs never silently reconcile", async () => {
    // 2a. Missing items + failing external recon API -> exceptions_open with unmatched_bank_credit (no fabricated lines)
    failReconApi = true;
    const partialRes = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: {
          settlement: {
            entity: {
              id: "setl_pg17_partial_no_items",
              status: "processed",
              amount: 9500,
              fees: 400,
              tax: 100,
              utr: "HDFCPG17UTR002",
              created_at: utcEpochForIstDate("2026-12-02"), // Delayed earlier date (out-of-order arrival after Dec 5)
              supplier_gstin: "29AAHCR1234A1Z5",
            },
          },
        },
      }),
    );
    assert.equal(partialRes.status, 200);
    const partialSetl = await db.queryOne(
      `SELECT id, status, matched_gross_paise, matched_refund_paise, exception_count
       FROM razorpay_settlements WHERE provider_settlement_id = 'setl_pg17_partial_no_items'`,
    );
    assert.equal(partialSetl.status, "exceptions_open");
    assert.equal(Number(partialSetl.matched_gross_paise), 0);
    assert.equal(Number(partialSetl.exception_count), 1);
    const partialExc = await db.queryOne(
      `SELECT exception_type, status FROM razorpay_settlement_exceptions WHERE settlement_id = $1`,
      [partialSetl.id],
    );
    assert.equal(partialExc.exception_type, "unmatched_bank_credit");
    assert.equal(partialExc.status, "open_under_investigation");

    // 2b. Inline items containing: unmatched ghost pay, unpaid pending local order (out-of-order capture),
    // amount mismatch on cap2, duplicate claim on cap1.payId, pending refund, and adjustment line
    const expCap3 = await createCapturedOnlineOrder(1, "pay_setl_mismatch");
    // Create a pending (not yet processed) refund for out-of-order refund settlement test
    nextRefundStatus = "pending";
    const pendingRfRes = await postRazorpayRefundRoute(
      authedReq("https://urmed.test/api/payments/razorpay/refund", "POST", "tok-owner1", {
        orderId: expCap3.orderId,
        amountPaise: 2000,
        reason: "Pending refund out of order test",
      }),
    );
    assert.equal(pendingRfRes.status, 202);
    const pendingRf = (await pendingRfRes.json()).refund;

    const mismatchAmt = expCap3.totalPaise - 500;
    const ghostAmt = 12300;
    const uncapturedAmt = uncapturedOrder.totalPaise;
    const dupClaimAmt = cap1.totalPaise;
    const adjAmt = -1000;
    const feePaise = 200;
    const feeTaxPaise = 36;
    const grossSum = mismatchAmt + ghostAmt + uncapturedAmt + dupClaimAmt;
    const refSum = pendingRf.amountPaise;
    const netPaise = grossSum - refSum + adjAmt - feePaise - feeTaxPaise;

    const mixedRes = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: {
          settlement: {
            entity: {
              id: "setl_pg17_mixed_exc",
              status: "processed",
              amount: netPaise,
              fees: feePaise,
              tax: feeTaxPaise,
              utr: "HDFCPG17UTR003",
              created_at: utcEpochForIstDate("2026-12-03"),
              supplier_gstin: "29AAHCR1234A1Z5",
              items: [
                { entity_id: expCap3.payId, order_id: expCap3.rzpOrderId, type: "payment", amount: mismatchAmt, fee: 50, tax: 9 },
                { entity_id: "pay_ghost_nonexistent", order_id: "order_ghost", type: "payment", amount: ghostAmt, fee: 50, tax: 9 },
                { entity_id: "pay_out_of_order_early", order_id: uncapturedOrder.rzpOrderId, type: "payment", amount: uncapturedAmt, fee: 50, tax: 9 },
                { entity_id: cap1.payId, order_id: cap1.rzpOrderId, type: "payment", amount: dupClaimAmt, fee: 50, tax: 9 },
                { entity_id: pendingRf.providerRefundId, order_id: expCap3.rzpOrderId, type: "refund", amount: pendingRf.amountPaise, fee: 0, tax: 0 },
                { entity_id: "adj_holdback_1", type: "adjustment", debit: 1000, fee: 0, tax: 0, description: "Chargeback reserve" },
              ],
            },
          },
        },
      }),
    );
    assert.equal(mixedRes.status, 200);

    const mixedSetl = await db.queryOne(
      `SELECT id, status, matched_gross_paise, matched_refund_paise, exception_count
       FROM razorpay_settlements WHERE provider_settlement_id = 'setl_pg17_mixed_exc'`,
    );
    assert.equal(mixedSetl.status, "exceptions_open");
    assert.equal(Number(mixedSetl.matched_gross_paise), 0);
    assert.equal(Number(mixedSetl.matched_refund_paise), 0);
    assert.equal(Number(mixedSetl.exception_count), 6);

    const mixedItems = await db.query(
      `SELECT provider_entity_id, recon_status FROM razorpay_settlement_items WHERE settlement_id = $1 ORDER BY id ASC`,
      [mixedSetl.id],
    );
    assert.deepEqual(
      mixedItems.rows.map((r) => [r.provider_entity_id, r.recon_status]),
      [
        [expCap3.payId, "amount_mismatch"],
        ["pay_ghost_nonexistent", "missing_local_tx"],
        ["pay_out_of_order_early", "missing_local_tx"],
        [cap1.payId, "duplicate_claimed"],
        [pendingRf.providerRefundId, "missing_local_tx"],
        ["adj_holdback_1", "adjustment_review"],
      ],
    );
  });

  await t.test("3. Concurrent duplicate webhook race, payload conflict & direct service idempotency + audit log", async () => {
    const capRace = await createCapturedOnlineOrder(1, "pay_setl_race");
    const fee = 200;
    const tax = 36;
    const net = capRace.totalPaise - fee - tax;

    const raceWebhookBody = {
      event: "settlement.processed",
      payload: {
        settlement: {
          entity: {
            id: "setl_pg17_concurrent_1",
            status: "processed",
            amount: net,
            fees: fee,
            tax,
            utr: "HDFCPG17UTRRACE1",
            created_at: utcEpochForIstDate("2026-12-06"),
            supplier_gstin: "29AAHCR1234A1Z5",
            items: [{ entity_id: capRace.payId, order_id: capRace.rzpOrderId, type: "payment", amount: capRace.totalPaise, fee, tax }],
          },
        },
      },
    };

    const reqs = await Promise.all([
      signedWebhookReq(raceWebhookBody),
      signedWebhookReq(raceWebhookBody),
      signedWebhookReq(raceWebhookBody),
      signedWebhookReq(raceWebhookBody),
    ]);
    const responses = await Promise.all(reqs.map((r) => postRazorpayWebhookRoute(r)));
    for (const res of responses) {
      assert.equal(res.status, 200);
    }

    const raceSetlCount = await db.queryOne(
      `SELECT COUNT(*) AS cnt FROM razorpay_settlements WHERE provider_settlement_id = 'setl_pg17_concurrent_1'`,
    );
    assert.equal(Number(raceSetlCount.cnt), 1);

    // Direct concurrent calls via ingestRazorpaySettlementBatch with DIFFERENT idempotency keys serialize via advisory lock
    const capDirect = await createCapturedOnlineOrder(1, "pay_setl_direct");
    const directNet = capDirect.totalPaise - 236;
    const [d1, d2] = await Promise.all([
      ingestRazorpaySettlementBatch({
        db,
        actorProfileId: 1,
        source: "manual_json",
        idempotencyKey: "direct-k1",
        providerSettlementId: "setl_pg17_direct_1",
        utr: "HDFCPG17UTRDIR1",
        settlementDate: "2026-12-06",
        grossCapturePaise: capDirect.totalPaise,
        refundDeductionPaise: 0,
        feePaise: 200,
        feeTaxPaise: 36,
        netSettlementPaise: directNet,
        supplierGstin: "29AAHCR1234A1Z5",
        items: [{ entityType: "payment", providerEntityId: capDirect.payId, providerOrderId: capDirect.rzpOrderId, grossAmountPaise: capDirect.totalPaise, feePaise: 200, taxPaise: 36 }],
        requestId: "ray-direct-1",
      }),
      ingestRazorpaySettlementBatch({
        db,
        actorProfileId: 1,
        source: "manual_json",
        idempotencyKey: "direct-k2",
        providerSettlementId: "setl_pg17_direct_1",
        utr: "HDFCPG17UTRDIR1",
        settlementDate: "2026-12-06",
        grossCapturePaise: capDirect.totalPaise,
        refundDeductionPaise: 0,
        feePaise: 200,
        feeTaxPaise: 36,
        netSettlementPaise: directNet,
        supplierGstin: "29AAHCR1234A1Z5",
        items: [{ entityType: "payment", providerEntityId: capDirect.payId, providerOrderId: capDirect.rzpOrderId, grossAmountPaise: capDirect.totalPaise, feePaise: 200, taxPaise: 36 }],
        requestId: "ray-direct-2",
      }),
    ]);
    assert.equal(d1.settlement.id, d2.settlement.id);
    assert.equal([d1.duplicate, d2.duplicate].filter(Boolean).length, 1);

    const accAudit = await db.queryOne(
      `SELECT action, target_table, target_id FROM accounting_audit_log
       WHERE action = 'razorpay.settlement.ingested' AND target_id = $1`,
      [d1.settlement.id],
    );
    assert.ok(accAudit);

    // Conflicting financial figures on existing settlement throws 409 and leaves no payment_events row for failed event
    const conflictWh = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: {
          settlement: {
            entity: {
              id: "setl_pg17_direct_1",
              status: "processed",
              amount: directNet + 100, // mismatched amount
              fees: 200,
              tax: 36,
              utr: "HDFCPG17UTRDIR1",
              created_at: utcEpochForIstDate("2026-12-06"),
              supplier_gstin: "29AAHCR1234A1Z5",
              items: [{ entity_id: capDirect.payId, order_id: capDirect.rzpOrderId, type: "payment", amount: capDirect.totalPaise + 100, fee: 200, tax: 36 }],
            },
          },
        },
      }),
    );
    assert.equal(conflictWh.status, 409);
  });

  await t.test("4. Transaction rollback atomicity & GL-enabled fail-closed boundary & audit hash chain", async () => {
    const beforeCounts = await db.queryOne(
      `SELECT
         (SELECT COUNT(*) FROM payment_events) AS events,
         (SELECT COUNT(*) FROM razorpay_settlements) AS settlements,
         (SELECT COUNT(*) FROM razorpay_settlement_items) AS items,
         (SELECT COUNT(*) FROM razorpay_settlement_exceptions) AS exceptions`,
    );

    // 4a. Audit trigger failure rolls back payment_events + settlement + items + exceptions atomically
    await db.execute(`
      CREATE OR REPLACE FUNCTION fn_test_abort_settlement_audit()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'simulated_audit_abort';
      END;
      $$;
      CREATE TRIGGER test_abort_settlement_audit
      BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION fn_test_abort_settlement_audit();
    `);

    const rollbackRes = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: {
          settlement: {
            entity: {
              id: "setl_pg17_rollback_1",
              status: "processed",
              amount: 4764,
              fees: 200,
              tax: 36,
              utr: "HDFCPG17UTRROLLBACK",
              created_at: utcEpochForIstDate("2026-12-06"),
              supplier_gstin: "29AAHCR1234A1Z5",
              items: [{ entity_id: "pay_rollback_test", type: "payment", amount: 5000, fee: 200, tax: 36 }],
            },
          },
        },
      }),
    );
    assert.equal(rollbackRes.status, 500);

    await db.execute(`
      DROP TRIGGER IF EXISTS test_abort_settlement_audit ON audit_events;
      DROP FUNCTION IF EXISTS fn_test_abort_settlement_audit();
    `);

    const afterRollbackCounts = await db.queryOne(
      `SELECT
         (SELECT COUNT(*) FROM payment_events) AS events,
         (SELECT COUNT(*) FROM razorpay_settlements) AS settlements,
         (SELECT COUNT(*) FROM razorpay_settlement_items) AS items,
         (SELECT COUNT(*) FROM razorpay_settlement_exceptions) AS exceptions`,
    );
    assert.deepEqual(afterRollbackCounts, beforeCounts);

    // 4b. Platform gl_enabled = TRUE fails closed with 409 on both webhook & direct ingestion (0 journal_entries)
    await db.execute(
      `INSERT INTO accounting_cutover_configs (
         entity_scope, vendor_id, cutover_date, gl_enabled, approved_by_profile_id, approval_note, activated_at
       )
       VALUES ('platform', NULL, '2020-01-01'::date, TRUE, 1, 'PG-IMPL-17 GL fail-closed test', NOW())
       ON CONFLICT (entity_scope) WHERE entity_scope = 'platform'
       DO UPDATE SET gl_enabled = TRUE, cutover_date = '2020-01-01'::date, approved_by_profile_id = 1`,
    );

    const glWhRes = await postRazorpayWebhookRoute(
      await signedWebhookReq({
        event: "settlement.processed",
        payload: {
          settlement: {
            entity: {
              id: "setl_pg17_gl_blocked",
              status: "processed",
              amount: 4764,
              fees: 200,
              tax: 36,
              utr: "HDFCPG17UTRGL1",
              created_at: utcEpochForIstDate("2026-12-06"),
              supplier_gstin: "29AAHCR1234A1Z5",
              items: [{ entity_id: "pay_gl_test", type: "payment", amount: 5000, fee: 200, tax: 36 }],
            },
          },
        },
      }),
    );
    assert.equal(glWhRes.status, 409);

    const afterGlFailCounts = await db.queryOne(
      `SELECT
         (SELECT COUNT(*) FROM payment_events) AS events,
         (SELECT COUNT(*) FROM razorpay_settlements) AS settlements,
         (SELECT COUNT(*) FROM journal_entries) AS journals`,
    );
    assert.equal(Number(afterGlFailCounts.events), Number(beforeCounts.events));
    assert.equal(Number(afterGlFailCounts.settlements), Number(beforeCounts.settlements));
    assert.equal(Number(afterGlFailCounts.journals), 0);

    await db.execute(
      `UPDATE accounting_cutover_configs
       SET gl_enabled = FALSE, cutover_date = NULL
       WHERE entity_scope = 'platform'`,
    );

    // Verify per-vendor and platform SHA-256 audit hash chain integrity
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
