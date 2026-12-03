import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createAccountingPeriod, transitionAccountingPeriodStatus } from "../lib/accounting-periods.ts";
import { seedDefaultChartOfAccounts } from "../lib/chart-of-accounts.ts";
import { listCustomerReceivables, listVendorReceivables, recordCustomerCreditCollection } from "../lib/customer-credit-collections.ts";
import { istDateString } from "../lib/date-controls.ts";
import { configurePlatformGlCutover, configureVendorGlCutover, getVendorCutoverConfig } from "../lib/gl-cutover.ts";
import { applyInventoryAdjustment, completeInventoryCount, InventoryAdjustmentError } from "../lib/inventory-adjustments.ts";
import {
  captureOnlineOrderPayment,
  prepareOnlineOrderReservation,
  releaseExpiredReservations,
  releaseOrderReservations,
} from "../lib/inventory-reservations.ts";
import { completeOfflineSale } from "../lib/offline-pos.ts";
import { beginOrderRefund, PaymentLifecycleError, reconcileProviderRefund } from "../lib/payment-lifecycle.ts";
import { prepareOnlineOrderDeliveryGlStatements, prepareOnlinePaymentCaptureGlStatements } from "../lib/sales-gl.ts";
import { processVendorSalesReturn, recordOfflineRefundPayout, SalesReturnError } from "../lib/sales-returns.ts";

class SqliteD1Statement {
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
    return { results: this.sqlite.prepare(this.sql).all(...this.values) };
  }

  async run() {
    const res = this.sqlite.prepare(this.sql).run(...this.values);
    return {
      success: true,
      meta: {
        changes: Number(res.changes),
        last_row_id: Number(res.lastInsertRowid),
      },
    };
  }
}

class SqliteD1Mock {
  constructor(sqlite) {
    this.sqlite = sqlite;
    this.beforeNextBatch = null;
  }

  prepare(sql) {
    return new SqliteD1Statement(this.sqlite, sql);
  }

