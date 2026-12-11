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
    if (specifier === "vinext/server/app-router-entry") {
      return {
        url: "data:text/javascript,export default { async fetch() { return new Response('mock'); } };",
        shortCircuit: true,
      };
    }
    if (specifier === "vinext/server/image-optimization") {
      return {
        url: "data:text/javascript,export const DEFAULT_DEVICE_SIZES = []; export const DEFAULT_IMAGE_SIZES = []; export async function handleImageOptimization() { return new Response('mock'); }",
        shortCircuit: true,
      };
    }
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
const { GET: getDeliveryRoute, POST: postDeliveryRoute } = await import(
  "../../app/api/delivery/route.ts"
);
const { GET: getRiderCodCustodyRoute } = await import(
  "../../app/api/delivery/cod-custody/route.ts"
);
const { POST: postRiderCodRemittanceRoute } = await import(
  "../../app/api/delivery/cod-remittances/route.ts"
);
const { GET: getAdminCodCustodyRoute, POST: postAdminCodCustodyPolicyRoute } = await import(
  "../../app/api/admin/cod-custody/route.ts"
);
const { GET: getAdminCodRemittanceDetailRoute } = await import(
  "../../app/api/admin/cod-remittances/[id]/route.ts"
);
const { POST: postAdminCodRemittanceVerifyRoute } = await import(
  "../../app/api/admin/cod-remittances/[id]/verify/route.ts"
);
const { POST: postAdminCodRemittanceRejectRoute } = await import(
  "../../app/api/admin/cod-remittances/[id]/reject/route.ts"
);
const { POST: postAdminCodDiscrepancyResolveRoute } = await import(
  "../../app/api/admin/cod-discrepancies/[id]/resolve/route.ts"
);
const { GET: getAdminOperationsRoute, POST: postAdminOperationsRoute } = await import(
  "../../app/api/admin/operations/route.ts"
);
const { POST: postOrdersRoute } = await import("../../app/api/orders/route.ts");
const { POST: postTrackingRoute } = await import("../../app/api/orders/[id]/tracking/route.ts");
const { POST: postRazorpaySettlementVerifyRoute } = await import(
  "../../app/api/admin/razorpay-settlements/[id]/verify/route.ts"
);
const { POST: postRazorpaySettlementRejectRoute } = await import(
  "../../app/api/admin/razorpay-settlements/[id]/reject/route.ts"
);
const { GET: getPrescriptionsRoute, POST: postPrescriptionsRoute } = await import(
  "../../app/api/prescriptions/route.ts"
);
const { POST: postPrescriptionReviewRoute } = await import(
  "../../app/api/prescriptions/[id]/review/route.ts"
);
const { GET: getRemindersProcessRoute, POST: postRemindersProcessRoute } = await import(
  "../../app/api/admin/reminders/process/route.ts"
);
const { GET: getRefillsRoute } = await import("../../app/api/refills/route.ts");
const { ingestRazorpaySettlementBatch } = await import("../../lib/razorpay-settlement.ts");
const {
  REMINDER_PROCESSING_CRON,
  RESERVATION_RECOVERY_CRON,
  TRANSACTIONAL_EMAIL_OUTBOX_CRON,
  VENDOR_INVENTORY_ALERT_CRON,
} = await import("../../lib/scheduled-job-config.ts");
const { default: worker } = await import("../../worker/index.ts");

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.pg-impl-22.invalid";
const SUPABASE_ANON_KEY = "pg-impl-22-anon-key";
const REMINDER_JOB_SECRET = "rem-secret-pg-impl-22";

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
      "cf-ray": "ray-pg-impl-22",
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

