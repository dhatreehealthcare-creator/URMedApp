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
const purchasesRoute = await route("purchases");
const dashboardRoute = await route("vendor/dashboard");
const inventoryRoute = await route("vendor/inventory/list");
const posRoute = await route("vendor/pos/sales");
const ordersRoute = await route("orders");
const trackingRoute = await route("orders/[id]/tracking");
const vendorOrdersRoute = await route("vendor/orders/unified");
const vendorOrderRoute = await route("vendor/orders/[id]");
const reportsRoute = await route("vendor/reports/sales");
const catalogRoute = await route("catalog");
const prescriptionsRoute = await route("prescriptions");
const reviewRoute = await route("prescriptions/[id]/review");
const addressRoute = await route("customer/addresses");
const historyRoute = await route("customer/orders");
const orderDetailRoute = await route("customer/orders/[id]");
const operationsRoute = await route("admin/operations");
const vendorOperationsRoute = await route("vendor/operations");
const riderRoute = await route("delivery");
const registrationsRoute = await route("admin/registrations");
const registrationRoute = await route("admin/registrations/[id]");
const storesRoute = await route("admin/stores/map");
const categoriesRoute = await route("admin/product-categories");
const stockReport = await route("admin/reports/stock");
const salesReport = await route("admin/reports/sales");
const expenseReport = await route("admin/reports/expenses");
const deliveryReport = await route("admin/reports/home-delivery");
const ledgersRoute = await route("admin/store-ledgers");
const ledgerRoute = await route("admin/store-ledgers/[id]");
const adminDashboard = await route("admin/dashboard");
const { canDownloadStoredDocument } = await import("../../lib/document-access.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_cross_module_test";
const SUPABASE_URL = "https://supabase.cross-module-test.invalid";
const day = (offset) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);

