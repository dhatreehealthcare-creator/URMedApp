import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";
import { GlDomainError } from "../../lib/gl-shared.ts";
import {
  resolveRazorpaySettlementException,
  updateRazorpaySettlementConfig,
  updateSettlementGstr2bStatus,
} from "../../lib/razorpay-settlement.ts";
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

const { GET: getAdminSettlementsRoute, POST: postAdminSettlementsRoute } = await import(
  "../../app/api/admin/razorpay-settlements/route.ts"
);
const { GET: getAdminSettlementConfigRoute, POST: postAdminSettlementConfigRoute } = await import(
  "../../app/api/admin/razorpay-settlements/config/route.ts"
);
const { GET: getAdminSettlementDetailRoute, PATCH: patchAdminSettlementDetailRoute } = await import(
  "../../app/api/admin/razorpay-settlements/[id]/route.ts"
);
const { POST: postResolveExceptionRoute } = await import(
  "../../app/api/admin/razorpay-settlements/exceptions/[id]/resolve/route.ts"
);
const { POST: postOrdersRoute } = await import("../../app/api/orders/route.ts");
const { POST: postRazorpayOrderRoute } = await import("../../app/api/payments/razorpay/order/route.ts");
const { POST: postRazorpayVerifyRoute } = await import("../../app/api/payments/razorpay/verify/route.ts");
const { POST: postVendorManufacturers } = await import("../../app/api/vendor/manufacturers/route.ts");
const { PATCH: patchAdminManufacturers } = await import("../../app/api/admin/manufacturers/route.ts");
const { POST: postVendorProducts } = await import("../../app/api/vendor/products/route.ts");
const { PATCH: patchAdminProducts } = await import("../../app/api/admin/products/route.ts");

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.settle-admin-pg.invalid";
const SUPABASE_ANON_KEY = "settle-admin-pg-anon-key";
const RAZORPAY_KEY_ID = "rzp_test_pg18_key";
const RAZORPAY_KEY_SECRET = "rzp_test_pg18_secret_556677";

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

