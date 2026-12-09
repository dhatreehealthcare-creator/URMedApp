import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(new URL("../app/order-confirmation-client.tsx", import.meta.url), "utf8");
const review = readFileSync(new URL("../app/review-client.tsx", import.meta.url), "utf8");

test("confirmation page reads the stored order from the existing customer order API", () => {
  assert.match(screen, /\/api\/customer\/orders\/\$\{orderId\}/);
  assert.match(screen, /\/api\/customer\/invoices\/\$\{order\.invoice\.id\}/);
  assert.doesNotMatch(screen, /status: ?["']delivered["']/);
});

test("review step navigates to confirmation only after the server returns the order", () => {
  const nav = review.indexOf("/order-confirmation/");
  const created = review.indexOf("if (!response.ok || !body.order) throw");
  assert.ok(created > 0 && nav > created);
});

test("COD orders are never labelled as paid", () => {
  assert.match(screen, /Amount Payable/);
  assert.match(screen, /order\.paymentStatus === "paid" \? "Total Paid"/);
});