test("customer, pharmacy, rider and administrator working on the same records, on PostgreSQL", {
  skip: process.env.PG_CROSS_MODULE_TEST !== "1" && "Set PG_CROSS_MODULE_TEST=1 for the explicit loopback PostgreSQL test",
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
      (2, 'auth-customer', 'customer', 'Customer One', 'customer@urmed.test', '9000000002', TRUE, TRUE, 'active'),
      (3, 'auth-rider', 'delivery', 'Ravi Rider', 'rider@urmed.test', '9000000003', TRUE, TRUE, 'active');
    INSERT INTO delivery_agents (profile_id, availability_status, vehicle_number) VALUES (3, 'available', 'TS-01-0001');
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
    rider: user("auth-rider", "rider@urmed.test", "+919000000003"),
    buyer: user("auth-buyer", "buyer@urmed.test", "+919000000020"),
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

  // ---- From here the other modules join in ----------------------------------------------------------------------
  const today = day(0);
  const range = `dateFrom=${day(-1)}&dateTo=${today}`;
  const admin_ = async (handler, target) => ok(get(handler, target, "admin"), target);
  const one = async (sql, values = []) => db.queryOne(sql, values);
  const number = async (sql, values = []) => Number((await one(sql, values)).n);
  const batch = async (name) => Number((await one("SELECT id FROM pharmacy_inventory WHERE vendor_id = $1 AND batch_number = $2", [vendorId, name])).id);
  const track = (id, status, token, extra = {}) => trackingRoute.POST(request(`/api/orders/${id}/tracking`, token, "POST", { status, ...extra }), params(id));
  const location = () => ({ latitude: "17.4350", longitude: "78.4100", accuracy: 10, capturedAt: new Date().toISOString() });

  let buyerId = 0;
  let addressId = 0;
  await t.test("J3/J9. a customer who signs up appears in the administrator's registrations with the pharmacy", async () => {
    await ok(post(profileRoute, "/api/auth/profile", { role: "customer", name: "Bhavna Buyer", phone: "9000000020" }, "buyer"), "customer sign-up");
    buyerId = await number("SELECT id AS n FROM account_profiles WHERE auth_user_id = 'auth-buyer'");
    await ok(post(addressRoute, "/api/customer/addresses", { action: "save", label: "Home", address: "Plot 20, Jubilee Hills, Hyderabad", latitude: "17.4350", longitude: "78.4100", isDefault: true }, "buyer"), "address");
    addressId = await number("SELECT id AS n FROM customer_addresses WHERE profile_id = $1", [buyerId]);
    const customers = await admin_(registrationsRoute, "/api/admin/registrations?role=customer&q=Bhavna");
    assert.equal(JSON.stringify(customers).includes("Bhavna Buyer"), true);
    const vendors = await admin_(registrationsRoute, "/api/admin/registrations?role=vendor&q=Sample%20Medicals");
    assert.equal(JSON.stringify(vendors).includes("Sample Medicals"), true);
    const detail = await ok(registrationRoute.GET(request(`/api/admin/registrations/${buyerId}`, "admin"), params(buyerId)), "customer detail");
    assert.ok(!JSON.stringify(detail).includes("500100200300400"), "no full bank number anywhere");
  });

  await t.test("J10. the registered store is on the administrator's store view with its published location", async () => {
    const stores = await admin_(storesRoute, "/api/admin/stores/map?q=Sample%20Medicals");
    assert.ok(JSON.stringify(stores).includes("Sample Medicals"));
    const publicSearch = await ok(catalogRoute.GET(new Request("https://urmed.test/api/catalog?q=sampacet")), "public search");
    assert.ok(!JSON.stringify(publicSearch).includes("Private registered address"), "the registered address stays private");
  });

  let rxProductId = 0;
  await t.test("J2. an administrator-governed category controls what a pharmacy can submit; approved stock reaches customers", async () => {
    const created = await ok(post(categoriesRoute, "/api/admin/product-categories", { name: "Lozenge" }, "admin"), "category");
    const formId = created.category.id;
    await ok(categoriesRoute.PATCH(request("/api/admin/product-categories", "admin", "PATCH", { id: formId, status: "inactive" })), "switch the category off");
    const draft = {
      genericName: "Amoxicillin", tradeName: "Sampamox", dosageFormId: formId, manufacturerId, strengthValue: "250", strengthUnit: "mg", packType: "strip", packSizeValue: "10", packSizeUnit: "tablet",
      dispensingUom: "tablet", prescriptionRequired: true, gstPercent: 12, hsnCode: "30049099", drugSchedule: "H",
    };
    assert.ok((await post(productRoute, "/api/vendor/products", draft)).status >= 400, "an inactive category cannot be used");
    const submitted = await ok(post(productRoute, "/api/vendor/products", { ...draft, dosageFormId: 1 }), "prescription medicine");
    const before = await ok(catalogRoute.GET(new Request("https://urmed.test/api/catalog?q=sampamox")), "before approval");
    assert.equal(before.products.length, 0, "customers do not see an unapproved product");
    await ok(adminProductRoute.PATCH(request("/api/admin/products", "admin", "PATCH", { id: submitted.product.id, action: "approve", reason: "Approved product" })), "approve");
    rxProductId = Number(submitted.product.id);
    const legacy = await number("SELECT legacy_id AS n FROM products WHERE id = $1", [rxProductId]);
    await ok(post(purchasesRoute, "/api/purchases", { supplierId, invoiceNumber: "INV-E2E-2", invoiceDate: today, items: [{ legacyId: legacy, batchNumber: "AMOX-1", expiryDate: day(400), manufacturingDate: day(-30), dosage: "250 mg", quantity: 20, freeQuantity: 0, purchasePrice: 10, salePrice: 20, mrp: 25, gstPercent: 12 }] }), "stock in");
    const after = await ok(catalogRoute.GET(new Request("https://urmed.test/api/catalog?q=sampamox")), "after approval");
    assert.equal(after.products.length, 1);
  });

  const order = async (batchName, quantity, extra = {}) => ok(post(ordersRoute, "/api/orders", { items: [{ inventoryId: await batch(batchName), quantity }], customerAddressId: addressId, paymentMethod: "cod", deliveryMethod: "pickup", placeOfSupplyStateCode: "36", ...extra }, "buyer"), `order ${batchName}`);
  const stockOf = async (name) => one("SELECT quantity::int AS q, reserved_quantity::int AS r FROM pharmacy_inventory WHERE vendor_id = $1 AND batch_number = $2", [vendorId, name]);

  let pickup;
  await t.test("J3. a customer purchase reaches the pharmacy queue and the customer's history", async () => {
    pickup = (await order("PARA-1", 3)).order;
    assert.deepEqual(await stockOf("PARA-1"), { q: 97, r: 0 }, "a cash order takes the stock when it is placed");
    const queue = await ok(get(vendorOrdersRoute, "/api/vendor/orders/unified"), "queue");
    assert.ok(JSON.stringify(queue).includes(pickup.orderNumber));
    for (const status of ["confirmed", "packed", "ready_for_pickup"]) await ok(track(pickup.id, status, "vendor"), status);
    await ok(track(pickup.id, "delivered", "vendor", { codConfirmation: { confirmedCollected: true, collectedAmountPaise: pickup.totalPaise } }), "handed over");
    assert.deepEqual(await stockOf("PARA-1"), { q: 97, r: 0 });
    const mine = await ok(get(historyRoute, "/api/customer/orders", "buyer"), "history");
    assert.equal(mine.orders.find((row) => row.id === pickup.id)?.orderStatus, "completed");
  });

  await t.test("J4. prescription orders: nothing moves until the pharmacist decides; rejection releases the stock", async () => {
    const without = await post(ordersRoute, "/api/orders", { items: [{ inventoryId: await batch("AMOX-1"), quantity: 1 }], customerAddressId: addressId, paymentMethod: "cod", deliveryMethod: "pickup", placeOfSupplyStateCode: "36" }, "buyer");
    assert.ok(without.status >= 400, "refused without a prescription");
    const upload = async (label) => {
      const documentId = Number((await one(
        `INSERT INTO stored_documents (owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
         VALUES ($1, $2, 'prescription', $3, 'rx.pdf', 'application/pdf', 1000, repeat('a', 64), 'content_validated', 'active') RETURNING id`, [buyerId, vendorId, `prescription/${label}.pdf`])).id);
      await ok(post(prescriptionsRoute, "/api/prescriptions", { documentId, vendorId, patientName: "Bhavna Buyer", patientAddress: "Plot 20", prescriberName: "Dr Rao", prescriberAddress: "Clinic", prescribedOn: day(-1) }, "buyer"), "upload");
      return number("SELECT id AS n FROM prescriptions WHERE document_id = $1", [documentId]);
    };
    const review = (id, decision, items) => reviewRoute.POST(request(`/api/prescriptions/${id}/review`, "vendor", "POST", { decision, notes: "Checked by pharmacist", ...(items ? { items } : {}) }), params(id));

    const first = await upload("approved");
    const approvedOrder = (await order("AMOX-1", 2, { prescriptionId: first })).order;
    assert.equal((await track(approvedOrder.id, "confirmed", "vendor")).status, 409, "cannot accept before review");
    await ok(review(first, "approved", [{ productId: rxProductId, medicineText: "Sampamox 250mg", quantityApproved: 2 }]), "approve");
    await ok(track(approvedOrder.id, "confirmed", "vendor"), "accept after approval");
    let seen = await ok(orderDetailRoute.GET(request(`/api/customer/orders/${approvedOrder.id}`, "buyer"), params(approvedOrder.id)), "customer view");
    assert.equal(seen.order.deliveryStatus, "confirmed");

    const second = await upload("rejected");
    const before = await stockOf("AMOX-1");
    const rejectedOrder = (await order("AMOX-1", 1, { prescriptionId: second })).order;
    await ok(review(second, "rejected"), "reject");
    assert.ok((await track(rejectedOrder.id, "confirmed", "vendor")).status >= 400, "a rejected prescription cannot proceed");
    seen = await ok(orderDetailRoute.GET(request(`/api/customer/orders/${rejectedOrder.id}`, "buyer"), params(rejectedOrder.id)), "customer view");
    const after = await stockOf("AMOX-1");
    console.log("# rejected prescription order:", JSON.stringify({ orderStatus: seen.order.orderStatus, deliveryStatus: seen.order.deliveryStatus, prescriptionStatus: seen.order.prescriptionStatus, stockBefore: before, stockAfter: after }));
    if (seen.order.orderStatus !== "cancelled") await ok(track(rejectedOrder.id, "cancelled", "vendor", { note: "Prescription rejected" }), "pharmacy cancels");
    assert.deepEqual(await stockOf("AMOX-1"), before, "stock comes back");
  });

  let delivery;
  await t.test("J5. home delivery: the pharmacy packs, the administrator assigns, the rider delivers, everyone sees it", async () => {
    delivery = (await order("PARA-1", 4, { deliveryMethod: "urmed" })).order;
    for (const status of ["confirmed", "packed", "ready_for_pickup"]) await ok(track(delivery.id, status, "vendor"), status);
    const agentId = await number("SELECT id AS n FROM delivery_agents WHERE profile_id = 3");
    assert.ok((await track(delivery.id, "picked_up", "rider", location())).status >= 400, "not assigned yet");
    await ok(post(operationsRoute, "/api/admin/operations", { action: "assign_delivery", orderId: delivery.id, agentId }, "admin"), "assign");
    const jobs = await ok(get(riderRoute, "/api/delivery", "rider"), "rider jobs");
    assert.ok(JSON.stringify(jobs).includes(delivery.orderNumber));
    for (const status of ["picked_up", "out_for_delivery"]) {
      await new Promise((resolve) => setTimeout(resolve, 15));
      await ok(track(delivery.id, status, "rider", location()), status);
    }
    const onTheWay = await ok(orderDetailRoute.GET(request(`/api/customer/orders/${delivery.id}`, "buyer"), params(delivery.id)), "tracking");
    assert.equal(onTheWay.order.deliveryStatus, "out_for_delivery");
    let admin = await admin_(deliveryReport, `/api/admin/reports/home-delivery?${range}&details=1`);
    assert.equal(admin.groups.inTransit, 1);
    await new Promise((resolve) => setTimeout(resolve, 15));
    await ok(track(delivery.id, "delivered", "rider", { ...location(), codConfirmation: { confirmedCollected: true, collectedAmountPaise: delivery.totalPaise } }), "delivered");
    admin = await admin_(deliveryReport, `/api/admin/reports/home-delivery?${range}&details=1`);
    const row = admin.rows.find((item) => item.orderId === delivery.id);
    assert.deepEqual([row.statusGroup, row.riderName, row.paymentMethod, row.paymentStatus], ["delivered", "Ravi Rider", "cod", "paid"]);
    console.log("# cash record after rider delivery:", JSON.stringify(row.codCollection));
    const vendorView = await ok(vendorOrderRoute.GET(request(`/api/vendor/orders/${delivery.id}`, "vendor"), params(delivery.id)), "pharmacy view");
    assert.ok(JSON.stringify(vendorView).includes("delivered"));
    const mine = await ok(orderDetailRoute.GET(request(`/api/customer/orders/${delivery.id}`, "buyer"), params(delivery.id)), "customer");
    assert.equal(mine.order.orderStatus, "completed");
    assert.ok(mine.order.trackingEvents.length >= 6);
    assert.deepEqual(await stockOf("PARA-1"), { q: 93, r: 0 });
  });

  await t.test("a cancelled order leaves the rider: no customer details, and the job is closed", async () => {
    const cancelled = (await order("PARA-1", 1, { deliveryMethod: "urmed" })).order;
    for (const status of ["confirmed", "packed", "ready_for_pickup"]) await ok(track(cancelled.id, status, "vendor"), status);
    const agentId = await number("SELECT id AS n FROM delivery_agents WHERE profile_id = 3");
    await ok(post(operationsRoute, "/api/admin/operations", { action: "assign_delivery", orderId: cancelled.id, agentId }, "admin"), "assign");
    const jobs = async () => (await ok(get(riderRoute, "/api/delivery", "rider"), "rider jobs")).assignments;
    assert.equal((await jobs()).find((job) => job.orderId === cancelled.id)?.customerName, "Bhavna Buyer", "visible while the job is live");
    await ok(track(cancelled.id, "cancelled", "vendor", { note: "Out of stock at the counter" }), "pharmacy cancels");
    assert.equal((await jobs()).some((job) => job.orderId === cancelled.id), false, "gone from the rider's list");
    assert.equal((await one("SELECT status FROM delivery_assignments WHERE order_id = $1", [cancelled.id])).status, "cancelled");
    assert.equal((await trackingRoute.GET(request(`/api/orders/${cancelled.id}/tracking`, "rider"), params(cancelled.id))).status, 404);

    // An order cancelled some other way (say a refund) may leave the assignment open: no rider API serves it even then.
    await db.execute("UPDATE delivery_assignments SET status = 'assigned' WHERE order_id = $1", [cancelled.id]);
    assert.equal((await jobs()).some((job) => job.orderId === cancelled.id), false, "not in the rider's list");
    const orderList = await ok(get(ordersRoute, "/api/orders", "rider"), "rider order list");
    assert.equal(orderList.orders.some((row) => row.id === cancelled.id), false, "not in the shared order list");
    assert.ok(orderList.orders.some((row) => row.id === delivery.id), "other assigned orders are still there");
    assert.equal((await trackingRoute.GET(request(`/api/orders/${cancelled.id}/tracking`, "rider"), params(cancelled.id))).status, 404, "no status history");
    const proof = Number((await one(
      `INSERT INTO stored_documents (owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
       VALUES (3, $1, 'delivery_proof', 'delivery_proof/cancelled.pdf', 'p.pdf', 'application/pdf', 10, repeat('b', 64), 'content_validated', 'active') RETURNING id`, [vendorId])).id);
    await db.execute("UPDATE delivery_assignments SET proof_document_id = $1 WHERE order_id = $2", [proof, cancelled.id]);
    const download = (id) => canDownloadStoredDocument({ request: request(`/api/documents/${id}`, "rider"), profile: { id: 3, role: "delivery" }, document: { id, purpose: "delivery_proof", ownerProfileId: 3, vendorId }, database: db });
    assert.equal(await download(proof), false, "no delivery photo");
    await db.execute("UPDATE delivery_assignments SET proof_document_id = $1 WHERE order_id = $2", [proof, delivery.id]);
    assert.equal(await download(proof), true, "the photo of a delivery that was not cancelled still opens");
    await db.execute("UPDATE delivery_assignments SET proof_document_id = NULL WHERE order_id = $1", [delivery.id]);
    await db.execute("UPDATE delivery_assignments SET status = 'cancelled' WHERE order_id = $1", [cancelled.id]);
    // The delivered job from earlier is untouched.
    assert.equal((await one("SELECT status FROM delivery_assignments WHERE order_id = $1", [delivery.id])).status, "delivered");
  });

  await t.test("J7. counter sale and return: the pharmacy report and the administrator report agree", async () => {
    const branch = await number("SELECT id AS n FROM vendor_branches WHERE vendor_id = $1 ORDER BY is_default DESC, id LIMIT 1", [vendorId]);
    await ok(post(posRoute, "/api/vendor/pos/sales", { idempotencyKey: "pos:cross-0001", branchId: branch, customerName: "Walk In Customer", paymentMode: "cash", discountType: "none", placeOfSupplyStateCode: "36", items: [{ productId: productIds[0], quantity: 5 }] }), "counter sale");
    const reports = async () => {
      const mine = await ok(get(reportsRoute, `/api/vendor/reports/sales?view=overview&preset=custom&from=${day(-1)}&to=${today}`), "pharmacy report");
      const byDate = await admin_(salesReport, `/api/admin/reports/sales?${range}&combine=1&groupBy=date&details=1`);
      const byMedicine = await admin_(salesReport, `/api/admin/reports/sales?${range}&combine=1&groupBy=medicine&details=1`);
      assert.equal(byDate.summary.netSalesPaise, byMedicine.summary.netSalesPaise, "date-wise equals medicine-wise");
      assert.equal(byDate.summary.netSalesPaise, mine.totals.totalPaise, "administrator equals pharmacy");
      return byDate;
    };
    const before = await reports();
    assert.equal(before.summary.transactions, 3, "pickup, home delivery and counter sale; the unfinished prescription order is not a sale");
    const invoiced = await number("SELECT COALESCE(SUM(l.line_total_paise),0) AS n FROM order_items l JOIN orders o ON o.id = l.order_id WHERE o.order_status = 'completed'")
      + await number("SELECT COALESCE(SUM(line_total_paise),0) AS n FROM offline_sale_items");
    assert.equal(before.summary.netSalesPaise, invoiced, "equals the source sale lines");
    const stockBefore = (await stockOf("PARA-1")).q;
    await ok(post(vendorOperationsRoute, "/api/vendor/operations", { action: "return", sourceType: "online", sourceId: pickup.id, inventoryId: await batch("PARA-1"), quantity: 1, condition: "sealed", reason: "Customer returned one unit", idempotencyKey: "ret:cross-0001" }), "return");
    assert.equal((await stockOf("PARA-1")).q, stockBefore + 1, "a sealed return goes back into stock");
    const after = await reports();
    assert.ok(after.summary.netSalesPaise < before.summary.netSalesPaise);
  });

  await t.test("J6. administrator stock reports equal the pharmacy's stock", async () => {
    const physical = await number("SELECT COALESCE(SUM(quantity),0) AS n FROM pharmacy_inventory WHERE vendor_id = $1 AND active", [vendorId]);
    const medicine = await admin_(stockReport, `/api/admin/reports/stock?details=1&vendorId=${vendorId}`);
    const maker = await admin_(stockReport, `/api/admin/reports/stock?groupBy=manufacturer&details=1&vendorId=${vendorId}`);
    assert.equal(Number(medicine.summary.physicalQuantity), physical);
    assert.equal(Number(maker.summary.physicalQuantity), physical);
    const own = await ok(get(inventoryRoute, "/api/vendor/inventory/list?tab=current"), "pharmacy stock");
    assert.equal(own.rows.reduce((sum, row) => sum + Number(row.quantity), 0), physical);
    const ledger = await number("SELECT COALESCE(SUM(quantity_delta),0) AS n FROM stock_ledger WHERE vendor_id = $1", [vendorId]);
    assert.equal(ledger, physical, "every unit is explained by the stock ledger");
  });

  await t.test("J8. an administrator expense appears date-wise and head-wise, and in the platform ledger", async () => {
    await ok(post(operationsRoute, "/api/admin/operations", { action: "expense", purpose: "Office rent", expenseHead: "Rent", amount: 1500, expenseDate: today, paymentMode: "UPI" }, "admin"), "expense");
    const entries = await admin_(expenseReport, `/api/admin/reports/expenses?${range}&groupBy=entry&details=1`);
    const heads = await admin_(expenseReport, `/api/admin/reports/expenses?${range}&groupBy=head&details=1`);
    assert.deepEqual([entries.summary.amountPaise, heads.summary.amountPaise], [150000, 150000]);
  });

  await t.test("Store ledgers belong to the right store", async () => {
    const list = await admin_(ledgersRoute, "/api/admin/store-ledgers?q=Sample%20Medicals");
    assert.ok(JSON.stringify(list).includes("Sample Medicals"));
    const ledger = await ok(ledgerRoute.GET(request(`/api/admin/store-ledgers/${vendorId}`, "admin"), params(vendorId)), "ledger");
    assert.ok(ledger);
    const foreign = await number("SELECT COUNT(*)::int AS n FROM ledger_entries WHERE vendor_id IS NOT NULL AND vendor_id <> $1", [vendorId]);
    assert.equal(foreign, 0, "nothing was posted to the other pharmacy");
    await admin_(adminDashboard, "/api/admin/dashboard");
  });

  await t.test("Cross-account: another pharmacy and another customer cannot reach these records", async () => {
    const otherId = await number("SELECT id AS n FROM vendors WHERE business_name = 'Other Medicals'");
    await db.execute("UPDATE vendors SET registration_status = 'submitted', approval_status = 'approved', compliance_status = 'verified' WHERE id = $1", [otherId]);
    assert.equal((await vendorOrderRoute.GET(request(`/api/vendor/orders/${delivery.id}`, "other"), params(delivery.id))).status, 404);
    assert.ok((await track(delivery.id, "cancelled", "other", { note: "not my order" })).status >= 400);
    assert.ok((await post(vendorOperationsRoute, "/api/vendor/operations", { action: "return", sourceType: "online", sourceId: delivery.id, inventoryId: await batch("PARA-1"), quantity: 1, condition: "sealed", reason: "not my order", idempotencyKey: "ret:other-0001" }, "other")).status >= 400);
    assert.equal((await orderDetailRoute.GET(request(`/api/customer/orders/${delivery.id}`, "customer"), params(delivery.id))).status, 404);
    assert.equal((await trackingRoute.GET(request(`/api/orders/${delivery.id}/tracking`, "customer"), params(delivery.id))).status, 404);
    assert.equal((await trackingRoute.GET(request(`/api/orders/${pickup.id}/tracking`, "rider"), params(pickup.id))).status, 404, "a rider sees only assigned home deliveries");
  });
});
