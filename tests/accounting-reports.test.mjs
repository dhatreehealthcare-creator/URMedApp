import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { accountLedger, balanceSheet, profitAndLoss, readiness, requireReportDate, trialBalance } from "../lib/accounting-reports.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const platform = { entityScope: "platform", vendorId: null };

function build() {
  const db = new DatabaseSync(":memory:");
  const files = readdirSync(new URL("../drizzle/", import.meta.url))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name) && !/medicine_(catalog_(medicines|manufacturers)|reference|detail)_.*seed/.test(name)).sort();
  for (const file of files) for (const statement of read(`../drizzle/${file}`).split("--> statement-breakpoint")) if (statement.trim()) db.exec(statement);
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    run: async () => { const info = db.prepare(sql).run(...values); return { meta: { changes: Number(info.changes) } }; },
  });
  return { raw: db, d1: { prepare: (sql) => statement(sql) } };
}

let n = 0;
/** One balanced journal. Lines are [accountCode, debit, credit]. */
function journal(raw, { date, type = "system_posting", status = "posted", lines, reverses }) {
  const id = ++n + 5000;
  const debit = lines.reduce((sum, line) => sum + line[1], 0);
  const credit = lines.reduce((sum, line) => sum + line[2], 0);
  const period = raw.prepare("SELECT id FROM accounting_periods WHERE entity_scope = 'platform' AND ? BETWEEN start_date AND end_date").get(date).id;
  raw.prepare(`INSERT INTO journal_entries (id, journal_number, entity_scope, vendor_id, period_id, entry_date, entry_type, idempotency_key, narration, status, total_debit_paise, total_credit_paise, created_by_profile_id, reverses_journal_id)
    VALUES (?, ?, 'platform', NULL, ?, ?, ?, ?, ?, 'draft', 0, 0, 1, ?)`).run(id, `J-${id}`, period, date, type, `key-${id}-${id}`, `Entry ${id}`, reverses ?? null);
  // Rider cash is tracked per rider, so its lines name the rider.
  lines.forEach((line, index) => raw.prepare("INSERT INTO journal_entry_lines (journal_entry_id, line_number, account_id, entry_date, debit_paise, credit_paise, party_type, party_id) VALUES (?, ?, (SELECT id FROM chart_of_accounts WHERE code = ?), ?, ?, ?, ?, ?)")
    .run(id, index + 1, line[0], date, line[1], line[2], line[0] === "1120" ? "rider" : "", line[0] === "1120" ? 1 : null));
  if (status !== "draft") {
    // A posted entry must name what it came from.
    raw.prepare("INSERT INTO journal_entry_sources (journal_entry_id, source_table, source_id, posting_event) VALUES (?, 'orders', ?, 'fixture')").run(id, id);
    raw.prepare("UPDATE journal_entries SET status = 'posted', total_debit_paise = ?, total_credit_paise = ?, posted_by_profile_id = 1, posted_at = CURRENT_TIMESTAMP WHERE id = ?").run(debit, credit, id);
  }
  return id;
}

function setup() {
  const { raw, d1 } = build();
  raw.prepare("INSERT OR IGNORE INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES (1, 'a-1', 'admin', 'Admin', 'a@example.test', '9000000001', 1, 1, 'active')").run();
  // The default chart is already in the database. Use its real posting accounts.
  const rev = raw.prepare("SELECT code FROM chart_of_accounts WHERE account_type = 'revenue' AND is_group = 0 AND active = 1 AND entity_scope IN ('platform', 'both') AND normal_balance = 'credit' ORDER BY code LIMIT 1").get().code;
  raw.prepare("INSERT INTO accounting_periods (entity_scope, vendor_id, fiscal_year, period_code, start_date, end_date, status, created_by_profile_id) VALUES ('platform', NULL, 'FY2026-27', '2026-11', '2026-11-01', '2026-11-30', 'open', 1)").run();
  raw.prepare("INSERT INTO accounting_periods (entity_scope, vendor_id, fiscal_year, period_code, start_date, end_date, status, created_by_profile_id) VALUES ('platform', NULL, 'FY2026-27', '2026-12', '2026-12-01', '2026-12-31', 'open', 1)").run();
  return { raw, d1, rev };
}

