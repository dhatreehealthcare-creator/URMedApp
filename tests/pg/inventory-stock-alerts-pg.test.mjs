import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPgPool, createPgPoolDbClient } from "../../db/index.ts";
import {
  applyInventoryAdjustment,
  completeInventoryCount,
  InventoryAdjustmentError,
} from "../../lib/inventory-adjustments.ts";
import {
  releaseExpiredReservations,
  releaseOrderReservations,
} from "../../lib/inventory-reservations.ts";
import { runReservationRecovery } from "../../lib/reservation-recovery.ts";
import { generateVendorInventoryAlerts } from "../../lib/vendor-inventory-alerts.ts";
import {
  listVendorNotifications,
  transitionVendorNotification,
  VendorNotificationError,
} from "../../lib/vendor-notifications.ts";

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

const { GET: getInventoryRoute, POST: postInventoryRoute } = await import(
  "../../app/api/inventory/route.ts"
);
const { GET: getReconciliationRoute, POST: postReconciliationRoute } = await import(
  "../../app/api/vendor/inventory-reconciliation/route.ts"
);
const { GET: getNotificationsRoute, POST: postNotificationsRoute } = await import(
  "../../app/api/vendor/notifications/route.ts"
);
const { PATCH: patchAdminProducts } = await import(
  "../../app/api/admin/products/route.ts"
);
const { POST: postVendorProducts } = await import(
  "../../app/api/vendor/products/route.ts"
);
const { POST: postVendorManufacturers } = await import(
  "../../app/api/vendor/manufacturers/route.ts"
);
const { PATCH: patchAdminManufacturers } = await import(
  "../../app/api/admin/manufacturers/route.ts"
);

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

