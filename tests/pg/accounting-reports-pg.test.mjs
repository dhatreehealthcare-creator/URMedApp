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
const reports = await import("../../lib/accounting-reports.ts");

const BASE_URL = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const SCRATCH = "urmed_accounting_reports_test";
const platform = { entityScope: "platform", vendorId: null };

test("accounting reports, on PostgreSQL", {
  skip: process.env.PG_ACCOUNTING_REPORTS_TEST !== "1" && "Set PG_ACCOUNTING_REPORTS_TEST=1 for the explicit loopback PostgreSQL test",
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
  await setup.query(`INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES (1, 'auth-admin', 'admin', 'Admin', 'admin@urmed.test', '9000000000', TRUE, TRUE, 'active') ON CONFLICT DO NOTHING`);
  await setup.query(`INSERT INTO accounting_periods (entity_scope, vendor_id, fiscal_year, period_code, start_date, end_date, status, created_by_profile_id)
    VALUES ('platform', NULL, 'FY2026-27', '2026-12', '2026-12-01', '2026-12-31', 'open', 1)`);
  // The default chart is not in the PostgreSQL migrations, so the posting accounts are added here.
  for (const [code, name, type, normal] of [["1012", "Bank", "asset", "debit"], ["3010", "Capital", "equity", "credit"], ["4310", "Delivery fee income", "revenue", "credit"], ["5310", "Razorpay fees", "expense", "debit"]]) {
    await setup.query("INSERT INTO chart_of_accounts (code, name, account_type, sub_type, normal_balance, entity_scope, is_group, system_locked) VALUES ($1, $2, $3, 'general', $4, 'both', FALSE, FALSE) ON CONFLICT (code) DO NOTHING", [code, name, type, normal]);
  }
  const rev = "4310";

  let n = 0;
  const journal = async (date, type, lines) => {
    const id = 7000 + ++n;
    const period = (await setup.query("SELECT id FROM accounting_periods WHERE entity_scope = 'platform'")).rows[0].id;
    await setup.query(`INSERT INTO journal_entries (id, journal_number, entity_scope, vendor_id, period_id, entry_date, entry_type, idempotency_key, narration, status, total_debit_paise, total_credit_paise, created_by_profile_id)
      VALUES ($1, $2, 'platform', NULL, $3, $4, $5, $6, $7, 'draft', 0, 0, 1)`, [id, `J-${id}`, period, date, type, `key-${id}-${id}`, `Entry ${id}`]);
    let line = 0;
    for (const [code, debit, credit] of lines) {
      await setup.query(`INSERT INTO journal_entry_lines (journal_entry_id, line_number, account_id, entry_date, debit_paise, credit_paise) VALUES ($1, $2, (SELECT id FROM chart_of_accounts WHERE code = $3), $4, $5, $6)`, [id, ++line, code, date, debit, credit]);
    }
    await setup.query("INSERT INTO journal_entry_sources (journal_entry_id, source_table, source_id, posting_event) VALUES ($1, 'orders', $1, 'fixture')", [id]);
    const debit = lines.reduce((sum, row) => sum + row[1], 0);
    await setup.query("UPDATE journal_entries SET status = 'posted', total_debit_paise = $1, total_credit_paise = $1, posted_by_profile_id = 1, posted_at = CURRENT_TIMESTAMP WHERE id = $2", [debit, id]);
  };
  await journal("2026-12-01", "opening_balance", [["1012", 100000, 0], ["3010", 0, 100000]]);
  await journal("2026-12-05", "system_posting", [["1012", 50000, 0], [rev, 0, 50000]]);
  await journal("2026-12-06", "system_posting", [["5310", 8000, 0], ["1012", 0, 8000]]);

  const pool = createPgPool(connectionString, 5);
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });
  t.after(async () => {
    await setup.end();
    await db.close();
    await pool.end().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 500));
    await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`);
    await admin.end();
  });

  const tb = await reports.trialBalance(db, platform, "2026-12-31");
  assert.equal(tb.balanced, true);
  assert.equal(tb.rows.find((row) => row.code === "1012").debitPaise, 142000);
  const pl = await reports.profitAndLoss(db, platform, "2026-12-01", "2026-12-31");
  assert.equal(pl.profitPaise, 42000);
  const sheet = await reports.balanceSheet(db, platform, "2026-12-31");
  assert.equal(sheet.balanced, true);
  assert.equal(sheet.totalYoursPaise, 142000);
  const ledger = await reports.accountLedger(db, platform, "1012", "2026-12-02", "2026-12-31");
  assert.equal(ledger.openingPaise, 100000);
  assert.deepEqual(ledger.entries.map((entry) => entry.balancePaise), [150000, 142000]);
  const ready = await reports.readiness(db, platform, "2026-12-31");
  assert.equal(ready.hasOpeningBalances, true);
  assert.equal(ready.mode, "legacy");
  assert.equal(ready.reports.balanceSheet, "locked");
});