  async batch(statements) {
    if (this.beforeNextBatch) {
      const hook = this.beforeNextBatch;
      this.beforeNextBatch = null;
      hook();
    }
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

const migrationSql = (relativePath) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8").replaceAll("--> statement-breakpoint", "");

async function setupStage2c2cDb(t, { enableGl = true, cutoverDate = "2026-11-01" } = {}) {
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
    CREATE TABLE delivery_agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL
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
    CREATE TABLE categories (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE expenses (id INTEGER PRIMARY KEY);
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      category_id INTEGER NOT NULL DEFAULT 1,
      hsn_code TEXT NOT NULL DEFAULT '3004',
      prescription_required INTEGER NOT NULL DEFAULT 0,
      drug_schedule TEXT NOT NULL DEFAULT 'OTC',
      governance_status TEXT NOT NULL DEFAULT 'approved',
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE purchase_orders (
      id INTEGER PRIMARY KEY,
      purchase_number TEXT NOT NULL,
      vendor_id INTEGER NOT NULL,
      supplier_id INTEGER NOT NULL,
      invoice_number TEXT NOT NULL DEFAULT '',
      invoice_date TEXT NOT NULL DEFAULT '',
      subtotal_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL DEFAULT 0,
      paid_paise INTEGER NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      status TEXT NOT NULL DEFAULT 'draft',
      created_by_profile_id INTEGER NOT NULL
    );
    CREATE TABLE purchase_order_items (
      id INTEGER PRIMARY KEY,
      purchase_order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      inventory_id INTEGER,
      batch_number TEXT NOT NULL DEFAULT '',
      expiry_date TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL DEFAULT 0,
      free_quantity INTEGER NOT NULL DEFAULT 0,
      received_quantity INTEGER NOT NULL DEFAULT 0,
      received_free_quantity INTEGER NOT NULL DEFAULT 0,
      purchase_price_paise INTEGER NOT NULL DEFAULT 0,
      sale_price_paise INTEGER NOT NULL DEFAULT 0,
      mrp_paise INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      line_total_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE purchase_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT UNIQUE NOT NULL,
      vendor_id INTEGER NOT NULL,
      purchase_order_id INTEGER NOT NULL,
      received_on TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      received_by_profile_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE purchase_receipt_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_receipt_id INTEGER NOT NULL,
      purchase_order_item_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      free_quantity INTEGER NOT NULL,
      purchase_price_paise INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      line_total_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE supplier_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_number TEXT UNIQUE NOT NULL,
      vendor_id INTEGER NOT NULL,
      supplier_id INTEGER NOT NULL,
      purchase_order_id INTEGER NOT NULL,
      debit_note_number TEXT UNIQUE NOT NULL,
      reason TEXT NOT NULL,
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      created_by_profile_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE supplier_return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_return_id INTEGER NOT NULL,
      purchase_order_item_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      free_quantity INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      amount_paise INTEGER NOT NULL,
      disposition TEXT NOT NULL DEFAULT 'returned_to_supplier'
    );
    CREATE TABLE pharmacy_inventory (
      id INTEGER PRIMARY KEY,
      vendor_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      purchase_price_paise INTEGER NOT NULL DEFAULT 0,
      sale_price_paise INTEGER NOT NULL,
      mrp_paise INTEGER NOT NULL DEFAULT 0,
      quantity INTEGER NOT NULL DEFAULT 0,
      free_quantity INTEGER NOT NULL DEFAULT 0,
      reserved_quantity INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0,
      quarantine_status TEXT NOT NULL DEFAULT 'available',
      cold_chain_status TEXT NOT NULL DEFAULT 'not_applicable',
      active INTEGER NOT NULL DEFAULT 1,
      last_counted_at TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      order_number TEXT NOT NULL UNIQUE,
      customer_profile_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      invoice_id INTEGER,
      subtotal_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      delivery_fee_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL,
      payment_method TEXT NOT NULL,
      payment_status TEXT NOT NULL DEFAULT 'pending',
      delivery_method TEXT NOT NULL DEFAULT 'urmed',
      order_status TEXT NOT NULL DEFAULT 'awaiting_payment',
      delivery_status TEXT NOT NULL DEFAULT 'awaiting_confirmation',
      inventory_status TEXT NOT NULL DEFAULT 'reserved',
      razorpay_payment_id TEXT NOT NULL DEFAULT '',
      place_of_supply_state_code TEXT NOT NULL DEFAULT '36',
      customer_name TEXT NOT NULL DEFAULT 'Test Customer',
      delivery_address TEXT NOT NULL DEFAULT 'Hyderabad',
      reservation_expires_at TEXT,
      captured_at TEXT,
      delivered_at TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      product_name TEXT NOT NULL DEFAULT 'Med',
      batch_number TEXT NOT NULL DEFAULT 'B-1',
      expiry_date TEXT NOT NULL DEFAULT '2029-12-31',
      quantity INTEGER NOT NULL,
      unit_price_paise INTEGER NOT NULL,
      gst_percent INTEGER NOT NULL DEFAULT 5,
      hsn_code TEXT NOT NULL DEFAULT '3004',
      discount_paise INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0,
      line_total_paise INTEGER NOT NULL,
      unit_cost_paise INTEGER NOT NULL DEFAULT 0,
      cost_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE inventory_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      order_item_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT NOT NULL,
      committed_at TEXT,
      committed_by_profile_id INTEGER,
      released_at TEXT,
      status_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE offline_prescriptions (
      id INTEGER PRIMARY KEY,
      vendor_id INTEGER NOT NULL,
      customer_profile_id INTEGER,
      patient_name TEXT NOT NULL DEFAULT 'Patient',
      patient_address TEXT NOT NULL DEFAULT 'Address',
      prescriber_name TEXT NOT NULL DEFAULT 'Dr Rao',
      prescriber_address TEXT NOT NULL DEFAULT 'Clinic',
      status TEXT NOT NULL DEFAULT 'approved'
    );
    CREATE TABLE offline_prescription_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      offline_prescription_id INTEGER NOT NULL,
      decision TEXT NOT NULL DEFAULT 'approved'
    );
    CREATE TABLE offline_prescription_review_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      quantity_approved INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE offline_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL,
      customer_profile_id INTEGER,
      customer_name TEXT NOT NULL DEFAULT 'Walk-in customer',
      customer_phone TEXT NOT NULL DEFAULT '',
      offline_prescription_id INTEGER,
      idempotency_key TEXT NOT NULL DEFAULT '',
      request_fingerprint TEXT NOT NULL DEFAULT '',
      gross_paise INTEGER NOT NULL DEFAULT 0,
      subtotal_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL,
      payment_mode TEXT NOT NULL DEFAULT 'cash',
      buyer_gstin TEXT NOT NULL DEFAULT '',
      place_of_supply_state_code TEXT NOT NULL DEFAULT '36',
      created_by_profile_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE offline_sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      offline_sale_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      batch_number TEXT NOT NULL DEFAULT 'B-1',
      expiry_date TEXT NOT NULL DEFAULT '2029-12-31',
      quantity INTEGER NOT NULL,
      product_name TEXT NOT NULL DEFAULT '',
      unit_price_paise INTEGER NOT NULL,
      gst_percent INTEGER NOT NULL DEFAULT 0,
      hsn_code TEXT NOT NULL DEFAULT '',
      mrp_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0,
      prescription_required INTEGER NOT NULL DEFAULT 0,
      drug_schedule TEXT NOT NULL DEFAULT 'OTC',
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      line_total_paise INTEGER NOT NULL,
      unit_cost_paise INTEGER NOT NULL DEFAULT 0,
      cost_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE offline_sale_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      offline_sale_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      actor_profile_id INTEGER NOT NULL,
      request_fingerprint TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL,
      source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      credit_note_number TEXT NOT NULL UNIQUE,
      gross_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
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
      gross_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      cost_paise INTEGER NOT NULL DEFAULT 0,
      amount_paise INTEGER NOT NULL
    );
    CREATE TABLE tax_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL,
      source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,
      source_number TEXT NOT NULL DEFAULT '',
      seller_name TEXT NOT NULL DEFAULT '',
      seller_address TEXT NOT NULL DEFAULT '',
      seller_email TEXT NOT NULL DEFAULT '',
      seller_gstin TEXT NOT NULL DEFAULT '',
      buyer_name TEXT NOT NULL DEFAULT '',
      buyer_address TEXT NOT NULL DEFAULT '',
      buyer_gstin TEXT NOT NULL DEFAULT '',
      place_of_supply_state_code TEXT NOT NULL DEFAULT '36',
      payment_mode TEXT NOT NULL DEFAULT 'cash',
      currency TEXT NOT NULL DEFAULT 'INR',
      gross_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      subtotal_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0,
      delivery_fee_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL DEFAULT 0,
      snapshot_version INTEGER NOT NULL DEFAULT 1,
      issued_by_profile_id INTEGER,
      issued_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE tax_invoice_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      line_number INTEGER NOT NULL,
      source_item_id INTEGER NOT NULL,
      product_name TEXT NOT NULL DEFAULT '',
      hsn_code TEXT NOT NULL DEFAULT '',
      batch_number TEXT NOT NULL DEFAULT '',
      expiry_date TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL,
      unit_price_paise INTEGER NOT NULL,
      gross_paise INTEGER NOT NULL,
      discount_paise INTEGER NOT NULL,
      taxable_paise INTEGER NOT NULL,
      gst_percent INTEGER NOT NULL,
      cgst_paise INTEGER NOT NULL,
      sgst_paise INTEGER NOT NULL,
      igst_paise INTEGER NOT NULL,
      line_total_paise INTEGER NOT NULL
    );
    CREATE TRIGGER tax_invoices_populate_lines
    AFTER INSERT ON tax_invoices
    BEGIN
      INSERT INTO tax_invoice_lines (invoice_id, line_number, source_item_id, product_name, hsn_code, batch_number, expiry_date, quantity, unit_price_paise, gross_paise, discount_paise, taxable_paise, gst_percent, cgst_paise, sgst_paise, igst_paise, line_total_paise)
      SELECT NEW.id, (SELECT COUNT(*) FROM offline_sale_items prior WHERE prior.offline_sale_id=item.offline_sale_id AND prior.id<=item.id), item.id, item.product_name, item.hsn_code, item.batch_number, item.expiry_date, item.quantity, item.unit_price_paise, item.unit_price_paise*item.quantity, item.discount_paise, item.taxable_paise, item.gst_percent, item.cgst_paise, item.sgst_paise, item.igst_paise, item.line_total_paise
      FROM offline_sale_items item WHERE NEW.source_type='offline_sale' AND item.offline_sale_id=NEW.source_id;
    END;
    CREATE TABLE statutory_register_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      register_type TEXT NOT NULL,
      serial_number TEXT NOT NULL,
      product_id INTEGER,
      batch_number TEXT NOT NULL DEFAULT '',
      quantity_supplied INTEGER NOT NULL DEFAULT 0,
      source_type TEXT NOT NULL DEFAULT '',
      source_id INTEGER NOT NULL DEFAULT 0,
      UNIQUE(vendor_id, register_type, serial_number)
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
      reason TEXT NOT NULL DEFAULT '',
      actor_profile_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      account_code TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      debit_paise INTEGER NOT NULL,
      credit_paise INTEGER NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id INTEGER NOT NULL,
      created_by_profile_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER,
      actor_profile_id INTEGER,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      before_json TEXT NOT NULL DEFAULT '{}',
      after_json TEXT NOT NULL DEFAULT '{}',
      reason TEXT NOT NULL DEFAULT '',
      request_id TEXT NOT NULL DEFAULT '',
      previous_event_hash TEXT NOT NULL DEFAULT '',
      event_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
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
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS customer_credit_collections (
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
  `);
  sqlite.exec(migrationSql("../drizzle/0051_stage2c_gl_foundation.sql"));
  sqlite.exec(migrationSql("../drizzle/0052_stage2c2a_gl_hardening.sql"));
  sqlite.exec(migrationSql("../drizzle/0053_stage2c2b_procurement_gst_gl.sql"));
  sqlite.exec(migrationSql("../drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql"));
  sqlite.exec(migrationSql("../drizzle/0055_stage2c2c_accounting_remediation.sql"));

  sqlite.exec(`
    INSERT INTO account_profiles (id, auth_user_id, name, email, phone, role, status) VALUES
      (1, 'admin-1', 'Company Owner Admin', 'admin@urmed.test', '9000000001', 'admin', 'active'),
      (11, 'vendor-1', 'Pharmacy Operator', 'vendor1@urmed.test', '9000000011', 'vendor', 'active'),
      (21, 'cust-1', 'Rohan Sharma', 'rohan@urmed.test', '9876543210', 'customer', 'active');
    INSERT INTO vendors (id, profile_id, business_name, gst_number) VALUES
      (1, 11, 'CareMed Pharmacy', '36AAAAA0000A1Z5'),
      (2, 11, 'Secondary Legacy Pharmacy', '27BBBBB0000B1Z5');
    INSERT INTO vendor_licences (vendor_id) VALUES (1), (2);
    INSERT INTO pharmacists (vendor_id) VALUES (1), (2);
    INSERT INTO categories (id, name, active) VALUES (1, 'Tablets', 1);
    INSERT INTO products (id, name, category_id, hsn_code, prescription_required, drug_schedule, governance_status, active) VALUES
      (1, 'Amoxicillin 500mg', 1, '3004', 0, 'OTC', 'approved', 1),
      (2, 'Paracetamol 650mg', 1, '3004', 0, 'OTC', 'approved', 1);
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, free_quantity, reserved_quantity, gst_percent, quarantine_status, cold_chain_status, active) VALUES
      (100, 1, 1, 'B-MIX-1', '2029-12-31', 10000, 20000, 22000, 6, 2, 0, 5, 'available', 'not_applicable', 1),
      (101, 1, 2, 'B-FREE-1', '2029-12-31', 5000, 10000, 12000, 4, 4, 0, 5, 'available', 'not_applicable', 1),
      (200, 2, 1, 'B-LEG-1', '2029-12-31', 10000, 20000, 22000, 5, 1, 0, 5, 'available', 'not_applicable', 1);
  `);

  const db = new SqliteD1Mock(sqlite);
  await seedDefaultChartOfAccounts(db);

  const currentPeriodCode = istDateString().slice(0, 7);
  await createAccountingPeriod({
    db,
    entityScope: "vendor",
    vendorId: 1,
    periodCode: currentPeriodCode,
    actorProfileId: 1,
  });
  await createAccountingPeriod({
    db,
    entityScope: "platform",
    vendorId: null,
    periodCode: currentPeriodCode,
    actorProfileId: 1,
  });

  if (enableGl) {
    await configureVendorGlCutover({
      db,
      vendorId: 1,
      glEnabled: true,
      cutoverDate,
      actorProfileId: 1,
      approvalNote: "Stage 2C.2C test GL activation",
    });
    await configurePlatformGlCutover({
      db,
      glEnabled: true,
      cutoverDate,
      actorProfileId: 1,
      approvalNote: "Stage 2C.2C test platform GL activation",
    });
  }

  t.after(() => sqlite.close());
  return { sqlite, db };
}

function journalRowsForSource(sqlite, sourceTable, sourceId, postingEvent) {
  const je = sqlite.prepare(`
    SELECT je.*
    FROM journal_entries je
    JOIN journal_entry_sources s ON s.journal_entry_id = je.id
    WHERE s.source_table = ? AND s.source_id = ? AND s.posting_event = ?
  `).get(sourceTable, sourceId, postingEvent);
  if (!je) return null;
  const lines = sqlite.prepare(`
    SELECT coa.code AS accountCode, l.debit_paise AS debitPaise, l.credit_paise AS creditPaise,
      l.party_type AS partyType, l.party_id AS partyId, l.tax_component AS taxComponent
    FROM journal_entry_lines l
    JOIN chart_of_accounts coa ON coa.id = l.account_id
    WHERE l.journal_entry_id = ?
    ORDER BY l.line_number ASC
  `).all(je.id).map((r) => ({ ...r }));
  const gst = sqlite.prepare("SELECT * FROM gst_tax_ledger WHERE journal_entry_id = ?").all(je.id).map((r) => ({ ...r }));
  return { je: { ...je }, lines, gst };
}

test("Stage 2C.2C default GL cutover remains disabled and legacy mode routes cleanly to ledger_entries", async (t) => {
  const { sqlite, db } = await setupStage2c2cDb(t, { enableGl: false });
  const cfg = await getVendorCutoverConfig(db, 1);
  assert.equal(cfg, null);

  const sale = await completeOfflineSale({
    database: db,
    vendorId: 1,
    actorProfileId: 11,
    body: {
      idempotencyKey: "leg-pos-001",
      paymentMode: "cash",
      placeOfSupplyStateCode: "36",
      items: [{ productId: 1, quantity: 2 }],
    },
  });
  assert.equal(sale.replayed, false);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gst_tax_ledger").get().n, 0);
  const legRows = sqlite.prepare("SELECT account_code, debit_paise, credit_paise FROM ledger_entries WHERE reference_type='offline_sale'").all();
  assert.equal(legRows.length, 4);

  await applyInventoryAdjustment({
    db, vendorId: 1, actorProfileId: 11, inventoryId: 100, expectedQuantity: 4, quantityDelta: -1,
    reasonCode: "damage", notes: "Legacy crushed strip", idempotencyKey: "leg-adj-001",
  });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries").get().n, 0);
  assert.ok(sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE reference_type='inventory_adjustment'").get().n === 2);
});

test("Stage 2C.2C GL counter POS paid-first + free stock, split GST, credit AR, credit collection & replay", async (t) => {
  const { sqlite, db } = await setupStage2c2cDb(t, { enableGl: true, cutoverDate: "2026-01-01" });

  // 1) Intrastate cash POS sale: 3 units from B-MIX-1 (4 paid @10000 + 2 free @0 -> 3 paid consumed -> COGS 30000)
  const cashSale = await completeOfflineSale({
    database: db,
    vendorId: 1,
    actorProfileId: 11,
    body: {
      idempotencyKey: "gl-pos-cash-001",
      paymentMode: "cash",
      placeOfSupplyStateCode: "36",
      items: [{ productId: 1, quantity: 3 }],
    },
  });
  assert.equal(cashSale.replayed, false);
  const cashJe = journalRowsForSource(sqlite, "offline_sales", cashSale.receipt.id, "offline_sale_completed");
  assert.equal(cashJe.je.status, "posted");
  assert.equal(cashJe.je.total_debit_paise, cashJe.je.total_credit_paise);
  assert.deepEqual(
    cashJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["1011", 63000, 0],
      ["4120", 0, 60000],
      ["2310", 0, 1500],
      ["2320", 0, 1500],
      ["5011", 30000, 0],
      ["1310", 0, 30000],
    ],
  );
  assert.equal(cashJe.gst.length, 1);
  assert.equal(cashJe.gst[0].tax_event, "sale_invoice");
  assert.equal(cashJe.gst[0].supply_type, "intrastate");
  assert.equal(cashJe.gst[0].cgst_paise, 1500);
  assert.equal(cashJe.gst[0].sgst_paise, 1500);

  // Replay must return same receipt with zero new JEs
  const replayed = await completeOfflineSale({
    database: db,
    vendorId: 1,
    actorProfileId: 11,
    body: {
      idempotencyKey: "gl-pos-cash-001",
      paymentMode: "cash",
      placeOfSupplyStateCode: "36",
      items: [{ productId: 1, quantity: 3 }],
    },
  });
  assert.equal(replayed.replayed, true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries").get().n, 1);

  // 2) Interstate credit POS sale: remaining 3 units (1 paid @10000 + 2 free @0 -> COGS only 10000!)
  const creditSale = await completeOfflineSale({
    database: db,
    vendorId: 1,
    actorProfileId: 11,
    body: {
      idempotencyKey: "gl-pos-credit-001",
      paymentMode: "credit",
      customerProfileId: 21,
      placeOfSupplyStateCode: "27",
      buyerGstin: "27CCCCC0000C1Z5",
      items: [{ productId: 1, quantity: 3 }],
    },
  });
  const creditJe = journalRowsForSource(sqlite, "offline_sales", creditSale.receipt.id, "offline_sale_completed");
  assert.deepEqual(
    creditJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise, l.partyType, l.partyId]),
    [
      ["1210", 63000, 0, "customer", 21],
      ["4120", 0, 60000, "", null],
      ["2330", 0, 3000, "", null],
      ["5011", 10000, 0, "", null],
      ["1310", 0, 10000, "", null],
    ],
  );
  assert.equal(creditJe.gst[0].supply_type, "interstate");
  assert.equal(creditJe.gst[0].igst_paise, 3000);
  assert.equal(creditJe.gst[0].counterparty_gstin, "27CCCCC0000C1Z5");

  // Physical shelf now has 0 units; vendor 1 ledger_entries count MUST remain 0!
  const invRow = sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE id=100").get();
  assert.equal(invRow.quantity, 0);
  assert.equal(invRow.free_quantity, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE vendor_id=1").get().n, 0);

  // 3) Collect partial payment 21000 UPI -> 1013 Dr / 1210 Cr
  const today = istDateString();
  const col = await recordCustomerCreditCollection({
    db,
    vendorId: 1,
    actorProfileId: 11,
    todayIso: today,
    body: {
      offlineSaleId: creditSale.receipt.id,
      amountPaise: 21000,
      paymentMode: "upi",
      referenceNumber: "UTR-POS-1",
      collectionDate: today,
      idempotencyKey: "gl-ar-col-001",
    },
  });
  const colJe = journalRowsForSource(sqlite, "customer_credit_collections", col.collection.id, "customer_credit_collected");
  assert.deepEqual(
    colJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise, l.partyType, l.partyId]),
    [
      ["1013", 21000, 0, "", null],
      ["1210", 0, 21000, "customer", 21],
    ],
  );
  assert.equal((await listCustomerReceivables(db, 21)).totalOutstandingPaise, 42000);
  assert.equal((await listVendorReceivables(db, 1)).receivables[0].outstandingPaise, 42000);
});

test("Stage 2C.2C GL sales returns (saleable mixed paid/free, damaged/expired quarantine, AR offset & counter refund payouts)", async (t) => {
  const { sqlite, db } = await setupStage2c2cDb(t, { enableGl: true, cutoverDate: "2026-01-01" });
  const today = istDateString();

  // Cash sale of 3 units from B-MIX-1 (4 paid + 2 free -> all 3 paid consumed -> cost 30000)
  const cashSale = await completeOfflineSale({
    database: db, vendorId: 1, actorProfileId: 11,
    body: { idempotencyKey: "ret-cash-sale", paymentMode: "cash", placeOfSupplyStateCode: "36", items: [{ productId: 1, quantity: 3 }] },
  });
  // Credit sale of remaining 3 units (1 paid + 2 free -> cost 10000, free = 2)
  const creditSale = await completeOfflineSale({
    database: db, vendorId: 1, actorProfileId: 11,
    body: {
      idempotencyKey: "ret-credit-sale", paymentMode: "credit", customerProfileId: 21,
      placeOfSupplyStateCode: "27", items: [{ productId: 1, quantity: 3 }],
    },
  });
  // Partial AR collection of 50000 leaves 13000 open AR on creditSale (total 63000)
  await recordCustomerCreditCollection({
    db, vendorId: 1, actorProfileId: 11, todayIso: today,
    body: {
      offlineSaleId: creditSale.receipt.id, amountPaise: 50000, paymentMode: "cash",
      collectionDate: today, idempotencyKey: "ret-col-50k",
    },
  });

  // Partial return of 1 unit (sealed) from cashSale -> 2120 payable 21000 -> payout 10000 cash + 11000 UPI
  const cashRet = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: cashSale.receipt.id,
    inventoryId: 100, quantity: 1, condition: "sealed", reason: "Customer bought extra strip",
    idempotencyKey: "gl-ret-cash-1", todayIso: today,
  });
  assert.equal(cashRet.costPaise, 10000);
  const cashRetJe = journalRowsForSource(sqlite, "sales_returns", cashRet.returnId, "sales_return_completed");
  assert.deepEqual(
    cashRetJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["4220", 20000, 0],
      ["2310", 500, 0],
      ["2320", 500, 0],
      ["2120", 0, 21000],
      ["1310", 10000, 0],
      ["5011", 0, 10000],
    ],
  );
  assert.equal(cashRetJe.gst[0].tax_event, "credit_note_sale");

  // Full return of all 3 units (1 paid + 2 free, sealed) from creditSale -> offsets 13000 open AR first, 50000 to 2120!
  // Also must restore 2 free units + 1 paid unit on inventory_id=100!
  const creditRet = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: creditSale.receipt.id,
    inventoryId: 100, quantity: 3, condition: "sealed", reason: "Full return on mixed paid+free credit",
    idempotencyKey: "gl-ret-credit-all", todayIso: today,
  });
  assert.equal(creditRet.costPaise, 10000);
  assert.equal(creditRet.receivableOffsetPaise, 13000);
  const creditRetJe = journalRowsForSource(sqlite, "sales_returns", creditRet.returnId, "sales_return_completed");
  assert.deepEqual(
    creditRetJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise, l.partyType, l.partyId]),
    [
      ["4220", 60000, 0, "", null],
      ["2330", 3000, 0, "", null],
      ["1210", 0, 13000, "customer", 21],
      ["2120", 0, 50000, "", null],
      ["1310", 10000, 0, "", null],
      ["5011", 0, 10000, "", null],
    ],
  );
  const afterRestock = sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE id=100").get();
  assert.equal(afterRestock.quantity, 4); // 1 from cashRet + 3 from creditRet
  assert.equal(afterRestock.free_quantity, 2); // 2 free units restored cleanly!

  // Offline counter refund payout against creditRet: cap is 63000 - 13000 = 50000!
  await assert.rejects(
    recordOfflineRefundPayout({
      db, vendorId: 1, actorProfileId: 11, salesReturnId: creditRet.returnId,
      amountPaise: 50001, paymentMode: "cash", payoutDate: today, idempotencyKey: "rpout-over-001",
    }),
    (err) => err instanceof SalesReturnError && err.status === 409,
  );
  const payout = await recordOfflineRefundPayout({
    db, vendorId: 1, actorProfileId: 11, salesReturnId: creditRet.returnId,
    amountPaise: 50000, paymentMode: "upi", referenceNumber: "UPI-REF-99", payoutDate: today,
    idempotencyKey: "rpout-exact-001",
  });
  assert.equal(payout.replayed, false);
  const rpJe = journalRowsForSource(sqlite, "refund_payouts", payout.payout.id, "refund_payout_completed");
  assert.deepEqual(
    rpJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2120", 50000, 0],
      ["1013", 0, 50000],
    ],
  );
  // Concurrent / second payout rejected by refund_payouts_insert_guard / validation
  await assert.rejects(
    recordOfflineRefundPayout({
      db, vendorId: 1, actorProfileId: 11, salesReturnId: creditRet.returnId,
      amountPaise: 1, paymentMode: "cash", payoutDate: today, idempotencyKey: "rpout-second-001",
    }),
    (err) => err instanceof SalesReturnError && err.status === 409,
  );
  // Payout table immutability check
  assert.throws(() => sqlite.prepare("UPDATE refund_payouts SET amount_paise=1 WHERE id=?").run(payout.payout.id), /refund_payouts_immutable/);

  // Damaged return on remaining 1 unit of cashSale -> 1320 intake + 5110 impairment, ZERO 5130 ITC reversal!
  const dmgRet = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: cashSale.receipt.id,
    inventoryId: 100, quantity: 1, condition: "damaged", reason: "Crushed blister pack",
    idempotencyKey: "gl-ret-dmg-1", todayIso: today,
  });
  const dmgJe = journalRowsForSource(sqlite, "sales_returns", dmgRet.returnId, "sales_return_completed");
  assert.deepEqual(
    dmgJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["4220", 20000, 0],
      ["2310", 500, 0],
      ["2320", 500, 0],
      ["2120", 0, 21000],
      ["1320", 10000, 0],
      ["5011", 0, 10000],
      ["5110", 10000, 0],
      ["1320", 0, 10000],
    ],
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gst_tax_ledger WHERE tax_event='itc_reversal'").get().n, 0);
});

test("Stage 2C.2C GL online prepaid capture, delivery revenue/COGS/GST, pre-delivery cancel, linked refund & fail-closed guards", async (t) => {
  const { sqlite, db } = await setupStage2c2cDb(t, { enableGl: true, cutoverDate: "2026-01-01" });
  const today = istDateString();
  const futureExpiry = new Date(Date.now() + 900_000).toISOString();

  // Order #1: Prepaid online delivery (2 units @ 20000 sale, 10000 cost, 5% GST = 2000 + ₹39 delivery fee = 45900)
  sqlite.exec(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, inventory_status, reservation_expires_at, place_of_supply_state_code)
    VALUES (901, 'ORD-GL-901', 21, 1, 40000, 2000, 3900, 45900, 'online', 'pending', 'urmed', 'awaiting_payment', 'awaiting_confirmation', 'reserved', '${futureExpiry}', '36');
    INSERT INTO order_items (id, order_id, inventory_id, product_id, quantity, paid_quantity, free_quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise, unit_cost_paise, cost_paise)
    VALUES (9001, 901, 100, 1, 2, 2, 0, 20000, 40000, 1000, 1000, 0, 42000, 10000, 20000);
    INSERT INTO inventory_reservations (order_id, order_item_id, vendor_id, inventory_id, quantity, paid_quantity, free_quantity, status, expires_at)
    VALUES (901, 9001, 1, 100, 2, 2, 0, 'active', '${futureExpiry}');
  `);

