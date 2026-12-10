import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  buildExactIngredientSignature,
  computePercentVsBaseline,
  computeUnitPricePaise,
  getProductCatalogDetail,
  normalizePackUnits,
  parseIngredientsFromComposition,
  searchCatalogOffers,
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

function seedCatalogScenario(sqlite) {
  const mfg = sqlite.prepare("SELECT id, name FROM manufacturers ORDER BY id LIMIT 1").get();
  sqlite.exec(`
    INSERT OR IGNORE INTO categories (id, name, status) VALUES (901, 'Pain & Fever', 'active');
    INSERT OR IGNORE INTO dosage_forms (id, code, slug, name, status, sort_order) VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 10);

    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES (901, 'test:vendor-cat', 'vendor', 'Cat Vendor Owner', 'cat-vendor@medby.test', '9100000901', 1, 1, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, email, phone, address, licence_number,
      gst_number, registration_status, registration_submitted_at, approval_status, compliance_status, home_delivery
    ) VALUES (
      901, 901, 'GreenCross Pharmacy', 'Cat Vendor Owner', 'cat-vendor@medby.test', '9100000901',
      'Road 1, Madhapur, Hyderabad', 'DL-TS-901', '36ABCDE1234F1Z5', 'submitted', CURRENT_TIMESTAMP, 'approved', 'verified', 1
    );

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority, valid_from, valid_until, verification_status)
    VALUES (901, 'DL-TS-901', '20B', 'retail', 'TS Drug Control', date('now', '-1 year'), date('now', '+2 years'), 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES (901, 901, 'Dr. Ananya RPh', 'TS Pharmacy Council', 'RPH-TS-901', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1);

    INSERT INTO vendor_public_locations (
      vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status
    ) VALUES (
      901, 'GreenCross Madhapur', 'Madhapur Main Rd, Hyderabad', '17.4483', '78.3915', 1, 1, 8, 'published'
    );

    INSERT INTO vendor_branches (id, vendor_id, branch_code, name, address, pincode, is_default, status, pickup_enabled, service_enabled)
    VALUES (901, 901, 'MAIN', 'GreenCross Madhapur Branch', 'Madhapur Main Rd', '500081', 1, 'active', 1, 1);

    INSERT INTO vendor_branch_pincodes (vendor_id, branch_id, pincode, delivery_enabled, pickup_enabled, estimated_eta_minutes, active)
    VALUES (901, 901, '500081', 1, 1, 30, 1);

    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name,
      generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id, marketer,
      dosage_form_id, route_of_administration, release_type, strength_value, strength_unit,
      packaging, pack_type, pack_size_value, pack_size_unit, units_per_pack,
      prescription_required, gst_percent, hsn_code, drug_schedule, governance_status, active, source
    ) VALUES
      (990001, 990001, 901, 'Dolo 650', 'dolo 650', 'Dolo 650', 'dolo 650', 'Paracetamol', 'paracetamol', 'Paracetamol (650mg)', '${mfg.name.replaceAll("'", "''")}', ${mfg.id}, 'Micro Labs Ltd', 1, 'oral', 'immediate_release', '650', 'mg', 'Strip of 15 Tablets', 'Strip', '15', 'tablets', 15, 0, 5, '3004', 'OTC', 'approved', 1, 'manual'),
      (990002, 990002, 901, 'Dolo 650 Extra Pack', 'dolo 650 extra pack', 'Dolo 650 Extra Pack', 'dolo 650 extra pack', 'Paracetamol', 'paracetamol', 'Paracetamol (650mg)', '${mfg.name.replaceAll("'", "''")}', ${mfg.id}, 'Micro Labs Ltd', 1, 'oral', 'immediate_release', '650', 'mg', 'Strip of 10 Tablets', 'Strip', '10', 'tablets', 10, 0, 5, '3004', 'OTC', 'approved', 1, 'manual'),
      (990003, 990003, 901, 'Calpol 650 Generic', 'calpol 650 generic', 'Calpol 650 Generic', 'calpol 650 generic', 'Paracetamol', 'paracetamol', 'Paracetamol (650mg)', '${mfg.name.replaceAll("'", "''")}', ${mfg.id}, 'GSK India', 1, 'oral', 'immediate_release', '650', 'mg', 'Strip of 15 Tablets', 'Strip', '15', 'tablets', 15, 0, 5, '3004', 'OTC', 'approved', 1, 'manual'),
      (990004, 990004, 901, 'Dolo SR 650', 'dolo sr 650', 'Dolo SR 650', 'dolo sr 650', 'Paracetamol', 'paracetamol', 'Paracetamol (650mg)', '${mfg.name.replaceAll("'", "''")}', ${mfg.id}, 'Micro Labs Ltd', 1, 'oral', 'sustained_release', '650', 'mg', 'Strip of 10 Tablets', 'Strip', '10', 'tablets', 10, 0, 5, '3004', 'OTC', 'approved', 1, 'manual'),
      (990005, 990005, 901, 'Augmentin Duo 625', 'augmentin duo 625', 'Augmentin Duo 625', 'augmentin duo 625', 'Amoxicillin + Clavulanic Acid', 'amoxicillin clavulanic acid', 'Amoxicillin(500mg) + Clavulanic Acid(125mg)', '${mfg.name.replaceAll("'", "''")}', ${mfg.id}, 'GSK India', 1, 'oral', 'immediate_release', NULL, NULL, 'Strip of 10 Tablets', 'Strip', '10', 'tablets', 10, 1, 12, '3004', 'H', 'approved', 1, 'manual'),
      (990006, 990006, 901, 'Moxikind CV 625', 'moxikind cv 625', 'Moxikind CV 625', 'moxikind cv 625', 'Amoxicillin + Clavulanic Acid', 'amoxicillin clavulanic acid', 'Amoxicillin(500mg) + Clavulanic Acid(125mg)', '${mfg.name.replaceAll("'", "''")}', ${mfg.id}, 'Mankind Pharma', 1, 'oral', 'immediate_release', NULL, NULL, 'Strip of 10 Tablets', 'Strip', '10', 'tablets', 10, 1, 12, '3004', 'H', 'approved', 1, 'manual'),
      (990007, 990007, 901, 'Amoxycillin 500 Only', 'amoxycillin 500 only', 'Amoxycillin 500 Only', 'amoxycillin 500 only', 'Amoxicillin', 'amoxicillin', 'Amoxicillin(500mg)', '${mfg.name.replaceAll("'", "''")}', ${mfg.id}, 'Cipla', 1, 'oral', 'immediate_release', '500', 'mg', 'Strip of 10 Tablets', 'Strip', '10', 'tablets', 10, 1, 12, '3004', 'H', 'approved', 1, 'manual');

    INSERT INTO product_ingredients (product_id, ingredient_name, normalized_ingredient_name, strength_value, strength_unit, sort_order) VALUES
      (990001, 'Paracetamol', 'paracetamol', '650', 'mg', 0),
      (990002, 'Paracetamol', 'paracetamol', '650', 'mg', 0),
      (990003, 'Paracetamol', 'paracetamol', '650', 'mg', 0),
      (990004, 'Paracetamol', 'paracetamol', '650', 'mg', 0),
      (990005, 'Amoxicillin', 'amoxicillin', '500', 'mg', 0),
      (990005, 'Clavulanic Acid', 'clavulanic acid', '125', 'mg', 1),
      (990006, 'Amoxicillin', 'amoxicillin', '500', 'mg', 0),
      (990006, 'Clavulanic Acid', 'clavulanic acid', '125', 'mg', 1),
      (990007, 'Amoxicillin', 'amoxicillin', '500', 'mg', 0);

    INSERT INTO product_clinical_info (
      product_id, plain_description, approved_uses, how_it_works, directions_for_use,
      common_side_effects, important_warnings, storage_instructions, faqs_json,
      clinical_reviewer, reviewer_credentials, last_reviewed_at, review_status
    ) VALUES (
      990001,
      'Dolo 650 relieves mild to moderate fever and body pain.',
      'Fever reduction and mild pain relief.',
      'Inhibits prostaglandin synthesis in the central nervous system.',
      'Take after food with water as directed by a doctor.',
      'Mild nausea in sensitive individuals.',
      'Do not exceed 4000mg paracetamol in 24 hours; check for other paracetamol medicines.',
      'Store below 30C in a dry place.',
      '[{"question":"Can I take it with food?","answer":"Yes, taking after food reduces stomach discomfort."}]',
      'Dr. Meera Nair', 'M.Pharm Clinical Pharmacology', '2026-12-01T10:00:00Z', 'reviewed'
    );

    INSERT INTO pharmacy_inventory (
      vendor_id, branch_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise,
      quantity, reserved_quantity, gst_percent, quarantine_status, cold_chain_status, active
    ) VALUES
      (901, 901, 990001, 'B-9001', '2028-12-31', 2100, 3000, 3400, 80, 0, 5, 'available', 'not_applicable', 1),
      (901, 901, 990002, 'B-9002', '2028-12-31', 1800, 2600, 2800, 80, 0, 5, 'available', 'not_applicable', 1),
      (901, 901, 990003, 'B-9003', '2028-12-31', 1400, 1800, 2400, 80, 0, 5, 'available', 'not_applicable', 1),
      (901, 901, 990004, 'B-9004', '2028-12-31', 1500, 2200, 2500, 80, 0, 5, 'available', 'not_applicable', 1),
      (901, 901, 990005, 'B-9005', '2028-12-31', 15000, 22000, 25000, 40, 0, 12, 'available', 'not_applicable', 1),
      (901, 901, 990006, 'B-9006', '2028-12-31', 9000, 14000, 18000, 40, 0, 12, 'available', 'not_applicable', 1);
  `);
}

