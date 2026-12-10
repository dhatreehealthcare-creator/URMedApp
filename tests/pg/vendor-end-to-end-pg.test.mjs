import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.(ts|mjs|js|json)$/.test(specifier) && context.parentURL?.startsWith("file:")) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { createPgPool, createPgPoolDbClient } = await import("../../db/index.ts");
const route = (file) => import(`../../app/api/${file}/route.ts`);
const profileRoute = await route("auth/profile");
const setupRoute = await route("vendor/setup");
const statusRoute = await route("vendor/registration/status");
const complianceRoute = await route("admin/vendor-compliance");
const locationRoute = await route("vendor/public-location");
const manufacturerRoute = await route("vendor/manufacturers");
const adminManufacturerRoute = await route("admin/manufacturers");
const productRoute = await route("vendor/products");
const adminProductRoute = await route("admin/products");
const mastersRoute = await route("vendor/masters");
const suppliersRoute = await route("vendor/suppliers");
const purchasesRoute = await route("purchases");
const dashboardRoute = await route("vendor/dashboard");
const alertsRoute = await route("vendor/stock-alerts");
const inventoryRoute = await route("vendor/inventory/list");
const posRoute = await route("vendor/pos/sales");
const ordersRoute = await route("orders");
const trackingRoute = await route("orders/[id]/tracking");
const vendorOrdersRoute = await route("vendor/orders/unified");
const vendorOrderRoute = await route("vendor/orders/[id]");
const reportsRoute = await route("vendor/reports/sales");
const catalogRoute = await route("catalog");
const prescriptionsRoute = await route("prescriptions");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_vendor_e2e_test";
const SUPABASE_URL = "https://supabase.vendor-e2e-test.invalid";
const day = (offset) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);

