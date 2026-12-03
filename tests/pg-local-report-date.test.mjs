import assert from "node:assert/strict";
import test from "node:test";

import { defaultReportDateRange } from "../lib/date-controls.ts";
import { parseReportDateRange } from "../lib/admin-reporting.ts";

test("admin report defaults use the Indian business day across midnight", () => {
  const cases = [
    ["2026-12-02T18:29:59.999Z", "2026-12-02", "2026-11-03"],
    ["2026-12-02T18:30:00.000Z", "2026-12-03", "2026-11-04"],
    ["2026-12-02T18:30:01.000Z", "2026-12-03", "2026-11-04"],
    ["2026-12-02T23:00:00.000Z", "2026-12-03", "2026-11-04"],
  ];
  for (const [instant, dateTo, dateFrom] of cases) {
    const now = new Date(instant);
    assert.deepEqual(defaultReportDateRange(now), { dateFrom, dateTo });
    assert.deepEqual(parseReportDateRange(new URLSearchParams(), now), { dateFrom, dateTo, days: 30 });
  }
});

test("explicit selected report range is preserved", () => {
  const now = new Date("2026-12-02T20:00:00.000Z");
  assert.deepEqual(
    parseReportDateRange(new URLSearchParams("dateFrom=2026-11-01&dateTo=2026-11-15"), now),
    { dateFrom: "2026-11-01", dateTo: "2026-11-15", days: 15 },
  );
});
