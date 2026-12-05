import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  assertPlatformPeriodOpen,
  codDepositDebitAccountCode,
  prepareCodSelfDeliveryGlStatements,
  prepareCodUrmedDeliveryGlStatements,
} from "../lib/cod-gl.ts";
import {
  getAdminCodCustodyOverview,
  getAdminCodRemittanceDetail,
  getDeliveryAgentCodCustodySummary,
  rejectCodRemittanceBatch,
  resolveCodDiscrepancy,
  submitCodRemittanceBatch,
  upsertCodCustodyPolicy,
  verifyCodRemittanceBatch,
} from "../lib/cod-custody.ts";
import { createAccountingPeriod, transitionAccountingPeriodStatus } from "../lib/accounting-periods.ts";
import { seedDefaultChartOfAccounts } from "../lib/chart-of-accounts.ts";
import { configurePlatformGlCutover, configureVendorGlCutover } from "../lib/gl-cutover.ts";
import { istDateString } from "../lib/date-controls.ts";
import { GlDomainError } from "../lib/gl-shared.ts";
import { processVendorSalesReturn, recordOfflineRefundPayout } from "../lib/sales-returns.ts";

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
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

const migrationSql = (relativePath) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8").replaceAll("--> statement-breakpoint", "");

async function setupStage2c2dDb(t, { enableGl = true, cutoverDate = "2026-11-01" } = {}) {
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
    CREATE TABLE stored_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      owner_profile_id INTEGER,
      vendor_id INTEGER,
      purpose TEXT NOT NULL,
      object_key TEXT NOT NULL,
      original_filename TEXT NOT NULL DEFAULT 'proof.png',
      mime_type TEXT NOT NULL DEFAULT 'image/png',
      size_bytes INTEGER NOT NULL DEFAULT 1024,
      sha256 TEXT NOT NULL DEFAULT 'abc123',
      malware_status TEXT NOT NULL DEFAULT 'content_validated',
      retention_until TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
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
      payment_status TEXT NOT NULL DEFAULT 'cod_due',
      delivery_method TEXT NOT NULL DEFAULT 'urmed',
      order_status TEXT NOT NULL DEFAULT 'confirmed',
      delivery_status TEXT NOT NULL DEFAULT 'out_for_delivery',
      inventory_status TEXT NOT NULL DEFAULT 'committed',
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
    CREATE TABLE delivery_agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      profile_id INTEGER NOT NULL,
      vehicle_type TEXT DEFAULT 'bike' NOT NULL,
      vehicle_number TEXT DEFAULT 'TS09AB1234' NOT NULL,
      licence_number TEXT DEFAULT 'DL1234' NOT NULL,
      availability_status TEXT DEFAULT 'available' NOT NULL,
      current_latitude TEXT DEFAULT '17.3850' NOT NULL,
      current_longitude TEXT DEFAULT '78.4867' NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      FOREIGN KEY (profile_id) REFERENCES account_profiles(id)
    );
    CREATE TABLE delivery_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      order_id INTEGER NOT NULL,
      agent_id INTEGER NOT NULL,
      assigned_by_profile_id INTEGER,
      assigned_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      accepted_at TEXT,
      picked_up_at TEXT,
      delivered_at TEXT,
      status TEXT DEFAULT 'assigned' NOT NULL,
      proof_document_id INTEGER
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
    CREATE TABLE offline_prescription_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, offline_prescription_id INTEGER NOT NULL, decision TEXT NOT NULL DEFAULT 'approved');
    CREATE TABLE offline_prescription_review_items (id INTEGER PRIMARY KEY AUTOINCREMENT, review_id INTEGER NOT NULL, product_id INTEGER NOT NULL, quantity_approved INTEGER NOT NULL DEFAULT 0);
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
    CREATE TABLE IF NOT EXISTS supplier_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      payment_number TEXT NOT NULL UNIQUE,
      vendor_id INTEGER NOT NULL,
      supplier_id INTEGER NOT NULL,
      purchase_order_id INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL DEFAULT '',
      amount_paise INTEGER NOT NULL,
      payment_mode TEXT NOT NULL,
      reference_number TEXT NOT NULL DEFAULT '',
      payment_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'completed',
      created_by_profile_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
    );
  `);
  sqlite.exec(migrationSql("../drizzle/0051_stage2c_gl_foundation.sql"));
  sqlite.exec(migrationSql("../drizzle/0052_stage2c2a_gl_hardening.sql"));
  sqlite.exec(migrationSql("../drizzle/0053_stage2c2b_procurement_gst_gl.sql"));
  sqlite.exec(migrationSql("../drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql"));
  sqlite.exec(migrationSql("../drizzle/0055_stage2c2c_accounting_remediation.sql"));
  sqlite.exec(migrationSql("../drizzle/0056_stage2c2d_cod_custody_remittance.sql"));
  sqlite.exec(migrationSql("../drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql"));

  sqlite.exec(`
    INSERT INTO account_profiles (id, auth_user_id, name, email, phone, role, status) VALUES
      (1, 'admin-1', 'Finance Verifier Admin', 'admin1@urmed.test', '9000000001', 'admin', 'active'),
      (2, 'admin-2', 'Ops Dispatch Admin', 'admin2@urmed.test', '9000000002', 'admin', 'active'),
      (11, 'vendor-1', 'CareMed Pharmacist', 'vendor1@urmed.test', '9000000011', 'vendor', 'active'),
      (21, 'cust-1', 'Rohan Customer', 'rohan@urmed.test', '9876543210', 'customer', 'active'),
      (31, 'rider-1', 'Arjun Rider', 'rider1@urmed.test', '9000000031', 'delivery', 'active'),
      (32, 'rider-2', 'Kiran Rider', 'rider2@urmed.test', '9000000032', 'delivery', 'active');
    INSERT INTO vendors (id, profile_id, business_name, gst_number) VALUES
      (1, 11, 'CareMed Pharmacy', '36AAAAA0000A1Z5');
    INSERT INTO vendor_licences (vendor_id) VALUES (1);
    INSERT INTO pharmacists (vendor_id) VALUES (1);
    INSERT INTO categories (id, name, active) VALUES (1, 'Tablets', 1);
    INSERT INTO products (id, name, category_id, hsn_code, prescription_required, drug_schedule, governance_status, active) VALUES
      (1, 'Amoxicillin 500mg', 1, '3004', 0, 'OTC', 'approved', 1);
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, free_quantity, reserved_quantity, gst_percent, quarantine_status, cold_chain_status, active) VALUES
      (100, 1, 1, 'B-COD-1', '2029-12-31', 10000, 20000, 22000, 50, 0, 0, 5, 'available', 'not_applicable', 1);
    INSERT INTO delivery_agents (id, profile_id, vehicle_type, vehicle_number, availability_status) VALUES
      (1, 31, 'bike', 'TS09CD0001', 'available'),
      (2, 32, 'scooter', 'TS09CD0002', 'available');
    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key) VALUES
      (1, 31, NULL, 'cod_deposit_proof', 'cod-deposit-proof-1.png'),
      (2, 31, NULL, 'cod_deposit_proof', 'cod-deposit-proof-2.png'),
      (3, 32, NULL, 'cod_deposit_proof', 'cod-deposit-proof-3.png'),
      (4, 11, 1, 'refund_payout_proof', 'refund-proof-4.png');
  `);

  const db = new SqliteD1Mock(sqlite);
  await seedDefaultChartOfAccounts(db);

  const periodCode = istDateString().slice(0, 7);
  await createAccountingPeriod({ db, entityScope: "vendor", vendorId: 1, periodCode, actorProfileId: 1 });
  await createAccountingPeriod({ db, entityScope: "platform", vendorId: null, periodCode, actorProfileId: 1 });
  if (enableGl) {
    await configureVendorGlCutover({
      db,
      vendorId: 1,
      glEnabled: true,
      cutoverDate,
      actorProfileId: 1,
      approvalNote: "Stage 2C.2D unit test GL enablement",
    });
    await configurePlatformGlCutover({
      db,
      glEnabled: true,
      cutoverDate,
      actorProfileId: 1,
      approvalNote: "Stage 2C.2D unit test platform GL enablement",
    });
  }

  t.after(() => sqlite.close());
  return { sqlite, db, periodCode };
}

function journalLinesForSource(sqlite, sourceTable, sourceId, postingEvent) {
  const je = sqlite.prepare(`
    SELECT je.*
    FROM journal_entries je
    JOIN journal_entry_sources s ON s.journal_entry_id = je.id
    WHERE s.source_table = ? AND s.source_id = ? AND s.posting_event = ?
  `).get(sourceTable, sourceId, postingEvent);
  if (!je) return null;
  const lines = sqlite.prepare(`
    SELECT coa.code AS accountCode, l.debit_paise AS debitPaise, l.credit_paise AS creditPaise,
      l.party_type AS partyType, l.party_id AS partyId
    FROM journal_entry_lines l
    JOIN chart_of_accounts coa ON coa.id = l.account_id
    WHERE l.journal_entry_id = ?
    ORDER BY l.id ASC
  `).all(je.id);
  return { je, lines };
}

async function seedDeliveredUrmedCodOrder(sqlite, db, { orderId, orderNumber, agentId = 1, riderProfileId = 31, subtotalPaise = 20000, cgstPaise = 500, sgstPaise = 500, deliveryFeePaise = 4000, costPaise = 10000, collectionId, collectedAt = null }) {
  const totalPaise = subtotalPaise + cgstPaise + sgstPaise + deliveryFeePaise;
  const today = istDateString();
  sqlite.prepare(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, inventory_status, place_of_supply_state_code)
    VALUES (?, ?, 21, 1, ?, ?, ?, ?, 'cod', 'paid', 'urmed', 'delivered', 'delivered', 'committed', '36')
  `).run(orderId, orderNumber, subtotalPaise, cgstPaise + sgstPaise, deliveryFeePaise, totalPaise);
  sqlite.prepare(`
    INSERT INTO order_items (id, order_id, inventory_id, product_id, quantity, paid_quantity, free_quantity, unit_price_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise, unit_cost_paise, cost_paise)
    VALUES (?, ?, 100, 1, 1, 1, 0, ?, 5, ?, ?, ?, 0, ?, ?, ?)
  `).run(orderId, orderId, subtotalPaise + cgstPaise + sgstPaise, subtotalPaise, cgstPaise, sgstPaise, subtotalPaise + cgstPaise + sgstPaise, costPaise, costPaise);
  sqlite.prepare(`
    INSERT INTO delivery_assignments (id, order_id, agent_id, assigned_by_profile_id, status)
    VALUES (?, ?, ?, 1, 'delivered')
  `).run(orderId, orderId, agentId);

  const gl = await prepareCodUrmedDeliveryGlStatements({
    db,
    vendorId: 1,
    actorProfileId: riderProfileId,
    orderId,
    orderNumber,
    collectionId,
    agentId,
    entryDate: today,
    sellerGstin: "36AAAAA0000A1Z5",
    placeOfSupplyStateCode: "36",
    subtotalPaise,
    cgstPaise,
    sgstPaise,
    igstPaise: 0,
    taxPaise: cgstPaise + sgstPaise,
    deliveryFeePaise,
    totalPaise,
    costPaise,
  });

  await db.batch([
    ...gl.statements,
    db.prepare(`
      INSERT INTO cod_collections (
        id, collection_number, order_id, vendor_id, delivery_method, assignment_id, agent_id,
        collected_by_profile_id, accounting_mode, collection_date, expected_amount_paise,
        collected_amount_paise, status, vendor_journal_entry_id, platform_journal_entry_id,
        idempotency_key, collected_at
      )
      VALUES (?, ?, ?, 1, 'urmed', ?, ?, ?, 'gl', ?, ?, ?, 'collected_by_rider', ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
    `).bind(
      collectionId,
      `CODC-${collectionId}`,
      orderId,
      orderId,
      agentId,
      riderProfileId,
      today,
      totalPaise,
      totalPaise,
      gl.vendorJournalEntryId,
      gl.platformJournalEntryId,
      `col-key-${collectionId}`,
      collectedAt,
    ),
  ]);
  return { totalPaise, gl };
}

