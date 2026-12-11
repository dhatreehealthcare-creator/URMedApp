import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";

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

const { GET: getOrdersRoute, POST: postOrdersRoute } = await import(
  "../../app/api/orders/route.ts"
);
const { GET: getTrackingRoute, POST: postTrackingRoute } = await import(
  "../../app/api/orders/[id]/tracking/route.ts"
);
const { GET: getCustomerOrdersRoute } = await import(
  "../../app/api/customer/orders/route.ts"
);
const { GET: getCustomerOrderDetailRoute } = await import(
  "../../app/api/customer/orders/[id]/route.ts"
);
const { GET: getVendorOrdersRoute } = await import(
  "../../app/api/vendor/orders/route.ts"
);
const { GET: getVendorOrderDetailRoute } = await import(
  "../../app/api/vendor/orders/[id]/route.ts"
);
const { POST: postVendorManufacturers } = await import(
  "../../app/api/vendor/manufacturers/route.ts"
);
const { PATCH: patchAdminManufacturers } = await import(
  "../../app/api/admin/manufacturers/route.ts"
);
const { POST: postVendorProducts } = await import(
  "../../app/api/vendor/products/route.ts"
);
const { PATCH: patchAdminProducts } = await import(
  "../../app/api/admin/products/route.ts"
);

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.orders-pg-test.invalid";
const SUPABASE_ANON_KEY = "orders-pg-test-anon-key";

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
      "cf-ray": "ray-pg-impl-15",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function futureDate(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

test("PG-IMPL-15 Orders, Reservation Checkout, FEFO Concurrency, Cancellation & Retrieval on PostgreSQL 16", async (t) => {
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
    return prevFetch(input, init);
  };

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin One', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-cust-1', 'customer', 'Customer One', 'cust1@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-cust-2', 'customer', 'Customer Two', 'cust2@urmed.test', '9000000003', TRUE, TRUE, 'active'),
      (4, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-counter-1', 'vendor', 'Counter Staff', 'counter1@urmed.test', '9000000005', TRUE, TRUE, 'active'),
      (6, 'auth-owner-2', 'vendor', 'Owner Two', 'owner2@urmed.test', '9000000006', TRUE, TRUE, 'active');

    INSERT INTO notification_preferences (profile_id, category, in_app_enabled, email_enabled, sms_enabled)
    VALUES
      (2, 'transactional', TRUE, TRUE, FALSE),
      (3, 'transactional', TRUE, TRUE, FALSE);

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, phone, email,
      gst_number, home_delivery, registration_status, approval_status, compliance_status
    )
    VALUES
      (10, 4, 'Jubilee Hub Pharmacy', 'Owner One', '9000000004', 'owner1@urmed.test', '36ABCDE1234F1Z5', TRUE, 'submitted', 'approved', 'verified'),
      (11, 6, 'Hitech Second Pharmacy', 'Owner Two', '9000000006', 'owner2@urmed.test', '36FGHIJ5678K1Z2', TRUE, 'submitted', 'approved', 'verified');

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 5, 'inventory_manager', '["inventory.read","inventory.write"]'::jsonb, 'active');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified'),
      (11, 'DL-TG-101', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES
      (10, 4, 'Owner One Pharm', 'TS Pharmacy Council', 'REG-100', '2025-01-01', '2029-12-31', 'verified', TRUE),
      (11, 6, 'Owner Two Pharm', 'TS Pharmacy Council', 'REG-101', '2025-01-01', '2029-12-31', 'verified', TRUE);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES
      (10, 'Jubilee Hub', 'Road 36 Jubilee Hills', '17.431800', '78.407300', TRUE, TRUE, 5, 'published'),
      (11, 'Private Draft Hub', 'Secret Road', '17.440000', '78.380000', TRUE, TRUE, 5, 'draft');

    INSERT INTO customer_addresses (id, profile_id, label, address, latitude, longitude, is_default)
    VALUES
      (1, 2, 'Home', 'Plot 12 Jubilee Hills', '17.435000', '78.410000', TRUE),
      (2, 2, 'Far Office', 'Mumbai Distant Address', '19.076000', '72.877700', FALSE),
      (3, 3, 'Cust2 Home', 'Banjara Hills Road 12', '17.415000', '78.435000', TRUE);

    INSERT INTO categories (id, name, status)
    VALUES (1, 'Fever & Infection', 'active');

    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order)
    VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 1);
  `);

  await db.execute(`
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
    ["tok-counter1", "auth-counter-1", "counter1@urmed.test", "+919000000005"],
    ["tok-owner2", "auth-owner-2", "owner2@urmed.test", "+919000000006"],
  ]) {
    mockUsers.set(tok, {
      id,
      email,
      phone,
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
  }

  let otcProdId = 0;
  let rxProdId = 0;
  let invOtcEarlyId = 0;
  let invOtcLateId = 0;
  let invRxId = 0;
  let invVendor2Id = 0;
  let rxDocId = 0;
  let approvedRxId = 0;

  await t.test("0. Seed governed catalog, inventory batches & verified prescription", async () => {
    const mReq = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Orders Test Pharma",
      }),
    );
    const mApp = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: (await mReq.json()).request.id,
        action: "approve",
        reason: "Verified incorporated manufacturer",
      }),
    );
    const mfrId = (await mApp.json()).manufacturer.manufacturerId;

    const p1Sub = await postVendorProducts(
      authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", {
        genericName: "Paracetamol",
        tradeName: "Dolo Order PG",
        dosageFormId: 1,
        manufacturerId: mfrId,
        strengthValue: "650",
        strengthUnit: "mg",
        packType: "Strip",
        packSizeValue: "15",
        packSizeUnit: "tablet",
        dispensingUom: "tablet",
        prescriptionRequired: false,
        gstPercent: 12,
        hsnCode: "30049099",
        productInformation: "OTC order test medicine",
      }),
    );
    otcProdId = (await p1Sub.json()).product.id;
    assert.equal(
      (await patchAdminProducts(
        authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
          id: otcProdId,
          action: "approve",
          reason: "Approved OTC",
        }),
      )).status,
      200,
    );

    const p2Sub = await postVendorProducts(
      authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", {
        genericName: "Azithromycin",
        tradeName: "Azee Order PG",
        dosageFormId: 1,
        manufacturerId: mfrId,
        strengthValue: "500",
        strengthUnit: "mg",
        packType: "Strip",
        packSizeValue: "5",
        packSizeUnit: "tablet",
        dispensingUom: "tablet",
        prescriptionRequired: true,
        gstPercent: 12,
        hsnCode: "30042019",
        productInformation: "Rx order test medicine",
      }),
    );
    rxProdId = (await p2Sub.json()).product.id;
    assert.equal(
      (await patchAdminProducts(
        authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
          id: rxProdId,
          action: "approve",
          reason: "Approved Rx",
        }),
      )).status,
      200,
    );

    // Deliberately insert LATE expiry FIRST (smaller id) and EARLY expiry SECOND (larger id)
    // to prove FEFO picks earlier expiry while Tier A locks ascending id!
    const lateRow = await db.queryOne(
      `
        INSERT INTO pharmacy_inventory (
          vendor_id, product_id, batch_number, expiry_date,
          purchase_price_paise, sale_price_paise, quantity, free_quantity, gst_percent, reorder_level, quarantine_status, active
        )
        VALUES (10, $1, 'OTC-LATE', $2::date, 2000, 3500, 5, 1, 12, 2, 'available', TRUE)
        RETURNING id
      `,
      [otcProdId, futureDate(240)],
    );
    invOtcLateId = Number(lateRow.id);

    const earlyRow = await db.queryOne(
      `
        INSERT INTO pharmacy_inventory (
          vendor_id, product_id, batch_number, expiry_date,
          purchase_price_paise, sale_price_paise, quantity, free_quantity, gst_percent, reorder_level, quarantine_status, active
        )
        VALUES (10, $1, 'OTC-EARLY', $2::date, 2000, 3000, 3, 0, 12, 2, 'available', TRUE)
        RETURNING id
      `,
      [otcProdId, futureDate(90)],
    );
    invOtcEarlyId = Number(earlyRow.id);

    const rxInvRow = await db.queryOne(
      `
        INSERT INTO pharmacy_inventory (
          vendor_id, product_id, batch_number, expiry_date,
          purchase_price_paise, sale_price_paise, quantity, free_quantity, gst_percent, reorder_level, quarantine_status, active
        )
        VALUES (10, $1, 'RX-001', $2::date, 5000, 8000, 4, 0, 12, 1, 'available', TRUE)
        RETURNING id
      `,
      [rxProdId, futureDate(180)],
    );
    invRxId = Number(rxInvRow.id);

    const v2InvRow = await db.queryOne(
      `
        INSERT INTO pharmacy_inventory (
          vendor_id, product_id, batch_number, expiry_date,
          purchase_price_paise, sale_price_paise, quantity, free_quantity, gst_percent, reorder_level, quarantine_status, active
        )
        VALUES (11, $1, 'V2-OTC-001', $2::date, 2000, 3200, 5, 0, 12, 1, 'available', TRUE)
        RETURNING id
      `,
      [otcProdId, futureDate(180)],
    );
    invVendor2Id = Number(v2InvRow.id);

    const docRow = await db.queryOne(
      `
        INSERT INTO stored_documents (
          owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, status, malware_status
        )
        VALUES (2, 10, 'prescription', 'orders-pg-rx-1.pdf', 'rx1.pdf', 'application/pdf', 2048, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'active', 'content_validated')
        RETURNING id
      `,
    );
    rxDocId = Number(docRow.id);

    const rxRow = await db.queryOne(
      `
        INSERT INTO prescriptions (
          prescription_number, customer_profile_id, vendor_id, document_id,
          patient_name, patient_address, prescriber_name, prescriber_address,
          prescribed_on, status
        )
        VALUES ('RX-PG-001', 2, 10, $1, 'Customer One', 'Plot 12 Jubilee Hills', 'Dr Rao', 'Hyderabad', $2::date, 'approved')
        RETURNING id
      `,
      [rxDocId, futureDate(-2)],
    );
    approvedRxId = Number(rxRow.id);
  });

  await t.test("1. Customer authorization, address ownership, phone mismatch, multi-vendor rejection & serviceability", async () => {
    assert.equal(
      (await postOrdersRoute(authedReq("https://urmed.test/api/orders", "POST"))).status,
      401,
    );
    assert.equal(
      (await postOrdersRoute(authedReq("https://urmed.test/api/orders", "POST", "tok-owner1", {
        items: [{ inventoryId: invOtcEarlyId, quantity: 1 }],
        customerAddressId: 1,
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }))).status,
      403,
    );

    // Cross-customer address denied with 404
    const crossAddr = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invOtcEarlyId, quantity: 1 }],
        customerAddressId: 3,
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(crossAddr.status, 404);

    // Phone mismatch rejected
    const phoneMismatch = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invOtcEarlyId, quantity: 1 }],
        customerAddressId: 1,
        customerPhone: "9999999999",
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(phoneMismatch.status, 409);

    // Mixed pharmacy cart rejected
    const mixedPharmacy = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [
          { inventoryId: invOtcEarlyId, quantity: 1 },
          { inventoryId: invVendor2Id, quantity: 1 },
        ],
        customerAddressId: 1,
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(mixedPharmacy.status, 400);

    // Unpublished vendor location blocks delivery/pickup serviceability
    const draftVendor = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invVendor2Id, quantity: 1 }],
        customerAddressId: 1,
        paymentMethod: "online",
        deliveryMethod: "urmed",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(draftVendor.status, 409);

    // Out-of-radius delivery address rejected
    const farAddress = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invOtcEarlyId, quantity: 1 }],
        customerAddressId: 2,
        paymentMethod: "online",
        deliveryMethod: "urmed",
        placeOfSupplyStateCode: "27",
      }),
    );
    assert.equal(farAddress.status, 409);

    // Insufficient stock rejected with zero DB side effects
    const insufficient = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invOtcEarlyId, quantity: 20 }],
        customerAddressId: 1,
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(insufficient.status, 409);
  });

  let onlineOrderId = 0;

  await t.test("2. Online reservation checkout (FEFO across batches, GST, outbox, audit) and retrieval across all endpoints", async () => {
    // Request 5 OTC units via urmed delivery (allocates 3 @ 3000 from OTC-EARLY + 2 @ 3500 from OTC-LATE)
    const placeRes = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invOtcEarlyId, quantity: 5 }],
        customerAddressId: 1,
        paymentMethod: "online",
        deliveryMethod: "urmed",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(placeRes.status, 201);
    const placeJson = await placeRes.json();
    onlineOrderId = placeJson.order.id;
    assert.equal(placeJson.order.subtotalPaise, 3 * 3000 + 2 * 3500); // 16000
    assert.equal(placeJson.order.taxPaise, Math.round(9000 * 12 / 100) + Math.round(7000 * 12 / 100)); // 1080 + 840 = 1920
    assert.equal(placeJson.order.deliveryFeePaise, 3900);
    assert.equal(placeJson.order.totalPaise, 16000 + 1920 + 3900);
    assert.ok(placeJson.order.reservationExpiresAt);

    // Trigger incremented reserved_quantity accurately (3 on early, 2 on late)
    const earlyBatch = await db.queryOne(`SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1`, [invOtcEarlyId]);
    const lateBatch = await db.queryOne(`SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1`, [invOtcLateId]);
    assert.equal(Number(earlyBatch.reserved_quantity), 3);
    assert.equal(Number(lateBatch.reserved_quantity), 2);

    // Transactional email outbox queued
    const outboxRow = await db.queryOne(
      `SELECT event_type, status, dedupe_key FROM transactional_email_outbox WHERE dedupe_key = $1`,
      [`order_placed:${placeJson.order.orderNumber}`],
    );
    assert.equal(outboxRow?.event_type, "order_placed");
    assert.equal(outboxRow?.status, "queued");

    // Retrieval endpoints + tenant isolation
    const listCust1 = await getOrdersRoute(authedReq("https://urmed.test/api/orders", "GET", "tok-cust1"));
    assert.equal(listCust1.status, 200);
    assert.equal((await listCust1.json()).orders.length, 1);

    const histCust1 = await getCustomerOrdersRoute(
      authedReq("https://urmed.test/api/customer/orders?status=awaiting_payment", "GET", "tok-cust1"),
    );
    assert.equal(histCust1.status, 200);
    const histJson = await histCust1.json();
    assert.equal(histJson.orders.length, 1);
    assert.equal(histJson.orders[0].canCancel, true);

    const detailCust1 = await getCustomerOrderDetailRoute(
      authedReq(`https://urmed.test/api/customer/orders/${onlineOrderId}`, "GET", "tok-cust1"),
      { params: Promise.resolve({ id: String(onlineOrderId) }) },
    );
    assert.equal(detailCust1.status, 200);
    const detailCustJson = await detailCust1.json();
    assert.equal(detailCustJson.order.items.length, 2);

    // Cross-customer detail -> 404
    const detailCust2 = await getCustomerOrderDetailRoute(
      authedReq(`https://urmed.test/api/customer/orders/${onlineOrderId}`, "GET", "tok-cust2"),
      { params: Promise.resolve({ id: String(onlineOrderId) }) },
    );
    assert.equal(detailCust2.status, 404);

    // Inventory manager lacks sale.write -> 403 on GET /api/orders & GET /api/vendor/orders
    assert.equal(
      (await getOrdersRoute(authedReq("https://urmed.test/api/orders", "GET", "tok-counter1"))).status,
      403,
    );
    assert.equal(
      (await getVendorOrdersRoute(authedReq("https://urmed.test/api/vendor/orders", "GET", "tok-counter1"))).status,
      403,
    );

    // Vendor 1 sees order in queue & detail; Vendor 2 gets 404
    const vendorQueue = await getVendorOrdersRoute(
      authedReq(`https://urmed.test/api/vendor/orders?q=${encodeURIComponent(placeJson.order.orderNumber)}`, "GET", "tok-owner1"),
    );
    assert.equal(vendorQueue.status, 200);
    assert.equal((await vendorQueue.json()).orders.length, 1);

    const vendorDetail = await getVendorOrderDetailRoute(
      authedReq(`https://urmed.test/api/vendor/orders/${onlineOrderId}`, "GET", "tok-owner1"),
      { params: Promise.resolve({ id: String(onlineOrderId) }) },
    );
    assert.equal(vendorDetail.status, 200);
    assert.equal(
      (await getVendorOrderDetailRoute(
        authedReq(`https://urmed.test/api/vendor/orders/${onlineOrderId}`, "GET", "tok-owner2"),
        { params: Promise.resolve({ id: String(onlineOrderId) }) },
      )).status,
      404,
    );

    // Tracking GET
    const trackGet = await getTrackingRoute(
      authedReq(`https://urmed.test/api/orders/${onlineOrderId}/tracking`, "GET", "tok-cust1"),
      { params: Promise.resolve({ id: String(onlineOrderId) }) },
    );
    assert.equal(trackGet.status, 200);
    assert.equal((await trackGet.json()).events.length, 1);
  });

  await t.test("3. Concurrent checkout race prevents overselling and blocks concurrent prescription reuse", async () => {
    // Remaining available on invOtcLateId is 3 (5 qty - 2 reserved). Two customers simultaneously request 2 each!
    const [race1, race2] = await Promise.all([
      postOrdersRoute(
        authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
          items: [{ inventoryId: invOtcLateId, quantity: 2 }],
          customerAddressId: 1,
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
        }),
      ),
      postOrdersRoute(
        authedReq("https://urmed.test/api/orders", "POST", "tok-cust2", {
          items: [{ inventoryId: invOtcLateId, quantity: 2 }],
          customerAddressId: 3,
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
        }),
      ),
    ]);
    assert.deepEqual([race1.status, race2.status].sort((a, b) => a - b), [201, 409]);

    const lateAfterRace = await db.queryOne(
      `SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = $1`,
      [invOtcLateId],
    );
    assert.equal(Number(lateAfterRace.reserved_quantity), 4); // 2 + 2 <= 5 (never oversold!)

    // Concurrent identical approved prescription checkout: one wins (201), second fails cleanly (409)
    const [rxA, rxB] = await Promise.all([
      postOrdersRoute(
        authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
          items: [{ inventoryId: invRxId, quantity: 1 }],
          customerAddressId: 1,
          prescriptionId: approvedRxId,
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
        }),
      ),
      postOrdersRoute(
        authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
          items: [{ inventoryId: invRxId, quantity: 1 }],
          customerAddressId: 1,
          prescriptionId: approvedRxId,
          paymentMethod: "online",
          deliveryMethod: "pickup",
          placeOfSupplyStateCode: "36",
        }),
      ),
    ]);
    assert.deepEqual([rxA.status, rxB.status].sort((a, b) => a - b), [201, 409]);

    const rxOrdersCount = await db.queryOne(
      `SELECT COUNT(*)::bigint AS count FROM orders WHERE prescription_id = $1`,
      [approvedRxId],
    );
    assert.equal(Number(rxOrdersCount.count), 1);
  });

  await t.test("4. Customer cancellation releases reservations, COD cancel restores stock, delivered fails closed, & cancellation is idempotent", async () => {
    // Customer cancels onlineOrderId (frees 3 from early batch + 2 from late batch!)
    const cancelRes = await postTrackingRoute(
      authedReq(`https://urmed.test/api/orders/${onlineOrderId}/tracking`, "POST", "tok-cust1", {
        status: "cancelled",
        note: "Customer changed mind before paying",
      }),
      { params: Promise.resolve({ id: String(onlineOrderId) }) },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).updated, true);

    const earlyAfterCancel = await db.queryOne(`SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1`, [invOtcEarlyId]);
    assert.equal(Number(earlyAfterCancel.reserved_quantity), 0);

    // Repeating same cancellation returns idempotent unchanged: true
    const repeatCancel = await postTrackingRoute(
      authedReq(`https://urmed.test/api/orders/${onlineOrderId}/tracking`, "POST", "tok-cust1", {
        status: "cancelled",
        note: "Customer changed mind before paying",
      }),
      { params: Promise.resolve({ id: String(onlineOrderId) }) },
    );
    assert.equal(repeatCancel.status, 200);
    assert.equal((await repeatCancel.json()).unchanged, true);

    // Place a COD order on invRxId (has 3 available: 4 - 1 reserved), verify deduction, then cancel & verify restore
    const codPlace = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invOtcEarlyId, quantity: 2 }],
        customerAddressId: 1,
        paymentMethod: "cod",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(codPlace.status, 201);
    const codOrderId = (await codPlace.json()).order.id;

    const earlyAfterCodPlace = await db.queryOne(`SELECT quantity FROM pharmacy_inventory WHERE id = $1`, [invOtcEarlyId]);
    assert.equal(Number(earlyAfterCodPlace.quantity), 1);

    // Delivered transition on PostgreSQL must fail closed (out of PG-IMPL-15 scope: COD/GL/invoice)
    const deliveredBlocked = await postTrackingRoute(
      authedReq(`https://urmed.test/api/orders/${codOrderId}/tracking`, "POST", "tok-owner1", {
        status: "delivered",
      }),
      { params: Promise.resolve({ id: String(codOrderId) }) },
    );
    assert.equal(deliveredBlocked.status, 409);

    // Customer cancels COD order -> stock_ledger order_cancel_restore + quantity restored to 3
    const codCancel = await postTrackingRoute(
      authedReq(`https://urmed.test/api/orders/${codOrderId}/tracking`, "POST", "tok-cust1", {
        status: "cancelled",
        note: "Customer no longer needs COD delivery",
      }),
      { params: Promise.resolve({ id: String(codOrderId) }) },
    );
    assert.equal(codCancel.status, 200);

    const earlyAfterCodCancel = await db.queryOne(`SELECT quantity FROM pharmacy_inventory WHERE id = $1`, [invOtcEarlyId]);
    assert.equal(Number(earlyAfterCodCancel.quantity), 3);

    const restoreLedger = await db.queryOne(
      `SELECT movement_type, quantity_delta, balance_after FROM stock_ledger WHERE reference_type = 'order' AND reference_id = $1 AND movement_type = 'order_cancel_restore'`,
      [codOrderId],
    );
    assert.equal(Number(restoreLedger?.quantity_delta), 2);
    assert.equal(Number(restoreLedger?.balance_after), 3);
  });

  await t.test("5. Audit failure rolls back checkout atomically with unbroken per-vendor hash chain", async () => {
    await db.execute(`
      CREATE OR REPLACE FUNCTION fn_test_abort_order_audit()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'order.placed' THEN
          RAISE EXCEPTION 'simulated_audit_failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_abort_order_audit
      BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION fn_test_abort_order_audit();
    `);

    const beforeCounts = await db.queryOne(
      `
        SELECT
          (SELECT COUNT(*) FROM orders) AS orders,
          (SELECT COUNT(*) FROM order_items) AS items,
          (SELECT COUNT(*) FROM inventory_reservations) AS reservations,
          (SELECT COUNT(*) FROM transactional_email_outbox) AS emails,
          (SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1) AS reserved_qty
      `,
      [invOtcEarlyId],
    );

    const abortedRes = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust1", {
        items: [{ inventoryId: invOtcEarlyId, quantity: 1 }],
        customerAddressId: 1,
        paymentMethod: "online",
        deliveryMethod: "pickup",
        placeOfSupplyStateCode: "36",
      }),
    );
    assert.equal(abortedRes.status, 500);

    const afterCounts = await db.queryOne(
      `
        SELECT
          (SELECT COUNT(*) FROM orders) AS orders,
          (SELECT COUNT(*) FROM order_items) AS items,
          (SELECT COUNT(*) FROM inventory_reservations) AS reservations,
          (SELECT COUNT(*) FROM transactional_email_outbox) AS emails,
          (SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1) AS reserved_qty
      `,
      [invOtcEarlyId],
    );
    assert.deepEqual(afterCounts, beforeCounts);

    await db.execute(`
      DROP TRIGGER IF EXISTS test_abort_order_audit ON audit_events;
      DROP FUNCTION IF EXISTS fn_test_abort_order_audit();
    `);

    const eventsRes = await db.query(
      `SELECT id, vendor_id, previous_event_hash, event_hash FROM audit_events ORDER BY id ASC`,
    );
    assert.ok(eventsRes.rows.length >= 4);
    const lastHashByVendor = new Map();
    for (const evt of eventsRes.rows) {
      const chainKey = evt.vendor_id ?? "platform";
      assert.equal(evt.previous_event_hash, lastHashByVendor.get(chainKey) ?? "");
      assert.match(evt.event_hash, /^[0-9a-f]{64}$/);
      lastHashByVendor.set(chainKey, evt.event_hash);
    }
  });
});
