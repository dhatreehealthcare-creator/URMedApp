import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { createAccountingPeriod, transitionAccountingPeriodStatus } from "../lib/accounting-periods.ts";
import { seedDefaultChartOfAccounts } from "../lib/chart-of-accounts.ts";
import { istDateString } from "../lib/date-controls.ts";
import { configurePlatformGlCutover, configureVendorGlCutover } from "../lib/gl-cutover.ts";
import { GlDomainError } from "../lib/gl-shared.ts";
import { captureOnlineOrderPayment } from "../lib/inventory-reservations.ts";
import { beginOrderRefund, reconcileProviderRefund } from "../lib/payment-lifecycle.ts";
import {
  getAdminRazorpaySettlementDetail,
  getAdminRazorpaySettlementOverview,
  getRazorpaySettlementConfig,
  ingestRazorpaySettlementBatch,
  parseRazorpaySettlementCsv,
  rejectRazorpaySettlement,
  resolveRazorpaySettlementException,
  updateRazorpaySettlementConfig,
  updateSettlementGstr2bStatus,
  verifyAndPostRazorpaySettlement,
} from "../lib/razorpay-settlement.ts";
import { resolveSettlementFeeGstClassification } from "../lib/razorpay-settlement-gst.ts";
import { prepareOnlineOrderDeliveryGlStatements } from "../lib/sales-gl.ts";

class SqliteD1Statement {
  constructor(sqlite, sql, params = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new SqliteD1Statement(
      this.sqlite,
      this.sql,
      params.map((value) => (value === undefined ? null : value)),
    );
  }

  async first(column) {
    const row = this.sqlite.prepare(this.sql).get(...this.params);
    if (!row) return null;
    if (column) return row[column] ?? null;
    return { ...row };
  }

  async all() {
    const rows = this.sqlite.prepare(this.sql).all(...this.params);
    return { results: rows.map((row) => ({ ...row })), success: true, meta: {} };
  }

  async run() {
    const info = this.sqlite.prepare(this.sql).run(...this.params);
    return {
      success: true,
      meta: {
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
      },
    };
  }
}

class SqliteD1Mock {
  constructor(sqlite) {
    this.sqlite = sqlite;
  }

  prepare(sql) {
    return new SqliteD1Statement(this.sqlite, sql);
  }

  async batch(statements) {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      try {
        this.sqlite.exec("ROLLBACK");
      } catch {
        // Ignore rollback if not in transaction.
      }
      throw error;
    }
  }
}

function migrationSql(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8").replaceAll("--> statement-breakpoint", "");
}

