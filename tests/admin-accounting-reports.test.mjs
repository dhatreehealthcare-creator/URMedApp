import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const page = read("../app/admin-accounting-reports.tsx");

test("Accounts reports are in the admin menu, inside the signed-in admin workspace only", () => {
  assert.match(read("../app/admin-portal-shell.tsx"), /key: "balance_sheet", label: "Accounts reports"/);
  assert.match(read("../app/requirements-portal.tsx"), /view\.section === "balance_sheet"\s*\? <AdminAccountingReports /);
  assert.match(read("../app/admin/page.tsx"), /<ProtectedRoleRoute role="admin" \/>/);
});

test("every statement says it is a draft and the balance sheet shows no figures while locked", () => {
  assert.match(page, /Draft, not for filing/);
  assert.match(page, /Balance sheet is locked/);
  assert.match(page, /no figure can mislead/);
  // The locked panel is its own block: the balance sheet table only renders from real report data.
  assert.match(page, /view === "balance_sheet" && data\?\.balanceSheet/);
  assert.match(page, /Debits and credits do not match/);
});

test("the screen only reads: reports come from one GET endpoint and nothing is posted", () => {
  assert.equal([...page.matchAll(/authenticatedFetch\(/g)].length, 1);
  assert.match(page, /\/api\/admin\/gl\/reports/);
  assert.doesNotMatch(page, /method: "(POST|PATCH|PUT|DELETE)"/);
  assert.doesNotMatch(page, /<form|Post Journal|Activate|Close Period|gl_enabled/);
  const routes = readdirSync(new URL("../app/api/admin/gl/", import.meta.url)).sort();
  assert.deepEqual(routes, ["accounts", "audit", "journals", "periods", "reports"]);
});

test("the reports can be downloaded for the accountant", () => {
  assert.match(page, /text\/csv/);
  for (const name of ["trial-balance", "profit-and-loss", "balance-sheet", "ledger"]) assert.match(page, new RegExp(name));
});
