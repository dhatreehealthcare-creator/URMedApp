import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { canDownloadStoredDocument } from "../lib/document-access.ts";
import { nextDeliveryStatuses } from "../lib/order-workflow.ts";
import {
  appendPreviousDocumentId,
  applyPrescriptionDashboardFilters,
  computePrescriptionAgeMetrics,
  detectPrescriptionCapabilities,
  enrichPrescriptionRecords,
  getVerifiedPharmacistForProfile,
  parsePrescriptionDashboardFilters,
  parsePreviousDocumentIds,
  prepareD1RejectedPrescriptionOrderStatements,
  summarizePrescriptionQueue,
} from "../lib/prescription-management.ts";
import { detectStockLedgerCapabilities } from "../lib/stock-ledger.ts";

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
    this._queue = Promise.resolve();
  }
  prepare(sql) {
    return new D1Statement(this.sqlite, sql);
  }
  async batch(statements) {
    const task = async () => {
      const results = [];
      this.sqlite.exec("BEGIN IMMEDIATE");
      try {
        for (const stmt of statements) {
          results.push(await stmt.run());
        }
        this.sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        try {
          this.sqlite.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw error;
      }
    };
    const next = this._queue.then(task, task);
    this._queue = next.catch(() => {});
    return next;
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

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function seedGroup5Fixtures(sqlite) {
  const mfg = sqlite.prepare("SELECT id, name FROM manufacturers ORDER BY id LIMIT 1").get();
  const tokenMap = {
    cust1: "urmed_test_g5_customer_one_0001",
    cust2: "urmed_test_g5_customer_two_0002",
    rph1: "urmed_test_g5_pharmacist_b1_0003",
    rph2: "urmed_test_g5_pharmacist_b2_0004",
    ownerNoRph: "urmed_test_g5_owner_no_rph_0005",
    counterStaff: "urmed_test_g5_counter_staff_0006",
    vendorOther: "urmed_test_g5_other_vendor_0007",
  };

  sqlite.exec(`
    INSERT OR IGNORE INTO categories (id, name, status) VALUES (955, 'Cardiology', 'active');

    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (9501, 'test:g5-cust1', 'customer', 'Asha Rao', 'asha.g5@test.medby', '9000051001', 1, 1, 'active'),
      (9502, 'test:g5-cust2', 'customer', 'Vikram Sen', 'vikram.g5@test.medby', '9000051002', 1, 1, 'active'),
      (9503, 'test:g5-v1-owner', 'vendor', 'HealthFirst Owner', 'owner.g5@test.medby', '9000051003', 1, 1, 'active'),
      (9504, 'test:g5-v1-rph-b1', 'vendor', 'Dr. Kavya RPh', 'rph1.g5@test.medby', '9000051004', 1, 1, 'active'),
      (9505, 'test:g5-v1-rph-b2', 'vendor', 'Dr. Arjun RPh', 'rph2.g5@test.medby', '9000051005', 1, 1, 'active'),
      (9506, 'test:g5-v1-counter', 'vendor', 'Counter Clerk', 'counter.g5@test.medby', '9000051006', 1, 1, 'active'),
      (9507, 'test:g5-v2-owner', 'vendor', 'OtherCare RPh', 'v2.g5@test.medby', '9000051007', 1, 1, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, email, phone, address, licence_number, gst_number,
      registration_status, registration_submitted_at, approval_status, compliance_status, home_delivery
    ) VALUES
      (951, 9503, 'HealthFirst Pharmacy', 'HealthFirst Owner', 'owner.g5@test.medby', '9000051003', 'Road 12, Hyderabad', 'DL-G5-001',
       '36AAACG5001A1Z5', 'submitted', CURRENT_TIMESTAMP, 'approved', 'verified', 1),
      (952, 9507, 'OtherCare Pharmacy', 'OtherCare RPh', 'v2.g5@test.medby', '9000051007', 'Jubilee Hills', 'DL-G5-002',
       '36AAACG5002A1Z5', 'submitted', CURRENT_TIMESTAMP, 'approved', 'verified', 1);

    INSERT INTO vendor_branches (id, vendor_id, name, branch_code, address, is_default, status, pincode, service_enabled, pickup_enabled)
    VALUES
      (9511, 951, 'Banjara Hills Branch', 'BH01', 'Road 12, Banjara Hills', 1, 'active', '500034', 1, 1),
      (9512, 951, 'Madhapur Branch', 'MP02', 'Ayyappa Society, Madhapur', 0, 'active', '500081', 1, 1),
      (9521, 952, 'OtherCare Main', 'OC01', 'Jubilee Hills', 1, 'active', '500033', 1, 1);

    INSERT INTO vendor_staff (vendor_id, branch_id, profile_id, staff_role, status)
    VALUES
      (951, 9511, 9504, 'pharmacist', 'active'),
      (951, 9512, 9505, 'pharmacist', 'active'),
      (951, 9511, 9506, 'counter_staff', 'active');

    INSERT INTO pharmacists (id, vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES
      (9510, 951, 9504, 'Dr. Kavya RPh', 'TS Pharmacy Council', 'RPH-TS-9510', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1),
      (9511, 951, 9505, 'Dr. Arjun RPh', 'TS Pharmacy Council', 'RPH-TS-9511', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1),
      (9520, 952, 9507, 'OtherCare RPh', 'TS Pharmacy Council', 'RPH-TS-9520', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1);

    INSERT OR IGNORE INTO dosage_forms (id, code, slug, name, status, sort_order)
    VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 10);

    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name,
      generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id, marketer,
      dosage_form_id, route_of_administration, release_type, is_extended_release,
      prescription_required, drug_schedule, packaging, pack_description, units_per_pack,
      reference_mrp_paise, reference_sale_price_paise, governance_status, active, source
    ) VALUES (
      995101, 995101, 955, 'CardioG5 40mg Tablet', 'cardiog5 40mg tablet', 'CardioG5 40mg', 'cardiog5 40mg',
      'Atorvastatin', 'atorvastatin', 'Atorvastatin 40mg', '${String(mfg.name).replaceAll("'", "''")}', ${mfg.id}, 'HeartCare Pharma',
      1, 'oral', 'immediate_release', 0, 1, 'H', 'Strip of 10 Tablets', 'Strip of 10 Tablets', 10,
      12000, 10000, 'approved', 1, 'manual'
    );

    INSERT INTO pharmacy_inventory (
      id, vendor_id, branch_id, product_id, batch_number, expiry_date, quantity, reserved_quantity,
      free_quantity, reserved_free_quantity, mrp_paise, sale_price_paise, purchase_price_paise, gst_percent,
      quarantine_status, cold_chain_status, active
    ) VALUES (
      995101, 951, 9511, 995101, 'G5B-01', date('now', '+300 days'), 20, 0, 0, 0, 12000, 10000, 7500, 12,
      'available', 'not_applicable', 1
    );
  `);

  const accounts = [
    [9501, "test:g5-cust1", "asha.g5@test.medby", "9000051001", "customer", tokenMap.cust1],
    [9502, "test:g5-cust2", "vikram.g5@test.medby", "9000051002", "customer", tokenMap.cust2],
    [9503, "test:g5-v1-owner", "owner.g5@test.medby", "9000051003", "vendor", tokenMap.ownerNoRph],
    [9504, "test:g5-v1-rph-b1", "rph1.g5@test.medby", "9000051004", "vendor", tokenMap.rph1],
    [9505, "test:g5-v1-rph-b2", "rph2.g5@test.medby", "9000051005", "vendor", tokenMap.rph2],
    [9506, "test:g5-v1-counter", "counter.g5@test.medby", "9000051006", "vendor", tokenMap.counterStaff],
    [9507, "test:g5-v2-owner", "v2.g5@test.medby", "9000051007", "vendor", tokenMap.vendorOther],
  ];
  for (const [profileId, , email, phone, , token] of accounts) {
    const accRes = sqlite
      .prepare(
        `INSERT INTO test_accounts (profile_id, email, phone, email_confirmed, phone_confirmed, password_sha256, active)
         VALUES (?, ?, ?, 1, 1, ?, 1)`,
      )
      .run(profileId, email, phone, sha256Hex("test-password"));
    sqlite
      .prepare(
        `INSERT INTO test_sessions (test_account_id, token_hash, expires_at)
         VALUES (?, ?, datetime('now', '+1 day'))`,
      )
      .run(accRes.lastInsertRowid, sha256Hex(token));
  }

  return tokenMap;
}

test("Group 5 migration schema & trigger allow uploaded -> under_review -> single decision", async () => {
  const sqlite = buildMigratedDb();
  const d1 = new D1Adapter(sqlite);
  seedGroup5Fixtures(sqlite);

  const caps = await detectPrescriptionCapabilities(d1);
  assert.equal(caps.hasBranchId, true);
  assert.equal(caps.hasAssignedPharmacistId, true);
  assert.equal(caps.hasReviewStartedAt, true);
  assert.equal(caps.hasReplacementHistory, true);
  assert.equal(caps.hasOrderBranchId, true);

  sqlite.exec(`
    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
    VALUES (95001, 9501, 951, 'prescription', 'rx/g5-1.png', 'rx1.png', 'image/png', 1024, 'abc', 'content_validated', 'active');

    INSERT INTO prescriptions (id, prescription_number, customer_profile_id, vendor_id, branch_id, document_id, patient_name, patient_address, prescriber_name, prescribed_on, status)
    VALUES (95001, 'RX-G5-001', 9501, 951, 9511, 95001, 'Asha Rao', 'Hyderabad', 'Dr. Nair', date('now'), 'uploaded');
  `);

  // Transition uploaded -> under_review by Branch 1 pharmacist, then record decision
  sqlite.exec(`
    UPDATE prescriptions SET status = 'under_review', assigned_pharmacist_id = 9510, review_started_at = CURRENT_TIMESTAMP WHERE id = 95001;
    INSERT INTO prescription_reviews (prescription_id, pharmacist_id, decision, notes) VALUES (95001, 9510, 'approved', 'Verified under review');
    UPDATE prescriptions SET status = 'approved', reviewed_at = CURRENT_TIMESTAMP WHERE id = 95001;
  `);

  // Duplicate review insert after approval must be blocked by prescription_review_single_decision trigger!
  assert.throws(() => {
    sqlite.exec(`INSERT INTO prescription_reviews (prescription_id, pharmacist_id, decision, notes) VALUES (95001, 9510, 'rejected', 'Duplicate click');`);
  }, /prescription_already_reviewed/);
});

test("Group 5 helpers compute queue summary, ageing indicators, filters & document replacement chain cleanly", () => {
  const filters = parsePrescriptionDashboardFilters(
    new URLSearchParams("status=under_review&branchId=9511&q=Asha&orderNumber=ORD-1&from=2026-12-01&to=2026-12-31"),
  );
  assert.equal(filters.status, "under_review");
  assert.equal(filters.branchId, 9511);
  assert.equal(filters.query, "Asha");
  assert.equal(filters.orderNumber, "ORD-1");
  assert.equal(filters.fromDate, "2026-12-01");
  assert.equal(filters.toDate, "2026-12-31");

  // Invalid date is cleanly ignored instead of throwing or breaking SQL
  assert.equal(parsePrescriptionDashboardFilters(new URLSearchParams("from=not-a-date")).fromDate, "");

  const ageOverdue = computePrescriptionAgeMetrics({
    createdAt: "2026-12-04 09:00:00",
    status: "uploaded",
    nowMs: Date.parse("2026-12-06T15:00:00Z"),
  });
  assert.equal(ageOverdue.ageingTier, "overdue");
  assert.ok(ageOverdue.ageHours >= 54);
  assert.match(ageOverdue.ageLabel, /^Waiting 2d/);

  const ageClosed = computePrescriptionAgeMetrics({
    createdAt: "2026-12-04 09:00:00",
    status: "approved",
    nowMs: Date.parse("2026-12-06T15:00:00Z"),
  });
  assert.equal(ageClosed.ageingTier, "none");
  assert.equal(ageClosed.ageLabel, "");

  const chain = appendPreviousDocumentId("[101]", 205);
  assert.deepEqual(chain, [101, 205]);
  assert.deepEqual(parsePreviousDocumentIds("[101,205]"), [101, 205]);

  const sampleRows = [
    { id: 1, prescriptionNumber: "RX-1", status: "uploaded", branchId: 9511, patientName: "Asha", orderNumbers: "ORD-10", createdAt: "2026-12-06 10:00:00" },
    { id: 2, prescriptionNumber: "RX-2", status: "under_review", branchId: 9511, patientName: "Asha", orderNumbers: "ORD-1", createdAt: "2026-12-05 10:00:00" },
    { id: 3, prescriptionNumber: "RX-3", status: "clarification_required", branchId: 9512, patientName: "Ravi", orderNumbers: "", createdAt: "2026-12-05 10:00:00" },
    { id: 4, prescriptionNumber: "RX-4", status: "approved", branchId: 9511, patientName: "Meena", orderNumbers: "", createdAt: "2026-12-05 10:00:00" },
    { id: 5, prescriptionNumber: "RX-5", status: "rejected", branchId: 9511, patientName: "Kiran", orderNumbers: "", createdAt: "2026-12-05 10:00:00" },
    { id: 6, prescriptionNumber: "RX-6", status: "cancelled", branchId: 9511, patientName: "Withdrawn", orderNumbers: "", createdAt: "2026-12-05 10:00:00" },
  ];
  const summary = summarizePrescriptionQueue(sampleRows);
  assert.deepEqual(summary, {
    total: 5,
    uploaded: 1,
    under_review: 1,
    clarification_required: 1,
    approved: 1,
    rejected: 1,
    actionable: 3,
  });
  const filtered = applyPrescriptionDashboardFilters(sampleRows, filters);
  assert.deepEqual(filtered.map((r) => r.id), [2]);
});

test("Group 5 security: cross-customer, cross-vendor & branch-scoped document access and pharmacist verification guard", async () => {
  const sqlite = buildMigratedDb();
  const d1 = new D1Adapter(sqlite);
  const tokens = seedGroup5Fixtures(sqlite);

  sqlite.exec(`
    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
    VALUES
      (95010, 9501, 951, 'prescription', 'rx/b1-doc.png', 'b1.png', 'image/png', 512, 'hash1', 'content_validated', 'active'),
      (95011, 9501, 951, 'prescription', 'rx/b2-doc.png', 'b2.png', 'image/png', 512, 'hash2', 'content_validated', 'active'),
      (95012, 9501, 951, 'prescription', 'rx/replaced-doc.png', 'old.png', 'image/png', 512, 'hash0', 'content_validated', 'replaced');

    INSERT INTO prescriptions (id, prescription_number, customer_profile_id, vendor_id, branch_id, document_id, patient_name, patient_address, prescriber_name, prescribed_on, status)
    VALUES
      (95010, 'RX-B1-1', 9501, 951, 9511, 95010, 'Asha Rao', 'Hyderabad', 'Dr. Rao', date('now'), 'uploaded'),
      (95011, 'RX-B2-1', 9501, 951, 9512, 95011, 'Asha Rao', 'Hyderabad', 'Dr. Rao', date('now'), 'uploaded');
  `);

  // Pharmacist check: vendor owner WITHOUT pharmacist registration & counter staff are NOT verified pharmacists; rph1 IS
  assert.equal(await getVerifiedPharmacistForProfile(d1, 951, 9503), null);
  assert.equal(await getVerifiedPharmacistForProfile(d1, 951, 9506), null);
  const verifiedRph = await getVerifiedPharmacistForProfile(d1, 951, 9504);
  assert.equal(verifiedRph?.id, 9510);

  // Expired pharmacist cannot be verified
  sqlite.exec(`UPDATE pharmacists SET valid_until = date('now', '-1 day') WHERE id = 9511`);
  assert.equal(await getVerifiedPharmacistForProfile(d1, 951, 9505), null);
  sqlite.exec(`UPDATE pharmacists SET valid_until = date('now', '+1 year') WHERE id = 9511`);

  const prevD1 = globalThis.__URMED_D1__;
  const prevRuntime = globalThis.__URMED_RUNTIME__;
  globalThis.__URMED_D1__ = d1;
  globalThis.__URMED_RUNTIME__ = {
    APP_STAGE: "integration",
    INTEGRATION_TEST_AUTH_SECRET: "medby-group5-unit-test-secret-0123456789abcdef",
    URMED_USE_POSTGRES: "0",
  };
  try {
    const docB1 = { id: 95010, ownerProfileId: 9501, vendorId: 951, purpose: "prescription" };
    const docB2 = { id: 95011, ownerProfileId: 9501, vendorId: 951, purpose: "prescription" };

    // Owning customer can view own doc; Customer 2 is denied
    assert.equal(
      await canDownloadStoredDocument({
        request: new Request("https://local.test/api/documents/95010", { headers: { authorization: `Bearer ${tokens.cust1}` } }),
        profile: { id: 9501, role: "customer" },
        document: docB1,
        database: d1,
      }),
      true,
    );
    assert.equal(
      await canDownloadStoredDocument({
        request: new Request("https://local.test/api/documents/95010", { headers: { authorization: `Bearer ${tokens.cust2}` } }),
        profile: { id: 9502, role: "customer" },
        document: docB1,
        database: d1,
      }),
      false,
    );

    // Branch 1 pharmacist can view Branch 1 doc, DENIED Branch 2 doc!
    assert.equal(
      await canDownloadStoredDocument({
        request: new Request("https://local.test/api/documents/95010", { headers: { authorization: `Bearer ${tokens.rph1}` } }),
        profile: { id: 9504, role: "vendor" },
        document: docB1,
        database: d1,
      }),
      true,
    );
    assert.equal(
      await canDownloadStoredDocument({
        request: new Request("https://local.test/api/documents/95011", { headers: { authorization: `Bearer ${tokens.rph1}` } }),
        profile: { id: 9504, role: "vendor" },
        document: docB2,
        database: d1,
      }),
      false,
    );

    // Unrelated Vendor 2 denied
    assert.equal(
      await canDownloadStoredDocument({
        request: new Request("https://local.test/api/documents/95010", { headers: { authorization: `Bearer ${tokens.vendorOther}` } }),
        profile: { id: 9507, role: "vendor" },
        document: docB1,
        database: d1,
      }),
      false,
    );
  } finally {
    globalThis.__URMED_D1__ = prevD1;
    globalThis.__URMED_RUNTIME__ = prevRuntime;
  }
});

test("Group 5 order hold enforcement & D1 rejection releases online reservations and restores committed COD stock with 3-axis ledger", async () => {
  const sqlite = buildMigratedDb();
  const d1 = new D1Adapter(sqlite);
  seedGroup5Fixtures(sqlite);

  // Check workflow hold enforcement: pending_review & clarification_required allow cancellation ONLY, never confirmed/packed; OTC unaffected!
  assert.deepEqual(
    nextDeliveryStatuses({
      role: "vendor",
      deliveryMethod: "pickup",
      deliveryStatus: "pharmacist_review",
      orderStatus: "awaiting_prescription_review",
      prescriptionStatus: "pending_review",
      paymentMethod: "cod",
      paymentStatus: "cod_due",
    }),
    ["cancelled"],
  );
  assert.deepEqual(
    nextDeliveryStatuses({
      role: "vendor",
      deliveryMethod: "pickup",
      deliveryStatus: "pharmacist_review",
      orderStatus: "awaiting_prescription_review",
      prescriptionStatus: "clarification_required",
      paymentMethod: "online",
      paymentStatus: "pending",
    }),
    ["cancelled"],
  );
  assert.deepEqual(
    nextDeliveryStatuses({
      role: "vendor",
      deliveryMethod: "pickup",
      deliveryStatus: "awaiting_confirmation",
      orderStatus: "placed",
      prescriptionStatus: "not_required",
      paymentMethod: "cod",
      paymentStatus: "cod_due",
    }),
    ["confirmed", "cancelled"],
  );

  sqlite.exec(`
    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
    VALUES (95020, 9501, 951, 'prescription', 'rx/g5-reject.png', 'reject.png', 'image/png', 512, 'hashr', 'content_validated', 'active');

    INSERT INTO prescriptions (id, prescription_number, customer_profile_id, vendor_id, branch_id, document_id, patient_name, patient_address, prescriber_name, prescribed_on, status)
    VALUES (95020, 'RX-G5-REJ', 9501, 951, 9511, 95020, 'Asha Rao', 'Hyderabad', 'Dr. Rao', date('now'), 'under_review');

    -- One reserved online order (trigger automatically sets reserved_quantity = 2 -> physical=20, reserved=2, available=18)
    INSERT INTO orders (
      id, order_number, customer_profile_id, vendor_id, branch_id, prescription_id,
      subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status,
      prescription_status, place_of_supply_state_code, customer_name, customer_phone,
      delivery_address, latitude, longitude, inventory_status, reservation_expires_at
    ) VALUES (
      95201, 'ORD-G5-RES', 9501, 951, 9511, 95020,
      17857, 2143, 0, 20000,
      'online', 'pending', 'pickup', 'awaiting_prescription_review', 'pharmacist_review',
      'pending_review', '36', 'Asha Rao', '9000051001',
      'Road 12, Hyderabad', 17.42, 78.44, 'reserved', '2099-12-31T23:59:59.000Z'
    );

    INSERT INTO order_items (
      id, order_id, inventory_id, product_id, product_name, batch_number, quantity, paid_quantity, free_quantity,
      unit_price_paise, gst_percent, hsn_code, expiry_date, taxable_paise, cgst_paise, sgst_paise, igst_paise,
      unit_cost_paise, cost_paise, line_total_paise
    ) VALUES (
      95201, 95201, 995101, 995101, 'CardioG5 40mg Tablet', 'G5B-01', 2, 2, 0,
      10000, 12, '30049099', date('now', '+300 days'), 17857, 1071, 1072, 0,
      7500, 15000, 20000
    );

    INSERT INTO inventory_reservations (id, order_id, order_item_id, vendor_id, inventory_id, quantity, paid_quantity, free_quantity, status, expires_at)
    VALUES (95201, 95201, 95201, 951, 995101, 2, 2, 0, 'active', '2099-12-31T23:59:59.000Z');
  `);

  const ledgerCaps = await detectStockLedgerCapabilities(d1);
  const { statements, affectedOrderIds } = await prepareD1RejectedPrescriptionOrderStatements(d1, {
    prescriptionId: 95020,
    pharmacistProfileId: 9504,
    reason: "Expired prescription beyond 6 months",
    ledgerCaps,
  });
  assert.deepEqual(affectedOrderIds, [95201]);
  await d1.batch(statements);

  const invAfter = sqlite.prepare("SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = 995101").get();
  assert.equal(invAfter.quantity, 20);
  assert.equal(invAfter.reserved_quantity, 0);

  const orderAfter = sqlite.prepare("SELECT prescription_status, order_status, delivery_status, inventory_status FROM orders WHERE id = 95201").get();
  assert.deepEqual({ ...orderAfter }, {
    prescription_status: "rejected",
    order_status: "cancelled",
    delivery_status: "cancelled",
    inventory_status: "released",
  });

  const ledgerAfter = sqlite
    .prepare("SELECT movement_type, physical_before, physical_after, reserved_before, reserved_after, available_before, available_after FROM stock_ledger WHERE reference_type = 'order' AND reference_id = 95201")
    .get();
  assert.deepEqual({ ...ledgerAfter }, {
    movement_type: "order_release",
    physical_before: 20,
    physical_after: 20,
    reserved_before: 2,
    reserved_after: 0,
    available_before: 18,
    available_after: 20,
  });

  // Enrichment attaches reviewHistory, linkedOrders, and deterministic ageing metadata
  sqlite.exec(`
    INSERT INTO prescription_reviews (prescription_id, pharmacist_id, decision, notes)
    VALUES (95020, 9510, 'clarification_required', 'Date unclear');
  `);
  const enriched = await enrichPrescriptionRecords(d1, [
    {
      id: 95020,
      prescriptionNumber: "RX-G5-REJ",
      status: "clarification_required",
      branchId: 9511,
      branchName: "Banjara Hills Branch",
      createdAt: "2026-12-06 08:00:00",
      previousDocumentIdsJson: "[95009]",
      replacedCount: 1,
    },
  ]);
  assert.equal(enriched[0].reviewHistory.length, 1);
  assert.equal(enriched[0].reviewHistory[0].pharmacistRegNumber, "RPH-TS-9510");
  assert.equal(enriched[0].linkedOrders.length, 1);
  assert.equal(enriched[0].linkedOrders[0].orderNumber, "ORD-G5-RES");
  assert.deepEqual(enriched[0].previousDocumentIds, [95009]);
  assert.ok(enriched[0].auditTimeline.length >= 2);
});

test("Group 5 UI & API contracts expose Pharmacist Review Dashboard, audit timeline & safe download headers", () => {
  const dashboard = readFileSync("app/vendor-prescription-dashboard.tsx", "utf8");
  const portal = readFileSync("app/requirements-portal.tsx", "utf8");
  const rxUpload = readFileSync("app/prescription-upload-client.tsx", "utf8");
  const rxStatus = readFileSync("app/prescription-status-client.tsx", "utf8");
  const docGet = readFileSync("app/api/documents/[id]/route.ts", "utf8");

  assert.match(portal, /VendorPrescriptionDashboard/);
  assert.match(portal, /"prescriptions"/);
  assert.match(dashboard, /Prescription Review Dashboard/);
  assert.match(dashboard, /Start Review/);
  assert.match(dashboard, /Approve \(Reviewed\)/);
  assert.match(dashboard, /Clearer Copy Required/);
  assert.match(dashboard, /Reject & Cancel Hold/);
  assert.match(dashboard, /Audit & clinical review history/);
  assert.match(rxUpload, /method: "DELETE"/);
  assert.match(rxStatus, /history/i);
  assert.match(docGet, /Cache-Control": "private, no-store"/);
  assert.match(docGet, /X-Content-Type-Options": "nosniff"/);
  assert.match(docGet, /Content-Security-Policy": "default-src 'none'; sandbox"/);
});
