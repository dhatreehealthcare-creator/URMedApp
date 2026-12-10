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
const route = (file) => import(`../../app/api/admin/${file}/route.ts`);
const dashboardRoute = await route("dashboard");
const registrationsRoute = await route("registrations");
const storesRoute = await route("stores/map");
const stockRoute = await route("reports/stock");
const salesRoute = await route("reports/sales");
const deliveryRoute = await route("reports/home-delivery");
const productsRoute = await route("products");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_dashboard_test";
const SUPABASE_URL = "https://supabase.admin-dashboard-test.invalid";
// Today in India, and a timestamp at a given India wall-clock time on a day relative to today.
const day = (offset) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
const ist = (offset, time = "12:00:00") => `${day(offset)}T${time}+05:30`;

test("admin dashboard figures match their source screens, on PostgreSQL", {
  skip: process.env.PG_ADMIN_DASHBOARD_TEST !== "1" && "Set PG_ADMIN_DASHBOARD_TEST=1 for the explicit loopback PostgreSQL test",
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
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status, created_at) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active', '${ist(-60)}'),
      (2, 'auth-owner', 'vendor', 'Owner One', 'one@urmed.test', '9000000001', TRUE, TRUE, 'active', '${ist(-40)}'),
      (3, 'auth-new', 'vendor', 'Owner Two', 'two@urmed.test', '9000000002', TRUE, TRUE, 'active', '${ist(0, "00:10:00")}'),
      (4, 'auth-cust', 'customer', 'Asha Customer', 'asha@urmed.test', '9000000003', TRUE, TRUE, 'active', '${ist(-1, "23:50:00")}');
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 20, true);
    INSERT INTO vendors (id, profile_id, business_name, owner_name, address, home_delivery, registration_status, approval_status, compliance_status, created_at) VALUES
      (10, 2, 'Sample Medicals', 'Owner One', 'Road 36, Jubilee Hills, Hyderabad 500033', TRUE, 'submitted', 'approved', 'verified', '${ist(-40)}'),
      (11, 3, 'New Pharmacy', 'Owner Two', '4 Anna Salai, Chennai - 600002, India', FALSE, 'submitted', 'pending', 'pending', '${ist(0, "00:10:00")}');
    INSERT INTO customer_addresses (profile_id, label, address, latitude, longitude, is_default) VALUES (4, 'Home', '12 Lake View, Coimbatore', '11.0', '76.9', TRUE);
    INSERT INTO categories (id, name, status) VALUES (1, 'General', 'active');
    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 1);
    INSERT INTO products (id, legacy_id, category_id, dosage_form_id, name, normalized_name, trade_name, normalized_trade_name, generic_name, normalized_generic_name, composition, manufacturer, gst_percent, hsn_code, drug_schedule, prescription_required, governance_status, active, source) VALUES
      (1, 101, 1, 1, 'Sampacet', 'sampacet', 'Sampacet', 'sampacet', 'Paracetamol', 'paracetamol', 'Paracetamol 500mg', 'Sample Pharma', 12, '3004', 'OTC', FALSE, 'approved', TRUE, 'manual'),
      (2, 102, 1, 1, 'Newmed', 'newmed', 'Newmed', 'newmed', 'Cetirizine', 'cetirizine', 'Cetirizine 10mg', 'Sample Pharma', 12, '3004', 'OTC', FALSE, 'pending', FALSE, 'manual');
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, reorder_level, gst_percent, active) VALUES
      (1, 10, 1, 'A', '2029-01-31', 500, 1000, 1200, 40, 5, 12, TRUE),
      (2, 10, 1, 'B', '2029-01-31', 500, 1000, 1200, 3, 5, 12, TRUE);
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
  const confirmed = "2026-09-01T00:00:00Z";
  const users = {
    admin: { id: "auth-admin", email: "admin@urmed.test", phone: "+919000000000", email_confirmed_at: confirmed, phone_confirmed_at: confirmed },
    cust: { id: "auth-cust", email: "asha@urmed.test", phone: "+919000000003", email_confirmed_at: confirmed, phone_confirmed_at: confirmed },
  };
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith(`${SUPABASE_URL}/auth/v1/user`)) {
      const user = users[(new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "")];
      return user ? Response.json({ ...user, user_metadata: {} }) : Response.json({ message: "invalid" }, { status: 401 });
    }
    return realFetch(input, init);
  };
  const call = (handler, target, token = "admin") => handler.GET(new Request(`https://urmed.test${target}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  const read = async (handler, target) => {
    const response = await call(handler, target);
    const text = await response.text();
    assert.equal(response.status, 200, `${target}: ${text.slice(0, 400)}`);
    return JSON.parse(text);
  };
  const dashboard = (query = "") => read(dashboardRoute, `/api/admin/dashboard${query}`);

  await t.test("only an administrator can read it", async () => {
    assert.equal((await call(dashboardRoute, "/api/admin/dashboard", null)).status, 401);
    assert.equal((await call(dashboardRoute, "/api/admin/dashboard", "cust")).status, 403);
  });

  await t.test("bad filters are refused", async () => {
    for (const query of ["range=1y", "date=2026-02-30", `date=${day(1)}`]) {
      assert.equal((await call(dashboardRoute, `/api/admin/dashboard?${query}`)).status, 400, query);
    }
  });

  await t.test("with no orders or sales every figure is zero, not an error", async () => {
    const data = await dashboard();
    assert.equal(data.kpis.salesPaise, 0);
    assert.equal(data.kpis.homeDeliveryOrders, 0);
    assert.deepEqual(data.recentOrders, []);
    assert.equal(data.trend.length, 7);
  });

  // Orders: one completed delivery just after midnight India time today (still yesterday in UTC),
  // one completed just before midnight yesterday, one open pickup and one old delivery.
  await setup.query(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, customer_name, subtotal_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, created_at) VALUES
      (1, 'ORD-TODAY', 4, 10, 'Asha', 3000, 3000, 'cod', 'paid', 'pharmacy', 'completed', 'delivered', '${ist(0, "00:20:00")}'),
      (2, 'ORD-YDAY', 4, 10, 'Asha', 2000, 2000, 'cod', 'paid', 'urmed', 'completed', 'delivered', '${ist(-1, "23:40:00")}'),
      (3, 'ORD-PICK', 4, 10, 'Asha', 1000, 1000, 'cod', 'pending', 'pickup', 'received', 'awaiting_confirmation', '${ist(-2)}'),
      (4, 'ORD-OLD', 4, 10, 'Asha', 1000, 1000, 'cod', 'paid', 'pharmacy', 'completed', 'delivered', '${ist(-45)}');
    INSERT INTO order_items (order_id, inventory_id, product_id, product_name, batch_number, quantity, unit_price_paise, taxable_paise, line_total_paise) VALUES
      (1, 1, 1, 'Sampacet', 'A', 3, 1000, 3000, 3000), (2, 1, 1, 'Sampacet', 'A', 2, 1000, 2000, 2000), (4, 1, 1, 'Sampacet', 'A', 1, 1000, 1000, 1000);
    -- The database only accepts an invoice that copies its order exactly.
    INSERT INTO tax_invoices (invoice_number, vendor_id, source_type, source_id, source_number, seller_name, seller_address, seller_email, seller_gstin,
      buyer_name, buyer_address, buyer_gstin, place_of_supply_state_code, payment_mode, currency, snapshot_version,
      gross_paise, discount_paise, subtotal_paise, cgst_paise, sgst_paise, igst_paise, delivery_fee_paise, total_paise, issued_at)
    SELECT 'GST-' || o.order_number, v.id, 'online_order', o.id, o.order_number, v.business_name, v.address, COALESCE(v.email, ''), v.gst_number,
      o.customer_name, o.delivery_address, '', o.place_of_supply_state_code, o.payment_method, 'INR', 1,
      o.total_paise, 0, o.subtotal_paise, 0, 0, 0, o.delivery_fee_paise, o.total_paise, o.created_at
    FROM orders o JOIN vendors v ON v.id = o.vendor_id WHERE o.delivery_status = 'delivered';
  `);

  await t.test("every figure equals the source screen's", async () => {
    const data = await dashboard();
    const [registrations, stores, stock, low, sales, delivery, products] = await Promise.all([
      read(registrationsRoute, "/api/admin/registrations"),
      read(storesRoute, "/api/admin/stores/map"),
      read(stockRoute, "/api/admin/reports/stock"),
      read(stockRoute, "/api/admin/reports/stock?stockState=low"),
      read(salesRoute, `/api/admin/reports/sales?dateFrom=${day(0)}&dateTo=${day(0)}`),
      read(deliveryRoute, "/api/admin/reports/home-delivery"),
      read(productsRoute, "/api/admin/products?status=pending"),
    ]);
    assert.equal(data.kpis.totalRegistrations, registrations.counts.total);
    assert.equal(data.kpis.totalRegistrations, 4);
    assert.equal(data.kpis.registeredStores, stores.counts.total);
    assert.equal(data.kpis.registeredStores, 2);
    assert.equal(data.kpis.stockUnits, stock.summary.physicalQuantity);
    assert.equal(data.kpis.stockUnits, 43);
    assert.equal(data.pending.lowStock, low.summary.total);
    assert.equal(data.pending.lowStock, 1);
    assert.equal(data.kpis.salesPaise, sales.summary.netSalesPaise);
    assert.equal(data.kpis.salesPaise, 3000);
    assert.equal(data.kpis.homeDeliveryOrders, delivery.summary.total);
    assert.equal(data.kpis.homeDeliveryOrders, 2, "the pickup order and the 45-day-old one are not counted");
    assert.equal(data.pending.productApprovals, products.pagination.total);
    assert.equal(data.pending.productApprovals, 1);
    assert.equal(data.pending.vendorRegistrations, 1);
    assert.equal(data.pending.prescriptionReviews, 0);
  });

  await t.test("days turn over at midnight in India", async () => {
    const data = await dashboard();
    assert.equal(data.date, day(0));
    assert.equal(data.kpis.previousSalesPaise, 2000);
    assert.equal(data.kpis.newRegistrations, 1, "00:10 today counts today; 23:50 yesterday does not");
    assert.equal(data.kpis.newHomeDeliveryOrders, 1);
    assert.deepEqual(data.trend.slice(-2).map((point) => point.netSalesPaise), [2000, 3000]);
    const yesterday = await dashboard(`?date=${day(-1)}`);
    assert.equal(yesterday.kpis.salesPaise, 2000);
    assert.equal(yesterday.kpis.newRegistrations, 1);
    assert.equal(yesterday.trend.at(-1).day, day(-1));
  });

  await t.test("each chart period covers the right days", async () => {
    const [week, month, calendar] = await Promise.all([dashboard("?range=7d"), dashboard("?range=30d"), dashboard("?range=month")]);
    assert.equal(week.trend.length, 7);
    assert.equal(month.trend.length, 30);
    assert.equal(calendar.trend.length, Number(day(0).slice(8)));
    assert.equal(calendar.trend[0].day, `${day(0).slice(0, 8)}01`);
    const total = month.trend.reduce((sum, point) => sum + point.netSalesPaise, 0);
    const report = await read(salesRoute, `/api/admin/reports/sales?dateFrom=${day(-29)}&dateTo=${day(0)}`);
    assert.equal(total, report.summary.netSalesPaise);
  });

  await t.test("recent lists show real statuses and only a short location", async () => {
    const data = await dashboard();
    assert.deepEqual(data.recentRegistrations.map((row) => [row.name, row.type, row.location, row.label]), [
      ["New Pharmacy", "vendor", "Chennai", "Pending"],
      ["Asha Customer", "customer", "Coimbatore", "Active"],
      ["Sample Medicals", "vendor", "Hyderabad", "Approved"],
      ["Admin", "admin", "", "Active"],
    ]);
    assert.ok(!Number.isNaN(Date.parse(data.recentRegistrations[0].registeredAt)));
    assert.deepEqual(data.recentOrders.map((row) => [row.orderNumber, row.store, row.type, row.totalPaise, row.label]), [
      ["ORD-TODAY", "Sample Medicals", "Delivery", 3000, "Delivered"],
      ["ORD-YDAY", "Sample Medicals", "Delivery", 2000, "Delivered"],
      ["ORD-PICK", "Sample Medicals", "Pickup", 1000, "New"],
      ["ORD-OLD", "Sample Medicals", "Delivery", 1000, "Delivered"],
    ]);
  });
});
