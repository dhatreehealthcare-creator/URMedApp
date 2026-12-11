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

const { calendarMonth } = await import("../lib/admin-reporting.ts");
const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("this month and last month are whole calendar months, across a year end", () => {
  assert.deepEqual(calendarMonth("2026-01-15"), { dateFrom: "2026-01-01", dateTo: "2026-01-31" });
  assert.deepEqual(calendarMonth("2026-01-15", -1), { dateFrom: "2025-12-01", dateTo: "2025-12-31" });
  assert.deepEqual(calendarMonth("2028-03-31", -1), { dateFrom: "2028-02-01", dateTo: "2028-02-29" });
});

test("one Expenses screen; the old entry form and report tab are gone", () => {
  const portal = read("../app/requirements-portal.tsx");
  assert.match(portal, /<AdminExpenses /);
  assert.doesNotMatch(portal, /expense_entry|mode="accounts"/);
  assert.doesNotMatch(read("../app/admin-portal-shell.tsx"), /Expense entry/);
  assert.doesNotMatch(read("../app/operations-centers.tsx"), /Record expense|"expense"\)/);
  assert.doesNotMatch(read("../app/admin-operational-reports.tsx"), /id: "expenses"|expenseHead/);
});

test("Add Expense sends the same fields and payment modes as before, once", () => {
  const page = read("../app/admin-expenses.tsx");
  assert.match(page, /authenticatedFetch\("\/api\/admin\/operations", \{ method: "POST", body: JSON\.stringify\(\{ action: "expense", \.\.\.values \}\) \}\)/);
  assert.deepEqual([...page.matchAll(/ name="(\w+)"/g)].map((match) => match[1]).sort(), ["amount", "expenseDate", "expenseHead", "paymentMode", "purpose"]);
  assert.match(page, /const PAYMENT_MODES = \["Bank transfer", "UPI", "Cash"\];/);
  assert.match(page, /if \(sending\.current\) return;\s*sending\.current = true;/);
  assert.match(page, /cannot be edited or deleted/);
});

test("the screen has no invented status, edit or delete, and no sample figures", () => {
  const page = read("../app/admin-expenses.tsx");
  assert.doesNotMatch(page, />Status<|"Paid"|method: "(PUT|PATCH|DELETE)"/);
  assert.doesNotMatch(page, /6,72,500|2,18,000|1,94,500|Store Rent/);
});

test("export asks for every matching row, with the filters on screen, and reports failure", () => {
  assert.match(read("../app/api/admin/reports/expenses/route.ts"), /loadAdminExpenseReport\(db, url, \{ exportAll: download \}\)/);
  const page = read("../app/admin-expenses.tsx");
  assert.match(page, /const parameters = filterParameters\(\);\s*parameters\.set\("format", "csv"\)/);
  assert.match(page, /failed: true/);
});
