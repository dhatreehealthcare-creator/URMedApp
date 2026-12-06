import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  buildIngredientSignature,
  canonicalStrengthPair,
  evaluateMedicineEquivalence,
  matchCatalogMedicinesForVendor,
  normalizeReleaseClassification,
  normalizeRouteOfAdministration,
  parseStructuredIngredients,
} from "../lib/medicine-matching.ts";
import {
  getProductCatalogDetail,
  searchCatalogOffers,
  searchCatalogPaginated,
  suggestCatalogMedicines,
} from "../lib/customer-catalog.ts";
import { loadCompatibleAlternatePair } from "../lib/product-alternates.ts";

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
  async batch(statements) {
    const out = [];
    for (const stmt of statements) {
      out.push(await stmt.run());
    }
    return out;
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

function seedGemerDapaCatalogFixture(sqlite) {
  const mfg = sqlite.prepare("SELECT id, name FROM manufacturers ORDER BY id LIMIT 1").get();
  const safeMfg = String(mfg.name).replaceAll("'", "''");
  sqlite.exec(`
    INSERT OR IGNORE INTO categories (id, name, status) VALUES (951, 'Diabetes Management', 'active');
    INSERT OR IGNORE INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES
      (1, 'TAB', 'tablet', 'Tablet', 'active', 10),
      (2, 'CAP', 'capsule', 'Capsule', 'active', 20);

    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (951, 'test:g1-vendor', 'vendor', 'G1 Vendor', 'g1-vendor@medby.test', '9500000951', 1, 1, 'active'),
      (952, 'test:g1-admin', 'admin', 'G1 Clinical Admin', 'g1-admin@medby.test', '9500000952', 1, 1, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, email, phone, address, licence_number,
      gst_number, registration_status, registration_submitted_at, approval_status, compliance_status, home_delivery
    ) VALUES (
      951, 951, 'Medby Reference Pharmacy', 'G1 Vendor', 'g1-vendor@medby.test', '9500000951',
      'Jubilee Hills, Hyderabad', 'DL-TS-951', '36AAAFG1234F1Z2', 'submitted', CURRENT_TIMESTAMP, 'approved', 'verified', 1
    );

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority, valid_from, valid_until, verification_status)
    VALUES (951, 'DL-TS-951', '20B', 'retail', 'TS Drug Control', date('now', '-1 year'), date('now', '+2 years'), 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES (951, 951, 'Dr. Priya RPh', 'TS Pharmacy Council', 'RPH-951', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1);

    INSERT INTO vendor_branches (id, vendor_id, branch_code, name, address, pincode, is_default, status, pickup_enabled, service_enabled)
    VALUES (951, 951, 'MAIN', 'Jubilee Main Branch', 'Road 36', '500033', 1, 'active', 1, 1);

    INSERT INTO vendor_branch_pincodes (vendor_id, branch_id, pincode, delivery_enabled, pickup_enabled, estimated_eta_minutes, active)
    VALUES (951, 951, '500033', 1, 1, 35, 1);

    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name,
      generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id, marketer,
      dosage_form_id, route_of_administration, release_type, is_extended_release,
      strength_value, strength_unit, packaging, pack_description, pack_type, pack_size_value, pack_size_unit, units_per_pack,
      reference_mrp_paise, reference_sale_price_paise, prescription_required, gst_percent, hsn_code, drug_schedule,
      governance_status, active, source
    ) VALUES
      -- 1. Reference Medicine: Gemer Dapa XR 10/1/500 Tablet
      (980001, 980001, 951, 'Gemer Dapa XR 10/1/500 Tablet', 'gemer dapa xr 10 1 500 tablet',
       'Gemer Dapa XR 10/1/500 Tablet', 'gemer dapa xr 10 1 500 tablet',
       'Dapagliflozin + Glimepiride + Metformin', 'dapagliflozin glimepiride metformin',
       'Dapagliflozin 10 mg + Glimepiride 1 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Sun Pharma',
       1, 'oral', 'extended_release', 1, NULL, NULL,
       'Strip of 10 Tablets', 'Strip of 10 Extended Release Tablets', 'Strip', '10', 'tablets', 10,
       32000, 28800, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 2. Verified Exact Alternative: Dapaglif Trio XR 10/1/500 Tablet
      (980002, 980002, 951, 'Dapaglif Trio XR 10/1/500 Tablet', 'dapaglif trio xr 10 1 500 tablet',
       'Dapaglif Trio XR 10/1/500 Tablet', 'dapaglif trio xr 10 1 500 tablet',
       'Dapagliflozin + Glimepiride + Metformin', 'dapagliflozin glimepiride metformin',
       'Dapagliflozin (10mg) + Glimepiride (1mg) + Metformin (0.5g)', '${safeMfg}', ${mfg.id}, 'Cipla Ltd',
       1, 'oral', 'extended_release', 1, NULL, NULL,
       'Strip of 10 Tablets', 'Strip of 10 Extended Release Tablets', 'Strip', '10', 'tablets', 10,
       24000, 21000, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 3. Exact Composition/Formulation Unverified Alternative (pending link)
      (980003, 980003, 951, 'GlimeDapa Met ER 10/1/500 Tablet', 'glimedapa met er 10 1 500 tablet',
       'GlimeDapa Met ER 10/1/500 Tablet', 'glimedapa met er 10 1 500 tablet',
       'Dapagliflozin + Glimepiride + Metformin', 'dapagliflozin glimepiride metformin',
       'Dapagliflozin 10 mg + Glimepiride 1 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Alkem Labs',
       1, 'oral', 'extended_release', 1, NULL, NULL,
       'Strip of 10 Tablets', 'Strip of 10 Extended Release Tablets', 'Strip', '10', 'tablets', 10,
       26000, 23000, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 4. REJECTED: 2 of 3 ingredients only (missing Glimepiride)
      (980004, 980004, 951, 'Gemer Dapa Duo 10/500 Tablet', 'gemer dapa duo 10 500 tablet',
       'Gemer Dapa Duo 10/500 Tablet', 'gemer dapa duo 10 500 tablet',
       'Dapagliflozin + Metformin', 'dapagliflozin metformin',
       'Dapagliflozin 10 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Sun Pharma',
       1, 'oral', 'extended_release', 1, NULL, NULL,
       'Strip of 10 Tablets', 'Strip of 10 Extended Release Tablets', 'Strip', '10', 'tablets', 10,
       20000, 18000, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 5. REJECTED: Different individual strength (5 mg instead of 10 mg Dapagliflozin)
      (980005, 980005, 951, 'Gemer Dapa XR 5/1/500 Tablet', 'gemer dapa xr 5 1 500 tablet',
       'Gemer Dapa XR 5/1/500 Tablet', 'gemer dapa xr 5 1 500 tablet',
       'Dapagliflozin + Glimepiride + Metformin', 'dapagliflozin glimepiride metformin',
       'Dapagliflozin 5 mg + Glimepiride 1 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Sun Pharma',
       1, 'oral', 'extended_release', 1, NULL, NULL,
       'Strip of 10 Tablets', 'Strip of 10 Extended Release Tablets', 'Strip', '10', 'tablets', 10,
       25000, 22500, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 6. REJECTED: Immediate-release vs Extended-release mismatch
      (980006, 980006, 951, 'Gemer Dapa IR 10/1/500 Tablet', 'gemer dapa ir 10 1 500 tablet',
       'Gemer Dapa IR 10/1/500 Tablet', 'gemer dapa ir 10 1 500 tablet',
       'Dapagliflozin + Glimepiride + Metformin', 'dapagliflozin glimepiride metformin',
       'Dapagliflozin 10 mg + Glimepiride 1 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Torrent Pharma',
       1, 'oral', 'immediate_release', 0, NULL, NULL,
       'Strip of 10 Tablets', 'Strip of 10 Immediate Release Tablets', 'Strip', '10', 'tablets', 10,
       21000, 19000, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 7. REJECTED: Dosage form mismatch (Capsule vs Tablet)
      (980007, 980007, 951, 'Gemer Dapa XR 10/1/500 Capsule', 'gemer dapa xr 10 1 500 capsule',
       'Gemer Dapa XR 10/1/500 Capsule', 'gemer dapa xr 10 1 500 capsule',
       'Dapagliflozin + Glimepiride + Metformin', 'dapagliflozin glimepiride metformin',
       'Dapagliflozin 10 mg + Glimepiride 1 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Lupin Ltd',
       2, 'oral', 'extended_release', 1, NULL, NULL,
       'Strip of 10 Capsules', 'Strip of 10 Capsules', 'Strip', '10', 'capsules', 10,
       23000, 20000, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 8. REJECTED: Route mismatch (buccal vs oral)
      (980008, 980008, 951, 'Dapa Trio XR Buccal 10/1/500', 'dapa trio xr buccal 10 1 500',
       'Dapa Trio XR Buccal 10/1/500', 'dapa trio xr buccal 10 1 500',
       'Dapagliflozin + Glimepiride + Metformin', 'dapagliflozin glimepiride metformin',
       'Dapagliflozin 10 mg + Glimepiride 1 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Zydus',
       1, 'buccal', 'extended_release', 1, NULL, NULL,
       'Strip of 10 Tablets', 'Strip of 10 Buccal Tablets', 'Strip', '10', 'tablets', 10,
       27000, 24000, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 9. REJECTED: Similar brand name, different composition
      (980009, 980009, 951, 'Gemer Forte Plus 2/500 Tablet', 'gemer forte plus 2 500 tablet',
       'Gemer Forte Plus 2/500 Tablet', 'gemer forte plus 2 500 tablet',
       'Glimepiride + Metformin', 'glimepiride metformin',
       'Glimepiride 2 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Sun Pharma',
       1, 'oral', 'extended_release', 1, NULL, NULL,
       'Strip of 15 Tablets', 'Strip of 15 Tablets', 'Strip', '15', 'tablets', 15,
       18000, 16000, 1, 12, '3004', 'H', 'approved', 1, 'manual'),

      -- 10. Inactive medicine (must stay excluded even if matching composition!)
      (980010, 980010, 951, 'Gemer Dapa XR Discontinued 10/1/500', 'gemer dapa xr discontinued 10 1 500',
       'Gemer Dapa XR Discontinued 10/1/500', 'gemer dapa xr discontinued 10 1 500',
       'Dapagliflozin + Glimepiride + Metformin', 'dapagliflozin glimepiride metformin',
       'Dapagliflozin 10 mg + Glimepiride 1 mg + Metformin 500 mg', '${safeMfg}', ${mfg.id}, 'Sun Pharma',
       1, 'oral', 'extended_release', 1, NULL, NULL,
       'Strip of 10 Tablets', 'Strip of 10 Tablets', 'Strip', '10', 'tablets', 10,
       29000, 25000, 1, 12, '3004', 'H', 'inactive', 0, 'manual');

    INSERT INTO product_ingredients (product_id, ingredient_name, normalized_ingredient_name, strength_value, strength_unit, sort_order) VALUES
      (980001, 'Dapagliflozin', 'dapagliflozin', '10', 'mg', 0),
      (980001, 'Glimepiride', 'glimepiride', '1', 'mg', 1),
      (980001, 'Metformin', 'metformin', '500', 'mg', 2),

      (980002, 'Dapagliflozin', 'dapagliflozin', '10', 'mg', 0),
      (980002, 'Glimepiride', 'glimepiride', '1', 'mg', 1),
      (980002, 'Metformin', 'metformin', '0.5', 'g', 2),

      (980003, 'Dapagliflozin', 'dapagliflozin', '10', 'mg', 0),
      (980003, 'Glimepiride', 'glimepiride', '1', 'mg', 1),
      (980003, 'Metformin', 'metformin', '500', 'mg', 2),

      (980004, 'Dapagliflozin', 'dapagliflozin', '10', 'mg', 0),
      (980004, 'Metformin', 'metformin', '500', 'mg', 1),

      (980005, 'Dapagliflozin', 'dapagliflozin', '5', 'mg', 0),
      (980005, 'Glimepiride', 'glimepiride', '1', 'mg', 1),
      (980005, 'Metformin', 'metformin', '500', 'mg', 2),

      (980006, 'Dapagliflozin', 'dapagliflozin', '10', 'mg', 0),
      (980006, 'Glimepiride', 'glimepiride', '1', 'mg', 1),
      (980006, 'Metformin', 'metformin', '500', 'mg', 2),

      (980007, 'Dapagliflozin', 'dapagliflozin', '10', 'mg', 0),
      (980007, 'Glimepiride', 'glimepiride', '1', 'mg', 1),
      (980007, 'Metformin', 'metformin', '500', 'mg', 2),

      (980008, 'Dapagliflozin', 'dapagliflozin', '10', 'mg', 0),
      (980008, 'Glimepiride', 'glimepiride', '1', 'mg', 1),
      (980008, 'Metformin', 'metformin', '500', 'mg', 2),

      (980009, 'Glimepiride', 'glimepiride', '2', 'mg', 0),
      (980009, 'Metformin', 'metformin', '500', 'mg', 1),

      (980010, 'Dapagliflozin', 'dapagliflozin', '10', 'mg', 0),
      (980010, 'Glimepiride', 'glimepiride', '1', 'mg', 1),
      (980010, 'Metformin', 'metformin', '500', 'mg', 2);

    -- Verified relationship between 980001 and 980002 (approved + clinical_verified)
    INSERT INTO product_alternates (
      product_id, alternate_product_id, submitted_vendor_id, created_by_profile_id, governance_status
    ) VALUES (980001, 980002, 951, 951, 'pending');
    UPDATE product_alternates
    SET governance_status = 'approved',
      reviewed_by_profile_id = 952,
      review_reason = 'Verified identical 3-salt XR oral tablet composition',
      verification_status = 'clinical_verified',
      alternate_source = 'admin_governance',
      matching_evidence_json = '{"ingredientCount":3,"releaseClassification":"extended_release"}',
      active = 1,
      reviewed_at = CURRENT_TIMESTAMP
    WHERE product_id = 980001 AND alternate_product_id = 980002;

    -- Pending (unverified) relationship between 980001 and 980003
    INSERT INTO product_alternates (
      product_id, alternate_product_id, submitted_vendor_id, created_by_profile_id, governance_status
    ) VALUES (980001, 980003, 951, 951, 'pending');

    -- Live branch offers (keep branch selling price distinct from referenceMrpPaise)
    INSERT INTO pharmacy_inventory (
      vendor_id, branch_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise,
      quantity, reserved_quantity, gst_percent, quarantine_status, cold_chain_status, active
    ) VALUES
      (951, 951, 980001, 'GD-1', '2028-12-31', 21000, 29000, 32000, 50, 0, 12, 'available', 'not_applicable', 1),
      (951, 951, 980002, 'DT-1', '2028-12-31', 15000, 20000, 24000, 50, 0, 12, 'available', 'not_applicable', 1),
      (951, 951, 980003, 'GM-1', '2028-12-31', 16500, 22000, 26000, 50, 0, 12, 'available', 'not_applicable', 1);
  `);
}

test("pure normalization helpers and deterministic equivalence rules", () => {
  assert.deepEqual(canonicalStrengthPair("0.500", "g"), { value: "500", unit: "mg" });
  assert.deepEqual(canonicalStrengthPair("500", "μg"), { value: "0.5", unit: "mg" });
  assert.equal(normalizeReleaseClassification("XR"), "extended_release");
  assert.equal(normalizeReleaseClassification("Immediate Release"), "immediate_release");
  assert.equal(normalizeRouteOfAdministration("PO"), "oral");

  const parsed = parseStructuredIngredients("Dapagliflozin 10 mg + Glimepiride 1 mg + Metformin 500 mg");
  assert.equal(parsed.length, 3);
  assert.equal(
    buildIngredientSignature(parsed),
    "dapagliflozin::10::mg|glimepiride::1::mg|metformin::500::mg",
  );

  const ref = {
    id: 1,
    name: "Gemer Dapa XR 10/1/500 Tablet",
    tradeName: "Gemer Dapa XR 10/1/500 Tablet",
    genericName: "Dapagliflozin + Glimepiride + Metformin",
    composition: "Dapagliflozin 10 mg + Glimepiride 1 mg + Metformin 500 mg",
    dosageFormId: 1,
    dosageForm: "Tablet",
    routeOfAdministration: "oral",
    releaseType: "extended_release",
    isExtendedRelease: true,
    governanceStatus: "approved",
    active: true,
    ingredients: parsed,
  };

  // Same 3 ingredients in 0.5g vs 500mg -> exact composition equivalent
  const equivalentAlt = {
    ...ref,
    id: 2,
    name: "Dapaglif Trio XR",
    tradeName: "Dapaglif Trio XR",
    ingredients: parseStructuredIngredients("Metformin 0.5 g + Glimepiride 1.0 mg + Dapagliflozin 10 mg"),
  };
  const verifiedEval = evaluateMedicineEquivalence(ref, equivalentAlt, {
    governanceStatus: "approved",
    verificationStatus: "clinical_verified",
    active: true,
  });
  assert.equal(verifiedEval.equivalent, true);
  assert.equal(verifiedEval.verified, true);
  assert.equal(verifiedEval.classification, "verified_alternative");
  assert.deepEqual(verifiedEval.mismatchReasons, []);

  // Missing 1 of 3 ingredients rejected
  const twoOfThree = {
    ...ref,
    id: 4,
    ingredients: parseStructuredIngredients("Dapagliflozin 10 mg + Metformin 500 mg"),
  };
  const missingEval = evaluateMedicineEquivalence(ref, twoOfThree);
  assert.equal(missingEval.equivalent, false);
  assert.equal(missingEval.classification, "similar_non_equivalent");
  assert.ok(missingEval.mismatchReasons.includes("missing_ingredients"));

  // IR vs XR rejected
  const irRelease = {
    ...ref,
    id: 6,
    tradeName: "Gemer Dapa IR 10/1/500 Tablet",
    releaseType: "immediate_release",
    isExtendedRelease: false,
  };
  const irEval = evaluateMedicineEquivalence(ref, irRelease);
  assert.equal(irEval.equivalent, false);
  assert.ok(irEval.mismatchReasons.includes("release_type_mismatch"));

  // Inactive rejected
  const inactiveEval = evaluateMedicineEquivalence(ref, { ...equivalentAlt, active: false });
  assert.equal(inactiveEval.equivalent, false);
  assert.ok(inactiveEval.mismatchReasons.includes("inactive_product"));
});

test("Gemer Dapa XR 10/1/500 end-to-end search, multi-ingredient matching, verified vs unverified alternatives, missing clinical info, and DB triggers", async (t) => {
  const sqlite = buildMigratedDb();
  t.after(() => sqlite.close());
  seedGemerDapaCatalogFixture(sqlite);
  const d1 = new D1Adapter(sqlite);

  // 1. Exact brand, case-insensitive, generic, and composition searches exclude inactive (980010)
  const brandSearch = await searchCatalogOffers(d1, {
    query: "GEMER DAPA XR 10 1 500 TABLET",
    pincode: "500033",
    searchMode: "brand",
    limit: 20,
  });
  assert.equal(brandSearch[0].id, 980001);
  assert.equal(brandSearch[0].referenceMrpPaise, 32000);
  assert.equal(brandSearch[0].referenceUnitPricePaise, 2880);
  assert.equal(brandSearch[0].unitPricePaise, 2900);
  assert.equal(brandSearch.some((item) => item.id === 980010), false, "Inactive product must not appear");

  const genericPaged = await searchCatalogPaginated(d1, {
    query: "Dapagliflozin",
    pincode: "500033",
    searchMode: "generic",
    page: 1,
    pageSize: 3,
  });
  assert.ok(genericPaged.total >= 7);
  assert.equal(genericPaged.items.length, 3);
  assert.equal(genericPaged.page, 1);
  assert.equal(genericPaged.pageSize, 3);

  const compResults = await searchCatalogOffers(d1, {
    query: "Glimepiride",
    pincode: "500033",
    searchMode: "composition",
    limit: 50,
  });
  assert.ok(compResults.some((item) => item.id === 980001));
  const comboComp = await searchCatalogOffers(d1, {
    query: "Glimepiride Metformin",
    pincode: "500033",
    searchMode: "composition",
    limit: 20,
  });
  assert.ok(comboComp.some((item) => item.id === 980009));
  assert.equal(compResults.some((item) => item.id === 980010), false);

  // 2. Suggestions include exact_brand ranking and pack info
  const suggest = await suggestCatalogMedicines(d1, "gemer dapa xr 10 1 500 tablet", "500033", 8);
  assert.equal(suggest.suggestions[0].id, 980001);
  assert.equal(suggest.suggestions[0].matchType, "exact_brand");
  assert.equal(suggest.suggestions[0].unitsPerPack, 10);

  // 3. Detailed matching for Gemer Dapa XR 10/1/500 Tablet
  const detail = await getProductCatalogDetail(d1, 980001, "500033");
  assert.ok(detail);
  assert.equal(detail.composition.ingredients.length, 3);
  assert.equal(
    detail.composition.ingredientSignature,
    "dapagliflozin::10::mg|glimepiride::1::mg|metformin::500::mg",
  );
  assert.equal(detail.composition.formulation.isExtendedRelease, true);
  assert.equal(detail.packInfo.referenceMrpPaise, 32000);
  assert.equal(detail.packInfo.salePricePaise, 29000);
  // Missing clinical info returns empty pending-review state without fabricating claims
  assert.equal(detail.clinicalInfo.reviewStatus, "needs_review");
  assert.equal(detail.clinicalInfo.needsClinicalReview, true);
  assert.equal(detail.clinicalInfo.approvedUses, "");

  // Exact equivalent alternatives: ONLY 980002 (verified) and 980003 (unverified), sorted by unit price
  assert.deepEqual(detail.alternatives.map((a) => a.id), [980002, 980003]);
  assert.deepEqual(detail.verifiedAlternatives.map((a) => a.id), [980002]);
  assert.equal(detail.verifiedAlternatives[0].verificationStatus, "clinical_verified");
  assert.equal(detail.verifiedAlternatives[0].governanceVerified, true);
  assert.deepEqual(detail.unverifiedAlternatives.map((a) => a.id), [980003]);
  assert.equal(detail.unverifiedAlternatives[0].governanceVerified, false);
  assert.equal(detail.unverifiedAlternatives[0].requiresClinicalVerification, true);

  // Non-equivalent products (2-of-3, wrong strength, IR, capsule, buccal, similar brand) rejected with reasons
  const nonEqById = new Map(detail.similarNonEquivalent.map((item) => [item.id, item]));
  assert.ok(nonEqById.get(980004)?.mismatchReasons.includes("missing_ingredients"));
  assert.ok(nonEqById.get(980005)?.mismatchReasons.includes("strength_mismatch"));
  assert.ok(nonEqById.get(980006)?.mismatchReasons.includes("release_type_mismatch"));
  assert.ok(nonEqById.get(980007)?.mismatchReasons.includes("dosage_form_mismatch"));
  assert.ok(nonEqById.get(980008)?.mismatchReasons.includes("route_mismatch"));
  assert.ok(nonEqById.has(980009));
  assert.equal(nonEqById.has(980010), false, "Inactive product must not appear even in similar list");

  // Inactive detail lookup returns null (404 at HTTP boundary)
  assert.equal(await getProductCatalogDetail(d1, 980010, "500033"), null);

  // Governance compatibility validates multi-ingredient exact pairs and rejects mismatches
  const validPair = await loadCompatibleAlternatePair(d1, 980001, 980003);
  assert.equal(validPair.dosageFormId, 1);
  await assert.rejects(
    loadCompatibleAlternatePair(d1, 980001, 980004),
    (err) => err instanceof Response && err.status === 409,
  );
  await assert.rejects(
    loadCompatibleAlternatePair(d1, 980001, 980006),
    (err) => err instanceof Response && err.status === 409,
  );

  // DB insert trigger enforces exact multi-ingredient equivalence on product_alternates
  assert.throws(
    () => sqlite.prepare("INSERT INTO product_alternates (product_id, alternate_product_id, submitted_vendor_id, created_by_profile_id) VALUES (980001, 980006, 951, 951)").run(),
    /invalid alternate proposal/,
  );

  // 4. Vendor catalogue matching service (never auto-selects uncertain matches)
  const vendorMatch = await matchCatalogMedicinesForVendor(d1, {
    brandName: "Gemer Dapa XR 10/1/500 Tablet",
    strength: "10 mg",
    unitsPerPack: 10,
    dosageForm: "Tablet",
  });
  assert.equal(vendorMatch.requiresExplicitConfirmation, true);
  assert.equal(vendorMatch.autoPostAllowed, false);
  assert.equal(vendorMatch.confirmedProductId, null);
  assert.equal(vendorMatch.candidates[0].productId, 980001);
  assert.equal(vendorMatch.candidates[0].matchConfidence, "exact");

  const fuzzyVendorMatch = await matchCatalogMedicinesForVendor(d1, {
    query: "Dapagliflozin",
  });
  assert.equal(fuzzyVendorMatch.requiresExplicitConfirmation, true);
  assert.equal(fuzzyVendorMatch.confirmedProductId, null);
  assert.ok(fuzzyVendorMatch.candidates.every((c) => c.matchConfidence !== "exact"));
});

test("Group 1 API routes preserve authorization, validation, and no-automatic-substitution contracts", () => {
  const vendorMatchRoute = readFileSync("app/api/vendor/catalog/match/route.ts", "utf8");
  const compRoute = readFileSync("app/api/catalog/[id]/composition/route.ts", "utf8");
  const altRoute = readFileSync("app/api/catalog/[id]/alternatives/route.ts", "utf8");
  const packRoute = readFileSync("app/api/catalog/[id]/pack/route.ts", "utf8");

  assert.match(vendorMatchRoute, /requireVendorPermission\(request, "inventory\.read"\)/);
  assert.match(vendorMatchRoute, /status:\s*400/);
  assert.match(vendorMatchRoute, /status:\s*409/);
  assert.match(compRoute, /status:\s*400/);
  assert.match(compRoute, /status:\s*404/);
  assert.match(altRoute, /verifiedAlternatives/);
  assert.match(altRoute, /similarNonEquivalent/);
  assert.match(packRoute, /pricingSeparationNote/);
});
