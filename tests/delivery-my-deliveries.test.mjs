import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const screen = read("../app/delivery-workspace.tsx");

test("there is one rider screen, with the four sections in its bottom navigation", () => {
  assert.doesNotMatch(read("../app/operations-centers.tsx"), /DeliveryOperationsCenter|\/api\/delivery"/);
  for (const label of ["Deliveries", "Cash", "History", "Account"]) assert.match(screen, new RegExp(`label: "${label}"`));
  assert.match(screen, /<DeliveryCodCenter \/>/);
  assert.match(read("../app/protected-role-route.tsx"), /data-rider-view=\{role === "delivery" && authorized \? riderView : undefined\}/);
});

test("the cash screen is only loaded on its own tab, so it cannot break the delivery list", () => {
  assert.match(screen, /\{view === "cash" && <div className=\{styles\.cash\}><DeliveryCodCenter \/><\/div>\}/);
  assert.doesNotMatch(screen, /cod-custody|cod-remittances/);
});

test("cards show no phone number or accounting codes, and nothing is invented", () => {
  assert.doesNotMatch(screen, /customerPhone|tel:|GL \d|COD-OD|1120|ETA|km away|Rajesh|Vasudha|ORD-100/);
});

test("active and completed use the delivery status, and a refused session clears the list", () => {
  assert.match(screen, /const isCompleted = \(job: Assignment\) => job\.deliveryStatus === "delivered";/);
  assert.match(screen, /\[401, 403, 404\]\.includes\(response\.status\)\) setData\(null\)/);
  assert.match(screen, /We couldn&apos;t load your deliveries/);
  assert.match(screen, /Loading your deliveries/);
  assert.match(screen, /No active deliveries/);
});

test("no new delivery workflow: no failure or reassignment, and cash is confirmed as before", () => {
  assert.doesNotMatch(screen, /Mark as Failed|Reassign|Report Issue|"failed"/);
  assert.match(screen, /codConfirmation: \{ confirmedCollected: true, collectedAmountPaise: job\.totalPaise \}/);
  assert.match(screen, /nextRiderAction\(job\.deliveryStatus\)/);
});

test("every rider API refuses a cancelled order, on both databases", () => {
  const count = (file, pattern) => read(file).match(pattern)?.length ?? 0;
  assert.equal(count("../app/api/delivery/route.ts", /AND o\.order_status ?<> ?'cancelled' AND o\.delivery_status ?<> ?'cancelled'/g), 2);
  assert.equal(count("../app/api/orders/route.ts", /o\.delivery_method = 'urmed' AND o\.order_status <> 'cancelled' AND o\.delivery_status <> 'cancelled'/g), 2);
  assert.equal(count("../app/api/orders/[id]/tracking/route.ts", /JOIN orders o ON o\.id ?= ?a\.order_id AND o\.order_status ?<> ?'cancelled'/g), 2);
  assert.equal(count("../lib/document-access.ts", /current_order\.order_status <> 'cancelled' AND current_order\.delivery_status <> 'cancelled'/g), 2);
});
