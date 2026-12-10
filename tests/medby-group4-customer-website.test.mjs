import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  addCustomerCartLine,
  groupCustomerCart,
  reconcileCustomerCartWithOffers,
  updateCustomerCartQuantity,
} from "../lib/customer-cart.ts";
import {
  getProductCatalogDetail,
  searchCatalogPaginated,
  suggestCatalogMedicines,
} from "../lib/customer-catalog.ts";

class D1Statement {
  constructor(sqlite, sql) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.values = [];
  }
  bind(...values) {
    this.values = values;
    return this;
  }
  async first() {
    return this.sqlite.prepare(this.sql).get(...this.values) ?? null;
  }
  async all() {
    return {
      results: this.sqlite
        .prepare(this.sql)
        .all(...this.values)
        .map((row) => ({ ...row })),
    };
  }
  async run() {
    const res = this.sqlite.prepare(this.sql).run(...this.values);
    return {
      meta: {
        changes: Number(res.changes),
        last_row_id: Number(res.lastInsertRowid),
      },
    };
  }
}

class D1Adapter {
  constructor(sqlite) {
    this.sqlite = sqlite;
  }
  prepare(sql) {
    return new D1Statement(this.sqlite, sql);
  }
}

function buildMigratedDb() {
  const sqlite = new DatabaseSync(":memory:");
  const files = readdirSync("drizzle")
    .filter((name) => /^\d{4}.*\.sql$/.test(name))
    .sort();
  for (const file of files) {
    sqlite.exec(readFileSync(`drizzle/${file}`, "utf8").replaceAll("--> statement-breakpoint", ""));
  }
  return sqlite;
}

