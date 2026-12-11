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
const route = await import("../../app/api/admin/reports/expenses/route.ts");
const operations = await import("../../app/api/admin/operations/route.ts");
const { calendarMonth } = await import("../../lib/admin-reporting.ts");
const { istDateString } = await import("../../lib/date-controls.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_expenses_test";
const SUPABASE_URL = "https://supabase.admin-expenses-test.invalid";

test("admin expenses, on PostgreSQL", {
  skip: process.env.PG_ADMIN_EXPENSES_TEST !== "1" && "Set PG_ADMIN_EXPENSES_TEST=1 for the explicit loopback PostgreSQL test",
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

  await setup.query(`
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active'),
      (2, 'auth-vendor', 'vendor', 'Owner', 'owner@urmed.test', '9100000001', TRUE, TRUE, 'active'),
      (3, 'auth-customer', 'customer', 'Customer', 'customer@urmed.test', '9200000001', TRUE, TRUE, 'active');
    SELECT setval(pg_get_serial_sequence('account_profiles', 'id'), 3);
    INSERT INTO vendors (id, profile_id, business_name, owner_name, registration_status, approval_status, compliance_status) VALUES
      (10, 2, 'North Pharmacy', 'Owner', 'submitted', 'approved', 'verified');
  `);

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
  const call = (query, token = "admin") => route.GET(new Request(`https://urmed.test/api/admin/reports/expenses?${query}`, { headers: bearer(token) }));
  const read = async (query) => {
    const response = await call(query);
    const text = await response.text();
    assert.equal(response.status, 200, `${query}: ${text.slice(0, 500)}`);
    return JSON.parse(text);
  };
  const post = (fields, token = "admin") => operations.POST(new Request("https://urmed.test/api/admin/operations", {
    method: "POST", headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify({ action: "expense", ...fields }),
  }));
  const expense = (purpose, expenseHead, amount, expenseDate, paymentMode, extra = {}) => ({ purpose, expenseHead, amount, expenseDate, paymentMode, ...extra });
  const rows = async (sql) => (await db.query(sql)).rows;
  const counts = async () => (await rows("SELECT (SELECT COUNT(*) FROM expenses)::int AS e, (SELECT COUNT(*) FROM ledger_entries)::int AS l, (SELECT COUNT(*) FROM audit_events WHERE entity_type = 'expense')::int AS a"))[0];
  const march = "dateFrom=2026-03-01&dateTo=2026-03-31&details=1&groupBy=entry";
  const amount = async (extra) => (await read(`${march}&${extra}`)).summary.amountPaise;

  await t.test("only administrators can add, read or export, and a refused request records nothing", async () => {
    for (const [token, status] of [[null, 401], ["vendor", 403], ["customer", 403]]) {
      assert.equal((await post(expense("x", "x", 1, "2026-03-01", "Cash"), token)).status, status, `add ${token}`);
      assert.equal((await call(march, token)).status, status, `read ${token}`);
      assert.equal((await call(`${march}&format=csv`, token)).status, status, `export ${token}`);
    }
    assert.deepEqual(await counts(), { e: 0, l: 0, a: 0 });
  });

  await t.test("incomplete or non-positive entries are rejected", async () => {
    const good = expense("Rent", "Rent", 10, "2026-03-01", "Cash");
    for (const bad of [{ purpose: " " }, { expenseHead: "" }, { amount: 0 }, { amount: -5 }, { amount: "abc" }, { expenseDate: "01/03/2026" }, { paymentMode: "" }]) {
      assert.equal((await post({ ...good, ...bad })).status, 400, JSON.stringify(bad));
    }
    assert.deepEqual(await counts(), { e: 0, l: 0, a: 0 });
  });

  await t.test("the form posts the expense, two balanced ledger lines and an audit record, as before", async () => {
    for (const fields of [
      expense("Store rent March", "Rent", 80000, "2026-03-01", "Bank transfer", { referenceNumber: "RENT-3" }),
      expense("Electricity bill", "Utilities", "18450.50", "2026-03-10", "UPI"),
      expense("Delivery fuel", "Logistics", 1260, "2026-03-10", "Cash"),
      expense("Water", "Utilities", 500, "2026-03-31", "Cash", { vendorId: 10 }),
      expense("Internet", "utilities", 999, "2026-03-15", "UPI"),
      expense("April rent", "Rent", 80000, "2026-04-01", "Bank transfer"),
    ]) assert.equal((await post(fields)).status, 201, fields.purpose);
    assert.deepEqual(await counts(), { e: 6, l: 12, a: 6 });
    assert.deepEqual((await rows("SELECT account_code, debit_paise::int AS debit, credit_paise::int AS credit FROM ledger_entries WHERE reference_type = 'expense' AND reference_id = (SELECT id FROM expenses WHERE purpose = 'Electricity bill') ORDER BY id")),
      [{ account_code: "EXPENSE", debit: 1845050, credit: 0 }, { account_code: "BANK_CLEARING", debit: 0, credit: 1845050 }]);
    assert.deepEqual((await rows("SELECT account_code, SUM(credit_paise)::int AS credit FROM ledger_entries WHERE credit_paise > 0 GROUP BY account_code ORDER BY account_code")),
      [{ account_code: "BANK_CLEARING", credit: 8000000 + 1845050 + 99900 + 8000000 }, { account_code: "CASH_ON_HAND", credit: 176000 }]);
  });

  const snapshot = async () => JSON.stringify([await rows("SELECT * FROM expenses ORDER BY id"), await rows("SELECT * FROM ledger_entries ORDER BY id"), await rows("SELECT * FROM audit_events ORDER BY id")]);
  const before = await snapshot();

  await t.test("date-wise rows carry the required fields, newest first", async () => {
    const data = await read(`${march}&sort=date&direction=desc`);
    assert.deepEqual([data.summary.entryCount, data.summary.amountPaise], [5, 10120950]);
    assert.deepEqual(data.rows.map((row) => row.expenseDate), ["2026-03-31", "2026-03-15", "2026-03-10", "2026-03-10", "2026-03-01"]);
    const rent = data.rows.at(-1);
    assert.deepEqual([rent.purpose, rent.expenseHead, rent.amountPaise, rent.paymentMode, rent.referenceNumber, rent.businessName],
      ["Store rent March", "Rent", 8000000, "Bank transfer", "RENT-3", "Platform / unallocated"]);
    assert.equal(data.rows[0].businessName, "North Pharmacy");
    assert.equal(data.rows.reduce((sum, row) => sum + row.amountPaise, 0), data.summary.amountPaise);
  });

  await t.test("head-wise and store-wise totals reconcile with the date-wise report", async () => {
    const heads = await read(`${march.replace("entry", "head")}&sort=amount&direction=desc`);
    assert.deepEqual(heads.rows.map((row) => [row.label, row.entryCount, row.amountPaise]),
      [["Rent", 1, 8000000], ["Utilities", 2, 1895050], ["Logistics", 1, 126000], ["utilities", 1, 99900]], "heads are listed as typed, not merged");
    assert.deepEqual(heads.byHead.map((row) => row.amountPaise), [8000000, 1895050, 126000, 99900]);
    assert.equal(heads.summary.amountPaise, 10120950);
    const stores = await read(march.replace("entry", "store"));
    assert.equal(stores.rows.reduce((sum, row) => sum + row.amountPaise, 0), 10120950);
  });

  await t.test("date, head, payment and search filters, alone and together", async () => {
    assert.equal(await amount("payment=bank"), 8000000);
    assert.equal(await amount("payment=upi"), 1944950);
    assert.equal(await amount("payment=cash"), 176000);
    assert.equal(await amount("head=Rent"), 8000000);
    assert.equal(await amount("head=Utilities"), 1994950, "the head filter ignores capital letters");
    assert.equal(await amount("q=rent-3"), 8000000, "reference");
    assert.equal(await amount("q=electricity"), 1845050, "purpose");
    assert.equal(await amount("head=Utilities&payment=cash"), 50000);
    assert.equal(await amount("head=Utilities&payment=upi&q=internet"), 99900);
    assert.equal(await amount("head=Rent&payment=cash"), 0);
    assert.equal((await read("dateFrom=2026-03-10&dateTo=2026-03-10&groupBy=entry")).summary.amountPaise, 1971050);
    assert.equal((await read("dateFrom=2026-03-01&dateTo=2026-04-01&groupBy=entry")).summary.amountPaise, 18120950);
  });

  await t.test("trend points add up to the report for every grouping", async () => {
    for (const [interval, points] of [["day", 31], ["week", 6], ["month", 1]]) {
      const data = await read(`${march}&interval=${interval}&payment=upi`);
      assert.equal(data.trend.length, points, interval);
      assert.equal(data.trend.reduce((sum, point) => sum + point.amountPaise, 0), data.summary.amountPaise, interval);
    }
  });

  await t.test("viewing changed no expense, ledger or audit record", async () => {
    assert.equal(await snapshot(), before);
  });

  await t.test("this month and last month are Indian calendar months, whatever dates are selected", async () => {
    const today = istDateString();
    const previous = calendarMonth(today, -1);
    for (const [date, value] of [[today, 100], [previous.dateFrom, 200], [previous.dateTo, 300], [calendarMonth(today, -2).dateTo, 400]]) {
      assert.equal((await post(expense("Month check", "Month check", value, date, "Cash"))).status, 201);
    }
    const data = await read(`${march}&head=Month%20check`);
    assert.deepEqual([data.months.current.amountPaise, data.months.previous.amountPaise, data.summary.amountPaise], [10000, 50000, 0]);
    assert.equal(data.months.current.dateFrom, `${today.slice(0, 7)}-01`);
    assert.ok(data.heads.includes("Month check"));
  });

  await t.test("export holds every row with the filters and reconciles", async () => {
    await setup.query("INSERT INTO expenses (vendor_id, purpose, expense_head, amount_paise, expense_date, payment_mode, reference_number, created_by_profile_id) SELECT NULL, 'Bulk ' || n, 'Bulk', 100 + n, '2026-05-05', 'Cash', 'B-' || n, 1 FROM generate_series(1, 130) n");
    const may = "dateFrom=2026-05-01&dateTo=2026-05-31&groupBy=entry";
    const response = await call(`${may}&format=csv&page=3&pageSize=5`);
    assert.equal(response.status, 200);
    const lines = (await response.text()).split("\r\n");
    assert.equal(lines[0], "Label,Date,Expense head,Store,Purpose,Payment mode,Entries,Amount paise,Reference");
    assert.equal(lines.length, 131, "header plus all 130 expenses, whatever page is on screen");
    assert.equal(lines.slice(1).reduce((sum, line) => sum + Number(line.split(",")[7]), 0), (await read(may)).summary.amountPaise);
    const upi = (await (await call(`${march}&payment=upi&format=csv`)).text()).split("\r\n");
    assert.equal(upi.length, 3);
    assert.equal(upi.slice(1).reduce((sum, line) => sum + Number(line.split(",")[7]), 0), 1944950);
  });

  await t.test("an empty period is zero, not an error", async () => {
    const data = await read("dateFrom=2026-01-01&dateTo=2026-01-31&groupBy=entry&details=1");
    assert.deepEqual([data.rows.length, data.summary.amountPaise, data.byHead.length, data.trend.length], [0, 0, 0, 31]);
  });
});
