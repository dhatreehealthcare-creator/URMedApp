import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  enrichOcrWithCatalogAndSupplierMatches,
  extractTextFromPdfBytes,
  parsePurchaseOrderText,
} from "../lib/purchase-ocr.ts";
import { receivePurchaseOrder, transitionPurchaseOrder } from "../lib/purchase-lifecycle.ts";
import { completeOfflineSale } from "../lib/offline-pos.ts";
import { processVendorSalesReturn } from "../lib/sales-returns.ts";
import { completeSupplierReturn } from "../lib/supplier-returns.ts";
import { resolveVendorBranchContext } from "../lib/vendor-branches.ts";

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

function seedBranchAndPoFixture(sqlite) {
  const mfg = sqlite.prepare("SELECT id, name FROM manufacturers ORDER BY id LIMIT 1").get();
  sqlite.exec(`
    INSERT OR IGNORE INTO categories (id, name, status) VALUES (902, 'Chronic Care', 'active');
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (910, 'test:branch-owner', 'vendor', 'Branch Owner', 'branch-owner@medby.test', '9200000910', 1, 1, 'active'),
      (911, 'test:branch-staff-b', 'vendor', 'Branch B Manager', 'branch-b@medby.test', '9200000911', 1, 1, 'active'),
      (912, 'test:other-vendor', 'vendor', 'Other Vendor', 'other-vendor@medby.test', '9200000912', 1, 1, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, email, phone, address, licence_number,
      gst_number, registration_status, registration_submitted_at, approval_status, compliance_status, home_delivery
    ) VALUES
      (910, 910, 'Medby Metro Pharmacy', 'Branch Owner', 'branch-owner@medby.test', '9200000910',
       'Plot 9, Banjara Hills', 'DL-TS-910', '36AAACM1234F1Z2', 'submitted', CURRENT_TIMESTAMP, 'approved', 'verified', 1),
      (912, 912, 'Rival Pharmacy', 'Other Vendor', 'other-vendor@medby.test', '9200000912',
       'Plot 2, Kukatpally', 'DL-TS-912', '36BBBBM1234F1Z2', 'submitted', CURRENT_TIMESTAMP, 'approved', 'verified', 1);

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority, valid_from, valid_until, verification_status)
    VALUES
      (910, 'DL-TS-910', '20B', 'retail', 'TS Drug Control', date('now', '-1 year'), date('now', '+2 years'), 'verified'),
      (912, 'DL-TS-912', '20B', 'retail', 'TS Drug Control', date('now', '-1 year'), date('now', '+2 years'), 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES (910, 910, 'Owner Pharmacist', 'TS Pharmacy Council', 'RPH-910', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1);

    INSERT INTO vendor_branches (id, vendor_id, branch_code, name, address, pincode, is_default, status) VALUES
      (9101, 910, 'MAIN', 'Main Branch Banjara', 'Plot 9, Banjara Hills', '500034', 1, 'active'),
      (9102, 910, 'BR2', 'Madhapur Branch 2', 'HiTech City Rd', '500081', 0, 'active'),
      (9121, 912, 'MAIN', 'Rival Main Branch', 'Plot 2, Kukatpally', '500072', 1, 'active');

    INSERT INTO vendor_staff (vendor_id, branch_id, profile_id, staff_role, permissions_json, status, joined_at)
    VALUES (910, 9102, 911, 'inventory_manager', '[]', 'active', CURRENT_TIMESTAMP);

    INSERT INTO suppliers (id, vendor_id, business_name, contact_name, phone, gst_number, status)
    VALUES (9101, 910, 'Deccan Pharma Distributors', 'Kiran', '9888800001', '36DECCN1234F1Z9', 'active');

    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name,
      generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id,
      units_per_pack, prescription_required, gst_percent, hsn_code, drug_schedule, governance_status, active, source
    ) VALUES (
      991001, 991001, 902, 'MedbyTestPanD Capsule', 'medbytestpand capsule', 'MedbyTestPanD Capsule', 'medbytestpand capsule',
      'Pantoprazole + Domperidone', 'pantoprazole domperidone', 'Pantoprazole(40mg) + Domperidone(30mg)',
      '${mfg.name.replaceAll("'", "''")}', ${mfg.id}, 10, 0, 12, '3004', 'OTC', 'approved', 1, 'manual'
    );
  `);
}