function seedGroup4CatalogueAndBranches(sqlite) {
  const mfg = sqlite.prepare("SELECT id, name FROM manufacturers ORDER BY id LIMIT 1").get();
  const safeMfg = String(mfg.name).replaceAll("'", "''");
  sqlite.exec(`
    INSERT OR IGNORE INTO categories (id, name, status) VALUES (954, 'Fever & Pain', 'active');
    INSERT OR IGNORE INTO dosage_forms (id, code, slug, name, status, sort_order)
    VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 10);

    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (941, 'test:g4-v1', 'vendor', 'G4 Care Pharmacy', 'g4v@test.medby', '9000041001', 1, 1, 'active'),
      (942, 'test:g4-admin', 'admin', 'G4 Clinical Admin', 'g4a@test.medby', '9000041002', 1, 1, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, email, phone, address, licence_number, gst_number,
      registration_status, registration_submitted_at, approval_status, compliance_status, home_delivery
    ) VALUES (
      941, 941, 'Medby Metro Pharmacy', 'G4 Care Pharmacy', 'g4v@test.medby', '9000041001', 'Hitech City', 'DL-G4-001',
      '36AAACG4001A1Z5', 'submitted', CURRENT_TIMESTAMP, 'approved', 'verified', 1
    );

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority, valid_from, valid_until, verification_status)
    VALUES (941, 'DL-G4-001', '20B', 'retail', 'TS Drug Control', date('now', '-1 year'), date('now', '+2 years'), 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES (941, 941, 'Dr. G4 RPh', 'TS Pharmacy Council', 'RPH-G4-41', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1);

    INSERT INTO vendor_branches (id, vendor_id, name, branch_code, address, is_default, status, pincode, service_enabled, pickup_enabled)
    VALUES
      (9401, 941, 'Hitech Main', 'HM01', 'Cyber Towers', 1, 'active', '500081', 1, 1),
      (9402, 941, 'Delhi Outlet', 'DL01', 'Connaught Place', 0, 'active', '110001', 1, 1);

    INSERT INTO vendor_branch_pincodes (vendor_id, branch_id, pincode, delivery_enabled, pickup_enabled, estimated_eta_minutes, active)
    VALUES (941, 9401, '500081', 1, 1, 25, 1);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES (941, 'Hitech Counter', 'Cyber Towers Rd', '17.448000', '78.391000', 1, 1, 10, 'published');

    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name,
      generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id, marketer,
      dosage_form_id, route_of_administration, release_type, is_extended_release,
      prescription_required, drug_schedule, packaging, pack_description, units_per_pack,
      reference_mrp_paise, reference_sale_price_paise, governance_status, active, source
    ) VALUES
      (994101, 994101, 954, 'G4 Dolo 650 Tablet', 'g4 dolo 650 tablet', 'G4 Dolo 650', 'g4 dolo 650',
       'G4 Paracetamol 650 mg', 'g4 paracetamol 650 mg', 'G4 Paracetamol (650mg)', '${safeMfg}', ${mfg.id}, 'Micro Labs Ltd',
       1, 'oral', 'immediate_release', 0, 0, 'OTC', 'Strip of 15 Tablets', 'Strip of 15 Tablets', 15, 3400, 3000, 'approved', 1, 'manual'),
      (994102, 994102, 954, 'G4 Calpol 650 Tablet', 'g4 calpol 650 tablet', 'G4 Calpol 650', 'g4 calpol 650',
       'G4 Paracetamol 650 mg', 'g4 paracetamol 650 mg', 'G4 Paracetamol (650mg)', '${safeMfg}', ${mfg.id}, 'GSK Consumer',
       1, 'oral', 'immediate_release', 0, 0, 'OTC', 'Strip of 15 Tablets', 'Strip of 15 Tablets', 15, 3200, 2700, 'approved', 1, 'manual'),
      (994103, 994103, 954, 'G4 ParaFast 650 Tablet', 'g4 parafast 650 tablet', 'G4 ParaFast 650', 'g4 parafast 650',
       'G4 Paracetamol 650 mg', 'g4 paracetamol 650 mg', 'G4 Paracetamol (650mg)', '${safeMfg}', ${mfg.id}, 'Generic Labs',
       1, 'oral', 'immediate_release', 0, 0, 'OTC', 'Strip of 10 Tablets', 'Strip of 10 Tablets', 10, 2000, 1500, 'approved', 1, 'manual'),
      (994104, 994104, 954, 'G4 Dolo 500 Tablet', 'g4 dolo 500 tablet', 'G4 Dolo 500', 'g4 dolo 500',
       'G4 Paracetamol 500 mg', 'g4 paracetamol 500 mg', 'G4 Paracetamol (500mg)', '${safeMfg}', ${mfg.id}, 'Micro Labs Ltd',
       1, 'oral', 'immediate_release', 0, 0, 'OTC', 'Strip of 15 Tablets', 'Strip of 15 Tablets', 15, 2200, 1800, 'approved', 1, 'manual'),
      (994105, 994105, 954, 'G4 Dolo Inactive Brand', 'g4 dolo inactive brand', 'G4 Dolo Old', 'g4 dolo old',
       'G4 Paracetamol 650 mg', 'g4 paracetamol 650 mg', 'G4 Paracetamol (650mg)', '${safeMfg}', ${mfg.id}, 'Micro Labs Ltd',
       1, 'oral', 'immediate_release', 0, 0, 'OTC', 'Strip of 10 Tablets', 'Strip of 10 Tablets', 10, 2500, 2000, 'inactive', 0, 'manual');

    INSERT INTO product_ingredients (product_id, ingredient_name, normalized_ingredient_name, strength_value, strength_unit, sort_order)
    VALUES
      (994101, 'G4 Paracetamol', 'g4 paracetamol', '650', 'mg', 0),
      (994102, 'G4 Paracetamol', 'g4 paracetamol', '650', 'mg', 0),
      (994103, 'G4 Paracetamol', 'g4 paracetamol', '650', 'mg', 0),
      (994104, 'G4 Paracetamol', 'g4 paracetamol', '500', 'mg', 0),
      (994105, 'G4 Paracetamol', 'g4 paracetamol', '650', 'mg', 0);

    INSERT INTO product_alternates (
      product_id, alternate_product_id, submitted_vendor_id, created_by_profile_id, governance_status
    ) VALUES (994101, 994102, 941, 941, 'pending');
    UPDATE product_alternates
    SET governance_status = 'approved',
      reviewed_by_profile_id = 942,
      review_reason = 'Verified identical 650mg Paracetamol immediate release tablet',
      verification_status = 'clinical_verified',
      alternate_source = 'admin_governance',
      active = 1,
      reviewed_at = CURRENT_TIMESTAMP
    WHERE product_id = 994101 AND alternate_product_id = 994102;

    -- Cheaper offer at Delhi 110001 (9000 paise) vs PIN-matched offer at Hitech 500081 (12000 paise)
    INSERT INTO pharmacy_inventory (
      id, vendor_id, branch_id, product_id, batch_number, expiry_date, purchase_price_paise, mrp_paise, sale_price_paise,
      quantity, reserved_quantity, gst_percent, quarantine_status, cold_chain_status, active
    ) VALUES
      (94001, 941, 9402, 994101, 'DL-B1', '2029-12-31', 7000, 15000, 9000, 20, 0, 12, 'available', 'not_applicable', 1),
      (94002, 941, 9401, 994101, 'HM-B1', '2029-12-31', 9000, 15000, 12000, 8, 2, 12, 'available', 'not_applicable', 1),
      (94003, 941, 9401, 994102, 'CAL-B1', '2029-12-31', 2000, 3200, 2700, 15, 0, 12, 'available', 'not_applicable', 1),
      (94004, 941, 9402, 994103, 'PF-DL', '2029-12-31', 1000, 2000, 1500, 12, 0, 12, 'available', 'not_applicable', 1);
  `);
}