async function setupStage2c2eDb(t, options = {}) {
  const { enableGl = true, cutoverDate = "2026-01-01" } = options;
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE account_profiles (
      id INTEGER PRIMARY KEY,
      auth_user_id TEXT,
      name TEXT NOT NULL,
      email TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'vendor',
      status TEXT NOT NULL DEFAULT 'active',
      email_verified INTEGER NOT NULL DEFAULT 1,
      phone_verified INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE vendors (
      id INTEGER PRIMARY KEY,
      profile_id INTEGER,
      business_name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT 'Hyderabad',
      email TEXT NOT NULL DEFAULT 'rx@urmed.test',
      gst_number TEXT NOT NULL DEFAULT '36AAAAA0000A1Z5',
      home_delivery INTEGER NOT NULL DEFAULT 1,
      registration_status TEXT NOT NULL DEFAULT 'submitted',
      approval_status TEXT NOT NULL DEFAULT 'approved',
      compliance_status TEXT NOT NULL DEFAULT 'verified',
      verification_status TEXT NOT NULL DEFAULT 'approved',
      operational_status TEXT NOT NULL DEFAULT 'active',
      suspended_at TEXT
    );
    CREATE TABLE vendor_licences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'verified',
      valid_from TEXT NOT NULL DEFAULT '2020-01-01',
      valid_until TEXT NOT NULL DEFAULT '2035-12-31',
      suspended_at TEXT
    );
    CREATE TABLE pharmacists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'verified',
      active INTEGER NOT NULL DEFAULT 1,
      valid_from TEXT DEFAULT '2020-01-01',
      valid_until TEXT DEFAULT '2035-12-31'
    );
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE expenses (id INTEGER PRIMARY KEY);
    CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL, total_paise INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE purchase_order_items (id INTEGER PRIMARY KEY, purchase_order_id INTEGER NOT NULL);
    CREATE TABLE purchase_receipts (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL);
    CREATE TABLE purchase_receipt_items (id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_receipt_id INTEGER NOT NULL);
    CREATE TABLE supplier_returns (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL);
    CREATE TABLE supplier_return_items (id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_return_id INTEGER NOT NULL);
    CREATE TABLE offline_prescriptions (id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL);
    CREATE TABLE offline_prescription_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, offline_prescription_id INTEGER NOT NULL);
    CREATE TABLE offline_prescription_review_items (id INTEGER PRIMARY KEY AUTOINCREMENT, review_id INTEGER NOT NULL);
    CREATE TABLE offline_sales (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, total_paise INTEGER NOT NULL DEFAULT 0, payment_mode TEXT NOT NULL DEFAULT 'cash');
    CREATE TABLE offline_sale_items (id INTEGER PRIMARY KEY AUTOINCREMENT, offline_sale_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL DEFAULT 0, quantity INTEGER NOT NULL DEFAULT 0, cost_paise INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE offline_sale_events (id INTEGER PRIMARY KEY AUTOINCREMENT, offline_sale_id INTEGER NOT NULL);
    CREATE TABLE tax_invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, invoice_number TEXT NOT NULL UNIQUE);
    CREATE TABLE tax_invoice_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL);
    CREATE TABLE statutory_register_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL);
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      category_id INTEGER NOT NULL,
      hsn_code TEXT NOT NULL DEFAULT '3004',
      prescription_required INTEGER NOT NULL DEFAULT 0,
      drug_schedule TEXT NOT NULL DEFAULT 'OTC',
      governance_status TEXT NOT NULL DEFAULT 'approved',
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE pharmacy_inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      purchase_price_paise INTEGER NOT NULL DEFAULT 10000,
      sale_price_paise INTEGER NOT NULL,
      mrp_paise INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      free_quantity INTEGER NOT NULL DEFAULT 0,
      reserved_quantity INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 5,
      quarantine_status TEXT NOT NULL DEFAULT 'available',
      cold_chain_status TEXT NOT NULL DEFAULT 'not_applicable',
      active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE stored_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_profile_id INTEGER,
      vendor_id INTEGER,
      purpose TEXT NOT NULL,
      object_key TEXT NOT NULL UNIQUE,
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      malware_status TEXT NOT NULL DEFAULT 'clean',
      retention_until TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      customer_profile_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      subtotal_paise INTEGER NOT NULL,
      tax_paise INTEGER NOT NULL,
      delivery_fee_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL,
      payment_method TEXT NOT NULL,
      payment_status TEXT NOT NULL,
      delivery_method TEXT NOT NULL DEFAULT 'urmed',
      order_status TEXT NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'awaiting_confirmation',
      inventory_status TEXT NOT NULL DEFAULT 'reserved',
      razorpay_order_id TEXT DEFAULT '',
      razorpay_payment_id TEXT DEFAULT '',
      provider_settlement_ref TEXT NOT NULL DEFAULT '',
      place_of_supply_state_code TEXT NOT NULL DEFAULT '36',
      reservation_expires_at TEXT,
      captured_at TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price_paise INTEGER NOT NULL,
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0,
      line_total_paise INTEGER NOT NULL,
      unit_cost_paise INTEGER NOT NULL DEFAULT 0,
      cost_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 5,
      hsn_code TEXT NOT NULL DEFAULT '3004',
      product_name TEXT NOT NULL DEFAULT 'Med',
      batch_number TEXT NOT NULL DEFAULT 'B-1',
      expiry_date TEXT NOT NULL DEFAULT '2029-12-31'
    );
    CREATE TABLE inventory_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      order_item_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      status TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      committed_at TEXT,
      committed_by_profile_id INTEGER,
      released_at TEXT,
      status_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE stock_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL,
      quantity_delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id INTEGER NOT NULL,
      actor_profile_id INTEGER,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      account_code TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      debit_paise INTEGER NOT NULL DEFAULT 0,
      credit_paise INTEGER NOT NULL DEFAULT 0,
      reference_type TEXT NOT NULL,
      reference_id INTEGER NOT NULL,
      created_by_profile_id INTEGER
    );
    CREATE TABLE audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER,
      actor_profile_id INTEGER,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      before_json TEXT DEFAULT '',
      after_json TEXT DEFAULT '',
      reason TEXT DEFAULT '',
      request_id TEXT DEFAULT '',
      previous_event_hash TEXT DEFAULT '',
      event_hash TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE customer_credit_collections (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      collection_number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL,
      offline_sale_id INTEGER NOT NULL,
      customer_profile_id INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL DEFAULT '',
      amount_paise INTEGER NOT NULL,
      payment_mode TEXT NOT NULL,
      reference_number TEXT NOT NULL DEFAULT '',
      collection_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'completed',
      created_by_profile_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      UNIQUE(vendor_id, idempotency_key)
    );
    CREATE TABLE sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_number TEXT NOT NULL UNIQUE,
      credit_note_number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL,
      source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,
      customer_profile_id INTEGER,
      refund_paise INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      created_by_profile_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sales_return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sales_return_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      condition TEXT NOT NULL,
      disposition TEXT NOT NULL,
      cost_paise INTEGER NOT NULL DEFAULT 0,
      amount_paise INTEGER NOT NULL
    );
    CREATE TABLE delivery_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      actor_profile_id INTEGER,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      notification_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id INTEGER NOT NULL
    );
    CREATE TABLE entity_sequences (
      entity_name TEXT PRIMARY KEY NOT NULL,
      last_value INTEGER NOT NULL DEFAULT 0
    );
  `);

  sqlite.exec(migrationSql("../drizzle/0041_inventory_reconciliation.sql"));
  sqlite.exec(migrationSql("../drizzle/0042_solid_hardball.sql"));
  sqlite.exec(migrationSql("../drizzle/0049_stage1b_financial_integrity.sql"));
  sqlite.exec(`ALTER TABLE inventory_adjustments ADD unit_cost_paise INTEGER NOT NULL DEFAULT 0;`);
  sqlite.exec(`ALTER TABLE inventory_adjustments ADD cost_paise INTEGER NOT NULL DEFAULT 0;`);
  sqlite.exec(`ALTER TABLE inventory_adjustments ADD free_quantity_delta INTEGER NOT NULL DEFAULT 0;`);
  sqlite.exec(migrationSql("../drizzle/0051_stage2c_gl_foundation.sql"));
  sqlite.exec(migrationSql("../drizzle/0052_stage2c2a_gl_hardening.sql"));
  sqlite.exec(migrationSql("../drizzle/0053_stage2c2b_procurement_gst_gl.sql"));
  sqlite.exec(migrationSql("../drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql"));
  sqlite.exec(migrationSql("../drizzle/0055_stage2c2c_accounting_remediation.sql"));
  sqlite.exec(migrationSql("../drizzle/0057_stage2c2e_razorpay_settlement.sql"));

  sqlite.exec(`
    INSERT INTO account_profiles (id, auth_user_id, name, email, phone, role, status) VALUES
      (1, 'admin-1', 'Finance Admin A', 'admin1@urmed.test', '9000000001', 'admin', 'active'),
      (2, 'admin-2', 'Finance Admin B', 'admin2@urmed.test', '9000000002', 'admin', 'active'),
      (11, 'vendor-1', 'CareMed Operator', 'vendor1@urmed.test', '9000000011', 'vendor', 'active'),
      (21, 'cust-1', 'Ananya Rao', 'cust1@urmed.test', '9876543210', 'customer', 'active');
    INSERT INTO vendors (id, profile_id, business_name, gst_number) VALUES
      (1, 11, 'CareMed Pharmacy', '36AAAAA0000A1Z5'),
      (2, 11, 'Metro Pharmacy', '36BBBBB0000B1Z5');
    INSERT INTO vendor_licences (vendor_id) VALUES (1), (2);
    INSERT INTO pharmacists (vendor_id) VALUES (1), (2);
    INSERT INTO categories (id, name, active) VALUES (1, 'Tablets', 1);
    INSERT INTO products (id, name, category_id, hsn_code, prescription_required, drug_schedule, governance_status, active) VALUES
      (1, 'Dolo 650', 1, '3004', 0, 'OTC', 'approved', 1);
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, free_quantity, reserved_quantity, gst_percent, quarantine_status, cold_chain_status, active) VALUES
      (100, 1, 1, 'B-1', '2029-12-31', 5000, 10000, 12000, 20, 0, 0, 5, 'available', 'not_applicable', 1),
      (200, 2, 1, 'B-2', '2029-12-31', 5000, 10000, 12000, 20, 0, 0, 5, 'available', 'not_applicable', 1);
  `);

  const db = new SqliteD1Mock(sqlite);
  // 0052/0053/0054 also expect customer_credit_collections + previous_event_hash? Match minimal tables above cleanly.
  await seedDefaultChartOfAccounts(db);

  const periodCode = istDateString().slice(0, 7);
  await createAccountingPeriod({ db, entityScope: "vendor", vendorId: 1, periodCode, actorProfileId: 1 });
  await createAccountingPeriod({ db, entityScope: "vendor", vendorId: 2, periodCode, actorProfileId: 1 });
  await createAccountingPeriod({ db, entityScope: "platform", vendorId: null, periodCode, actorProfileId: 1 });

  if (enableGl) {
    await configureVendorGlCutover({
      db, vendorId: 1, glEnabled: true, cutoverDate, actorProfileId: 1, approvalNote: "Stage 2C.2E GL vendor 1",
    });
    await configureVendorGlCutover({
      db, vendorId: 2, glEnabled: true, cutoverDate, actorProfileId: 1, approvalNote: "Stage 2C.2E GL vendor 2",
    });
    await configurePlatformGlCutover({
      db, glEnabled: true, cutoverDate, actorProfileId: 1, approvalNote: "Stage 2C.2E GL platform",
    });
  }

  t.after(() => sqlite.close());
  return { sqlite, db };
}

function insertCapturedOnlineOrder(sqlite, { orderId, orderNumber, vendorId = 1, totalPaise, paymentId, rzpOrderId }) {
  const expiry = new Date(Date.now() + 900_000).toISOString();
  const invId = vendorId === 1 ? 100 : 200;
  const subtotal = Math.round(totalPaise * 0.9);
  const tax = totalPaise - subtotal;
  const cgst = Math.floor(tax / 2);
  const sgst = tax - cgst;
  sqlite.exec(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, inventory_status, razorpay_order_id, reservation_expires_at, place_of_supply_state_code)
    VALUES (${orderId}, '${orderNumber}', 21, ${vendorId}, ${subtotal}, ${tax}, 0, ${totalPaise}, 'online', 'pending', 'urmed', 'awaiting_payment', 'awaiting_confirmation', 'reserved', '${rzpOrderId}', '${expiry}', '36');
    INSERT INTO order_items (id, order_id, inventory_id, product_id, quantity, paid_quantity, free_quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise, unit_cost_paise, cost_paise)
    VALUES (${orderId * 10}, ${orderId}, ${invId}, 1, 1, 1, 0, ${subtotal}, ${subtotal}, ${cgst}, ${sgst}, 0, ${totalPaise}, 5000, 5000);
    INSERT INTO inventory_reservations (order_id, order_item_id, vendor_id, inventory_id, quantity, paid_quantity, free_quantity, status, expires_at)
    VALUES (${orderId}, ${orderId * 10}, ${vendorId}, ${invId}, 1, 1, 0, 'active', '${expiry}');
  `);
  return paymentId;
}