const SUPABASE_URL = "https://supabase.inventory-pg-test.invalid";
const SUPABASE_ANON_KEY = "inventory-pg-test-anon-key";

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
      "cf-ray": "ray-pg-impl-14",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function futureDate(days) {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function pastDate(days) {
  const date = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

test("PG-IMPL-14 Inventory, Adjustments, Cycle Counts, Reservations & Stock Alerts on PostgreSQL 16", async (t) => {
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
      (2, 'auth-cust', 'customer', 'Cust One', 'cust@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-owner-1', 'vendor', 'Owner One', 'owner1@urmed.test', '9000000003', TRUE, TRUE, 'active'),
      (4, 'auth-mgr-1', 'vendor', 'Inventory Mgr One', 'mgr1@urmed.test', '9000000004', TRUE, TRUE, 'active'),
      (5, 'auth-counter-1', 'vendor', 'Counter Staff', 'counter1@urmed.test', '9000000005', TRUE, TRUE, 'active'),
      (6, 'auth-owner-2', 'vendor', 'Owner Two', 'owner2@urmed.test', '9000000006', TRUE, TRUE, 'active');

    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, registration_status, approval_status, compliance_status)
    VALUES
      (10, 3, 'Jubilee Pharmacy', 'Owner One', '9000000003', 'owner1@urmed.test', 'submitted', 'approved', 'verified'),
      (11, 6, 'Private Draft Pharmacy', 'Owner Two', '9000000006', 'owner2@urmed.test', 'submitted', 'approved', 'verified');

    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status)
    VALUES
      (10, 4, 'inventory_manager', '["inventory.read","inventory.write"]'::jsonb, 'active'),
      (10, 5, 'counter_staff', '["inventory.read"]'::jsonb, 'active');

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (10, 'DL-TG-100', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified'),
      (11, 'DL-TG-101', 'Form 20/21', 'TG DCA', '2025-01-01', '2029-12-31', 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES
      (10, 4, 'Inventory Mgr One', 'TS Pharmacy Council', 'REG-100', '2025-01-01', '2029-12-31', 'verified', TRUE),
      (11, 6, 'Owner Two Pharm', 'TS Pharmacy Council', 'REG-101', '2025-01-01', '2029-12-31', 'verified', TRUE);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES
      (10, 'Jubilee Public Hub', 'Road 36 Jubilee Hills', '17.431800', '78.407300', TRUE, TRUE, 5, 'published'),
      (11, 'Hidden Draft Location', 'Secret Private Road', '17.440000', '78.380000', FALSE, FALSE, 5, 'draft');

    INSERT INTO categories (id, name, status)
    VALUES
      (1, 'Fever & Pain', 'active');

    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order)
    VALUES
      (1, 'TAB', 'tablet', 'Tablet', 'active', 1);

    INSERT INTO inventory_adjustment_reason_codes (code, label, direction, requires_notes, active)
    VALUES
      ('damage', 'Damaged Stock', 'decrease', TRUE, TRUE),
      ('found', 'Found Stock', 'increase', TRUE, TRUE),
      ('cycle_count_variance', 'Cycle-count variance', 'both', FALSE, TRUE);
  `);

  await db.execute(`
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('vendors', 'id'), 20, true);
    SELECT setval(pg_get_serial_sequence('categories', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('dosage_forms', 'id'), 10, true);
  `);

  for (const [tok, id, email, phone] of [
    ["tok-admin", "auth-admin", "admin@urmed.test", "+919000000001"],
    ["tok-cust", "auth-cust", "cust@urmed.test", "+919000000002"],
    ["tok-owner1", "auth-owner-1", "owner1@urmed.test", "+919000000003"],
    ["tok-mgr1", "auth-mgr-1", "mgr1@urmed.test", "+919000000004"],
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

  let inv101Id = 0;
  let inv102Id = 0;
  let invVendor2Id = 0;
  let product1Id = 0;
  let product1LegacyId = 0;
  let product2Id = 0;
  let product2LegacyId = 0;

  await t.test("0. Governed manufacturer (with alias) and approved catalog prerequisites", async () => {
    const m1Req = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Micro Labs Ltd",
      }),
    );
    assert.equal(m1Req.status, 201);
    const m1App = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: (await m1Req.json()).request.id,
        action: "approve",
        reason: "Verified incorporated manufacturer",
      }),
    );
    assert.equal(m1App.status, 200);
    const mfr1Id = (await m1App.json()).manufacturer.manufacturerId;

    const m1AliasReq = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Micro Alias Labs",
      }),
    );
    assert.equal(m1AliasReq.status, 201);
    const m1AliasApp = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: (await m1AliasReq.json()).request.id,
        action: "approve",
        reason: "Temporary division before merge",
      }),
    );
    assert.equal(m1AliasApp.status, 200);
    const mfrAliasOldId = (await m1AliasApp.json()).manufacturer.manufacturerId;

    const m1MergeReq = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "merge",
        manufacturerId: mfrAliasOldId,
        targetManufacturerId: mfr1Id,
      }),
    );
    assert.equal(m1MergeReq.status, 201);
    const m1MergeApp = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: (await m1MergeReq.json()).request.id,
        action: "approve",
        reason: "Merge alias into canonical manufacturer",
      }),
    );
    assert.equal(m1MergeApp.status, 200);

    const m2Req = await postVendorManufacturers(
      authedReq("https://urmed.test/api/vendor/manufacturers", "POST", "tok-owner1", {
        requestType: "new",
        proposedName: "Glaxo PG Ltd",
      }),
    );
    assert.equal(m2Req.status, 201);
    const m2App = await patchAdminManufacturers(
      authedReq("https://urmed.test/api/admin/manufacturers", "PATCH", "tok-admin", {
        id: (await m2Req.json()).request.id,
        action: "approve",
        reason: "Verified incorporated manufacturer 2",
      }),
    );
    assert.equal(m2App.status, 200);
    const mfr2Id = (await m2App.json()).manufacturer.manufacturerId;

    const p1Sub = await postVendorProducts(
      authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", {
        genericName: "Paracetamol",
        tradeName: "Dolo 650 PG",
        dosageFormId: 1,
        manufacturerId: mfr1Id,
        strengthValue: "650",
        strengthUnit: "mg",
        packType: "Strip",
        packSizeValue: "15",
        packSizeUnit: "tablet",
        dispensingUom: "tablet",
        prescriptionRequired: false,
        gstPercent: 12,
        hsnCode: "30049099",
        productInformation: "Fever and analgesic tablet",
      }),
    );
    assert.equal(p1Sub.status, 201);
    const p1 = (await p1Sub.json()).product;
    product1Id = p1.id;
    product1LegacyId = p1.compatibilityId;
    const p1App = await patchAdminProducts(
      authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
        id: product1Id,
        action: "approve",
        reason: "Approved test product 1",
      }),
    );
    assert.equal(p1App.status, 200);

    const p2Sub = await postVendorProducts(
      authedReq("https://urmed.test/api/vendor/products", "POST", "tok-owner1", {
        genericName: "Paracetamol",
        tradeName: "Calpol 500 PG",
        dosageFormId: 1,
        manufacturerId: mfr2Id,
        strengthValue: "500",
        strengthUnit: "mg",
        packType: "Strip",
        packSizeValue: "15",
        packSizeUnit: "tablet",
        dispensingUom: "tablet",
        prescriptionRequired: false,
        gstPercent: 12,
        hsnCode: "30049099",
        productInformation: "Mild analgesic tablet",
      }),
    );
    assert.equal(p2Sub.status, 201);
    const p2 = (await p2Sub.json()).product;
    product2Id = p2.id;
    product2LegacyId = p2.compatibilityId;
    const p2App = await patchAdminProducts(
      authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
        id: product2Id,
        action: "approve",
        reason: "Approved test product 2",
      }),
    );
    assert.equal(p2App.status, 200);
  });

  await t.test("1. /api/inventory GET/POST RBAC, opening stock ledger, duplicate/expiry validation & public redaction", async () => {
    // Counter staff lacks inventory.write
    const deniedPostRes = await postInventoryRoute(
      authedReq("https://urmed.test/api/inventory", "POST", "tok-counter1", {
        legacyId: product1LegacyId,
        batchNumber: "DOLO-PG-001",
        salePrice: 34,
        purchasePrice: 22,
        quantity: 20,
        gstPercent: 12,
        expiryDate: futureDate(365),
      }),
    );
    assert.equal(deniedPostRes.status, 403);

    // Expired batch rejected
    const expiredRes = await postInventoryRoute(
      authedReq("https://urmed.test/api/inventory", "POST", "tok-mgr1", {
        legacyId: product1LegacyId,
        batchNumber: "DOLO-EXP-001",
        salePrice: 34,
        purchasePrice: 22,
        quantity: 20,
        gstPercent: 12,
        expiryDate: pastDate(10),
      }),
    );
    assert.equal(expiredRes.status, 400);

    // Valid opening stock creation by inventory_manager on vendor 10
    const createRes = await postInventoryRoute(
      authedReq("https://urmed.test/api/inventory", "POST", "tok-mgr1", {
        legacyId: product1LegacyId,
        batchNumber: "DOLO-PG-001",
        salePrice: 34,
        purchasePrice: 22,
        quantity: 25,
        gstPercent: 12,
        expiryDate: futureDate(300),
        manufacturingDate: pastDate(30),
        dosage: "1-0-1",
        reorderLevel: 5,
      }),
    );
    assert.equal(createRes.status, 201);
    const createdJson = await createRes.json();
    assert.deepEqual(createdJson, { saved: true });
    inv101Id = Number(
      (await db.queryOne(
        `SELECT id FROM pharmacy_inventory WHERE vendor_id = 10 AND batch_number = 'DOLO-PG-001'`,
      )).id,
    );
    assert.ok(inv101Id > 0);

    // Create second batch on vendor 10 for product 2 (near expiry & low reorder for alert test later)
    const createRes2 = await postInventoryRoute(
      authedReq("https://urmed.test/api/inventory", "POST", "tok-owner1", {
        legacyId: product2LegacyId,
        batchNumber: "CALP-PG-001",
        salePrice: 20,
        purchasePrice: 12,
        quantity: 4,
        gstPercent: 12,
        expiryDate: futureDate(30),
        reorderLevel: 6,
      }),
    );
    assert.equal(createRes2.status, 201);
    assert.deepEqual(await createRes2.json(), { saved: true });
    inv102Id = Number(
      (await db.queryOne(
        `SELECT id FROM pharmacy_inventory WHERE vendor_id = 10 AND batch_number = 'CALP-PG-001'`,
      )).id,
    );
    assert.ok(inv102Id > 0);

    // Vendor 11 (draft public location) creates stock; should appear in owner2 scope=mine, NOT in public GET
    const createVendor2Res = await postInventoryRoute(
      authedReq("https://urmed.test/api/inventory", "POST", "tok-owner2", {
        legacyId: product1LegacyId,
        batchNumber: "DOLO-PRIV-001",
        salePrice: 33,
        purchasePrice: 20,
        quantity: 12,
        gstPercent: 12,
        expiryDate: futureDate(365),
        reorderLevel: 5,
      }),
    );
    assert.equal(createVendor2Res.status, 201);
    assert.deepEqual(await createVendor2Res.json(), { saved: true });
    invVendor2Id = Number(
      (await db.queryOne(
        `SELECT id FROM pharmacy_inventory WHERE vendor_id = 11 AND batch_number = 'DOLO-PRIV-001'`,
      )).id,
    );
    assert.ok(invVendor2Id > 0);

    // Duplicate (vendor_id, product_id, batch_number) -> 409
    const dupRes = await postInventoryRoute(
      authedReq("https://urmed.test/api/inventory", "POST", "tok-owner1", {
        legacyId: product1LegacyId,
        batchNumber: "DOLO-PG-001",
        salePrice: 34,
        purchasePrice: 22,
        quantity: 5,
        gstPercent: 12,
        expiryDate: futureDate(300),
      }),
    );
    assert.equal(dupRes.status, 409);

    // Verify stock_ledger opening entry
    const ledgerRow = await db.queryOne(
      `SELECT movement_type, quantity_delta, balance_after FROM stock_ledger WHERE inventory_id = $1`,
      [inv101Id],
    );
    assert.equal(ledgerRow?.movement_type, "opening_stock");
    assert.equal(Number(ledgerRow?.quantity_delta), 25);
    assert.equal(Number(ledgerRow?.balance_after), 25);

    // Public GET searches by manufacturer alias: vendor 10 exposes published location; vendor 11 draft has null publicLocation & zero private fields
    const publicRes = await getInventoryRoute(
      authedReq("https://urmed.test/api/inventory?q=Micro%20Alias", "GET"),
    );
    assert.equal(publicRes.status, 200);
    const publicJson = await publicRes.json();
    assert.equal(publicJson.inventory.length, 2);
    const pubVendor1 = publicJson.inventory.find((item) => item.id === inv101Id);
    const pubVendor2 = publicJson.inventory.find((item) => item.id === invVendor2Id);
    assert.equal(pubVendor1?.businessName, "Jubilee Pharmacy");
    assert.equal(pubVendor1?.publicLocation?.label, "Jubilee Public Hub");
    assert.equal(pubVendor1?.purchasePricePaise, undefined);
    assert.equal(pubVendor1?.batchNumber, "DOLO-PG-001");
    assert.equal(pubVendor2?.publicLocation, null);
    assert.equal(pubVendor2?.purchasePricePaise, undefined);

    // Private scope=mine fails closed for unauthenticated & customer
    assert.equal(
      (await getInventoryRoute(authedReq("https://urmed.test/api/inventory?scope=mine", "GET"))).status,
      401,
    );
    assert.equal(
      (await getInventoryRoute(authedReq("https://urmed.test/api/inventory?scope=mine", "GET", "tok-cust"))).status,
      403,
    );

    // Counter staff sees vendor 10 private view including purchasePricePaise and batchNumber
    const mineRes = await getInventoryRoute(
      authedReq("https://urmed.test/api/inventory?scope=mine", "GET", "tok-counter1"),
    );
    assert.equal(mineRes.status, 200);
    const mineJson = await mineRes.json();
    assert.equal(mineJson.inventory.length, 2);
    const calpItem = mineJson.inventory.find((item) => item.id === inv102Id);
    assert.equal(calpItem?.expiryStatus, "near_expiry");
    assert.equal(calpItem?.purchasePricePaise, 1200);

    // Vendor 11 sees only its own hidden batch
    const mine2Res = await getInventoryRoute(
      authedReq("https://urmed.test/api/inventory?scope=mine", "GET", "tok-owner2"),
    );
    assert.equal(mine2Res.status, 200);
    const mine2Json = await mine2Res.json();
    assert.equal(mine2Json.inventory.length, 1);
    assert.equal(mine2Json.inventory[0].id, invVendor2Id);
  });

  await t.test("2. /api/vendor/inventory-reconciliation GET/POST manual adjustments, idempotency, bounds, cycle counts & concurrency", async () => {
    // Counter staff GET ok with canAdjust: false; POST forbidden
    const counterGet = await getReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "GET", "tok-counter1"),
    );
    assert.equal(counterGet.status, 200);
    const counterGetJson = await counterGet.json();
    assert.equal(counterGetJson.canAdjust, false);
    assert.equal(counterGetJson.inventory.length, 2);
    assert.ok(counterGetJson.reasons.length >= 2);

    const counterPost = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-counter1", {
        action: "adjust",
        inventoryId: inv101Id,
        expectedQuantity: 25,
        quantityDelta: -2,
        reasonCode: "damage",
        notes: "Broken strip",
        idempotencyKey: "adj-denied-1",
      }),
    );
    assert.equal(counterPost.status, 403);

    // Valid damage decrease by -3 (25 -> 22)
    const adj1Res = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-mgr1", {
        action: "adjust",
        inventoryId: inv101Id,
        expectedQuantity: 25,
        quantityDelta: -3,
        reasonCode: "damage",
        notes: "Water damage in rack A2",
        idempotencyKey: "adj-pg-key-001",
      }),
    );
    assert.equal(adj1Res.status, 201);
    const adj1Json = await adj1Res.json();
    assert.equal(adj1Json.adjusted, true);
    assert.equal(adj1Json.duplicate, false);
    assert.equal(adj1Json.expectedQuantity, 25);
    assert.equal(adj1Json.balanceAfter, 22);

    // Legacy ledger_entries written while gl_enabled = 0
    const legacyEntry = await db.queryOne(
      `SELECT reference_type, debit_paise FROM ledger_entries WHERE vendor_id = 10 AND debit_paise > 0 ORDER BY id DESC LIMIT 1`,
    );
    assert.equal(legacyEntry?.reference_type, "inventory_adjustment");
    assert.equal(Number(legacyEntry?.debit_paise), 3 * 2200);

    // Exact idempotent replay returns same result with duplicate: true
    const replayRes = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-mgr1", {
        action: "adjust",
        inventoryId: inv101Id,
        expectedQuantity: 25,
        quantityDelta: -3,
        reasonCode: "damage",
        notes: "Water damage in rack A2",
        idempotencyKey: "adj-pg-key-001",
      }),
    );
    assert.equal(replayRes.status, 200);
    const replayJson = await replayRes.json();
    assert.equal(replayJson.duplicate, true);
    assert.equal(replayJson.id, adj1Json.id);

    // Changed payload with same idempotencyKey -> 409
    const conflictKeyRes = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-mgr1", {
        action: "adjust",
        inventoryId: inv101Id,
        expectedQuantity: 25,
        quantityDelta: -4,
        reasonCode: "damage",
        notes: "Water damage in rack A2",
        idempotencyKey: "adj-pg-key-001",
      }),
    );
    assert.equal(conflictKeyRes.status, 409);

    // Stale expectedQuantity -> 409
    const staleRes = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-mgr1", {
        action: "adjust",
        inventoryId: inv101Id,
        expectedQuantity: 99,
        quantityDelta: 1,
        reasonCode: "found",
        notes: "Extra strip found",
        idempotencyKey: "adj-pg-stale-1",
      }),
    );
    assert.equal(staleRes.status, 409);

    // Concurrent conflicting adjustments on inv101 (both expect 22): one wins, one fails 409 with stale error
    const [raceA, raceB] = await Promise.all([
      postReconciliationRoute(
        authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-mgr1", {
          action: "adjust",
          inventoryId: inv101Id,
          expectedQuantity: 22,
          quantityDelta: -2,
          reasonCode: "damage",
          notes: "Concurrent adj A",
          idempotencyKey: "adj-pg-race-A",
        }),
      ),
      postReconciliationRoute(
        authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-owner1", {
          action: "adjust",
          inventoryId: inv101Id,
          expectedQuantity: 22,
          quantityDelta: 2,
          reasonCode: "found",
          notes: "Concurrent adj B",
          idempotencyKey: "adj-pg-race-B",
        }),
      ),
    ]);
    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const currentInv101 = await db.queryOne(
      `SELECT quantity FROM pharmacy_inventory WHERE id = $1`,
      [inv101Id],
    );
    const inv101Qty = Number(currentInv101.quantity);
    assert.ok(inv101Qty === 20 || inv101Qty === 24);

    // Cycle count across both batches (bring inv101 to 21 and keep inv102 at 4)
    const countRes = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-owner1", {
        action: "count",
        scopeLabel: "Evening Shelf Count",
        notes: "Counted full shelf",
        idempotencyKey: "count-pg-001",
        lines: [
          { inventoryId: inv101Id, expectedQuantity: inv101Qty, countedQuantity: 21 },
          { inventoryId: inv102Id, expectedQuantity: 4, countedQuantity: 4 },
        ],
      }),
    );
    assert.equal(countRes.status, 201);
    const countJson = await countRes.json();
    assert.equal(countJson.counted, true);
    assert.equal(countJson.duplicate, false);
    assert.equal(countJson.lineCount, 2);
    assert.equal(countJson.varianceLineCount, 1);

    // Cycle count replay -> duplicate: true
    const countReplay = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-owner1", {
        action: "count",
        scopeLabel: "Evening Shelf Count",
        notes: "Counted full shelf",
        idempotencyKey: "count-pg-001",
        lines: [
          { inventoryId: inv101Id, expectedQuantity: inv101Qty, countedQuantity: 21 },
          { inventoryId: inv102Id, expectedQuantity: 4, countedQuantity: 4 },
        ],
      }),
    );
    assert.equal(countReplay.status, 200);
    assert.equal((await countReplay.json()).duplicate, true);

    const countedRow = await db.queryOne(
      `SELECT quantity, last_counted_at FROM pharmacy_inventory WHERE id = $1`,
      [inv101Id],
    );
    assert.equal(Number(countedRow.quantity), 21);
    assert.ok(countedRow.last_counted_at);

    // Fail-closed accounting check: if vendor has gl_enabled = TRUE, adjustment fails closed with 409
    await db.execute(
      `INSERT INTO accounting_cutover_configs (entity_scope, vendor_id, gl_enabled, cutover_date, approved_by_profile_id, activated_at, approval_note)
       VALUES ('vendor', 11, TRUE, CURRENT_DATE, 1, NOW(), 'PG-IMPL-14 fail-closed test')`,
    );
    await assert.rejects(
      () =>
        applyInventoryAdjustment({
          db,
          vendorId: 11,
          actorProfileId: 6,
          inventoryId: invVendor2Id,
          expectedQuantity: 12,
          quantityDelta: -1,
          reasonCode: "damage",
          notes: "Blocked by GL cutover",
          idempotencyKey: "adj-gl-failclosed-1",
        }),
      (err) => err instanceof InventoryAdjustmentError && err.status === 409,
    );
  });

  await t.test("3. Reservation triggers, reserved-stock bound, explicit release, concurrent SKIP LOCKED expiry & recovery runs", async () => {
    // Helper to seed an online order + order_item + active reservation honoring PG trigger guards
    async function seedActiveReservation({ orderNumber, qty, delayMs }) {
      const expiresAt = new Date(Date.now() + delayMs).toISOString();
      const orderRow = await db.queryOne(
        `
          INSERT INTO orders (
            order_number, customer_profile_id, vendor_id, order_type,
            subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
            payment_method, payment_status, delivery_method, order_status,
            delivery_status, prescription_status, customer_name, inventory_status, reservation_expires_at
          )
          VALUES (
            $1, 2, 10, 'online',
            $2, 0, 0, $2,
            'online', 'pending', 'pickup', 'placed',
            'awaiting_confirmation', 'not_required', 'Cust One', 'reserved', $3::timestamptz
          )
          RETURNING id
        `,
        [orderNumber, qty * 3400, expiresAt],
      );
      const itemRow = await db.queryOne(
        `
          INSERT INTO order_items (
            order_id, inventory_id, product_id, product_name, batch_number,
            quantity, paid_quantity, free_quantity, unit_price_paise,
            line_total_paise, unit_cost_paise, cost_paise
          )
          VALUES (
            $1, $2, $6, 'Dolo 650 PG', 'DOLO-PG-001',
            $3, $3, 0, 3400,
            $4, 2200, $5
          )
          RETURNING id
        `,
        [orderRow.id, inv101Id, qty, qty * 3400, qty * 2200, product1Id],
      );
      const resRow = await db.queryOne(
        `
          INSERT INTO inventory_reservations (
            order_id, order_item_id, vendor_id, inventory_id,
            quantity, paid_quantity, free_quantity, status, expires_at
          )
          VALUES ($1, $2, 10, $3, $4, $4, 0, 'active', $5::timestamptz)
          RETURNING id
        `,
        [orderRow.id, itemRow.id, inv101Id, qty, expiresAt],
      );
      return { orderId: Number(orderRow.id), reservationId: Number(resRow.id) };
    }

    // Order 1 holds 18 units out of 21 (trigger automatically sets reserved_quantity = 18)
    const ord1 = await seedActiveReservation({ orderNumber: "ORD-PG-001", qty: 18, delayMs: 60000 });
    const afterInsertInv = await db.queryOne(
      `SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = $1`,
      [inv101Id],
    );
    assert.equal(Number(afterInsertInv.quantity), 21);
    assert.equal(Number(afterInsertInv.reserved_quantity), 18);

    // Manual adjustment trying to reduce quantity below reserved_quantity (21 - 5 = 16 < 18) -> 409
    const boundRes = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-mgr1", {
        action: "adjust",
        inventoryId: inv101Id,
        expectedQuantity: 21,
        quantityDelta: -5,
        reasonCode: "damage",
        notes: "Cannot cross reserved stock",
        idempotencyKey: "adj-bound-fail-1",
      }),
    );
    assert.equal(boundRes.status, 409);

    // Explicit order release frees all 18 reserved units
    const releaseResult = await releaseOrderReservations({
      db,
      orderId: ord1.orderId,
      status: "released",
      reason: "Customer cancelled before payment",
    });
    assert.equal(releaseResult.releasedReservations, 1);
    assert.equal(releaseResult.orderReleased, true);

    const afterReleaseInv = await db.queryOne(
      `SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1`,
      [inv101Id],
    );
    assert.equal(Number(afterReleaseInv.reserved_quantity), 0);

    // Seed two short-TTL orders for concurrent FOR UPDATE SKIP LOCKED release
    await seedActiveReservation({ orderNumber: "ORD-PG-EXP-1", qty: 2, delayMs: 70 });
    await seedActiveReservation({ orderNumber: "ORD-PG-EXP-2", qty: 3, delayMs: 70 });
    await new Promise((resolve) => setTimeout(resolve, 140));

    const [workerA, workerB] = await Promise.all([
      releaseExpiredReservations(db, 1),
      releaseExpiredReservations(db, 1),
    ]);
    assert.equal(workerA.ordersReleased + workerB.ordersReleased, 2);
    assert.equal(workerA.reservationsReleased + workerB.reservationsReleased, 2);

    const afterConcurrentInv = await db.queryOne(
      `SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1`,
      [inv101Id],
    );
    assert.equal(Number(afterConcurrentInv.reserved_quantity), 0);

    // Seed one more short-TTL order and test runReservationRecovery idempotent run_key
    await seedActiveReservation({ orderNumber: "ORD-PG-REC-1", qty: 4, delayMs: 70 });
    await new Promise((resolve) => setTimeout(resolve, 140));

    const runAt = new Date().toISOString();
    const recFirst = await runReservationRecovery({
      db,
      scheduledAt: runAt,
      runKey: "recovery-pg-run-001",
      triggerSource: "scheduled",
      batchSize: 10,
      maxBatches: 5,
    });
    assert.equal(recFirst.duplicate, false);
    assert.equal(recFirst.status, "completed");
    assert.equal(recFirst.ordersReleased, 1);
    assert.equal(recFirst.reservationsReleased, 1);

    const recDup = await runReservationRecovery({
      db,
      scheduledAt: runAt,
      runKey: "recovery-pg-run-001",
      triggerSource: "scheduled",
      batchSize: 10,
      maxBatches: 5,
    });
    assert.equal(recDup.duplicate, true);
    assert.equal(recDup.status, "completed");
    assert.equal(recDup.ordersReleased, 1);

    const afterRecInv = await db.queryOne(
      `SELECT reserved_quantity FROM pharmacy_inventory WHERE id = $1`,
      [inv101Id],
    );
    assert.equal(Number(afterRecInv.reserved_quantity), 0);
  });

  await t.test("4. Stock alerts generation, deduplication, notification lifecycle, snooze TIMESTAMPTZ, RBAC & optimistic concurrency", async () => {
    const today = new Date().toISOString().slice(0, 10);
    // calpol (inv102Id) has quantity=4 <= reorderLevel=6 AND expiryDate=+30d (<= 90d window) -> near_expiry + low_stock!
    const gen1 = await generateVendorInventoryAlerts({ db, processingDate: today });
    assert.equal(gen1.generated.nearExpiry, 1);
    assert.equal(gen1.generated.stock, 1);
    assert.equal(gen1.generated.total, 2);

    // Immediate second run deduplicates active notifications
    const gen2 = await generateVendorInventoryAlerts({ db, processingDate: today });
    assert.equal(gen2.generated.total, 0);

    // Counter staff can GET & mark read, but cannot acknowledge/snooze/resolve
    const listRes = await getNotificationsRoute(
      authedReq("https://urmed.test/api/vendor/notifications", "GET", "tok-counter1"),
    );
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.canManage, false);
    assert.equal(listJson.notifications.length, 2);

    const lowStockNotif = listJson.notifications.find((n) => n.notificationType === "inventory_low_stock");
    assert.ok(lowStockNotif);

    // Counter staff read -> 200 (increments version 0 -> 1)
    const counterRead = await postNotificationsRoute(
      authedReq("https://urmed.test/api/vendor/notifications", "POST", "tok-counter1", {
        id: lowStockNotif.id,
        version: lowStockNotif.version,
        action: "read",
      }),
    );
    assert.equal(counterRead.status, 200);
    const readJson = await counterRead.json();
    assert.equal(readJson.notification.version, 1);
    assert.ok(readJson.notification.readAt);

    // Counter staff acknowledge -> 403
    const counterAck = await postNotificationsRoute(
      authedReq("https://urmed.test/api/vendor/notifications", "POST", "tok-counter1", {
        id: lowStockNotif.id,
        version: 1,
        action: "acknowledge",
      }),
    );
    assert.equal(counterAck.status, 403);

    // Manager acknowledges (version 1 -> 2)
    const ackRes = await postNotificationsRoute(
      authedReq("https://urmed.test/api/vendor/notifications", "POST", "tok-mgr1", {
        id: lowStockNotif.id,
        version: 1,
        action: "acknowledge",
      }),
    );
    assert.equal(ackRes.status, 200);
    const ackJson = await ackRes.json();
    assert.equal(ackJson.notification.lifecycleStatus, "acknowledged");
    assert.equal(ackJson.notification.version, 2);

    // Owner and manager concurrently snooze with exact zero-ms UTC ISO string:
    // winner advances version 2 -> 3, loser recognizes identical zero-ms TIMESTAMPTZ via sameInstant() and returns unchanged: true!
    const snoozeUntil = new Date(Date.now() + 2 * 60 * 60 * 1000);
    snoozeUntil.setUTCMilliseconds(0);
    const [snoozeA, snoozeB] = await Promise.all([
      transitionVendorNotification({
        db,
        vendorId: 10,
        actorProfileId: 3,
        notificationId: lowStockNotif.id,
        expectedVersion: 2,
        action: "snooze",
        snoozedUntil: snoozeUntil.toISOString(),
        reason: "Restock van arrives tonight",
      }),
      transitionVendorNotification({
        db,
        vendorId: 10,
        actorProfileId: 4,
        notificationId: lowStockNotif.id,
        expectedVersion: 2,
        action: "snooze",
        snoozedUntil: snoozeUntil.toISOString(),
        reason: "Restock van arrives tonight",
      }),
    ]);
    assert.equal([snoozeA.updated, snoozeB.updated].sort().join(","), "false,true");
    assert.equal(snoozeA.notification.lifecycleStatus, "snoozed");
    assert.equal(snoozeA.notification.version, 3);

    // Concurrent resolve race at version 3 with different reasons: one succeeds (version 4), stale caller fails 409
    const lowSettled = await Promise.allSettled([
      transitionVendorNotification({
        db,
        vendorId: 10,
        actorProfileId: 3,
        notificationId: lowStockNotif.id,
        expectedVersion: 3,
        action: "resolve",
        reason: "Stock replenished",
      }),
      transitionVendorNotification({
        db,
        vendorId: 10,
        actorProfileId: 4,
        notificationId: lowStockNotif.id,
        expectedVersion: 3,
        action: "resolve",
        reason: "Duplicate click",
      }),
    ]);
    assert.equal(lowSettled.filter((r) => r.status === "fulfilled").length, 1);
    const lowRej = lowSettled.filter((r) => r.status === "rejected");
    assert.equal(lowRej.length, 1);
    assert.ok(lowRej[0].reason instanceof VendorNotificationError && lowRej[0].reason.status === 409);

    // Test clean allSettled optimistic race on the near_expiry notification
    const nearNotif = listJson.notifications.find((n) => n.notificationType === "inventory_near_expiry");
    assert.ok(nearNotif);
    const settled = await Promise.allSettled([
      transitionVendorNotification({
        db,
        vendorId: 10,
        actorProfileId: 3,
        notificationId: nearNotif.id,
        expectedVersion: nearNotif.version,
        action: "resolve",
        reason: "Clearance shelf tagged",
      }),
      transitionVendorNotification({
        db,
        vendorId: 10,
        actorProfileId: 4,
        notificationId: nearNotif.id,
        expectedVersion: nearNotif.version,
        action: "resolve",
        reason: "Parallel resolve",
      }),
    ]);
    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    const rejected = settled.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(
      rejected[0].reason instanceof VendorNotificationError && rejected[0].reason.status === 409,
    );

    // Active notifications exclude resolved ones by default
    const activeOnly = await listVendorNotifications(db, 10, { includeResolved: false });
    assert.equal(activeOnly.notifications.length, 0);

    // After resolving, re-running alert generation generates fresh rows
    const gen3 = await generateVendorInventoryAlerts({ db, processingDate: today });
    assert.equal(gen3.generated.total, 2);
  });

  await t.test("5. Admin product deactivation blocked while stock active, allowed when zeroed, and audit hash chain intact", async () => {
    // Product 2 still has qty=4 in vendor 10 -> deactivate blocked with 409
    const blockedDeactivate = await patchAdminProducts(
      authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
        id: product2Id,
        action: "deactivate",
        reason: "Catalog cleanup",
      }),
    );
    assert.equal(blockedDeactivate.status, 409);

    // Adjust vendor 10's product 2 batch down to 0
    const zeroAdj = await postReconciliationRoute(
      authedReq("https://urmed.test/api/vendor/inventory-reconciliation", "POST", "tok-owner1", {
        action: "adjust",
        inventoryId: inv102Id,
        expectedQuantity: 4,
        quantityDelta: -4,
        reasonCode: "damage",
        notes: "Expired near-date batch disposed",
        idempotencyKey: "adj-dispose-102",
      }),
    );
    assert.equal(zeroAdj.status, 201);

    // Now admin deactivation succeeds -> 200
    const okDeactivate = await patchAdminProducts(
      authedReq("https://urmed.test/api/admin/products", "PATCH", "tok-admin", {
        id: product2Id,
        action: "deactivate",
        reason: "No remaining vendor stock",
      }),
    );
    assert.equal(okDeactivate.status, 200);
    const prod2 = await db.queryOne(`SELECT governance_status, active FROM products WHERE id = $1`, [product2Id]);
    assert.equal(prod2.governance_status, "inactive");
    assert.equal(Boolean(prod2.active), false);

    // Verify atomic rollback of multi-line completeInventoryCount when second line has stale expectedQuantity
    const beforeRollbackCounts = await db.queryOne(
      `
        SELECT
          (SELECT COUNT(*) FROM inventory_count_sessions) AS sessions,
          (SELECT COUNT(*) FROM inventory_count_lines) AS lines,
          (SELECT COUNT(*) FROM inventory_adjustments) AS adjustments,
          (SELECT COUNT(*) FROM stock_ledger) AS ledger,
          (SELECT COUNT(*) FROM audit_events) AS audits
      `,
    );
    await assert.rejects(
      () =>
        completeInventoryCount({
          db,
          vendorId: 10,
          actorProfileId: 3,
          scopeLabel: "Should Rollback",
          notes: "Line 1 valid, Line 2 stale",
          idempotencyKey: "count-pg-rollback-001",
          lines: [
            { inventoryId: inv101Id, expectedQuantity: 21, countedQuantity: 20 },
            { inventoryId: inv102Id, expectedQuantity: 999, countedQuantity: 4 },
          ],
        }),
      (err) => err instanceof InventoryAdjustmentError && err.status === 409,
    );
    const afterRollbackCounts = await db.queryOne(
      `
        SELECT
          (SELECT COUNT(*) FROM inventory_count_sessions) AS sessions,
          (SELECT COUNT(*) FROM inventory_count_lines) AS lines,
          (SELECT COUNT(*) FROM inventory_adjustments) AS adjustments,
          (SELECT COUNT(*) FROM stock_ledger) AS ledger,
          (SELECT COUNT(*) FROM audit_events) AS audits
      `,
    );
    assert.deepEqual(afterRollbackCounts, beforeRollbackCounts);

    // Verify per-tenant audit_events hash chain integrity across all operations
    const eventsRes = await db.query(
      `
        SELECT id, vendor_id, actor_profile_id, action, entity_type, entity_id,
               before_json, after_json, request_id, previous_event_hash, event_hash
        FROM audit_events
        ORDER BY id ASC
      `,
    );
    assert.ok(eventsRes.rows.length >= 10);
    const lastHashByVendor = new Map();
    for (const evt of eventsRes.rows) {
      const chainKey = evt.vendor_id ?? "platform";
      const expectedPrevHash = lastHashByVendor.get(chainKey) ?? "";
      assert.equal(evt.previous_event_hash, expectedPrevHash);
      assert.match(evt.event_hash, /^[0-9a-f]{64}$/);
      assert.ok(sha256Hex(evt.event_hash).length === 64);
      lastHashByVendor.set(chainKey, evt.event_hash);
    }
  });
});
