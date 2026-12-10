import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("there is one stock report screen, using the existing admin-only report API", () => {
  const page = read("../app/admin-stock-reports.tsx");
  assert.match(page, /authenticatedFetch\(`\/api\/admin\/reports\/stock/);
  assert.match(page, /Medicine-wise/);
  assert.match(page, /Manufacturer-wise/);
  assert.match(read("../app/requirements-portal.tsx"), /<AdminStockReports initialStatus=\{view\.filter\}/);
  assert.doesNotMatch(read("../app/admin-operational-reports.tsx"), /report === "stock"|id: "stock"/);
});

test("export asks for every matching row, with the filters on screen", () => {
  assert.match(read("../app/api/admin/reports/stock/route.ts"), /loadAdminStockReport\(db, url, \{ exportAll: download \}\)/);
  const page = read("../app/admin-stock-reports.tsx");
  assert.match(page, /const parameters = filterParameters\(\);\s*parameters\.set\("format", "csv"\)/);
});

test("no sample figures, history date or unsupported export formats", () => {
  const page = read("../app/admin-stock-reports.tsx");
  assert.doesNotMatch(page, /1,248|72,430|HealthGen|As of Date|\.xlsx|\.pdf/i);
  assert.match(page, /No available stock to chart/);
  assert.match(page, /There is no stock on record yet/);
});

test("the report never writes to inventory", () => {
  const source = read("../lib/admin-reporting.ts");
  assert.doesNotMatch(source, /\b(INSERT INTO|UPDATE|DELETE FROM)\s+(pharmacy_inventory|stock_ledger)/);
});
