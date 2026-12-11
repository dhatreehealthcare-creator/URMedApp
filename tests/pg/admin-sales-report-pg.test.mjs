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
const route = await import("../../app/api/admin/reports/sales/route.ts");
const { loadSalesOverview } = await import("../../lib/vendor-sales-report.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_sales_test";
const SUPABASE_URL = "https://supabase.admin-sales-test.invalid";

test("admin sales report, on PostgreSQL", {
  skip: process.env.PG_ADMIN_SALES_TEST !== "1" && "Set PG_ADMIN_SALES_TEST=1 for the explicit loopback PostgreSQL test",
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

  const order = (id, vendor, status, subtotal, fee = 0) => `(${id}, 'ORD-${id}', 3, ${vendor}, ${subtotal}, ${subtotal + fee}, ${fee}, 'cod', 'paid', 'pickup', '${status}', 'delivered', 'Customer')`;
  const orderItem = (order_, product, quantity, line, tax = 0) => `(${order_}, 1, ${product}, 'x', 'B', ${quantity}, ${Math.round(line / quantity)}, ${line - tax}, ${tax / 2}, ${tax / 2}, ${line})`;
  const sale = (id, vendor, total) => `(${id}, 'POS-${id}', ${vendor}, ${total}, 0, ${total}, 'cash', 1)`;
  const saleItem = (id, sale_, product, quantity, line, tax = 0, discount = 0) => `(${id}, ${sale_}, 1, ${product}, 'B', '2029-01-01', ${quantity}, ${Math.round((line + discount) / quantity)}, ${discount}, 12, ${line - tax}, ${tax / 2}, ${tax / 2}, ${tax}, ${line})`;
  const invoice = (id, vendor, type, source, total, at) => `(${id}, 'INV-${id}', 'Seller', 'Address', 'Buyer', ${vendor}, '${type}', ${source}, 'SRC-${source}', '', '36', ${total}, ${total}, ${total}, '${at}')`;
  const completed = (sale_, vendor, at) => `(${sale_}, ${vendor}, 'completed', 1, 'f', '{}', '${at}')`;
  // Fixture rows are written directly: the report only reads, and posting rules are tested elsewhere.
  await setup.query("SET session_replication_role = replica");
  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active'),
      (2, 'auth-vendor', 'vendor', 'Owner', 'owner@urmed.test', '9100000001', TRUE, TRUE, 'active'),
      (3, 'auth-customer', 'customer', 'Customer', 'customer@urmed.test', '9200000001', TRUE, TRUE, 'active');
    INSERT INTO vendors (id, profile_id, business_name, owner_name, registration_status, approval_status, compliance_status) VALUES
      (10, 2, 'North Pharmacy', 'Owner', 'submitted', 'approved', 'verified'), (11, NULL, 'South Pharmacy', 'Owner', 'submitted', 'approved', 'verified');
    INSERT INTO categories (id, name, status) VALUES (1, 'General', 'active');
    INSERT INTO products (id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name, generic_name, normalized_generic_name, composition, manufacturer, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source) VALUES
      (1, 101, 1, 'Sampacet', 'sampacet', 'Sampacet', 'sampacet', 'P', 'p', 'P', 'Alpha Labs', 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual'),
      (2, 102, 1, 'Brufen', 'brufen', 'Brufen', 'brufen', 'I', 'i', 'I', 'Beta Pharma', 0, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual');
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, gst_percent, active)
      VALUES (1, 10, 1, 'B', '2029-01-01', 500, 1120, 1200, 100, 12, TRUE);

    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, total_paise, delivery_fee_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, customer_name) VALUES
      ${order(1, 10, "completed", 3240, 500)}, ${order(2, 11, "completed", 3000)}, ${order(3, 10, "cancelled", 5600)}, ${order(4, 10, "placed", 7000)}, ${order(5, 10, "completed", 9000)};
    INSERT INTO order_items (order_id, inventory_id, product_id, product_name, batch_number, quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, line_total_paise) VALUES
      ${orderItem(1, 1, 2, 2240, 240)}, ${orderItem(1, 2, 1, 1000)}, ${orderItem(2, 2, 3, 3000)}, ${orderItem(3, 1, 5, 5600)}, ${orderItem(4, 1, 5, 7000)}, ${orderItem(5, 1, 5, 9000)};

    -- 1 and 2 are completed counter sales; 3 was never completed. Sale 1 has an Rs 5.20 discount already taken off.
    INSERT INTO offline_sales (id, sale_number, vendor_id, subtotal_paise, tax_paise, total_paise, payment_mode, created_by_profile_id) VALUES
      ${sale(1, 10, 4480)}, ${sale(2, 11, 1120)}, ${sale(3, 10, 8000)};
    INSERT INTO offline_sale_items (id, offline_sale_id, inventory_id, product_id, batch_number, expiry_date, quantity, unit_price_paise, discount_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, tax_paise, line_total_paise) VALUES
      ${saleItem(1, 1, 1, 4, 4480, 480, 520)}, ${saleItem(2, 2, 1, 1, 1120)}, ${saleItem(3, 3, 1, 8, 8000)};
    INSERT INTO offline_sale_events (offline_sale_id, vendor_id, event_type, actor_profile_id, request_fingerprint, evidence_json, created_at) VALUES
      ${completed(1, 10, "2026-03-10T23:50:00+05:30")}, ${completed(2, 11, "2026-04-02T12:00:00+05:30")};

    -- Order 3 (cancelled) has an invoice; order 5 (completed) has none.
    INSERT INTO tax_invoices (id, invoice_number, seller_name, seller_address, buyer_name, vendor_id, source_type, source_id, source_number, seller_gstin, place_of_supply_state_code, gross_paise, subtotal_paise, total_paise, issued_at) VALUES
      ${invoice(1, 10, "online_order", 1, 3740, "2026-03-10T10:00:00+05:30")}, ${invoice(2, 11, "online_order", 2, 3000, "2026-03-11T00:10:00+05:30")},
      ${invoice(3, 10, "online_order", 3, 5600, "2026-03-10T11:00:00+05:30")}, ${invoice(4, 10, "offline_sale", 1, 4480, "2026-03-10T23:50:00+05:30")},
      ${invoice(5, 11, "offline_sale", 2, 1120, "2026-04-02T12:00:00+05:30")}, ${invoice(6, 10, "offline_sale", 3, 8000, "2026-03-10T12:00:00+05:30")};

    -- One completed return of a delivered sale; one still pending; one that is a cancellation, not a return.
    INSERT INTO sales_returns (id, return_number, vendor_id, source_type, source_id, reason, credit_note_number, refund_paise, created_by_profile_id, status, return_category, created_at) VALUES
      (1, 'R1', 10, 'offline', 1, 'x', 'CN1', 1120, 1, 'completed', 'post_delivery_return', '2026-03-12T09:00:00+05:30'),
      (2, 'R2', 10, 'online', 1, 'x', 'CN2', 1000, 1, 'pending', 'post_delivery_return', '2026-03-12T09:00:00+05:30'),
      (3, 'R3', 10, 'online', 1, 'x', 'CN3', 1000, 1, 'completed', 'pre_delivery_cancel', '2026-03-12T09:00:00+05:30');
    INSERT INTO sales_return_items (sales_return_id, inventory_id, quantity, condition, disposition, amount_paise, taxable_paise, tax_paise) VALUES
      (1, 1, 1, 'sealed', 'restock', 1120, 1000, 120), (2, 1, 1, 'sealed', 'restock', 1000, 1000, 0), (3, 1, 1, 'sealed', 'restock', 1000, 1000, 0);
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
  const call = (query, token = "admin") => route.GET(new Request(`https://urmed.test/api/admin/reports/sales?${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  const read = async (query) => {
    const response = await call(query);
    const text = await response.text();
    assert.equal(response.status, 200, `${query}: ${text.slice(0, 500)}`);
    return JSON.parse(text);
  };
  const march = "dateFrom=2026-03-01&dateTo=2026-03-31&combine=1&details=1";
  const net = async (extra) => (await read(`${march}&${extra}`)).summary.netSalesPaise;
  const snapshot = async () => JSON.stringify(await Promise.all(["orders", "offline_sales", "sales_returns", "tax_invoices", "pharmacy_inventory"].map(async (table) => (await db.query(`SELECT * FROM ${table} ORDER BY id`)).rows)));
  const before = await snapshot();

  await t.test("only administrators can read or export", async () => {
    for (const [token, status] of [[null, 401], ["vendor", 403], ["customer", 403]]) {
      assert.equal((await call(march, token)).status, status, String(token));
      assert.equal((await call(`${march}&format=csv`, token)).status, status, `export ${token}`);
    }
  });

  await t.test("counts completed, invoiced sales once and subtracts completed returns", async () => {
    const data = await read(march);
    // Online orders 1 and 2 plus counter sale 1. Not: cancelled, placed, uninvoiced, never-completed, pending return, cancellation.
    assert.deepEqual([data.summary.transactions, data.summary.soldQuantity, data.summary.returnedQuantity], [3, 10, 1]);
    assert.deepEqual([data.summary.grossSalesPaise, data.summary.returnedPaise, data.summary.netSalesPaise], [10720, 1120, 9600]);
    assert.deepEqual(data.channels, { onlineTransactions: 2, offlineTransactions: 1, onlineNetPaise: 6240, offlineNetPaise: 3360, storeCount: 2 });
    assert.equal(data.summary.netGstPaise, 600, "GST on sales less GST reversed on the return; the delivery fee is not sales");
  });

  await t.test("date-wise rows use the Indian day", async () => {
    const data = await read(`${march}&groupBy=date&sort=date&direction=desc`);
    assert.deepEqual(data.rows.map((row) => [row.activityDate, row.transactions, row.soldQuantity, row.returnedPaise, row.netSalesPaise]), [
      ["2026-03-12", 0, 0, 1120, -1120],
      ["2026-03-11", 1, 3, 0, 3000], // 00:10 on the 11th in India is still the 10th in UTC
      ["2026-03-10", 2, 7, 0, 7720], // includes the 23:50 counter sale
    ]);
    assert.equal((await read("dateFrom=2026-03-11&dateTo=2026-03-11&combine=1")).summary.netSalesPaise, 3000);
    assert.equal((await read("dateFrom=2026-03-10&dateTo=2026-03-10&combine=1")).summary.netSalesPaise, 7720);
  });

  await t.test("medicine-wise rows come from the same sales", async () => {
    const data = await read(`${march}&groupBy=medicine&sort=net&direction=desc`);
    assert.deepEqual(data.rows.map((row) => [row.medicineName, row.manufacturerName, row.soldQuantity, row.returnedQuantity, row.grossSalesPaise, row.netSalesPaise]), [
      ["Sampacet", "Alpha Labs", 6, 1, 6720, 5600], ["Brufen", "Beta Pharma", 4, 0, 4000, 4000],
    ]);
    assert.equal(data.rows.reduce((sum, row) => sum + row.netSalesPaise, 0), data.summary.netSalesPaise);
  });

  await t.test("store, channel, medicine and date filters, alone and together", async () => {
    assert.equal(await net("vendorId=11"), 3000);
    assert.equal(await net("vendorId=10"), 6600);
    assert.equal(await net("channel=online"), 6240);
    assert.equal(await net("channel=offline"), 3360);
    assert.equal(await net("q=brufen"), 4000);
    assert.equal(await net("vendorId=10&channel=offline&q=sampacet"), 3360);
    assert.equal(await net("vendorId=11&channel=offline"), 0);
    for (const bad of ["dateFrom=2026-03-02&dateTo=2026-03-01", "dateFrom=2024-01-01&dateTo=2026-03-01", `${march}&interval=year`, `${march}&channel=retail`, `${march}&pageSize=101`]) {
      assert.equal((await call(bad)).status, 400, bad);
    }
  });

  await t.test("daily, weekly and monthly trend points add up to the report", async () => {
    for (const interval of ["day", "week", "month"]) {
      for (const extra of ["", "&vendorId=10", "&q=brufen", "&channel=online"]) {
        const data = await read(`dateFrom=2026-03-01&dateTo=2026-04-30&combine=1&details=1&interval=${interval}${extra}`);
        assert.equal(data.trend.reduce((sum, point) => sum + point.netSalesPaise, 0), data.summary.netSalesPaise, `${interval}${extra}`);
      }
    }
    const daily = await read(`${march}&interval=day`);
    assert.equal(daily.trend.length, 31, "days without sales are included as zero");
    const weekly = await read(`${march}&interval=week`);
    assert.deepEqual(weekly.trend.slice(0, 3).map((point) => [point.from, point.to, point.netSalesPaise]), [
      ["2026-03-01", "2026-03-01", 0], ["2026-03-02", "2026-03-08", 0], ["2026-03-09", "2026-03-15", 9600],
    ]);
    const monthly = await read("dateFrom=2026-03-01&dateTo=2026-04-30&combine=1&details=1&interval=month");
    assert.deepEqual(monthly.trend.map((point) => [point.from, point.to, point.netSalesPaise]), [["2026-03-01", "2026-03-31", 9600], ["2026-04-01", "2026-04-30", 1120]]);
  });

  await t.test("agrees with the pharmacy's own sales report", async () => {
    const pharmacy = await loadSalesOverview(db, { vendorId: 10, branchId: null, defaultBranchId: 0 }, { from: "2026-03-01", to: "2026-03-31", days: 31 });
    const total = pharmacy.trend.points.reduce((sum, point) => sum + point.offlinePaise + point.onlinePaise, 0);
    assert.equal(total, await net("vendorId=10"));
  });

  await t.test("viewing changed no sales or stock record", async () => {
    assert.equal(await snapshot(), before);
  });

  await t.test("export holds every row with the filters and reconciles", async () => {
    await setup.query("SET session_replication_role = replica");
    await setup.query(`
      INSERT INTO products (id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name, generic_name, normalized_generic_name, composition, manufacturer, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source)
        SELECT 1000 + n, 5000 + n, 1, 'Bulk ' || n, 'bulk ' || n, 'Bulk ' || n, 'bulk ' || n, 'B', 'b', 'B', 'Gamma Co', 0, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual' FROM generate_series(1, 130) n;
      INSERT INTO offline_sales (id, sale_number, vendor_id, subtotal_paise, tax_paise, total_paise, payment_mode, created_by_profile_id) VALUES (50, 'POS-50', 10, 13000, 0, 13000, 'cash', 1);
      INSERT INTO offline_sale_items (id, offline_sale_id, inventory_id, product_id, batch_number, expiry_date, quantity, unit_price_paise, gst_percent, taxable_paise, tax_paise, line_total_paise)
        SELECT 1000 + n, 50, 1000 + n, 1000 + n, 'B', '2029-01-01', 1, 100, 0, 100, 0, 100 FROM generate_series(1, 130) n;
      INSERT INTO offline_sale_events (offline_sale_id, vendor_id, event_type, actor_profile_id, request_fingerprint, evidence_json, created_at) VALUES (50, 10, 'completed', 1, 'f', '{}', '2026-05-05T12:00:00+05:30');
      INSERT INTO tax_invoices (id, invoice_number, seller_name, seller_address, buyer_name, vendor_id, source_type, source_id, source_number, seller_gstin, place_of_supply_state_code, gross_paise, subtotal_paise, total_paise, issued_at) VALUES (50, 'INV-50', 'Seller', 'Address', 'Buyer', 10, 'offline_sale', 50, 'POS-50', '', '36', 13000, 13000, 13000, '2026-05-05T12:00:00+05:30');
    `);
    await setup.query("SET session_replication_role = DEFAULT");
    const may = "dateFrom=2026-05-01&dateTo=2026-05-31&combine=1&groupBy=medicine";
    const response = await call(`${may}&format=csv&page=3&pageSize=5`);
    assert.equal(response.status, 200);
    const lines = (await response.text()).split("\r\n");
    assert.equal(lines[0], "Date,Channel,Medicine,Manufacturer,Sale transactions,Return transactions,Sold quantity,Returned quantity,Gross sales paise,Returns paise,Net sales paise");
    assert.equal(lines.length, 131, "header plus all 130 medicines, whatever page is on screen");
    const total = lines.slice(1).reduce((sum, line) => sum + Number(line.split(",").at(-1)), 0);
    assert.equal(total, (await read(may)).summary.netSalesPaise);
    const dates = (await (await call(`${march}&groupBy=date&format=csv`)).text()).split("\r\n");
    assert.equal(dates.length, 4);
    assert.equal(dates.slice(1).reduce((sum, line) => sum + Number(line.split(",").at(-1)), 0), 9600);
    const filtered = (await (await call(`${march}&groupBy=medicine&q=brufen&format=csv`)).text()).split("\r\n");
    assert.deepEqual(filtered.slice(1).map((line) => line.split(",")[2]), ["Brufen"]);
  });

  await t.test("an empty period is zero, not an error", async () => {
    const data = await read("dateFrom=2026-01-01&dateTo=2026-01-31&combine=1&details=1");
    assert.deepEqual([data.rows.length, data.summary.netSalesPaise, data.channels.storeCount, data.trend.length], [0, 0, 0, 31]);
  });
});
