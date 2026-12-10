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
const listRoute = await import("../../app/api/admin/store-ledgers/route.ts");
const ledgerRoute = await import("../../app/api/admin/store-ledgers/[id]/route.ts");
const { postAdminExpense } = await import("../../lib/admin-expense.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_admin_ledgers_test";
const SUPABASE_URL = "https://supabase.admin-ledgers-test.invalid";

test("admin store ledgers, on PostgreSQL", {
  skip: process.env.PG_ADMIN_LEDGERS_TEST !== "1" && "Set PG_ADMIN_LEDGERS_TEST=1 for the explicit loopback PostgreSQL test",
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
    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, email, address, registration_status, approval_status, compliance_status) VALUES
      (10, 2, 'Alpha Pharmacy', 'Asha Owner', '9100000001', 'asha@alpha.test', '1 MG Road, Hyderabad 500001', 'submitted', 'approved', 'verified'),
      (11, NULL, 'Beta Medicals', 'Bala', '9100000002', 'bala@beta.test', '2 Anna Salai, Chennai', 'submitted', 'pending', 'pending'),
      (12, NULL, 'Gamma Chemists', 'Chitra', '9100000003', 'chitra@gamma.test', '', 'draft', 'testing', 'pending');
    -- A counter sale with GST, as the POS records it.
    INSERT INTO ledger_entries (vendor_id, account_code, entry_date, description, debit_paise, credit_paise, reference_type, reference_id) VALUES
      (10, 'CASH_ON_HAND', '2026-08-01', 'Counter receipt POS-1', 11200, 0, 'offline_sale', 1),
      (10, 'SALES', '2026-08-01', 'Counter sale POS-1', 0, 10000, 'offline_sale', 1),
      (10, 'CGST_PAYABLE', '2026-08-01', 'GST for POS-1', 0, 600, 'offline_sale', 1),
      (10, 'SGST_PAYABLE', '2026-08-01', 'GST for POS-1', 0, 600, 'offline_sale', 1);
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

  // Expenses posted through the existing posting function: one for a store (cash) and one for the platform (bank).
  const expense = (vendorId, amountPaise, expenseDate, paymentMode) => postAdminExpense({
    db, vendorId, purpose: `Expense ${expenseDate}`, expenseHead: "Utilities", amountPaise, expenseDate, paymentMode, referenceNumber: "", actorProfileId: 1,
  });
  await expense(10, 3000, "2026-08-05", "Cash");
  await expense(10, 1000, "2026-09-02", "Cash");
  await expense(null, 5000, "2026-08-10", "Bank transfer");

  const snapshot = async () => JSON.stringify([
    (await db.query("SELECT * FROM ledger_entries ORDER BY id")).rows,
    (await db.query("SELECT COUNT(*)::int AS n FROM audit_events")).rows,
    (await db.query("SELECT COUNT(*)::int AS n FROM journal_entries")).rows,
  ]);
  const before = await snapshot();

  const headers = (token) => (token ? { authorization: `Bearer ${token}` } : {});
  const callList = (query = "", token = "admin") => listRoute.GET(new Request(`https://urmed.test/api/admin/store-ledgers${query}`, { headers: headers(token) }));
  const callLedger = (id, query = "", token = "admin") => ledgerRoute.GET(new Request(`https://urmed.test/api/admin/store-ledgers/${id}${query}`, { headers: headers(token) }), { params: Promise.resolve({ id: String(id) }) });
  const read = async (promise) => {
    const response = await promise;
    const text = await response.text();
    assert.equal(response.status, 200, text.slice(0, 400));
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return JSON.parse(text);
  };
  const names = async (query) => (await read(callList(query))).stores.map((row) => row.name);

  await t.test("only administrators can read ledgers", async () => {
    for (const [token, status] of [[null, 401], ["vendor", 403], ["customer", 403]]) {
      assert.equal((await callList("", token)).status, status, `list ${token}`);
      assert.equal((await callLedger(10, "", token)).status, status, `ledger ${token}`);
    }
  });

  await t.test("lists every store, with real totals and stores that have no entries", async () => {
    const data = await read(callList());
    assert.deepEqual(data.summary, { stores: 3, storesWithEntries: 1, entries: 10, debitPaise: 20200, creditPaise: 20200 });
    assert.deepEqual(data.stores.map((row) => [row.name, row.entries, row.debitPaise, row.creditPaise, row.lastEntry]), [
      ["Alpha Pharmacy", 8, 15200, 15200, "2026-09-02"],
      ["Platform (no store)", 2, 5000, 5000, "2026-08-10"],
      ["Beta Medicals", 0, 0, 0, ""],
      ["Gamma Chemists", 0, 0, 0, ""],
    ]);
  });

  await t.test("search, store selection and period filters", async () => {
    assert.deepEqual(await names("?q=beta"), ["Beta Medicals"]);
    assert.deepEqual(await names("?q=9100000001"), ["Alpha Pharmacy"]);
    assert.deepEqual(await names("?store=11"), ["Beta Medicals"]);
    assert.deepEqual(await names("?store=0"), ["Platform (no store)"]);
    assert.deepEqual(await names("?q=nothing-here"), []);
    const september = await read(callList("?dateFrom=2026-09-01&dateTo=2026-09-30"));
    assert.deepEqual([september.summary.entries, september.summary.debitPaise], [2, 1000]);
    for (const bad of ["?dateFrom=2026-13-01", "?dateFrom=2026-09-02&dateTo=2026-09-01", "?pageSize=1000", "?page=0"]) assert.equal((await callList(bad)).status, 400, bad);
  });

  await t.test("one store's ledger shows its own entries and account totals", async () => {
    const data = await read(callLedger(10));
    assert.equal(data.store.name, "Alpha Pharmacy");
    assert.deepEqual(data.totals, { entries: 8, debitPaise: 15200, creditPaise: 15200 });
    assert.deepEqual(data.accounts.map((row) => [row.accountCode, row.debitPaise, row.creditPaise, row.netPaise]), [
      ["CASH_ON_HAND", 11200, 4000, 7200], ["CGST_PAYABLE", 0, 600, -600], ["EXPENSE", 4000, 0, 4000], ["SALES", 0, 10000, -10000], ["SGST_PAYABLE", 0, 600, -600],
    ]);
    assert.equal(data.entries[0].date, "2026-09-02", "newest first");
    assert.ok(data.entries.every((entry) => entry.runningPaise === null), "no running total across mixed accounts");
    const platform = await read(callLedger(0));
    assert.deepEqual(platform.accounts.map((row) => row.accountCode), ["BANK_CLEARING", "EXPENSE"]);
  });

  await t.test("a running total follows one account from its first entry, even inside a period", async () => {
    const all = await read(callLedger(10, "?account=CASH_ON_HAND"));
    assert.deepEqual(all.entries.map((entry) => [entry.date, entry.debitPaise, entry.creditPaise, entry.runningPaise]), [
      ["2026-09-02", 0, 1000, 7200], ["2026-08-05", 0, 3000, 8200], ["2026-08-01", 11200, 0, 11200],
    ]);
    const september = await read(callLedger(10, "?account=CASH_ON_HAND&dateFrom=2026-09-01"));
    assert.deepEqual(september.entries.map((entry) => entry.runningPaise), [7200], "earlier entries still count");
    assert.equal((await callLedger(10, "?account=cash';--")).status, 400);
  });

  await t.test("pages, empty ledgers and unknown stores", async () => {
    const first = await read(callLedger(10, "?pageSize=5"));
    const second = await read(callLedger(10, "?pageSize=5&page=2"));
    assert.deepEqual(first.pagination, { page: 1, pageSize: 5, total: 8, totalPages: 2 });
    assert.equal(new Set([...first.entries, ...second.entries].map((entry) => entry.id)).size, 8);
    const empty = await read(callLedger(11));
    assert.deepEqual([empty.totals.entries, empty.entries, empty.accounts], [0, [], []]);
    assert.equal((await callLedger(999)).status, 404);
    assert.equal((await callLedger("abc")).status, 400);
  });

  await t.test("viewing changed no ledger line, audit record or GL journal", async () => {
    assert.equal(await snapshot(), before);
  });
});