  const cap = await captureOnlineOrderPayment({
    db, orderId: 901, paymentId: "pay_gl_901", note: "Captured online 901",
  });
  assert.equal(cap.committed, true);
  const capPlatformJe = journalRowsForSource(sqlite, "orders", 901, "online_payment_capture");
  assert.equal(capPlatformJe.je.entity_scope, "platform");
  assert.deepEqual(
    capPlatformJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["1110", 45900, 0],
      ["2200", 0, 45900],
    ],
  );
  const capVendorJe = journalRowsForSource(sqlite, "orders", 901, "online_payment_capture_vendor");
  assert.equal(capVendorJe.je.entity_scope, "vendor");
  assert.deepEqual(
    capVendorJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2200", 45900, 0],
      ["2110", 0, 45900],
    ],
  );

  // Delivery revenue + split Output GST + delivery fee (0 GST pending OD-06) + COGS
  const delPrepared = await prepareOnlineOrderDeliveryGlStatements({
    db, vendorId: 1, actorProfileId: 11, orderId: 901, orderNumber: "ORD-GL-901", entryDate: today,
    sellerGstin: "36AAAAA0000A1Z5", placeOfSupplyStateCode: "36", subtotalPaise: 40000,
    cgstPaise: 1000, sgstPaise: 1000, igstPaise: 0, taxPaise: 2000, deliveryFeePaise: 3900,
    totalPaise: 45900, costPaise: 20000,
  });
  await db.batch([
    db.prepare("UPDATE orders SET delivery_status='delivered', order_status='completed' WHERE id=901"),
    ...delPrepared.statements,
  ]);
  const delJe = journalRowsForSource(sqlite, "orders", 901, "online_order_delivered");
  assert.deepEqual(
    delJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2110", 45900, 0],
      ["4110", 0, 40000],
      ["2310", 0, 1000],
      ["2320", 0, 1000],
      ["4310", 0, 3900],
      ["5011", 20000, 0],
      ["1310", 0, 20000],
    ],
  );
  assert.equal(delJe.gst[0].tax_event, "sale_invoice");
  assert.equal(delJe.gst[0].taxable_paise, 40000);

  // Standalone post-delivery goodwill refund MUST fail closed (409 OD-06) BEFORE Razorpay
  await assert.rejects(
    beginOrderRefund({
      db, orderId: 901, actorProfileId: 11, actorRole: "vendor",
      amountPaise: 5000, idempotencyKey: "goodwill-blocked-gl", reason: "Goodwill partial refund",
    }),
    (err) => err instanceof PaymentLifecycleError && err.status === 409 && /OD-06/i.test(err.message),
  );

  // Linked partial return on 1 unit (21000) + linked provider refund -> 2120 Dr / 1110 Cr cleanly
  const onlineRet = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 11, sourceType: "online", sourceId: 901,
    inventoryId: 100, quantity: 1, condition: "sealed", reason: "Customer returned 1 online strip",
    idempotencyKey: "online-ret-901", todayIso: today,
  });
  const linkedRf = await beginOrderRefund({
    db, orderId: 901, actorProfileId: 11, actorRole: "vendor",
    amountPaise: onlineRet.refundPaise, salesReturnId: onlineRet.returnId,
    idempotencyKey: "linked-rf-901", reason: "Refund for online return",
  });
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_gl_901", providerRefundId: "rfnd_gl_901",
    refundReceipt: linkedRf.refundReceipt, amountPaise: onlineRet.refundPaise,
    status: "processed", actorProfileId: 11,
  });
  const linkedJe = journalRowsForSource(sqlite, "payment_refunds", linkedRf.id, "provider_refund_processed");
  assert.equal(linkedJe.je.entity_scope, "vendor");
  assert.deepEqual(
    linkedJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2120", 21000, 0],
      ["2200", 0, 21000],
    ],
  );
  const linkedPlatformJe = journalRowsForSource(sqlite, "payment_refunds", linkedRf.id, "provider_refund_processed_platform");
  assert.equal(linkedPlatformJe.je.entity_scope, "platform");
  assert.deepEqual(
    linkedPlatformJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2200", 21000, 0],
      ["1110", 0, 21000],
    ],
  );

  // Order #2: Pre-delivery full cancellation of paid order with mixed paid (1) + free (1) stock -> restores free_quantity!
  // On B-FREE-1 (id=101, 4 qty, 4 free -> cost 0), create pre-delivery paid order 902 of 2 units @10000
  sqlite.exec(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, inventory_status, razorpay_payment_id, place_of_supply_state_code)
    VALUES (902, 'ORD-GL-902', 21, 1, 20000, 1000, 0, 21000, 'online', 'paid', 'urmed', 'placed', 'awaiting_confirmation', 'committed', 'pay_gl_902', '36');
    INSERT INTO order_items (id, order_id, inventory_id, product_id, quantity, paid_quantity, free_quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise, unit_cost_paise, cost_paise)
    VALUES (9002, 902, 101, 2, 2, 0, 2, 10000, 20000, 500, 500, 0, 21000, 0, 0);
    UPDATE pharmacy_inventory SET quantity = quantity - 2, free_quantity = free_quantity - 2 WHERE id = 101;
  `);
  await db.batch((await prepareOnlinePaymentCaptureGlStatements({
    db, vendorId: 1, actorProfileId: 21, orderId: 902, orderNumber: "ORD-GL-902",
    entryDate: today, totalPaise: 21000, paymentId: "pay_gl_902",
  })).statements);

  const cancelRf = await beginOrderRefund({
    db, orderId: 902, actorProfileId: 21, actorRole: "customer",
    reason: "Customer cancelled before pharmacy acceptance", idempotencyKey: "cancel-902",
  });
  const sr902 = sqlite.prepare("SELECT return_category FROM sales_returns WHERE id=?").get(cancelRf.salesReturnId);
  assert.equal(sr902.return_category, "pre_delivery_cancel");
  const inv101AfterCancel = sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE id=101").get();
  assert.equal(inv101AfterCancel.quantity, 4);
  assert.equal(inv101AfterCancel.free_quantity, 4); // Free quantity restored!

  await reconcileProviderRefund({
    db, providerPaymentId: "pay_gl_902", providerRefundId: "rfnd_gl_902",
    refundReceipt: cancelRf.refundReceipt, amountPaise: 21000, status: "processed", actorProfileId: null,
  });
  const cancelJe = journalRowsForSource(sqlite, "payment_refunds", cancelRf.id, "provider_refund_processed");
  assert.equal(cancelJe.je.entity_scope, "vendor");
  assert.deepEqual(
    cancelJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2110", 21000, 0],
      ["2200", 0, 21000],
    ],
  );
  const cancelPlatformJe = journalRowsForSource(sqlite, "payment_refunds", cancelRf.id, "provider_refund_processed_platform");
  assert.equal(cancelPlatformJe.je.entity_scope, "platform");
  assert.deepEqual(
    cancelPlatformJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2200", 21000, 0],
      ["1110", 0, 21000],
    ],
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gst_tax_ledger WHERE journal_entry_id=?").get(cancelJe.je.id).n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE vendor_id=1").get().n, 0);
});

test("Stage 2C.2C GL inventory adjustments, expiry write-offs, free-stock adjustments, cycle count, and atomic rollback", async (t) => {
  const { sqlite, db } = await setupStage2c2cDb(t, { enableGl: true, cutoverDate: "2026-01-01" });

  // B-MIX-1: 6 total (4 paid @ 10000 + 2 free @ 0)
  // 1) Manual expiry write-off of 2 paid units -> 5120 Dr 20000 / 1310 Cr 20000, zero 5130 ITC reversal
  const expAdj = await applyInventoryAdjustment({
    db, vendorId: 1, actorProfileId: 11, inventoryId: 100, expectedQuantity: 6, quantityDelta: -2,
    reasonCode: "expiry_write_off", notes: "Expired batch strips", idempotencyKey: "gl-adj-exp-1",
  });
  const expJe = journalRowsForSource(sqlite, "inventory_adjustments", expAdj.id, "manual_inventory_adjusted");
  assert.deepEqual(
    expJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["5120", 20000, 0],
      ["1310", 0, 20000],
    ],
  );

  // 2) Manual damage of 1 paid unit -> 5110 Dr 10000 / 1310 Cr 10000
  const dmgAdj = await applyInventoryAdjustment({
    db, vendorId: 1, actorProfileId: 11, inventoryId: 100, expectedQuantity: 4, quantityDelta: -1,
    reasonCode: "damage", notes: "Water damaged strip", idempotencyKey: "gl-adj-dmg-1",
  });
  const dmgJe = journalRowsForSource(sqlite, "inventory_adjustments", dmgAdj.id, "manual_inventory_adjusted");
  assert.deepEqual(
    dmgJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["5110", 10000, 0],
      ["1310", 0, 10000],
    ],
  );

  // 3) Free-stock adjustment on B-FREE-1 (4 free units @ 0 cost) -> costPaise=0 -> zero JE!
  const freeAdj = await applyInventoryAdjustment({
    db, vendorId: 1, actorProfileId: 11, inventoryId: 101, expectedQuantity: 4, quantityDelta: -2,
    reasonCode: "damage", notes: "Damaged bonus stock", idempotencyKey: "gl-adj-free-1",
  });
  assert.equal(journalRowsForSource(sqlite, "inventory_adjustments", freeAdj.id, "manual_inventory_adjusted"), null);
  assert.equal(sqlite.prepare("SELECT free_quantity FROM pharmacy_inventory WHERE id=101").get().free_quantity, 2);

  // 4) Cycle count with 1 positive variance (+2 paid units @ 10000 on B-MIX-1 -> 1310 Dr / 4330 Cr) and 1 no-change line
  const countRes = await completeInventoryCount({
    db, vendorId: 1, actorProfileId: 11, scopeLabel: "Weekly shelf A", notes: "Found extra boxes",
    idempotencyKey: "gl-count-001",
    lines: [
      { inventoryId: 100, expectedQuantity: 3, countedQuantity: 5 },
      { inventoryId: 101, expectedQuantity: 2, countedQuantity: 2 },
    ],
  });
  assert.equal(countRes.duplicate, false);
  const countAdjRow = sqlite.prepare("SELECT id FROM inventory_adjustments WHERE source_type='cycle_count' AND source_id=?").get(countRes.id);
  const countJe = journalRowsForSource(sqlite, "inventory_adjustments", countAdjRow.id, "cycle_count_adjusted");
  assert.deepEqual(
    countJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["1310", 20000, 0],
      ["4330", 0, 20000],
    ],
  );

  // 5) Closed period atomic rollback check -> zero stock change & zero adjustment saved on closed period failure
  const currentPeriodCode = istDateString().slice(0, 7);
  const periodRow = sqlite.prepare("SELECT id FROM accounting_periods WHERE entity_scope='vendor' AND vendor_id=1 AND period_code=?").get(currentPeriodCode);
  await transitionAccountingPeriodStatus({
    db, periodId: periodRow.id, entityScope: "vendor", vendorId: 1, targetStatus: "closed", actorProfileId: 1, reason: "Test closed rollback",
  });
  await assert.rejects(
    applyInventoryAdjustment({
      db, vendorId: 1, actorProfileId: 11, inventoryId: 100, expectedQuantity: 5, quantityDelta: -1,
      reasonCode: "damage", notes: "Should rollback on closed period", idempotencyKey: "gl-adj-closed",
    }),
    (err) => err instanceof InventoryAdjustmentError && err.status === 409,
  );
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id=100").get().quantity, 5);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE vendor_id=1").get().n, 0);
});

test("Fix A regression: overlapping unpaid online reservations atomically track paid/free split, guard concurrent races, and reconcile delivery COGS", async (t) => {
  const { sqlite, db } = await setupStage2c2cDb(t, { enableGl: true, cutoverDate: "2026-01-01" });
  const today = istDateString();
  const futureExpiry = new Date(Date.now() + 900_000).toISOString();

  // B-MIX-1 (id=100): quantity=6, free_quantity=2, reserved_quantity=0, reserved_free_quantity=0 (4 paid @ 10000 + 2 free @ 0)
  // 1) Order 910 reserves 3 units -> 3 paid, 0 free, cost_paise=30000
  sqlite.exec(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, inventory_status, reservation_expires_at, place_of_supply_state_code)
    VALUES (910, 'ORD-RES-910', 21, 1, 60000, 3000, 0, 63000, 'online', 'pending', 'pickup', 'awaiting_payment', 'awaiting_confirmation', 'reserved', '${futureExpiry}', '36');
    INSERT INTO order_items (id, order_id, inventory_id, product_id, quantity, paid_quantity, free_quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise, unit_cost_paise, cost_paise)
    VALUES (9101, 910, 100, 1, 3, 3, 0, 20000, 60000, 1500, 1500, 0, 63000, 10000, 30000);
  `);
  await prepareOnlineOrderReservation(db, { orderNumber: "ORD-RES-910", inventoryId: 100, expiresAt: futureExpiry, trackPaidFree: true }).run();

  // 2) Concurrent stale Order 911 falsely tries to allocate 2 paid units when only 1 paid unreserved unit remains -> MUST ABORT atomically!
  sqlite.exec(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, inventory_status, reservation_expires_at, place_of_supply_state_code)
    VALUES (911, 'ORD-RES-911', 21, 1, 40000, 2000, 0, 42000, 'online', 'pending', 'pickup', 'awaiting_payment', 'awaiting_confirmation', 'reserved', '${futureExpiry}', '36');
    INSERT INTO order_items (id, order_id, inventory_id, product_id, quantity, paid_quantity, free_quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise, unit_cost_paise, cost_paise)
    VALUES (9111, 911, 100, 1, 2, 2, 0, 20000, 40000, 1000, 1000, 0, 42000, 10000, 20000);
  `);
  await assert.rejects(
    prepareOnlineOrderReservation(db, { orderNumber: "ORD-RES-911", inventoryId: 100, expiresAt: futureExpiry, trackPaidFree: true }).run(),
    /reservation_stock_unavailable/,
  );

  // 3) Order 912 reserves remaining 3 units accurately while 910 is still unpaid -> 1 paid + 2 free = 10000 cost_paise
  sqlite.exec(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, inventory_status, reservation_expires_at, place_of_supply_state_code)
    VALUES (912, 'ORD-RES-912', 21, 1, 60000, 3000, 0, 63000, 'online', 'pending', 'pickup', 'awaiting_payment', 'awaiting_confirmation', 'reserved', '${futureExpiry}', '36');
    INSERT INTO order_items (id, order_id, inventory_id, product_id, quantity, paid_quantity, free_quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise, unit_cost_paise, cost_paise)
    VALUES (9121, 912, 100, 1, 3, 1, 2, 20000, 60000, 1500, 1500, 0, 63000, 3333, 10000);
  `);
  await prepareOnlineOrderReservation(db, { orderNumber: "ORD-RES-912", inventoryId: 100, expiresAt: futureExpiry, trackPaidFree: true }).run();

  let inv = sqlite.prepare("SELECT quantity, free_quantity, reserved_quantity, reserved_free_quantity FROM pharmacy_inventory WHERE id=100").get();
  assert.deepEqual({ ...inv }, { quantity: 6, free_quantity: 2, reserved_quantity: 6, reserved_free_quantity: 2 });

  // 4) Expire Order 912 -> reserved_quantity drops 6->3, reserved_free_quantity drops 2->0; idempotent second release does nothing
  sqlite.prepare("UPDATE inventory_reservations SET expires_at='2020-01-01T00:00:00.000Z' WHERE order_id=912").run();
  await releaseExpiredReservations(db, 10);
  await releaseOrderReservations({ db, orderId: 912, reason: "Duplicate release check" });
  inv = sqlite.prepare("SELECT quantity, free_quantity, reserved_quantity, reserved_free_quantity FROM pharmacy_inventory WHERE id=100").get();
  assert.deepEqual({ ...inv }, { quantity: 6, free_quantity: 2, reserved_quantity: 3, reserved_free_quantity: 0 });

  // 5) Capture Order 910 twice -> commits once cleanly: quantity=3 (1 paid + 2 free), reserved=0, reserved_free=0
  const cap1 = await captureOnlineOrderPayment({ db, orderId: 910, paymentId: "pay_res_910", actorProfileId: 21, note: "Paid 910" });
  const cap2 = await captureOnlineOrderPayment({ db, orderId: 910, paymentId: "pay_res_910", actorProfileId: 21, note: "Replay 910" });
  assert.deepEqual(cap1, { committed: true, duplicate: false });
  assert.deepEqual(cap2, { committed: false, duplicate: true });
  inv = sqlite.prepare("SELECT quantity, free_quantity, reserved_quantity, reserved_free_quantity FROM pharmacy_inventory WHERE id=100").get();
  assert.deepEqual({ ...inv }, { quantity: 3, free_quantity: 2, reserved_quantity: 0, reserved_free_quantity: 0 });

  // 6) Order 910 delivery posts exact committed cost (30000) to 5011/1310
  const del910 = await prepareOnlineOrderDeliveryGlStatements({
    db, vendorId: 1, actorProfileId: 11, orderId: 910, orderNumber: "ORD-RES-910", entryDate: today,
    sellerGstin: "36AAAAA0000A1Z5", placeOfSupplyStateCode: "36", subtotalPaise: 60000,
    cgstPaise: 1500, sgstPaise: 1500, igstPaise: 0, taxPaise: 3000, deliveryFeePaise: 0,
    totalPaise: 63000, costPaise: 30000,
  });
  await db.batch([
    db.prepare("UPDATE orders SET delivery_status='delivered', order_status='completed' WHERE id=910"),
    ...del910.statements,
  ]);
  const delJe = journalRowsForSource(sqlite, "orders", 910, "online_order_delivered");
  assert.equal(delJe.lines.find((l) => l.accountCode === "1310").creditPaise, 30000);
});

