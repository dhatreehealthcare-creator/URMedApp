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
const route = await import("../../app/api/admin/reports/stock/route.ts");
const { loadStockSummary } = await import("../../lib/vendor-stock-alerts.ts");
const { nearExpiryEnd } = await import("../../lib/expiry-window.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_stock_test";
const SUPABASE_URL = "https://supabase.admin-stock-test.invalid";
// The Indian calendar day, as the report uses.
const day = (offset) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);

test("admin stock report, on PostgreSQL", {
  skip: process.env.PG_ADMIN_STOCK_TEST !== "1" && "Set PG_ADMIN_STOCK_TEST=1 for the explicit loopback PostgreSQL test",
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
  const nearEnd = nearExpiryEnd(day(0));
  const dayAfter = new Date(Date.parse(`${nearEnd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const product = (id, name, form, maker, makerId) => `(${id}, ${100 + id}, 1, ${form}, '${name}', '${name.toLowerCase()}', '${name}', '${name.toLowerCase()}', '${name}', '${name.toLowerCase()}', '${name} 1mg', '${maker}', ${makerId}, 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual')`;
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active'),
      (2, 'auth-vendor', 'vendor', 'Owner', 'owner@urmed.test', '9100000001', TRUE, TRUE, 'active'),
      (3, 'auth-customer', 'customer', 'Customer', 'customer@urmed.test', '9200000001', TRUE, TRUE, 'active');
    INSERT INTO vendors (id, profile_id, business_name, owner_name, registration_status, approval_status, compliance_status) VALUES
      (10, 2, 'North Pharmacy', 'Owner', 'submitted', 'approved', 'verified'), (11, NULL, 'South Pharmacy', 'Owner', 'submitted', 'approved', 'verified');
    INSERT INTO categories (id, name, status) VALUES (1, 'General', 'active');
    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES (201, 'T1', 't1', 'Test Tablet', 'active', 901), (202, 'C1', 'c1', 'Test Capsule', 'active', 902);
    -- Sample manufacturers only: the approval workflow that normally creates them is tested elsewhere.
    ALTER TABLE manufacturers DISABLE TRIGGER USER;
    INSERT INTO manufacturers (id, name, normalized_name) VALUES (301, 'Alpha Labs', 'alpha labs'), (302, 'Beta Pharma', 'beta pharma');
    ALTER TABLE manufacturers ENABLE TRIGGER USER;
    INSERT INTO products (id, legacy_id, category_id, dosage_form_id, name, normalized_name, trade_name, normalized_trade_name, generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source) VALUES
      ${product(1, "Aspirin", 201, "Alpha Labs", 301)}, ${product(2, "Brufen", 202, "Alpha Labs", 301)}, ${product(3, "Cetzine", 201, "Beta Pharma", 302)},
      ${product(4, "Dolo", 201, "Beta Pharma", 302)}, ${product(5, "Eldoper", 202, "Gamma Co", "NULL")};
    -- C1 stands for stock that expired while on the shelf. (The database itself deactivates a
    -- batch that is entered already expired, so that rule is switched off for this insert.)
    ALTER TABLE pharmacy_inventory DISABLE TRIGGER USER;
    INSERT INTO pharmacy_inventory (vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, reserved_quantity, reorder_level, quarantine_status, gst_percent, active) VALUES
      (10, 1, 'A1', '${day(700)}', 500, 900, 1000, 100, 0, 10, 'available', 12, TRUE),
      (11, 1, 'A2', '${day(700)}', 500, 900, 1000, 5, 0, 10, 'available', 12, TRUE),
      (10, 2, 'B1', '${day(30)}', 500, 900, 1000, 50, 5, 10, 'available', 12, TRUE),
      (10, 3, 'C1', '${day(-1)}', 500, 900, 1000, 20, 0, 5, 'available', 12, TRUE),
      (10, 4, 'D1', '${day(700)}', 500, 900, 1000, 0, 0, 5, 'available', 12, TRUE),
      (10, 5, 'E1', '${day(700)}', 500, 900, 1000, 30, 0, 5, 'quality_hold', 12, TRUE),
      (10, 5, 'E2', '${nearEnd}', 500, 900, 1000, 40, 0, 5, 'available', 12, TRUE),
      (10, 5, 'E3', '${dayAfter}', 500, 900, 1000, 7, 0, 5, 'available', 12, TRUE),
      (10, 1, 'GONE', '${day(700)}', 500, 900, 1000, 999, 0, 5, 'available', 12, FALSE);
    ALTER TABLE pharmacy_inventory ENABLE TRIGGER USER;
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
  const call = (query = "", token = "admin") => route.GET(new Request(`https://urmed.test/api/admin/reports/stock${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  const read = async (query = "") => {
    const response = await call(query);
    const text = await response.text();
    assert.equal(response.status, 200, `${query}: ${text.slice(0, 500)}`);
    return JSON.parse(text);
  };
  const names = async (query) => (await read(query)).rows.map((row) => row.medicineName);
  const snapshot = async () => JSON.stringify((await db.query("SELECT * FROM pharmacy_inventory ORDER BY id")).rows);
  const before = await snapshot();

  await t.test("only administrators can read or export", async () => {
    for (const [token, status] of [[null, 401], ["vendor", 403], ["customer", 403]]) {
      assert.equal((await call("", token)).status, status, String(token));
      assert.equal((await call("?format=csv", token)).status, status, `export ${token}`);
    }
  });

  await t.test("medicine-wise: one row per medicine, batches added once, matching the inventory table", async () => {
    const data = await read("?details=1");
    assert.deepEqual(data.rows.map((row) => [row.medicineName, row.manufacturerName, row.category, row.batchCount, row.physicalQuantity, row.availableQuantity]), [
      ["Aspirin", "Alpha Labs", "Test Tablet", 2, 105, 105],
      ["Brufen", "Alpha Labs", "Test Capsule", 1, 50, 45],
      ["Cetzine", "Beta Pharma", "Test Tablet", 1, 20, 0],
      ["Dolo", "Beta Pharma", "Test Tablet", 1, 0, 0],
      ["Eldoper", "Gamma Co", "Test Capsule", 3, 77, 47],
    ]);
    const source = await db.queryOne("SELECT SUM(quantity)::int AS units FROM pharmacy_inventory WHERE active");
    assert.equal(data.cards.physicalQuantity, source.units, "inactive batches are left out");
    assert.equal(source.units, 252);
    assert.deepEqual(data.rows[0].batches.map((batch) => [batch.batchNumber, batch.store, batch.availableQuantity, batch.low]), [["A1", "North Pharmacy", 100, false], ["A2", "South Pharmacy", 5, true]]);
    assert.deepEqual(data.rows[4].batches.map((batch) => [batch.batchNumber, batch.availableQuantity, batch.near]), [["E2", 40, true], ["E3", 7, false], ["E1", 0, false]]);
  });

  await t.test("cards count medicines, not batches, with the existing low and expiry rules", async () => {
    const { cards } = await read();
    assert.deepEqual(cards, { medicineCount: 5, physicalQuantity: 252, availableQuantity: 197, lowMedicineCount: 1, nearMedicineCount: 2, outMedicineCount: 2, expiredMedicineCount: 1 });
    const store = await read("?vendorId=10&details=1");
    const near = store.rows.flatMap((row) => row.batches).filter((batch) => batch.near).length;
    const pharmacy = await loadStockSummary(db, { vendorId: 10, branchId: null, defaultBranchId: 0 }, day(0));
    assert.equal(near, pharmacy.nearExpiryBatches, "same near-expiry batches as the pharmacy's Stock Alerts");
  });

  await t.test("stock status filters; expired stock is not counted as near expiry", async () => {
    assert.deepEqual(await names("?stockState=low"), ["Aspirin"]);
    assert.deepEqual(await names("?stockState=near"), ["Brufen", "Eldoper"]);
    assert.deepEqual(await names("?stockState=expired"), ["Cetzine"]);
    assert.deepEqual(await names("?stockState=out"), ["Cetzine", "Dolo"]);
    assert.deepEqual(await names("?stockState=in"), ["Brufen", "Eldoper"]);
    assert.deepEqual(await names("?stockState=quarantined"), ["Eldoper"]);
    assert.deepEqual(await names("?stockState=reserved"), ["Brufen"]);
  });

  await t.test("store, manufacturer and search filters, alone and together", async () => {
    assert.deepEqual(await names("?vendorId=11"), ["Aspirin"]);
    assert.deepEqual(await names("?manufacturer=301"), ["Aspirin", "Brufen"]);
    assert.deepEqual(await names(`?manufacturer=${encodeURIComponent("name:gamma co")}`), ["Eldoper"]);
    assert.deepEqual(await names("?q=bru"), ["Brufen"]);
    assert.deepEqual(await names("?vendorId=10&manufacturer=301&stockState=near&q=bru"), ["Brufen"]);
    assert.deepEqual(await names("?vendorId=11&manufacturer=302"), []);
    assert.equal((await call("?stockState=bogus")).status, 400);
    assert.equal((await call("?pageSize=101")).status, 400);
  });

  await t.test("manufacturer-wise totals reconcile with medicine-wise under every filter", async () => {
    for (const filter of ["", "stockState=low", "stockState=near", "stockState=out", "stockState=expired", "stockState=in", "vendorId=10", "vendorId=11", "manufacturer=302", "q=l", "vendorId=10&stockState=near"]) {
      const medicines = await read(`?groupBy=medicine&pageSize=100&${filter}`);
      const makers = await read(`?groupBy=manufacturer&pageSize=100&details=1&${filter}`);
      for (const key of ["physicalQuantity", "availableQuantity", "batchCount"]) {
        const sum = (rows) => rows.reduce((total, row) => total + row[key], 0);
        assert.equal(sum(makers.rows), sum(medicines.rows), `${key} for "${filter}"`);
      }
      assert.equal(makers.rows.reduce((total, row) => total + row.medicineCount, 0), medicines.pagination.total, `medicines for "${filter}"`);
      assert.equal(makers.distribution.reduce((total, item) => total + item.units, 0), medicines.summary.availableQuantity, `chart for "${filter}"`);
    }
    const all = await read("?groupBy=manufacturer");
    assert.deepEqual(all.rows.map((row) => [row.manufacturerName, row.medicineCount, row.availableQuantity, row.lowMedicineCount, row.nearMedicineCount, row.outMedicineCount]), [
      ["Alpha Labs", 2, 150, 1, 1, 0], ["Beta Pharma", 2, 0, 0, 0, 2], ["Gamma Co", 1, 47, 0, 1, 0],
    ]);
  });

  await t.test("viewing changed no stock", async () => {
    assert.equal(await snapshot(), before);
  });

  await t.test("export holds every matching row, not just one page, with the same filters", async () => {
    await setup.query(`INSERT INTO products (id, legacy_id, category_id, dosage_form_id, name, normalized_name, trade_name, normalized_trade_name, generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source)
      SELECT 1000 + n, 5000 + n, 1, 201, 'Bulk ' || n, 'bulk ' || n, 'Bulk ' || n, 'bulk ' || n, 'Bulk', 'bulk', 'Bulk 1mg', 'Alpha Labs', 301, 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual' FROM generate_series(1, 130) n`);
    await setup.query(`INSERT INTO pharmacy_inventory (vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, reorder_level, gst_percent, active)
      SELECT 10, 1000 + n, 'K' || n, '${day(700)}', 100, 200, 250, 20, 5, 12, TRUE FROM generate_series(1, 130) n`);
    const csv = async (query) => {
      const response = await call(`?format=csv&${query}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-disposition"), /medby-stock-report\.csv/);
      return (await response.text()).split("\r\n");
    };
    const everything = await csv("page=3&pageSize=5");
    assert.equal(everything.length, 136, "header plus all 135 medicines, whatever page is on screen");
    assert.match(everything[0], /^Medicine,Manufacturer,/);
    const beta = await csv("manufacturer=302");
    assert.deepEqual(beta.slice(1).map((line) => line.split(",")[0]), ["Cetzine", "Dolo"]);
    assert.equal((await csv("stockState=low")).length, 2);
    assert.equal((await csv("groupBy=manufacturer")).length, 4);
    const paged = await read("?pageSize=100&page=2");
    assert.deepEqual([paged.pagination.total, paged.rows.length], [135, 35]);
  });
});
