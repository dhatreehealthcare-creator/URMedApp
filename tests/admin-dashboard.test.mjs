import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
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

const { dashboardRangeStart, orderBadge, parseDashboardQuery, registrationBadge, shortLocation } = await import("../lib/admin-dashboard-metrics.ts");
const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const query = (text, today = "2026-03-01") => parseDashboardQuery(new URLSearchParams(text), today);

test("the dashboard defaults to the last 7 days ending today", () => {
  assert.deepEqual(query(""), { range: "7d", date: "2026-03-01", today: "2026-03-01" });
});

test("chart periods start on the right day, across month ends", () => {
  assert.equal(dashboardRangeStart("7d", "2026-03-01"), "2026-02-23");
  assert.equal(dashboardRangeStart("30d", "2026-03-01"), "2026-01-31");
  assert.equal(dashboardRangeStart("month", "2026-03-17"), "2026-03-01");
});

test("future, impossible and unknown filters are refused", () => {
  for (const text of ["date=2026-03-02", "date=2026-02-30", "date=yesterday", "range=90d"]) {
    assert.throws(() => query(text), { status: 400 }, text);
  }
});

test("only the town is shown from an address", () => {
  assert.equal(shortLocation("Road 36, Jubilee Hills, Hyderabad 500033"), "Hyderabad");
  assert.equal(shortLocation("4 Anna Salai, Chennai - 600 002, India"), "Chennai");
  assert.equal(shortLocation(""), "");
});

test("registration and order statuses are described correctly", () => {
  const vendor = { role: "vendor", accountStatus: "active", verificationStatus: "verified", registrationStatus: "submitted", approvalStatus: "pending", complianceStatus: "pending" };
  assert.equal(registrationBadge(vendor).label, "Pending");
  assert.equal(registrationBadge({ ...vendor, approvalStatus: "approved", complianceStatus: "verified" }).label, "Approved");
  assert.equal(registrationBadge({ ...vendor, complianceStatus: "rejected" }).label, "Rejected");
  assert.equal(registrationBadge({ ...vendor, registrationStatus: "draft" }).label, "Incomplete");
  assert.equal(registrationBadge({ ...vendor, accountStatus: "suspended" }).label, "Suspended");
  assert.equal(registrationBadge({ ...vendor, role: "customer" }).label, "Active");
  assert.equal(registrationBadge({ ...vendor, role: "customer", verificationStatus: "phone_pending" }).label, "Unverified");
  assert.equal(orderBadge("cancelled", "delivered").label, "Cancelled");
  assert.equal(orderBadge("completed", "delivered").label, "Delivered");
  assert.equal(orderBadge("completed", "ready_for_pickup").label, "Completed");
  assert.equal(orderBadge("received", "pharmacist_review").label, "In review");
});

test("the dashboard API is admin-only and uncached", () => {
  const route = read("../app/api/admin/dashboard/route.ts");
  assert.match(route, /requireAdminProfile\(request\)/);
  assert.match(route, /private, no-store/);
});

test("no sample numbers from the mockup are hardcoded", () => {
  for (const file of ["../app/admin-dashboard.tsx", "../app/admin-portal-shell.tsx", "../lib/admin-dashboard-metrics.ts"]) {
    assert.doesNotMatch(read(file), /12,430|27,840|City Care|Vasudha|Ramesh Kumar|ORD-104/, file);
  }
});

test("the dashboard has loading, error, empty states and a date and period filter", () => {
  const ui = read("../app/admin-dashboard.tsx");
  assert.match(ui, /Loading the dashboard/);
  assert.match(ui, /role="alert"/);
  assert.match(ui, /No registrations yet/);
  assert.match(ui, /No online orders yet/);
  assert.match(ui, /No completed sales in this period/);
  assert.match(ui, /type="date"/);
  assert.match(ui, /aria-pressed=\{range === item\.key\}/);
});

test("every admin page is still reachable and no placeholder pages were added", () => {
  const shell = read("../app/admin-portal-shell.tsx");
  const portal = read("../app/requirements-portal.tsx");
  for (const component of ["AdminDashboard", "AdminRegistrationList", "VendorCompliance", "ProductMaster", "AdminStoreMap", "AdminOperationsCenter", "AdminCodCustodyCenter", "AdminRazorpaySettlementCenter", "AdminOperationalReports", "DatabaseArchitecture", "RecoveredDataCard"]) {
    assert.match(portal, new RegExp(`<${component}\\b`), component);
  }
  assert.match(portal, /<AdminOperationsCenter mode="delivery" \/>/);
  assert.match(portal, /<AdminOperationsCenter mode="system" \/>/);
  assert.doesNotMatch(shell, /Balance Sheet|Users & Access|href="#"/);
});

test("the old overview cards are gone and gl stays off", () => {
  const operations = read("../app/operations-centers.tsx");
  assert.doesNotMatch(operations, /Recorded sales − expenses|mode:"overview"/);
  assert.doesNotMatch(read("../lib/admin-dashboard-metrics.ts"), /gl_enabled|ledger_entries|gl_journal/);
});
