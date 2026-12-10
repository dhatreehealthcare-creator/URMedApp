import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const portal = read("../app/requirements-portal.tsx");
const shell = read("../app/vendor-portal-shell.tsx");

test("every vendor destination has one screen", () => {
  assert.match(portal, /vendorSection === "salesReports" \|\| vendorSection === "reports" \? <VendorSalesReports/);
  assert.match(portal, /vendorSection === "registrationStatus" \|\| vendorSection === "registration" \? <VendorRegistrationStatus/);
  assert.doesNotMatch(portal, /VendorReports\b|VendorOrderQueue|VendorInventory\b|vendorFlatNav/);
  assert.doesNotMatch(shell, /Pharmacy Details/);
});

test("replaced screens stay removed", () => {
  for (const file of ["vendor-order-queue", "vendor-inventory", "vendor-alerts", "vendor-notification-inbox", "vendor-reports", "offline-pos"]) {
    assert.ok(!existsSync(new URL(`../app/${file}.tsx`, import.meta.url)), file);
  }
});

test("the header search opens Product Master instead of showing a placeholder message", () => {
  assert.doesNotMatch(shell, /not connected yet/);
  assert.match(shell, /onSearch\?\.\(term\.trim\(\)\)/);
  assert.match(portal, /onSearch=\{\(term\) => \{ setProductSearch\(term\); setVendorSection\("products"\)/);
});

test("purchase orders capture every column in the original requirement", () => {
  const form = read("../app/vendor-purchase-upload.tsx");
  for (const field of ["Stockist / Supplier", "Invoice date", "Batch number", "Manufacturing date", "Expiry date"]) assert.ok(form.includes(field), field);
  assert.match(form, /manufacturingDate: e\.target\.value/);
  assert.doesNotMatch(read("../app/procurement-center.tsx"), /<form/);
});

test("dashboard and stock alerts count zero stock the same way", () => {
  const metrics = read("../lib/vendor-dashboard-metrics.ts");
  assert.match(metrics, /loadStockSummary\(db, stockScope, today\)/);
  assert.match(metrics, /zeroStock: stockSummary\.zeroStockProducts/);
  // Every other figure comes from the code of the screen it links to.
  for (const shared of ["loadSalesOverview", "inventoryCountsSql", "buildUnifiedOrdersSql"]) assert.ok(metrics.includes(shared), shared);
  assert.match(read("../app/api/vendor/dashboard/route.ts"), /loadDashboard\(db, scope, istDateString\(\), days\)/);
});
