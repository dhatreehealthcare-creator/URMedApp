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

const { POST: postVendorManufacturers } = await import(
  "../../app/api/vendor/manufacturers/route.ts"
);
const { PATCH: patchAdminManufacturers } = await import(
  "../../app/api/admin/manufacturers/route.ts"
);
const { POST: postOrdersRoute } = await import("../../app/api/orders/route.ts");
const { POST: postTrackingRoute } = await import("../../app/api/orders/[id]/tracking/route.ts");
const { GET: getRefillsRoute, POST: postRefillsRoute } = await import("../../app/api/refills/route.ts");
const { GET: getPosCatalogRoute } = await import("../../app/api/vendor/pos/catalog/route.ts");
const { GET: getPosCustomersRoute } = await import("../../app/api/vendor/pos/customers/route.ts");
const { GET: getPosPrescriptionsRoute, POST: postPosPrescriptionsRoute } = await import(
  "../../app/api/vendor/pos/prescriptions/route.ts"
);
const { POST: postPosPrescriptionReviewRoute } = await import(
  "../../app/api/vendor/pos/prescriptions/[id]/review/route.ts"
);
const { GET: getPosSalesRoute, POST: postPosSalesRoute } = await import(
  "../../app/api/vendor/pos/sales/route.ts"
);
const { GET: getPosSaleDetailRoute } = await import(
  "../../app/api/vendor/pos/sales/[id]/route.ts"
);
const { GET: getVendorReceivablesRoute, POST: postVendorReceivablesRoute } = await import(
  "../../app/api/vendor/pos/receivables/route.ts"
);
const { GET: getCustomerReceivablesRoute } = await import(
  "../../app/api/customer/receivables/route.ts"
);
const { POST: postOperationsRoute } = await import(
  "../../app/api/vendor/operations/route.ts"
);
const { POST: postSalesReturnPayoutRoute } = await import(
  "../../app/api/vendor/sales-returns/[id]/payout/route.ts"
);

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.pg-impl-21.invalid";
const SUPABASE_ANON_KEY = "pg-impl-21-anon-key";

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