test("PDF text extraction, PO OCR parser, pack-to-unit conversion, duplicate invoice check, and catalog matching", async (t) => {
  const sqlite = buildMigratedDb();
  t.after(() => sqlite.close());
  seedBranchAndPoFixture(sqlite);
  const d1 = new D1Adapter(sqlite);

  const syntheticPdf = Buffer.from(
    "%PDF-1.4\n1 0 obj\n<< /Length 210 >>\nstream\nBT\n(Supplier: Deccan Pharma Distributors) Tj\n(GSTIN: 36DECCN1234F1Z9) Tj\n(Invoice No: DEC-2026-404) Tj\n(Invoice Date: 2026-12-05) Tj\n(MedbyTestPanD Capsule Batch PD2609 Exp 12/2028 5 strips x 10 Rate 140.00 MRP 199.00 GST 12%) Tj\nET\nendstream\n",
    "latin1",
  );
  const extractedText = extractTextFromPdfBytes(new Uint8Array(syntheticPdf));
  assert.match(extractedText, /DEC-2026-404/);

  const parsed = parsePurchaseOrderText(extractedText);
  assert.equal(parsed.supplierGstin, "36DECCN1234F1Z9");
  assert.equal(parsed.invoiceNumber, "DEC-2026-404");
  assert.equal(parsed.invoiceDate, "2026-12-05");
  assert.equal(parsed.lines.length, 1);
  assert.equal(parsed.lines[0].orderedPackCount, 5);
  assert.equal(parsed.lines[0].unitsPerPack, 10);
  assert.equal(parsed.lines[0].totalUnits, 50);
  assert.equal(parsed.lines[0].batchNumber, "PD2609");
  assert.equal(parsed.lines[0].expiryDate, "2028-12-31");

  const enriched = await enrichOcrWithCatalogAndSupplierMatches(d1, 910, parsed);
  assert.equal(enriched.matchedSupplier?.id, 9101);
  assert.equal(enriched.lines[0].selectedMatch?.productId, 991001);
  assert.equal(enriched.duplicateWarning, null);
});

