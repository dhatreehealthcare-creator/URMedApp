import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRateLimiter, LIMITS } from "../lib/rate-limit.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const request = (path, { method = "GET", ip = "203.0.113.5", session } = {}) =>
  new Request(`https://medby.test${path}`, { method, headers: { ...(ip ? { "cf-connecting-ip": ip } : {}), ...(session ? { authorization: `Bearer ${session}` } : {}) } });

test("a flood of changes is refused, then allowed again after a minute", async () => {
  const limit = createRateLimiter();
  for (let i = 0; i < LIMITS.write; i++) assert.equal(limit(request("/api/orders", { method: "POST" }), 1000), null);
  const refused = limit(request("/api/orders", { method: "POST" }), 1000);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("retry-after"), "60");
  assert.match((await refused.json()).error, /Too many requests/);
  assert.equal(limit(request("/api/orders", { method: "POST" }), 62_000), null);
});

test("one busy user does not block another who shares their network", () => {
  const limit = createRateLimiter();
  for (let i = 0; i <= LIMITS.write; i++) limit(request("/api/orders", { method: "POST", session: "user-one" }), 1000);
  assert.equal(limit(request("/api/orders", { method: "POST", session: "user-one" }), 1000).status, 429);
  assert.equal(limit(request("/api/orders", { method: "POST", session: "user-two" }), 1000), null);
  assert.equal(limit(request("/api/catalog", { session: "user-one" }), 1000), null);
});

test("making up new sessions does not get around the limit for an address", () => {
  const limit = createRateLimiter();
  let refused = null;
  for (let i = 0; i <= LIMITS.address; i++) refused = limit(request("/api/catalog", { session: `fake-${i}` }), 1000);
  assert.equal(refused.status, 429);
});

test("pages, payment notifications and local development are never limited", () => {
  const limit = createRateLimiter();
  for (let i = 0; i < LIMITS.address + 10; i++) {
    assert.equal(limit(request("/medicines/4"), 1000), null);
    assert.equal(limit(request("/api/webhooks/razorpay", { method: "POST" }), 1000), null);
    assert.equal(limit(request("/api/orders", { method: "POST", ip: "127.0.0.1" }), 1000), null);
  }
});

test("the limit is applied before anything else, and the public stock feed hides the pharmacy's figures", () => {
  assert.match(read("../worker/index.ts"), /const refused = rateLimit\(request\);\s+if \(refused\) return/);
  const feed = read("../app/api/inventory/route.ts");
  assert.match(feed, /PHARMACY_ONLY_FIELDS = \["reservedQuantity", "reorderLevel"/);
  assert.match(feed, /if \(!mine\) for \(const field of PHARMACY_ONLY_FIELDS\) delete record\[field\];/);
});
