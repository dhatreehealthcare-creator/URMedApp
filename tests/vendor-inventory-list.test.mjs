import assert from "node:assert/strict";
import test from "node:test";
import { buildInventoryWhere, inventoryCountsSql, parseInventoryListQuery, stockEntryTotals } from "../lib/vendor-inventory-list.ts";

const parse = (qs) => parseInventoryListQuery(new URLSearchParams(qs));

test("query parsing is bounded with safe defaults", () => {
  const q = parse("tab=weird&page=0&pageSize=500&manufacturerId=abc&categoryId=-4");
  assert.deepEqual([q.tab, q.page, q.pageSize, q.manufacturerId, q.categoryId], ["current", 1, 50, null, null]);
  assert.equal(parse("tab=expiry&manufacturerId=7&categoryId=3").tab, "expiry");
});

test("postgres placeholders are sequential and the vendor id is always first", () => {
  const q = parse("q=amox&batch=A1&manufacturerId=7&categoryId=3&tab=low");
  const { where, params } = buildInventoryWhere(true, 22, 5, q, "filtered");
  const numbers = [...new Set([...where.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  assert.deepEqual(numbers, Array.from({ length: params.length }, (_, i) => i + 1));
  assert.equal(params[0], 22);
  assert.match(where, /i\.vendor_id = \$1/);
});

test("sqlite placeholders match the bindings", () => {
  const { where, params } = buildInventoryWhere(false, 9, null, parse("q=12&batch=B&tab=zero"), "filtered");
  assert.equal([...where.matchAll(/\?/g)].length, params.length);
  assert.equal(params[0], 9);
});

test("tab predicates follow the stock classification", () => {
  assert.match(buildInventoryWhere(true, 1, null, parse("tab=zero"), "filtered").where, /GREATEST\(0, i\.quantity - i\.reserved_quantity\) = 0/);
  assert.match(buildInventoryWhere(true, 1, null, parse("tab=low"), "filtered").where, /<= i\.reorder_level/);
  assert.match(buildInventoryWhere(true, 1, null, parse("tab=expiry"), "filtered").where, /INTERVAL '3 months'/);
  assert.doesNotMatch(buildInventoryWhere(true, 1, null, parse("tab=zero&q=x"), "base").where, /= 0/);
});

test("KPI scope ignores search and filters", () => {
  const all = buildInventoryWhere(true, 1, null, parse("q=abc&batch=z&tab=low"), "all");
  assert.equal(all.params.length, 1);
});

test("counts SQL separates in stock, low and zero", () => {
  const sql = inventoryCountsSql(true, "i.vendor_id = $1");
  assert.match(sql, /AS in_stock/); assert.match(sql, /AS low/); assert.match(sql, /AS zero/);
});

test("stock entry totals use integer paise (matches the approved example)", () => {
  assert.deepEqual(stockEntryTotals(1800, 320, 12), { amountPaise: 576000, taxPaise: 69120, totalPaise: 645120 });
  assert.deepEqual(stockEntryTotals(1999, 3, 5), { amountPaise: 5997, taxPaise: 300, totalPaise: 6297 });
});
