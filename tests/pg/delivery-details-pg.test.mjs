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

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_delivery_details_test";
const SUPABASE_URL = "https://supabase.delivery-details-test.invalid";

test("rider delivery details, on PostgreSQL", {
  skip: process.env.PG_DELIVERY_DETAILS_TEST !== "1" && "Set PG_DELIVERY_DETAILS_TEST=1 for the explicit loopback PostgreSQL test",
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
  const tokens = { admin: ["a-admin", "admin@x.test", "1"], vendor: ["a-vendor", "v@x.test", "2"], cust: ["a-cust", "c@x.test", "3"], r1: ["a-r1", "r1@x.test", "4"], r2: ["a-r2", "r2@x.test", "5"] };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const user = tokens[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return user ? Response.json({ id: user[0], email: user[1], phone: `+91900000000${user[2]}`, email_confirmed_at: "2026-01-01T00:00:00Z", phone_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: {} }) : Response.json({}, { status: 401 });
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

  const order = await placeReadyOrder();
  await t.test("an order that is not assigned to anyone is not available to a rider", async () => {
    assert.equal((await details(order.id)).status, 404);
  });
  await assignTo(order.id, 1);

  await t.test("assigned: the rider gets the customer, address, store phone, items and assignment time", async () => {
    const delivery = await read(order.id);
    assert.deepEqual([delivery.customerName, delivery.customerPhone, delivery.deliveryAddress, delivery.latitude, delivery.longitude],
      ["Asha Customer", "9000000003", "Plot 12 Jubilee Hills", "17.4350", "78.4100"]);
    assert.deepEqual([delivery.businessName, delivery.pharmacyPhone, delivery.paymentMethod, delivery.deliveryStatus], ["Sample Medicals", "9000000002", "cod", "assigned"]);
    assert.deepEqual(delivery.items, [{ name: "Sampacet", quantity: 2 }]);
    assert.ok(delivery.assignedAt);
    assert.equal(delivery.pickedUpAt, null);
    const text = JSON.stringify(delivery);
    for (const secret of ["purchase", "batch", "c@x.test"]) assert.equal(text.toLowerCase().includes(secret), false, secret);
    assert.deepEqual(Object.keys(delivery.events[0]).sort(), ["at", "status"], "history carries no names or positions");
  });

  await t.test("a branch's own number is used when it has one", async () => {
    await db.execute("UPDATE vendor_branches SET phone = '0402345678' WHERE vendor_id = 10");
    const branch = await db.queryOne("SELECT branch_id AS id FROM orders WHERE id = $1", [order.id]);
    assert.equal((await read(order.id)).pharmacyPhone, branch.id ? "0402345678" : "9000000002");
  });

  await t.test("nobody else can open it", async () => {
    for (const [token, status] of [[null, 401], ["cust", 403], ["vendor", 403], ["admin", 403], ["r2", 404]]) {
      assert.equal((await details(order.id, token)).status, status, String(token));
    }
    for (const bad of ["0", "-1", "abc", "999999", "1.5"]) assert.equal((await details(bad)).status, 404, bad);
  });

  // The two other places a rider can read an order: the shared order list and the status history.
  const orderRow = async (id, token = "r1") => (await (await ordersRoute.GET(request("/api/orders", token))).json()).orders.find((row) => row.id === id);
  const history = async (id, token = "r1") => (await (await trackingRoute.GET(request(`/api/orders/${id}/tracking`, token), params(id))).json()).events;

  await t.test("while the job is live, the order list has what the rider needs, and history says only 'Customer'", async () => {
    const row = await orderRow(order.id);
    assert.deepEqual([row.customerName, row.deliveryAddress], ["Asha Customer", "Plot 12 Jubilee Hills"]);
    assert.match(row.items, /Sampacet/);
    for (const events of [await history(order.id), row.trackingEvents]) {
      assert.deepEqual(events.filter((event) => event.actorRole === "customer").map((event) => event.actorName), ["Customer"]);
    }
  });

  await t.test("picked up, then on the way: statuses and times are the recorded ones", async () => {
    await step(order.id, "picked_up");
    let delivery = await read(order.id);
    assert.equal(delivery.deliveryStatus, "picked_up");
    assert.ok(delivery.pickedUpAt);
    assert.equal(delivery.events.some((event) => event.status === "out_for_delivery"), false);
    await step(order.id, "out_for_delivery");
    delivery = await read(order.id);
    assert.equal(delivery.deliveryStatus, "out_for_delivery");
    assert.ok(delivery.events.find((event) => event.status === "out_for_delivery").at);
    assert.equal(delivery.deliveredAt, null);
  });

  await t.test("a repeated step is refused and recorded only once", async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok((await track(order.id, "out_for_delivery", "r1", gps())).status >= 400);
    assert.equal(Number((await db.queryOne("SELECT COUNT(*) AS n FROM delivery_events WHERE order_id = $1 AND status = 'out_for_delivery'", [order.id])).n), 1);
  });

  await t.test("delivered: the order stays readable, without the customer's details or items", async () => {
    const total = Number((await db.queryOne("SELECT total_paise AS t FROM orders WHERE id = $1", [order.id])).t);
    await step(order.id, "delivered", { codConfirmation: { confirmedCollected: true, collectedAmountPaise: total } });
    const delivery = await read(order.id);
    assert.deepEqual([delivery.customerName, delivery.customerPhone, delivery.deliveryAddress, delivery.latitude, delivery.longitude, delivery.items], ["", "", "", "", "", []]);
    assert.equal(delivery.deliveryStatus, "delivered");
    assert.ok(delivery.deliveredAt);
  });

  await t.test("delivered: no rider request returns the customer's name, address or medicines", async () => {
    const row = await orderRow(order.id);
    assert.ok(row, "the order is still listed");
    assert.deepEqual([row.customerName, row.deliveryAddress, row.items], ["", "", ""]);
    const seen = JSON.stringify([row, await history(order.id), await read(order.id), await (await riderRoute.GET(request("/api/delivery", "r1"))).json()]);
    for (const value of ["Asha", "Plot 12", "Sampacet", "9000000003", "c@x.test", "17.4350", "78.4100"]) assert.equal(seen.includes(value), false, value);
  });

  await t.test("the customer, the pharmacy and the administrator still see everything they did", async () => {
    for (const token of ["cust", "vendor", "admin"]) {
      const row = await orderRow(order.id, token);
      assert.deepEqual([row.customerName, row.deliveryAddress], ["Asha Customer", "Plot 12 Jubilee Hills"], token);
      assert.match(row.items, /Sampacet/, token);
      assert.ok((await history(order.id, token)).some((event) => event.actorName === "Asha Customer"), token);
    }
  });

  await t.test("cancelled: nothing at all, even if the assignment was left open", async () => {
    const other = await placeReadyOrder();
    await assignTo(other.id, 1);
    assert.equal((await details(other.id)).status, 200);
    assert.equal((await track(other.id, "cancelled", "vendor", { note: "Cancelled by the pharmacy" })).status, 200);
    let response = await details(other.id);
    assert.equal(response.status, 404);
    assert.doesNotMatch(await response.text(), /Asha|9000000003|Jubilee/);
    await db.execute("UPDATE delivery_assignments SET status = 'assigned' WHERE order_id = $1", [other.id]);
    response = await details(other.id);
    assert.equal(response.status, 404);
  });

  await t.test("an assignment that was withdrawn stops working", async () => {
    const third = await placeReadyOrder();
    await assignTo(third.id, 1);
    await db.execute("UPDATE delivery_assignments SET status = 'cancelled' WHERE order_id = $1", [third.id]);
    assert.equal((await details(third.id)).status, 404);
  });

  await t.test("a suspended rider is refused", async () => {
    await db.execute("UPDATE account_profiles SET status = 'suspended' WHERE id = 4");
    assert.equal((await details(order.id)).status, 403);
  });
});