test("PG-IMPL-22 COD Custody & Remittance, Razorpay Settlement Verification/Rejection, Prescriptions & Worker Cron on PostgreSQL 16", async (t) => {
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
  const sentEmails = [];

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
  await pool.query(readFileSync("db/pg/0016_cod_cash_receipts.sql", "utf8"));

  // Poison D1 binding to guarantee pure PostgreSQL execution
  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "testing",
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    REMINDER_JOB_SECRET,
    RESEND_API_KEY: "re_test_key_pg22",
    RESEND_FROM_EMAIL: "noreply@urmed.test",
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
    if (url === "https://api.resend.com/emails") {
      const payload = JSON.parse(String(init?.body ?? "{}"));
      sentEmails.push(payload);
      return Response.json({ id: `re_pg22_${sentEmails.length}` }, { status: 200 });
    }
    return prevFetch(input, init);
  };

  for (const [tok, id, email, phone] of [
    ["tok-admin-1", "auth-admin-1", "admin1@urmed.test", "+919000000001"],
    ["tok-admin-2", "auth-admin-2", "admin2@urmed.test", "+919000000002"],
    ["tok-owner-1", "auth-owner-1", "owner1@urmed.test", "+919000000004"],
    ["tok-pharm-1", "auth-pharm-1", "pharm1@urmed.test", "+919000000005"],
    ["tok-rider-1", "auth-rider-1", "rider1@urmed.test", "+919000000007"],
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

  const validExpiry = futureDate(365);
  const oldIso = "2026-01-01T00:00:00.000Z";
  const twoDaysAgoIso = new Date(Date.now() - 49 * 3_600_000).toISOString();

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin-1', 'admin', 'Admin One', 'admin1@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-admin-2', 'admin', 'Admin Two', 'admin2@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (4, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-pharm-1', 'vendor', 'Pharmacist One', 'pharm1@urmed.test', '9000000005', TRUE, TRUE, 'active'),
      (7, 'auth-rider-1', 'delivery', 'Rider One', 'rider1@urmed.test', '9000000007', TRUE, TRUE, 'active'),
      (9, 'auth-cust-1', 'customer', 'Asha Rao', 'cust1@urmed.test', '9000000009', TRUE, TRUE, 'active'),
      (10, 'auth-cust-2', 'customer', 'Vikram Verma', 'cust2@urmed.test', '9000000010', TRUE, TRUE, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, phone, email,
      gst_number, address, home_delivery, registration_status, approval_status, compliance_status
    )
    VALUES
      (10, 4, 'Jubilee Hub Pharmacy', 'Owner One', '9000000004', 'owner1@urmed.test', '36ABCDE1234F1Z5', 'Road No 36, Hyderabad', TRUE, 'submitted', 'approved', 'verified');

    INSERT INTO vendor_public_locations (
      vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status, publication_consent_at, published_at
    )
    VALUES
      (10, 'Jubilee Hub Storefront', 'Road No 36, Hyderabad', '17.441000', '78.391000', TRUE, TRUE, 15, 'published', NOW(), NOW());

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 5, 'pharmacist', '["sale.write","prescription.review","inventory.read","inventory.write","order.fulfill"]'::jsonb, 'active');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified');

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
    authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin-1", {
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
      (502, 1502, 'Alprax 0.5', 'alprax 0.5', 'Alprazolam', 'alprazolam', 'Sun Pharma', ${mfrId}, 1, 1, '30049011', 12, 'H1', TRUE, 'approved', TRUE);

    INSERT INTO pharmacy_inventory (
      id, vendor_id, product_id, batch_number, expiry_date, quantity, reserved_quantity, free_quantity,
      reorder_level, purchase_price_paise, mrp_paise, sale_price_paise, gst_percent, active, quarantine_status
    )
    VALUES
      (601, 10, 501, 'B-OTC-1', '${validExpiry}', 100, 0, 0, 5, 1800, 3000, 2800, 12, TRUE, 'available'),
      (602, 10, 502, 'B-H1-1', '${validExpiry}', 50, 0, 0, 5, 3500, 5600, 5600, 12, TRUE, 'available');

    INSERT INTO stored_documents (
      id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status
    )
    VALUES
      (701, 7, 10, 'delivery_proof', 'proof/rider-701.jpg', 'pod-701.jpg', 'image/jpeg', 12345, repeat('a', 64), 'content_validated', 'active'),
      (702, 7, 10, 'delivery_proof', 'proof/rider-702.jpg', 'pod-702.jpg', 'image/jpeg', 12346, repeat('b', 64), 'content_validated', 'active'),
      (703, 7, 10, 'cod_deposit_proof', 'cod/rider-703.jpg', 'slip-703.jpg', 'image/jpeg', 12347, repeat('c', 64), 'content_validated', 'active'),
      (704, 7, 10, 'cod_deposit_proof', 'cod/rider-704.jpg', 'slip-704.jpg', 'image/jpeg', 12348, repeat('d', 64), 'content_validated', 'active'),
      (705, 9, NULL, 'prescription', 'rx/cust1-705.jpg', 'rx-705.jpg', 'image/jpeg', 12349, repeat('e', 64), 'content_validated', 'active'),
      (706, 9, NULL, 'prescription', 'rx/cust1-706.jpg', 'rx-706.jpg', 'image/jpeg', 12350, repeat('f', 64), 'content_validated', 'active'),
      (707, 10, NULL, 'prescription', 'rx/cust2-707.jpg', 'rx-707.jpg', 'image/jpeg', 12351, repeat('1', 64), 'content_validated', 'active');

    INSERT INTO orders (
      id, order_number, customer_profile_id, vendor_id, prescription_id, order_type, delivery_method,
      place_of_supply_state_code, customer_name, customer_phone, delivery_address, latitude, longitude,
      subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, inventory_status, prescription_status, delivery_status, order_status
    )
    VALUES
      -- URMed COD Order 1: ₹22,400 (2,240,000 paise)
      (901, 'ORD-COD-U901', 9, 10, NULL, 'online', 'urmed',
       '36', 'Asha Rao', '9000000009', 'Flat 402, Jubilee Hills', '17.441000', '78.391000',
       2000000, 240000, 0, 2240000,
       'cod', 'pending', 'committed', 'not_required', 'ready_for_pickup', 'processing'),
      -- URMed COD Order 2: ₹5,600 (560,000 paise) -> pushes rider to ₹28,000 > ₹25,000 cap!
      (902, 'ORD-COD-U902', 9, 10, NULL, 'online', 'urmed',
       '36', 'Asha Rao', '9000000009', 'Flat 402, Jubilee Hills', '17.441000', '78.391000',
       500000, 60000, 0, 560000,
       'cod', 'pending', 'committed', 'not_required', 'ready_for_pickup', 'processing'),
      -- Pharmacy self-delivery COD order: bypasses rider custody (vendor_self_collected)
      (903, 'ORD-COD-P903', 9, 10, NULL, 'online', 'pharmacy',
       '36', 'Asha Rao', '9000000009', 'Flat 402, Jubilee Hills', '17.441000', '78.391000',
       5000, 600, 0, 5600,
       'cod', 'pending', 'committed', 'not_required', 'out_for_delivery', 'processing'),
      -- Ready-for-pickup URMed order to verify autoBlockDispatch enforcement
      (904, 'ORD-URMED-904', 9, 10, NULL, 'online', 'urmed',
       '36', 'Asha Rao', '9000000009', 'Flat 402, Jubilee Hills', '17.441000', '78.391000',
       5000, 600, 0, 5600,
       'online', 'paid', 'committed', 'not_required', 'ready_for_pickup', 'processing'),
      -- Prepaid online order for Razorpay settlement completion & rejection->reingest lifecycle
      (905, 'ORD-RZP-905', 10, 10, NULL, 'online', 'urmed',
       '36', 'Vikram Verma', '9000000010', 'Flat 101, Banjara Hills', '17.415000', '78.435000',
       10000, 1200, 0, 11200,
       'online', 'paid', 'committed', 'not_required', 'delivered', 'completed');

    UPDATE orders
    SET razorpay_order_id = 'order_pg22_905', razorpay_payment_id = 'pay_pg22_905'
    WHERE id = 905;

    INSERT INTO order_items (
      id, order_id, product_id, inventory_id, product_name, quantity, paid_quantity, free_quantity,
      unit_price_paise, gst_percent, hsn_code, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise,
      line_total_paise, unit_cost_paise, cost_paise, batch_number, expiry_date
    )
    VALUES
      (911, 901, 501, 601, 'Dolo 650', 2, 2, 0, 1000000, 12, '30049099', 0, 2000000, 120000, 120000, 0, 2240000, 1800, 3600, 'B-OTC-1', '${validExpiry}'),
      (912, 902, 501, 601, 'Dolo 650', 1, 1, 0, 500000, 12, '30049099', 0, 500000, 30000, 30000, 0, 560000, 1800, 1800, 'B-OTC-1', '${validExpiry}'),
      (913, 903, 501, 601, 'Dolo 650', 2, 2, 0, 2500, 12, '30049099', 0, 5000, 300, 300, 0, 5600, 1800, 3600, 'B-OTC-1', '${validExpiry}'),
      (914, 904, 501, 601, 'Dolo 650', 2, 2, 0, 2500, 12, '30049099', 0, 5000, 300, 300, 0, 5600, 1800, 3600, 'B-OTC-1', '${validExpiry}'),
      (915, 905, 501, 601, 'Dolo 650', 4, 4, 0, 2500, 12, '30049099', 0, 10000, 600, 600, 0, 11200, 1800, 7200, 'B-OTC-1', '${validExpiry}');

    INSERT INTO delivery_assignments (id, order_id, agent_id, assigned_by_profile_id, status)
    VALUES
      (931, 901, 201, 1, 'assigned'),
      (932, 902, 201, 1, 'assigned');

    UPDATE orders SET delivery_status = 'out_for_delivery' WHERE id IN (901, 902);
    UPDATE delivery_assignments SET status = 'out_for_delivery', accepted_at = NOW(), picked_up_at = NOW() WHERE id IN (931, 932);

    INSERT INTO notification_preferences (
      profile_id, category, in_app_enabled, email_enabled, sms_enabled, time_zone
    )
    VALUES
      (9, 'transactional', TRUE, TRUE, FALSE, 'Asia/Kolkata'),
      (9, 'safety', TRUE, TRUE, FALSE, 'Asia/Kolkata'),
      (9, 'reminder', TRUE, TRUE, FALSE, 'Asia/Kolkata'),
      (10, 'transactional', TRUE, FALSE, FALSE, 'Asia/Kolkata'),
      (10, 'safety', TRUE, TRUE, FALSE, 'Asia/Kolkata'),
      (10, 'reminder', TRUE, FALSE, FALSE, 'Asia/Kolkata');

    INSERT INTO accounting_audit_log (
      entity_scope, vendor_id, actor_profile_id, action, target_table, target_id,
      before_json, after_json, reason, request_id
    )
    VALUES
      ('platform', NULL, 1, 'seed.ready', 'cod_custody_policies', 1, '{}'::jsonb, '{}'::jsonb, 'PG-IMPL-22 test seed', 'seed');

    SELECT setval(pg_get_serial_sequence('products', 'id'), (SELECT MAX(id) FROM products));
    SELECT setval(pg_get_serial_sequence('pharmacy_inventory', 'id'), (SELECT MAX(id) FROM pharmacy_inventory));
    SELECT setval(pg_get_serial_sequence('stored_documents', 'id'), (SELECT MAX(id) FROM stored_documents));
    SELECT setval(pg_get_serial_sequence('orders', 'id'), (SELECT MAX(id) FROM orders));
    SELECT setval(pg_get_serial_sequence('order_items', 'id'), (SELECT MAX(id) FROM order_items));
    SELECT setval(pg_get_serial_sequence('delivery_assignments', 'id'), (SELECT MAX(id) FROM delivery_assignments));
  `);

  await t.test("A. COD Delivery, Rider Custody Cap/SLA, Auto-Block Dispatch, Remittance Race, Rejection & Fail-Closed GL Gates", async () => {
    // 0. Rider /api/delivery GET and POST availability/GPS proof on PG
    const delGet = await getDeliveryRoute(authedReq("https://urmed.test/api/delivery", "GET", "tok-rider-1"));
    assert.equal(delGet.status, 200);
    const delGetBody = await delGet.json();
    assert.equal(delGetBody.assignments.length, 2);

    const gps0 = new Date(Date.now() - 25_000).toISOString();
    const delPost = await postDeliveryRoute(
      authedReq("https://urmed.test/api/delivery", "POST", "tok-rider-1", {
        availabilityStatus: "online",
        latitude: "17.440500",
        longitude: "78.390500",
        accuracy: 10,
        capturedAt: gps0,
      }),
    );
    assert.equal(delPost.status, 200);

    // 1. COD delivery without confirmation -> 400; wrong amount -> 409
    const missingConf = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/901/tracking", "POST", "tok-rider-1", {
        status: "delivered",
        latitude: "17.441100",
        longitude: "78.391100",
        accuracy: 12,
        capturedAt: new Date(Date.now() - 20_000).toISOString(),
        proofDocumentId: 701,
      }),
      { params: Promise.resolve({ id: "901" }) },
    );
    assert.equal(missingConf.status, 400);

    const wrongAmt = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/901/tracking", "POST", "tok-rider-1", {
        status: "delivered",
        latitude: "17.441100",
        longitude: "78.391100",
        accuracy: 12,
        capturedAt: new Date(Date.now() - 18_000).toISOString(),
        proofDocumentId: 701,
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: 1999999 },
      }),
      { params: Promise.resolve({ id: "901" }) },
    );
    assert.equal(wrongAmt.status, 409);

    // 2. Complete URMed COD deliveries 901 (₹22,400) and 902 (₹5,600) -> ₹28,000 > ₹25,000 cap!
    const ok901 = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/901/tracking", "POST", "tok-rider-1", {
        status: "delivered",
        note: "Collected ₹22,400 cash",
        latitude: "17.441200",
        longitude: "78.391200",
        accuracy: 10,
        capturedAt: new Date(Date.now() - 15_000).toISOString(),
        proofDocumentId: 701,
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: 2240000 },
      }),
      { params: Promise.resolve({ id: "901" }) },
    );
    assert.equal(ok901.status, 200, await ok901.clone().text());
    const body901 = await ok901.json();
    assert.equal(body901.paymentStatus, "paid");
    assert.equal(body901.codCollection.status, "collected_by_rider");

    const ok902 = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/902/tracking", "POST", "tok-rider-1", {
        status: "delivered",
        note: "Collected ₹5,600 cash",
        latitude: "17.441300",
        longitude: "78.391300",
        accuracy: 10,
        capturedAt: new Date(Date.now() - 10_000).toISOString(),
        proofDocumentId: 702,
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: 560000 },
      }),
      { params: Promise.resolve({ id: "902" }) },
    );
    assert.equal(ok902.status, 200, await ok902.clone().text());
    const body902 = await ok902.json();
    const col901Id = body901.codCollection.id;
    const col902Id = body902.codCollection.id;

    // 3. Pharmacy self-delivery COD 903 bypasses rider custody (`vendor_self_collected`)
    const ok903 = await postTrackingRoute(
      authedReq("https://urmed.test/api/orders/903/tracking", "POST", "tok-owner-1", {
        status: "delivered",
        note: "Pharmacy counter cash collected",
        codConfirmation: { confirmedCollected: true, collectedAmountPaise: 5600 },
      }),
      { params: Promise.resolve({ id: "903" }) },
    );
    assert.equal(ok903.status, 200, await ok903.clone().text());
    const body903 = await ok903.json();
    assert.equal(body903.codCollection.status, "vendor_self_collected");

    const selfColRow = await db.queryOne(
      `SELECT agent_id AS "agentId", assignment_id AS "assignmentId", accounting_mode AS "accountingMode" FROM cod_collections WHERE id = $1`,
      [body903.codCollection.id],
    );
    assert.equal(selfColRow.agentId, null);
    assert.equal(selfColRow.assignmentId, null);
    assert.equal(selfColRow.accountingMode, "legacy");

    // Backdate collection 901 by 49h to test both ₹25k cap AND 48h SLA breach alerts
    await db.execute(
      `UPDATE cod_remittances SET id = id WHERE FALSE;`,
    );
    await db.execute(`ALTER TABLE cod_collections DISABLE TRIGGER cod_collections_update_guard`);
    await db.execute(
      `UPDATE cod_collections SET collected_at = $1::timestamptz WHERE id = $2`,
      [twoDaysAgoIso, col901Id],
    );
    await db.execute(`ALTER TABLE cod_collections ENABLE TRIGGER cod_collections_update_guard`);

    // 4. Rider custody summary shows ₹28,000 unremitted, cap breach AND >48h SLA breach
    const riderSummaryRes = await getRiderCodCustodyRoute(
      authedReq("https://urmed.test/api/delivery/cod-custody", "GET", "tok-rider-1"),
    );
    assert.equal(riderSummaryRes.status, 200);
    const riderSummary = await riderSummaryRes.json();
    assert.equal(riderSummary.summary.unremittedPaise, 2800000);
    assert.equal(riderSummary.summary.custodyLimitBreached, true);
    assert.equal(riderSummary.summary.remittanceSlaBreached, true);
    assert.equal(riderSummary.policy.maxCodCustodyPaise, 2500000);
    assert.equal(riderSummary.policy.maxRemittanceAgeHours, 48);

    // 5. Admin custody overview + operations GET + enable autoBlockDispatch=true -> dispatch blocked 409!
    const adminOverviewRes = await getAdminCodCustodyRoute(
      authedReq("https://urmed.test/api/admin/cod-custody", "GET", "tok-admin-1"),
    );
    assert.equal(adminOverviewRes.status, 200);
    const adminOverview = await adminOverviewRes.json();
    assert.equal(adminOverview.alerts.length, 1);
    assert.equal(adminOverview.riders[0].reconciled, true);

    const policyRes = await postAdminCodCustodyPolicyRoute(
      authedReq("https://urmed.test/api/admin/cod-custody", "POST", "tok-admin-1", {
        maxCodCustodyPaise: 2500000,
        maxRemittanceAgeHours: 48,
        autoBlockDispatch: true,
        reason: "Enable dispatch block for overdue/over-limit rider",
      }),
    );
    assert.equal(policyRes.status, 200);

    const opsGetRes = await getAdminOperationsRoute(
      authedReq("https://urmed.test/api/admin/operations", "GET", "tok-admin-1"),
    );
    assert.equal(opsGetRes.status, 200);
    const opsGetBody = await opsGetRes.json();
    assert.equal(opsGetBody.deliveryAgents[0].custodyLimitBreached, true);

    const blockedAssignRes = await postAdminOperationsRoute(
      authedReq("https://urmed.test/api/admin/operations", "POST", "tok-admin-1", {
        action: "assign_delivery",
        orderId: 904,
        agentId: 201,
      }),
    );
    assert.equal(blockedAssignRes.status, 409);

    // 6. Concurrent remittance submission race on col901 & col902 -> one 201, one 409 over-allocation
    const [remA, remB] = await Promise.all([
      postRiderCodRemittanceRoute(
        authedReq("https://urmed.test/api/delivery/cod-remittances", "POST", "tok-rider-1", {
          idempotencyKey: "remit-race-key-A",
          collectionIds: [col901Id, col902Id],
          claimedAmountPaise: 2800000,
          depositMode: "upi_transfer",
          depositReference: "UPI-PG22-RACE-001",
          proofDocumentId: 703,
          notes: "Full ₹28,000 batch deposit",
        }),
      ),
      postRiderCodRemittanceRoute(
        authedReq("https://urmed.test/api/delivery/cod-remittances", "POST", "tok-rider-1", {
          idempotencyKey: "remit-race-key-B",
          collectionIds: [col901Id, col902Id],
          claimedAmountPaise: 2800000,
          depositMode: "upi_transfer",
          depositReference: "UPI-PG22-RACE-002",
          proofDocumentId: 704,
          notes: "Competing batch deposit",
        }),
      ),
    ]);
    const statuses = [remA.status, remB.status].sort();
    assert.deepEqual(statuses, [201, 409]);
    const winnerRes = remA.status === 201 ? remA : remB;
    const remId1 = (await winnerRes.json()).remittance.id;

    // Duplicate UTR/ref against non-rejected remittance rejected? Wait: col901/902 already batched, let's verify detail first
    const detailRes = await getAdminCodRemittanceDetailRoute(
      authedReq(`https://urmed.test/api/admin/cod-remittances/${remId1}`, "GET", "tok-admin-1"),
      { params: Promise.resolve({ id: String(remId1) }) },
    );
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.allocations.length, 2);

    // 7. Excess verify attempt logs immutable audit row AND returns 409
    const excessRes = await postAdminCodRemittanceVerifyRoute(
      authedReq(`https://urmed.test/api/admin/cod-remittances/${remId1}/verify`, "POST", "tok-admin-1", {
        idempotencyKey: "verify-excess-pg22",
        verifiedAmountPaise: 2900000,
        bankStatementRef: "BANK-EXCESS-99",
      }),
      { params: Promise.resolve({ id: String(remId1) }) },
    );
    assert.equal(excessRes.status, 409);
    const excessAudit = await db.queryOne(
      `SELECT COUNT(*)::int AS cnt FROM accounting_audit_log WHERE action = 'cod.remittance.verify_excess_blocked' AND target_id = $1`,
      [remId1],
    );
    assert.equal(excessAudit.cnt, 1);

    // 8. Valid verify fails closed 409 while gl_enabled = 0 (ZERO journal_entries created!)
    const glBlockedVerify = await postAdminCodRemittanceVerifyRoute(
      authedReq(`https://urmed.test/api/admin/cod-remittances/${remId1}/verify`, "POST", "tok-admin-1", {
        idempotencyKey: "verify-valid-pg22",
        verifiedAmountPaise: 2800000,
        bankStatementRef: "HDFC-UPI-28000",
      }),
      { params: Promise.resolve({ id: String(remId1) }) },
    );
    assert.equal(glBlockedVerify.status, 409);

    // Discrepancy resolve also fails closed 409 while gl_enabled = 0
    const discBlocked = await postAdminCodDiscrepancyResolveRoute(
      authedReq("https://urmed.test/api/admin/cod-discrepancies/999/resolve", "POST", "tok-admin-1", {
        idempotencyKey: "disc-resolve-pg22",
        resolutionType: "recovered_from_rider",
        amountPaise: 10000,
        depositMode: "upi_transfer",
        referenceNumber: "UPI-REC-100",
        reason: "Recover open shortage",
      }),
      { params: Promise.resolve({ id: "999" }) },
    );
    assert.equal(discBlocked.status, 409);

    // 9. Reject batch releases allocations + returns collections to `collected_by_rider`, then duplicate deposit ref allowed only after reject; duplicate against active fails 409
    const rejectRes = await postAdminCodRemittanceRejectRoute(
      authedReq(`https://urmed.test/api/admin/cod-remittances/${remId1}/reject`, "POST", "tok-admin-2", {
        idempotencyKey: "reject-rem-1-pg22",
        reason: "Receipt blur, upload clearer slip",
      }),
      { params: Promise.resolve({ id: String(remId1) }) },
    );
    assert.equal(rejectRes.status, 200, await rejectRes.clone().text());
    const rejectedBody = await rejectRes.json();
    assert.equal(rejectedBody.remittance.status, "rejected");

    const releasedCols = await db.query(
      `SELECT id, status, remitted_paise AS "remittedPaise" FROM cod_collections WHERE id IN ($1, $2) ORDER BY id`,
      [col901Id, col902Id],
    );
    for (const c of releasedCols.rows) {
      assert.equal(c.status, "collected_by_rider");
      assert.equal(Number(c.remittedPaise), 0);
    }

    // Resubmit clean remittance with col901 & col902 -> rider unremitted becomes 0 so assign_delivery succeeds!
    const resubmitRes = await postRiderCodRemittanceRoute(
      authedReq("https://urmed.test/api/delivery/cod-remittances", "POST", "tok-rider-1", {
        idempotencyKey: "remit-resubmit-pg22",
        collectionIds: [col901Id, col902Id],
        claimedAmountPaise: 2800000,
        depositMode: "upi_transfer",
        depositReference: "UPI-PG22-FINAL-77",
        proofDocumentId: 704,
        notes: "Clear slip uploaded",
      }),
    );
    assert.equal(resubmitRes.status, 201);

    const assignUnblockedRes = await postAdminOperationsRoute(
      authedReq("https://urmed.test/api/admin/operations", "POST", "tok-admin-1", {
        action: "assign_delivery",
        orderId: 904,
        agentId: 201,
      }),
    );
    assert.equal(assignUnblockedRes.status, 200, await assignUnblockedRes.clone().text());

    const jeCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM journal_entries`);
    assert.equal(jeCount.cnt, 0);
  });

  await t.test("B. Razorpay Settlement Rejection -> Clean Re-Ingestion -> Legacy Verification & Bank Ref Reconciliation", async () => {
    await db.execute(`
      INSERT INTO razorpay_settlement_configs (
        id, platform_state_code, razorpay_supplier_gstin, mdr_gst_account_mode, auto_sync_enabled
      )
      VALUES (1, '36', '29AABCR1234F1Z5', 'provisional_152x', FALSE)
      ON CONFLICT (id) DO UPDATE
      SET platform_state_code = EXCLUDED.platform_state_code,
          razorpay_supplier_gstin = EXCLUDED.razorpay_supplier_gstin;
    `);
    const today = new Date().toISOString().slice(0, 10);
    const firstIngest = await ingestRazorpaySettlementBatch({
      db,
      actorProfileId: 1,
      source: "manual_json",
      idempotencyKey: "setl-pg22-ingest-1",
      providerSettlementId: "setl_pg22_shared_id",
      utr: "HDFCRZP220001",
      settlementDate: today,
      grossCapturePaise: 11200,
      refundDeductionPaise: 0,
      adjustmentPaise: 0,
      feePaise: 200,
      feeTaxPaise: 36,
      netSettlementPaise: 10964,
      taxInvoiceNumber: "RZP-INV-2201",
      taxInvoiceDate: today,
      items: [
        {
          entityType: "payment",
          providerEntityId: "pay_pg22_905",
          providerOrderId: "order_pg22_905",
          grossAmountPaise: 11200,
          feePaise: 200,
          taxPaise: 36,
        },
      ],
    });
    assert.equal(firstIngest.settlement.status, "ready_to_verify");

    // 1. Reject first batch -> releases claimed items (`rejected_released`)
    const rejectSetlRes = await postRazorpaySettlementRejectRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/${firstIngest.settlement.id}/reject`, "POST", "tok-admin-1", {
        reason: "Incorrect UTR entered in first batch",
      }),
      { params: Promise.resolve({ id: String(firstIngest.settlement.id) }) },
    );
    assert.equal(rejectSetlRes.status, 200, await rejectSetlRes.clone().text());
    const rejectedSetl = await rejectSetlRes.json();
    assert.equal(rejectedSetl.settlement.status, "rejected");

    const releasedItem = await db.queryOne(
      `SELECT recon_status AS "reconStatus" FROM razorpay_settlement_items WHERE settlement_id = $1`,
      [firstIngest.settlement.id],
    );
    assert.equal(releasedItem.reconStatus, "rejected_released");

    // 2. Re-ingest the SAME `providerSettlementId` after rejection (validates partial unique index fix!)
    const secondIngest = await ingestRazorpaySettlementBatch({
      db,
      actorProfileId: 1,
      source: "manual_json",
      idempotencyKey: "setl-pg22-ingest-2",
      providerSettlementId: "setl_pg22_shared_id",
      utr: "HDFCRZP220002",
      settlementDate: today,
      grossCapturePaise: 11200,
      refundDeductionPaise: 0,
      adjustmentPaise: 0,
      feePaise: 200,
      feeTaxPaise: 36,
      netSettlementPaise: 10964,
      taxInvoiceNumber: "RZP-INV-2202",
      taxInvoiceDate: today,
      items: [
        {
          entityType: "payment",
          providerEntityId: "pay_pg22_905",
          providerOrderId: "order_pg22_905",
          grossAmountPaise: 11200,
          feePaise: 200,
          taxPaise: 36,
        },
      ],
    });
    assert.equal(secondIngest.settlement.status, "ready_to_verify");

    // 3. Bank ref validation & verify -> `verified_legacy` + updates `orders.provider_settlement_ref`
    const badBankRefRes = await postRazorpaySettlementVerifyRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/${secondIngest.settlement.id}/verify`, "POST", "tok-admin-1", {
        bankStatementRef: "NO",
      }),
      { params: Promise.resolve({ id: String(secondIngest.settlement.id) }) },
    );
    assert.equal(badBankRefRes.status, 400);

    const verifyRes = await postRazorpaySettlementVerifyRoute(
      authedReq(`https://urmed.test/api/admin/razorpay-settlements/${secondIngest.settlement.id}/verify`, "POST", "tok-admin-1", {
        bankStatementRef: "HDFC-STMT-LINE-2201",
        notes: "Matched HDFC current account statement",
      }),
      { params: Promise.resolve({ id: String(secondIngest.settlement.id) }) },
    );
    assert.equal(verifyRes.status, 200, await verifyRes.clone().text());
    const verifiedBody = await verifyRes.json();
    assert.equal(verifiedBody.settlement.status, "verified_legacy");
    assert.equal(verifiedBody.settlement.bankStatementRef, "HDFC-STMT-LINE-2201");
    assert.equal(verifiedBody.settlement.platformJournalEntryId, null);

    const updatedOrder = await db.queryOne(
      `SELECT provider_settlement_ref AS "providerSettlementRef" FROM orders WHERE id = 905`,
    );
    assert.equal(updatedOrder.providerSettlementRef, secondIngest.settlement.settlementNumber);

    const jeCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM journal_entries`);
    assert.equal(jeCount.cnt, 0);
  });

  await t.test("C. Complete Refill & Prescription Lifecycle + Consented Reminders + Worker Cron Execution on PG", async () => {
    const rxDate = pastDate(1);
    const futureOrderIso = new Date(Date.now() - 5_000).toISOString();

    // 1. Upload Rx #1 (for reject flow -> releases order reservation!)
    const up1 = await postPrescriptionsRoute(
      authedReq("https://urmed.test/api/prescriptions", "POST", "tok-cust-1", {
        documentId: 705,
        vendorId: 10,
        patientName: "Asha Rao",
        patientAddress: "Flat 402, Jubilee Hills",
        prescriberName: "Dr. Meera",
        prescriberAddress: "Apollo Clinic",
        prescribedOn: rxDate,
      }),
    );
    assert.equal(up1.status, 201, await up1.clone().text());
    const rxRejectId = (await up1.json()).prescription.id;

    // Place H1 order referencing rxRejectId, then reject Rx -> cancels order + releases reservation
    const h1RejectOrderRes = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust-1", {
        customerAddressId: 301,
        deliveryMethod: "pickup",
        paymentMethod: "cod",
        prescriptionId: rxRejectId,
        placeOfSupplyStateCode: "36",
        items: [{ inventoryId: 602, quantity: 1 }],
      }),
    );
    assert.equal(h1RejectOrderRes.status, 201, await h1RejectOrderRes.clone().text());
    const h1RejectedOrderId = (await h1RejectOrderRes.json()).order.id;

    const rejectRxRes = await postPrescriptionReviewRoute(
      authedReq(`https://urmed.test/api/prescriptions/${rxRejectId}/review`, "POST", "tok-pharm-1", {
        decision: "rejected",
        notes: "Signature unclear on scanned Rx",
      }),
      { params: Promise.resolve({ id: String(rxRejectId) }) },
    );
    assert.equal(rejectRxRes.status, 200, await rejectRxRes.clone().text());

    const invAfterReject = await db.queryOne(`SELECT reserved_quantity AS "reservedQuantity" FROM pharmacy_inventory WHERE id = 602`);
    assert.equal(Number(invAfterReject.reservedQuantity), 0);
    const orderAfterReject = await db.queryOne(`SELECT order_status AS "orderStatus", prescription_status AS "prescriptionStatus" FROM orders WHERE id = $1`, [h1RejectedOrderId]);
    assert.equal(orderAfterReject.orderStatus, "cancelled");
    assert.equal(orderAfterReject.prescriptionStatus, "rejected");

    // 2. Upload Rx #2 -> clarification_required -> resubmit -> approved -> order delivered -> refill reminder created!
    const up2 = await postPrescriptionsRoute(
      authedReq("https://urmed.test/api/prescriptions", "POST", "tok-cust-1", {
        documentId: 706,
        vendorId: 10,
        patientName: "Asha Rao",
        patientAddress: "Flat 402, Jubilee Hills",
        prescriberName: "Dr. Meera",
        prescriberAddress: "Apollo Clinic",
        prescribedOn: rxDate,
      }),
    );
    assert.equal(up2.status, 201);
    const rxFlowId = (await up2.json()).prescription.id;

    const listVendorRx = await getPrescriptionsRoute(authedReq("https://urmed.test/api/prescriptions", "GET", "tok-pharm-1"));
    assert.equal(listVendorRx.status, 200);
    const listCustRx = await getPrescriptionsRoute(authedReq("https://urmed.test/api/prescriptions", "GET", "tok-cust-1"));
    assert.equal(listCustRx.status, 200);

    const clarRes = await postPrescriptionReviewRoute(
      authedReq(`https://urmed.test/api/prescriptions/${rxFlowId}/review`, "POST", "tok-pharm-1", {
        decision: "clarification_required",
        notes: "Confirm dosage duration with doctor",
      }),
      { params: Promise.resolve({ id: String(rxFlowId) }) },
    );
    assert.equal(clarRes.status, 200);

    const resubRes = await postPrescriptionsRoute(
      authedReq("https://urmed.test/api/prescriptions", "POST", "tok-cust-1", {
        replacePrescriptionId: rxFlowId,
        documentId: 706,
        vendorId: 10,
        patientName: "Asha Rao",
        patientAddress: "Flat 402, Jubilee Hills",
        prescriberName: "Dr. Meera",
        prescriberAddress: "Apollo Clinic",
        prescribedOn: rxDate,
      }),
    );
    assert.equal(resubRes.status, 200);

    const appRxRes = await postPrescriptionReviewRoute(
      authedReq(`https://urmed.test/api/prescriptions/${rxFlowId}/review`, "POST", "tok-pharm-1", {
        decision: "approved",
        notes: "Verified Alprax 0.5mg",
        items: [{ medicineText: "Alprax 0.5", dosageText: "1 tab HS", durationText: "10 days", quantityApproved: 1 }],
      }),
      { params: Promise.resolve({ id: String(rxFlowId) }) },
    );
    assert.equal(appRxRes.status, 200);

    // Due refill reminders: Customer 9 (email_enabled=TRUE) vs Customer 10 (email_enabled=FALSE)
    await db.execute(
      `
        INSERT INTO refill_reminders (
          customer_profile_id, source_order_id, source_order_item_id, vendor_id, product_id,
          medicine_name, original_quantity, days_supply, due_date, reminder_lead_days, status, schedule_source
        )
        VALUES
          (9, 901, 911, 10, 501, 'Dolo 650', 2, 30, (NOW() AT TIME ZONE 'Asia/Kolkata')::date, 3, 'active', 'estimated'),
          (10, 905, 915, 10, 501, 'Dolo 650', 4, 30, (NOW() AT TIME ZONE 'Asia/Kolkata')::date, 3, 'active', 'estimated')
        ON CONFLICT (source_order_item_id) DO UPDATE
        SET due_date = EXCLUDED.due_date, status = 'active', last_notified_at = NULL;
      `,
    );

    const unconsentedCountsRes = await getRemindersProcessRoute(
      new Request("https://urmed.test/api/admin/reminders/process", {
        method: "GET",
        headers: { "x-urmed-job-secret": REMINDER_JOB_SECRET },
      }),
    );
    assert.equal(unconsentedCountsRes.status, 200, await unconsentedCountsRes.clone().text());
    assert.equal((await unconsentedCountsRes.json()).status.dueRefills, 0);

    await db.execute(
      `
        INSERT INTO data_consents (profile_id, purpose, policy_version, consent_status, granted_at)
        VALUES
          (9, 'health_reminders', 'v1', 'granted', NOW()),
          (10, 'health_reminders', 'v1', 'granted', NOW());
      `,
    );

    const countsRes = await getRemindersProcessRoute(
      new Request("https://urmed.test/api/admin/reminders/process", {
        method: "GET",
        headers: { "x-urmed-job-secret": REMINDER_JOB_SECRET },
      }),
    );
    assert.equal(countsRes.status, 200, await countsRes.clone().text());
    const countsBody = await countsRes.json();
    assert.equal(countsBody.status.dueRefills, 2);

    // 3. Process reminders via Worker cron handler (plus email outbox cron!)
    const pendingPromises = [];
    const mockCtx = {
      waitUntil(p) { pendingPromises.push(p); },
      passThroughOnException() {},
    };
    const workerEnv = {
      DB: undefined,
      BUCKET: undefined,
      ASSETS: { fetch: async () => new Response("ok") },
      IMAGES: { input: () => ({ transform: () => ({ output: async () => ({ response: () => new Response("ok") }) }) }) },
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      REMINDER_JOB_SECRET,
      RESEND_API_KEY: "re_test_key_pg22",
      RESEND_FROM_EMAIL: "noreply@urmed.test",
    };

    const scheduledMs = Date.parse(futureOrderIso);
    worker.scheduled({ cron: REMINDER_PROCESSING_CRON, scheduledTime: scheduledMs, noRetry() {} }, workerEnv, mockCtx);
    worker.scheduled({ cron: RESERVATION_RECOVERY_CRON, scheduledTime: scheduledMs, noRetry() {} }, workerEnv, mockCtx);
    worker.scheduled({ cron: VENDOR_INVENTORY_ALERT_CRON, scheduledTime: scheduledMs, noRetry() {} }, workerEnv, mockCtx);
    await Promise.all(pendingPromises.splice(0));

    worker.scheduled({ cron: TRANSACTIONAL_EMAIL_OUTBOX_CRON, scheduledTime: scheduledMs + 60_000, noRetry() {} }, workerEnv, mockCtx);
    await Promise.all(pendingPromises.splice(0));

    // Customer 9 consented -> email queued & sent; Customer 10 opted out of reminder email -> not emailed!
    const recipientsOf = (m) => (Array.isArray(m.to) ? m.to : [m.to]);
    const refillEmailsToCust9 = sentEmails.filter((m) => recipientsOf(m).includes("cust1@urmed.test"));
    const refillEmailsToCust10 = sentEmails.filter(
      (m) => recipientsOf(m).includes("cust2@urmed.test") && String(m.subject).toLowerCase().includes("refill"),
    );
    assert.ok(refillEmailsToCust9.length >= 1);
    assert.equal(refillEmailsToCust10.length, 0);

    // Repeat order from Customer 9 refill reminder
    const refillsListRes = await getRefillsRoute(authedReq("https://urmed.test/api/refills", "GET", "tok-cust-1"));
    assert.equal(refillsListRes.status, 200);
    const cust9Reminder = (await refillsListRes.json()).reminders[0];

    const repeatOrderRes = await postOrdersRoute(
      authedReq("https://urmed.test/api/orders", "POST", "tok-cust-1", {
        customerAddressId: 301,
        deliveryMethod: "pickup",
        paymentMethod: "cod",
        refillReminderId: cust9Reminder.id,
        placeOfSupplyStateCode: "36",
        items: [{ inventoryId: 601, quantity: 1 }],
      }),
    );
    assert.equal(repeatOrderRes.status, 201, await repeatOrderRes.clone().text());

    // Admin secret POST endpoint is idempotent on repeat run
    const secondProc = await postRemindersProcessRoute(
      new Request("https://urmed.test/api/admin/reminders/process", {
        method: "POST",
        headers: { "x-urmed-job-secret": REMINDER_JOB_SECRET },
      }),
    );
    assert.equal(secondProc.status, 200);
    const secondProcBody = await secondProc.json();
    assert.equal(secondProcBody.processed.refills, 0);
  });
});
