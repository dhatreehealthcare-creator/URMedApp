import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.(ts|mjs|js|json)$/.test(specifier) && context.parentURL?.startsWith("file:")) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { listStoreLedgers, loadStoreLedger } = await import("../lib/admin-store-ledgers.ts");

// A minimal stand-in for Cloudflare D1, which staging runs on.
class Statement {
  constructor(sqlite, sql) { this.sqlite = sqlite; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async all() { return { results: this.sqlite.prepare(this.sql).all(...this.values) }; }
}
class D1 { constructor(sqlite) { this.sqlite = sqlite; } prepare(sql) { return new Statement(this.sqlite, sql); } }

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE vendors (id INTEGER PRIMARY KEY,business_name TEXT,owner_name TEXT,phone TEXT,email TEXT,address TEXT);
    CREATE TABLE ledger_entries (id INTEGER PRIMARY KEY AUTOINCREMENT,vendor_id INTEGER,account_code TEXT,entry_date TEXT,
      description TEXT,debit_paise INTEGER,credit_paise INTEGER,reference_type TEXT,reference_id INTEGER);
    INSERT INTO vendors VALUES (1,'Alpha Pharmacy','Asha','9100000001','a@urmed.test','MG Road, Hyderabad'),(2,'Beta Medicals','Bala','','','');
    INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id) VALUES
      (1,'CASH_ON_HAND','2026-08-01','Receipt',900,0,'offline_sale',1),(1,'SALES','2026-08-01','Sale',0,900,'offline_sale',1),
      (1,'EXPENSE','2026-08-03','Power',200,0,'expense',4),(1,'CASH_ON_HAND','2026-08-03','Power',0,200,'expense',4);
  `);
  t.after(() => sqlite.close());
  return new D1(sqlite);
}
const url = (query = "") => new URL(`https://urmed.test/${query}`);

test("D1: directory totals come from the entries; a store without any shows zero", async (t) => {
  const data = await listStoreLedgers(fixture(t), url());
  assert.deepEqual(data.summary, { stores: 2, storesWithEntries: 1, entries: 4, debitPaise: 1100, creditPaise: 1100 });
  assert.deepEqual(data.stores.map((row) => [row.name, row.entries, row.location]), [["Alpha Pharmacy", 4, "Hyderabad"], ["Beta Medicals", 0, ""]]);
});

test("D1: one account gets a running total; mixed accounts do not", async (t) => {
  const db = fixture(t);
  const cash = await loadStoreLedger(db, 1, url("?account=CASH_ON_HAND"));
  assert.deepEqual(cash.entries.map((entry) => entry.runningPaise), [700, 900]);
  const all = await loadStoreLedger(db, 1, url());
  assert.deepEqual(all.entries.map((entry) => entry.runningPaise), [null, null, null, null]);
  const later = await loadStoreLedger(db, 1, url("?account=CASH_ON_HAND&dateFrom=2026-08-02"));
  assert.deepEqual(later.entries.map((entry) => entry.runningPaise), [700]);
});

test("the ledger code only reads, and claims no billing or balance-sheet figures", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  const service = read("../lib/admin-store-ledgers.ts");
  assert.doesNotMatch(service, /\b(INSERT|UPDATE|DELETE)\s/);
  assert.doesNotMatch(service, /gl_enabled|journal_entries/);
  for (const route of ["../app/api/admin/store-ledgers/route.ts", "../app/api/admin/store-ledgers/[id]/route.ts"]) {
    const source = read(route);
    assert.match(source, /requireAdminProfile\(request\)/);
    assert.doesNotMatch(source, /export async function (POST|PUT|PATCH|DELETE)/);
  }
  const ui = read("../app/admin-store-ledgers.tsx");
  assert.doesNotMatch(ui, /Total Billed|Total Received|Outstanding|Store Code|Opening balance:/i);
  assert.match(ui, /There are no opening balances/);
});

test("expense entry stays reachable, and its form no longer fails after saving", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  assert.match(read("../app/admin-portal-shell.tsx"), /label: "Expense entry"/);
  assert.match(read("../app/requirements-portal.tsx"), /section === "expense_entry"\) return <AdminOperationsCenter mode="accounts" \/>/);
  const operations = read("../app/operations-centers.tsx");
  assert.match(operations, /const form=event\.currentTarget;const values=Object\.fromEntries\(new FormData\(form\)\)/);
});
