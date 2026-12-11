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
const ordersRoute = await route("orders");
const trackingRoute = await route("orders/[id]/tracking");
const riderRoute = await route("delivery");
const operationsRoute = await route("admin/operations");
const ridersRoute = await route("admin/riders");
const remittanceRoute = await route("delivery/cod-remittances");
const receivedRoute = await route("admin/cod-remittances/[id]/received");
const custodyRoute = await route("delivery/cod-custody");
const accountRoute = await route("customer/account");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_recent_features_test";
const SUPABASE_URL = "https://supabase.recent-features-test.invalid";

test("riders, cash received, repeated expenses and account deletion, on PostgreSQL", {
  skip: process.env.PG_RECENT_FEATURES_TEST !== "1" && "Set PG_RECENT_FEATURES_TEST=1 for the explicit loopback PostgreSQL test",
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
  await setup.query(`INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
 (1,'a-admin','admin','Admin','admin@x.test','9000000001',TRUE,TRUE,'active'),(2,'a-vendor','vendor','Owner','v@x.test','9000000002',TRUE,TRUE,'active'),
 (3,'a-cust','customer','Asha Customer','c@x.test','9000000003',TRUE,TRUE,'active'),(4,'a-r1','delivery','Rider One','r1@x.test','9000000004',TRUE,TRUE,'active'),
 (5,'a-r2','delivery','Rider Two','r2@x.test','9000000005',TRUE,TRUE,'active');
SELECT setval(pg_get_serial_sequence('account_profiles','id'),20,true);
INSERT INTO delivery_agents (id,profile_id,availability_status,vehicle_number) VALUES (1,4,'available','TS-1'),(2,5,'available','TS-2');
INSERT INTO vendors (id,profile_id,business_name,owner_name,phone,email,gst_number,home_delivery,registration_status,approval_status,compliance_status) VALUES (10,2,'Sample Medicals','Owner','9000000002','v@x.test','36ABCDE1234F1Z5',TRUE,'submitted','approved','verified');
INSERT INTO vendor_licences (vendor_id,licence_number,form_type,issuing_authority,valid_from,valid_until,verification_status) VALUES (10,'DL-1','20B','DCA','2025-01-01','2030-01-01','verified');
INSERT INTO pharmacists (vendor_id,profile_id,full_name,council_name,registration_number,valid_from,valid_until,verification_status,active) VALUES (10,2,'Owner','C','R1','2025-01-01','2030-01-01','verified',TRUE);
INSERT INTO vendor_public_locations (vendor_id,label,address,latitude,longitude,pickup_enabled,service_enabled,service_radius_km,publication_status) VALUES (10,'Shop','Road 36','17.4318','78.4073',TRUE,TRUE,8,'published');
INSERT INTO categories (id,name,status) VALUES (1,'General','active');
INSERT INTO products (id,legacy_id,category_id,name,normalized_name,trade_name,normalized_trade_name,generic_name,normalized_generic_name,composition,manufacturer,gst_percent,hsn_code,drug_schedule,prescription_required,governance_status,active,source) VALUES (1,101,1,'Sampacet','sampacet','Sampacet','sampacet','P','p','P','M',12,'3004','OTC',FALSE,'approved',TRUE,'manual');
INSERT INTO pharmacy_inventory (id,vendor_id,product_id,batch_number,expiry_date,purchase_price_paise,sale_price_paise,mrp_paise,quantity,gst_percent,active) VALUES (1,10,1,'B1','2029-01-31',500,1000,1200,100,12,TRUE);
INSERT INTO customer_addresses (id,profile_id,label,address,latitude,longitude,is_default) VALUES (1,3,'Home','Plot 12 Jubilee Hills','17.4350','78.4100',TRUE);`);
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
  const tokens = { admin: ["a-admin", "admin@x.test", "1"], vendor: ["a-vendor", "v@x.test", "2"], cust: ["a-cust", "c@x.test", "3"], r1: ["a-r1", "r1@x.test", "4"], r2: ["a-r2", "r2@x.test", "5"], newbie: ["a-newbie", "new.rider@x.test", ""] };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const user = tokens[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return user ? Response.json({ id: user[0], email: user[1], phone: user[2] ? `+91900000000${user[2]}` : "", email_confirmed_at: "2026-01-01T00:00:00Z", phone_confirmed_at: user[2] ? "2026-01-01T00:00:00Z" : null, user_metadata: {} }) : Response.json({}, { status: 401 });
    }
    return realFetch(input, init);
  };
  const request = (target, token, method = "GET", body2) => new Request(`https://urmed.test${target}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body2 ? { "content-type": "application/json" } : {}) }, ...(body2 ? { body: JSON.stringify(body2) } : {}) });
  const params = (id) => ({ params: Promise.resolve({ id: String(id) }) });
  const track = (id, status, token, extra = {}) => trackingRoute.POST(request(`/api/orders/${id}/tracking`, token, "POST", { status, ...extra }), params(id));
  const gps = () => ({ latitude: "17.4351", longitude: "78.4101", accuracy: 8, capturedAt: new Date().toISOString() });
  const step = async (id, status, extra = {}) => { await new Promise((resolve) => setTimeout(resolve, 20)); const response = await track(id, status, "r1", { ...gps(), ...extra }); assert.equal(response.status, 200, `${status}: ${await response.clone().text()}`); };
  const details = (id, token = "r1") => riderRoute.GET(request(`/api/delivery?orderId=${id}`, token));
  const read = async (id) => { const response = await details(id); assert.equal(response.status, 200, await response.clone().text()); return (await response.json()).delivery; };
  const placeReadyOrder = async () => {
    const placed = await ordersRoute.POST(request("/api/orders", "cust", "POST", { items: [{ inventoryId: 1, quantity: 2 }], customerAddressId: 1, paymentMethod: "cod", deliveryMethod: "urmed", placeOfSupplyStateCode: "36" }));
    const order = (await placed.json()).order;
    for (const status of ["confirmed", "packed", "ready_for_pickup"]) assert.equal((await track(order.id, status, "vendor")).status, 200);
    return order;
  };
  const assignTo = async (orderId, agentId) => {
    await db.execute("UPDATE delivery_agents SET availability_status = 'available', updated_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [agentId]);
    assert.equal((await operationsRoute.POST(request("/api/admin/operations", "admin", "POST", { action: "assign_delivery", orderId, agentId }))).status, 200);
  };

  // The sample riders were inserted with fixed ids, so move the counter past them.
  await db.query("SELECT setval(pg_get_serial_sequence('delivery_agents', 'id'), 20, true)");
  const send = async (handler, target, token, method, body, context) => {
    const response = await handler(request(target, token, method, body), context);
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const expect = (result, status, label) => { assert.equal(result.status, status, `${label}: ${JSON.stringify(result.body)}`); return result.body; };
  const dispatch = (body) => send(operationsRoute.POST, "/api/admin/operations", "admin", "POST", body);

  await t.test("an administrator adds a rider, who is linked at first verified sign-in", async () => {
    const rider = { name: "New Rider", email: "new.rider@x.test", phone: "9123456780", vehicleType: "bike", vehicleNumber: "ts1" };
    const { agentId } = expect(await send(ridersRoute.POST, "/api/admin/riders", "admin", "POST", rider), 201, "add");
    expect(await send(ridersRoute.POST, "/api/admin/riders", "admin", "POST", { ...rider, phone: "9123456781" }), 409, "same email");
    const list = async () => expect(await send(ridersRoute.GET, "/api/admin/riders", "admin", "GET"), 200, "list").riders.find((item) => item.agentId === agentId);
    assert.equal((await list()).signedIn, false);
    expect(await send(riderRoute.GET, "/api/delivery", "newbie", "GET"), 200, "first sign-in");
    assert.deepEqual([(await list()).signedIn, (await list()).phone], [true, "9123456780"]);
    expect(await send(ridersRoute.PATCH, "/api/admin/riders", "admin", "PATCH", { agentId, active: false }), 200, "pause");
    expect(await send(riderRoute.GET, "/api/delivery", "newbie", "GET"), 403, "a paused rider is refused");
  });

  const order = await placeReadyOrder();
  await t.test("an order can be moved to another rider, or taken back, only before pickup", async () => {
    await assignTo(order.id, 1);
    await db.execute("UPDATE delivery_agents SET availability_status = 'available' WHERE id = 2");
    expect(await dispatch({ action: "assign_delivery", orderId: order.id, agentId: 2 }), 409, "assigning twice");
    expect(await dispatch({ action: "assign_delivery", reassign: true, orderId: order.id, agentId: 2 }), 200, "move");
    assert.equal((await details(order.id)).status, 404);
    assert.equal((await details(order.id, "r2")).status, 200);
    expect(await dispatch({ action: "unassign_delivery", orderId: order.id }), 200, "take back");
    assert.equal((await details(order.id, "r2")).status, 404);
    await assignTo(order.id, 1);
    await step(order.id, "picked_up");
    expect(await dispatch({ action: "unassign_delivery", orderId: order.id }), 409, "after pickup");
  });

  await t.test("cash handed in is confirmed once, without touching the accounts", async () => {
    await step(order.id, "out_for_delivery");
    const total = Number((await db.queryOne("SELECT total_paise AS t FROM orders WHERE id = $1", [order.id])).t);
    await step(order.id, "delivered", { codConfirmation: { confirmedCollected: true, collectedAmountPaise: total } });
    const collection = Number((await db.queryOne("SELECT id FROM cod_collections WHERE order_id = $1", [order.id])).id);
    const handIn = expect(await send(remittanceRoute.POST, "/api/delivery/cod-remittances", "r1", "POST",
      { idempotencyKey: "recent-features-handin-1", collectionIds: [collection], claimedAmountPaise: total, depositMode: "company_cash_office", depositReference: "OFFICE-1" }), 201, "hand in").remittance.id;
    const journals = async () => Number((await db.queryOne("SELECT COUNT(*) AS n FROM journal_entries")).n);
    const before = await journals();
    const receive = (body) => send(receivedRoute.POST, `/api/admin/cod-remittances/${handIn}/received`, "admin", "POST", body, params(handIn));
    expect(await receive({ receivedAmountPaise: total - 100 }), 400, "short without a note");
    expect(await receive({ receivedAmountPaise: total - 100, notes: "One rupee short" }), 201, "confirm");
    expect(await receive({ receivedAmountPaise: total }), 409, "twice");
    const seen = expect(await send(custodyRoute.GET, "/api/delivery/cod-custody", "r1", "GET"), 200, "rider view").receipts;
    assert.deepEqual(seen.map((item) => [item.remittanceId, item.receivedPaise]), [[Number(handIn), total - 100]]);
    assert.equal(await journals(), before);
  });

  await t.test("the same expense sent twice at once is saved once", async () => {
    const expense = { action: "expense", purpose: "Duplicate check", expenseHead: "Compliance", amount: 12, expenseDate: new Date().toISOString().slice(0, 10), paymentMode: "UPI", referenceNumber: "DUP-1" };
    const pair = await Promise.all([dispatch(expense), dispatch(expense)]);
    assert.deepEqual(pair.map((item) => item.status).sort(), [201, 409], JSON.stringify(pair.map((item) => item.body)));
    assert.equal(Number((await db.queryOne("SELECT COUNT(*) AS n FROM expenses WHERE purpose = 'Duplicate check'")).n), 1);
  });

  await t.test("a customer deletes their account; the order records stay", async () => {
    const remove = () => send(accountRoute.DELETE, "/api/customer/account", "cust", "DELETE", { confirm: "DELETE" });
    const open = await placeReadyOrder();
    expect(await remove(), 409, "with an order in progress");
    assert.equal((await track(open.id, "cancelled", "vendor", { note: "Cancelled for this check" })).status, 200);
    const orders = async () => Number((await db.queryOne("SELECT COUNT(*) AS n FROM orders WHERE customer_profile_id = 3")).n);
    const kept = await orders();
    expect(await remove(), 200, "delete");
    const profile = await db.queryOne("SELECT name, email, phone, status FROM account_profiles WHERE id = 3");
    assert.deepEqual([profile.name, profile.email, profile.phone, profile.status], ["Deleted account", "", "", "deleted"]);
    assert.equal(Number((await db.queryOne("SELECT COUNT(*) AS n FROM customer_addresses WHERE profile_id = 3")).n), 0);
    assert.equal(await orders(), kept);
  });
});
