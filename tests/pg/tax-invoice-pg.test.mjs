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

const {
  TaxInvoiceError,
  getCustomerTaxInvoice,
  getVendorTaxInvoice,
  issueOfflineTaxInvoice,
  issueOnlineTaxInvoice,
} = await import("../../lib/tax-invoice.ts");
const { GET: getCustomerInvoiceRoute } = await import(
  "../../app/api/customer/invoices/[id]/route.ts"
);
const { GET: getVendorInvoiceRoute } = await import(
  "../../app/api/vendor/invoices/[id]/route.ts"
);
const { GET: getCustomerOrderDetailRoute } = await import(
  "../../app/api/customer/orders/[id]/route.ts"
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

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.tax-invoice-pg-test.invalid";
const SUPABASE_ANON_KEY = "tax-invoice-pg-test-anon-key";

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

function authedReq(url, token, method = "GET", body = undefined) {
  return new Request(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "cf-ray": "ray-pg-impl-19",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

test("PG-IMPL-19 Tax Invoice Generation, Triggers, Immutability, Routes, PDF & Ownership on PostgreSQL 16", async (t) => {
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
    ["tok-cust-1", "auth-cust-1", "cust1@urmed.test", "+919000000002"],
    ["tok-cust-2", "auth-cust-2", "cust2@urmed.test", "+919000000003"],
    ["tok-owner-1", "auth-owner-1", "owner1@urmed.test", "+919000000004"],
    ["tok-sales-1", "auth-sales-1", "sales1@urmed.test", "+919000000005"],
    ["tok-inv-1", "auth-inv-1", "inv1@urmed.test", "+919000000006"],
    ["tok-owner-2", "auth-owner-2", "owner2@urmed.test", "+919000000007"],
  ]) {
    mockUsers.set(tok, {
      id,
      email,
      phone,
      email_confirmed_at: "2026-09-01T00:00:00.000Z",
      phone_confirmed_at: "2026-09-01T00:00:00.000Z",
    });
  }

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (1, 'auth-admin', 'admin', 'Admin One', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-cust-1', 'customer', 'Customer One', 'cust1@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-cust-2', 'customer', 'Customer Two', 'cust2@urmed.test', '9000000003', TRUE, TRUE, 'active'),
      (4, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-sales-1', 'vendor', 'Counter Sales Staff', 'sales1@urmed.test', '9000000005', TRUE, TRUE, 'active'),
      (6, 'auth-inv-1', 'vendor', 'Inventory Only Staff', 'inv1@urmed.test', '9000000006', TRUE, TRUE, 'active'),
      (7, 'auth-owner-2', 'vendor', 'Owner Two', 'owner2@urmed.test', '9000000007', TRUE, TRUE, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, phone, email,
      gst_number, address, home_delivery, registration_status, approval_status, compliance_status
    )
    VALUES
      (10, 4, 'Jubilee Hub Pharmacy', 'Owner One', '9000000004', 'owner1@urmed.test', '36ABCDE1234F1Z5', 'Road No 36, Jubilee Hills, Hyderabad 500033', TRUE, 'submitted', 'approved', 'verified'),
      (11, 7, 'Hitech Second Pharmacy', 'Owner Two', '9000000007', 'owner2@urmed.test', '27FGHIJ5678K1Z2', 'Plot 12, Hitech City, Pune 411057', TRUE, 'submitted', 'approved', 'verified');

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 5, 'pharmacist_cashier', '["sale.write","order.read"]'::jsonb, 'active'),
      (10, 6, 'inventory_manager', '["inventory.read","inventory.write"]'::jsonb, 'active');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified'),
      (11, 'DL-MH-101', 'Form 20/21', 'MH FDA', '2025-01-01', '2029-12-31', 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES
      (10, 4, 'Owner One Pharm', 'TS Pharmacy Council', 'REG-100', '2025-01-01', '2029-12-31', 'verified', TRUE),
      (11, 7, 'Owner Two Pharm', 'MH Pharmacy Council', 'REG-101', '2025-01-01', '2029-12-31', 'verified', TRUE);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES
      (10, 'Jubilee Hub', 'Road No 36, Jubilee Hills, Hyderabad 500033', '17.431800', '78.407300', TRUE, TRUE, 5, 'published'),
      (11, 'Hitech Pharmacy', 'Plot 12, Hitech City, Pune 411057', '18.590000', '73.740000', TRUE, TRUE, 5, 'published');

    INSERT INTO dosage_forms (id, code, slug, name, sort_order) VALUES (1, 'TAB', 'tablet', 'Tablet', 1);
    INSERT INTO categories (id, name) VALUES (1, 'Analgesics');

    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('categories', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('dosage_forms', 'id'), 10, true);
  `);

  const mReq = await postVendorManufacturers(
    authedReq("https://urmed.test/api/vendor/manufacturers", "tok-owner-1", "POST", {
      requestType: "new",
      proposedName: "Apex Pharma",
    }),
  );
  assert.equal(mReq.status, 201);
  const mApp = await patchAdminManufacturers(
    authedReq("https://urmed.test/api/admin/manufacturers", "tok-admin", "PATCH", {
      id: (await mReq.json()).request.id,
      action: "approve",
      reason: "Verified incorporated manufacturer",
    }),
  );
  assert.equal(mApp.status, 200);
  const mfrId = (await mApp.json()).manufacturer.manufacturerId;

  await db.execute(
    `
    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, manufacturer, manufacturer_id,
      dosage_form_id, gst_percent, hsn_code, drug_schedule, governance_status, active, source
    )
    VALUES
      (1, 1001, 1, 'Dolo 650mg Tablet', 'dolo 650mg tablet', 'Apex Pharma', $1, 1, 12, '30049099', 'OTC', 'approved', TRUE, 'manual'),
      (2, 1002, 1, 'Bandage Roll 5cm', 'bandage roll 5cm', 'Apex Pharma', $1, 1, 5, '30059040', 'OTC', 'approved', TRUE, 'manual')
    `,
    [mfrId],
  );
  await db.execute(`
    INSERT INTO pharmacy_inventory (
      id, vendor_id, product_id, batch_number, expiry_date,
      purchase_price_paise, sale_price_paise, mrp_paise, quantity, gst_percent, active
    )
    VALUES
      (1, 10, 1, 'B-DOLO-01', '2028-06-30', 1800, 2500, 3000, 50, 12, TRUE),
      (2, 10, 2, 'B-BAND-01', '2028-12-31', 800, 1000, 1200, 40, 5, TRUE),
      (3, 11, 1, 'B-DOLO-V2', '2028-09-30', 1800, 2500, 3000, 30, 12, TRUE);
  `);

  // Seed online orders:
  // Order 100: delivered + paid (eligible, 2 lines: 1 dated expiry + 1 NULL expiry, with discount + CGST/SGST + delivery fee)
  // Order 101: delivered + paid (eligible, IGST case for concurrency test)
  // Order 102: out_for_delivery + paid (ineligible: undelivered)
  // Order 103: delivered + pending (ineligible: unpaid)
  // Order 104: delivered + paid (used for rollback test then GL-blocked test)
  await db.execute(`
    INSERT INTO orders (
      id, order_number, customer_profile_id, vendor_id, order_type,
      subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status,
      place_of_supply_state_code, customer_name, customer_phone, delivery_address,
      inventory_status, delivered_at
    )
    VALUES
      (100, 'ORD-2026-1001', 2, 10, 'online', 6300, 622, 3000, 9922, 'online', 'paid', 'pharmacy', 'delivered', 'delivered', '36', 'Customer One', '9000000002', 'Flat 4B, Banjara Hills, Hyderabad', 'committed', NOW()),
      (101, 'ORD-2026-1002', 3, 10, 'online', 5000, 600, 0, 5600, 'online', 'paid', 'pickup', 'delivered', 'delivered', '27', 'Customer Two', '9000000003', 'Pickup counter', 'committed', NOW()),
      (102, 'ORD-2026-1003', 2, 10, 'online', 2500, 300, 0, 2800, 'online', 'paid', 'pharmacy', 'confirmed', 'out_for_delivery', '36', 'Customer One', '9000000002', 'Flat 4B, Banjara Hills, Hyderabad', 'committed', NULL),
      (103, 'ORD-2026-1004', 2, 10, 'online', 2500, 300, 0, 2800, 'cod', 'pending', 'pharmacy', 'delivered', 'delivered', '36', 'Customer One', '9000000002', 'Flat 4B, Banjara Hills, Hyderabad', 'committed', NOW()),
      (104, 'ORD-2026-1005', 2, 10, 'online', 2500, 300, 0, 2800, 'online', 'paid', 'pickup', 'delivered', 'delivered', '36', 'Customer One', '9000000002', 'Pickup counter', 'committed', NOW());

    INSERT INTO order_items (
      id, order_id, inventory_id, product_id, product_name, batch_number, expiry_date,
      quantity, paid_quantity, free_quantity, unit_price_paise, gst_percent, hsn_code,
      taxable_paise, cgst_paise, sgst_paise, igst_paise, discount_paise, line_total_paise
    )
    VALUES
      (1001, 100, 1, 1, 'Dolo 650mg Tablet', 'B-DOLO-01', '2028-06-30', 2, 2, 0, 2500, 12, '30049099', 4500, 270, 270, 0, 500, 5040),
      (1002, 100, 2, 2, 'Bandage Roll 5cm', 'B-BAND-01', NULL, 2, 2, 0, 1000, 5, '30059040', 1800, 41, 41, 0, 200, 1882),
      (1003, 101, 1, 1, 'Dolo 650mg Tablet', 'B-DOLO-01', '2028-06-30', 2, 2, 0, 2500, 12, '30049099', 5000, 0, 0, 600, 0, 5600),
      (1004, 102, 1, 1, 'Dolo 650mg Tablet', 'B-DOLO-01', '2028-06-30', 1, 1, 0, 2500, 12, '30049099', 2500, 150, 150, 0, 0, 2800),
      (1005, 103, 1, 1, 'Dolo 650mg Tablet', 'B-DOLO-01', '2028-06-30', 1, 1, 0, 2500, 12, '30049099', 2500, 150, 150, 0, 0, 2800),
      (1006, 104, 1, 1, 'Dolo 650mg Tablet', 'B-DOLO-01', '2028-06-30', 1, 1, 0, 2500, 12, '30049099', 2500, 150, 150, 0, 0, 2800);

    INSERT INTO offline_sales (
      id, sale_number, vendor_id, customer_profile_id, customer_name, customer_phone,
      idempotency_key, request_fingerprint,
      gross_paise, subtotal_paise, tax_paise, discount_paise,
      cgst_paise, sgst_paise, igst_paise, total_paise,
      payment_mode, buyer_gstin, place_of_supply_state_code, created_by_profile_id
    )
    VALUES
      (200, 'POS-2026-2001', 10, NULL, 'Walk-in Counter Guest', '9888888888', 'idem-pos-2001', repeat('a', 64), 2500, 2500, 300, 0, 150, 150, 0, 2800, 'cash', '', '36', 4),
      (201, 'POS-2026-2002', 11, NULL, 'Clinic Buyer', '9777777777', 'idem-pos-2002', repeat('b', 64), 2500, 2500, 300, 0, 150, 150, 0, 2800, 'upi', '27AAAAC1234A1Z5', '27', 7),
      (202, 'POS-2026-2003', 10, NULL, 'Blocked Sale Guest', '9666666666', 'idem-pos-2003', repeat('c', 64), 2500, 2500, 300, 0, 150, 150, 0, 2800, 'card', '', '36', 4);

    INSERT INTO offline_sale_items (
      id, offline_sale_id, inventory_id, product_id, batch_number, expiry_date,
      quantity, paid_quantity, free_quantity, product_name, unit_price_paise, gst_percent,
      hsn_code, mrp_paise, discount_paise, cgst_paise, sgst_paise, igst_paise,
      prescription_required, drug_schedule, taxable_paise, tax_paise, line_total_paise
    )
    VALUES
      (2001, 200, 1, 1, 'B-DOLO-01', '2028-06-30', 1, 1, 0, 'Dolo 650mg Tablet', 2500, 12, '30049099', 3000, 0, 150, 150, 0, FALSE, 'OTC', 2500, 300, 2800),
      (2002, 201, 3, 1, 'B-DOLO-V2', '2028-09-30', 1, 1, 0, 'Dolo 650mg Tablet', 2500, 12, '30049099', 3000, 0, 150, 150, 0, FALSE, 'OTC', 2500, 300, 2800),
      (2003, 202, 1, 1, 'B-DOLO-01', '2028-06-30', 1, 1, 0, 'Dolo 650mg Tablet', 2500, 12, '30049099', 3000, 0, 150, 150, 0, FALSE, 'OTC', 2500, 300, 2800);
  `);

  // 1. Online invoice issuance: header, trigger-populated lines, nullable expiry_date, BIGINT numbers, orders.invoice_id, audit hash chain
  const issuedOnline100 = await issueOnlineTaxInvoice({
    db,
    orderId: 100,
    issuedByProfileId: 4,
    requestId: "req-online-100",
  });
  assert.equal(issuedOnline100.duplicate, false);
  const inv100 = issuedOnline100.invoice;
  assert.equal(inv100.invoiceNumber, "GST-ORD-2026-1001");
  assert.equal(inv100.sourceType, "online_order");
  assert.equal(inv100.sourceId, 100);
  assert.equal(inv100.vendorId, 10);
  assert.equal(inv100.currency, "INR");
  assert.equal(inv100.snapshotVersion, 1);
  assert.match(inv100.issuedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);

  assert.equal(typeof inv100.grossPaise, "number");
  assert.equal(inv100.grossPaise, 7000);
  assert.equal(inv100.discountPaise, 700);
  assert.equal(inv100.subtotalPaise, 6300);
  assert.equal(inv100.cgstPaise, 311);
  assert.equal(inv100.sgstPaise, 311);
  assert.equal(inv100.igstPaise, 0);
  assert.equal(inv100.deliveryFeePaise, 3000);
  assert.equal(inv100.totalPaise, 9922);

  assert.equal(inv100.lines.length, 2);
  assert.equal(inv100.lines[0].lineNumber, 1);
  assert.equal(inv100.lines[0].expiryDate, "2028-06-30");
  assert.equal(inv100.lines[0].grossPaise, 5000);
  assert.equal(inv100.lines[0].discountPaise, 500);
  assert.equal(inv100.lines[0].taxablePaise, 4500);
  assert.equal(inv100.lines[0].lineTotalPaise, 5040);

  assert.equal(inv100.lines[1].lineNumber, 2);
  assert.equal(inv100.lines[1].expiryDate, "");
  assert.equal(inv100.lines[1].grossPaise, 2000);
  assert.equal(inv100.lines[1].discountPaise, 200);
  assert.equal(inv100.lines[1].taxablePaise, 1800);
  assert.equal(inv100.lines[1].lineTotalPaise, 1882);

  const order100Row = await db.queryOne(`SELECT invoice_id AS "invoiceId" FROM orders WHERE id = 100`);
  assert.equal(Number(order100Row.invoiceId), inv100.id);

  // 2. Offline sale invoice issuance + hash chain continuation on vendor 10
  const issuedOffline200 = await issueOfflineTaxInvoice({
    db,
    saleNumber: "POS-2026-2001",
    issuedByProfileId: 5,
    requestId: "req-offline-200",
  });
  assert.equal(issuedOffline200.duplicate, false);
  const inv200 = issuedOffline200.invoice;
  assert.equal(inv200.invoiceNumber, "GST-POS-2026-2001");
  assert.equal(inv200.sourceType, "offline_sale");
  assert.equal(inv200.sourceId, 200);
  assert.equal(inv200.lines.length, 1);
  assert.equal(inv200.lines[0].expiryDate, "2028-06-30");
  assert.equal(inv200.totalPaise, 2800);

  const { rows: vendor10Audits } = await db.query(
    `SELECT id, action, entity_type AS "entityType", entity_id AS "entityId",
            previous_event_hash AS "previousHash", event_hash AS "eventHash"
     FROM audit_events
     WHERE vendor_id = 10 AND entity_type = 'tax_invoice'
     ORDER BY id`,
  );
  assert.equal(vendor10Audits.length, 2);
  assert.equal(vendor10Audits[0].action, "tax_invoice.issued");
  assert.equal(vendor10Audits[0].entityId, String(inv100.id));
  assert.equal(vendor10Audits[1].entityId, String(inv200.id));
  assert.equal(vendor10Audits[1].previousHash, vendor10Audits[0].eventHash);

  // 3. Concurrency & idempotent duplicate handling
  const onlineRace = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      issueOnlineTaxInvoice({
        db,
        orderId: 101,
        issuedByProfileId: 4,
        requestId: `req-race-online-${idx}`,
      }),
    ),
  );
  assert.equal(onlineRace.filter((r) => !r.duplicate).length, 1);
  assert.equal(onlineRace.filter((r) => r.duplicate).length, 4);
  const raceOnlineIds = new Set(onlineRace.map((r) => r.invoice.id));
  assert.equal(raceOnlineIds.size, 1);
  const inv101 = onlineRace[0].invoice;
  assert.equal(inv101.invoiceNumber, "GST-ORD-2026-1002");
  assert.equal(inv101.igstPaise, 600);
  assert.equal(inv101.cgstPaise, 0);

  const race101AuditCount = await db.queryOne(
    `SELECT COUNT(*)::int AS cnt FROM audit_events WHERE entity_type = 'tax_invoice' AND entity_id = $1`,
    [String(inv101.id)],
  );
  assert.equal(race101AuditCount.cnt, 1);

  const offlineRace = await Promise.all(
    Array.from({ length: 3 }, (_, idx) =>
      issueOfflineTaxInvoice({
        db,
        saleNumber: "POS-2026-2002",
        issuedByProfileId: 7,
        requestId: `req-race-offline-${idx}`,
      }),
    ),
  );
  assert.equal(offlineRace.filter((r) => !r.duplicate).length, 1);
  assert.equal(offlineRace.filter((r) => r.duplicate).length, 2);
  assert.equal(new Set(offlineRace.map((r) => r.invoice.id)).size, 1);
  const inv201 = offlineRace[0].invoice;
  assert.equal(inv201.buyerGstin, "27AAAAC1234A1Z5");

  // 4. Ineligible & missing source errors
  await assert.rejects(
    () => issueOnlineTaxInvoice({ db, orderId: 102, issuedByProfileId: 4 }),
    (err) => err instanceof TaxInvoiceError && err.status === 409,
  );
  await assert.rejects(
    () => issueOnlineTaxInvoice({ db, orderId: 103, issuedByProfileId: 4 }),
    (err) => err instanceof TaxInvoiceError && err.status === 409,
  );
  await assert.rejects(
    () => issueOnlineTaxInvoice({ db, orderId: 99999, issuedByProfileId: 4 }),
    (err) => err instanceof TaxInvoiceError && err.status === 404,
  );
  await assert.rejects(
    () => issueOfflineTaxInvoice({ db, saleNumber: "POS-DOES-NOT-EXIST", issuedByProfileId: 4 }),
    (err) => err instanceof TaxInvoiceError && err.status === 404,
  );

  // 5. Customer & Vendor retrieval API routes (HTML, PDF, headers, RBAC, tenant isolation, order details)
  const custHtmlRes = await getCustomerInvoiceRoute(
    authedReq(`https://urmed.test/api/customer/invoices/${inv100.id}?format=html`, "tok-cust-1"),
    { params: Promise.resolve({ id: String(inv100.id) }) },
  );
  assert.equal(custHtmlRes.status, 200);
  assert.equal(custHtmlRes.headers.get("x-frame-options"), "DENY");
  assert.equal(custHtmlRes.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.match(custHtmlRes.headers.get("content-security-policy") ?? "", /^default-src 'none'/);
  const htmlBody = await custHtmlRes.text();
  assert.match(htmlBody, /GST-ORD-2026-1001/);
  assert.match(htmlBody, /Dolo 650mg Tablet/);
  assert.match(htmlBody, /Bandage Roll 5cm/);
  assert.match(htmlBody, /B-DOLO-01/);
  assert.match(htmlBody, /30049099/);

  const custPdfRes = await getCustomerInvoiceRoute(
    authedReq(`https://urmed.test/api/customer/invoices/${inv100.id}?format=pdf`, "tok-cust-1"),
    { params: Promise.resolve({ id: String(inv100.id) }) },
  );
  assert.equal(custPdfRes.status, 200);
  assert.equal(custPdfRes.headers.get("content-type"), "application/pdf");
  const pdfBytes = Buffer.from(await custPdfRes.arrayBuffer());
  assert.ok(pdfBytes.subarray(0, 8).toString("latin1").startsWith("%PDF-1.7"));
  assert.ok(pdfBytes.length > 1000);

  // Cross-customer & offline-invoice isolation & format/auth checks
  assert.equal(
    (
      await getCustomerInvoiceRoute(
        authedReq(`https://urmed.test/api/customer/invoices/${inv100.id}`, "tok-cust-2"),
        { params: Promise.resolve({ id: String(inv100.id) }) },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await getCustomerInvoiceRoute(
        authedReq(`https://urmed.test/api/customer/invoices/${inv200.id}`, "tok-cust-1"),
        { params: Promise.resolve({ id: String(inv200.id) }) },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await getCustomerInvoiceRoute(
        authedReq(`https://urmed.test/api/customer/invoices/${inv100.id}?format=xml`, "tok-cust-1"),
        { params: Promise.resolve({ id: String(inv100.id) }) },
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await getCustomerInvoiceRoute(
        authedReq(`https://urmed.test/api/customer/invoices/0`, "tok-cust-1"),
        { params: Promise.resolve({ id: "0" }) },
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await getCustomerInvoiceRoute(
        authedReq(`https://urmed.test/api/customer/invoices/${inv100.id}`, "tok-owner-1"),
        { params: Promise.resolve({ id: String(inv100.id) }) },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await getCustomerInvoiceRoute(
        authedReq(`https://urmed.test/api/customer/invoices/${inv100.id}`, null),
        { params: Promise.resolve({ id: String(inv100.id) }) },
      )
    ).status,
    401,
  );

  // Vendor retrieval: owner + sale.write staff succeed; inventory-only fails 403; cross-vendor fails 404
  const vendorPdfOnline = await getVendorInvoiceRoute(
    authedReq(`https://urmed.test/api/vendor/invoices/${inv100.id}`, "tok-sales-1"),
    { params: Promise.resolve({ id: String(inv100.id) }) },
  );
  assert.equal(vendorPdfOnline.status, 200);
  const vendorHtmlOffline = await getVendorInvoiceRoute(
    authedReq(`https://urmed.test/api/vendor/invoices/${inv200.id}?format=html`, "tok-owner-1"),
    { params: Promise.resolve({ id: String(inv200.id) }) },
  );
  assert.equal(vendorHtmlOffline.status, 200);
  assert.match(await vendorHtmlOffline.text(), /GST-POS-2026-2001/);

  assert.equal(
    (
      await getVendorInvoiceRoute(
        authedReq(`https://urmed.test/api/vendor/invoices/${inv100.id}`, "tok-inv-1"),
        { params: Promise.resolve({ id: String(inv100.id) }) },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await getVendorInvoiceRoute(
        authedReq(`https://urmed.test/api/vendor/invoices/${inv100.id}`, "tok-owner-2"),
        { params: Promise.resolve({ id: String(inv100.id) }) },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await getVendorInvoiceRoute(
        authedReq(`https://urmed.test/api/vendor/invoices/${inv100.id}`, null),
        { params: Promise.resolve({ id: String(inv100.id) }) },
      )
    ).status,
    401,
  );

  // Order detail routes expose linked invoiceId + invoiceNumber cleanly via PG
  const custOrderDetail = await getCustomerOrderDetailRoute(
    authedReq(`https://urmed.test/api/customer/orders/100`, "tok-cust-1"),
    { params: Promise.resolve({ id: "100" }) },
  );
  assert.equal(custOrderDetail.status, 200);
  const custOrderJson = await custOrderDetail.json();
  assert.equal(custOrderJson.order.invoiceId, inv100.id);
  assert.equal(custOrderJson.order.invoiceNumber, "GST-ORD-2026-1001");

  const vendorOrderDetail = await getVendorOrderDetailRoute(
    authedReq(`https://urmed.test/api/vendor/orders/100`, "tok-owner-1"),
    { params: Promise.resolve({ id: "100" }) },
  );
  assert.equal(vendorOrderDetail.status, 200);
  const vendorOrderJson = await vendorOrderDetail.json();
  assert.equal(vendorOrderJson.order.invoiceId, inv100.id);
  assert.equal(vendorOrderJson.order.invoiceNumber, "GST-ORD-2026-1001");

  // 6. Immutability triggers & transaction rollback
  await assert.rejects(
    () => db.execute(`UPDATE tax_invoices SET total_paise = 1 WHERE id = $1`, [inv100.id]),
    /immutable/i,
  );
  await assert.rejects(
    () => db.execute(`DELETE FROM tax_invoices WHERE id = $1`, [inv100.id]),
    /immutable/i,
  );
  await assert.rejects(
    () => db.execute(`UPDATE tax_invoice_lines SET quantity = 99 WHERE invoice_id = $1`, [inv100.id]),
    /immutable/i,
  );
  await assert.rejects(
    () => db.execute(`DELETE FROM tax_invoice_lines WHERE invoice_id = $1`, [inv100.id]),
    /immutable/i,
  );
  await assert.rejects(
    () =>
      db.execute(
        `INSERT INTO tax_invoice_lines (
           invoice_id, line_number, source_item_id, product_name, quantity,
           unit_price_paise, gross_paise, discount_paise, taxable_paise, gst_percent,
           cgst_paise, sgst_paise, igst_paise, line_total_paise
         ) VALUES ($1, 99, 99999, 'Bogus', 1, 100, 100, 0, 100, 0, 0, 0, 0, 100)`,
        [inv100.id],
      ),
    /immutable|invalid tax invoice line/i,
  );

  await db.execute(`
    CREATE OR REPLACE FUNCTION test_abort_invoice_audit() RETURNS trigger AS $$
    BEGIN
      IF NEW.action = 'tax_invoice.issued' THEN
        RAISE EXCEPTION 'simulated_audit_failure';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER trg_test_abort_invoice_audit
    BEFORE INSERT ON audit_events
    FOR EACH ROW EXECUTE FUNCTION test_abort_invoice_audit();
  `);

  await assert.rejects(
    () => issueOnlineTaxInvoice({ db, orderId: 104, issuedByProfileId: 4 }),
    /simulated_audit_failure/,
  );

  await db.execute(`
    DROP TRIGGER trg_test_abort_invoice_audit ON audit_events;
    DROP FUNCTION test_abort_invoice_audit();
  `);

  const rolledBackInvoice = await db.queryOne(
    `SELECT id FROM tax_invoices WHERE source_type = 'online_order' AND source_id = 104`,
  );
  assert.equal(rolledBackInvoice, null);
  const order104AfterRollback = await db.queryOne(
    `SELECT invoice_id AS "invoiceId" FROM orders WHERE id = 104`,
  );
  assert.equal(order104AfterRollback.invoiceId, null);

  // 7. GL-enabled fail-closed guard: block new issuance when GL enabled, keep historical reads working
  await db.execute(`
    INSERT INTO accounting_cutover_configs (
      entity_scope, vendor_id, cutover_date, gl_enabled, approved_by_profile_id, approval_note, activated_at
    )
    VALUES ('vendor', 10, '2026-12-01', TRUE, 1, 'PG-IMPL-19 GL guard test', NOW());
  `);

  await assert.rejects(
    () => issueOnlineTaxInvoice({ db, orderId: 104, issuedByProfileId: 4 }),
    (err) => err instanceof TaxInvoiceError && err.status === 409,
  );
  await assert.rejects(
    () => issueOfflineTaxInvoice({ db, saleNumber: "POS-2026-2003", issuedByProfileId: 4 }),
    (err) => err instanceof TaxInvoiceError && err.status === 409,
  );

  const glCount = await db.queryOne(`SELECT COUNT(*)::int AS cnt FROM journal_entries`);
  assert.equal(glCount.cnt, 0);

  // Historical reads still succeed even when GL cutover is active on vendor 10
  assert.equal((await getCustomerTaxInvoice(db, inv100.id, 2))?.invoiceNumber, "GST-ORD-2026-1001");
  assert.equal((await getVendorTaxInvoice(db, inv200.id, 10))?.invoiceNumber, "GST-POS-2026-2001");
});