test("one pharmacy from registration to sales reports, on PostgreSQL", {
  skip: process.env.PG_E2E_TEST !== "1" && "Set PG_E2E_TEST=1 for the explicit loopback PostgreSQL test",
}, async (t) => {
  assert.ok(["127.0.0.1", "localhost"].includes(new URL(BASE_URL).hostname), "loopback database only");
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${SCRATCH}`);
  const url = new URL(BASE_URL);
  url.pathname = `/${SCRATCH}`;
  const connectionString = url.toString();
  const setup = new pg.Client({ connectionString });
  await setup.connect();
  await setup.query(execFileSync(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }));
  for (const file of readdirSync("db/pg").filter((name) => name.endsWith(".sql")).sort()) await setup.query(readFileSync(`db/pg/${file}`, "utf8"));
  // Only what exists before a pharmacy signs up: an administrator, a customer and the catalogue lists.
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000001', TRUE, TRUE, 'active'),
      (2, 'auth-customer', 'customer', 'Customer One', 'customer@urmed.test', '9000000002', TRUE, TRUE, 'active');
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    INSERT INTO customer_addresses (profile_id, label, address, latitude, longitude, is_default) VALUES (2, 'Home', 'Plot 12 Jubilee Hills', '17.4350', '78.4100', TRUE);
    INSERT INTO categories (id, name, status) VALUES (1, 'General', 'active');
    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 1);
    SELECT setval(pg_get_serial_sequence('categories', 'id'), 10, true);
    SELECT setval(pg_get_serial_sequence('dosage_forms', 'id'), 10, true);
  `);
  await setup.end();

  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await db.close();
    await pool.end().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 500));
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
  });

  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = connectionString;
  delete process.env.URMED_PG_DATABASE_URL;
  process.env.DATA_ENCRYPTION_KEY = "test-only-encryption-key-0123456789";
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key", DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY };
  const user = (id, email, phone) => ({ id, email, phone, email_confirmed_at: "2026-09-01T00:00:00Z", phone_confirmed_at: "2026-09-01T00:00:00Z", user_metadata: {} });
  const users = {
    admin: user("auth-admin", "admin@urmed.test", "+919000000001"),
    customer: user("auth-customer", "customer@urmed.test", "+919000000002"),
    vendor: user("auth-vendor", "vendor@urmed.test", "+919000000010"),
    other: user("auth-other", "other@urmed.test", "+919000000011"),
  };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const found = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return found ? Response.json(found) : Response.json({ message: "invalid" }, { status: 401 });
    }
    return realFetch(input, init);
  };

  const request = (target, token, method = "GET", body) => new Request(`https://urmed.test${target}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  /** Calls a handler, requires a 2xx answer and returns its JSON. */
  const ok = async (promise, label) => {
    const response = await promise;
    const text = await response.text();
    assert.ok(response.status >= 200 && response.status < 300, `${label}: ${response.status} ${text.slice(0, 400)}`);
    return JSON.parse(text);
  };
  const get = (handler, target, token = "vendor") => handler.GET(request(target, token));
  const post = (handler, target, body, token = "vendor") => handler.POST(request(target, token, "POST", body));
  const params = (id) => ({ params: Promise.resolve({ id: String(id) }) });

  let vendorId = 0;
  const addDocument = async (purpose) => {
    const owner = await db.queryOne("SELECT profile_id AS p FROM vendors WHERE id = $1", [vendorId]);
    const row = await db.queryOne(
      `INSERT INTO stored_documents (owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
       VALUES ($1, $2, $3, $4, 'test.pdf', 'application/pdf', 1000, repeat('a', 64), 'content_validated', 'active') RETURNING id`,
      [owner.p, vendorId, purpose, `${purpose}/${vendorId}/test.pdf`],
    );
    return Number(row.id);
  };

  await t.test("1. a verified sign-up creates a pharmacy that cannot operate yet", async () => {
    const created = await ok(post(profileRoute, "/api/auth/profile", { role: "vendor", name: "Sample Owner", businessName: "Sample Medicals" }), "profile");
    assert.equal(created.profile.vendorAccessStatus, "registration_draft");
    await ok(post(profileRoute, "/api/auth/profile", { role: "vendor", name: "Other Owner", businessName: "Other Medicals" }, "other"), "second profile");
    vendorId = Number((await db.queryOne("SELECT id FROM vendors WHERE business_name = 'Sample Medicals'")).id);
    assert.equal((await get(dashboardRoute, "/api/vendor/dashboard")).status, 403);
  });

  await t.test("2. registration, bank details and administrator approval", async () => {
    await ok(post(setupRoute, "/api/vendor/setup", {
      action: "registration", businessName: "Sample Medicals", ownerName: "Sample Owner", phone: "9000000010", landline: "", gstNumber: "36ABCDE1234F1Z5",
      address: "Private registered address", latitude: "17.4318", longitude: "78.4073", homeDelivery: true, deliveryRadiusKm: 5,
      licenceNumber: "DL-E2E-1", formType: "20B", issuingAuthority: "DCA", validFrom: day(-100), validUntil: day(700), documentId: await addDocument("drug_licence"),
    }), "registration");
    await ok(post(setupRoute, "/api/vendor/setup", {
      action: "pharmacist", fullName: "Sample Pharmacist", councilName: "State Council", registrationNumber: "REG-E2E-1", validFrom: day(-100), validUntil: day(700), documentId: await addDocument("pharmacist_registration"),
    }), "pharmacist");
    await ok(post(setupRoute, "/api/vendor/setup", { action: "bank", bankName: "Test Bank", accountName: "Sample Owner", accountNumber: "500100200300400", ifscCode: "HDFC0001234" }), "bank before approval");
    let state = await ok(get(statusRoute, "/api/vendor/registration/status"), "status");
    assert.equal(state.registration.nextAction, "awaiting_review");

    const licence = await db.queryOne("SELECT id FROM vendor_licences WHERE vendor_id = $1", [vendorId]);
    const pharmacist = await db.queryOne("SELECT id FROM pharmacists WHERE vendor_id = $1", [vendorId]);
    const bank = await db.queryOne("SELECT id FROM vendor_bank_accounts WHERE vendor_id = $1", [vendorId]);
    for (const [entity, id] of [["licence", licence.id], ["pharmacist", pharmacist.id], ["bank_account", bank.id]]) {
      await ok(post(complianceRoute, "/api/admin/vendor-compliance", { entity, id: Number(id), decision: "verified" }, "admin"), `approve ${entity}`);
    }
    state = await ok(get(statusRoute, "/api/vendor/registration/status"), "status");
    assert.equal(state.registration.nextAction, "operational");
    assert.equal(state.bank.verificationStatus, "verified");
  });

  await t.test("3. profile update and a published pickup location", async () => {
    await ok(post(setupRoute, "/api/vendor/setup", { action: "profile", businessName: "Sample Medicals", ownerName: "Sample Owner", phone: "9000000010", landline: "0402345678", gstNumber: "36ABCDE1234F1Z5", address: "Private registered address", latitude: "17.4318", longitude: "78.4073", homeDelivery: true, deliveryRadiusKm: 6 }), "profile update");
    await ok(post(locationRoute, "/api/vendor/public-location", { action: "publish", label: "Shop front", address: "Road 36, Jubilee Hills", latitude: "17.4318", longitude: "78.4073", pickupEnabled: true, serviceEnabled: true, serviceRadiusKm: 6, publicationConsent: true }), "publish location");
  });

  let manufacturerId = 0;
  const productIds = [];
  await t.test("4. manufacturer and two products, each approved by the administrator", async () => {
    const proposed = await ok(post(manufacturerRoute, "/api/vendor/manufacturers", { requestType: "new", proposedName: "Sample Pharma" }), "manufacturer");
    const approved = await ok(adminManufacturerRoute.PATCH(request("/api/admin/manufacturers", "admin", "PATCH", { id: proposed.request.id, action: "approve", reason: "Verified manufacturer" })), "approve manufacturer");
    manufacturerId = approved.manufacturer.manufacturerId;
    for (const [tradeName, genericName] of [["Sampacet", "Paracetamol"], ["Sampazine", "Cetirizine"]]) {
      const submitted = await ok(post(productRoute, "/api/vendor/products", {
        genericName, tradeName, dosageFormId: 1, manufacturerId, strengthValue: "500", strengthUnit: "mg", packType: "strip", packSizeValue: "10", packSizeUnit: "tablet",
        dispensingUom: "tablet", prescriptionRequired: false, gstPercent: 12, hsnCode: "30049099", drugSchedule: "OTC",
      }), "product");
      await ok(adminProductRoute.PATCH(request("/api/admin/products", "admin", "PATCH", { id: submitted.product.id, action: "approve", reason: "Approved product" })), "approve product");
      productIds.push(Number(submitted.product.id));
    }
    // The catalogue search used by purchase entry and customers.
    const found = await ok(catalogRoute.GET(new Request("https://urmed.test/api/catalog?q=sampacet")), "catalogue search");
    assert.equal(found.products.length, 1);
  });

  let supplierId = 0;
  await t.test("5. supplier, then a purchase whose totals follow price × quantity + GST", async () => {
    await ok(post(mastersRoute, "/api/vendor/masters", { action: "supplier", businessName: "Sample Distributors", contactName: "Contact Person", phone: "9848012345", email: "", address: "" }), "supplier");
    supplierId = Number((await db.queryOne("SELECT id FROM suppliers WHERE vendor_id = $1", [vendorId])).id);
    const legacy = (await db.query("SELECT legacy_id AS l FROM products WHERE id = ANY($1) ORDER BY id", [productIds])).rows.map((row) => Number(row.l));
    const line = (legacyId, batchNumber, expiryDate, quantity) => ({ legacyId, batchNumber, expiryDate, manufacturingDate: day(-60), dosage: "500 mg", quantity, freeQuantity: 0, purchasePrice: 10, salePrice: 15, mrp: 18, gstPercent: 12 });
    await ok(post(purchasesRoute, "/api/purchases", { supplierId, invoiceNumber: "INV-E2E-1", invoiceDate: day(0), items: [line(legacy[0], "PARA-1", day(500), 100), line(legacy[1], "CET-NEAR", day(45), 2)] }), "purchase");
    const order = await db.queryOne("SELECT subtotal_paise AS s, tax_paise AS t, total_paise AS g, status FROM purchase_orders WHERE vendor_id = $1", [vendorId]);
    assert.deepEqual([Number(order.s), Number(order.t), Number(order.g), order.status], [102000, 12240, 114240, "received"]);
    const stock = (await db.query("SELECT batch_number AS b, quantity::int AS q, manufacturing_date IS NOT NULL AS m FROM pharmacy_inventory WHERE vendor_id = $1 ORDER BY batch_number", [vendorId])).rows;
    assert.deepEqual(stock.map((row) => [row.b, row.q, row.m]), [["CET-NEAR", 2, true], ["PARA-1", 100, true]]);
  });

  await t.test("6. the near-expiry reminder lists the batch expiring within three months", async () => {
    const near = await ok(get(alertsRoute, "/api/vendor/stock-alerts?view=near"), "near expiry");
    assert.equal(near.summary.nearExpiryBatches, 1);
    assert.ok(JSON.stringify(near).includes("CET-NEAR"));
    assert.ok(!JSON.stringify(near.rows ?? []).includes("PARA-1"));
  });

  await t.test("7. a counter sale with a customer name reduces stock and can empty a product", async () => {
    const branch = Number((await db.queryOne("SELECT id FROM vendor_branches WHERE vendor_id = $1 ORDER BY is_default DESC, id LIMIT 1", [vendorId])).id);
    await ok(post(posRoute, "/api/vendor/pos/sales", { idempotencyKey: "pos:e2e-sale-0001", branchId: branch, customerName: "Walk In Customer", paymentMode: "cash", discountType: "none", placeOfSupplyStateCode: "36", items: [{ productId: productIds[1], quantity: 2 }] }), "counter sale");
    const sale = await db.queryOne("SELECT customer_name AS n FROM offline_sales WHERE vendor_id = $1", [vendorId]);
    assert.equal(sale.n, "Walk In Customer");
    const zero = await ok(get(alertsRoute, "/api/vendor/stock-alerts?view=zero"), "zero stock");
    assert.equal(zero.summary.zeroStockProducts, 1);
    const dashboard = await ok(get(dashboardRoute, "/api/vendor/dashboard"), "dashboard");
    assert.equal(Number(dashboard.kpis.zeroStock), 1, "dashboard agrees with Stock Alerts");
    const inventoryZero = await ok(get(inventoryRoute, "/api/vendor/inventory/list?tab=zero"), "inventory zero stock");
    assert.deepEqual([inventoryZero.kpis.zero, inventoryZero.tabCounts.zero, inventoryZero.zeroProducts.length], [1, 1, 1], "Inventory agrees too");
    assert.equal(inventoryZero.zeroProducts[0].productId, productIds[1]);
    const matching = await ok(get(inventoryRoute, "/api/vendor/inventory/list?tab=zero&q=sampacet"), "search");
    assert.deepEqual([matching.tabCounts.zero, matching.kpis.zero], [0, 1], "search narrows the tab, not the total");
    const csv = await (await get(inventoryRoute, "/api/vendor/inventory/list?tab=zero&format=csv")).text();
    assert.equal(csv.trim().split("\n").length, 2);
    const current = await ok(get(inventoryRoute, "/api/vendor/inventory/list?tab=current"), "current stock");
    assert.deepEqual([current.rows.length, current.zeroProducts.length], [1, 0]);
  });

  let orderId = 0;
  let orderTotal = 0;
  await t.test("8. a customer order is visible to this pharmacy and moves to delivered", async () => {
    const inventory = await db.queryOne("SELECT id FROM pharmacy_inventory WHERE vendor_id = $1 AND batch_number = 'PARA-1'", [vendorId]);
    const placed = await ok(post(ordersRoute, "/api/orders", { items: [{ inventoryId: Number(inventory.id), quantity: 3 }], customerAddressId: Number((await db.queryOne("SELECT id FROM customer_addresses WHERE profile_id = 2")).id), paymentMethod: "cod", deliveryMethod: "pickup", placeOfSupplyStateCode: "36" }, "customer"), "customer order");
    orderId = placed.order.id;
    orderTotal = placed.order.totalPaise;
    const list = await ok(get(vendorOrdersRoute, "/api/vendor/orders/unified"), "vendor order list");
    assert.ok(JSON.stringify(list).includes(placed.order.orderNumber));
    await ok(vendorOrderRoute.GET(request(`/api/vendor/orders/${orderId}`, "vendor"), params(orderId)), "order detail");
    for (const status of ["confirmed", "packed", "ready_for_pickup", "delivered"]) {
      const body = { status, ...(status === "delivered" ? { codConfirmation: { confirmedCollected: true, collectedAmountPaise: orderTotal } } : {}) };
      await ok(trackingRoute.POST(request(`/api/orders/${orderId}/tracking`, "vendor", "POST", body), params(orderId)), status);
    }
    const stock = await db.queryOne("SELECT quantity::int AS q, reserved_quantity::int AS r FROM pharmacy_inventory WHERE vendor_id = $1 AND batch_number = 'PARA-1'", [vendorId]);
    assert.deepEqual([stock.q, stock.r], [97, 0]);
  });

  await t.test("9. the offline and online sales reports show exactly these two sales", async () => {
    const range = `from=${day(-1)}&to=${day(0)}&preset=custom`;
    const offline = await ok(get(reportsRoute, `/api/vendor/reports/sales?view=offline&${range}`), "offline report");
    const online = await ok(get(reportsRoute, `/api/vendor/reports/sales?view=online&${range}`), "online report");
    assert.equal(offline.summary.count, 1, JSON.stringify(offline.summary));
    assert.equal(online.summary.count, 1, JSON.stringify(online.summary));
  });

  await t.test("every dashboard figure equals the screen it links to", async () => {
    const documentId = await addDocument("prescription");
    await db.execute(
      `INSERT INTO prescriptions (prescription_number, customer_profile_id, vendor_id, document_id, patient_name, patient_address, prescriber_name, prescriber_address, prescribed_on, status)
       VALUES ('RX-E2E-1', 2, $1, $2, 'Customer One', 'Address', 'Doctor', 'Clinic', $3::date, 'uploaded')`,
      [vendorId, documentId, day(0)],
    );
    // An unpaid online order is not a sale yet and must not be counted as revenue.
    const inventory = await db.queryOne("SELECT id FROM pharmacy_inventory WHERE vendor_id = $1 AND batch_number = 'PARA-1'", [vendorId]);
    await ok(post(ordersRoute, "/api/orders", { items: [{ inventoryId: Number(inventory.id), quantity: 95 }], customerAddressId: Number((await db.queryOne("SELECT id FROM customer_addresses WHERE profile_id = 2")).id), paymentMethod: "cod", deliveryMethod: "pickup", placeOfSupplyStateCode: "36" }, "customer"), "open order");

    const { kpis, recentOrders } = await ok(get(dashboardRoute, "/api/vendor/dashboard"), "dashboard");
    const stock = (await ok(get(inventoryRoute, "/api/vendor/inventory/list"), "inventory")).kpis;
    assert.deepEqual([kpis.totalItems, kpis.inStockItems, kpis.lowStockAlerts, kpis.zeroStock, kpis.nearExpiry], [stock.total, stock.inStock, stock.low, stock.zero, stock.nearExpiry], "Inventory");
    assert.equal(kpis.lowStockAlerts, 1, "reserved units count against low stock");
    const alerts = await ok(get(alertsRoute, "/api/vendor/stock-alerts?view=zero"), "alerts");
    assert.equal(kpis.zeroStock, alerts.summary.zeroStockProducts, "Stock Alerts");
    const report = await ok(get(reportsRoute, `/api/vendor/reports/sales?view=overview&preset=custom&from=${day(0)}&to=${day(0)}`), "report");
    assert.equal(kpis.todaysRevenuePaise, report.totals.totalPaise, "Sales Reports");
    assert.ok(report.totals.offlinePaise > 0 && report.totals.onlinePaise > 0, "counter and online sales are both included");
    const online = await ok(get(vendorOrdersRoute, `/api/vendor/orders/unified?type=online&from=${day(0)}&to=${day(0)}`), "orders");
    assert.equal(kpis.todaysOrders, online.rows.filter((row) => row.kind === "online").length, "Orders");
    assert.equal(kpis.todaysOrders, 2);
    assert.deepEqual([...new Set(recentOrders.map((row) => row.orderType))].sort(), ["offline", "online"]);
    const queue = await ok(get(prescriptionsRoute, "/api/prescriptions"), "prescriptions");
    assert.equal(kpis.pendingReview, queue.summary.uploaded, "Prescriptions");
    assert.equal(kpis.pendingReview, 1);
  });

  await t.test("10. another pharmacy sees none of it", async () => {
    const otherId = Number((await db.queryOne("SELECT id FROM vendors WHERE business_name = 'Other Medicals'")).id);
    assert.equal((await get(suppliersRoute, "/api/vendor/suppliers", "other")).status, 403, "not approved");
    await db.execute("UPDATE vendors SET registration_status = 'submitted', approval_status = 'approved', compliance_status = 'verified' WHERE id = $1", [otherId]);
    const suppliers = await ok(get(suppliersRoute, "/api/vendor/suppliers", "other"), "other suppliers");
    assert.equal(suppliers.suppliers.length, 0);
    const list = await ok(get(vendorOrdersRoute, "/api/vendor/orders/unified", "other"), "other orders");
    assert.ok(!JSON.stringify(list).includes("Walk In Customer") && !JSON.stringify(list).includes("Customer One"));
    assert.equal((await vendorOrderRoute.GET(request(`/api/vendor/orders/${orderId}`, "other"), params(orderId))).status, 404);
    const status = await ok(get(statusRoute, `/api/vendor/registration/status?vendorId=${vendorId}`, "other"), "other status");
    assert.equal(status.registration.businessName, "Other Medicals");
    assert.equal((await get(dashboardRoute, "/api/vendor/dashboard", "")).status, 401);
  });
});
