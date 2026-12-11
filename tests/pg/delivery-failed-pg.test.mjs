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
const { canRequestFullRefund } = await import("../../lib/payment-lifecycle.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_delivery_failed_test";
const SUPABASE_URL = "https://supabase.delivery-failed-test.invalid";

test("a delivery that cannot be made, on PostgreSQL", {
  skip: process.env.PG_DELIVERY_FAILED_TEST !== "1" && "Set PG_DELIVERY_FAILED_TEST=1 for the explicit loopback PostgreSQL test",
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

  const stock = async () => { const row = await db.queryOne("SELECT quantity, reserved_quantity AS reserved FROM pharmacy_inventory WHERE id = 1"); return [Number(row.quantity), Number(row.reserved)]; };
  const state = (id) => db.queryOne("SELECT delivery_status AS delivery, order_status AS \"order\", payment_status AS payment, inventory_status AS inventory FROM orders WHERE id = $1", [id]);
  const assignments = async (id) => (await db.query("SELECT status FROM delivery_assignments WHERE order_id = $1 ORDER BY id", [id])).rows.map((row) => row.status);
  const onTheWay = async () => {
    const order = await placeReadyOrder();
    await assignTo(order.id, 1);
    await step(order.id, "picked_up");
    await step(order.id, "out_for_delivery");
    return order;
  };
  const fail = (id) => step(id, "delivery_failed", { note: "Could not deliver: Customer not at home" });

  const first = await onTheWay();
  const held = await stock();

  await t.test("a reason is required", async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await track(first.id, "delivery_failed", "r1", gps())).status, 400);
    assert.equal((await state(first.id)).delivery, "out_for_delivery");
  });

  // On PostgreSQL a cash order takes its stock when it is placed, and gives it back only on cancellation.
  await t.test("the rider reports it: no money is taken and the stock stays with the order", async () => {
    await fail(first.id);
    const now = await state(first.id);
    assert.deepEqual([now.delivery, now.order, now.inventory], ["delivery_failed", "processing", "committed"]);
    assert.notEqual(now.payment, "paid");
    assert.equal(Number((await db.queryOne("SELECT COUNT(*) AS n FROM cod_collections WHERE order_id = $1", [first.id])).n), 0);
    assert.deepEqual(await stock(), held);
    assert.deepEqual(await assignments(first.id), ["delivery_failed"]);
    const reason = await db.queryOne("SELECT note FROM delivery_events WHERE order_id = $1 AND status = 'delivery_failed'", [first.id]);
    assert.match(reason.note, /Customer not at home/);
  });

  await t.test("the rider no longer gets the customer's details, but keeps the pharmacy's", async () => {
    const delivery = await read(first.id);
    assert.deepEqual([delivery.customerName, delivery.customerPhone, delivery.deliveryAddress, delivery.latitude, delivery.longitude, delivery.items], ["", "", "", "", "", []]);
    assert.deepEqual([delivery.businessName, delivery.pharmacyPhone], ["Sample Medicals", "9000000002"]);
    const listed = await (await ordersRoute.GET(request("/api/orders", "r1"))).json();
    const seen = JSON.stringify([delivery, listed, await (await riderRoute.GET(request("/api/delivery", "r1"))).json()]);
    for (const value of ["Asha", "Plot 12", "Sampacet", "9000000003"]) assert.equal(seen.includes(value), false, value);
  });

  await t.test("only the pharmacy or an administrator decides what happens next", async () => {
    for (const [token, status] of [["r1", "delivered"], ["r1", "out_for_delivery"], ["r1", "cancelled"], ["cust", "cancelled"], ["cust", "ready_for_pickup"]]) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.ok((await track(first.id, status, token, { ...gps(), note: "Trying anyway" })).status >= 400, `${token} ${status}`);
    }
    assert.equal((await state(first.id)).delivery, "delivery_failed");
  });

  await t.test("send again: the old job closes and a rider is assigned afresh", async () => {
    const response = await track(first.id, "ready_for_pickup", "vendor", { note: "Parcel received back" });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(await assignments(first.id), ["cancelled"]);
    assert.equal((await details(first.id)).status, 404);
    assert.deepEqual(await stock(), held);
    await assignTo(first.id, 2);
    assert.equal((await details(first.id, "r2")).status, 200);
    assert.equal((await details(first.id, "r1")).status, 404);
  });

  await t.test("cancel after the parcel is back: the stock returns and the job disappears", async () => {
    const before = await stock();
    const second = await onTheWay();
    assert.deepEqual(await stock(), [before[0] - 2, before[1]]);
    await fail(second.id);
    const response = await track(second.id, "cancelled", "vendor", { note: "Customer could not be reached" });
    assert.equal(response.status, 200, await response.clone().text());
    const now = await state(second.id);
    assert.deepEqual([now.delivery, now.order, now.inventory], ["cancelled", "cancelled", "released"]);
    assert.deepEqual(await stock(), before);
    assert.deepEqual(await assignments(second.id), ["cancelled"]);
    assert.equal((await details(second.id)).status, 404);
  });

  await t.test("a paid online order can be refunded by the pharmacy, not cancelled by the customer", () => {
    const paid = { paymentMethod: "online", paymentStatus: "paid", inventoryStatus: "committed", orderStatus: "processing", deliveryStatus: "delivery_failed", providerPaymentId: "pay_test" };
    assert.equal(canRequestFullRefund(paid, "vendor"), true);
    assert.equal(canRequestFullRefund(paid, "admin"), true);
    assert.equal(canRequestFullRefund(paid, "customer"), false);
    assert.equal(canRequestFullRefund({ ...paid, deliveryStatus: "out_for_delivery" }, "vendor"), false);
  });
});
