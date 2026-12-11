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
const route = await import("../../app/api/admin/reports/home-delivery/route.ts");
const tracking = await import("../../app/api/orders/[id]/tracking/route.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_delivery_test";
const SUPABASE_URL = "https://supabase.admin-delivery-test.invalid";

test("admin home delivery report, on PostgreSQL", {
  skip: process.env.PG_ADMIN_DELIVERY_TEST !== "1" && "Set PG_ADMIN_DELIVERY_TEST=1 for the explicit loopback PostgreSQL test",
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
  t.after(async () => {
    await setup.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
  });
  await setup.query(execFileSync(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }));
  for (const file of readdirSync("db/pg").filter((name) => name.endsWith(".sql")).sort()) await setup.query(readFileSync(`db/pg/${file}`, "utf8"));

  // id, store, method, delivery status, order status, payment method, payment status, total, placed at (IST)
  const order = (id, vendor, method, status, orderStatus, pay, paid, total, at) => `(${id}, 'HD-${id}', 3, ${vendor}, ${total}, ${total + 500}, 500, '${pay}', '${paid}', '${method}', '${orderStatus}', '${status}', 'Secret Customer', '9999988888', 'Hidden Street', '17.4500', '78.4100', '${at}+05:30')`;
  // Fixture rows are written directly: the report only reads, and delivery rules are tested elsewhere.
  await setup.query("SET session_replication_role = replica");
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active'),
      (2, 'auth-vendor', 'vendor', 'Owner', 'owner@urmed.test', '9100000001', TRUE, TRUE, 'active'),
      (3, 'auth-customer', 'customer', 'Customer', 'customer@urmed.test', '9200000001', TRUE, TRUE, 'active'),
      (4, 'auth-rider', 'delivery', 'Ravi Rider', 'rider@urmed.test', '9300000001', TRUE, TRUE, 'active');
    INSERT INTO vendors (id, profile_id, business_name, owner_name, registration_status, approval_status, compliance_status, latitude, longitude) VALUES
      (10, 2, 'North Pharmacy', 'Owner', 'submitted', 'approved', 'verified', '17.9999', '78.9999'),
      (11, NULL, 'South Pharmacy', 'Owner', 'submitted', 'approved', 'verified', '17.4400', '78.4050');
    INSERT INTO vendor_public_locations (vendor_id, address, latitude, longitude, publication_status) VALUES
      (10, 'Public address', '17.4300', '78.4000', 'published'), (11, 'Draft address', '17.4400', '78.4050', 'draft');
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, total_paise, delivery_fee_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, customer_name, customer_phone, delivery_address, latitude, longitude, created_at) VALUES
      ${order(1, 10, "urmed", "delivered", "completed", "cod", "paid", 1000, "2026-03-10 10:00")},
      ${order(2, 10, "pharmacy", "delivered", "completed", "online", "paid", 2000, "2026-03-11 10:00")},
      ${order(3, 11, "urmed", "out_for_delivery", "processing", "online", "paid", 3000, "2026-03-12 10:00")},
      ${order(4, 11, "urmed", "picked_up", "processing", "cod", "pending", 4000, "2026-03-13 10:00")},
      ${order(5, 10, "pharmacy", "packed", "processing", "cod", "pending", 5000, "2026-03-14 10:00")},
      ${order(6, 10, "pharmacy", "awaiting_confirmation", "placed", "online", "pending", 6000, "2026-03-31 23:30")},
      ${order(7, 10, "pharmacy", "cancelled", "cancelled", "cod", "pending", 7000, "2026-03-15 10:00")},
      ${order(8, 11, "urmed", "packed", "cancelled", "online", "refunded", 8000, "2026-03-16 10:00")},
      ${order(9, 10, "pickup", "delivered", "completed", "cod", "paid", 9000, "2026-03-17 10:00")},
      ${order(10, 10, "pharmacy", "delivered", "completed", "cod", "paid", 1000, "2026-04-01 00:15")},
      ${order(11, 10, "pharmacy", "returned_to_store", "processing", "online", "paid", 1100, "2026-03-17 11:00")};
    INSERT INTO delivery_agents (id, profile_id) VALUES (1, 4);
    INSERT INTO delivery_assignments (id, order_id, agent_id, status, assigned_at, picked_up_at, delivered_at) VALUES
      (1, 1, 1, 'delivered', '2026-03-10 10:10+05:30', '2026-03-10 10:30+05:30', '2026-03-10 11:30+05:30');
    INSERT INTO delivery_events (id, order_id, status, actor_profile_id, created_at) VALUES
      (1, 1, 'confirmed', 2, '2026-03-10 10:05+05:30'), (2, 1, 'delivered', 4, '2026-03-10 11:30+05:30');
    INSERT INTO cod_collections (collection_number, order_id, vendor_id, delivery_method, collected_by_profile_id, accounting_mode, collection_date, expected_amount_paise, collected_amount_paise, status, idempotency_key)
      VALUES ('CC-10', 10, 10, 'pharmacy', 2, 'legacy', '2026-04-01', 1500, 1500, 'vendor_self_collected', 'k10');
  `);
  await setup.query("SET session_replication_role = DEFAULT");

  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await db.close();
    await pool.end().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 500));
  });

  delete globalThis.__URMED_D1__;
  process.env.URMED_USE_POSTGRES = "1";
  process.env.DATABASE_URL = connectionString;
  delete process.env.URMED_PG_DATABASE_URL;
  globalThis.__URMED_RUNTIME__ = { APP_STAGE: "testing", SUPABASE_URL, SUPABASE_ANON_KEY: "test-anon-key" };
  const confirmed = "2026-01-01T00:00:00Z";
  const user = (id, email, phone) => ({ id, email, phone: `+91${phone}`, email_confirmed_at: confirmed, phone_confirmed_at: confirmed });
  const users = {
    admin: user("auth-admin", "admin@urmed.test", "9000000000"),
    vendor: user("auth-vendor", "owner@urmed.test", "9100000001"),
    customer: user("auth-customer", "customer@urmed.test", "9200000001"),
  };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const found = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return found ? Response.json({ ...found, user_metadata: {} }) : Response.json({ message: "invalid" }, { status: 401 });
    }
    return realFetch(input, init);
  };
  const bearer = (token) => (token ? { authorization: `Bearer ${token}` } : {});
  const call = (query, token = "admin") => route.GET(new Request(`https://urmed.test/api/admin/reports/home-delivery?${query}`, { headers: bearer(token) }));
  const read = async (query) => {
    const response = await call(query);
    const text = await response.text();
    assert.equal(response.status, 200, `${query}: ${text.slice(0, 500)}`);
    return JSON.parse(text);
  };
  const march = "dateFrom=2026-03-01&dateTo=2026-03-31&details=1";
  const ids = async (extra = "") => (await read(`${march}&pageSize=100&${extra}`)).rows.map((row) => row.orderId).sort((a, b) => a - b);
  const rows = async (sql) => (await db.query(sql)).rows;
  const snapshot = async () => JSON.stringify(await Promise.all(["orders", "delivery_assignments", "delivery_events", "cod_collections", "ledger_entries"].map((table) => rows(`SELECT * FROM ${table} ORDER BY id`))));
  const before = await snapshot();

  await t.test("only administrators can read or export", async () => {
    for (const [token, status] of [[null, 401], ["vendor", 403], ["customer", 403]]) {
      assert.equal((await call(march, token)).status, status, String(token));
      assert.equal((await call(`${march}&format=csv`, token)).status, status, `export ${token}`);
    }
  });

  await t.test("lists home deliveries and groups each status once", async () => {
    const data = await read(march);
    assert.equal(data.summary.total, 9, "the collect-in-store order and the April order are not listed");
    assert.deepEqual(data.groups, { delivered: 2, inTransit: 2, pending: 2, cancelled: 2, other: 1 });
    assert.equal(Object.values(data.groups).reduce((a, b) => a + b, 0), data.summary.total);
    assert.deepEqual(await ids("group=delivered"), [1, 2]);
    assert.deepEqual(await ids("group=in_transit"), [3, 4]);
    assert.deepEqual(await ids("group=pending"), [5, 6]);
    assert.deepEqual(await ids("group=cancelled"), [7, 8], "a cancelled order is cancelled even if its delivery step says packed");
  });

  await t.test("date, store, status, payment and search filters, alone and together", async () => {
    assert.deepEqual(await ids("vendorId=11"), [3, 4, 8]);
    assert.deepEqual(await ids("status=packed"), [5, 8]);
    assert.deepEqual(await ids("cod=cod"), [1, 4, 5, 7]);
    assert.deepEqual(await ids("cod=prepaid"), [2, 3, 6, 8, 11]);
    assert.deepEqual(await ids("cod=paid"), [1]);
    assert.deepEqual(await ids("cod=due"), [4, 5, 7]);
    assert.deepEqual(await ids("q=hd-3"), [3]);
    assert.deepEqual(await ids("q=south"), [3, 4, 8]);
    assert.deepEqual(await ids("q=ravi"), [1]);
    assert.deepEqual(await ids("q=secret"), [], "customers are not searchable");
    assert.deepEqual(await ids("vendorId=11&group=in_transit&cod=cod&q=hd"), [4]);
    assert.deepEqual(await ids("vendorId=10&group=in_transit"), []);
  });

  await t.test("days are Indian days", async () => {
    assert.deepEqual((await read("dateFrom=2026-03-31&dateTo=2026-03-31")).rows.map((row) => row.orderId), [6]);
    assert.deepEqual((await read("dateFrom=2026-04-01&dateTo=2026-04-01")).rows.map((row) => row.orderId), [10]);
  });

  await t.test("pages keep the filters and cover every row once", async () => {
    const first = await read(`${march}&pageSize=5`);
    const second = await read(`${march}&pageSize=5&page=2`);
    assert.deepEqual([first.pagination.total, first.pagination.totalPages, first.rows.length, second.rows.length], [9, 2, 5, 4]);
    assert.equal(new Set([...first.rows, ...second.rows].map((row) => row.orderId)).size, 9);
    assert.deepEqual(second.groups, first.groups, "the cards cover the whole selection, not the page");
  });

  await t.test("the trend adds up to the delivered count under the same filters", async () => {
    for (const extra of ["", "vendorId=10", "cod=cod", "group=pending"]) {
      const data = await read(`${march}&${extra}`);
      assert.equal(data.trend.length, 31);
      assert.equal(data.trend.reduce((sum, point) => sum + point.delivered, 0), data.groups.delivered, extra);
    }
    assert.deepEqual((await read(march)).trend.filter((point) => point.delivered).map((point) => point.day), ["2026-03-10", "2026-03-11"]);
  });

  await t.test("delivery status and payment status stay separate, and cash is only claimed from a record", async () => {
    const byId = new Map((await read(`${march}&pageSize=100`)).rows.map((row) => [row.orderId, row]));
    assert.deepEqual([byId.get(1).deliveryStatus, byId.get(1).paymentMethod, byId.get(1).paymentStatus, byId.get(1).codCollection], ["delivered", "cod", "paid", null], "delivered COD with no cash record");
    assert.deepEqual([byId.get(3).statusGroup, byId.get(3).paymentStatus], ["in_transit", "paid"]);
    assert.equal("codCollection" in byId.get(2), false, "online orders have no cash record");
    const april = await read("dateFrom=2026-04-01&dateTo=2026-04-01&details=1");
    assert.deepEqual(april.rows[0].codCollection, { status: "vendor_self_collected", expectedPaise: 1500, collectedPaise: 1500 });
  });

  await t.test("distance uses only a published store location, and no coordinates or customer details leave the server", async () => {
    const response = await call(`${march}&pageSize=100`);
    const text = await response.text();
    const byId = new Map(JSON.parse(text).rows.map((row) => [row.orderId, row]));
    assert.ok(byId.get(1).estimatedDistanceKm > 0 && byId.get(1).estimatedDistanceKm < 5, "from the published point, not the private one far away");
    assert.equal(byId.get(3).estimatedDistanceKm, null, "unpublished store: no distance rather than the private location");
    const csv = await (await call(`${march}&format=csv`)).text();
    for (const secret of ["17.9999", "78.9999", "17.4400", "17.4300", "17.4500", "Secret Customer", "9999988888", "Hidden Street", "atitude"]) {
      assert.equal(text.includes(secret), false, `report: ${secret}`);
      assert.equal(csv.includes(secret), false, `export: ${secret}`);
    }
  });

  await t.test("order history comes from the existing tracking endpoint", async () => {
    const response = await tracking.GET(new Request("https://urmed.test/api/orders/1/tracking", { headers: bearer("admin") }), { params: Promise.resolve({ id: "1" }) });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).events.map((event) => [event.status, event.actorRole]), [["confirmed", "vendor"], ["delivered", "delivery"]]);
    const denied = await tracking.GET(new Request("https://urmed.test/api/orders/1/tracking", { headers: bearer("vendor") }), { params: Promise.resolve({ id: "999" }) });
    assert.notEqual(denied.status, 200);
  });

  await t.test("viewing changed no order, delivery, cash or ledger record", async () => {
    assert.equal(await snapshot(), before);
  });

  await t.test("export holds every matching order, not just one page", async () => {
    await setup.query("SET session_replication_role = replica");
    await setup.query("INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, customer_name, created_at) SELECT 1000 + n, 'BULK-' || n, 3, 10, 100, 100 + n, 'online', 'paid', 'pharmacy', 'completed', 'delivered', 'x', '2026-05-05 10:00+05:30' FROM generate_series(1, 130) n");
    await setup.query("SET session_replication_role = DEFAULT");
    const may = "dateFrom=2026-05-01&dateTo=2026-05-31";
    const response = await call(`${may}&format=csv&page=3&pageSize=5`);
    assert.equal(response.status, 200);
    const lines = (await response.text()).split("\r\n");
    assert.equal(lines.length, 131, "header plus all 130");
    assert.equal(lines[0].split(",")[4], "Status group");
    assert.equal(lines.slice(1).reduce((sum, line) => sum + Number(line.split(",")[10]), 0), 130 * 100 + (130 * 131) / 2);
    const cancelled = (await (await call(`${march}&group=cancelled&format=csv`)).text()).split("\r\n");
    assert.deepEqual(cancelled.slice(1).map((line) => line.split(",")[0]).sort(), ["HD-7", "HD-8"]);
  });

  await t.test("an order recorded as UPI counts as paid ahead, and keeps its own name", async () => {
    await setup.query("SET session_replication_role = replica");
    await setup.query("INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, customer_name, created_at) VALUES (2000, 'UPI-1', 3, 10, 100, 100, 'upi', 'paid', 'urmed', 'processing', 'confirmed', 'x', '2026-06-05 10:00+05:30')");
    await setup.query("SET session_replication_role = DEFAULT");
    const june = "dateFrom=2026-06-01&dateTo=2026-06-30";
    assert.deepEqual((await read(`${june}&cod=prepaid`)).rows.map((row) => row.paymentMethod), ["upi"]);
    assert.equal((await read(`${june}&cod=cod`)).rows.length, 0);
  });

  await t.test("an empty period is zero, and a range that is too long is refused clearly", async () => {
    const data = await read("dateFrom=2026-01-01&dateTo=2026-01-31&details=1");
    assert.deepEqual([data.rows.length, data.summary.total, data.groups.delivered, data.trend.length], [0, 0, 0, 31]);
    const long = await call("dateFrom=2026-01-01&dateTo=2026-12-31");
    assert.equal(long.status, 400);
    assert.ok((await long.json()).error);
  });
});
