import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { postAdminExpense } from "../lib/admin-expense.ts";
import { GlDomainError } from "../lib/gl-shared.ts";

class Statement {
  constructor(owner, sql) { this.owner = owner; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() { return this.owner.sqlite.prepare(this.sql).get(...this.values) ?? null; }
  async run() {
    const result = this.owner.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
}

class Database {
  constructor(sqlite) { this.sqlite = sqlite; }
  prepare(sql) { return new Statement(this, sql); }
  async batch(statements) {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE expenses (
      id INTEGER PRIMARY KEY,vendor_id INTEGER,purpose TEXT NOT NULL,expense_head TEXT NOT NULL,
      amount_paise INTEGER NOT NULL,expense_date TEXT NOT NULL,payment_mode TEXT NOT NULL,
      reference_number TEXT NOT NULL,created_by_profile_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,vendor_id INTEGER,account_code TEXT NOT NULL,
      entry_date TEXT NOT NULL,description TEXT NOT NULL,debit_paise INTEGER NOT NULL,
      credit_paise INTEGER NOT NULL,reference_type TEXT NOT NULL,reference_id INTEGER NOT NULL,
      created_by_profile_id INTEGER NOT NULL
    );
    CREATE TABLE audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,vendor_id INTEGER,actor_profile_id INTEGER,
      action TEXT NOT NULL,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,
      before_json TEXT NOT NULL,after_json TEXT NOT NULL,reason TEXT NOT NULL,request_id TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL,event_hash TEXT NOT NULL,created_at TEXT NOT NULL
    );
  `);
  t.after(() => sqlite.close());
  return { sqlite, db: new Database(sqlite) };
}

const input = (db) => ({
  db, vendorId: null, purpose: "Cloud hosting", expenseHead: "Infrastructure",
  amountPaise: 11_800, expenseDate: "2026-08-12", paymentMode: "Bank transfer",
  referenceNumber: "INV-2026-08", actorProfileId: 1, requestId: "expense-test",
});

test("admin expense, balanced ledger, and audit evidence commit in one batch", async (t) => {
  const { sqlite, db } = fixture(t);
  const result = await postAdminExpense(input(db));
  assert.equal(result.expenseId, 1);
  assert.deepEqual(sqlite.prepare(`SELECT account_code AS accountCode,debit_paise AS debitPaise,
    credit_paise AS creditPaise FROM ledger_entries ORDER BY id`).all().map((row) => ({ ...row })), [
    { accountCode: "EXPENSE", debitPaise: 11_800, creditPaise: 0 },
    { accountCode: "BANK_CLEARING", debitPaise: 0, creditPaise: 11_800 },
  ]);
  assert.deepEqual({ ...sqlite.prepare("SELECT action,entity_type AS entityType,entity_id AS entityId FROM audit_events").get() }, {
    action: "expense.created", entityType: "expense", entityId: "1",
  });
});

test("a ledger failure rolls back the expense and audit evidence", async (t) => {
  const { sqlite, db } = fixture(t);
  sqlite.exec(`CREATE TRIGGER reject_cash_ledger BEFORE INSERT ON ledger_entries
    WHEN NEW.account_code='BANK_CLEARING' BEGIN SELECT RAISE(ABORT,'forced_ledger_failure'); END;`);
  await assert.rejects(postAdminExpense(input(db)), /forced_ledger_failure/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_entries").get().count, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM audit_events").get().count, 0);
});

test("admin operations delegates expense posting to the atomic service and maps GlDomainError", async () => {
  const { readFile } = await import("node:fs/promises");
  const route = await readFile(new URL("../app/api/admin/operations/route.ts", import.meta.url), "utf8");
  assert.match(route, /postAdminExpense\(\{db,vendorId,purpose,expenseHead,amountPaise/);
  assert.match(route, /if\(error instanceof GlDomainError\)return Response\.json\(\{error:error\.message,code:error\.code\},\{status:error\.status\}\)/);
  assert.match(route, /"Cache-Control": "private, no-store"/);
  assert.doesNotMatch(route, /const result=await db\.prepare\(`INSERT INTO expenses/);
});

test("postAdminExpense preserves legacy posting when GL is disabled and blocks with 409 when GL is enabled", async (t) => {
  const { sqlite, db } = fixture(t);
  sqlite.exec(`
    CREATE TABLE accounting_cutover_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_scope TEXT NOT NULL,
      vendor_id INTEGER,
      cutover_date TEXT,
      gl_enabled INTEGER NOT NULL DEFAULT 0,
      approved_by_profile_id INTEGER,
      approval_note TEXT DEFAULT '' NOT NULL,
      activated_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
    );
    INSERT INTO accounting_cutover_configs (entity_scope, vendor_id, cutover_date, gl_enabled)
    VALUES ('platform', NULL, NULL, 0), ('vendor', 7, NULL, 0);
  `);

  // Legacy mode when gl_enabled = 0 succeeds for both platform and vendor
  const legacyRes = await postAdminExpense(input(db));
  assert.equal(legacyRes.creditAccount, "BANK_CLEARING");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_entries").get().count, 2);

  // Enable GL for platform -> platform expense blocked without allocating/writing rows
  sqlite.prepare("UPDATE accounting_cutover_configs SET gl_enabled = 1, cutover_date = '2026-08-01' WHERE entity_scope = 'platform'").run();
  await assert.rejects(
    () => postAdminExpense(input(db)),
    (error) => error instanceof GlDomainError && error.status === 409 && error.code === "admin_expense_gl_blocked",
  );
  // Pre-cutover backdate also blocked while GL active
  await assert.rejects(
    () => postAdminExpense({ ...input(db), expenseDate: "2026-07-31" }),
    (error) => error instanceof GlDomainError && error.status === 409 && error.code === "pre_cutover_backdate_blocked",
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 1);

  // Enable GL for vendor 7 -> vendor 7 expense blocked, vendor 8 (still gl_enabled = 0 / absent) allowed
  sqlite.prepare("UPDATE accounting_cutover_configs SET gl_enabled = 1, cutover_date = '2026-08-01' WHERE entity_scope = 'vendor' AND vendor_id = 7").run();
  await assert.rejects(
    () => postAdminExpense({ ...input(db), vendorId: 7 }),
    (error) => error instanceof GlDomainError && error.status === 409 && error.code === "admin_expense_gl_blocked",
  );
  const v8 = await postAdminExpense({ ...input(db), vendorId: 8, purpose: "Vendor 8 legacy expense" });
  assert.equal(v8.creditAccount, "BANK_CLEARING");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 2);
});

test("concurrent expense postings allocate unique sequential identifiers without primary-key collision", async (t) => {
  const { sqlite, db } = fixture(t);
  sqlite.exec("CREATE TABLE entity_sequences (entity_name TEXT PRIMARY KEY NOT NULL, last_value INTEGER NOT NULL DEFAULT 0);");
  const created = await Promise.all([
    postAdminExpense({ ...input(db), purpose: "Expense A", referenceNumber: "REF-A", requestId: "req-a" }),
    postAdminExpense({ ...input(db), purpose: "Expense B", referenceNumber: "REF-B", requestId: "req-b" }),
    postAdminExpense({ ...input(db), purpose: "Expense C", referenceNumber: "REF-C", requestId: "req-c" }),
  ]);
  const ids = created.map((item) => item.expenseId).sort((a, b) => a - b);
  assert.deepEqual(ids, [1, 2, 3]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 3);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_entries").get().count, 6);
});