test("Group 4 customer catalogue search ranking, active filter, PIN branch priority & alternatives comparison", async () => {
  const sqlite = buildMigratedDb();
  seedGroup4CatalogueAndBranches(sqlite);
  const d1 = new D1Adapter(sqlite);

  // 1. Suggestions distinguish exact_brand vs generic/composition and exclude inactive products
  const suggestRes = await suggestCatalogMedicines(d1, "g4 dolo", "500081", 10, "all");
  assert.ok(suggestRes.suggestions.some((item) => item.id === 994101));
  assert.ok(!suggestRes.suggestions.some((item) => item.id === 994105), "inactive product must be excluded");

  const exactSuggest = await suggestCatalogMedicines(d1, "g4 dolo 650", "500081", 10, "brand");
  assert.equal(exactSuggest.suggestions[0]?.id, 994101);
  assert.equal(exactSuggest.suggestions[0]?.matchType, "exact_brand");

  // 2. Composition search finds all active 650mg & 500mg paracetamol brands, excluding inactive
  const compSearch = await searchCatalogPaginated(d1, {
    query: "g4 paracetamol",
    pincode: "500081",
    searchMode: "composition",
    page: 1,
    pageSize: 20,
  });
  const compIds = compSearch.items.map((item) => item.id);
  assert.ok(compIds.includes(994101) && compIds.includes(994102) && compIds.includes(994103) && compIds.includes(994104));
  assert.ok(!compIds.includes(994105));

  // 3. Product detail prioritizes PIN 500081 branch (12000 paise / HM-B1) instead of cheaper Delhi branch (9000 paise)!
  const detail500081 = await getProductCatalogDetail(d1, 994101, "500081");
  assert.ok(detail500081);
  assert.equal(detail500081.product.branchId, 9401);
  assert.equal(detail500081.product.salePricePaise, 12000);
  assert.equal(detail500081.product.availableQuantity, 6);
  assert.equal(detail500081.product.unitPricePaise, 800);
  assert.equal(detail500081.product.pincodeAvailability?.serviceable, true);
  assert.equal(detail500081.product.pincodeAvailability?.estimatedEtaMinutes, 25);

  // Without PIN or with unmapped PIN 999999, cheapest overall branch is offered and marked not serviceable
  const detail999999 = await getProductCatalogDetail(d1, 994101, "999999");
  assert.equal(detail999999?.product.branchId, 9402);
  assert.equal(detail999999?.product.salePricePaise, 9000);
  assert.equal(detail999999?.product.pincodeAvailability?.serviceable, false);

  // 4. Alternatives distinguish clinically verified vs unverified exact match & exclude 500mg strength mismatch
  assert.equal(detail500081.policy.automaticSubstitution, false);
  assert.equal(detail500081.clinicalInfo.needsClinicalReview, true);
  assert.deepEqual(detail500081.verifiedAlternatives.map((item) => item.id), [994102]);
  assert.equal(detail500081.verifiedAlternatives[0].unitPricePaise, 180);
  assert.ok(detail500081.verifiedAlternatives[0].savingsBadge?.includes("cheaper"));
  assert.deepEqual(detail500081.unverifiedAlternatives.map((item) => item.id), [994103]);
  const nonEq = detail500081.similarNonEquivalent.find((item) => item.id === 994104);
  assert.ok(nonEq);
  assert.ok(nonEq.mismatchReasons.includes("strength_mismatch"));

  sqlite.close();
});

