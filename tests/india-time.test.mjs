import test from "node:test";
import assert from "node:assert/strict";
import { indiaDateTime, parseStoredTime } from "../lib/india-time.ts";

test("a stored time without a zone is read as UTC", () => {
  assert.equal(parseStoredTime("2026-12-10 04:29:23").toISOString(), "2026-12-10T04:29:23.000Z");
});

test("times that already carry a zone are not shifted again", () => {
  for (const value of ["2026-12-10T04:29:23Z", "2026-12-10 04:29:23+00", "2026-12-10T09:59:23+05:30", "2026-12-10T04:29:23.000+0000"]) {
    assert.equal(parseStoredTime(value).toISOString(), "2026-12-10T04:29:23.000Z", value);
  }
});

test("receipt time is shown in Indian time", () => {
  assert.match(indiaDateTime("2026-12-10 04:29:23"), /10 Dec 2026.*09:59\s*am/i);
  assert.equal(indiaDateTime("not a date"), "not a date");
});

test("a plain date stays valid", () => {
  assert.equal(parseStoredTime("2026-12-10").toISOString(), "2026-12-10T00:00:00.000Z");
});

test("a late-evening UTC order falls on the next day in India", () => {
  assert.match(indiaDateTime("2026-12-07 18:51:13"), /08 Dec 2026.*12:21\s*am/i);
});