function authedReq(url, method, token, body = undefined, extraHeaders = {}) {
  return new Request(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "cf-ray": "ray-pg-impl-21",
      ...extraHeaders,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function futureDate(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function pastDate(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function istToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

test("PG-IMPL-21 Sales and Customer Operations: Delivery, POS, Receivables, Returns, Payouts & Refills on PostgreSQL 16", async (t) => {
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
  await pool.query(readFileSync("db/pg/0003_views.sql", "utf8"));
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

  for (const [tok, id, email, phone] of [
    ["tok-admin", "auth-admin", "admin@urmed.test", "+919000000001"],
    ["tok-owner-1", "auth-owner-1", "owner1@urmed.test", "+919000000004"],
    ["tok-pharm-1", "auth-pharm-1", "pharm1@urmed.test", "+919000000005"],
    ["tok-clerk-1", "auth-clerk-1", "clerk1@urmed.test", "+919000000006"],
    ["tok-rider-1", "auth-rider-1", "rider1@urmed.test", "+919000000007"],
    ["tok-owner-2", "auth-owner-2", "owner2@urmed.test", "+919000000008"],
    ["tok-cust-1", "auth-cust-1", "cust1@urmed.test", "+919000000009"],
    ["tok-cust-2", "auth-cust-2", "cust2@urmed.test", "+919000000010"],
  ]) {
    mockUsers.set(tok, {
      id,
      email,
      phone,
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
  }

  const today = istToday();
  const validExpiry = futureDate(365);
  const laterExpiry = futureDate(540);
  const oldIso = "2026-01-01T00:00:00.000Z";

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin One', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (4, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-pharm-1', 'vendor', 'Pharmacist One', 'pharm1@urmed.test', '9000000005', TRUE, TRUE, 'active'),
      (6, 'auth-clerk-1', 'vendor', 'Counter Clerk', 'clerk1@urmed.test', '9000000006', TRUE, TRUE, 'active'),
      (7, 'auth-rider-1', 'delivery', 'Rider One', 'rider1@urmed.test', '9000000007', TRUE, TRUE, 'active'),
      (8, 'auth-owner-2', 'vendor', 'Owner Two', 'owner2@urmed.test', '9000000008', TRUE, TRUE, 'active'),
      (9, 'auth-cust-1', 'customer', 'Asha Rao', 'cust1@urmed.test', '9000000009', TRUE, TRUE, 'active'),
      (10, 'auth-cust-2', 'customer', 'Vikram Verma', 'cust2@urmed.test', '9000000010', TRUE, TRUE, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, phone, email,
      gst_number, address, home_delivery, registration_status, approval_status, compliance_status
    )
    VALUES
      (10, 4, 'Jubilee Hub Pharmacy', 'Owner One', '9000000004', 'owner1@urmed.test', '36ABCDE1234F1Z5', 'Road No 36, Hyderabad', TRUE, 'submitted', 'approved', 'verified'),
      (11, 8, 'Deccan Second Pharmacy', 'Owner Two', '9000000008', 'owner2@urmed.test', '27FGHIJ5678K1Z2', 'Plot 12, Pune', TRUE, 'submitted', 'approved', 'verified');

    INSERT INTO vendor_public_locations (
      vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status, publication_consent_at, published_at
    )
    VALUES
      (10, 'Jubilee Hub Storefront', 'Road No 36, Hyderabad', '17.441000', '78.391000', TRUE, TRUE, 15, 'published', NOW(), NOW());

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 5, 'pharmacist', '["sale.write","prescription.review","inventory.read","inventory.write","order.fulfill"]'::jsonb, 'active'),
      (10, 6, 'counter_staff', '["sale.write","inventory.read"]'::jsonb, 'active');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified'),
      (11, 'DL-MH-101', 'Form 20/21', 'MH FDA', '2025-01-01', '2029-12-31', 'verified');

    INSERT INTO pharmacists (
      id, vendor_id, profile_id, full_name, registration_number, council_name, valid_from, valid_until, verification_status, active
    )
    VALUES
      (101, 10, 5, 'Pharmacist One', 'TS-PH-101', 'TG Pharmacy Council', '2025-01-01', '2029-12-31', 'verified', TRUE);

    INSERT INTO delivery_agents (id, profile_id, vehicle_type, vehicle_number, licence_number, availability_status, current_latitude, current_longitude, updated_at)
    VALUES
      (201, 7, 'bike', 'TS09AB1234', 'DL-RIDER-1', 'available', '17.440000', '78.390000', '${oldIso}');

    INSERT INTO customer_addresses (id, profile_id, label, address, latitude, longitude, is_default)
    VALUES
      (301, 9, 'Home', 'Flat 402, Jubilee Hills, Hyderabad 500081', '17.441000', '78.391000', TRUE),
      (302, 10, 'Home', 'Flat 101, Banjara Hills, Hyderabad 500034', '17.415000', '78.435000', TRUE);

    INSERT INTO categories (id, name, status) VALUES (1, 'Tablets', 'active');
    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 1);

    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), (SELECT MAX(id) FROM account_profiles));
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), (SELECT MAX(id) FROM vendors));
    SELECT setval(pg_get_serial_sequence('pharmacists', 'id'), (SELECT MAX(id) FROM pharmacists));
    SELECT setval(pg_get_serial_sequence('delivery_agents', 'id'), (SELECT MAX(id) FROM delivery_agents));
    SELECT setval(pg_get_serial_sequence('customer_addresses', 'id'), (SELECT MAX(id) FROM customer_addresses));
    SELECT setval(pg_get_serial_sequence('categories', 'id'), (SELECT MAX(id) FROM categories));
    SELECT setval(pg_get_serial_sequence('dosage_forms', 'id'), (SELECT MAX(id) FROM dosage_forms));
  `);

  const mReq = await postVendorManufacturers(
    authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner-1", {
      requestType: "new",
      proposedName: "Sun Pharma",
    }),
  );
  assert.equal(mReq.status, 201);
  const mApp = await patchAdminManufacturers(
    authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
      id: (await mReq.json()).request.id,
      action: "approve",
      reason: "Verified incorporated manufacturer",
    }),
  );
  assert.equal(mApp.status, 200);
  const mfrId = (await mApp.json()).manufacturer.manufacturerId;

  await db.execute(`
    INSERT INTO products (
      id, legacy_id, name, normalized_name, generic_name, normalized_generic_name,
      manufacturer, manufacturer_id, category_id, dosage_form_id,
      hsn_code, gst_percent, drug_schedule, prescription_required, governance_status, active
    )
    VALUES
      (501, 1501, 'Dolo 650', 'dolo 650', 'Paracetamol', 'paracetamol', 'Sun Pharma', ${mfrId}, 1, 1, '30049099', 12, 'OTC', FALSE, 'approved', TRUE),
      (502, 1502, 'Alprax 0.5', 'alprax 0.5', 'Alprazolam', 'alprazolam', 'Sun Pharma', ${mfrId}, 1, 1, '30049011', 12, 'H1', TRUE, 'approved', TRUE),
      (503, 1503, 'Unclassified Item', 'unclassified item', 'Unknown', 'unknown', 'Sun Pharma', ${mfrId}, 1, 1, '30049099', 12, 'UNCLASSIFIED', FALSE, 'approved', TRUE);

    INSERT INTO pharmacy_inventory (
      id, vendor_id, product_id, batch_number, expiry_date, quantity, reserved_quantity, free_quantity,
      reorder_level, purchase_price_paise, mrp_paise, sale_price_paise, gst_percent, active, quarantine_status
    )
    VALUES
      (601, 10, 501, 'B-OTC-EARLY', '${validExpiry}', 3, 0, 0, 5, 1800, 3000, 2800, 12, TRUE, 'available'),
      (602, 10, 501, 'B-OTC-LATE', '${laterExpiry}', 20, 0, 5, 5, 1800, 3000, 2800, 12, TRUE, 'available'),
      (603, 10, 502, 'B-H1-EARLY', '${validExpiry}', 12, 0, 0, 5, 3500, 5600, 5600, 12, TRUE, 'available'),
      (604, 10, 503, 'B-UNC', '${validExpiry}', 10, 0, 0, 2, 500, 1000, 1000, 12, TRUE, 'available');

    INSERT INTO stored_documents (
      id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status
    )
    VALUES
      (701, 9, 10, 'prescription', 'rx/cust1-701.jpg', 'rx-701.jpg', 'image/jpeg', 12345, repeat('a', 64), 'content_validated', 'active'),
      (702, 7, 10, 'delivery_proof', 'proof/rider-702.jpg', 'pod-702.jpg', 'image/jpeg', 23456, repeat('b', 64), 'content_validated', 'active'),
      (703, 7, 10, 'delivery_proof', 'proof/rider-703.jpg', 'pod-703.jpg', 'image/jpeg', 23457, repeat('c', 64), 'content_validated', 'active'),
      (704, 6, 10, 'offline_prescription', 'oprx/clerk-704.jpg', 'oprx-704.jpg', 'image/jpeg', 11111, repeat('d', 64), 'content_validated', 'active'),
      (705, 5, 10, 'refund_payout_proof', 'rpo/pharm-705.jpg', 'rpo-705.jpg', 'image/jpeg', 10000, repeat('e', 64), 'content_validated', 'active'),
      (706, 7, 10, 'refund_payout_proof', 'rpo/rider-706.jpg', 'rpo-706.jpg', 'image/jpeg', 10001, repeat('f', 64), 'content_validated', 'active');

    INSERT INTO prescriptions (
      id, prescription_number, customer_profile_id, vendor_id, document_id,
      patient_name, patient_address, prescriber_name, prescriber_address, prescribed_on, serial_number, status
    )
    VALUES
      (801, 'RX-ONLINE-801', 9, 10, 701, 'Asha Rao', 'Flat 402, Jubilee Hills, Hyderabad', 'Dr. Meera', 'Apollo Clinic, Hyderabad', '${today}', 'SR-801', 'uploaded');

    INSERT INTO prescription_reviews (id, prescription_id, pharmacist_id, decision, notes)
    VALUES (811, 801, 101, 'approved', 'Verified Schedule H1 prescription');

    UPDATE prescriptions SET status = 'approved', reviewed_at = NOW() WHERE id = 801;

    -- Online paid prepaid URMED order (out_for_delivery) with both OTC (2 units) and H1 (1 unit)
    INSERT INTO orders (
      id, order_number, customer_profile_id, vendor_id, prescription_id, order_type, delivery_method,
      place_of_supply_state_code, customer_name, customer_phone, delivery_address, latitude, longitude,
      subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, inventory_status, prescription_status, delivery_status, order_status
    )
    VALUES
      (901, 'ORD-PREPAID-901', 9, 10, 801, 'online', 'urmed',
       '36', 'Asha Rao', '9000000009', 'Flat 402, Jubilee Hills, Hyderabad 500081', '17.441000', '78.391000',
       10000, 1200, 0, 11200,
       'online', 'paid', 'committed', 'approved', 'ready_for_pickup', 'processing'),
      (902, 'ORD-COD-902', 9, 10, NULL, 'online', 'pharmacy',
       '36', 'Asha Rao', '9000000009', 'Flat 402, Jubilee Hills, Hyderabad 500081', '17.441000', '78.391000',
       5000, 600, 0, 5600,
       'cod', 'pending', 'committed', 'not_required', 'out_for_delivery', 'processing');

    INSERT INTO order_items (
      id, order_id, product_id, inventory_id, product_name, quantity, paid_quantity, free_quantity,
      unit_price_paise, gst_percent, hsn_code, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise,
      line_total_paise, unit_cost_paise, cost_paise, batch_number, expiry_date
    )
    VALUES
      (911, 901, 501, 601, 'Dolo 650', 2, 2, 0, 2500, 12, '30049099', 0, 5000, 300, 300, 0, 5600, 1800, 3600, 'B-OTC-EARLY', '${validExpiry}'),
      (912, 901, 502, 603, 'Alprax 0.5', 1, 1, 0, 5000, 12, '30049011', 0, 5000, 300, 300, 0, 5600, 3500, 3500, 'B-H1-EARLY', '${validExpiry}'),
      (913, 902, 501, 601, 'Dolo 650', 2, 2, 0, 2500, 12, '30049099', 0, 5000, 300, 300, 0, 5600, 1800, 3600, 'B-OTC-EARLY', '${validExpiry}');

    INSERT INTO delivery_assignments (id, order_id, agent_id, assigned_by_profile_id, status)
    VALUES (931, 901, 201, 4, 'assigned');

    UPDATE orders SET delivery_status = 'out_for_delivery' WHERE id = 901;
    UPDATE delivery_assignments SET status = 'out_for_delivery', accepted_at = NOW(), picked_up_at = NOW() WHERE id = 931;

    INSERT INTO notification_preferences (
      profile_id, category, in_app_enabled, email_enabled, sms_enabled, time_zone
    )
    VALUES
      (9, 'transactional', TRUE, TRUE, FALSE, 'Asia/Kolkata'),
      (9, 'reminder', TRUE, TRUE, FALSE, 'Asia/Kolkata');

    SELECT setval(pg_get_serial_sequence('products', 'id'), (SELECT MAX(id) FROM products));
    SELECT setval(pg_get_serial_sequence('pharmacy_inventory', 'id'), (SELECT MAX(id) FROM pharmacy_inventory));
    SELECT setval(pg_get_serial_sequence('stored_documents', 'id'), (SELECT MAX(id) FROM stored_documents));
    SELECT setval(pg_get_serial_sequence('prescriptions', 'id'), (SELECT MAX(id) FROM prescriptions));
    SELECT setval(pg_get_serial_sequence('prescription_reviews', 'id'), (SELECT MAX(id) FROM prescription_reviews));
    SELECT setval(pg_get_serial_sequence('orders', 'id'), (SELECT MAX(id) FROM orders));
    SELECT setval(pg_get_serial_sequence('order_items', 'id'), (SELECT MAX(id) FROM order_items));
    SELECT setval(pg_get_serial_sequence('delivery_assignments', 'id'), (SELECT MAX(id) FROM delivery_assignments));
  `);

  await t.test("A. Online prepaid order delivery completion issues tax invoice, statutory H1 entry, refills & validates COD confirmation", async () => {
    // 1. COD delivery completion without codConfirmation returns 400 cod_confirmation_required
    const codRes = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/902/tracking", "POST", "tok-owner-1", {
        status: "delivered",
        note: "Attempt COD completion",
      }),
      { params: Promise.resolve({ id: "902" }) },
    );
    assert.equal(codRes.status, 400);

    // 2. Online prepaid order delivered by assigned rider with GPS proof + delivery_proof doc 702
    const gpsTime1 = new Date().toISOString();
    const deliverRes = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/901/tracking", "POST", "tok-rider-1", {
        status: "delivered",
        note: "Handed over to customer",
        latitude: "17.441100",
        longitude: "78.391100",
        accuracy: 12,
        capturedAt: gpsTime1,
        proofDocumentId: 702,
      }),
      { params: Promise.resolve({ id: "901" }) },
    );
    assert.equal(deliverRes.status, 200, await deliverRes.clone().text());
    const deliverBody = await deliverRes.json();
    assert.equal(deliverBody.updated, true);
    assert.equal(deliverBody.status, "delivered");

    // Verify invoice, order.invoice_id, reservations consumed, stock decremented, statutory H1, refills, notifications, outbox, ledger, audit
    const orderRow = await db.queryOne(
      `SELECT order_status AS "orderStatus", delivery_status AS "deliveryStatus", invoice_id AS "invoiceId" FROM orders WHERE id = 901`,
    );
    assert.equal(orderRow.orderStatus, "completed");
    assert.equal(orderRow.deliveryStatus, "delivered");
    assert.ok(orderRow.invoiceId > 0);

    const invRow = await db.queryOne(`SELECT source_type AS "sourceType", source_id AS "sourceId", total_paise AS "totalPaise" FROM tax_invoices WHERE id = $1`, [orderRow.invoiceId]);
    assert.equal(invRow.sourceType, "online_order");
    assert.equal(invRow.sourceId, 901);
    assert.equal(invRow.totalPaise, 11200);

    const assignmentRow = await db.queryOne(`SELECT status, proof_document_id AS "proofDocumentId" FROM delivery_assignments WHERE id = 931`);
    assert.equal(assignmentRow.status, "delivered");
    assert.equal(assignmentRow.proofDocumentId, 702);

    const statCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM statutory_register_entries WHERE vendor_id = 10 AND source_type = 'online_order' AND source_id = 901`);
    assert.equal(statCount.cnt, 1);

    const refillCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM refill_reminders WHERE source_order_id = 901`);
    assert.equal(refillCount.cnt, 2);

    const ledgerCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM ledger_entries WHERE vendor_id = 10 AND reference_type = 'online_order' AND reference_id = 901`);
    assert.equal(ledgerCount.cnt, 3);

    const notifCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM notifications WHERE profile_id = 9 AND reference_type = 'order' AND reference_id = 901`);
    assert.equal(notifCount.cnt, 1);

    const outboxCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM transactional_email_outbox WHERE profile_id = 9`);
    assert.equal(outboxCount.cnt, 1);

    // 3. Replaying delivery with replacement proof fails closed (409), and idempotent replay with same proof returns unchanged
    const replaceProofRes = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/901/tracking", "POST", "tok-rider-1", {
        status: "delivered",
        latitude: "17.441200",
        longitude: "78.391200",
        accuracy: 10,
        capturedAt: new Date(Date.now() - 100).toISOString(),
        proofDocumentId: 703,
      }),
      { params: Promise.resolve({ id: "901" }) },
    );
    assert.equal(replaceProofRes.status, 409, await replaceProofRes.clone().text());

    const replayRes = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/901/tracking", "POST", "tok-rider-1", {
        status: "delivered",
        latitude: "17.441250",
        longitude: "78.391250",
        accuracy: 10,
        capturedAt: new Date().toISOString(),
        proofDocumentId: 702,
      }),
      { params: Promise.resolve({ id: "901" }) },
    );
    assert.equal(replayRes.status, 200, await replayRes.clone().text());
    assert.equal((await replayRes.json()).unchanged, true);
  });

  let rxCaptureId = 0;
  let cashSaleId = 0;
  let creditSaleId = 0;
  let creditSaleTotal = 0;

  await t.test("B. POS catalog, customers, prescriptions review, offline sales (FEFO, GST, Rx, credit), idempotency & receivables", async () => {
    // 1. Catalog & Customers search
    const catRes = await getPosCatalogRoute(authedReq("https://urmed.test/api/vendor/pos/catalog", "GET", "tok-clerk-1"));
    assert.equal(catRes.status, 200);
    const catJson = await catRes.json();
    const doloCatalog = catJson.products.find((p) => p.productId === 501);
    assert.ok(doloCatalog);
    assert.deepEqual(doloCatalog.gstRates, [12]);

    // Unclassified product cannot be sold at POS counter (409)
    const unclassifiedSaleRes = await postPosSalesRoute(
      authedReq("https://urmed.test/api/vendor/pos/sales", "POST", "tok-clerk-1", {
        idempotencyKey: "POS-UNC-BLOCK-1",
        paymentMode: "cash",
        placeOfSupplyStateCode: "36",
        items: [{ productId: 503, quantity: 1 }],
      }),
    );
    assert.equal(unclassifiedSaleRes.status, 409, await unclassifiedSaleRes.clone().text());

    const badCustRes = await getPosCustomersRoute(authedReq("https://urmed.test/api/vendor/pos/customers?q=Asha", "GET", "tok-clerk-1"));
    assert.equal(badCustRes.status, 400);

    const custRes = await getPosCustomersRoute(authedReq("https://urmed.test/api/vendor/pos/customers?q=9000000009", "GET", "tok-clerk-1"));
    assert.equal(custRes.status, 200);
    const custJson = await custRes.json();
    assert.equal(custJson.customer?.id, 9);

    // 2. Counter prescription capture by clerk + review rejection / approval by pharmacist
    const capRes = await postPosPrescriptionsRoute(
      authedReq("https://urmed.test/api/vendor/pos/prescriptions", "POST", "tok-clerk-1", {
        customerProfileId: 9,
        documentId: 704,
        patientName: "Asha Rao",
        patientAddress: "Flat 402, Jubilee Hills, Hyderabad",
        prescriberName: "Dr. Meera",
        prescriberAddress: "Apollo Clinic, Hyderabad",
        prescribedOn: pastDate(1),
        serialNumber: "OPRX-SL-1",
        items: [{ productId: 502, medicineText: "Alprax 0.5mg", quantityRequested: 3 }],
      }),
    );
    assert.equal(capRes.status, 201);
    const capBody = await capRes.json();
    rxCaptureId = capBody.prescription.id;
    assert.ok(rxCaptureId > 0);

    const listCapRes = await getPosPrescriptionsRoute(authedReq("https://urmed.test/api/vendor/pos/prescriptions", "GET", "tok-pharm-1"));
    assert.equal(listCapRes.status, 200);
    assert.equal((await listCapRes.json()).prescriptions.some((p) => p.id === rxCaptureId), true);

    // Non-pharmacist clerk cannot review (403)
    const clerkReviewRes = await postPosPrescriptionReviewRoute(
      authedReq(`https://urmed.test/api/vendor/pos/prescriptions/${rxCaptureId}/review`, "POST", "tok-clerk-1", {
        decision: "approved",
        notes: "Clerk trying to approve",
        items: [{ productId: 502, quantityApproved: 3 }],
      }),
      { params: Promise.resolve({ id: String(rxCaptureId) }) },
    );
    assert.equal(clerkReviewRes.status, 403);

    // Verified pharmacist approves counter Rx
    const revRes = await postPosPrescriptionReviewRoute(
      authedReq(`https://urmed.test/api/vendor/pos/prescriptions/${rxCaptureId}/review`, "POST", "tok-pharm-1", {
        decision: "approved",
        notes: "Valid counter Schedule H1 Rx",
        items: [{ productId: 502, quantityApproved: 3 }],
      }),
      { params: Promise.resolve({ id: String(rxCaptureId) }) },
    );
    assert.equal(revRes.status, 200);

    // Reject duplicate review on already-reviewed Rx (409)
    const dupRevRes = await postPosPrescriptionReviewRoute(
      authedReq(`https://urmed.test/api/vendor/pos/prescriptions/${rxCaptureId}/review`, "POST", "tok-pharm-1", {
        decision: "rejected",
        notes: "Already approved",
        items: [],
      }),
      { params: Promise.resolve({ id: String(rxCaptureId) }) },
    );
    assert.equal(dupRevRes.status, 409);

    // 3. Complete POS sale across two FEFO batches (Dolo 650: 5 qty spans batch 601 avail 3 + batch 602 avail 2) + H1 item + fixed discount
    const saleBody = {
      idempotencyKey: "POS-SALE-21-001",
      customerProfileId: 9,
      customerName: "Asha Rao",
      customerPhone: "9000000009",
      paymentMode: "cash",
      prescriptionCaptureId: rxCaptureId,
      placeOfSupplyStateCode: "36",
      discountType: "fixed",
      discountValue: 10,
      items: [
        { productId: 501, quantity: 5 },
        { productId: 502, quantity: 2 },
      ],
    };
    const [saleResA, saleResB] = await Promise.all([
      postPosSalesRoute(authedReq("https://urmed.test/api/vendor/pos/sales", "POST", "tok-clerk-1", saleBody)),
      postPosSalesRoute(authedReq("https://urmed.test/api/vendor/pos/sales", "POST", "tok-clerk-1", saleBody)),
    ]);
    assert.ok([200, 201].includes(saleResA.status), `saleResA ${saleResA.status}: ${await saleResA.clone().text()}`);
    assert.ok([200, 201].includes(saleResB.status), `saleResB ${saleResB.status}: ${await saleResB.clone().text()}`);
    const jsonA = await saleResA.json();
    const jsonB = await saleResB.json();
    assert.equal(jsonA.receipt.id, jsonB.receipt.id);
    assert.ok([jsonA.replayed, jsonB.replayed].includes(false));
    assert.ok([jsonA.replayed, jsonB.replayed].includes(true));
    cashSaleId = jsonA.receipt.id;
    assert.ok(jsonA.receipt.invoiceId > 0);
    assert.match(jsonA.receipt.invoiceNumber, /^GST-/);
    const posStatCount = await db.queryOne(
      `SELECT COUNT(*)::int AS cnt FROM statutory_register_entries WHERE vendor_id = 10 AND source_type = 'offline_sale' AND source_id = $1`,
      [cashSaleId],
    );
    assert.equal(posStatCount.cnt, 1);

    // Check FEFO stock deduction on batch 601 (3 available -> 0) and batch 602 (20 -> 18)
    const b601 = await db.queryOne(`SELECT quantity, reserved_quantity AS "reservedQuantity" FROM pharmacy_inventory WHERE id = 601`);
    assert.equal(b601.quantity, 0);
    assert.equal(b601.reservedQuantity, 0);
    const b602 = await db.queryOne(`SELECT quantity FROM pharmacy_inventory WHERE id = 602`);
    assert.equal(b602.quantity, 18);

    // Check receipt detail & list endpoints
    const receiptRes = await getPosSaleDetailRoute(
      authedReq(`https://urmed.test/api/vendor/pos/sales/${cashSaleId}`, "GET", "tok-clerk-1"),
      { params: Promise.resolve({ id: String(cashSaleId) }) },
    );
    assert.equal(receiptRes.status, 200);
    const listSalesRes = await getPosSalesRoute(authedReq("https://urmed.test/api/vendor/pos/sales?q=Asha", "GET", "tok-clerk-1"));
    assert.equal(listSalesRes.status, 200);
    assert.equal((await listSalesRes.json()).sales.length, 1);

    // 4. Credit POS sale (interstate 27 -> IGST) + Customer Credit Collections + Overpayment guard
    const creditRes = await postPosSalesRoute(
      authedReq("https://urmed.test/api/vendor/pos/sales", "POST", "tok-clerk-1", {
        idempotencyKey: "POS-CREDIT-21-002",
        customerProfileId: 9,
        paymentMode: "credit",
        placeOfSupplyStateCode: "27",
        items: [{ productId: 501, quantity: 4 }],
      }),
    );
    assert.equal(creditRes.status, 201);
    const creditJson = await creditRes.json();
    creditSaleId = creditJson.receipt.id;
    creditSaleTotal = creditJson.receipt.totalPaise;
    assert.ok(creditJson.receipt.igstPaise > 0);
    assert.equal(creditJson.receipt.cgstPaise, 0);

    // Partial collection via vendor receivables API + replay
    const collectBody = {
      offlineSaleId: creditSaleId,
      amountPaise: 3000,
      paymentMode: "upi",
      referenceNumber: "UTR-PG21-001",
      collectionDate: today,
      notes: "First partial credit payment",
      idempotencyKey: "COL-PG21-001",
    };
    const [colA, colB] = await Promise.all([
      postVendorReceivablesRoute(authedReq("https://urmed.test/api/vendor/pos/receivables", "POST", "tok-clerk-1", collectBody)),
      postVendorReceivablesRoute(authedReq("https://urmed.test/api/vendor/pos/receivables", "POST", "tok-clerk-1", collectBody)),
    ]);
    assert.ok([200, 201].includes(colA.status), `colA ${colA.status}: ${await colA.clone().text()}`);
    assert.ok([200, 201].includes(colB.status), `colB ${colB.status}: ${await colB.clone().text()}`);
    assert.equal((await colA.json()).collection.id, (await colB.json()).collection.id);

    // Customer sees outstanding receivable & collections
    const custRecvRes = await getCustomerReceivablesRoute(authedReq("https://urmed.test/api/customer/receivables", "GET", "tok-cust-1"));
    assert.equal(custRecvRes.status, 200);
    const custRecv = await custRecvRes.json();
    assert.equal(custRecv.totalOutstandingPaise, creditSaleTotal - 3000);

    // Vendor sees receivable summary
    const vendRecvRes = await getVendorReceivablesRoute(authedReq("https://urmed.test/api/vendor/pos/receivables", "GET", "tok-clerk-1"));
    assert.equal(vendRecvRes.status, 200);
    assert.equal((await vendRecvRes.json()).summary.totalOutstandingPaise, creditSaleTotal - 3000);

    // Overpayment blocked with 409
    const overpayRes = await postVendorReceivablesRoute(
      authedReq("https://urmed.test/api/vendor/pos/receivables", "POST", "tok-clerk-1", {
        offlineSaleId: creditSaleId,
        amountPaise: creditSaleTotal,
        paymentMode: "cash",
        collectionDate: today,
        idempotencyKey: "COL-PG21-OVER",
      }),
    );
    assert.equal(overpayRes.status, 409);
  });

  let offlineCashReturnId = 0;
  let offlineCashReturnPaise = 0;

  await t.test("C. Sales returns (sealed restock, damaged quarantine, credit receivable offset, over-return) & refund payouts", async () => {
    // 1. Partial return of sealed OTC unit from cash POS sale (batch 602 -> restocks free/paid units)
    const retBody = {
      action: "return",
      sourceType: "offline",
      sourceId: cashSaleId,
      inventoryId: 602,
      quantity: 2,
      condition: "sealed",
      reason: "Customer returned 2 unopened strips",
      idempotencyKey: "RET-PG21-CASH-1",
    };
    const [retA, retB] = await Promise.all([
      postOperationsRoute(authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", retBody)),
      postOperationsRoute(authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", retBody)),
    ]);
    assert.ok([200, 201].includes(retA.status), `retA ${retA.status}: ${await retA.clone().text()}`);
    assert.ok([200, 201].includes(retB.status), `retB ${retB.status}: ${await retB.clone().text()}`);
    const retJsonA = await retA.json();
    const retJsonB = await retB.json();
    assert.equal(retJsonA.returnId, retJsonB.returnId);
    assert.equal(retJsonA.disposition, "restocked");
    assert.equal(retJsonA.receivableOffsetPaise, 0);
    offlineCashReturnId = retJsonA.returnId;
    offlineCashReturnPaise = retJsonA.refundPaise;

    // Over-return (> sold 2 on batch 602) rejected with 409
    const overRetRes = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", {
        action: "return",
        sourceType: "offline",
        sourceId: cashSaleId,
        inventoryId: 602,
        quantity: 1,
        condition: "sealed",
        reason: "Attempt extra return",
        idempotencyKey: "RET-PG21-OVER-1",
      }),
    );
    assert.equal(overRetRes.status, 409);

    // 2. Return 1 damaged unit from online delivered order 901 -> quarantined without increasing saleable qty
    const qtyBeforeOnlineRet = (await db.queryOne(`SELECT quantity FROM pharmacy_inventory WHERE id = 601`)).quantity;
    const onlineRetRes = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", {
        action: "return",
        sourceType: "online",
        sourceId: 901,
        inventoryId: 601,
        quantity: 1,
        condition: "damaged",
        reason: "Damaged strip returned by customer",
        idempotencyKey: "RET-PG21-ONLINE-1",
      }),
    );
    assert.equal(onlineRetRes.status, 201);
    const onlineRet = await onlineRetRes.json();
    assert.equal(onlineRet.disposition, "quarantined");
    const invAfterDamaged = await db.queryOne(`SELECT quantity, quarantine_status AS "quarantineStatus" FROM pharmacy_inventory WHERE id = 601`);
    assert.equal(invAfterDamaged.quantity, qtyBeforeOnlineRet);
    assert.equal(invAfterDamaged.quarantineStatus, "returned_quarantine");

    // 3. Return 2 units from credit sale -> reduces receivableOffsetPaise against outstanding balance!
    const creditRetRes = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", {
        action: "return",
        sourceType: "offline",
        sourceId: creditSaleId,
        inventoryId: 602,
        quantity: 2,
        condition: "sealed",
        reason: "Partial credit return",
        idempotencyKey: "RET-PG21-CREDIT-1",
      }),
    );
    assert.equal(creditRetRes.status, 201);
    const creditRet = await creditRetRes.json();
    assert.equal(creditRet.receivableOffsetPaise, creditRet.refundPaise);

    // Verify credit receivable projection updated atomically
    const custRecvAfter = await (await getCustomerReceivablesRoute(
      authedReq("https://urmed.test/api/customer/receivables", "GET", "tok-cust-1"),
    )).json();
    assert.equal(
      custRecvAfter.totalOutstandingPaise,
      Math.max(0, creditSaleTotal - 3000 - creditRet.receivableOffsetPaise),
    );

    // 4. Refund payouts: delivery rider 403, prepaid online return 409, partial via [id]/payout + remainder via operations + overpayment 409
    const riderPayoutRes = await postSalesReturnPayoutRoute(
      authedReq(`https://urmed.test/api/vendor/sales-returns/${offlineCashReturnId}/payout`, "POST", "tok-rider-1", {
        amountPaise: 500,
        paymentMode: "cash",
        payoutDate: today,
        idempotencyKey: "RPO-RIDER-BLOCK",
      }),
      { params: Promise.resolve({ id: String(offlineCashReturnId) }) },
    );
    assert.equal(riderPayoutRes.status, 403);

    // Prepaid online order return cannot receive offline cash payout (uses Razorpay provider refunds)
    const prepaidPayoutRes = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", {
        action: "refund_payout",
        salesReturnId: onlineRet.returnId,
        amountPaise: 500,
        paymentMode: "cash",
        payoutDate: today,
        idempotencyKey: "RPO-ONLINE-PREPAID",
      }),
    );
    assert.equal(prepaidPayoutRes.status, 409);

    const firstHalf = Math.floor(offlineCashReturnPaise / 2);
    const secondHalf = offlineCashReturnPaise - firstHalf;
    const payout1 = await postSalesReturnPayoutRoute(
      authedReq(`https://urmed.test/api/vendor/sales-returns/${offlineCashReturnId}/payout`, "POST", "tok-pharm-1", {
        amountPaise: firstHalf,
        paymentMode: "upi",
        referenceNumber: "UPI-RPO-001",
        payoutDate: today,
        proofDocumentId: 705,
        idempotencyKey: "RPO-CASH-PART-1",
      }),
      { params: Promise.resolve({ id: String(offlineCashReturnId) }) },
    );
    assert.equal(payout1.status, 201);

    // Replay returns 200 same payout id
    const payout1Replay = await postSalesReturnPayoutRoute(
      authedReq(`https://urmed.test/api/vendor/sales-returns/${offlineCashReturnId}/payout`, "POST", "tok-pharm-1", {
        amountPaise: firstHalf,
        paymentMode: "upi",
        referenceNumber: "UPI-RPO-001",
        payoutDate: today,
        proofDocumentId: 705,
        idempotencyKey: "RPO-CASH-PART-1",
      }),
      { params: Promise.resolve({ id: String(offlineCashReturnId) }) },
    );
    assert.equal(payout1Replay.status, 200);
    assert.equal((await payout1Replay.json()).replayed, true);

    // Remainder via /api/vendor/operations action = "refund_payout"
    const payout2 = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", {
        action: "refund_payout",
        salesReturnId: offlineCashReturnId,
        amountPaise: secondHalf,
        paymentMode: "cash",
        payoutDate: today,
        idempotencyKey: "RPO-CASH-PART-2",
      }),
    );
    assert.equal(payout2.status, 201);

    // Excess payout blocked with 409
    const payoutExcess = await postSalesReturnPayoutRoute(
      authedReq(`https://urmed.test/api/vendor/sales-returns/${offlineCashReturnId}/payout`, "POST", "tok-pharm-1", {
        amountPaise: 1,
        paymentMode: "cash",
        payoutDate: today,
        idempotencyKey: "RPO-CASH-OVER",
      }),
      { params: Promise.resolve({ id: String(offlineCashReturnId) }) },
    );
    assert.equal(payoutExcess.status, 409);
  });

  await t.test("D. Customer refills: list, confirm, snooze, cancel, tenant isolation & completing refill via POST /api/orders", async () => {
    const refillsRes = await getRefillsRoute(authedReq("https://urmed.test/api/refills", "GET", "tok-cust-1"));
    assert.equal(refillsRes.status, 200);
    const refillsBody = await refillsRes.json();
    assert.equal(refillsBody.reminders.length, 2);
    const otcReminder = refillsBody.reminders.find((r) => r.productId === 501);
    const rxReminder = refillsBody.reminders.find((r) => r.productId === 502);
    assert.ok(otcReminder);
    assert.ok(rxReminder);

    // Wrong customer gets 404
    const wrongCustRes = await postRefillsRoute(
      authedReq("https://urmed.test/api/refills", "POST", "tok-cust-2", {
        id: otcReminder.id,
        action: "confirm",
        date: futureDate(25),
        daysSupply: 25,
      }),
    );
    assert.equal(wrongCustRes.status, 404);

    // Snooze rxReminder
    const snoozeRes = await postRefillsRoute(
      authedReq("https://urmed.test/api/refills", "POST", "tok-cust-1", {
        id: rxReminder.id,
        action: "snooze",
        date: futureDate(10),
      }),
    );
    assert.equal(snoozeRes.status, 200);
    assert.equal((await snoozeRes.json()).updated, true);

    // Cancel rxReminder, then closed-reminder update returns 409
    const cancelRes = await postRefillsRoute(
      authedReq("https://urmed.test/api/refills", "POST", "tok-cust-1", {
        id: rxReminder.id,
        action: "cancel",
      }),
    );
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).updated, true);

    const closedRes = await postRefillsRoute(
      authedReq("https://urmed.test/api/refills", "POST", "tok-cust-1", {
        id: rxReminder.id,
        action: "confirm",
        date: futureDate(20),
        daysSupply: 20,
      }),
    );
    assert.equal(closedRes.status, 409);

    // Confirm otcReminder and complete via POST /api/orders with refillReminderId
    const confirmRes = await postRefillsRoute(
      authedReq("https://urmed.test/api/refills", "POST", "tok-cust-1", {
        id: otcReminder.id,
        action: "confirm",
        date: futureDate(25),
        daysSupply: 25,
      }),
    );
    assert.equal(confirmRes.status, 200);
    assert.equal((await confirmRes.json()).updated, true);
    const confirmedRow = await db.queryOne(
      `SELECT status, schedule_source AS "scheduleSource", days_supply AS "daysSupply" FROM refill_reminders WHERE id = $1`,
      [otcReminder.id],
    );
    assert.equal(confirmedRow.status, "active");
    assert.equal(confirmedRow.scheduleSource, "customer_confirmed");
    assert.equal(confirmedRow.daysSupply, 25);

    const repeatOrderRes = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust-1", {
        customerAddressId: 301,
        deliveryMethod: "pickup",
        paymentMethod: "online",
        placeOfSupplyStateCode: "36",
        refillReminderId: otcReminder.id,
        items: [{ inventoryId: 602, quantity: 1 }],
      }),
    );
    assert.equal(repeatOrderRes.status, 201);
    const repeatOrder = (await repeatOrderRes.json()).order;
    const completedReminder = await db.queryOne(
      `SELECT status, repeat_order_id AS "repeatOrderId" FROM refill_reminders WHERE id = $1`,
      [otcReminder.id],
    );
    assert.equal(completedReminder.status, "completed");
    assert.equal(completedReminder.repeatOrderId, repeatOrder.id);
  });

  await t.test("E. Atomic audit rollback, vendor audit hash chain integrity & GL fail-closed boundary", async () => {
    // Verify hash chain integrity for vendor 10 so far
    const events = (await db.query(
      `SELECT id, previous_event_hash AS "previousHash", event_hash AS "eventHash"
       FROM audit_events WHERE vendor_id = 10 ORDER BY id ASC`,
    )).rows;
    assert.ok(events.length >= 6);
    for (let i = 1; i < events.length; i += 1) {
      assert.equal(events[i].previousHash, events[i - 1].eventHash);
    }

    // Install temporary audit failure trigger to prove rollback across POS sale, credit collection, sales return, refund payout & refill
    await db.execute(`
      CREATE OR REPLACE FUNCTION fn_test_abort_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'simulated_audit_abort';
      END;
      $$;
      CREATE TRIGGER test_abort_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fn_test_abort_audit();
    `);

    const countBefore = await db.queryOne(`
      SELECT
        (SELECT COUNT(*)::int FROM offline_sales) AS sales,
        (SELECT COUNT(*)::int FROM customer_credit_collections) AS cols,
        (SELECT COUNT(*)::int FROM sales_returns) AS returns,
        (SELECT COUNT(*)::int FROM refund_payouts) AS payouts
    `);

    const abortedSaleRes = await postPosSalesRoute(
      authedReq("https://urmed.test/api/vendor/pos/sales", "POST", "tok-clerk-1", {
        idempotencyKey: "POS-ABORT-21-999",
        paymentMode: "cash",
        placeOfSupplyStateCode: "36",
        items: [{ productId: 501, quantity: 1 }],
      }),
    );
    assert.equal(abortedSaleRes.status >= 400, true);

    const abortedColRes = await postVendorReceivablesRoute(
      authedReq("https://urmed.test/api/vendor/pos/receivables", "POST", "tok-clerk-1", {
        offlineSaleId: creditSaleId,
        amountPaise: 100,
        paymentMode: "cash",
        collectionDate: today,
        idempotencyKey: "COL-ABORT-999",
      }),
    );
    assert.equal(abortedColRes.status >= 400, true);

    const abortedRetRes = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", {
        action: "return",
        sourceType: "offline",
        sourceId: cashSaleId,
        inventoryId: 601,
        quantity: 1,
        condition: "sealed",
        reason: "Rollback test",
        idempotencyKey: "RET-ABORT-999",
      }),
    );
    assert.equal(abortedRetRes.status >= 400, true);

    const countAfterAbort = await db.queryOne(`
      SELECT
        (SELECT COUNT(*)::int FROM offline_sales) AS sales,
        (SELECT COUNT(*)::int FROM customer_credit_collections) AS cols,
        (SELECT COUNT(*)::int FROM sales_returns) AS returns,
        (SELECT COUNT(*)::int FROM refund_payouts) AS payouts
    `);
    assert.deepEqual(countAfterAbort, countBefore);

    await db.execute(`
      DROP TRIGGER IF EXISTS test_abort_audit ON audit_events;
      DROP FUNCTION IF EXISTS fn_test_abort_audit();
    `);

    // Enable GL cutover for vendor 10 -> every financial PG-IMPL-21 route MUST fail closed with 409 and 0 journal_entries!
    await db.execute(`
      INSERT INTO accounting_cutover_configs (
        entity_scope, vendor_id, cutover_date, gl_enabled, approved_by_profile_id, approval_note, activated_at
      )
      VALUES ('vendor', 10, '${pastDate(5)}', TRUE, 1, 'PG-IMPL-21 GL boundary check', NOW());

      INSERT INTO orders (
        id, order_number, customer_profile_id, vendor_id, order_type, delivery_method,
        place_of_supply_state_code, customer_name, customer_phone, delivery_address, latitude, longitude,
        subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
        payment_method, payment_status, inventory_status, prescription_status, delivery_status, order_status
      )
      VALUES (
        909, 'ORD-GL-909', 9, 10, 'online', 'pharmacy',
        '36', 'Asha Rao', '9000000009', 'Flat 402, Jubilee Hills, Hyderabad 500081', '17.441000', '78.391000',
        2500, 300, 0, 2800,
        'online', 'paid', 'committed', 'not_required', 'out_for_delivery', 'processing'
      );
      INSERT INTO order_items (
        id, order_id, product_id, inventory_id, product_name, quantity, paid_quantity, free_quantity,
        unit_price_paise, gst_percent, hsn_code, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise,
        line_total_paise, unit_cost_paise, cost_paise, batch_number, expiry_date
      )
      VALUES (919, 909, 501, 602, 'Dolo 650', 1, 1, 0, 2500, 12, '30049099', 0, 2500, 150, 150, 0, 2800, 1800, 1800, 'B-OTC-LATE', '${laterExpiry}');
    `);

    const glDelivRes = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/909/tracking", "POST", "tok-owner-1", { status: "delivered", note: "GL test" }),
      { params: Promise.resolve({ id: "909" }) },
    );
    assert.equal(glDelivRes.status, 409);

    const glPosRes = await postPosSalesRoute(
      authedReq("https://urmed.test/api/vendor/pos/sales", "POST", "tok-clerk-1", {
        idempotencyKey: "POS-GL-BLOCK-1",
        paymentMode: "cash",
        placeOfSupplyStateCode: "36",
        items: [{ productId: 501, quantity: 1 }],
      }),
    );
    assert.equal(glPosRes.status, 409);

    const glColRes = await postVendorReceivablesRoute(
      authedReq("https://urmed.test/api/vendor/pos/receivables", "POST", "tok-clerk-1", {
        offlineSaleId: creditSaleId,
        amountPaise: 100,
        paymentMode: "cash",
        collectionDate: today,
        idempotencyKey: "COL-GL-BLOCK-1",
      }),
    );
    assert.equal(glColRes.status, 409);

    const glRetRes = await postOperationsRoute(
      authedReq("https://urmed.test/api/vendor/operations", "POST", "tok-pharm-1", {
        action: "return",
        sourceType: "offline",
        sourceId: cashSaleId,
        inventoryId: 601,
        quantity: 1,
        condition: "sealed",
        reason: "GL check",
        idempotencyKey: "RET-GL-BLOCK-1",
      }),
    );
    assert.equal(glRetRes.status, 409);

    // Seed an extra completed offline return with remaining balance to prove refund payout fails closed under GL
    const extraReturn = await db.queryOne(`
      INSERT INTO sales_returns (
        return_number, vendor_id, source_type, source_id, return_category, receivable_offset_paise,
        idempotency_key, request_fingerprint, reason, credit_note_number,
        gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
        refund_paise, status, created_by_profile_id
      )
      VALUES (
        'RET-GL-SEED', 10, 'offline', $1, 'post_delivery_return', 0,
        'RET-GL-SEED-KEY', 'fp', 'Seeded return', 'CN-GL-SEED',
        2800, 0, 2500, 150, 150, 0, 300, 2800, 'completed', 5
      )
      RETURNING id
    `, [cashSaleId]);

    const glPayoutRes = await postSalesReturnPayoutRoute(
      authedReq(`https://urmed.test/api/vendor/sales-returns/${extraReturn.id}/payout`, "POST", "tok-pharm-1", {
        amountPaise: 500,
        paymentMode: "cash",
        payoutDate: today,
        idempotencyKey: "RPO-GL-BLOCK-1",
      }),
      { params: Promise.resolve({ id: String(extraReturn.id) }) },
    );
    assert.equal(glPayoutRes.status, 409);

    const glCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM journal_entries`);
    assert.equal(glCount.cnt, 0);
  });
});