test("Group 4 cart quantity validation, multi-pharmacy grouping, live stock reconciliation & UI contracts", () => {
  let cart = [];
  const offerA = {
    id: 11,
    vendorId: 1,
    productId: 100,
    branchId: 401,
    branchName: "Hitech Main",
    branchPincode: "500081",
    businessName: "Pharmacy A",
    productName: "Dolo 650",
    dosageForm: "Tablet",
    packLabel: "Strip of 15",
    unitsPerPack: 15,
    mrpPaise: 3400,
    salePricePaise: 3000,
    gstPercent: 12,
    quantity: 3,
    prescriptionRequired: false,
    homeDelivery: true,
    publicLocation: null,
  };
  const offerB = {
    ...offerA,
    id: 12,
    vendorId: 2,
    productId: 101,
    businessName: "Pharmacy B",
    productName: "Rx Med B",
    prescriptionRequired: true,
    quantity: 5,
  };

  cart = addCustomerCartLine(cart, { ...offerA, inventoryId: offerA.id, availableQuantity: offerA.quantity, unitPricePaise: 200 }, 2);
  cart = addCustomerCartLine(cart, { ...offerB, inventoryId: offerB.id, availableQuantity: offerB.quantity, unitPricePaise: 200 }, 2);
  // Attempting to raise quantity above available (3) caps at 3
  cart = updateCustomerCartQuantity(cart, 11, 10);
  assert.equal(cart.find((l) => l.inventoryId === 11)?.quantity, 3);

  const groups = groupCustomerCart(cart);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].requiresPrescription, false);
  assert.equal(groups[1].requiresPrescription, true);
  assert.equal(groups[0].estimatedSubtotalPaise, 9000);
  assert.equal(groups[0].estimatedTaxPaise, 1080);

  // Live stock drops offerA to 1 unit with price change, and removes offerB as out of stock (quantity 0)
  const reconciled = reconcileCustomerCartWithOffers(cart, [
    { ...offerA, quantity: 1, salePricePaise: 3300 },
    { ...offerB, quantity: 0 },
  ]);
  assert.equal(reconciled.changed, true);
  assert.equal(reconciled.unavailableLines.length, 1);
  assert.equal(reconciled.unavailableLines[0].productName, "Rx Med B");
  assert.equal(reconciled.adjustedLines.length, 1);
  assert.equal(reconciled.lines.length, 1);
  assert.equal(reconciled.lines[0].quantity, 1);
  assert.equal(reconciled.lines[0].salePricePaise, 3300);

  // Check Group 4 UI contracts preserve key UX behaviors & security boundaries
  const homeSource = readFileSync("app/page.tsx", "utf8");
  const detailSource = readFileSync("app/medicine-detail-client.tsx", "utf8");
  const cartSource = readFileSync("app/customer-cart-client.tsx", "utf8");
  const reviewSource = readFileSync("app/review-client.tsx", "utf8");
  const rxSource = readFileSync("app/prescription-status-client.tsx", "utf8");
  const ordersApi = readFileSync("app/api/orders/route.ts", "utf8");
  assert.match(homeSource, /serviceableOnly/);
  // The cart now sits in the shared header; the home page feeds it the live count.
  assert.match(homeSource, /<SiteHeader[\s\S]*?cartCount=\{cartCount\}/);
  assert.match(readFileSync("app/site-header.tsx", "utf8"), /href="\/cart"[\s\S]*?\{cartCount\}/);
  assert.match(detailSource, /verifiedEmptyMessage/);
  assert.match(detailSource, /needsClinicalReview/);
  assert.match(cartSource, /reconcileCustomerCartWithOffers/);
  assert.match(reviewSource, /idempotencyKey/);
  assert.match(rxSource, /clarification_required/);
  assert.match(rxSource, /Replace file/);
  assert.match(ordersApi, /orders_customer_idempotency_uidx/);
});