test("Stage 2C.2E defaults: Telangana 36 config, zero fabricated GSTIN, GL default-off & legacy settlement flow", async (t) => {
  const { sqlite, db } = await setupStage2c2eDb(t, { enableGl: false });
  const today = istDateString();

  const cfg = await getRazorpaySettlementConfig(db);
  assert.equal(cfg.platformStateCode, "36");
  assert.equal(cfg.razorpaySupplierGstin, "");
  assert.equal(cfg.mdrGstAccountMode, "provisional_152x");
  assert.equal(cfg.autoSyncEnabled, 0);

  // Zero-fabrication GST unit checks
  const missingGstin = resolveSettlementFeeGstClassification({ platformStateCode: "36", supplierGstin: "", feeTaxPaise: 360 });
  assert.equal(missingGstin.gstTaxMode, "unknown");
  assert.equal(missingGstin.gstException?.exceptionType, "missing_gst_evidence");

  const kaIgst = resolveSettlementFeeGstClassification({ platformStateCode: "36", supplierGstin: "29AAHCR1234A1Z5", feeTaxPaise: 360 });
  assert.equal(kaIgst.gstTaxMode, "provisional_igst_1523");
  assert.equal(kaIgst.supplyType, "interstate");
  assert.equal(kaIgst.igstFeePaise, 360);

  const tsNoSplit = resolveSettlementFeeGstClassification({ platformStateCode: "36", supplierGstin: "36AAHCR1234A1Z5", feeTaxPaise: 360 });
  assert.equal(tsNoSplit.gstTaxMode, "unknown");
  assert.equal(tsNoSplit.gstException?.exceptionType, "tax_classification_unavailable");

  const tsWithSplit = resolveSettlementFeeGstClassification({
    platformStateCode: "36", supplierGstin: "36AAHCR1234A1Z5", feeTaxPaise: 360, cgstFeePaise: 180, sgstFeePaise: 180,
  });
  assert.equal(tsWithSplit.gstTaxMode, "provisional_cgst_sgst_1521_1522");
  assert.equal(tsWithSplit.cgstFeePaise, 180);
  assert.equal(tsWithSplit.sgstFeePaise, 180);

  // Legacy capture + verify stays purely legacy with zero GL entries
  insertCapturedOnlineOrder(sqlite, { orderId: 101, orderNumber: "ORD-LEG-101", totalPaise: 50000, paymentId: "pay_leg_101", rzpOrderId: "order_leg_101" });
  await captureOnlineOrderPayment({ db, orderId: 101, paymentId: "pay_leg_101", note: "Legacy capture" });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries").get().n, 0);

  const ing = await ingestRazorpaySettlementBatch({
    db,
    actorProfileId: 1,
    source: "manual_json",
    providerSettlementId: "setl_legacy_1",
    utr: "UTRLEG101",
    settlementDate: today,
    grossCapturePaise: 50000,
    refundDeductionPaise: 0,
    feePaise: 1000,
    feeTaxPaise: 180,
    supplierGstin: "29AAHCR1234A1Z5",
    items: [{ entityType: "payment", providerEntityId: "pay_leg_101", providerOrderId: "order_leg_101", grossAmountPaise: 50000, feePaise: 1000, taxPaise: 180 }],
  });
  assert.equal(ing.settlement.accountingMode, "legacy");
  assert.equal(ing.settlement.status, "ready_to_verify");

  const ver = await verifyAndPostRazorpaySettlement({
    db, actorProfileId: 1, settlementId: ing.settlement.id, bankStatementRef: "HDFC-LEG-101", verificationDate: today,
  });
  assert.equal(ver.settlement.status, "verified_legacy");
  assert.equal(ver.settlement.platformJournalEntryId, null);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries").get().n, 0);
  assert.equal(sqlite.prepare("SELECT provider_settlement_ref FROM orders WHERE id=101").get().provider_settlement_ref, ing.settlement.settlementNumber);
});

