import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Razorpay refund route checks vendor sale.write permission before querying or probing orders", () => {
  const source = read("../app/api/payments/razorpay/refund/route.ts");
  const authIdx = source.indexOf("requireLocalProfile");
  const vendorPermIdx = source.indexOf('requireVendorPermission(request, "sale.write", authenticated)');
  const orderQueryIdx = source.indexOf("FROM orders WHERE id=?");
  assert.ok(authIdx >= 0 && vendorPermIdx > authIdx && orderQueryIdx > vendorPermIdx,
    "Authentication and vendor sale.write authorization must execute before any order lookup");
  assert.doesNotMatch(source, /order\.vendorId === profile\.vendorId/,
    "Vendor ownership must check verified vendorAccess.vendorId");
});

test("vendor operations route checks granular permissions before mutating reservations or reading store data", () => {
  const source = read("../app/api/vendor/operations/route.ts");
  const getSection = source.slice(source.indexOf("export async function GET"), source.indexOf("export async function POST"));
  const getPermIdx = getSection.indexOf('requireVendorPermission(request, "inventory.read")');
  const getDbIdx = getSection.indexOf("getD1()");
  assert.ok(getPermIdx >= 0 && getDbIdx > getPermIdx,
    "GET must enforce inventory.read permission before calling getD1()");
  assert.doesNotMatch(getSection, /profile\.vendorId!/);

  const postSection = source.slice(source.indexOf("function permissionForOperation"));
  const postPermIdx = postSection.indexOf("requireVendorPermission(request, permissionForOperation(action))");
  const releaseIdx = postSection.indexOf("releaseExpiredReservations(db)");
  assert.ok(postPermIdx >= 0 && releaseIdx > postPermIdx,
    "POST must authorize the mapped permission before running releaseExpiredReservations");
  assert.match(postSection, /action === "supplier_return"[\s\S]*"purchase\.write"/);
  assert.match(postSection, /action === "return"[\s\S]*"sale\.write"/);
  assert.match(postSection, /return "inventory\.write"/);
});

test("stored documents download route authenticates before reading stored_documents metadata", () => {
  const source = read("../app/api/documents/[id]/route.ts");
  const authIdx = source.indexOf("requireLocalProfile");
  const queryIdx = source.indexOf("FROM stored_documents WHERE id = ?");
  assert.ok(authIdx >= 0 && queryIdx > authIdx,
    "GET /api/documents/[id] must call requireLocalProfile before querying stored_documents");
});

test("admin expense and category governance modules eliminate unlocked MAX(id)+1 allocation", () => {
  for (const path of ["../lib/admin-expense.ts", "../lib/category-governance.ts"]) {
    const source = read(path);
    assert.match(source, /allocateEntityId/);
    assert.doesNotMatch(source, /MAX\(id\),0\)\+1/);
  }
});
