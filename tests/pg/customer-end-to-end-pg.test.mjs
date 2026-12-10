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
const addressRoute = await route("customer/addresses");
const catalogRoute = await route("catalog");
const detailRoute = await route("catalog/[id]");
const inventoryRoute = await route("inventory");
const ordersRoute = await route("orders");
const trackingRoute = await route("orders/[id]/tracking");
const prescriptionsRoute = await route("prescriptions");
const reviewRoute = await route("prescriptions/[id]/review");
const historyRoute = await route("customer/orders");
const orderDetailRoute = await route("customer/orders/[id]");
const documentRoute = await route("documents/[id]");
const safetyRoute = await route("customer/safety");
const preferenceRoute = await route("notification-preferences");
const vendorOrdersRoute = await route("vendor/orders/unified");
const { processDueReminders } = await import("../../lib/reminder-processing.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_customer_e2e_test";
const SUPABASE_URL = "https://supabase.customer-e2e-test.invalid";
const day = (offset) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);

test("one customer from sign-up to purchase history, on PostgreSQL", {
  skip: process.env.PG_CUSTOMER_E2E_TEST !== "1" && "Set PG_CUSTOMER_E2E_TEST=1 for the explicit loopback PostgreSQL test",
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
  // An approved pharmacy with a published pickup point, one over-the-counter and one prescription medicine.
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-owner', 'vendor', 'Owner Pharmacist', 'owner@urmed.test', '9000000001', TRUE, TRUE, 'active');
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, gst_number, home_delivery, registration_status, approval_status, compliance_status)
      VALUES (10, 1, 'Sample Medicals', 'Owner Pharmacist', '9000000001', 'owner@urmed.test', '36ABCDE1234F1Z5', TRUE, 'submitted', 'approved', 'verified');
    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status)
      VALUES (10, 'DL-1', '20B', 'DCA', '2025-01-01', '2030-01-01', 'verified');
    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
      VALUES (10, 1, 'Owner Pharmacist', 'Council', 'REG-1', '2025-01-01', '2030-01-01', 'verified', TRUE);
    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
      VALUES (10, 'Shop front', 'Road 36, Jubilee Hills', '17.4318', '78.4073', TRUE, TRUE, 8, 'published');
    INSERT INTO categories (id, name, status) VALUES (1, 'General', 'active');
    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 1);
    INSERT INTO products (id, legacy_id, category_id, dosage_form_id, name, normalized_name, trade_name, normalized_trade_name, generic_name, normalized_generic_name, composition, manufacturer, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source)
      VALUES
      (1, 101, 1, 1, 'Sampacet 500mg', 'sampacet 500mg', 'Sampacet', 'sampacet', 'Paracetamol', 'paracetamol', 'Paracetamol 500mg', 'Sample Pharma', 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual'),
      (2, 102, 1, 1, 'Sampamox 500mg', 'sampamox 500mg', 'Sampamox', 'sampamox', 'Amoxicillin', 'amoxicillin', 'Amoxicillin 500mg', 'Sample Pharma', 12, '3004', 'H', TRUE, 'approved', TRUE, 'manual');
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, gst_percent, active)
      VALUES (1, 10, 1, 'OTC-1', '2029-01-31', 500, 1000, 1200, 20, 12, TRUE), (2, 10, 2, 'RX-1', '2029-01-31', 900, 2000, 2400, 20, 12, TRUE);
    SELECT setval(pg_get_serial_sequence('pharmacy_inventory', 'id'), 50, true);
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
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key" };
  const confirmed = "2026-09-01T00:00:00Z";
  const users = {
    owner: { id: "auth-owner", email: "owner@urmed.test", phone: "+919000000001", email_confirmed_at: confirmed, phone_confirmed_at: confirmed },
    // Signed up and confirmed the email, but not the phone yet.
    asha: { id: "auth-asha", email: "asha@urmed.test", phone: "", email_confirmed_at: confirmed, phone_confirmed_at: null },
    ravi: { id: "auth-ravi", email: "ravi@urmed.test", phone: "+919000000003", email_confirmed_at: confirmed, phone_confirmed_at: confirmed },
    copycat: { id: "auth-copy", email: "copy@urmed.test", phone: "+919000000002", email_confirmed_at: confirmed, phone_confirmed_at: confirmed },
  };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const user = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return user ? Response.json({ ...user, user_metadata: {} }) : Response.json({ message: "invalid" }, { status: 401 });
    }
    return realFetch(input, init);
  };

  const request = (target, token, method = "GET", body) => new Request(`https://urmed.test${target}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const ok = async (promise, label) => {
    const response = await promise;
    const text = await response.text();
    assert.ok(response.status >= 200 && response.status < 300, `${label}: ${response.status} ${text.slice(0, 400)}`);
    return JSON.parse(text);
  };
  const get = (handler, target, token = "asha") => handler.GET(request(target, token));
  const post = (handler, target, body, token = "asha") => handler.POST(request(target, token, "POST", body));
  const params = (id) => ({ params: Promise.resolve({ id: String(id) }) });
  const stock = async (id) => db.queryOne("SELECT quantity::int AS q, reserved_quantity::int AS r FROM pharmacy_inventory WHERE id = $1", [id]);
  const track = (orderId, status, token, extra = {}) => trackingRoute.POST(request(`/api/orders/${orderId}/tracking`, token, "POST", { status, ...extra }), params(orderId));

  let addressId = 0;
  await t.test("1. sign-up creates the customer; ordering waits for the phone OTP", async () => {
    const created = await ok(post(profileRoute, "/api/auth/profile", { role: "customer", name: "Asha Customer", phone: "9000000002" }), "sign-up");
    assert.equal(created.onboarding.status, "phone_pending");
    const early = await post(ordersRoute, "/api/orders", { items: [{ inventoryId: 1, quantity: 1 }], customerAddressId: 1, paymentMethod: "cod", deliveryMethod: "pickup", placeOfSupplyStateCode: "36" });
    assert.equal(early.status, 403);
    // The provider confirms the OTP.
    users.asha.phone = "+919000000002";
    users.asha.phone_confirmed_at = confirmed;
    const verified = await ok(get(profileRoute, "/api/auth/profile"), "after OTP");
    assert.equal(verified.onboarding.status, "operational");
  });

  await t.test("2. a phone number or email already registered is refused", async () => {
    const response = await post(profileRoute, "/api/auth/profile", { role: "customer", name: "Copy Cat" }, "copycat");
    assert.equal(response.status, 409);
    assert.ok(!(await response.text()).includes("asha@"), "nothing about the other account is revealed");
  });

  await t.test("3. a delivery address with its map point is saved", async () => {
    await ok(post(addressRoute, "/api/customer/addresses", { action: "save", label: "Home", address: "Plot 12, Jubilee Hills, Hyderabad", latitude: "17.4350", longitude: "78.4100", isDefault: true }), "address");
    const saved = await db.queryOne("SELECT a.id, a.latitude, a.longitude FROM customer_addresses a JOIN account_profiles p ON p.id = a.profile_id WHERE p.auth_user_id = 'auth-asha'");
    addressId = Number(saved.id);
    assert.deepEqual([saved.latitude, saved.longitude].map(Number), [17.435, 78.41]);
    assert.equal((await post(addressRoute, "/api/customer/addresses", { action: "save", label: "Bad", address: "Somewhere far", latitude: "200", longitude: "0" })).status, 400);
  });

  await t.test("4. search, medicine details and live availability", async () => {
    const found = await ok(catalogRoute.GET(new Request("https://urmed.test/api/catalog?q=sampacet")), "search");
    assert.equal(found.products.length, 1);
    assert.equal(found.products[0].name, "Sampacet 500mg");
    const detail = await detailRoute.GET(new Request("https://urmed.test/api/catalog/1"), params(1));
    assert.equal(detail.status, 200, await detail.clone().text());
    const offers = await ok(inventoryRoute.GET(new Request("https://urmed.test/api/inventory?q=sampacet")), "offers");
    assert.equal(offers.inventory[0].id, 1);
    const text = JSON.stringify(offers);
    assert.ok(!text.includes("purchasePricePaise\":500"), "cost price is not public");
  });

  const checkout = (items, extra = {}) => post(ordersRoute, "/api/orders", { items, customerAddressId: addressId, paymentMethod: "cod", deliveryMethod: "pickup", placeOfSupplyStateCode: "36", ...extra });
  let orderId = 0;
  await t.test("5. a cart order reserves stock once, even if submitted twice", async () => {
    assert.equal((await checkout([{ inventoryId: 1, quantity: 999 }])).status >= 400, true, "more than is in stock");
    const first = await ok(checkout([{ inventoryId: 1, quantity: 2 }], { idempotencyKey: "cust-e2e-key-0001" }), "order");
    orderId = first.order.id;
    const again = await ok(checkout([{ inventoryId: 1, quantity: 2 }], { idempotencyKey: "cust-e2e-key-0001" }), "double click");
    assert.equal(again.order.id, orderId);
    assert.equal(Number((await db.queryOne("SELECT COUNT(*)::int AS c FROM orders")).c), 1);
    const changed = await checkout([{ inventoryId: 1, quantity: 3 }], { idempotencyKey: "cust-e2e-key-0001" });
    assert.equal(changed.status, 409);
    assert.equal(first.order.subtotalPaise, 2000);
    assert.equal(first.order.taxPaise, 240);
  });

  let rxOrderId = 0;
  let prescriptionId = 0;
  let documentId = 0;
  await t.test("6. a prescription medicine cannot be ordered without a prescription", async () => {
    const refused = await checkout([{ inventoryId: 2, quantity: 1 }]);
    assert.ok(refused.status >= 400 && refused.status < 500);
    const asha = await db.queryOne("SELECT id FROM account_profiles WHERE auth_user_id = 'auth-asha'");
    documentId = Number((await db.queryOne(
      `INSERT INTO stored_documents (owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
       VALUES ($1, 10, 'prescription', 'prescription/e2e.pdf', 'rx.pdf', 'application/pdf', 1000, repeat('a', 64), 'content_validated', 'active') RETURNING id`, [asha.id])).id);
    await ok(post(prescriptionsRoute, "/api/prescriptions", { documentId, vendorId: 10, patientName: "Asha Customer", patientAddress: "Plot 12", prescriberName: "Dr Rao", prescriberAddress: "Clinic", prescribedOn: day(-1) }), "upload");
    prescriptionId = Number((await db.queryOne("SELECT id FROM prescriptions")).id);
    const placed = await ok(checkout([{ inventoryId: 2, quantity: 1 }], { prescriptionId }), "order with prescription");
    rxOrderId = placed.order.id;
  });

  await t.test("7. the pharmacy cannot accept it until a pharmacist approves", async () => {
    assert.equal((await track(rxOrderId, "confirmed", "owner")).status, 409);
    assert.equal((await post(reviewRoute, `/api/prescriptions/${prescriptionId}/review`, {}, "asha")).status !== 200, true);
    await ok(reviewRoute.POST(request(`/api/prescriptions/${prescriptionId}/review`, "owner", "POST", { decision: "approved", notes: "Checked", items: [{ productId: 2, medicineText: "Sampamox 500mg", quantityApproved: 1 }] }), params(prescriptionId)), "approve");
    await ok(track(rxOrderId, "confirmed", "owner"), "accept");
  });

  await t.test("8. the pharmacy sees both orders and completes the first one", async () => {
    const list = await ok(get(vendorOrdersRoute, "/api/vendor/orders/unified", "owner"), "pharmacy orders");
    assert.equal(list.rows.filter((row) => row.kind === "online").length, 2);
    for (const status of ["confirmed", "packed", "ready_for_pickup"]) await ok(track(orderId, status, "owner"), status);
    const total = Number((await db.queryOne("SELECT total_paise AS t FROM orders WHERE id = $1", [orderId])).t);
    await ok(track(orderId, "delivered", "owner", { codConfirmation: { confirmedCollected: true, collectedAmountPaise: total } }), "delivered");
    assert.deepEqual(await stock(1), { q: 18, r: 0 });
  });

  await t.test("9. purchase history shows this customer's orders and tracking", async () => {
    const history = await ok(get(historyRoute, "/api/customer/orders"), "history");
    assert.equal(history.orders.length, 2);
    const detail = await ok(orderDetailRoute.GET(request(`/api/customer/orders/${orderId}`, "asha"), params(orderId)), "detail");
    assert.equal(detail.order.orderStatus, "completed");
    assert.ok(detail.order.trackingEvents.length >= 4, "delivery timeline");
  });

  await t.test("10. a customer can cancel an order the pharmacy has not accepted, and stock returns", async () => {
    const before = await stock(1);
    const placed = await ok(checkout([{ inventoryId: 1, quantity: 3 }]), "third order");
    await ok(track(placed.order.id, "cancelled", "asha", { note: "Ordered by mistake" }), "cancel");
    assert.deepEqual(await stock(1), before);
    assert.equal((await track(orderId, "cancelled", "asha")).status >= 400, true, "a delivered order cannot be cancelled");
  });

  await t.test("11. another customer can see none of it", async () => {
    await ok(post(profileRoute, "/api/auth/profile", { role: "customer", name: "Ravi Customer", phone: "9000000003" }, "ravi"), "second customer");
    assert.equal((await ok(get(historyRoute, "/api/customer/orders", "ravi"), "history")).orders.length, 0);
    assert.equal((await orderDetailRoute.GET(request(`/api/customer/orders/${orderId}`, "ravi"), params(orderId))).status, 404);
    assert.equal((await ok(get(prescriptionsRoute, "/api/prescriptions", "ravi"), "prescriptions")).prescriptions.length, 0);
    assert.equal((await documentRoute.GET(request(`/api/documents/${documentId}`, "ravi"), params(documentId))).status, 404);
    assert.equal((await track(rxOrderId, "cancelled", "ravi")).status >= 400, true);
    const stolen = await post(ordersRoute, "/api/orders", { items: [{ inventoryId: 1, quantity: 1 }], customerAddressId: addressId, paymentMethod: "cod", deliveryMethod: "pickup", placeOfSupplyStateCode: "36" }, "ravi");
    assert.equal(stolen.status >= 400, true, "another customer's address");
    assert.equal((await historyRoute.GET(request("/api/customer/orders", ""))).status, 401);
  });

  await t.test("12. a pill reminder with a drug name and date is saved and delivered", async () => {
    const save = (body, token = "asha") => post(safetyRoute, "/api/customer/safety", body, token);
    await ok(save({ action: "create_reminder", medicineName: "Sampacet 500mg", dosageInstructions: "After food", reminderTime: "00:00", startDate: day(0), recurrenceRule: "daily" }), "create");
    // Nothing is sent without consent, nor with consent alone while notifications are off.
    assert.equal((await processDueReminders({ db, now: Date.now() })).processed.pills, 0);
    await ok(save({ action: "consent", purpose: "health_reminders", granted: true }), "consent");
    assert.equal((await processDueReminders({ db, now: Date.now() })).processed.pills, 0);
    // The "Turn on notifications" button.
    const settings = await ok(get(preferenceRoute, "/api/notification-preferences"), "preferences");
    const reminder = settings.preferences.find((item) => item.category === "reminder");
    await ok(post(preferenceRoute, "/api/notification-preferences", { category: "reminder", inAppEnabled: true, emailEnabled: reminder.emailEnabled, smsEnabled: false, timeZone: reminder.timeZone, version: reminder.version }), "notifications on");
    assert.equal((await processDueReminders({ db, now: Date.now() })).processed.pills, 1);
    assert.equal((await processDueReminders({ db, now: Date.now() })).processed.pills, 0, "once per day");
    const mine = await ok(get(safetyRoute, "/api/customer/safety"), "reminders");
    assert.equal(mine.reminders[0].medicineName, "Sampacet 500mg");
    assert.ok(mine.notifications.some((item) => /Sampacet/.test(`${item.title} ${item.message}`)));
    const theirs = await ok(get(safetyRoute, "/api/customer/safety", "ravi"), "other");
    assert.equal(theirs.reminders.length, 0);
    const id = mine.reminders[0].id;
    assert.equal((await save({ action: "delete_reminder", id }, "ravi")).status >= 400, true);
    await ok(save({ action: "delete_reminder", id }), "delete");
    assert.equal((await ok(get(safetyRoute, "/api/customer/safety"), "after delete")).reminders.length, 0);
  });
});
