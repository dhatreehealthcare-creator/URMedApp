import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  customerAccountIntent,
  STOREFRONT_CATEGORY_QUERIES,
  STOREFRONT_POPULAR_SEARCHES,
} from "../lib/storefront-navigation.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("delivery proof upload enforces rider role, active assignment, file validation, and non-replacement", () => {
  const docs = read("../app/api/documents/route.ts");
  const tracking = read("../app/api/orders/[id]/tracking/route.ts");
  const access = read("../lib/document-access.ts");
  const deliveryUi = read("../app/delivery-workspace.tsx");

  assert.match(docs, /if \(profile\.role !== "delivery"\)/);
  assert.match(docs, /assignment\.status IN \('assigned', 'picked_up', 'out_for_delivery'\)/);
  assert.match(docs, /assignment\.proofDocumentId !== null/);
  assert.match(docs, /no external malware scanner is configured/);
  assert.match(tracking, /Delivery proof is already attached to this assignment/);
  assert.match(tracking, /proof_document_id=CASE WHEN \?='delivered' THEN COALESCE\(proof_document_id,\?\) ELSE proof_document_id END/);
  assert.match(access, /if \(document\.purpose === "delivery_proof"\)/);
  assert.match(deliveryUi, /form\.set\("purpose", "delivery_proof"\)/);
  assert.match(deliveryUi, /uploadDeliveryProof/);
});

test("admin email outbox API enforces requireAdminProfile, no-store headers, masked rows, and dead-letter-only retry", () => {
  const route = read("../app/api/admin/email-outbox/route.ts");
  const adminUi = read("../app/operations-centers.tsx");

  assert.match(route, /requireAdminProfile\(request\)/);
  assert.match(route, /"Cache-Control": "private, no-store"/);
  assert.match(route, /listTransactionalEmailOutbox/);
  assert.match(route, /retryDeadLetterEmail/);
  assert.match(route, /action !== "retry_dead_letter"/);
  assert.doesNotMatch(route, /FROM transactional_email_outbox/);
  assert.match(adminUi, /\/api\/admin\/email-outbox/);
  assert.match(read("../app/admin-system-center.tsx"), /row\.status === "dead_letter"/);
});

test("offline POS supports direct selection of eligible approved prescriptions while preserving manual input", () => {
  const pos = read("../app/vendor-pos-screen.tsx");
  const listRoute = read("../app/api/vendor/pos/prescriptions/route.ts");

  assert.match(listRoute, /AS usedInSaleId/);
  assert.match(pos, /prescriptions\.filter\(\(rx\) => rx\.status === "approved" && !rx\.usedInSaleId\)/);
  assert.match(pos, /Use capture/);
  assert.match(pos, /Approved capture ID/);
});

test("pill reminder management supports owner-scoped edit and delete with validation and audit logging", () => {
  const safetyRoute = read("../app/api/customer/safety/route.ts");
  const safetyUi = read("../app/operations-centers.tsx");

  assert.match(safetyRoute, /action === "update_reminder"/);
  assert.match(safetyRoute, /WHERE id = \? AND customer_profile_id = \?/);
  assert.match(safetyRoute, /action: "pill_reminder\.updated"/);
  assert.match(safetyRoute, /action === "delete_reminder"/);
  assert.match(safetyRoute, /DELETE FROM pill_reminders WHERE id = \? AND customer_profile_id = \?/);
  assert.match(safetyRoute, /action: "pill_reminder\.deleted"/);
  assert.match(safetyUi, /update_reminder/);
  assert.match(safetyUi, /delete_reminder/);
  assert.match(safetyUi, /editingReminder/);
});

test("every account link opens its section, and old shopping links are redirected", () => {
  for (const section of ["history", "addresses", "reminders", "changePassword"]) {
    assert.deepEqual(customerAccountIntent(`?section=${section}`), { section, redirect: null });
  }
  assert.deepEqual(customerAccountIntent(""), { section: null, redirect: null });
  assert.deepEqual(customerAccountIntent("?section=nonsense"), { section: null, redirect: null });
  assert.deepEqual(customerAccountIntent("?section=orders"), { section: null, redirect: "/cart" });
  assert.deepEqual(customerAccountIntent("?section=orders&addInventoryId=42"), { section: null, redirect: "/cart" });
  assert.deepEqual(customerAccountIntent("?section=prescriptions"), { section: null, redirect: "/prescription-status" });
  assert.deepEqual([...STOREFRONT_POPULAR_SEARCHES], ["Paracetamol", "Diabetes care", "BP monitors"]);
  assert.equal(STOREFRONT_CATEGORY_QUERIES.Medicines, "");

  const home = read("../app/page.tsx");
  assert.match(home, /onDeliveryClick=\{\(\) => setLocationOpen/);
  assert.match(read("../app/site-header.tsx"), /onClick=\{onDeliveryClick\}/);
  assert.match(home, /selectMedicineSearch/);
  assert.match(home, /addCustomerCartLine\(\s*loadStoredCustomerCart\(\)/);
  assert.match(home, /saveStoredCustomerCart\(nextCart\)/);
  assert.match(read("../app/requirements-portal.tsx"), /customerAccountIntent\(/);
});