test("Scenario 3: multi-branch staff isolation, partial PO receipt into branch, customer return restock vs quarantine, supplier return, and stock ledger audit", async (t) => {
  const sqlite = buildMigratedDb();
  t.after(() => sqlite.close());
  seedBranchAndPoFixture(sqlite);
  const d1 = new D1Adapter(sqlite);

  // Branch-restricted staff (profile 911 -> branch 9102) cannot access branch 9101
  const allowedCtx = await resolveVendorBranchContext(d1, { vendorId: 910, actorProfileId: 911 });
  assert.equal(allowedCtx.activeBranchId, 9102);
  await assert.rejects(
    resolveVendorBranchContext(d1, { vendorId: 910, actorProfileId: 911, requestedBranchId: 9101 }),
    (err) => err instanceof Response && err.status === 403,
  );
  // Owner cannot select another vendor's branch (9121)
  await assert.rejects(
    resolveVendorBranchContext(d1, { vendorId: 910, actorProfileId: 910, requestedBranchId: 9121 }),
    (err) => err instanceof Response && err.status === 404,
  );

  // Create Draft PO targeted to branch 9102 (5 packs * 10 = 50 tablets)
  sqlite.exec(`
    INSERT INTO purchase_orders (
      id, purchase_number, vendor_id, branch_id, supplier_id, invoice_number, invoice_date,
      subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise, payment_status, status, created_by_profile_id
    ) VALUES (
      9100, 'PO-BR2-9100', 910, 9102, 9101, 'INV-9100', '2026-12-05',
      70000, 4200, 4200, 0, 8400, 78400, 'unpaid', 'draft', 910
    );
    INSERT INTO purchase_order_items (
      id, purchase_order_id, product_id, batch_number, expiry_date, dosage,
      quantity, free_quantity, ordered_pack_count, units_per_pack, pack_label,
      purchase_price_paise, sale_price_paise, mrp_paise, gst_percent,
      taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise
    ) VALUES (
      91001, 9100, 991001, 'PD2609', '2028-12-31', '40mg/30mg',
      50, 0, 5, 10, 'strip',
      1400, 1900, 2000, 12,
      70000, 4200, 4200, 0, 8400, 78400
    );
  `);

  await transitionPurchaseOrder({
    db: d1,
    vendorId: 910,
    actorProfileId: 911,
    purchaseOrderId: 9100,
    action: "approve",
    requestId: "req-approve",
  });

  // Partial receipt of 30 units (3 packs * 10) out of 50 ordered
  await receivePurchaseOrder({
    db: d1,
    vendorId: 910,
    actorProfileId: 911,
    purchaseOrderId: 9100,
    receivedOn: "2026-12-06",
    notes: "Partial physical receipt verified",
    idempotencyKey: "grn-part-9100-1",
    requestId: "req-receive",
    items: [{ purchaseOrderItemId: 91001, quantity: 30, freeQuantity: 0 }],
  });

  const poRow = sqlite.prepare("SELECT status FROM purchase_orders WHERE id = 9100").get();
  assert.equal(poRow.status, "partially_received");

  const invRow = sqlite.prepare("SELECT id, branch_id AS branchId, quantity FROM pharmacy_inventory WHERE vendor_id = 910 AND product_id = 991001").get();
  assert.equal(invRow.branchId, 9102);
  assert.equal(invRow.quantity, 30);

  // Record a real POS deduction of 5 units via completeOfflineSale -> remaining 25,
  // then process 1 saleable customer return (+1 restock -> 26) and 1 damaged customer return (+0 quarantine)
  const posResult = await completeOfflineSale({
    database: d1,
    vendorId: 910,
    actorProfileId: 911,
    requestId: "req-pos-9200",
    body: {
      paymentMode: "cash",
      placeOfSupplyStateCode: "36",
      idempotencyKey: "pos-sale-9200-test",
      items: [{ productId: 991001, quantity: 5 }],
    },
  });
  const saleId = Number(posResult.receipt.id);
  const afterPos = sqlite.prepare(`SELECT quantity FROM pharmacy_inventory WHERE id = ${invRow.id}`).get();
  assert.equal(afterPos.quantity, 25);

  // Saleable customer return (+1 restock -> quantity 26)
  await processVendorSalesReturn({
    db: d1,
    vendorId: 910,
    actorProfileId: 911,
    sourceType: "offline",
    sourceId: saleId,
    inventoryId: invRow.id,
    quantity: 1,
    condition: "sealed",
    reason: "Customer changed mind unopened pack",
    idempotencyKey: "ret-saleable-1",
    requestId: "req-ret-1",
  });
  const afterRestock = sqlite.prepare(`SELECT quantity, quarantine_status AS status FROM pharmacy_inventory WHERE id = ${invRow.id}`).get();
  assert.equal(afterRestock.quantity, 26);
  assert.equal(afterRestock.status, "available");

  // Damaged customer return (+0 saleable stock, quarantined!)
  await processVendorSalesReturn({
    db: d1,
    vendorId: 910,
    actorProfileId: 911,
    sourceType: "offline",
    sourceId: saleId,
    inventoryId: invRow.id,
    quantity: 1,
    condition: "damaged",
    reason: "Crushed blister pack",
    idempotencyKey: "ret-damaged-2",
    requestId: "req-ret-2",
  });
  const afterDamaged = sqlite.prepare(`SELECT quantity, quarantine_status AS status FROM pharmacy_inventory WHERE id = ${invRow.id}`).get();
  assert.equal(afterDamaged.quantity, 26);
  assert.equal(afterDamaged.status, "returned_quarantine");

  // Supplier return of 4 units (-4 -> 22)
  await completeSupplierReturn({
    db: d1,
    vendorId: 910,
    actorProfileId: 911,
    purchaseOrderItemId: 91001,
    quantity: 4,
    freeQuantity: 0,
    reason: "Damaged transit outer carton",
    idempotencyKey: "sup-ret-1",
    requestId: "req-sup-ret",
  });
  const afterSupRet = sqlite.prepare(`SELECT quantity FROM pharmacy_inventory WHERE id = ${invRow.id}`).get();
  assert.equal(afterSupRet.quantity, 22);

  // Verify immutable stock_ledger audit entries contain branch_id, batch_number, quantity_before, balance_after
  const ledgerRows = sqlite
    .prepare(`SELECT movement_type AS type, branch_id AS branchId, batch_number AS batchNumber, quantity_before AS qtyBefore, quantity_delta AS delta, balance_after AS qtyAfter FROM stock_ledger WHERE vendor_id = 910 ORDER BY id`)
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(ledgerRows, [
    { type: "purchase_received", branchId: 9102, batchNumber: "PD2609", qtyBefore: 0, delta: 30, qtyAfter: 30 },
    { type: "offline_sale", branchId: 9102, batchNumber: "PD2609", qtyBefore: 30, delta: -5, qtyAfter: 25 },
    { type: "sale_return_restock", branchId: 9102, batchNumber: "PD2609", qtyBefore: 25, delta: 1, qtyAfter: 26 },
    { type: "sale_return_quarantine", branchId: 9102, batchNumber: "PD2609", qtyBefore: 26, delta: 0, qtyAfter: 26 },
    { type: "supplier_return", branchId: 9102, batchNumber: "PD2609", qtyBefore: 26, delta: -4, qtyAfter: 22 },
  ]);
});