function authedReq(url, method, token, body) {
  return new Request(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "cf-ray": "ray-pg-impl-18",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function futureDate(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function utcEpochForIstDate(isoDate) {
  return Math.floor(new Date(`${isoDate}T06:00:00Z`).getTime() / 1000);
}

test("PG-IMPL-18 Razorpay Settlement Admin Overview, Detail, Config, Non-GL Exception Resolution & GSTR-2B on PostgreSQL 16", async (t) => {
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
  const razorpayPaymentsById = new Map();
  let apiSyncSettlement = null;
  let apiSyncReconItems = [];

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
  await pool.query(readFileSync("db/pg/0003_views.sql", "utf8"));
  await pool.query(readFileSync("db/pg/0004_search_indexes.sql", "utf8"));

  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "testing",
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET,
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
        id: `order_pg18_${rzpOrderSeq}`,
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
    if (url.startsWith("https://api.razorpay.com/v1/settlements/recon/combined")) {
      return Response.json({ entity: "collection", count: apiSyncReconItems.length, items: apiSyncReconItems });
    }
    if (url.startsWith("https://api.razorpay.com/v1/settlements/") && apiSyncSettlement) {
      return Response.json(apiSyncSettlement);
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
      proposedName: "Dhatree Settle Admin Labs",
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
      tradeName: "Dhatree Admin Settle 500",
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
      productInformation: "OTC test medicine",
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
     VALUES (10, $1, 'BATCH-ADM-01', $2::date, 6000, 10000, 40, 0, 12, 2, 'available', TRUE)
     RETURNING id`,
    [prodId, futureDate(240)],
  );
  const invId = Number(invRow.id);

  async function placeAndVerifyOrder(qty, payId) {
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

  let order1;
  let order2;
  let gstBatchId;
  let gstExcId;
  let manualBatchId;
  let manualExc1Id;
  let manualExc2Id;

  await t.test("1. Admin authorization blocks unauthenticated, customer & vendor tokens cleanly", async () => {
    for (const [fn, req, ctx] of [
      [getAdminSettlementsRoute, authedReq("https://urmed.test/api/admin/razorpay-settlements", "GET", "tok-cust1")],
      [getAdminSettlementsRoute, authedReq("https://urmed.test/api/admin/razorpay-settlements", "GET", "tok-owner1")],
      [postAdminSettlementConfigRoute, authedReq("https://urmed.test/api/admin/razorpay-settlements/config", "POST", "tok-owner1", { platformStateCode: "29" })],
      [getAdminSettlementDetailRoute, authedReq("https://urmed.test/api/admin/razorpay-settlements/1", "GET", "tok-cust1"), { params: Promise.resolve({ id: "1" }) }],
      [patchAdminSettlementDetailRoute, authedReq("https://urmed.test/api/admin/razorpay-settlements/1", "PATCH", "tok-owner1", { gstr2bStatus: "matched_gstr2b" }), { params: Promise.resolve({ id: "1" }) }],
      [postResolveExceptionRoute, authedReq("https://urmed.test/api/admin/razorpay-settlements/exceptions/1/resolve", "POST", "tok-cust1", { resolutionAction: "dismissed_rejected", reason: "No access" }), { params: Promise.resolve({ id: "1" }) }],
    ]) {
      const res = await fn(req, ctx);
      assert.equal(res.status, 403);
    }

    const unauth = await getAdminSettlementConfigRoute(new Request("https://urmed.test/api/admin/razorpay-settlements/config"));
    assert.equal(unauth.status, 401);

    await assert.rejects(
      updateRazorpaySettlementConfig({ db, actorProfileId: 2, platformStateCode: "29" }),
      (e) => e instanceof GlDomainError && e.status === 403,
    );
  });

  await t.test("2. Settlement configuration read/update + manual JSON, CSV, api_sync & overview/detail routes", async () => {
    const cfgGet0 = await getAdminSettlementConfigRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements/config", "GET", "tok-admin"),
    );
    assert.equal(cfgGet0.status, 200);
    const cfg0 = (await cfgGet0.json()).config;
    assert.equal(cfg0.platformStateCode, "36");
    assert.equal(cfg0.autoSyncEnabled, 0);

    const invalidCfg = await postAdminSettlementConfigRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements/config", "POST", "tok-admin", {
        platformStateCode: "BAD",
      }),
    );
    assert.equal(invalidCfg.status, 400);

    const cfgPost = await postAdminSettlementConfigRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements/config", "POST", "tok-admin", {
        platformStateCode: "36",
        razorpaySupplierGstin: "29AAHCR1234A1Z5",
        autoSyncEnabled: true,
        reason: "Enable Razorpay IGST supplier config on PG",
      }),
    );
    assert.equal(cfgPost.status, 200);
    const updatedCfg = (await cfgPost.json()).config;
    assert.equal(updatedCfg.razorpaySupplierGstin, "29AAHCR1234A1Z5");
    assert.equal(updatedCfg.autoSyncEnabled, 1);

    order1 = await placeAndVerifyOrder(2, "pay_adm_1");
    order2 = await placeAndVerifyOrder(1, "pay_adm_2");

    // manual_json missing supplier GSTIN override (but config now supplies 29AAHCR1234A1Z5 -> IGST clean)
    const manualRes = await postAdminSettlementsRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements", "POST", "tok-admin", {
        action: "manual_json",
        providerSettlementId: "setl_adm_json_1",
        utr: "HDFCADMUTR001",
        settlementDate: "2026-12-06",
        grossCapturePaise: order1.totalPaise,
        refundDeductionPaise: 0,
        feePaise: 300,
        feeTaxPaise: 54,
        items: [
          {
            entityType: "payment",
            providerEntityId: order1.payId,
            providerOrderId: order1.rzpOrderId,
            grossAmountPaise: order1.totalPaise,
            feePaise: 300,
            taxPaise: 54,
          },
        ],
      }),
    );
    assert.equal(manualRes.status, 201);
    const manualJson = await manualRes.json();
    assert.equal(manualJson.settlement.status, "ready_to_verify");

    // Create GST evidence exception batch by temporarily clearing config supplier GSTIN & passing intrastate without CGST/SGST split
    await updateRazorpaySettlementConfig({
      db,
      actorProfileId: 1,
      razorpaySupplierGstin: "",
      reason: "Clear default GSTIN to test missing GST exception",
    });

    const gstExcRes = await postAdminSettlementsRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements", "POST", "tok-admin", {
        action: "manual_json",
        providerSettlementId: "setl_adm_gst_exc_1",
        utr: "HDFCADMUTRGST",
        settlementDate: "2026-12-06",
        grossCapturePaise: order2.totalPaise,
        refundDeductionPaise: 0,
        feePaise: 200,
        feeTaxPaise: 36,
        items: [
          {
            entityType: "payment",
            providerEntityId: order2.payId,
            providerOrderId: order2.rzpOrderId,
            grossAmountPaise: order2.totalPaise,
            feePaise: 200,
            taxPaise: 36,
          },
        ],
      }),
    );
    assert.equal(gstExcRes.status, 201);
    const gstBatch = (await gstExcRes.json()).settlement;
    assert.equal(gstBatch.status, "exceptions_open");
    assert.equal(gstBatch.exceptionCount, 1);
    gstBatchId = gstBatch.id;

    // api_sync fetches external mocked Razorpay settlement + recon items outside transaction and ingests batch
    apiSyncSettlement = {
      id: "setl_adm_apisync_1",
      entity: "settlement",
      amount: order2.totalPaise + 3000,
      status: "processed",
      fees: 0,
      tax: 0,
      utr: "HDFCADMUTRSYNC1",
      created_at: utcEpochForIstDate("2026-12-06"),
    };
    apiSyncReconItems = [
      {
        settlement_id: "setl_adm_apisync_1",
        entity_id: "pay_unmatched_api_1",
        order_id: "order_unknown_1",
        type: "payment",
        amount: order2.totalPaise,
        credit: order2.totalPaise,
        debit: 0,
        fee: 0,
        tax: 0,
      },
      {
        settlement_id: "setl_adm_apisync_1",
        entity_id: "pay_unmatched_api_2",
        order_id: "order_unknown_2",
        type: "payment",
        amount: 3000,
        credit: 3000,
        debit: 0,
        fee: 0,
        tax: 0,
      },
    ];
    const syncRes = await postAdminSettlementsRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements", "POST", "tok-admin", {
        action: "api_sync",
        settlementId: "setl_adm_apisync_1",
      }),
    );
    assert.equal(syncRes.status, 201);
    const syncBatch = (await syncRes.json()).synced[0].settlement;
    assert.equal(syncBatch.status, "exceptions_open");
    assert.equal(syncBatch.exceptionCount, 2);
    manualBatchId = syncBatch.id;

    // Admin overview & detail
    const ovRes = await getAdminSettlementsRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements?status=exceptions_open&limit=10", "GET", "tok-admin"),
    );
    assert.equal(ovRes.status, 200);
    const ov = await ovRes.json();
    assert.equal(ov.viewerProfileId, 1);
    assert.equal(ov.summary.openExceptionCount, 3);
    assert.equal(ov.settlements.length, 2);

    const detRes = await getAdminSettlementDetailRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/${manualBatchId}`, "GET", "tok-admin"),
      { params: Promise.resolve({ id: String(manualBatchId) }) },
    );
    assert.equal(detRes.status, 200);
    const det = await detRes.json();
    assert.equal(det.items.length, 2);
    assert.equal(det.exceptions.length, 2);
    manualExc1Id = det.exceptions[0].id;
    manualExc2Id = det.exceptions[1].id;

    const gstDet = await (
      await getAdminSettlementDetailRoute(
        authedReq(`https://urmed.test/api/admin/razorpay-settlements/${gstBatchId}`, "GET", "tok-admin"),
        { params: Promise.resolve({ id: String(gstBatchId) }) },
      )
    ).json();
    gstExcId = gstDet.exceptions[0].id;

    const notFoundDet = await getAdminSettlementDetailRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements/999999", "GET", "tok-admin"),
      { params: Promise.resolve({ id: "999999" }) },
    );
    assert.equal(notFoundDet.status, 404);
  });

  await t.test("3. Exception resolution, recon recalculation, concurrent double-resolve protection & GSTR-2B updates", async () => {
    // 3a. GST evidence verification resolves GST exception and recalculates batch status -> ready_to_verify
    const gstFixRes = await postResolveExceptionRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/exceptions/${gstExcId}/resolve`, "POST", "tok-admin", {
        resolutionAction: "gst_evidence_verified",
        supplierGstin: "29AAHCR1234A1Z5",
        taxInvoiceNumber: "RZP-TAX-2026-09",
        taxInvoiceDate: "2026-12-06",
        reason: "Verified Razorpay interstate GST invoice",
      }),
      { params: Promise.resolve({ id: String(gstExcId) }) },
    );
    assert.equal(gstFixRes.status, 200);
    const gstFixedSetl = (await gstFixRes.json()).settlement;
    assert.equal(gstFixedSetl.status, "ready_to_verify");
    assert.equal(gstFixedSetl.exceptionCount, 0);
    assert.equal(gstFixedSetl.gstTaxMode, "provisional_igst_1523");
    assert.equal(gstFixedSetl.taxInvoiceNumber, "RZP-TAX-2026-09");

    // 3b. Manual match against a paid order of matching exact gross amount
    // order1 is 2 units (different amount) -> 409 manual_match_amount_mismatch
    const badManualMatch = await postResolveExceptionRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/exceptions/${manualExc1Id}/resolve`, "POST", "tok-admin", {
        resolutionAction: "matched_manually",
        orderId: order1.orderId,
        reason: "Attempt mismatched manual match",
      }),
      { params: Promise.resolve({ id: String(manualExc1Id) }) },
    );
    assert.equal(badManualMatch.status, 409);

    // 5990/4330 GL adjustment rejected cleanly on legacy / GL-deferred batch
    const glWriteoffBlocked = await postResolveExceptionRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/exceptions/${manualExc1Id}/resolve`, "POST", "tok-admin", {
        resolutionAction: "adjusted_to_4330",
        reason: "Should require GL mode",
      }),
      { params: Promise.resolve({ id: String(manualExc1Id) }) },
    );
    assert.equal(glWriteoffBlocked.status, 409);

    // Place & verify a 1-unit order matching apiSyncReconItems[0].amount cleanly
    const order3 = await placeAndVerifyOrder(1, "pay_adm_3_late");

    const goodManualMatch = await postResolveExceptionRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/exceptions/${manualExc1Id}/resolve`, "POST", "tok-admin", {
        resolutionAction: "matched_manually",
        orderId: order3.orderId,
        reason: "Matched missing webhook capture by UTR & reference",
      }),
      { params: Promise.resolve({ id: String(manualExc1Id) }) },
    );
    assert.equal(goodManualMatch.status, 200);
    const afterMatchSetl = (await goodManualMatch.json()).settlement;
    assert.equal(Number(afterMatchSetl.matchedGrossPaise), order3.totalPaise);
    assert.equal(afterMatchSetl.exceptionCount, 1);
    assert.equal(afterMatchSetl.status, "exceptions_open");

    // 3c. Concurrent double-resolve race on manualExc2Id: 1 wins (200), 2 reject (409)
    const [r1, r2, r3] = await Promise.all([
      postResolveExceptionRoute(
        authedReq(`https://urmed.test/api/admin/razorpay-settlements/exceptions/${manualExc2Id}/resolve`, "POST", "tok-admin", {
          resolutionAction: "dismissed_rejected",
          reason: "Race resolve attempt 1",
        }),
        { params: Promise.resolve({ id: String(manualExc2Id) }) },
      ),
      postResolveExceptionRoute(
        authedReq(`https://urmed.test/api/admin/razorpay-settlements/exceptions/${manualExc2Id}/resolve`, "POST", "tok-admin", {
          resolutionAction: "dismissed_rejected",
          reason: "Race resolve attempt 2",
        }),
        { params: Promise.resolve({ id: String(manualExc2Id) }) },
      ),
      postResolveExceptionRoute(
        authedReq(`https://urmed.test/api/admin/razorpay-settlements/exceptions/${manualExc2Id}/resolve`, "POST", "tok-admin", {
          resolutionAction: "dismissed_rejected",
          reason: "Race resolve attempt 3",
        }),
        { params: Promise.resolve({ id: String(manualExc2Id) }) },
      ),
    ]);
    const statuses = [r1.status, r2.status, r3.status].sort();
    assert.deepEqual(statuses, [200, 409, 409]);

    const finalManualSetl = await db.queryOne(
      `SELECT status, exception_count, matched_gross_paise FROM razorpay_settlements WHERE id = $1`,
      [manualBatchId],
    );
    assert.equal(finalManualSetl.status, "ready_to_verify");
    assert.equal(Number(finalManualSetl.exception_count), 0);
    assert.equal(Number(finalManualSetl.matched_gross_paise), order2.totalPaise);

    // 3d. GSTR-2B status updates & validation
    const badGstr = await patchAdminSettlementDetailRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/${gstBatchId}`, "PATCH", "tok-admin", {
        gstr2bStatus: "bogus_status",
      }),
      { params: Promise.resolve({ id: String(gstBatchId) }) },
    );
    assert.equal(badGstr.status, 400);

    const gstrOk = await patchAdminSettlementDetailRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/${gstBatchId}`, "PATCH", "tok-admin", {
        gstr2bStatus: "matched_gstr2b",
        taxInvoiceNumber: "RZP-TAX-2026-09-FINAL",
        reason: "Matched against GSTR-2B portal download",
      }),
      { params: Promise.resolve({ id: String(gstBatchId) }) },
    );
    assert.equal(gstrOk.status, 200);
    const gstrJson = await gstrOk.json();
    assert.equal(gstrJson.settlement.gstr2bStatus, "matched_gstr2b");
    assert.equal(gstrJson.settlement.taxInvoiceNumber, "RZP-TAX-2026-09-FINAL");
  });

  await t.test("4. Trigger immutability, rollback atomicity & GL-enabled fail-closed guards", async () => {
    // 4a. Audit failure rolls back GSTR-2B update atomically
    await db.execute(`
      CREATE OR REPLACE FUNCTION fn_test_abort_acc_audit()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'simulated_acc_audit_abort';
      END;
      $$;
      CREATE TRIGGER test_abort_acc_audit
      BEFORE INSERT ON accounting_audit_log
      FOR EACH ROW EXECUTE FUNCTION fn_test_abort_acc_audit();
    `);

    await assert.rejects(
      updateSettlementGstr2bStatus({
        db,
        actorProfileId: 1,
        settlementId: gstBatchId,
        gstr2bStatus: "mismatch_gstr2b",
        reason: "Should roll back cleanly",
      }),
    );

    await db.execute(`
      DROP TRIGGER IF EXISTS test_abort_acc_audit ON accounting_audit_log;
      DROP FUNCTION IF EXISTS fn_test_abort_acc_audit();
    `);

    const gstrPersisted = await db.queryOne(`SELECT gstr2b_status FROM razorpay_settlements WHERE id = $1`, [gstBatchId]);
    assert.equal(gstrPersisted.gstr2b_status, "matched_gstr2b");

    // 4b. Immutability trigger blocks finalized verified_legacy updates & DELETE on settlement tables
    await db.execute(
      `UPDATE razorpay_settlements
       SET status = 'verified_legacy',
           bank_statement_ref = 'HDFC-STMT-999',
           verification_date = '2026-12-06'::date,
           verified_by_profile_id = 1,
           verified_at = NOW()
       WHERE id = $1`,
      [gstBatchId],
    );

    await assert.rejects(
      db.execute(`UPDATE razorpay_settlements SET status = 'rejected', rejection_reason = 'tamper' WHERE id = $1`, [gstBatchId]),
      /razorpay_settlement_immutable_or_invalid/,
    );
    await assert.rejects(
      db.execute(`DELETE FROM razorpay_settlements WHERE id = $1`, [gstBatchId]),
      /razorpay_settlement_audit_immutable/,
    );

    // 4c. GL-enabled fail closed check on resolveRazorpaySettlementException
    const glOpenRes = await postAdminSettlementsRoute(
      authedReq("https://urmed.test/api/admin/razorpay-settlements", "POST", "tok-admin", {
        action: "manual_json",
        providerSettlementId: "setl_adm_for_gl_block",
        utr: "HDFCADMUTRGLBLK",
        settlementDate: "2026-12-06",
        grossCapturePaise: 5000,
        refundDeductionPaise: 0,
        feePaise: 100,
        feeTaxPaise: 18,
        supplierGstin: "29AAHCR1234A1Z5",
        items: [{ entityType: "payment", providerEntityId: "pay_gl_blk_missing", grossAmountPaise: 5000 }],
      }),
    );
    assert.equal(glOpenRes.status, 201);
    const glOpenSetlId = (await glOpenRes.json()).settlement.id;
    const glOpenExc = await db.queryOne(
      `SELECT id FROM razorpay_settlement_exceptions WHERE settlement_id = $1 LIMIT 1`,
      [glOpenSetlId],
    );

    await db.execute(
      `INSERT INTO accounting_cutover_configs (
         entity_scope, vendor_id, cutover_date, gl_enabled, approved_by_profile_id, approval_note, activated_at
       )
       VALUES ('platform', NULL, '2020-01-01'::date, TRUE, 1, 'PG-IMPL-18 GL fail-closed test', NOW())
       ON CONFLICT (entity_scope) WHERE entity_scope = 'platform'
       DO UPDATE SET gl_enabled = TRUE, cutover_date = '2020-01-01'::date, approved_by_profile_id = 1`,
    );

    await assert.rejects(
      resolveRazorpaySettlementException({
        db,
        actorProfileId: 1,
        exceptionId: glOpenExc.id,
        resolutionAction: "dismissed_rejected",
        reason: "Blocked when GL enabled on PG",
      }),
      (e) => e instanceof GlDomainError && e.status === 409 && e.code === "pg_gl_settlement_deferred",
    );

    await db.execute(
      `UPDATE accounting_cutover_configs SET gl_enabled = FALSE, cutover_date = NULL WHERE entity_scope = 'platform'`,
    );

    const journals = await db.queryOne(`SELECT COUNT(*) AS cnt FROM journal_entries`);
    assert.equal(Number(journals.cnt), 0);
  });
});
