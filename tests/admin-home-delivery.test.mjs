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

const { deliveryStatusGroup } = await import("../lib/admin-reporting.ts");
const { workflowStatusLabels } = await import("../lib/order-workflow.ts");
const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const page = read("../app/admin-home-delivery.tsx");

test("every workflow delivery status has one group, and cancelled or unknown ones are never pending or delivered", () => {
  const expected = {
    awaiting_confirmation: "pending", pharmacist_review: "pending", confirmed: "pending", packed: "pending", ready_for_pickup: "pending", assigned: "pending",
    picked_up: "in_transit", out_for_delivery: "in_transit", delivered: "delivered", cancelled: "cancelled",
  };
  for (const [status, group] of Object.entries(expected)) {
    assert.ok(workflowStatusLabels[status], status);
    assert.equal(deliveryStatusGroup(status), group, status);
  }
  assert.equal(deliveryStatusGroup("out_for_delivery", "cancelled"), "cancelled");
  for (const unknown of ["failed", "returned", ""]) assert.equal(deliveryStatusGroup(unknown), "other", unknown);
});

test("one delivery report; rider assignment stays, on its own page", () => {
  const portal = read("../app/requirements-portal.tsx");
  assert.match(portal, /<AdminHomeDelivery /);
  assert.match(portal, /section === "delivery_assign"\) return <AdminOperationsCenter mode="delivery" \/>/);
  assert.match(read("../app/admin-portal-shell.tsx"), /label: "Delivery Report" \}, \{ key: "delivery_assign", label: "Assign riders"/);
  assert.equal(existsSync(new URL("../app/admin-operational-reports.tsx", import.meta.url)), false);
});

test("the page only reads: no status change, payment change or cash action", () => {
  assert.doesNotMatch(page, /method: "(POST|PUT|PATCH|DELETE)"/);
  assert.doesNotMatch(page, /cod-custody|cod-remittances|assign_delivery/);
});

test("a delivered COD order is not presented as cash collected", () => {
  assert.match(page, /row\.paymentMethod === "cod" && row\.paymentStatus === "paid" \? "Marked paid"/);
  assert.match(page, /Only a verified cash record shows the money was received/);
  assert.doesNotMatch(page, />\s*(Cash collected|Reconciled|Settled)\s*</);
});

test("no sample figures, customer details, coordinates or invented time targets", () => {
  assert.doesNotMatch(page, /1,248|City Care|HD-100|customerName|customerPhone|deliveryAddress|latitude|longitude|slaTarget|slaStatus/);
  assert.doesNotMatch(read("../lib/admin-reporting.ts"), /public_location\.l\w+,v\.l/);
});

test("export asks for every matching row, with the filters on screen, and reports failure", () => {
  assert.match(read("../app/api/admin/reports/home-delivery/route.ts"), /exportAll: download/);
  assert.match(page, /const parameters = filterParameters\(\);\s*parameters\.set\("format", "csv"\)/);
  assert.match(page, /failed: true/);
});

test("stored times are read as the same instant whichever database wrote them", async () => {
  const { parseStoredTime } = await import("../lib/india-time.ts");
  for (const value of ["2026-12-03 18:51:13", "2026-12-03 18:51:13+00", "2026-12-04 00:21:13+05:30", "2026-12-03T18:51:13Z", "2026-12-03T18:51:13.000Z"]) {
    assert.equal(parseStoredTime(value).toISOString().slice(0, 19), "2026-12-03T18:51:13", value);
  }
});

test("no screen reads a stored timestamp as the device's local time", () => {
  for (const screen of ["customer-order-history", "prescription-upload-client", "purchase-lifecycle-center", "vendor-branch-manager", "stock-reconciliation-center", "admin-home-delivery"]) {
    assert.doesNotMatch(read(`../app/${screen}.tsx`), /new Date\((?:\w+\.)+\w*At\)/, screen);
  }
});