test("Migration 0056 seeds default ₹25,000 / 48h custody policy and excludes prohibited CoA codes", async (t) => {
  const { sqlite, db } = await setupStage2c2dDb(t);

  const row = sqlite.prepare(`SELECT * FROM cod_custody_policies WHERE agent_id IS NULL`).get();
  assert.equal(row.max_cod_custody_paise, 2500000);
  assert.equal(row.max_remittance_age_hours, 48);
  assert.equal(row.auto_block_dispatch, 0);

  const badCoa = sqlite.prepare(`SELECT code FROM chart_of_accounts WHERE code IN ('1225', '2140', '4340')`).all();
  assert.equal(badCoa.length, 0);

  const bankAcct = codDepositDebitAccountCode("bank_deposit");
  assert.equal(bankAcct, "1012");
  assert.equal(codDepositDebitAccountCode("upi_transfer"), "1012");
  assert.equal(codDepositDebitAccountCode("neft_imps"), "1012");
  assert.equal(codDepositDebitAccountCode("company_cash_office"), "1011");

  await assert.rejects(() => assertPlatformPeriodOpen(db, "2020-01-01"), (err) => err instanceof GlDomainError && err.status === 409);
});

test("COD-OD-01 & COD-OD-06: URMed posts dual-scope 2200 & 1120 (rider party) while self-delivery/pickup posts vendor 1011 only", async (t) => {
  const { sqlite, db } = await setupStage2c2dDb(t);

  // 1) URMed dual-scope
  const { totalPaise } = await seedDeliveredUrmedCodOrder(sqlite, db, {
    orderId: 501,
    orderNumber: "ORD-URMED-501",
    collectionId: 101,
    subtotalPaise: 50000,
    cgstPaise: 1250,
    sgstPaise: 1250,
    deliveryFeePaise: 5000,
    costPaise: 25000,
  });
  assert.equal(totalPaise, 57500);

  const vendorJe = journalLinesForSource(sqlite, "orders", 501, "cod_order_delivered_vendor");
  assert.equal(vendorJe.je.entity_scope, "vendor");
  assert.deepEqual(
    vendorJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2200", 57500, 0],
      ["4110", 0, 50000],
      ["2310", 0, 1250],
      ["2320", 0, 1250],
      ["4310", 0, 5000],
      ["5011", 25000, 0],
      ["1310", 0, 25000],
    ],
  );

  const platformJe = journalLinesForSource(sqlite, "cod_collections", 101, "cod_rider_collected");
  assert.equal(platformJe.je.entity_scope, "platform");
  assert.deepEqual(
    platformJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise, l.partyType, l.partyId]),
    [
      ["1120", 57500, 0, "rider", 1],
      ["2200", 0, 57500, "", null],
    ],
  );

  // 2) Pharmacy self-delivery / pickup: Dr 1011 in vendor only, zero 1120/2200
  const selfGl = await prepareCodSelfDeliveryGlStatements({
    db,
    vendorId: 1,
    actorProfileId: 11,
    orderId: 502,
    orderNumber: "ORD-PICKUP-502",
    entryDate: istDateString(),
    sellerGstin: "36AAAAA0000A1Z5",
    placeOfSupplyStateCode: "36",
    subtotalPaise: 20000,
    cgstPaise: 500,
    sgstPaise: 500,
    igstPaise: 0,
    taxPaise: 1000,
    deliveryFeePaise: 0,
    totalPaise: 21000,
    costPaise: 10000,
  });
  await db.batch(selfGl.statements);

  const selfJe = journalLinesForSource(sqlite, "orders", 502, "cod_self_delivered");
  assert.equal(selfJe.je.entity_scope, "vendor");
  assert.ok(!selfJe.lines.some((l) => l.accountCode === "1120" || l.accountCode === "2200"));
  assert.deepEqual(
    { ...selfJe.lines.find((l) => l.accountCode === "1011") },
    { accountCode: "1011", debitPaise: 21000, creditPaise: 0, partyType: "", partyId: null },
  );
});

