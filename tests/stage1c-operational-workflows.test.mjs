import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  parseCustomerPortalIntent,
  STOREFRONT_CATEGORY_QUERIES,
  STOREFRONT_POPULAR_SEARCHES,
  storefrontAddToCartUrl,
} from "../lib/storefront-navigation.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("delivery proof upload enforces rider role, active assignment, file validation, and non-replacement", () => {
  const docs = read("../app/api/documents/route.ts");
  const tracking = read("../app/api/orders/[id]/tracking/route.ts");
  const access = read("../lib/document-access.ts");
  const deliveryUi = read("../app/operations-centers.tsx");

  assert.match(docs, /if \(profile\.role !== "delivery"\)/);
  assert.match(docs, /assignment\.status IN \('assigned', 'picked_up', 'out_for_delivery'\)/);
  assert.match(docs, /assignment\.proofDocumentId !== null/);
  assert.match(docs, /no external malware scanner is configured/);
  assert.match(tracking, /Delivery proof is already attached to this assignment/);
  assert.match(tracking, /proof_document_id=CASE WHEN \?='delivered' THEN COALESCE\(proof_document_id,\?\) ELSE proof_document_id END/);
  assert.match(access, /if \(document\.purpose === "delivery_proof"\)/);
  assert.match(deliveryUi, /purpose","delivery_proof"/);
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
  assert.match(adminUi, /row\.status==="dead_letter"/);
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

test("storefront controls build valid customer handoff URLs and wire homepage interactions cleanly", () => {
  assert.equal(storefrontAddToCartUrl(42), "/customer?section=orders&addInventoryId=42");
  assert.equal(storefrontAddToCartUrl(0), "/customer?section=orders");
  assert.equal(storefrontAddToCartUrl(-5), "/customer?section=orders");

  assert.deepEqual(parseCustomerPortalIntent("?section=orders&addInventoryId=42"), {
    openOrders: true,
    addInventoryId: 42,
  });
  assert.deepEqual(parseCustomerPortalIntent("?section=orders"), {
    openOrders: true,
    addInventoryId: null,
  });
  assert.deepEqual(parseCustomerPortalIntent("?addInventoryId=notanumber"), {
    openOrders: false,
    addInventoryId: null,
  });
  assert.deepEqual([...STOREFRONT_POPULAR_SEARCHES], ["Paracetamol", "Diabetes care", "BP monitors"]);
  assert.equal(STOREFRONT_CATEGORY_QUERIES.Medicines, "");

  const home = read("../app/page.tsx");
  const portal = read("../app/requirements-portal.tsx");
  const marketplace = read("../app/live-marketplace.tsx");

  assert.match(home, /onDeliveryClick=\{\(\) => setLocationOpen/);
  assert.match(read("../app/site-header.tsx"), /onClick=\{onDeliveryClick\}/);
  assert.match(home, /selectMedicineSearch/);
  // Add to cart saves straight to the stored cart; incomplete offers are handed to the customer portal.
  assert.match(home, /router\.push\(storefrontAddToCartUrl\(product\.inventoryId \?\? 0\)\)/);
  assert.match(home, /addCustomerCartLine\(\s*loadStoredCustomerCart\(\)/);
  assert.match(home, /saveStoredCustomerCart\(nextCart\)/);
  assert.match(portal, /parseCustomerPortalIntent/);
  assert.match(portal, /initialAddInventoryId/);
  assert.match(marketplace, /initialAddInventoryId/);
});