test("pure unit price, pack normalization, and ingredient signature math", () => {
  assert.equal(normalizePackUnits(15, "", "Strip of 10"), 15);
  assert.equal(normalizePackUnits(1, "", "Strip of 10 Tablets"), 10);
  assert.equal(computeUnitPricePaise(3000, 15), 200);
  assert.deepEqual(computePercentVsBaseline(200, 120), { percentVsBaseline: -40, savingsBadge: "40% cheaper" });
  assert.deepEqual(computePercentVsBaseline(200, 260), { percentVsBaseline: 30, savingsBadge: "30% costlier" });

  const ing = parseIngredientsFromComposition("Amoxicillin(500mg) + Clavulanic Acid(125mg)");
  assert.equal(ing.length, 2);
  assert.equal(
    buildExactIngredientSignature(ing),
    "amoxicillin::500::mg|clavulanic acid::125::mg",
  );
});

test("Scenario 1 & 2: exact brand ranking, composition search, suggestions, PIN availability, exact alternatives sorted by unit price, and clinical review status", async (t) => {
  const sqlite = buildMigratedDb();
  t.after(() => sqlite.close());
  seedCatalogScenario(sqlite);
  const d1 = new D1Adapter(sqlite);

  // 1. Exact brand match ranks first before prefix matches ("dolo 650" before "dolo 650 extra pack" and "dolo sr 650")
  const brandResults = await searchCatalogOffers(d1, { query: "dolo 650", pincode: "500081", searchMode: "brand", limit: 10 });
  assert.equal(brandResults[0].name, "Dolo 650");
  assert.equal(brandResults[0].unitPricePaise, 200);
  assert.equal(brandResults[0].pincodeAvailability?.serviceable, true);
  assert.equal(brandResults[0].pincodeAvailability?.estimatedEtaMinutes, 30);

  // Unmapped PIN reports serviceable=false cleanly without hiding clinical data
  const unmappedResults = await searchCatalogOffers(d1, { query: "dolo 650", pincode: "500099", searchMode: "all", limit: 10 });
  assert.equal(unmappedResults[0].pincodeAvailability?.serviceable, false);

  // 2. Composition search matches multi-ingredient salts cleanly (including seeded multi-ingredient products)
  const saltResults = await searchCatalogOffers(d1, { query: "clavulanic acid", pincode: "500081", searchMode: "composition", limit: 50 });
  assert.ok(saltResults.some((item) => item.id === 990005));
  assert.ok(saltResults.some((item) => item.id === 990006));

  // 3. Autocomplete suggestions
  const suggest = await suggestCatalogMedicines(d1, "dolo 650", "500081", 5);
  assert.equal(suggest.suggestions[0].matchType, "exact_brand");
  assert.equal(suggest.suggestions[0].unitPricePaise, 200);

  // 4. Verified Alternatives Engine (strict exact match on salt + strength + dosage form + route + release type)
  // Baseline Dolo 650 (9001): 200 paise/unit (3000/15).
  // Calpol 650 Generic (9003): 120 paise/unit (1800/15) -> 40% cheaper, rank 1!
  // Dolo 650 Extra Pack (9002): 260 paise/unit (2600/10) -> 30% costlier, rank 2!
  // Dolo SR 650 (9004): sustained_release != immediate_release -> MUST BE EXCLUDED!
  const detail = await getProductCatalogDetail(d1, 990001, "500081");
  assert.ok(detail);
  assert.equal(detail.clinicalInfo.reviewStatus, "reviewed");
  assert.equal(detail.clinicalInfo.needsClinicalReview, false);
  assert.equal(detail.clinicalInfo.clinicalReviewer, "Dr. Meera Nair");
  assert.equal(detail.policy.automaticSubstitution, false);
  assert.deepEqual(
    detail.alternatives.map((a) => ({ id: a.id, unitPricePaise: a.unitPricePaise, badge: a.savingsBadge })),
    [
      { id: 990003, unitPricePaise: 120, badge: "40% cheaper" },
      { id: 990002, unitPricePaise: 260, badge: "30% costlier" },
    ],
  );

  // Multi-ingredient exact match: Augmentin Duo 625 (990005) matches Moxikind CV 625 (990006), NOT Amoxycillin 500 Only (990007)
  const comboDetail = await getProductCatalogDetail(d1, 990005, "500081");
  assert.ok(comboDetail);
  assert.equal(comboDetail.clinicalInfo.reviewStatus, "needs_review");
  assert.equal(comboDetail.clinicalInfo.needsClinicalReview, true);
  assert.equal(comboDetail.alternatives.length, 1);
  assert.equal(comboDetail.alternatives[0].id, 990006);

  // When no equivalent product matches, empty state returns exact message
  const uniqueDetail = await getProductCatalogDetail(d1, 990007, "500081");
  assert.ok(uniqueDetail);
  assert.equal(uniqueDetail.alternatives.length, 0);
  assert.equal(uniqueDetail.emptyMessage, "No verified alternatives found.");
});

test("Prescription workflow supports camera capture, inline preview, pre-review replace, friendly status labels, and structured confirmed medicines", () => {
  const rxRoute = readFileSync("app/api/prescriptions/route.ts", "utf8");
  const rxUi = readFileSync("app/prescription-upload-client.tsx", "utf8");
  const rxStatus = readFileSync("app/prescription-status-client.tsx", "utf8");
  const docRoute = readFileSync("app/api/documents/route.ts", "utf8");

  assert.match(rxRoute, /status IN \('uploaded', 'clarification_required'\)/);
  assert.match(rxRoute, /Under Review/);
  assert.match(rxRoute, /Clearer Copy Required/);
  assert.match(rxRoute, /Reviewed/);
  assert.match(rxRoute, /attachPrescriptionItems/);

  assert.match(rxUi, /capture="environment"/);
  assert.match(rxUi, /Replace with clearer copy/);
  assert.match(rxStatus, /&replace=\$\{current\.id\}/);
  assert.match(rxUi, /get\("replace"\)/);
  assert.match(rxStatus, /Medicines confirmed by the pharmacist/);
  assert.match(docRoute, /"purchase_order_document"/);
});
