import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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

const { FIXTURE, runSalesScenario } = await import("./helpers/sales-report-scenario.mjs");
const { buildTrend, categoryShares, parseSalesListQuery, parseSalesPeriod, percentChange, previousPeriod } = await import("../lib/vendor-sales-report.ts");

const params = (text) => new URLSearchParams(text);

test("date ranges are validated and the previous period has the same length", () => {
  const week = parseSalesPeriod(params(""), "2026-12-10");
  assert.deepEqual(week, { from: "2026-12-04", to: "2026-12-10", days: 7 });
  assert.deepEqual(previousPeriod(week), { from: "2026-11-27", to: "2026-12-03", days: 7 });
  assert.deepEqual(previousPeriod(parseSalesPeriod(params("from=2026-12-10&to=2026-12-10"), "2026-12-10")), { from: "2026-12-09", to: "2026-12-09", days: 1 });
  assert.throws(() => parseSalesPeriod(params("from=2026-12-10&to=2026-12-01"), "2026-12-10"), /must not be after/);
  assert.throws(() => parseSalesPeriod(params("from=2026-02-30&to=2026-03-02"), "2026-12-10"), /valid/);
  assert.throws(() => parseSalesPeriod(params("from=2024-01-01&to=2026-01-01"), "2026-12-10"), /366 days or less/);
});

test("percentage change is unavailable without earlier sales", () => {
  assert.equal(percentChange(150, 100), 50);
  assert.equal(percentChange(50, 100), -50);
  assert.equal(percentChange(100, 0), null);
  assert.equal(percentChange(0, 0), null);
});

test("long ranges are grouped by week or month without losing sales", () => {
  const rows = [{ day: "2026-10-01", channel: "offline", amount: 100 }, { day: "2026-12-10", channel: "online", amount: 50 }];
  for (const [from, interval] of [["2026-10-01", "week"], ["2026-01-01", "month"]]) {
    const trend = buildTrend(parseSalesPeriod(params(`from=${from}&to=2026-12-10`), "2026-12-10"), rows);
    assert.equal(trend.interval, interval);
    assert.equal(trend.points.reduce((sum, p) => sum + p.offlinePaise + p.onlinePaise, 0), 150);
  }
});

test("more than six categories are combined into Others", () => {
  const shares = categoryShares(Array.from({ length: 9 }, (_, i) => ({ name: `C${i}`, amountPaise: 100 })));
  assert.deepEqual([shares.length, shares.at(-1).name, shares.at(-1).amountPaise], [6, "Others", 400]);
});

test("unknown filter values are rejected and page size is bounded", () => {
  assert.throws(() => parseSalesListQuery(params("payment=bitcoin"), "offline"), /invalid/);
  assert.throws(() => parseSalesListQuery(params("status=1%20OR%201=1"), "online"), /invalid/);
  assert.equal(parseSalesListQuery(params("pageSize=100000"), "offline").pageSize, 50);
});

test("the report on the real SQLite (D1) schema", async (t) => {
  const sqlite = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  for (const file of readdirSync("drizzle").filter((name) => name.endsWith(".sql")).sort()) sqlite.exec(readFileSync(`drizzle/${file}`, "utf8"));
  sqlite.exec("PRAGMA foreign_keys = OFF"); // some migrations switch them back on
  for (const row of sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()) sqlite.exec(`DROP TRIGGER "${row.name}"`);
  sqlite.exec("PRAGMA ignore_check_constraints = ON");
  for (const [table, rows] of FIXTURE) {
    const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all();
    const required = columns.filter((c) => c.notnull && c.dflt_value === null && !c.pk);
    sqlite.exec(`DELETE FROM ${table}`);
    for (const row of rows) {
      const full = Object.fromEntries(required.map((c) => [c.name, /INT|REAL|NUM/i.test(c.type) ? 0 : `x${table}${row.id}`]));
      Object.assign(full, row);
      const names = Object.keys(full);
      sqlite.prepare(`INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...names.map((name) => full[name]));
    }
  }
  const d1 = {
    prepare(sql) {
      const statement = (binds) => ({
        bind: (...values) => statement(values),
        all: async () => ({ results: sqlite.prepare(sql).all(...binds) }),
        first: async () => sqlite.prepare(sql).get(...binds) ?? null,
      });
      return statement([]);
    },
  };
  await runSalesScenario(t, d1);
  sqlite.close();
});
