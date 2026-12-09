import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const orders = readFileSync(new URL("../app/api/orders/route.ts", import.meta.url), "utf8");
const review = readFileSync(new URL("../app/review-client.tsx", import.meta.url), "utf8");
const payment = readFileSync(new URL("../app/payment-client.tsx", import.meta.url), "utf8");

test("order API rejects a consent object that is not an explicit acceptance and records it in the audit event", () => {
  assert.match(orders, /consent\.accepted !== true/);
  assert.match(orders, /Accept the terms to place the order/);
  assert.equal((orders.match(/consent: consentRecord/g) ?? []).length, 2, "both dialect paths audit the consent");
});

test("review screen needs explicit consent, never preselects it, and places the order through the existing API", () => {
  assert.match(review, /useState\(false\)/);
  assert.match(review, /if \(!agree\)/);
  assert.match(review, /\/api\/orders/);
  assert.match(review, /idempotencyKey/);
  assert.match(review, /consent: \{ accepted: true/);
});

test("payment step no longer creates orders", () => {
  assert.doesNotMatch(payment, /\/api\/orders/);
  assert.match(payment, /router\.push\("\/review"\)/);
});

test("state-code patterns accept two digits (regression: lost backslash)", () => {
  const prefs = readFileSync(new URL("../lib/checkout-prefs.ts", import.meta.url), "utf8");
  assert.match(prefs, /\[0-9\]\{2\}/);
  assert.match(payment, /\[0-9\]\{2\}/);
  assert.doesNotMatch(prefs, /\/\^d\{2\}/);
  assert.doesNotMatch(payment, /\/\^d\{2\}/);
});
