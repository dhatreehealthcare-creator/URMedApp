import assert from "node:assert/strict";
import test from "node:test";
import { buildUnifiedOrdersSql, parseOrdersListQuery, validIsoDate } from "../lib/vendor-orders-list.ts";

const parse = (qs) => parseOrdersListQuery(new URLSearchParams(qs));
const bs = String.fromCharCode(92);

test("query parsing falls back to safe defaults", () => {
  const q = parse("type=bogus&filter=x&orderStatus=nope&page=-3&pageSize=9999&from=2026-02-30&to=garbage");
  assert.deepEqual([q.type, q.filter, q.orderStatus, q.page, q.pageSize, q.from, q.to, q.format], ["all", "all", "all", 1, 50, "", "", "json"]);
});

test("dates are validated and swapped when reversed", () => {
  assert.equal(validIsoDate("2026-12-31"), "2026-12-31");
  assert.equal(validIsoDate("2026-13-01"), "");
  const q = parse("from=2026-12-10&to=2026-12-01");
  assert.deepEqual([q.from, q.to], ["2026-12-01", "2026-12-10"]);
});

test("postgres placeholders are sequential and match the parameter list", () => {
  const q = parse("q=abc&from=2026-12-01&to=2026-12-10&filter=packed&orderStatus=completed");
  const { sql, params } = buildUnifiedOrdersSql(true, 22, 5, q, true);
  const numbers = [...new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  assert.deepEqual(numbers, Array.from({ length: params.length }, (_, i) => i + 1));
  assert.equal(params[0], 22);
  assert.ok(params.includes("%abc%"));
});

test("sqlite placeholders appear in the same order as bindings", () => {
  const q = parse("q=abc&from=2026-12-01&filter=delivered");
  const { sql, params } = buildUnifiedOrdersSql(false, 7, null, q, true);
  assert.equal([...sql.matchAll(/\?/g)].length, params.length);
  assert.equal(params[0], 7);
  assert.equal(params.filter((p) => p === "%abc%").length, 6);
});

test("a delivery or prescription chip excludes counter sales; no chip keeps them", () => {
  assert.match(buildUnifiedOrdersSql(true, 1, null, parse("filter=packed"), true).sql, /1 = 0/);
  assert.match(buildUnifiedOrdersSql(true, 1, null, parse("orderStatus=cancelled"), true).sql, /1 = 0/);
  assert.doesNotMatch(buildUnifiedOrdersSql(true, 1, null, parse("orderStatus=completed"), true).sql, /1 = 0/);
  assert.doesNotMatch(buildUnifiedOrdersSql(true, 1, null, parse(""), true).sql, /1 = 0/);
});

test("LIKE wildcards in the search text are escaped", () => {
  const { params } = buildUnifiedOrdersSql(true, 1, null, parse("q=50%25_x"), false);
  assert.ok(params.includes(`%50${bs}%${bs}_x%`));
});

test("every query is scoped to the vendor id in both branches", () => {
  const { sql } = buildUnifiedOrdersSql(true, 1, null, parse(""), true);
  assert.match(sql, /o\.vendor_id = \$1/);
  assert.match(sql, /s\.vendor_id = \$\d+/);
});

test("generated SQL declares a one-character LIKE escape (SQLite/D1 rejects an empty one)", () => {
  for (const pg of [true, false]) {
    const { sql } = buildUnifiedOrdersSql(pg, 1, null, parse("q=abc"), true);
    assert.equal(sql.split(`ESCAPE '${bs}'`).length - 1, 6);
    assert.equal(sql.includes("ESCAPE ''"), false);
  }
});
