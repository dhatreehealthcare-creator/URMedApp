import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { getProductCatalogDetail, searchCatalogPaginated } from "../lib/customer-catalog.ts";
import { evaluateMedicineEquivalence } from "../lib/medicine-matching.ts";
import { completeOfflineSale } from "../lib/offline-pos.ts";
import { nextDeliveryStatuses } from "../lib/order-workflow.ts";
import { prepareD1RejectedPrescriptionOrderStatements } from "../lib/prescription-management.ts";
import { receivePurchaseOrder, transitionPurchaseOrder } from "../lib/purchase-lifecycle.ts";
import { enrichOcrWithCatalogAndSupplierMatches, parsePurchaseOrderText } from "../lib/purchase-ocr.ts";
import { processVendorSalesReturn } from "../lib/sales-returns.ts";
import { detectStockLedgerCapabilities } from "../lib/stock-ledger.ts";
import { completeSupplierReturn } from "../lib/supplier-returns.ts";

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
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      for (const stmt of statements) {
        out.push(await stmt.run());
      }
      this.sqlite.exec("COMMIT");
      return out;
    } catch (error) {
      try {
        this.sqlite.exec("ROLLBACK");
      } catch {
        // ignore rollback failure
      }
      throw error;
    }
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

test("Group 6 E2E: Catalogue -> OCR/PO Receipt -> POS & Return -> Supplier Return -> Rx Reject Stock Release", async () => {
  const sqlite = buildMigratedDb();
  const d1 = new D1Adapter(sqlite);
  const mfg = sqlite.prepare("SELECT id, name FROM manufacturers ORDER BY id LIMIT 1").get();
  const safeMfg = String(mfg.name).replaceAll("'", "''");

  sqlite.exec(`
    INSERT OR IGNORE INTO categories (id, name, status) VALUES (960, 'Diabetes Care', 'active');
    INSERT OR IGNORE INTO dosage_forms (id, code, slug, name, status, sort_order)
    VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 10);

    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
    VALUES
      (9601, 'test:g6-vendor', 'vendor', 'G6 Apex Pharmacy', 'g6v@test.medby', '9000061001', 1, 1, 'active'),
      (9602, 'test:g6-cust', 'customer', 'G6 Customer', 'g6c@test.medby', '9000061002', 1, 1, 'active'),
      (9603, 'test:g6-admin', 'admin', 'G6 Admin', 'g6a@test.medby', '9000061003', 1, 1, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, email, phone, address, licence_number, gst_number,
      registration_status, registration_submitted_at, approval_status, compliance_status, home_delivery
    ) VALUES (
      961, 9601, 'G6 Apex Pharmacy', 'G6 Apex Owner', 'g6v@test.medby', '9000061001', 'Madhapur, Hyderabad',
      'DL-G6-001', '36AAACG6001A1Z5', 'submitted', CURRENT_TIMESTAMP, 'approved', 'verified', 1
    );

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority, valid_from, valid_until, verification_status)
    VALUES (961, 'DL-G6-001', '20B', 'retail', 'TS Drug Control', date('now', '-1 year'), date('now', '+2 years'), 'verified');

    INSERT INTO pharmacists (id, vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES (9610, 961, 9601, 'Dr. G6 Pharmacist', 'TS Pharmacy Council', 'RPH-G6-10', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1);

    INSERT INTO vendor_branches (id, vendor_id, name, branch_code, address, is_default, status, pincode, service_enabled, pickup_enabled)
    VALUES (9611, 961, 'G6 Madhapur Hub', 'MH01', 'Madhapur Main', 1, 'active', '500081', 1, 1);

    INSERT INTO vendor_branch_pincodes (vendor_id, branch_id, pincode, delivery_enabled, pickup_enabled, estimated_eta_minutes, active)
    VALUES (961, 9611, '500081', 1, 1, 20, 1);

    INSERT INTO vendor_public_locations (vendor_id, label, address, latitude, longitude, pickup_enabled, service_enabled, service_radius_km, publication_status)
    VALUES (961, 'G6 Madhapur Counter', 'Madhapur', '17.448000', '78.391000', 1, 1, 10, 'published');

    INSERT INTO suppliers (id, vendor_id, business_name, contact_name, phone, address, gst_number, status)
    VALUES (961, 961, 'G6 MedSupply Distributors', 'Suresh Kumar', '9000061099', 'Balanagar, Hyderabad', '36AAACS6001A1Z5', 'active');

    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name,
      generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id, marketer,
      dosage_form_id, route_of_administration, release_type, is_extended_release,
      prescription_required, drug_schedule, packaging, pack_description, units_per_pack,
      reference_mrp_paise, reference_sale_price_paise, governance_status, active, source
    ) VALUES
      (996101, 996101, 960, 'G6 GlycoXR 500 Tablet', 'g6 glycoxr 500 tablet', 'G6 GlycoXR 500', 'g6 glycoxr 500',
       'Metformin 500 mg XR', 'metformin 500 mg xr', 'Metformin Hydrochloride (500mg)', '${safeMfg}', ${mfg.id}, 'Apex Pharma',
       1, 'oral', 'extended_release', 1, 0, 'OTC', 'Strip of 10 Tablets', 'Strip of 10 Tablets', 10, 8000, 7200, 'approved', 1, 'manual'),
      (996102, 996102, 960, 'G6 MetAltXR 500 Tablet', 'g6 metaltxr 500 tablet', 'G6 MetAltXR 500', 'g6 metaltxr 500',
       'Metformin 500 mg XR', 'metformin 500 mg xr', 'Metformin Hydrochloride (500mg)', '${safeMfg}', ${mfg.id}, 'Beta Pharma',
       1, 'oral', 'extended_release', 1, 0, 'OTC', 'Strip of 10 Tablets', 'Strip of 10 Tablets', 10, 6500, 6000, 'approved', 1, 'manual'),
      (996103, 996103, 960, 'G6 MetIR 500 Tablet', 'g6 metir 500 tablet', 'G6 MetIR 500', 'g6 metir 500',
       'Metformin 500 mg IR', 'metformin 500 mg ir', 'Metformin Hydrochloride (500mg)', '${safeMfg}', ${mfg.id}, 'Beta Pharma',
       1, 'oral', 'immediate_release', 0, 1, 'H', 'Strip of 10 Tablets', 'Strip of 10 Tablets', 10, 4000, 3500, 'approved', 1, 'manual');

    INSERT INTO product_ingredients (product_id, ingredient_name, normalized_ingredient_name, strength_value, strength_unit, sort_order)
    VALUES
      (996101, 'Metformin Hydrochloride', 'metformin hydrochloride', '500', 'mg', 0),
      (996102, 'Metformin Hydrochloride', 'metformin hydrochloride', '500', 'mg', 0),
      (996103, 'Metformin Hydrochloride', 'metformin hydrochloride', '500', 'mg', 0);

    INSERT INTO product_alternates (product_id, alternate_product_id, submitted_vendor_id, created_by_profile_id, governance_status)
    VALUES (996101, 996102, 961, 9601, 'pending');
    UPDATE product_alternates
    SET governance_status = 'approved',
      reviewed_by_profile_id = 9603,
      review_reason = 'Verified identical Metformin 500mg XR tablet',
      verification_status = 'clinical_verified',
      alternate_source = 'admin_governance',
      active = 1,
      reviewed_at = CURRENT_TIMESTAMP
    WHERE product_id = 996101 AND alternate_product_id = 996102;
  `);

  // 1. Catalogue Search & Deterministic Matching
  const searchRes = await searchCatalogPaginated(d1, { query: "G6 GlycoXR", searchMode: "brand", pincode: "500081" });
  assert.equal(searchRes.items[0]?.id, 996101);
  const detail = await getProductCatalogDetail(d1, 996101, "500081");
  assert.equal(detail.alternatives.length, 1);
  assert.equal(detail.alternatives[0].id, 996102);

  const irVsXr = evaluateMedicineEquivalence(
    {
      productId: 996101,
      name: "G6 GlycoXR 500 Tablet",
      dosageFormId: 1,
      dosageFormName: "Tablet",
      routeOfAdministration: "oral",
      releaseType: "extended_release",
      isExtendedRelease: true,
      ingredients: [{ ingredientName: "Metformin Hydrochloride", strengthValue: "500", strengthUnit: "mg", sortOrder: 0 }],
    },
    {
      productId: 996103,
      name: "G6 MetIR 500 Tablet",
      dosageFormId: 1,
      dosageFormName: "Tablet",
      routeOfAdministration: "oral",
      releaseType: "immediate_release",
      isExtendedRelease: false,
      ingredients: [{ ingredientName: "Metformin Hydrochloride", strengthValue: "500", strengthUnit: "mg", sortOrder: 0 }],
    },
  );
  assert.equal(irVsXr.classification, "similar_non_equivalent");

  // 2. PO Upload OCR -> Draft -> Submit -> Approve -> Partial (6) + Final (4) Receipt -> 10 units in inventory
  const ocrParsed = parsePurchaseOrderText("Invoice INV-G6-100\nG6 MedSupply Distributors\nG6 GlycoXR 500 Tablet Batch G6B-10 Exp 2028-12 Qty 10 Rate 55.00");
  const ocrEnriched = await enrichOcrWithCatalogAndSupplierMatches(d1, 961, ocrParsed);
  assert.ok(ocrEnriched.lines.length >= 1);

  sqlite.exec(`
    INSERT INTO purchase_orders (
      id, purchase_number, vendor_id, branch_id, supplier_id, invoice_number, invoice_date,
      place_of_supply_state_code, supply_type, document_type, intake_stage,
      status, subtotal_paise, cgst_paise, sgst_paise, tax_paise, total_paise, created_by_profile_id
    ) VALUES (
      9601, 'PO-G6-001', 961, 9611, 961, 'INV-G6-001', '2026-12-06',
      '36', 'intrastate', 'purchase_order', 'draft',
      'draft', 55000, 3300, 3300, 6600, 61600, 9601
    );
    INSERT INTO purchase_order_items (
      id, purchase_order_id, product_id, batch_number, expiry_date,
      quantity, free_quantity, ordered_pack_count, units_per_pack,
      purchase_price_paise, sale_price_paise, mrp_paise, gst_percent,
      taxable_paise, cgst_paise, sgst_paise, tax_paise, line_total_paise
    ) VALUES (
      9601, 9601, 996101, 'G6B-TMP', '2028-12-31',
      10, 0, 1, 10, 5500, 7200, 8000, 12,
      55000, 3300, 3300, 6600, 61600
    );
  `);

  await transitionPurchaseOrder({ db: d1, vendorId: 961, purchaseOrderId: 9601, actorProfileId: 9601, action: "submit" });
  await transitionPurchaseOrder({ db: d1, vendorId: 961, purchaseOrderId: 9601, actorProfileId: 9601, action: "approve" });

  // Partial receipt of 6 units with pre-receipt batch override -> G6B-FINAL
  await receivePurchaseOrder({
    db: d1,
    vendorId: 961,
    purchaseOrderId: 9601,
    actorProfileId: 9601,
    receivedOn: "2026-12-06",
    invoiceNumber: "INV-G6-PART-1",
    invoiceDate: "2026-12-06",
    idempotencyKey: "g6-rcv-part-1",
    items: [{ purchaseOrderItemId: 9601, quantity: 6, batchNumber: "G6B-FINAL", expiryDate: "2029-06-30" }],
  });
  await receivePurchaseOrder({
    db: d1,
    vendorId: 961,
    purchaseOrderId: 9601,
    actorProfileId: 9601,
    receivedOn: "2026-12-06",
    invoiceNumber: "INV-G6-PART-2",
    invoiceDate: "2026-12-06",
    idempotencyKey: "g6-rcv-part-2",
    items: [{ purchaseOrderItemId: 9601, quantity: 4 }],
  });

  const invRow = sqlite.prepare("SELECT id, quantity, reserved_quantity, batch_number FROM pharmacy_inventory WHERE vendor_id = 961 AND branch_id = 9611 AND product_id = 996101").get();
  assert.equal(invRow.quantity, 10);
  assert.equal(invRow.reserved_quantity, 0);
  assert.equal(invRow.batch_number, "G6B-FINAL");

  // 3. POS Sale (2 units -> 8 left) + Saleable Customer Return (1 unit -> 9) + Supplier Return (2 units -> 7)
  const posRes = await completeOfflineSale({
    database: d1,
    vendorId: 961,
    branchId: 9611,
    actorProfileId: 9601,
    body: {
      idempotencyKey: "g6-pos-sale-001",
      paymentMode: "cash",
      placeOfSupplyStateCode: "36",
      customerName: "Walk-in Patient",
      items: [{ productId: 996101, quantity: 2 }],
    },
  });
  const posSaleId = posRes.saleId ?? posRes.receipt?.id ?? sqlite.prepare("SELECT MAX(id) AS id FROM offline_sales").get().id;
  assert.ok(posSaleId > 0);
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(invRow.id).quantity, 8);

  await processVendorSalesReturn({
    db: d1,
    vendorId: 961,
    branchId: 9611,
    actorProfileId: 9601,
    sourceType: "offline",
    sourceId: posSaleId,
    inventoryId: invRow.id,
    quantity: 1,
    condition: "sealed",
    reason: "Sealed unopened strip returned",
    idempotencyKey: "g6-sale-ret-001",
  });
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(invRow.id).quantity, 9);

  await completeSupplierReturn({
    db: d1,
    vendorId: 961,
    branchId: 9611,
    actorProfileId: 9601,
    purchaseOrderItemId: 9601,
    quantity: 2,
    reason: "Excess inventory return",
    idempotencyKey: "g6-sup-ret-001",
  });
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(invRow.id).quantity, 7);

  // 4. Online Rx Order Hold vs Rejection Stock Release
  assert.deepEqual(
    nextDeliveryStatuses({
      role: "vendor",
      deliveryMethod: "pickup",
      deliveryStatus: "pharmacist_review",
      orderStatus: "awaiting_prescription_review",
      prescriptionStatus: "pending_review",
      paymentMethod: "online",
      paymentStatus: "pending",
    }),
    ["cancelled"],
  );

  sqlite.exec(`
    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
    VALUES (96001, 9602, 961, 'prescription', 'rx/g6.png', 'g6.png', 'image/png', 1024, 'hashg6', 'content_validated', 'active');

    INSERT INTO prescriptions (id, prescription_number, customer_profile_id, vendor_id, branch_id, document_id, patient_name, patient_address, prescriber_name, prescribed_on, status)
    VALUES (96001, 'RX-G6-001', 9602, 961, 9611, 96001, 'G6 Customer', 'Madhapur', 'Dr. Rao', date('now'), 'under_review');

    INSERT INTO orders (
      id, order_number, customer_profile_id, vendor_id, branch_id, prescription_id,
      subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status,
      prescription_status, place_of_supply_state_code, customer_name, customer_phone,
      delivery_address, latitude, longitude, inventory_status, reservation_expires_at
    ) VALUES (
      96201, 'ORD-G6-RX1', 9602, 961, 9611, 96001,
      12857, 1543, 0, 14400,
      'online', 'pending', 'pickup', 'awaiting_prescription_review', 'pharmacist_review',
      'pending_review', '36', 'G6 Customer', '9000061002',
      'Madhapur', 17.448, 78.391, 'reserved', '2099-12-31T23:59:59.000Z'
    );

    INSERT INTO order_items (
      id, order_id, inventory_id, product_id, product_name, batch_number, quantity, paid_quantity, free_quantity,
      unit_price_paise, gst_percent, hsn_code, expiry_date, taxable_paise, cgst_paise, sgst_paise, igst_paise,
      unit_cost_paise, cost_paise, line_total_paise
    ) VALUES (
      96201, 96201, ${invRow.id}, 996101, 'G6 GlycoXR 500 Tablet', 'G6B-FINAL', 2, 2, 0,
      7200, 12, '30049099', '2029-06-30', 12857, 771, 772, 0,
      5500, 11000, 14400
    );

    INSERT INTO inventory_reservations (id, order_id, order_item_id, vendor_id, inventory_id, quantity, paid_quantity, free_quantity, status, expires_at)
    VALUES (96201, 96201, 96201, 961, ${invRow.id}, 2, 2, 0, 'active', '2099-12-31T23:59:59.000Z');
  `);

  assert.equal(sqlite.prepare("SELECT reserved_quantity FROM pharmacy_inventory WHERE id = ?").get(invRow.id).reserved_quantity, 2);

  const ledgerCaps = await detectStockLedgerCapabilities(d1);
  const { statements } = await prepareD1RejectedPrescriptionOrderStatements(d1, {
    prescriptionId: 96001,
    pharmacistProfileId: 9601,
    reason: "Schedule H expired date",
    ledgerCaps,
  });
  await d1.batch(statements);

  const finalInv = sqlite.prepare("SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = ?").get(invRow.id);
  assert.equal(finalInv.quantity, 7);
  assert.equal(finalInv.reserved_quantity, 0);

  // Verify every stock ledger snapshot respects Available = Physical - Reserved >= 0
  const ledgerRows = sqlite.prepare("SELECT movement_type, physical_after, reserved_after, available_after FROM stock_ledger WHERE inventory_id = ? ORDER BY id ASC").all(invRow.id);
  assert.ok(ledgerRows.length >= 5);
  for (const row of ledgerRows) {
    assert.equal(row.available_after, row.physical_after - row.reserved_after);
    assert.ok(row.available_after >= 0);
  }
});
