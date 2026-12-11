import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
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

const { reportCsv, salesTrend } = await import("../lib/admin-reporting.ts");
const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const day = (activityDate, netSalesPaise) => ({ activityDate, netSalesPaise, transactions: 1, soldQuantity: 1 });

test("the trend fills empty days and groups Monday-to-Sunday weeks and calendar months", () => {
  const days = [day("2026-01-31", 100), day("2026-02-01", 200), day("2026-02-02", 300)];
  const daily = salesTrend(days, "2026-01-30", "2026-02-03", "day");
  assert.deepEqual(daily.map((point) => point.netSalesPaise), [0, 100, 200, 300, 0]);
  // 1 February 2026 is a Sunday, so Monday the 2nd starts a new week.
  assert.deepEqual(salesTrend(days, "2026-01-30", "2026-02-03", "week").map((point) => [point.from, point.to, point.netSalesPaise]), [
    ["2026-01-30", "2026-02-01", 300], ["2026-02-02", "2026-02-03", 300],
  ]);
  assert.deepEqual(salesTrend(days, "2026-01-30", "2026-02-03", "month").map((point) => [point.from, point.netSalesPaise]), [["2026-01-30", 100], ["2026-02-01", 500]]);
});

test("there is one sales report screen, using the existing admin-only report API", () => {
  const page = read("../app/admin-sales-reports.tsx");
  assert.match(page, /authenticatedFetch\(`\/api\/admin\/reports\/sales/);
  assert.match(page, /Date-wise/);
  assert.match(page, /Medicine-wise/);
  assert.match(read("../app/requirements-portal.tsx"), /<AdminSalesReports /);
  assert.doesNotMatch(read("../app/admin-operational-reports.tsx"), /report === "sales"|id: "sales"/);
});

test("net and gross are labelled correctly, with no sample figures", () => {
  const page = read("../app/admin-sales-reports.tsx");
  assert.match(page, /"Net Sales"/);
  assert.doesNotMatch(page, /Total Sales|12,84,320|3,452|18,740|\.xlsx|\.pdf/);
  assert.match(page, /exclude delivery fees/);
});

test("export asks for every matching row, with the filters on screen, and reports failure", () => {
  assert.match(read("../app/api/admin/reports/sales/route.ts"), /loadAdminSalesReport\(db, url, \{ exportAll: download \}\)/);
  const page = read("../app/admin-sales-reports.tsx");
  assert.match(page, /const parameters = filterParameters\(\);\s*parameters\.set\("format", "csv"\)/);
  assert.match(page, /failed: true/);
});

test("a negative amount exports as a number, while formula-like text is still neutralised", () => {
  assert.equal(reportCsv(["Net"], [[-1120]]), "Net\r\n-1120");
  assert.equal(reportCsv(["Name"], [["-1+1"], ["=HYPERLINK(1)"]]), "Name\r\n'-1+1\r\n'=HYPERLINK(1)");
});