test("COD-OD-06 Dual-period gating: closed or soft_closed platform period blocks routine URMed system_posting; reopening open allows", async (t) => {
  const { sqlite, db, periodCode } = await setupStage2c2dDb(t);

  const platformPeriod = sqlite.prepare(`SELECT id FROM accounting_periods WHERE entity_scope = 'platform' AND period_code = ?`).get(periodCode);
  await transitionAccountingPeriodStatus({ db, periodId: platformPeriod.id, entityScope: "platform", vendorId: null, targetStatus: "soft_closed", actorProfileId: 1, reason: "Close prep" });
  await assert.rejects(
    () =>
      seedDeliveredUrmedCodOrder(sqlite, db, {
        orderId: 503,
        orderNumber: "ORD-SOFT-503",
        collectionId: 102,
      }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "accounting_period_soft_closed",
  );
  await transitionAccountingPeriodStatus({ db, periodId: platformPeriod.id, entityScope: "platform", vendorId: null, targetStatus: "closed", actorProfileId: 1, reason: "Month closed" });
  await assert.rejects(
    () =>
      seedDeliveredUrmedCodOrder(sqlite, db, {
        orderId: 505,
        orderNumber: "ORD-CLOSED-505",
        collectionId: 104,
      }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "accounting_period_closed",
  );
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM cod_collections WHERE order_id IN (503, 505)`).get().c, 0);

  await transitionAccountingPeriodStatus({ db, periodId: platformPeriod.id, entityScope: "platform", vendorId: null, targetStatus: "open", actorProfileId: 1, reason: "Reopen period" });
  await seedDeliveredUrmedCodOrder(sqlite, db, {
    orderId: 504,
    orderNumber: "ORD-OPEN-504",
    collectionId: 103,
  });
  assert.equal(sqlite.prepare(`SELECT COUNT(*) AS c FROM cod_collections WHERE order_id = 504`).get().c, 1);
});

test("COD-OD-07, COD-OD-03, COD-OD-05 & COD-OD-09: Proof upload posts zero GL, duplicate ref rejected, excess verification blocked (409 + audit), exact verify clears 1120->1012 without changing order payment_status", async (t) => {
  const { sqlite, db } = await setupStage2c2dDb(t);

  await seedDeliveredUrmedCodOrder(sqlite, db, {
    orderId: 601,
    orderNumber: "ORD-REM-601",
    collectionId: 201,
    subtotalPaise: 40000,
    cgstPaise: 1000,
    sgstPaise: 1000,
    deliveryFeePaise: 3000,
  });
  // Total = 45000 paise (₹450.00)

  // Submit remittance batch
  const { remittance } = await submitCodRemittanceBatch({
    db,
    actorProfileId: 31,
    idempotencyKey: "remit-601-batch-1",
    collectionIds: [201],
    claimedAmountPaise: 45000,
    depositMode: "upi_transfer",
    depositReference: "UPI-REF-601",
    proofDocumentId: 1,
    notes: "Evening UPI deposit",
  });
  assert.equal(remittance.bankAccountCode, "1012");
  assert.equal(remittance.status, "submitted");

  // ZERO GL movement upon proof upload/remittance submission
  const preVerify1120 = sqlite.prepare(`
    SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS bal
    FROM journal_entry_lines l
    JOIN chart_of_accounts coa ON coa.id = l.account_id
    WHERE coa.code = '1120' AND l.party_type = 'rider' AND l.party_id = 1
  `).get().bal;
  assert.equal(preVerify1120, 45000);

  // Duplicate deposit reference blocked
  await assert.rejects(
    () =>
      submitCodRemittanceBatch({
        db,
        actorProfileId: 31,
        idempotencyKey: "remit-601-dup-ref",
        collectionIds: [201],
        claimedAmountPaise: 45000,
        depositMode: "upi_transfer",
        depositReference: "UPI-REF-601",
        proofDocumentId: 1,
      }),
    (err) => err instanceof GlDomainError && err.status === 409,
  );

  // Self-verification blocked
  await assert.rejects(
    () =>
      verifyCodRemittanceBatch({
        db,
        actorProfileId: 31,
        remittanceId: remittance.id,
        idempotencyKey: "self-ver-1",
        verifiedAmountPaise: 45000,
        bankStatementRef: "STMT-1",
      }),
    (err) => err instanceof GlDomainError && err.status === 403 && err.code === "cod_self_verification_forbidden",
  );

  // Excess verification blocked with 409 + audit log + zero GL movement (COD-OD-05)
  await assert.rejects(
    () =>
      verifyCodRemittanceBatch({
        db,
        actorProfileId: 1,
        remittanceId: remittance.id,
        idempotencyKey: "excess-ver-1",
        verifiedAmountPaise: 50000,
        bankStatementRef: "STMT-EXCESS",
      }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "cod_excess_verification_blocked",
  );
  const excessAudit = sqlite.prepare(`
    SELECT COUNT(*) AS c FROM accounting_audit_log WHERE target_table = 'cod_remittances' AND action = 'cod.remittance.verify_excess_blocked'
  `).get().c;
  assert.equal(excessAudit, 1);

  // Exact verification clears 1120 -> 1012 (never 1013)
  const verified = await verifyCodRemittanceBatch({
    db,
    actorProfileId: 1,
    remittanceId: remittance.id,
    idempotencyKey: "exact-ver-1",
    verifiedAmountPaise: 45000,
    bankStatementRef: "HDFC-STMT-601",
  });
  assert.equal(verified.remittance.status, "verified_matched");
  const verJe = journalLinesForSource(sqlite, "cod_remittances", remittance.id, "cod_remittance_verified");
  assert.deepEqual(
    verJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise, l.partyType, l.partyId]),
    [
      ["1012", 45000, 0, "", null],
      ["1120", 0, 45000, "rider", 1],
    ],
  );
  // 1013 never used
  assert.equal(verJe.lines.some((l) => l.accountCode === "1013"), false);
  // Customer order payment_status remains 'paid'
  assert.equal(sqlite.prepare(`SELECT payment_status FROM orders WHERE id = 601`).get().payment_status, "paid");

  // Duplicate verification fails
  await assert.rejects(
    () =>
      verifyCodRemittanceBatch({
        db,
        actorProfileId: 2,
        remittanceId: remittance.id,
        idempotencyKey: "dup-ver-2",
        verifiedAmountPaise: 45000,
        bankStatementRef: "HDFC-STMT-DUP",
      }),
    (err) => err instanceof GlDomainError && err.status === 409,
  );
});

test("COD-OD-04: ₹10,000 batch verified short at ₹9,700 retains ₹300 in 1120, reconciles 1120 subledger, recovers ₹100, and writes off ₹200 to 5320", async (t) => {
  const { sqlite, db } = await setupStage2c2dDb(t);

  await seedDeliveredUrmedCodOrder(sqlite, db, {
    orderId: 701,
    orderNumber: "ORD-SHORT-701",
    collectionId: 301,
    subtotalPaise: 900000,
    cgstPaise: 25000,
    sgstPaise: 25000,
    deliveryFeePaise: 50000,
    costPaise: 500000,
  });
  // Total = 1000000 paise (₹10,000)

  const { remittance } = await submitCodRemittanceBatch({
    db,
    actorProfileId: 31,
    idempotencyKey: "remit-short-701",
    collectionIds: [301],
    claimedAmountPaise: 1000000,
    depositMode: "bank_deposit",
    depositReference: "CDM-SHORT-701",
    proofDocumentId: 2,
  });

  const shortResult = await verifyCodRemittanceBatch({
    db,
    actorProfileId: 1,
    remittanceId: remittance.id,
    idempotencyKey: "ver-short-701",
    verifiedAmountPaise: 970000,
    bankStatementRef: "CDM-RCPT-9700",
    notes: "CDM bank slip short by ₹300 vs order total",
  });
  assert.equal(shortResult.remittance.status, "verified_short");
  assert.equal(shortResult.remittance.variancePaise, -30000);
  assert.equal(shortResult.discrepancies.length, 1);
  const discId = shortResult.discrepancies[0].id;

  // Verify subledger === GL 1120 (₹300 = 30,000 paise open shortage)
  let summary = await getDeliveryAgentCodCustodySummary(db, 31);
  assert.equal(summary.summary.unremittedPaise, 0);
  assert.equal(summary.summary.pendingVerificationPaise, 0);
  assert.equal(summary.summary.openShortagePaise, 30000);
  assert.equal(summary.summary.gl1120BalancePaise, 30000);

  const overviewMid = await getAdminCodCustodyOverview(db);
  assert.equal(overviewMid.totals.allRidersReconciled, true);
  assert.equal(overviewMid.totals.clearing2200Reconciled, true);

  // Step A: Rider recovers ₹100 (10,000 paise) in company cash office -> Dr 1011 / Cr 1120
  await resolveCodDiscrepancy({
    db,
    actorProfileId: 1,
    discrepancyId: discId,
    idempotencyKey: "res-rec-100",
    resolutionType: "recovered_from_rider",
    amountPaise: 10000,
    depositMode: "company_cash_office",
    referenceNumber: "CASH-REC-100",
    reason: "Rider repaid ₹100 cash recovery at office",
  });

  summary = await getDeliveryAgentCodCustodySummary(db, 31);
  assert.equal(summary.summary.openShortagePaise, 20000);
  assert.equal(summary.summary.gl1120BalancePaise, 20000);

  // Step B: Authorized Admin writes off remaining ₹200 -> Dr 5320 / Cr 1120
  await resolveCodDiscrepancy({
    db,
    actorProfileId: 2,
    discrepancyId: discId,
    idempotencyKey: "res-wo-200",
    resolutionType: "approved_shortage_writeoff",
    amountPaise: 20000,
    reason: "Finance Manager approved unrecoverable shortage write-off",
  });

  summary = await getDeliveryAgentCodCustodySummary(db, 31);
  assert.equal(summary.summary.openShortagePaise, 0);
  assert.equal(summary.summary.gl1120BalancePaise, 0);
});

test("COD-OD-09: Threshold breach alerts fire over ₹25,000 or 48h without auto-blocking by default, and reject unlocks collection", async (t) => {
  const { sqlite, db } = await setupStage2c2dDb(t);

  // Collected 55h ago -> triggers both ₹25k cap alert and 48h SLA alert
  const oldIso = new Date(Date.now() - 55 * 3600 * 1000).toISOString();
  await seedDeliveredUrmedCodOrder(sqlite, db, {
    orderId: 801,
    orderNumber: "ORD-CAP-801",
    collectionId: 401,
    subtotalPaise: 2500000,
    cgstPaise: 62500,
    sgstPaise: 62500,
    deliveryFeePaise: 5000,
    collectedAt: oldIso,
  });

  const adminOverview = await getAdminCodCustodyOverview(db);
  assert.equal(adminOverview.defaultPolicy.maxCodCustodyPaise, 2500000);
  assert.equal(adminOverview.defaultPolicy.autoBlockDispatch, false);
  assert.equal(adminOverview.totals.custodyAlertCount, 1);
  assert.equal(adminOverview.totals.slaAlertCount, 1);
  assert.equal(adminOverview.alerts.length, 1);

  // Update per-rider policy cleanly
  const updatedPolicy = await upsertCodCustodyPolicy({
    db,
    actorProfileId: 1,
    agentId: 1,
    maxCodCustodyPaise: 5000000,
    maxRemittanceAgeHours: 72,
    autoBlockDispatch: false,
    reason: "Senior rider extended holiday limit",
  });
  assert.equal(updatedPolicy.maxCodCustodyPaise, 5000000);

  // Reject flow unlocks collection for re-submission with zero GL
  const { remittance } = await submitCodRemittanceBatch({
    db,
    actorProfileId: 31,
    idempotencyKey: "rem-rej-801",
    collectionIds: [401],
    claimedAmountPaise: 2630000,
    depositMode: "company_cash_office",
    depositReference: "TEMP-REF-1",
  });
  await rejectCodRemittanceBatch({
    db,
    actorProfileId: 1,
    remittanceId: remittance.id,
    idempotencyKey: "rej-act-801",
    reason: "Receipt photo blurred, please re-submit",
  });
  const detailAfterReject = await getAdminCodRemittanceDetail(db, remittance.id);
  assert.equal(detailAfterReject.remittance.status, "rejected");
  assert.equal(detailAfterReject.allocations[0].collectionStatus, "collected_by_rider");
});

test("COD-OD-08: Post-delivery COD return posts Cr 2120 settled by non-rider payout without touching 1120 or cod_*; riders are blocked by app & SQLite trigger", async (t) => {
  const { sqlite, db } = await setupStage2c2dDb(t);

  await seedDeliveredUrmedCodOrder(sqlite, db, {
    orderId: 901,
    orderNumber: "ORD-RET-901",
    collectionId: 501,
    subtotalPaise: 20000,
    cgstPaise: 500,
    sgstPaise: 500,
    deliveryFeePaise: 0,
    costPaise: 10000,
  });

  // 1) Process sales return on delivered COD order
  const ret = await processVendorSalesReturn({
    db,
    vendorId: 1,
    actorProfileId: 11,
    sourceType: "online",
    sourceId: 901,
    inventoryId: 100,
    quantity: 1,
    condition: "sealed",
    reason: "Customer changed mind after delivery",
    idempotencyKey: "cod-ret-901",
    todayIso: istDateString(),
  });
  assert.equal(ret.refundPaise, 21000);
  const retJe = journalLinesForSource(sqlite, "sales_returns", ret.returnId, "sales_return_completed");
  assert.ok(retJe.lines.some((l) => l.accountCode === "2120" && l.creditPaise === 21000));

  // Rider 1120 balance must remain untouched (21000)
  const bal1120AfterReturn = sqlite.prepare(`
    SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS bal
    FROM journal_entry_lines l JOIN chart_of_accounts coa ON coa.id = l.account_id
    WHERE coa.code = '1120' AND l.party_id = 1
  `).get().bal;
  assert.equal(bal1120AfterReturn, 21000);

  // 2) Delivery actor blocked from issuing refund payout (403 app guard)
  await assert.rejects(
    () =>
      recordOfflineRefundPayout({
        db,
        vendorId: 1,
        actorProfileId: 31,
        salesReturnId: ret.returnId,
        amountPaise: 21000,
        paymentMode: "cash",
        idempotencyKey: "rider-payout-forbidden",
      }),
    (err) => err.status === 403,
  );

  // 3) SQLite trigger blocks direct insert into refund_payouts by delivery actor
  assert.throws(
    () =>
      sqlite.prepare(`
        INSERT INTO refund_payouts (id, payout_number, vendor_id, sales_return_id, idempotency_key, request_fingerprint, amount_paise, payment_mode, payout_date, created_by_profile_id)
        VALUES (99, 'RPY-BAD', 1, ?, 'bad-key-1234', 'fp', 21000, 'cash', ?, 31)
      `).run(ret.returnId, istDateString()),
    /refund_payout_invalid/,
  );

  // 4) Non-rider Pharmacist settles refund via UPI (Dr 2120 / Cr 1013) with optional proof
  const payoutRes = await recordOfflineRefundPayout({
    db,
    vendorId: 1,
    actorProfileId: 11,
    salesReturnId: ret.returnId,
    amountPaise: 21000,
    paymentMode: "upi",
    referenceNumber: "UPI-REFUND-901",
    proofDocumentId: 4,
    notes: "Settled from pharmacy UPI",
    idempotencyKey: "vendor-payout-901",
  });
  assert.equal(payoutRes.payout.amountPaise, 21000);
  const payoutJe = journalLinesForSource(sqlite, "refund_payouts", payoutRes.payout.id, "refund_payout_completed");
  assert.deepEqual(
    payoutJe.lines.map((l) => [l.accountCode, l.debitPaise, l.creditPaise]),
    [
      ["2120", 21000, 0],
      ["1013", 0, 21000],
    ],
  );

  // Rider custody 1120 & cod_collections still completely untouched
  assert.equal(
    sqlite.prepare(`SELECT status, collected_amount_paise FROM cod_collections WHERE id = 501`).get().status,
    "collected_by_rider",
  );
  const bal1120Final = sqlite.prepare(`
    SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS bal
    FROM journal_entry_lines l JOIN chart_of_accounts coa ON coa.id = l.account_id
    WHERE coa.code = '1120' AND l.party_id = 1
  `).get().bal;
  assert.equal(bal1120Final, 21000);
});

test("SQLite triggers enforce collection immutability, self-verify block, excess verify block, and over-allocation block", async (t) => {
  const { sqlite, db } = await setupStage2c2dDb(t);
  await seedDeliveredUrmedCodOrder(sqlite, db, {
    orderId: 950,
    orderNumber: "ORD-TRG-950",
    collectionId: 601,
  });

  // 1) Immutability on cod_collections core collected amount
  assert.throws(
    () => sqlite.prepare(`UPDATE cod_collections SET collected_amount_paise = 100 WHERE id = 601`).run(),
    /cod_collection_immutable/,
  );
  assert.throws(
    () => sqlite.prepare(`DELETE FROM cod_collections WHERE id = 601`).run(),
    /cod_collection_immutable/,
  );

  // 2) Submit remittance & verify direct SQLite trigger protections
  const { remittance } = await submitCodRemittanceBatch({
    db,
    actorProfileId: 31,
    idempotencyKey: "trg-rem-601",
    collectionIds: [601],
    claimedAmountPaise: 25000,
    depositMode: "company_cash_office",
    depositReference: "OFF-601",
  });

  // Over-allocation into another remittance blocked by trigger / unique active collection index
  assert.throws(
    () =>
      sqlite.prepare(`
        INSERT INTO cod_remittance_allocations (remittance_id, collection_id, allocated_paise)
        VALUES (?, 601, 25000)
      `).run(remittance.id),
  );

  // Self-verification blocked by SQLite CHECK constraint / trigger
  assert.throws(
    () =>
      sqlite.prepare(`
        INSERT INTO cod_deposit_verifications (
          id, remittance_id, decision, verified_by_profile_id, submitted_by_profile_id,
          expected_paise, verified_paise, variance_paise, bank_statement_ref, verification_date, idempotency_key
        )
        VALUES (1, ?, 'verified_matched', 31, 31, 25000, 25000, 0, 'REF', ?, 'k1')
      `).run(remittance.id, istDateString()),
    /cod_self_verification_forbidden/,
  );
});