test("Fix B regression: concurrent credit POS returns & collections enforce 1210 receivable limit in database transactions", async (t) => {
  const { sqlite, db } = await setupStage2c2cDb(t, { enableGl: true, cutoverDate: "2026-01-01" });
  const today = istDateString();

  // Credit sale of two distinct items (prod 1: 2*20000+1000=42000; prod 2: 2*10000+500=21000 -> total 63000 AR)
  const sale = await completeOfflineSale({
    database: db,
    vendorId: 1,
    actorProfileId: 11,
    body: {
      idempotencyKey: "fixb-credit-multi",
      paymentMode: "credit",
      customerProfileId: 21,
      placeOfSupplyStateCode: "36",
      items: [
        { productId: 1, quantity: 2 },
        { productId: 2, quantity: 2 },
      ],
    },
  });
  assert.equal(sale.receipt.totalPaise, 63000);

  // 1) Concurrent partial returns race on different items: before Return 2 commits, Return 1 + Collection 30000 shrink AR to 12000
  db.beforeNextBatch = () => {
    // Commit collection of 45000 directly inside concurrent transaction window so open AR drops from 63000 -> 18000
    sqlite.prepare(`
      INSERT INTO customer_credit_collections
        (id, collection_number, vendor_id, offline_sale_id, customer_profile_id, idempotency_key, request_fingerprint,
         amount_paise, payment_mode, reference_number, collection_date, notes, status, created_by_profile_id)
      VALUES (99, 'COL-RACE-1', 1, ?, 21, 'race-col-pre', 'fp', 45000, 'cash', '', ?, 'Race col', 'completed', 11)
    `).run(sale.receipt.id, today);
  };
  await assert.rejects(
    processVendorSalesReturn({
      db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: sale.receipt.id,
      inventoryId: 100, quantity: 2, condition: "sealed", reason: "Concurrent return vs collection",
      idempotencyKey: "race-ret-item1", todayIso: today,
    }),
    (err) => err instanceof SalesReturnError && err.status === 409 && /receivable balance changed/i.test(err.message),
  );
  // Zero return rows or return JEs leaked!
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sales_returns").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries").get().n, 1);

  // Retry Return 1 cleanly now sees 18000 open AR -> offsets 18000 to 1210 and credits 24000 to 2120!
  const ret1 = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: sale.receipt.id,
    inventoryId: 100, quantity: 2, condition: "sealed", reason: "Retry return item 1",
    idempotencyKey: "race-ret-item1", todayIso: today,
  });
  assert.equal(ret1.receivableOffsetPaise, 18000);
  assert.equal((await listVendorReceivables(db, 1)).summary.totalOutstandingPaise, 0);

  // 2) Concurrent return vs collection: try collecting 5000 when a return just consumed AR (beforeNextBatch race) -> ABORTS!
  const sale2 = await completeOfflineSale({
    database: db,
    vendorId: 1,
    actorProfileId: 11,
    body: {
      idempotencyKey: "fixb-credit-sale2",
      paymentMode: "credit",
      customerProfileId: 21,
      placeOfSupplyStateCode: "36",
      items: [{ productId: 1, quantity: 1 }],
    },
  }); // 21000 AR
  db.beforeNextBatch = () => {
    sqlite.prepare(`
      INSERT INTO sales_returns
        (id, return_number, vendor_id, source_type, source_id, return_category, receivable_offset_paise,
         idempotency_key, request_fingerprint, reason, credit_note_number, gross_paise, discount_paise,
         taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, refund_paise, status, created_by_profile_id)
      VALUES (88, 'RET-RACE-2', 1, 'offline', ?, 'post_delivery_return', 21000, 'race-ret-s2', 'fp2',
        'Concurrent return first', 'CN-RACE-2', 20000, 0, 20000, 500, 500, 0, 1000, 21000, 'completed', 11)
    `).run(sale2.receipt.id);
  };
  await assert.rejects(
    recordCustomerCreditCollection({
      db, vendorId: 1, actorProfileId: 11, todayIso: today,
      body: {
        offlineSaleId: sale2.receipt.id, amountPaise: 5000, paymentMode: "cash",
        collectionDate: today, idempotencyKey: "race-col-after-ret",
      },
    }),
    (err) => err.status === 409 && /Receivable balance changed/i.test(err.message),
  );

  // 3) Replay & concurrent idempotency race check on returns and collections
  const ret1Replay = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: sale.receipt.id,
    inventoryId: 100, quantity: 2, condition: "sealed", reason: "Retry return item 1",
    idempotencyKey: "race-ret-item1", todayIso: today,
  });
  assert.equal(ret1Replay.replayed, true);
  assert.equal(ret1Replay.returnId, ret1.returnId);
  await assert.rejects(
    processVendorSalesReturn({
      db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: sale.receipt.id,
      inventoryId: 101, quantity: 1, condition: "sealed", reason: "Different item same key",
      idempotencyKey: "race-ret-item1", todayIso: today,
    }),
    (err) => err instanceof SalesReturnError && err.status === 409,
  );
});

