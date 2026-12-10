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
const storesRoute = await import("../../app/api/admin/stores/map/route.ts");
const publicInventory = await import("../../app/api/inventory/route.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_stores_test";
const SUPABASE_URL = "https://supabase.admin-stores-test.invalid";

test("admin registered stores: counts, filters, map points and privacy, on PostgreSQL", {
  skip: process.env.PG_ADMIN_STORES_TEST !== "1" && "Set PG_ADMIN_STORES_TEST=1 for the explicit loopback PostgreSQL test",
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
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active'),
      (2, 'auth-vendor', 'vendor', 'Asha Owner', 'asha@alpha.test', '9100000001', TRUE, TRUE, 'active'),
      (3, 'auth-customer', 'customer', 'Customer', 'customer@urmed.test', '9200000001', TRUE, TRUE, 'active');
    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, address, latitude, longitude, home_delivery, registration_status, approval_status, compliance_status, suspended_at) VALUES
      (10, 2, 'Alpha Pharmacy', 'Asha Owner', '9100000001', 'asha@alpha.test', '7 Secret Lane, Hyderabad 500001', '17.411111', '78.411111', TRUE, 'submitted', 'approved', 'verified', NULL),
      (11, NULL, 'Beta Medicals', 'Bala', '9100000002', 'bala@beta.test', '2 Anna Salai, Chennai', '13.060000', '80.250000', FALSE, 'submitted', 'pending', 'pending', NULL),
      (12, NULL, 'Gamma Chemists', 'Chitra', '9100000003', 'chitra@gamma.test', '3 Brigade Road, Bengaluru', '', '', FALSE, 'submitted', 'approved', 'verified', NOW()),
      (13, NULL, 'Delta Drugs', 'Dev', '9100000004', 'dev@delta.test', '4 Beach Road, Chennai', '0', '0', TRUE, 'submitted', 'approved', 'verified', NULL);
    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, issuing_authority, valid_from, valid_until, verification_status) VALUES
      (10, 'DL-A', '20B', 'DCA', '2025-01-01', '2099-01-01', 'verified'),
      (12, 'DL-G', '20B', 'DCA', '2025-01-01', '2099-01-01', 'verified'),
      (13, 'DL-D', '20B', 'DCA', '2020-01-01', '2021-01-01', 'verified');
    INSERT INTO pharmacists (vendor_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active) VALUES
      (10, 'P One', 'Council', 'R1', '2025-01-01', '2099-01-01', 'verified', TRUE),
      (12, 'P Two', 'Council', 'R2', '2025-01-01', '2099-01-01', 'verified', TRUE),
      (13, 'P Three', 'Council', 'R3', '2025-01-01', '2099-01-01', 'verified', TRUE);
    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
      VALUES (10, 'Shop front', 'Road 36, Jubilee Hills', '17.4318', '78.4073', TRUE, TRUE, 8, 'published');
    INSERT INTO categories (id, name, status) VALUES (1, 'General', 'active');
    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES (101, 'T1', 't1', 'Test Form', 'active', 901) ON CONFLICT DO NOTHING;
    INSERT INTO products (id, legacy_id, category_id, dosage_form_id, name, normalized_name, trade_name, normalized_trade_name, generic_name, normalized_generic_name, composition, manufacturer, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source)
      VALUES (1, 101, 1, 101, 'Sampacet', 'sampacet', 'Sampacet', 'sampacet', 'Paracetamol', 'paracetamol', 'Paracetamol 500mg', 'Sample Pharma', 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual');
    INSERT INTO pharmacy_inventory (vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, gst_percent, active)
      VALUES (10, 1, 'A', '2029-01-31', 500, 1000, 1200, 20, 12, TRUE);
  `);

  const pool = createPgPool(connectionString, 10);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    await setup.end();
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
  const confirmed = "2026-07-01T00:00:00Z";
  const user = (id, email, phone) => ({ id, email, phone: `+91${phone}`, email_confirmed_at: confirmed, phone_confirmed_at: confirmed });
  const users = {
    admin: user("auth-admin", "admin@urmed.test", "9000000000"),
    vendor: user("auth-vendor", "asha@alpha.test", "9100000001"),
    customer: user("auth-customer", "customer@urmed.test", "9200000001"),
  };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const found = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return found ? Response.json({ ...found, user_metadata: {} }) : Response.json({ message: "invalid" }, { status: 401 });
    }
    return realFetch(input, init);
  };
  const call = (query = "", token = "admin") => storesRoute.GET(new Request(`https://urmed.test/api/admin/stores/map${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  const read = async (query = "") => {
    const response = await call(query);
    const text = await response.text();
    assert.equal(response.status, 200, `${query}: ${text.slice(0, 400)}`);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return JSON.parse(text);
  };
  const names = async (query) => (await read(query)).stores.map((store) => store.businessName);

  await t.test("only administrators can read store locations", async () => {
    for (const [token, status] of [[null, 401], ["vendor", 403], ["customer", 403]]) {
      const response = await call("", token);
      assert.equal(response.status, status, String(token));
      assert.doesNotMatch(await response.text(), /17\.411111|Secret Lane|9100000001/);
    }
  });

  await t.test("lists every store with counts from the records", async () => {
    const data = await read("?pageSize=25");
    assert.deepEqual(data.summary, { total: 4, active: 1, inactive: 3, cities: 3 });
    assert.deepEqual(data.cities, ["Bengaluru", "Chennai", "Hyderabad"]);
    assert.deepEqual(data.stores.map((store) => [store.businessName, store.active, store.inactiveReason, store.city]), [
      ["Alpha Pharmacy", true, "", "Hyderabad"],
      ["Beta Medicals", false, "Awaiting review", "Chennai"],
      ["Delta Drugs", false, "Licence or pharmacist not current", "Chennai"],
      ["Gamma Chemists", false, "Suspended", "Bengaluru"],
    ]);
  });

  await t.test("search by name, location and contact", async () => {
    assert.deepEqual(await names("?q=gamma"), ["Gamma Chemists"]);
    assert.deepEqual(await names("?q=anna%20salai"), ["Beta Medicals"]);
    assert.deepEqual(await names("?q=jubilee"), ["Alpha Pharmacy"]);
    assert.deepEqual(await names("?q=9100000004"), ["Delta Drugs"]);
    assert.deepEqual(await names("?q=chitra%40gamma"), ["Gamma Chemists"]);
    assert.deepEqual(await names("?q=%25"), []);
  });

  await t.test("status and city filters, alone and together", async () => {
    assert.deepEqual(await names("?state=active"), ["Alpha Pharmacy"]);
    assert.deepEqual(await names("?state=inactive"), ["Beta Medicals", "Delta Drugs", "Gamma Chemists"]);
    assert.deepEqual(await names("?city=Chennai"), ["Beta Medicals", "Delta Drugs"]);
    assert.deepEqual(await names("?city=Chennai&state=inactive&q=delta&homeDelivery=yes"), ["Delta Drugs"]);
    assert.deepEqual(await names("?city=Chennai&state=active"), []);
    assert.deepEqual(await names("?status=suspended"), ["Gamma Chemists"]);
    assert.deepEqual(await names("?location=published"), ["Alpha Pharmacy"]);
    for (const bad of ["?state=closed", "?pageSize=1000", "?page=0"]) assert.equal((await call(bad)).status, 400, bad);
  });

  await t.test("map points match the list; stores without coordinates stay in the list only", async () => {
    const data = await read("?pageSize=25");
    assert.deepEqual(data.points.map((point) => [point.businessName, point.published, point.latitude]), [
      ["Alpha Pharmacy", true, 17.4318], ["Beta Medicals", false, 13.06],
    ]);
    assert.equal(data.withoutLocation, 2, "blank coordinates and 0,0 are both unavailable");
    const chennai = await read("?pageSize=25&city=Chennai");
    assert.deepEqual(chennai.points.map((point) => point.businessName), ["Beta Medicals"]);
    assert.equal(chennai.withoutLocation, 1);
  });

  await t.test("private coordinates and addresses never reach the public catalogue", async () => {
    const response = await publicInventory.GET(new Request("https://urmed.test/api/inventory?q=Sampacet"));
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.match(text, /Sampacet/);
    assert.doesNotMatch(text, /17\.411111|78\.411111|Secret Lane|asha@alpha\.test/);
  });

  await t.test("pages keep the filters and markers cover every match", async () => {
    await setup.query(`INSERT INTO vendors (id, business_name, owner_name, address, latitude, longitude, registration_status, approval_status, compliance_status)
      SELECT 100 + n, 'Chain Store ' || lpad(n::text, 2, '0'), 'Owner', 'Main Road, Pune', '18.5' || n, '73.8' || n, 'draft', 'testing', 'pending' FROM generate_series(1, 30) AS n`);
    const first = await read("?city=Pune&pageSize=25");
    const second = await read("?city=Pune&pageSize=25&page=2");
    assert.deepEqual(first.pagination, { page: 1, pageSize: 25, total: 30, totalPages: 2 });
    assert.equal(second.stores.length, 5);
    assert.equal(first.points.length, 30);
    assert.equal(new Set([...first.stores, ...second.stores].map((store) => store.vendorId)).size, 30);
    assert.deepEqual(first.summary, { total: 34, active: 1, inactive: 33, cities: 4 });
  });
});
