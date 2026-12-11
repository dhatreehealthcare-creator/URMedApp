import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const view = read("../app/delivery-details.tsx");
const workspace = read("../app/delivery-workspace.tsx");

test("a delivery card opens Delivery Details, with no new page or API", () => {
  assert.match(workspace, /onClick=\{\(\) => openDetails\(job\.orderId\)\}/);
  assert.match(workspace, /<DeliveryDetails/);
  assert.match(view, /authenticatedFetch\(`\/api\/delivery\?orderId=\$\{orderId\}`/);
});

test("call and directions use the order's own data", () => {
  assert.match(view, /href=\{`tel:\$\{customerPhone\}`\}/);
  assert.match(view, /href=\{`tel:\$\{storePhone\}`\}/);
  assert.match(view, /google\.com\/maps\/dir\/\?api=1&destination=\$\{encodeURIComponent\(point\)\}/);
  assert.match(view, /rel="noopener noreferrer"/);
  assert.doesNotMatch(view, /wa\.me|whatsapp|98765|Vasudha|Ravi Kumar/i);
});

test("only the existing next step is offered, with cash confirmed as before", () => {
  assert.match(view, /const next = nextRiderAction\(delivery\.deliveryStatus\);/);
  assert.match(view, /disabled=\{busy \|\| loading \|\| \(needsCash && !codConfirmed\)\}/);
  assert.doesNotMatch(view, /Mark as Failed|Reassign|"failed"|method: "(POST|PUT|PATCH|DELETE)"/);
});

test("a second tap cannot send the same step or photo twice", () => {
  assert.equal(workspace.match(/if \(submitting\.current\) return;\s*submitting\.current = true;/g).length, 2);
});

test("a delivery that is gone clears the customer from the screen", () => {
  assert.match(view, /const gone = \[401, 403, 404\]\.includes\(response\.status\);\s*if \(gone\) setDelivery\(null\);/);
  assert.match(view, /This delivery is no longer available/);
  assert.match(view, /Loading the delivery/);
  assert.match(view, /Try again/);
});

test("times come from the record, never made up", () => {
  assert.match(view, /time\(stamp\[status\]\) \|\| "Time not recorded"/);
  assert.doesNotMatch(view, /\bETA\b|[Ee]stimated|minutes away/);
});
