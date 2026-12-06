import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  enrichOcrWithCatalogAndSupplierMatches,
  inspectPdfDocumentBytes,
  parsePurchaseOrderText,
} from "../lib/purchase-ocr.ts";
import { receivePurchaseOrder, transitionPurchaseOrder } from "../lib/purchase-lifecycle.ts";
import {
  nextPurchaseWorkflowActions,
  purchaseWorkflowStageLabel,
  resolvePurchaseWorkflowStage,
} from "../lib/purchase-status.ts";
import {
  buildOcrCorrectionsSummary,
  computePurchaseReviewLineTotals,
  computeReviewTotals,
  detectReviewLineIssues,
} from "../lib/purchase-upload-review.ts";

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
    this._batchChain = Promise.resolve();
  }
  prepare(sql) {
    return new D1Statement(this.sqlite, sql);
  }
  async batch(statements) {
    const execute = async () => {
      const out = [];
      this.sqlite.exec("BEGIN IMMEDIATE");
      try {
        for (const stmt of statements) {
          out.push(await stmt.run());
        }
        this.sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        try {
          this.sqlite.exec("ROLLBACK");
        } catch {
          // Ignore rollback if already rolled back
        }
        throw err;
      }
    };
    const next = this._batchChain.then(execute, execute);
    this._batchChain = next.catch(() => {});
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

function seedGroup3Fixture(sqlite) {
  const mfg = sqlite.prepare("SELECT id, name FROM manufacturers ORDER BY id LIMIT 1").get();
  sqlite.exec(`
    INSERT OR IGNORE INTO categories (id, name, status) VALUES (970, 'Chronic Care', 'active');
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (970, 'test:g3-owner', 'vendor', 'G3 Vendor Owner', 'g3-owner@medby.test', '9300000970', 1, 1, 'active'),
      (971, 'test:g3-rival', 'vendor', 'G3 Rival Owner', 'g3-rival@medby.test', '9300000971', 1, 1, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, email, phone, address, licence_number,
      gst_number, registration_status, registration_submitted_at, approval_status, compliance_status, home_delivery
    ) VALUES
      (970, 970, 'Medby G3 Pharmacy', 'G3 Vendor Owner', 'g3-owner@medby.test', '9300000970',
       'Road 12 Banjara Hills', 'DL-TS-970', '36AAACG9700F1Z2', 'submitted',
       CURRENT_TIMESTAMP, 'approved', 'verified', 1),
      (971, 971, 'Rival G3 Pharmacy', 'G3 Rival Owner', 'g3-rival@medby.test', '9300000971',
       'Gachibowli Road', 'DL-TS-971', '36AAACR9710F1Z2', 'submitted',
       CURRENT_TIMESTAMP, 'approved', 'verified', 1);

    INSERT INTO vendor_branches (id, vendor_id, branch_code, name, address, pincode, phone, is_default, status) VALUES
      (9701, 970, 'HYD-MAIN', 'Banjara Main Branch', 'Road 12', '500034', '9300000970', 1, 'active'),
      (9702, 970, 'HYD-EAST', 'Secunderabad Branch', 'MG Road', '500003', '9300000979', 0, 'active');

    INSERT INTO suppliers (id, vendor_id, business_name, contact_name, phone, gst_number, status) VALUES
      (970, 970, 'Deccan Pharma Logistics', 'Suresh', '9000000970', '36AAACD9700F1Z2', 'active');

    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name,
      generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id,
      units_per_pack, pack_description, prescription_required, gst_percent, hsn_code, drug_schedule,
      governance_status, cold_chain_required, active, source
    ) VALUES
      (997001, 997001, 970, 'G3 Exact Paracetamol 650 Tablet', 'g3 exact paracetamol 650 tablet',
       'G3 Exact Paracetamol 650 Tablet', 'g3 exact paracetamol 650 tablet',
       'Paracetamol', 'paracetamol', 'Paracetamol 650 mg', '${String(mfg.name).replace(/'/g, "''")}', ${mfg.id},
       10, 'Strip of 10 Tablets', 0, 12, '30049099', 'OTC', 'approved', 0, 1, 'manual'),
      (997002, 997002, 970, 'CardioGemer Forte 10mg Tablet', 'cardiogemer forte 10mg tablet',
       'CardioGemer Forte 10mg Tablet', 'cardiogemer forte 10mg tablet',
       'Glimepiride', 'glimepiride', 'Glimepiride 10 mg', '${String(mfg.name).replace(/'/g, "''")}', ${mfg.id},
       15, 'Strip of 15 Tablets', 1, 12, '30049099', 'H', 'approved', 0, 1, 'manual');
  `);
}

test("Group 3 multi-page PDF inspection, header/line OCR extraction, math review helpers & non-auto uncertain matching", async () => {
  // Multi-page synthetic uncompressed PDF check
  const pdfBytes = new TextEncoder().encode(
    "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Type /Page >> endobj\nBT\n(Invoice No: INV-G3-2026-01) Tj\n(PO No: PO-REF-991) Tj\n(PO Date: 2026-12-01) Tj\n(Invoice Date: 2026-12-05) Tj\n(GSTIN: 36AAACD9700F1Z2) Tj\n(Branch: Secunderabad Branch) Tj\n(Subtotal: 1000.00 Total Tax: 120.00 Grand Total: 1120.00) Tj\nET",
  );
  const inspected = inspectPdfDocumentBytes(pdfBytes);
  assert.equal(inspected.pageCount, 2);
  assert.match(inspected.text, /INV-G3-2026-01/);

  const parsedPoDoc = parsePurchaseOrderText(
    "Purchase Order # PO-8821\nPO Date: 2026-12-02\nBranch: Banjara Main Branch\nCardioGemer 10mg Tablet Batch CF1 Exp 12/2028 4 strips x 15 Rate 45.00 MRP 60.00 Disc 10.00 GST 12%",
  );
  assert.equal(parsedPoDoc.documentType, "purchase_order");
  assert.equal(parsedPoDoc.purchaseOrderNumber, "PO-8821");
  assert.equal(parsedPoDoc.poDate, "2026-12-02");
  assert.equal(parsedPoDoc.branchHint, "Banjara Main Branch");
  assert.equal(parsedPoDoc.lines[0].dosageForm, "Tablet");
  assert.equal(parsedPoDoc.lines[0].strength, "10mg");
  assert.equal(parsedPoDoc.lines[0].discountRupees, "10.00");

  // Missing batch & expiry highlights uncertain fields
  const parsedIncomplete = parsePurchaseOrderText(
    "Tax Invoice # INV-UNC-1\nInvoice Date: 2026-12-05\nG3 Exact Paracetamol 650 Tablet qty 5 rate 20.00 GST 12%",
  );
  assert.equal(parsedIncomplete.documentType, "supplier_invoice");
  assert.ok(parsedIncomplete.lines[0].missingFields.includes("batchNumber"));
  assert.ok(parsedIncomplete.lines[0].missingFields.includes("expiryDate"));

  const sqlite = buildMigratedDb();
  const db = new D1Adapter(sqlite);
  seedGroup3Fixture(sqlite);

  const parsedMulti = parsePurchaseOrderText(`${inspected.text}\nG3 Exact Paracetamol 650 Tablet Batch EXP1 Exp 12/2028 2 strips x 10 Rate 50.00 MRP 70.00 GST 12%\nCardioGemer Batch FZ1 Exp 12/2028 qty 10 Rate 40.00 GST 12%`);
  const enriched = await enrichOcrWithCatalogAndSupplierMatches(db, 970, parsedMulti);
  assert.equal(enriched.matchedSupplier?.id, 970);
  assert.equal(enriched.matchedBranch?.id, 9702);
  assert.equal(enriched.subtotalRupees, "1000.00");
  assert.equal(enriched.taxRupees, "120.00");
  assert.equal(enriched.grandTotalRupees, "1120.00");
  assert.equal(enriched.requiresReview, true);

  // Exact match selected, fuzzy "CardioGemer" MUST NOT be auto-selected
  assert.equal(enriched.lines[0].selectedMatch?.legacyId, 997001);
  assert.equal(enriched.lines[0].requiresConfirmation, false);
  assert.equal(enriched.lines[1].selectedMatch, null);
  assert.equal(enriched.lines[1].requiresConfirmation, true);

  // Review math, variance & issue detection helpers
  const reviewLine = {
    key: "1",
    itemName: "CardioGemer",
    composition: "",
    strength: "10 mg",
    dosageForm: "Tablet",
    packSize: "15 / strip",
    legacyId: 997002,
    matchedProductId: 997002,
    matchedName: "CardioGemer Forte 10mg Tablet",
    matchConfidence: "fuzzy",
    confirmedMatch: false,
    catalogMatches: [],
    batchNumber: "",
    expiryDate: "",
    manufacturingDate: "",
    orderedPackCount: 2,
    unitsPerPack: 15,
    packLabel: "strip",
    receivedPackCount: 2,
    physicalReceivedUnits: 30,
    freeQuantity: 0,
    purchasePrice: "40.00",
    salePrice: "60.00",
    mrp: "55.00",
    gstPercent: "12",
    discountRupees: "100.00",
    confidence: "medium",
  };
  const issues = detectReviewLineIssues(reviewLine, "2026-12-06");
  assert.ok(issues.includes("Confirm uncertain medicine match"));
  assert.ok(issues.includes("Batch number missing"));
  assert.ok(issues.includes("Expiry date missing"));
  assert.ok(issues.includes("Sale price exceeds MRP"));

  const lineCalc = computePurchaseReviewLineTotals(reviewLine);
  assert.equal(lineCalc.orderedUnits, 30);
  assert.equal(lineCalc.taxablePaise, 110000); // 30*4000 - 10000 = 110000
  assert.equal(lineCalc.taxPaise, 13200);
  assert.equal(lineCalc.lineTotalPaise, 123200);

  const summaryTotals = computeReviewTotals([reviewLine], { grandTotalRupees: "1200.00" });
  assert.equal(summaryTotals.hasTotalVariance, true);
  assert.equal(summaryTotals.variancePaise, 3200);

  const corrections = buildOcrCorrectionsSummary({
    initialOcr: { documentType: "purchase_order", invoiceNumber: "INV-1", invoiceDate: "2026-12-05", linesCount: 1 },
    reviewedHeader: {
      documentType: "supplier_invoice",
      invoiceNumber: "INV-1-FIXED",
      invoiceDate: "2026-12-05",
      poReferenceNumber: "PO-7",
      poDate: "2026-12-01",
      supplierId: "970",
      branchId: 9702,
    },
    reviewedLines: [{ ...reviewLine, confirmedMatch: true }],
  });
  assert.ok(corrections.correctedHeaderFields.includes("documentType"));
  assert.ok(corrections.correctedHeaderFields.includes("invoiceNumber"));
  assert.equal(corrections.confirmedMatches, 1);
});

test("Group 3 purchase lifecycle stages, rejection guards, pre-receipt batch edits, partial/full receipts, rollback & ledger", async () => {
  const sqlite = buildMigratedDb();
  const db = new D1Adapter(sqlite);
  seedGroup3Fixture(sqlite);

  assert.equal(resolvePurchaseWorkflowStage("draft", "review_required"), "review_required");
  assert.equal(resolvePurchaseWorkflowStage("draft", "submitted"), "submitted");
  assert.equal(resolvePurchaseWorkflowStage("cancelled", "rejected"), "rejected");
  assert.equal(purchaseWorkflowStageLabel("partially_received"), "Partially received");
  assert.deepEqual(nextPurchaseWorkflowActions("draft", "submitted"), ["approve", "reject", "cancel"]);

  // Insert PO #1 with review_required stage in Branch 9702
  sqlite.exec(`
    INSERT INTO purchase_orders (
      id, purchase_number, vendor_id, branch_id, supplier_id, document_type, intake_stage,
      po_reference_number, po_date, invoice_number, invoice_date,
      subtotal_paise, tax_paise, total_paise, status, created_by_profile_id
    ) VALUES (
      9701, 'PO-G3-001', 970, 9702, 970, 'supplier_invoice', 'review_required',
      'PO-REF-01', '2026-12-01', 'INV-G3-001', '2026-12-05',
      20000, 2400, 22400, 'draft', 970
    );
    INSERT INTO purchase_order_items (
      id, purchase_order_id, product_id, batch_number, expiry_date, dosage,
      quantity, free_quantity, ordered_pack_count, units_per_pack, pack_label,
      purchase_price_paise, sale_price_paise, mrp_paise, gst_percent, taxable_paise, tax_paise, line_total_paise
    ) VALUES
      (97011, 9701, 997001, 'TBD-B1', '2028-12-31', '650 mg', 10, 2, 1, 10, 'Strip', 1000, 1500, 1800, 12, 10000, 1200, 11200),
      (97012, 9701, 997002, 'TBD-B2', '2028-12-31', '10 mg', 10, 0, 1, 10, 'Strip', 1000, 1500, 1800, 12, 10000, 1200, 11200);
  `);

  // Receive before approve must fail; reject with short reason must fail
  await assert.rejects(
    () => receivePurchaseOrder({
      db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9701, receivedOn: "2026-12-06",
      items: [{ purchaseOrderItemId: 97011, quantity: 5, freeQuantity: 0 }],
    }),
    /approved/i,
  );
  await assert.rejects(
    () => transitionPurchaseOrder({ db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9701, action: "reject", reason: "bad" }),
    /rejection reason/i,
  );

  // Submit -> Approve cleanly
  const subRes = await transitionPurchaseOrder({ db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9701, action: "submit" });
  assert.equal(subRes.intakeStage, "submitted");
  const appRes = await transitionPurchaseOrder({ db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9701, action: "approve" });
  assert.equal(appRes.status, "approved");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS cnt FROM pharmacy_inventory WHERE vendor_id = 970").get().cnt, 0);

  // Partial receipt #1 with pre-receipt batch & expiry override on line 97011; keep 97012 unreceived for later rollback test
  const part1 = await receivePurchaseOrder({
    db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9701, receivedOn: "2026-12-06",
    idempotencyKey: "g3-part-1", notes: "First partial box",
    items: [{ purchaseOrderItemId: 97011, quantity: 4, freeQuantity: 1, batchNumber: "REAL-G3-B1", expiryDate: "2029-06-30" }],
  });
  assert.equal(part1.status, "partially_received");
  const inv1 = sqlite.prepare("SELECT id, branch_id, batch_number, expiry_date, quantity FROM pharmacy_inventory WHERE vendor_id = 970 AND product_id = 997001").get();
  assert.equal(inv1.branch_id, 9702);
  assert.equal(inv1.batch_number, "REAL-G3-B1");
  assert.equal(inv1.expiry_date, "2029-06-30");
  assert.equal(inv1.quantity, 5);

  // Attempting to change batch after partial stock received on line 97011 must reject 409
  await assert.rejects(
    () => receivePurchaseOrder({
      db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9701, receivedOn: "2026-12-06",
      idempotencyKey: "g3-bad-batch-change",
      items: [{ purchaseOrderItemId: 97011, quantity: 2, freeQuantity: 0, batchNumber: "OTHER-B1" }],
    }),
    /cannot be modified after stock/i,
  );

  // Failed multi-line receipt (97011 valid 2 units, 97012 invalid excess 15 units) must leave ZERO partial inventory mutation
  await assert.rejects(
    () => receivePurchaseOrder({
      db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9701, receivedOn: "2026-12-06",
      idempotencyKey: "g3-rollback-multi",
      items: [
        { purchaseOrderItemId: 97011, quantity: 2, freeQuantity: 0 },
        { purchaseOrderItemId: 97012, quantity: 15, freeQuantity: 0 },
      ],
    }),
    /exceeds the remaining/i,
  );
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(inv1.id).quantity, 5);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS cnt FROM purchase_receipts WHERE purchase_order_id = 9701").get().cnt, 1);

  // Remaining full receipt (97011 remaining 6+1, 97012 full 10+0)
  const part2 = await receivePurchaseOrder({
    db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9701, receivedOn: "2026-12-06",
    idempotencyKey: "g3-part-2",
    items: [
      { purchaseOrderItemId: 97011, quantity: 6, freeQuantity: 1 },
      { purchaseOrderItemId: 97012, quantity: 10, freeQuantity: 0 },
    ],
  });
  assert.equal(part2.status, "received");
  assert.equal(sqlite.prepare("SELECT intake_stage FROM purchase_orders WHERE id = 9701").get().intake_stage, "received");
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(inv1.id).quantity, 12);

  // Branch 9701 remains completely isolated (0 batches for vendor 970 in branch 9701)
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS cnt FROM pharmacy_inventory WHERE vendor_id = 970 AND branch_id = 9701").get().cnt, 0);

  // Rejecting PO #2 transitions status='cancelled', intake_stage='rejected', and blocks later approval
  sqlite.exec(`
    INSERT INTO purchase_orders (
      id, purchase_number, vendor_id, branch_id, supplier_id, invoice_number, invoice_date, status, created_by_profile_id
    ) VALUES (9702, 'PO-G3-002', 970, 9701, 970, 'INV-G3-002', '2026-12-05', 'draft', 970);
  `);
  const rej = await transitionPurchaseOrder({
    db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9702, action: "reject", reason: "Pricing mismatch with distributor agreement",
  });
  assert.equal(rej.status, "cancelled");
  assert.equal(rej.intakeStage, "rejected");
  await assert.rejects(
    () => transitionPurchaseOrder({ db, vendorId: 970, actorProfileId: 970, purchaseOrderId: 9702, action: "approve" }),
    /cannot be approved/i,
  );
  // Rival vendor cannot transition vendor 970's PO
  await assert.rejects(
    () => transitionPurchaseOrder({ db, vendorId: 971, actorProfileId: 971, purchaseOrderId: 9702, action: "cancel", reason: "Unauthorized attempt" }),
    /not found/i,
  );
});