test("Stage 2C.2E GL multi-payment settlement, GST missing-evidence hold & verify, IGST 1523, holdback visibility, GSTR-2B & 2200 balance", async (t) => {
  const { sqlite, db } = await setupStage2c2eDb(t, { enableGl: true });
  const today = istDateString();

  // Order 1 (Vendor 1): 100,000 paise; Order 2 (Vendor 2): 200,000 paise; Order 3 (Vendor 1, held back!): 150,000 paise
  insertCapturedOnlineOrder(sqlite, { orderId: 201, orderNumber: "ORD-GL-201", vendorId: 1, totalPaise: 100000, paymentId: "pay_gl_201", rzpOrderId: "order_gl_201" });
  insertCapturedOnlineOrder(sqlite, { orderId: 202, orderNumber: "ORD-GL-202", vendorId: 2, totalPaise: 200000, paymentId: "pay_gl_202", rzpOrderId: "order_gl_202" });
  insertCapturedOnlineOrder(sqlite, { orderId: 203, orderNumber: "ORD-GL-203", vendorId: 1, totalPaise: 150000, paymentId: "pay_gl_203", rzpOrderId: "order_gl_203" });

  await captureOnlineOrderPayment({ db, orderId: 201, paymentId: "pay_gl_201", note: "cap 201" });
  await captureOnlineOrderPayment({ db, orderId: 202, paymentId: "pay_gl_202", note: "cap 202" });
  await captureOnlineOrderPayment({ db, orderId: 203, paymentId: "pay_gl_203", note: "cap 203" });

  // Before any settlement: Platform 1110 = 450,000; Vendor 1 2200 Dr = 250,000; Vendor 2 2200 Dr = 200,000; Platform 2200 Cr = 450,000
  let overview = await getAdminRazorpaySettlementOverview(db);
  assert.equal(overview.summary.gl1110PlatformBalancePaise, 450000);
  assert.equal(overview.summary.reconciled1110, true);
  assert.equal(overview.interEntity2200Summary.platformPayable2200Paise, 450000);

  // Ingest multi-vendor settlement for Orders 201+202 WITHOUT supplier GSTIN -> MUST create GST evidence exception and block verification!
  const ing = await ingestRazorpaySettlementBatch({
    db,
    actorProfileId: 1,
    source: "api_sync",
    providerSettlementId: "setl_gl_batch_1",
    utr: "HDFCRZPUTR01",
    settlementDate: today,
    grossCapturePaise: 300000,
    refundDeductionPaise: 0,
    feePaise: 6000,
    feeTaxPaise: 1080,
    items: [
      { entityType: "payment", providerEntityId: "pay_gl_201", providerOrderId: "order_gl_201", grossAmountPaise: 100000, feePaise: 2000, taxPaise: 360 },
      { entityType: "payment", providerEntityId: "pay_gl_202", providerOrderId: "order_gl_202", grossAmountPaise: 200000, feePaise: 4000, taxPaise: 720 },
    ],
  });
  assert.equal(ing.settlement.status, "exceptions_open");
  assert.equal(ing.settlement.gstTaxMode, "unknown");
  assert.equal(ing.settlement.exceptionCount, 1);

  // Verify blocked with missing GST evidence!
  await assert.rejects(
    verifyAndPostRazorpaySettlement({
      db, actorProfileId: 1, settlementId: ing.settlement.id, bankStatementRef: "HDFC-201-202", verificationDate: today,
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "settlement_exceptions_open",
  );

  // Also test duplicate webhook/import with different amount throws 409, identical replay returns duplicate:true
  const replay = await ingestRazorpaySettlementBatch({
    db,
    actorProfileId: 1,
    source: "webhook",
    providerSettlementId: "setl_gl_batch_1",
    utr: "HDFCRZPUTR01",
    settlementDate: today,
    grossCapturePaise: 300000,
    refundDeductionPaise: 0,
    feePaise: 6000,
    feeTaxPaise: 1080,
    items: [
      { entityType: "payment", providerEntityId: "pay_gl_201", providerOrderId: "order_gl_201", grossAmountPaise: 100000, feePaise: 2000, taxPaise: 360 },
      { entityType: "payment", providerEntityId: "pay_gl_202", providerOrderId: "order_gl_202", grossAmountPaise: 200000, feePaise: 4000, taxPaise: 720 },
    ],
  });
  assert.equal(replay.duplicate, true);

  // Zero GL settlements posted yet!
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entry_sources WHERE source_table='razorpay_settlements'").get().n, 0);

  // Resolve GST exception with authoritative Karnataka (29) GSTIN -> 1523 IGST Provisional ITC
  const detailBefore = await getAdminRazorpaySettlementDetail(db, ing.settlement.id);
  const gstExcId = detailBefore.exceptions[0].id;
  await resolveRazorpaySettlementException({
    db,
    actorProfileId: 1,
    exceptionId: gstExcId,
    resolutionAction: "gst_evidence_verified",
    reason: "Verified Razorpay Karnataka GSTIN 29AAHCR1234A1Z5 from tax invoice INV-RZP-01",
    supplierGstin: "29AAHCR1234A1Z5",
    taxInvoiceNumber: "INV-RZP-01",
    taxInvoiceDate: today,
  });

  // Concurrent verification calls: only 1 succeeds, second rejects cleanly without double-posting
  const [r1, r2] = await Promise.allSettled([
    verifyAndPostRazorpaySettlement({
      db, actorProfileId: 1, settlementId: ing.settlement.id, idempotencyKey: "ver-conc-a", bankStatementRef: "HDFC-CR-1001", verificationDate: today,
    }),
    verifyAndPostRazorpaySettlement({
      db, actorProfileId: 2, settlementId: ing.settlement.id, idempotencyKey: "ver-conc-b", bankStatementRef: "HDFC-CR-1002", verificationDate: today,
    }),
  ]);
  assert.equal([r1, r2].filter((r) => r.status === "fulfilled").length, 1);
  assert.equal([r1, r2].filter((r) => r.status === "rejected").length, 1);

  const jeLines = sqlite.prepare(`
    SELECT coa.code, jel.debit_paise AS d, jel.credit_paise AS c
    FROM journal_entry_lines jel
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    JOIN journal_entry_sources jes ON jes.journal_entry_id = jel.journal_entry_id
    WHERE jes.source_table = 'razorpay_settlements' AND jes.source_id = ?
    ORDER BY jel.line_number
  `).all(ing.settlement.id);
  assert.deepEqual(jeLines.map((l) => [l.code, l.d, l.c]), [
    ["1012", 292920, 0],
    ["5310", 6000, 0],
    ["1523", 1080, 0],
    ["1110", 0, 300000],
  ]);

  // GST ledger records provisional ITC (`expense_itc`), NEVER confirmed eligible ITC
  const gstRow = sqlite.prepare(`
    SELECT g.* FROM gst_tax_ledger g
    JOIN journal_entry_sources jes ON jes.journal_entry_id = g.journal_entry_id
    WHERE jes.source_table = 'razorpay_settlements' AND jes.source_id = ?
  `).get(ing.settlement.id);
  assert.equal(gstRow.direction, "input");
  assert.equal(gstRow.tax_event, "expense_itc");
  assert.equal(gstRow.itc_eligibility, "provisional");
  assert.equal(gstRow.igst_paise, 1080);
  assert.equal(gstRow.counterparty_gstin, "29AAHCR1234A1Z5");

  // Holdback check: Order 203 (150,000) still sits in Platform 1110 cleanly!
  overview = await getAdminRazorpaySettlementOverview(db);
  assert.equal(overview.summary.gl1110PlatformBalancePaise, 150000);
  assert.equal(overview.summary.unsettledCapturesCount, 1);
  assert.equal(overview.summary.reconciled1110, true);
  assert.equal(overview.summary.settledNetBankPaise, 292920);
  assert.equal(overview.summary.settledMdrFeePaise, 6000);
  assert.equal(overview.summary.settledFeeGstPaise, 1080);

  // Update GSTR-2B status post-verification (audit preserved, amounts immutable)
  const afterGstr2b = await updateSettlementGstr2bStatus({
    db, actorProfileId: 2, settlementId: ing.settlement.id, gstr2bStatus: "matched_gstr2b", taxInvoiceNumber: "INV-RZP-01B",
  });
  assert.equal(afterGstr2b.gstr2bStatus, "matched_gstr2b");
  assert.equal(afterGstr2b.netSettlementPaise, 292920);
});

test("Stage 2C.2E CSV import, Telangana intrastate 1521/1522 split, duplicate claim block, 5990/4330 variance, and negative net settlement", async (t) => {
  const { sqlite, db } = await setupStage2c2eDb(t, { enableGl: true });
  const today = istDateString();

  // Deliver Order 301 (100,000) -> linked return + full refund -> negative net settlement test + CSV import
  insertCapturedOnlineOrder(sqlite, { orderId: 301, orderNumber: "ORD-GL-301", vendorId: 1, totalPaise: 100000, paymentId: "pay_gl_301", rzpOrderId: "order_gl_301" });
  await captureOnlineOrderPayment({ db, orderId: 301, paymentId: "pay_gl_301", note: "cap 301" });

  // Order 302 (100,000) settled via CSV at 99,900 (-100 paise variance -> 5990) with Telangana (36) GSTIN explicit split (90 CGST + 90 SGST)
  insertCapturedOnlineOrder(sqlite, { orderId: 302, orderNumber: "ORD-GL-302", vendorId: 1, totalPaise: 100000, paymentId: "pay_gl_302", rzpOrderId: "order_gl_302" });
  await captureOnlineOrderPayment({ db, orderId: 302, paymentId: "pay_gl_302", note: "cap 302" });

  const csv = [
    "settlement_id,settlement_utr,settlement_date,entity_id,type,order_id,amount_paise,fee_paise,tax_paise,supplier_gstin,tax_invoice_number,cgst_paise,sgst_paise",
    `setl_csv_302,UTRCSV302,${today},pay_gl_302,payment,order_gl_302,99900,1000,180,36AAHCR1234A1Z5,INV-TS-01,90,90`,
  ].join("\n");
  const parsed = parseRazorpaySettlementCsv(csv);
  assert.equal(parsed.length, 1);

  const ing302 = await ingestRazorpaySettlementBatch({ db, actorProfileId: 1, source: "manual_csv", ...parsed[0] });
  assert.equal(ing302.settlement.gstTaxMode, "provisional_cgst_sgst_1521_1522");
  assert.equal(ing302.settlement.exceptionCount, 1); // -100 paise amount_mismatch

  const det302 = await getAdminRazorpaySettlementDetail(db, ing302.settlement.id);
  // Medium #1 regression: negative shortfall cannot be resolved to 4330 gain
  await assert.rejects(
    resolveRazorpaySettlementException({
      db,
      actorProfileId: 1,
      exceptionId: det302.exceptions[0].id,
      resolutionAction: "adjusted_to_4330",
      reason: "Invalid direction attempt",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "variance_direction_mismatch",
  );
  await resolveRazorpaySettlementException({
    db,
    actorProfileId: 1,
    exceptionId: det302.exceptions[0].id,
    resolutionAction: "adjusted_to_5990",
    reason: "Approved ₹1.00 gateway rounding shortfall write-off",
  });
  // Medium #2 regression: cannot reject settlement after 5990/4330 adjustment journal is posted
  await assert.rejects(
    rejectRazorpaySettlement({ db, actorProfileId: 1, settlementId: ing302.settlement.id, reason: "Late reject after adjustment" }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "settlement_has_posted_exception_journals",
  );

  await verifyAndPostRazorpaySettlement({
    db, actorProfileId: 2, settlementId: ing302.settlement.id, bankStatementRef: "HDFC-TS-302", verificationDate: today,
  });

  // Verify Order 302 lines hit 1521 + 1522 provisional CGST/SGST cleanly
  const je302 = sqlite.prepare(`
    SELECT coa.code, jel.debit_paise AS d, jel.credit_paise AS c
    FROM journal_entry_lines jel
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    JOIN journal_entry_sources jes ON jes.journal_entry_id = jel.journal_entry_id
    WHERE jes.source_table = 'razorpay_settlements' AND jes.source_id = ?
    ORDER BY jel.line_number
  `).all(ing302.settlement.id);
  assert.deepEqual(je302.map((l) => [l.code, l.d, l.c]), [
    ["1012", 98720, 0],
    ["5310", 1000, 0],
    ["1521", 90, 0],
    ["1522", 90, 0],
    ["1110", 0, 99900],
  ]);

  // Attempt duplicate settlement claim on pay_gl_302 -> flagged duplicate_claim and blocked
  const dupAttempt = await ingestRazorpaySettlementBatch({
    db,
    actorProfileId: 1,
    source: "manual_json",
    providerSettlementId: "setl_dup_302",
    utr: "UTRDUP302",
    settlementDate: today,
    grossCapturePaise: 100000,
    refundDeductionPaise: 0,
    feePaise: 0,
    feeTaxPaise: 0,
    items: [{ entityType: "payment", providerEntityId: "pay_gl_302", providerOrderId: "order_gl_302", grossAmountPaise: 100000 }],
  });
  assert.equal(dupAttempt.settlement.status, "exceptions_open");
  await rejectRazorpaySettlement({ db, actorProfileId: 1, settlementId: dupAttempt.settlement.id, reason: "Reject duplicate gateway claim batch" });

  // Order 301 captured (100,000), settled cleanly, then refunded (100,000) -> Negative net settlement (-100,236)
  await updateRazorpaySettlementConfig({ db, actorProfileId: 1, razorpaySupplierGstin: "29AAHCR1234A1Z5" });
  const ing301Cap = await ingestRazorpaySettlementBatch({
    db, actorProfileId: 1, source: "api_sync", providerSettlementId: "setl_301_cap", utr: "UTR301CAP", settlementDate: today,
    grossCapturePaise: 100000, refundDeductionPaise: 0, feePaise: 2000, feeTaxPaise: 360,
    items: [{ entityType: "payment", providerEntityId: "pay_gl_301", providerOrderId: "order_gl_301", grossAmountPaise: 100000, feePaise: 2000, taxPaise: 360 }],
  });
  await verifyAndPostRazorpaySettlement({
    db, actorProfileId: 1, settlementId: ing301Cap.settlement.id, bankStatementRef: "HDFC-301-CAP", verificationDate: today,
  });

  // Cancel 301 pre-delivery refund -> Platform Dr 2200 / Cr 1110 (100,000)
  const delPrepared = await prepareOnlineOrderDeliveryGlStatements({
    db, vendorId: 1, actorProfileId: 11, orderId: 301, orderNumber: "ORD-GL-301", entryDate: today,
    sellerGstin: "36AAAAA0000A1Z5", placeOfSupplyStateCode: "36", subtotalPaise: 90000,
    cgstPaise: 5000, sgstPaise: 5000, igstPaise: 0, taxPaise: 10000, deliveryFeePaise: 0, totalPaise: 100000, costPaise: 5000,
  });
  await db.batch([
    db.prepare("UPDATE orders SET delivery_status='delivered', order_status='completed' WHERE id=301"),
    ...delPrepared.statements,
  ]);
  sqlite.exec(`
    INSERT INTO sales_returns (id, return_number, credit_note_number, vendor_id, source_type, source_id, customer_profile_id, idempotency_key, return_category, refund_paise, status, created_by_profile_id)
    VALUES (701, 'SR-301', 'CN-301', 1, 'online', 301, 21, 'sr-301', 'post_delivery_return', 100000, 'completed', 11);
  `);
  const rf = await beginOrderRefund({
    db, orderId: 301, actorProfileId: 11, actorRole: "vendor", amountPaise: 100000, salesReturnId: 701, idempotencyKey: "rf-neg-301", reason: "Customer return",
  });
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_gl_301", providerRefundId: "rfnd_gl_301", refundReceipt: rf.refundReceipt, amountPaise: 100000, status: "processed", actorProfileId: 11,
  });

  // Negative net settlement (-100,236 debited from Company Bank 1012: 100,000 refund + 200 fee + 36 GST)
  const negSetl = await ingestRazorpaySettlementBatch({
    db, actorProfileId: 1, source: "api_sync", providerSettlementId: "setl_301_neg", utr: "UTR301NEG", settlementDate: today,
    grossCapturePaise: 0, refundDeductionPaise: 100000, feePaise: 200, feeTaxPaise: 36, netSettlementPaise: -100236,
    items: [{ entityType: "refund", providerEntityId: "rfnd_gl_301", providerOrderId: "order_gl_301", grossAmountPaise: -100000, feePaise: 200, taxPaise: 36 }],
  });
  await verifyAndPostRazorpaySettlement({
    db, actorProfileId: 1, settlementId: negSetl.settlement.id, bankStatementRef: "HDFC-DEBIT-301", verificationDate: today,
  });

  const negJe = sqlite.prepare(`
    SELECT coa.code, jel.debit_paise AS d, jel.credit_paise AS c
    FROM journal_entry_lines jel
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    JOIN journal_entry_sources jes ON jes.journal_entry_id = jel.journal_entry_id
    WHERE jes.source_table = 'razorpay_settlements' AND jes.source_id = ?
    ORDER BY jel.line_number
  `).all(negSetl.settlement.id);
  assert.deepEqual(negJe.map((l) => [l.code, l.d, l.c]), [
    ["1012", 0, 100236],
    ["5310", 200, 0],
    ["1523", 36, 0],
    ["1110", 100000, 0],
  ]);

  // Everything reconciled back to 0 on Platform 1110!
  const finalOverview = await getAdminRazorpaySettlementOverview(db);
  assert.equal(finalOverview.summary.gl1110PlatformBalancePaise, 0);
  assert.equal(finalOverview.summary.reconciled1110, true);
});

test("Stage 2C.2E security, DB trigger immutability, unexplained surplus block & accounting period enforcement", async (t) => {
  const { sqlite, db } = await setupStage2c2eDb(t, { enableGl: true });
  const today = istDateString();
  const periodCode = today.slice(0, 7);

  insertCapturedOnlineOrder(sqlite, { orderId: 401, orderNumber: "ORD-GL-401", vendorId: 1, totalPaise: 50000, paymentId: "pay_gl_401", rzpOrderId: "order_gl_401" });
  await captureOnlineOrderPayment({ db, orderId: 401, paymentId: "pay_gl_401", note: "cap 401" });
  await updateRazorpaySettlementConfig({ db, actorProfileId: 1, razorpaySupplierGstin: "29AAHCR1234A1Z5" });

  // Authorization check: vendor / customer blocked from Admin actions
  await assert.rejects(
    updateRazorpaySettlementConfig({ db, actorProfileId: 11, razorpaySupplierGstin: "29AAHCR1234A1Z5" }),
    (err) => err instanceof GlDomainError && err.status === 403,
  );

  // Unexplained surplus batch (header says 50500 capture vs 50000 line) creates unmatched_bank_credit exception & blocks verify
  const surplus = await ingestRazorpaySettlementBatch({
    db, actorProfileId: 1, source: "manual_json", providerSettlementId: "setl_surplus_401", utr: "UTRSUR401", settlementDate: today,
    grossCapturePaise: 50500, refundDeductionPaise: 0, feePaise: 500, feeTaxPaise: 90,
    items: [{ entityType: "payment", providerEntityId: "pay_gl_401", providerOrderId: "order_gl_401", grossAmountPaise: 50000, feePaise: 500, taxPaise: 90 }],
  });
  assert.equal(surplus.settlement.status, "exceptions_open");

  const detSurplus = await getAdminRazorpaySettlementDetail(db, surplus.settlement.id);
  assert.equal(detSurplus.exceptions[0].exceptionType, "unmatched_bank_credit");

  // Direct forged update to verified_posted blocked by DB trigger
  assert.throws(() => {
    sqlite.prepare("UPDATE razorpay_settlements SET status='verified_posted', bank_statement_ref='FORGE', verification_date=? WHERE id=?").run(today, surplus.settlement.id);
  });
  // Direct delete blocked by DB trigger
  assert.throws(() => {
    sqlite.prepare("DELETE FROM razorpay_settlements WHERE id=?").run(surplus.settlement.id);
  });

  // Resolve surplus explicitly to 4330 gain -> then test closed platform period blocks verify!
  await resolveRazorpaySettlementException({
    db, actorProfileId: 1, exceptionId: detSurplus.exceptions[0].id, resolutionAction: "adjusted_to_4330", reason: "Confirmed gateway bonus/gain adjustment",
  });

  const platformPeriod = sqlite.prepare("SELECT id FROM accounting_periods WHERE entity_scope='platform' AND period_code=?").get(periodCode);
  await transitionAccountingPeriodStatus({ db, periodId: platformPeriod.id, entityScope: "platform", vendorId: null, targetStatus: "soft_closed", actorProfileId: 1 });
  await assert.rejects(
    verifyAndPostRazorpaySettlement({
      db, actorProfileId: 1, settlementId: surplus.settlement.id, bankStatementRef: "HDFC-CLOSED-1", verificationDate: today,
    }),
    (err) => err instanceof GlDomainError && err.status === 409,
  );
  await transitionAccountingPeriodStatus({ db, periodId: platformPeriod.id, entityScope: "platform", vendorId: null, targetStatus: "open", actorProfileId: 1 });

  await verifyAndPostRazorpaySettlement({
    db, actorProfileId: 1, settlementId: surplus.settlement.id, bankStatementRef: "HDFC-OPEN-1", verificationDate: today,
  });
  // Immutable net settlement and items after verification
  assert.throws(() => {
    sqlite.prepare("UPDATE razorpay_settlements SET net_settlement_paise=1 WHERE id=?").run(surplus.settlement.id);
  });
  assert.throws(() => {
    sqlite.prepare("UPDATE razorpay_settlement_items SET gross_amount_paise=1 WHERE settlement_id=?").run(surplus.settlement.id);
  });
});
