import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const page = read("../app/admin-balance-sheet.tsx");

test("Balance Sheet is in the admin menu, inside the signed-in admin workspace only", () => {
  assert.match(read("../app/admin-portal-shell.tsx"), /key: "balance_sheet", label: "Balance Sheet"/);
  assert.match(read("../app/requirements-portal.tsx"), /view\.section === "balance_sheet"\s*\? <AdminBalanceSheet /);
  assert.match(read("../app/admin/page.tsx"), /<ProtectedRoleRoute role="admin" \/>/);
});

test("it says the Balance Sheet is not available, and shows no figures", () => {
  assert.match(page, /Balance Sheet is not available yet\./);
  assert.match(page, /Financial statements will appear after accounting foundations are approved and validated\./);
  assert.match(page, /No financial figures are displayed until source data is reliable\./);
  assert.doesNotMatch(page, /₹|Paise|toLocaleString|Total (Assets|Liabilities|Equity)/);
});

test("it reads and changes nothing: no requests, no accounting actions", () => {
  assert.doesNotMatch(page, /fetch|\/api\/|from "\.\.\/(lib|db)\//);
  assert.equal(page.match(/<button/g).length, 1, "only the breadcrumb link");
  assert.doesNotMatch(page, /<form|<input|<select|Generate|Post Journal|Create Opening|Activate|Close (Accounting )?Period/);
});

test("the five prerequisites carry the statuses the accounting records support", () => {
  const listed = [...page.matchAll(/title: "([^"]+)", icon: \w+, status: "([^"]+)"/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(listed, [
    ["Chart of Accounts", "Pending Approval"],
    ["Verified Assets, Liabilities & Equity balances", "Not Validated"],
    ["Trial Balance", "Required"],
    ["Profit & Loss", "Required"],
    ["Approved opening balances and accounting periods", "Pending Approval"],
  ]);
  // If one of these stops being true, the page needs updating.
  const plan = read("../docs/audit/STAGE-2C.2F-IMPLEMENTATION-PLAN.md");
  assert.match(plan, /Exact Cutover Date \(`CUT-OD-01`\)\*\* \| \*\*`OPEN`\*\*/);
  assert.match(plan, /Formal CA Technical Sign-Off \(`CUT-OD-09`[^|]*\| \*\*Pending CA\*\*/);
  assert.equal(existsSync(new URL("../lib/opening-balances.ts", import.meta.url)), false);
  const adminGl = readdirSync(new URL("../app/api/admin/gl/", import.meta.url));
  assert.deepEqual(adminGl.sort(), ["accounts", "audit", "journals", "periods"], "no trial balance, P&L or balance sheet endpoint exists");
});