test("trial balance, profit and loss and balance sheet come from posted entries only", async () => {
  const { raw, d1, rev } = setup();
  journal(raw, { date: "2026-12-01", type: "opening_balance", lines: [["1012", 100000, 0], ["3010", 0, 100000]] });
  journal(raw, { date: "2026-12-05", lines: [["1012", 50000, 0], [rev, 0, 50000]] });
  journal(raw, { date: "2026-12-06", lines: [["5310", 8000, 0], ["1012", 0, 8000]] });
  journal(raw, { date: "2026-12-07", status: "draft", lines: [["1012", 999999, 0], [rev, 0, 999999]] });

  const tb = await trialBalance(d1, platform, "2026-12-31");
  assert.equal(tb.totalDebitPaise, tb.totalCreditPaise);
  assert.equal(tb.balanced, true);
  assert.equal(tb.rows.find((row) => row.code === "1012").debitPaise, 142000, "the draft is not counted");

  const pl = await profitAndLoss(d1, platform, "2026-12-01", "2026-12-31");
  assert.equal(pl.totalIncomePaise, 50000);
  assert.equal(pl.totalCostsPaise, 8000);
  assert.equal(pl.profitPaise, 42000);
  const narrow = await profitAndLoss(d1, platform, "2026-12-06", "2026-12-31");
  assert.equal(narrow.totalIncomePaise, 0, "only entries inside the dates count");

  const sheet = await balanceSheet(d1, platform, "2026-12-31");
  assert.equal(sheet.totalOwnsPaise, 142000);
  assert.equal(sheet.totalOwesPaise, 0);
  assert.equal(sheet.totalYoursPaise, 142000, "capital plus profit to date");
  assert.equal(sheet.balanced, true);
});

test("a reversal nets the original entry to nothing", async () => {
  const { raw, d1, rev } = setup();
  const original = journal(raw, { date: "2026-12-02", lines: [["1012", 30000, 0], [rev, 0, 30000]] });
  const reversal = journal(raw, { date: "2026-12-03", type: "reversal", reverses: original, lines: [["1012", 0, 30000], [rev, 30000, 0]] });
  raw.prepare("UPDATE journal_entries SET status = 'reversed', reversed_by_journal_id = ? WHERE id = ?").run(reversal, original);
  const tb = await trialBalance(d1, platform, "2026-12-31");
  assert.equal(tb.rows.length, 0);
});

test("the ledger shows every entry with a running balance and the opening balance", async () => {
  const { raw, d1 } = setup();
  journal(raw, { date: "2026-11-20", lines: [["1120", 10000, 0], ["2200", 0, 10000]] });
  journal(raw, { date: "2026-12-02", lines: [["1120", 5000, 0], ["2200", 0, 5000]] });
  journal(raw, { date: "2026-12-04", lines: [["1012", 7000, 0], ["1120", 0, 7000]] });
  const ledger = await accountLedger(d1, platform, "1120", "2026-12-01", "2026-12-31");
  assert.equal(ledger.openingPaise, 10000);
  assert.deepEqual(ledger.entries.map((entry) => entry.balancePaise), [15000, 8000]);
  assert.equal(ledger.closingPaise, 8000);
  await assert.rejects(() => accountLedger(d1, platform, "9999", "2026-12-01", "2026-12-31"), /does not exist/);
});

test("the balance sheet stays locked until opening balances, accounting and balance are in place", async () => {
  const { raw, d1 } = setup();
  let ready = await readiness(d1, platform, "2026-12-31");
  assert.equal(ready.reports.balanceSheet, "locked");
  assert.equal(ready.reports.trialBalance, "empty");
  assert.equal(ready.checks.find((check) => check.key === "chart").ok, null, "the accountant's approval is not something the system can see");

  journal(raw, { date: "2026-12-01", type: "opening_balance", lines: [["1012", 100000, 0], ["3010", 0, 100000]] });
  ready = await readiness(d1, platform, "2026-12-31");
  assert.equal(ready.hasOpeningBalances, true);
  assert.equal(ready.reports.trialBalance, "draft");
  assert.equal(ready.mode, "legacy", "accounting stays switched off here");
  assert.equal(ready.reports.balanceSheet, "locked", "switched off means locked");
});

test("dates are checked, and the code only reads", () => {
  assert.equal(requireReportDate("", "From", "2026-12-01"), "2026-12-01");
  assert.throws(() => requireReportDate("12/31/2026", "To", "2026-12-31"), /date like/);
  assert.throws(() => requireReportDate("2026-13-45", "To", "2026-12-31"), /date like/);
  const lib = read("../lib/accounting-reports.ts");
  assert.doesNotMatch(lib, /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i.source ? /\b(INSERT INTO|UPDATE \w+ SET|DELETE FROM|DROP TABLE|ALTER TABLE)\b/ : /x/);
  const route = read("../app/api/admin/gl/reports/route.ts");
  assert.match(route, /requireAdminProfile\(request\)/);
  assert.doesNotMatch(route, /export async function (POST|PATCH|PUT|DELETE)/);
  assert.match(route, /balance_sheet_locked|balanceSheet === "locked"/);
});