test("Fix C regression: incremental 1+1+1+1+1 returns on mixed 4-paid+1-free line reconcile exact 1310 cost without fractional drift, and zero-cost pre-delivery cancel preserves free_quantity=0", async (t) => {
  const { sqlite, db } = await setupStage2c2cDb(t, { enableGl: true, cutoverDate: "2026-01-01" });
  const today = istDateString();

  // Make batch 100 have 4 paid @ 10000 + 1 free @ 0 = 5 units (inventory cost = 40000 paise)
  sqlite.exec("UPDATE pharmacy_inventory SET quantity=5, free_quantity=1 WHERE id=100;");
  // Also add zero-cost paid batch 102 (purchase_price_paise=0, quantity=3, free_quantity=0)
  sqlite.exec(`
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, free_quantity, reserved_quantity, reserved_free_quantity, gst_percent, quarantine_status, cold_chain_status, active)
    VALUES (102, 1, 2, 'B-ZERO-1', '2030-12-31', 0, 5000, 6000, 3, 0, 0, 0, 5, 'available', 'not_applicable', 1);
  `);

  const sale = await completeOfflineSale({
    database: db, vendorId: 1, actorProfileId: 11,
    body: { idempotencyKey: "fixc-mix-5", paymentMode: "cash", placeOfSupplyStateCode: "36", items: [{ productId: 1, quantity: 5 }] },
  });
  assert.equal(sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE id=100").get().quantity, 0);

  let cumPaidReturned = 0;
  let cumFreeReturned = 0;
  let cumCostReturned = 0;
  let cumRefund = 0;
  for (let i = 1; i <= 5; i += 1) {
    const r = await processVendorSalesReturn({
      db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: sale.receipt.id,
      inventoryId: 100, quantity: 1, condition: "sealed", reason: `Incremental unit ${i}`,
      idempotencyKey: `fixc-ret-${i}`, todayIso: today,
    });
    assert.equal(r.costPaise % 10000, 0, `Step ${i} returnedCostPaise (${r.costPaise}) must be an exact multiple of purchase price`);
    assert.equal(r.costPaise, r.paidQuantity * 10000);
    cumPaidReturned += r.paidQuantity;
    cumFreeReturned += r.freeQuantity;
    cumCostReturned += r.costPaise;
    cumRefund += r.refundPaise;
    const invRow = sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE id=100").get();
    const gl1310 = sqlite.prepare(`
      SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS net1310
      FROM journal_entry_lines l JOIN chart_of_accounts c ON c.id = l.account_id
      WHERE c.code = '1310'
    `).get().net1310;
    // Paid cost restored in GL equals restored paid inventory valuation (starting from -40000 after sale)
    assert.equal(gl1310 + 40000, (invRow.quantity - invRow.free_quantity) * 10000);
  }
  assert.equal(cumPaidReturned, 4);
  assert.equal(cumFreeReturned, 1);
  assert.equal(cumCostReturned, 40000);
  assert.equal(cumRefund, sale.receipt.totalPaise);
  assert.deepEqual(
    { ...sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE id=100").get() },
    { quantity: 5, free_quantity: 1 },
  );

  // Zero-cost pre-delivery order cancellation MUST NOT inflate free_quantity above 0!
  sqlite.exec(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, inventory_status, razorpay_payment_id, place_of_supply_state_code)
    VALUES (920, 'ORD-ZERO-920', 21, 1, 10000, 500, 0, 10500, 'online', 'paid', 'pickup', 'placed', 'awaiting_confirmation', 'committed', 'pay_zero_920', '36');
    INSERT INTO order_items (id, order_id, inventory_id, product_id, quantity, paid_quantity, free_quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise, unit_cost_paise, cost_paise)
    VALUES (9201, 920, 102, 2, 2, 2, 0, 5000, 10000, 250, 250, 0, 10500, 0, 0);
    UPDATE pharmacy_inventory SET quantity = quantity - 2 WHERE id = 102;
  `);
  await beginOrderRefund({
    db, orderId: 920, actorProfileId: 21, actorRole: "customer",
    reason: "Cancel zero cost batch order", idempotencyKey: "cancel-zero-920",
  });
  assert.deepEqual(
    { ...sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE id=102").get() },
    { quantity: 3, free_quantity: 0 },
  );

  // Allocation bounds trigger rejects setting free_quantity > quantity
  assert.throws(
    () => sqlite.prepare("UPDATE pharmacy_inventory SET free_quantity = 99 WHERE id = 102").run(),
    /inventory_allocation_bounds_invalid/,
  );
});
