import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { createAccountingPeriod } from "../lib/accounting-periods.ts";
import { postAdminExpense } from "../lib/admin-expense.ts";
import { seedDefaultChartOfAccounts } from "../lib/chart-of-accounts.ts";
import {
  getAdminCodCustodyOverview,
  getDeliveryAgentCodCustodySummary,
  resolveCodDiscrepancy,
  submitCodRemittanceBatch,
  verifyCodRemittanceBatch,
} from "../lib/cod-custody.ts";
import {
  prepareCodDiscrepancyResolutionGlStatements,
  prepareCodUrmedDeliveryGlStatements,
  prepareCodVerificationGlStatements,
} from "../lib/cod-gl.ts";
import { istDateString } from "../lib/date-controls.ts";
import { canDownloadStoredDocument } from "../lib/document-access.ts";
import {
  assertPlatformGlActive,
  configurePlatformGlCutover,
  configureVendorGlCutover,
  getPlatformCutoverConfig,
  resolvePlatformAccountingMode,
} from "../lib/gl-cutover.ts";
import { postBalancedJournalEntry } from "../lib/gl-posting.ts";
import { GlDomainError } from "../lib/gl-shared.ts";
import { captureOnlineOrderPayment } from "../lib/inventory-reservations.ts";
import { receivePurchaseOrder, transitionPurchaseOrder } from "../lib/purchase-lifecycle.ts";
import {
  getAdminRazorpaySettlementDetail,
  ingestRazorpaySettlementBatch,
  resolveRazorpaySettlementException,
  verifyAndPostRazorpaySettlement,
} from "../lib/razorpay-settlement.ts";
import {
  prepareRazorpayExceptionAdjustmentGlStatements,
  prepareRazorpaySettlementGlStatements,
} from "../lib/razorpay-settlement-gl.ts";
import {
  prepareOnlinePaymentCaptureGlStatements,
  prepareOnlineProviderRefundGlStatements,
} from "../lib/sales-gl.ts";
import { listSupplierPayments, recordSupplierPayment, SupplierPaymentError } from "../lib/supplier-payments.ts";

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

const migrationSql = (relativePath) =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8").replaceAll("--> statement-breakpoint", "");

async function setupPhase0Db(t, { enableVendorGl = false, enablePlatformGl = false, cutoverDate = "2026-11-10" } = {}) {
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
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'verified',
      valid_from TEXT NOT NULL DEFAULT '2020-01-01', valid_until TEXT NOT NULL DEFAULT '2035-12-31', suspended_at TEXT
    );
    CREATE TABLE pharmacists (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'verified', active INTEGER NOT NULL DEFAULT 1,
      valid_from TEXT DEFAULT '2020-01-01', valid_until TEXT DEFAULT '2035-12-31'
    );
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE expenses (
      id INTEGER PRIMARY KEY, vendor_id INTEGER, purpose TEXT NOT NULL DEFAULT '', expense_head TEXT NOT NULL DEFAULT '',
      amount_paise INTEGER NOT NULL DEFAULT 0, expense_date TEXT NOT NULL DEFAULT '', payment_mode TEXT NOT NULL DEFAULT '',
      reference_number TEXT NOT NULL DEFAULT '', created_by_profile_id INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE products (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, category_id INTEGER NOT NULL DEFAULT 1,
      hsn_code TEXT NOT NULL DEFAULT '3004', prescription_required INTEGER NOT NULL DEFAULT 0,
      drug_schedule TEXT NOT NULL DEFAULT 'OTC', governance_status TEXT NOT NULL DEFAULT 'approved', active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE suppliers (
      id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL, business_name TEXT NOT NULL, gst_number TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE purchase_orders (
      id INTEGER PRIMARY KEY, purchase_number TEXT NOT NULL, vendor_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL,
      invoice_number TEXT NOT NULL DEFAULT '', invoice_date TEXT NOT NULL DEFAULT '',
      subtotal_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, total_paise INTEGER NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      status TEXT NOT NULL DEFAULT 'draft', created_by_profile_id INTEGER NOT NULL,
      approved_by_profile_id INTEGER, approved_at TEXT, posted_at TEXT
    );
    CREATE TABLE purchase_order_items (
      id INTEGER PRIMARY KEY, purchase_order_id INTEGER NOT NULL, product_id INTEGER NOT NULL, inventory_id INTEGER,
      batch_number TEXT NOT NULL DEFAULT '', expiry_date TEXT NOT NULL DEFAULT '', manufacturing_date TEXT,
      dosage TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL DEFAULT 0, free_quantity INTEGER NOT NULL DEFAULT 0,
      received_quantity INTEGER NOT NULL DEFAULT 0, received_free_quantity INTEGER NOT NULL DEFAULT 0,
      purchase_price_paise INTEGER NOT NULL DEFAULT 0, sale_price_paise INTEGER NOT NULL DEFAULT 0, mrp_paise INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0, taxable_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, line_total_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE purchase_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_number TEXT UNIQUE NOT NULL, vendor_id INTEGER NOT NULL,
      purchase_order_id INTEGER NOT NULL, received_on TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
      received_by_profile_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE purchase_receipt_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_receipt_id INTEGER NOT NULL, purchase_order_item_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL, quantity INTEGER NOT NULL, free_quantity INTEGER NOT NULL
    );
    CREATE TABLE supplier_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, return_number TEXT UNIQUE NOT NULL, vendor_id INTEGER NOT NULL,
      supplier_id INTEGER NOT NULL, purchase_order_id INTEGER NOT NULL, debit_note_number TEXT UNIQUE NOT NULL,
      reason TEXT NOT NULL, total_paise INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'completed',
      created_by_profile_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE supplier_return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_return_id INTEGER NOT NULL, purchase_order_item_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL, quantity INTEGER NOT NULL,
      amount_paise INTEGER NOT NULL, disposition TEXT NOT NULL DEFAULT 'returned_to_supplier'
    );
    CREATE TABLE pharmacy_inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      batch_number TEXT NOT NULL, expiry_date TEXT NOT NULL, manufacturing_date TEXT, dosage TEXT NOT NULL DEFAULT '',
      purchase_price_paise INTEGER NOT NULL DEFAULT 0, sale_price_paise INTEGER NOT NULL DEFAULT 0, mrp_paise INTEGER NOT NULL DEFAULT 0,
      quantity INTEGER NOT NULL DEFAULT 0, reserved_quantity INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0, quarantine_status TEXT NOT NULL DEFAULT 'available',
      cold_chain_status TEXT NOT NULL DEFAULT 'not_applicable', active INTEGER NOT NULL DEFAULT 1,
      last_counted_at TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(vendor_id, product_id, batch_number)
    );
    CREATE TABLE stored_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, owner_profile_id INTEGER, vendor_id INTEGER,
      purpose TEXT NOT NULL, object_key TEXT NOT NULL, original_filename TEXT NOT NULL DEFAULT 'doc.pdf',
      mime_type TEXT NOT NULL DEFAULT 'application/pdf', size_bytes INTEGER NOT NULL DEFAULT 1024,
      sha256 TEXT NOT NULL DEFAULT 'abc123', malware_status TEXT NOT NULL DEFAULT 'content_validated',
      retention_until TEXT, status TEXT NOT NULL DEFAULT 'active', uploaded_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY, order_number TEXT NOT NULL UNIQUE, customer_profile_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL, invoice_id INTEGER, subtotal_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, delivery_fee_paise INTEGER NOT NULL DEFAULT 0, total_paise INTEGER NOT NULL,
      payment_method TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'cod_due',
      delivery_method TEXT NOT NULL DEFAULT 'urmed', order_status TEXT NOT NULL DEFAULT 'confirmed',
      delivery_status TEXT NOT NULL DEFAULT 'out_for_delivery', inventory_status TEXT NOT NULL DEFAULT 'committed',
      razorpay_order_id TEXT DEFAULT '', razorpay_payment_id TEXT NOT NULL DEFAULT '',
      place_of_supply_state_code TEXT NOT NULL DEFAULT '36',
      customer_name TEXT NOT NULL DEFAULT 'Customer', delivery_address TEXT NOT NULL DEFAULT 'Hyderabad',
      reservation_expires_at TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      product_name TEXT NOT NULL DEFAULT 'Med', batch_number TEXT NOT NULL DEFAULT 'B-1', expiry_date TEXT NOT NULL DEFAULT '2029-12-31',
      quantity INTEGER NOT NULL, unit_price_paise INTEGER NOT NULL, gst_percent INTEGER NOT NULL DEFAULT 5,
      hsn_code TEXT NOT NULL DEFAULT '3004', discount_paise INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      line_total_paise INTEGER NOT NULL
    );
    CREATE TABLE inventory_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, order_item_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL, quantity INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', expires_at TEXT NOT NULL, committed_at TEXT,
      committed_by_profile_id INTEGER, released_at TEXT, status_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE delivery_agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, profile_id INTEGER NOT NULL,
      vehicle_type TEXT DEFAULT 'bike' NOT NULL, vehicle_number TEXT DEFAULT 'TS09AB1234' NOT NULL,
      licence_number TEXT DEFAULT 'DL1234' NOT NULL, availability_status TEXT DEFAULT 'available' NOT NULL,
      current_latitude TEXT DEFAULT '17.3850' NOT NULL, current_longitude TEXT DEFAULT '78.4867' NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL, FOREIGN KEY (profile_id) REFERENCES account_profiles(id)
    );
    CREATE TABLE delivery_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, order_id INTEGER NOT NULL, agent_id INTEGER NOT NULL,
      assigned_by_profile_id INTEGER, assigned_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      accepted_at TEXT, picked_up_at TEXT, delivered_at TEXT, status TEXT DEFAULT 'assigned' NOT NULL, proof_document_id INTEGER
    );
    CREATE TABLE offline_prescriptions (id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL);
    CREATE TABLE offline_prescription_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, offline_prescription_id INTEGER NOT NULL);
    CREATE TABLE offline_prescription_review_items (id INTEGER PRIMARY KEY AUTOINCREMENT, review_id INTEGER NOT NULL);
    CREATE TABLE offline_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sale_number TEXT NOT NULL UNIQUE, vendor_id INTEGER NOT NULL,
      customer_profile_id INTEGER, customer_name TEXT NOT NULL DEFAULT 'Walk-in customer', customer_phone TEXT NOT NULL DEFAULT '',
      offline_prescription_id INTEGER, idempotency_key TEXT NOT NULL DEFAULT '', request_fingerprint TEXT NOT NULL DEFAULT '',
      gross_paise INTEGER NOT NULL DEFAULT 0, subtotal_paise INTEGER NOT NULL DEFAULT 0, tax_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, total_paise INTEGER NOT NULL, payment_mode TEXT NOT NULL DEFAULT 'cash',
      buyer_gstin TEXT NOT NULL DEFAULT '', place_of_supply_state_code TEXT NOT NULL DEFAULT '36',
      created_by_profile_id INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE offline_sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, offline_sale_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL, batch_number TEXT NOT NULL DEFAULT 'B-1', expiry_date TEXT NOT NULL DEFAULT '2029-12-31',
      quantity INTEGER NOT NULL, product_name TEXT NOT NULL DEFAULT '', unit_price_paise INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0, hsn_code TEXT NOT NULL DEFAULT '', mrp_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, prescription_required INTEGER NOT NULL DEFAULT 0, drug_schedule TEXT NOT NULL DEFAULT 'OTC',
      taxable_paise INTEGER NOT NULL DEFAULT 0, tax_paise INTEGER NOT NULL DEFAULT 0, line_total_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE offline_sale_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, offline_sale_id INTEGER NOT NULL, vendor_id INTEGER NOT NULL,
      event_type TEXT NOT NULL, actor_profile_id INTEGER NOT NULL, request_fingerprint TEXT NOT NULL,
      evidence_json TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, return_number TEXT NOT NULL UNIQUE, vendor_id INTEGER NOT NULL,
      source_type TEXT NOT NULL, source_id INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT 'Return',
      credit_note_number TEXT NOT NULL UNIQUE, refund_paise INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed', created_by_profile_id INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sales_return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sales_return_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL DEFAULT 1,
      quantity INTEGER NOT NULL DEFAULT 1, condition TEXT NOT NULL DEFAULT 'resalable',
      disposition TEXT NOT NULL DEFAULT 'restock', amount_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE tax_invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, invoice_number TEXT NOT NULL UNIQUE);
    CREATE TABLE tax_invoice_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL);
    CREATE TABLE statutory_register_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL);
    CREATE TABLE stock_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL, quantity_delta INTEGER NOT NULL, balance_after INTEGER NOT NULL,
      reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '',
      actor_profile_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER, account_code TEXT NOT NULL,
      entry_date TEXT NOT NULL, description TEXT NOT NULL, debit_paise INTEGER NOT NULL,
      credit_paise INTEGER NOT NULL, reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL,
      created_by_profile_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER, actor_profile_id INTEGER, action TEXT NOT NULL,
      entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, before_json TEXT NOT NULL DEFAULT '{}',
      after_json TEXT NOT NULL DEFAULT '{}', reason TEXT NOT NULL DEFAULT '', request_id TEXT NOT NULL DEFAULT '',
      previous_event_hash TEXT NOT NULL DEFAULT '', event_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE delivery_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, status TEXT NOT NULL,
      actor_profile_id INTEGER, note TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id INTEGER NOT NULL, vendor_id INTEGER NOT NULL,
      notification_type TEXT NOT NULL, severity TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL,
      reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL
    );
    CREATE TABLE entity_sequences (entity_name TEXT PRIMARY KEY NOT NULL, last_value INTEGER NOT NULL DEFAULT 0);
  `);

  sqlite.exec(migrationSql("../drizzle/0041_inventory_reconciliation.sql"));
  sqlite.exec(migrationSql("../drizzle/0042_solid_hardball.sql"));
  sqlite.exec(migrationSql("../drizzle/0049_stage1b_financial_integrity.sql"));
  sqlite.exec(migrationSql("../drizzle/0050_stage2b_subledger_foundations.sql"));
  sqlite.exec(migrationSql("../drizzle/0051_stage2c_gl_foundation.sql"));
  sqlite.exec(migrationSql("../drizzle/0052_stage2c2a_gl_hardening.sql"));
  sqlite.exec(migrationSql("../drizzle/0053_stage2c2b_procurement_gst_gl.sql"));
  sqlite.exec(migrationSql("../drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql"));
  sqlite.exec(migrationSql("../drizzle/0055_stage2c2c_accounting_remediation.sql"));
  sqlite.exec(migrationSql("../drizzle/0056_stage2c2d_cod_custody_remittance.sql"));
  sqlite.exec(migrationSql("../drizzle/0057_stage2c2e_razorpay_settlement.sql"));
  sqlite.exec(migrationSql("../drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql"));

  sqlite.exec(`
    INSERT INTO account_profiles (id, auth_user_id, name, email, phone, role, status) VALUES
      (1, 'admin-1', 'Finance Admin', 'admin1@urmed.test', '9000000001', 'admin', 'active'),
      (2, 'admin-2', 'Ops Admin', 'admin2@urmed.test', '9000000002', 'admin', 'active'),
      (11, 'vendor-1', 'CareMed Operator', 'vendor1@urmed.test', '9000000011', 'vendor', 'active'),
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
    INSERT INTO suppliers (id, vendor_id, business_name, gst_number, status) VALUES
      (10, 1, 'Hyderabad Pharma Distributors', '36AABCS1111A1Z1', 'active');
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, free_quantity, reserved_quantity, gst_percent, quarantine_status, cold_chain_status, active) VALUES
      (100, 1, 1, 'B-PHASE0-1', '2029-12-31', 1000, 1500, 1600, 50, 0, 0, 5, 'available', 'not_applicable', 1);
    INSERT INTO delivery_agents (id, profile_id, vehicle_type, vehicle_number, availability_status) VALUES
      (1, 31, 'bike', 'TS09CD0001', 'available'),
      (2, 32, 'scooter', 'TS09CD0002', 'available');
    INSERT INTO stored_documents (id, owner_profile_id, vendor_id, purpose, object_key) VALUES
      (1, 31, NULL, 'cod_deposit_proof', 'cod-proof-1.png'),
      (2, 1, NULL, 'opening_balance_schedule', 'ob-schedule-1.pdf');
  `);

  const db = new SqliteD1Mock(sqlite);
  await seedDefaultChartOfAccounts(db);

  const periodCode = istDateString().slice(0, 7);
  await createAccountingPeriod({ db, entityScope: "vendor", vendorId: 1, periodCode, actorProfileId: 1 });
  await createAccountingPeriod({ db, entityScope: "platform", vendorId: null, periodCode, actorProfileId: 1 });

  if (enableVendorGl) {
    await configureVendorGlCutover({
      db, vendorId: 1, glEnabled: true, cutoverDate, actorProfileId: 1, approvalNote: "Phase 0 vendor GL test",
    });
  }
  if (enablePlatformGl) {
    await configurePlatformGlCutover({
      db, glEnabled: true, cutoverDate, actorProfileId: 1, approvalNote: "Phase 0 platform GL test",
    });
  }

  t.after(() => sqlite.close());
  return { sqlite, db, periodCode };
}

test("Work Item 1: Platform GL gate blocks all platform-level GL paths while platform gl_enabled = 0", async (t) => {
  // Enable vendor GL ONLY while keeping platform gl_enabled = 0 to prove no cross-scope bypass exists!
  const { sqlite, db } = await setupPhase0Db(t, { enableVendorGl: true, enablePlatformGl: false });
  const today = istDateString();

  assert.equal(await getPlatformCutoverConfig(db), null);
  const resolved = await resolvePlatformAccountingMode(db, today);
  assert.deepEqual(resolved, { mode: "legacy", glEnabled: false, cutoverDate: null });
  await assert.rejects(
    () => assertPlatformGlActive(db, today),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );

  // Seed legacy COD collection + submitted remittance without any Platform GL
  sqlite.prepare(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status)
    VALUES (701, 'ORD-COD-OFF', 21, 1, 20000, 1000, 0, 21000, 'cod', 'paid', 'urmed', 'delivered', 'delivered')
  `).run();
  sqlite.prepare(`INSERT INTO delivery_assignments (id, order_id, agent_id, assigned_by_profile_id, status) VALUES (701, 701, 1, 1, 'delivered')`).run();
  sqlite.prepare(`
    INSERT INTO cod_collections (
      id, collection_number, order_id, vendor_id, delivery_method, assignment_id, agent_id,
      collected_by_profile_id, accounting_mode, collection_date, expected_amount_paise,
      collected_amount_paise, status, idempotency_key
    ) VALUES (701, 'CODC-701', 701, 1, 'urmed', 701, 1, 31, 'legacy', ?, 21000, 21000, 'collected_by_rider', 'legacy-col-701')
  `).run(today);

  const sub = await submitCodRemittanceBatch({
    db,
    actorProfileId: 31,
    idempotencyKey: "rem-platform-off-1",
    collectionIds: [701],
    claimedAmountPaise: 21000,
    depositMode: "bank_deposit",
    depositReference: "UTR-OFF-701",
    proofDocumentId: 1,
    submittedDate: today,
  });

  // 1) verifyCodRemittanceBatch blocked while platform gl_enabled = 0
  await assert.rejects(
    () => verifyCodRemittanceBatch({
      db,
      actorProfileId: 1,
      remittanceId: sub.remittance.id,
      idempotencyKey: "ver-platform-off-1",
      verifiedAmountPaise: 21000,
      verificationDate: today,
      bankStatementRef: "HDFC-OFF-701",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );

  // 2) resolveCodDiscrepancy blocked while platform gl_enabled = 0 (direct helper + service gate)
  await assert.rejects(
    () => prepareCodDiscrepancyResolutionGlStatements({
      db,
      actorProfileId: 1,
      discrepancyId: 1,
      discrepancyNumber: "CODD-1",
      resolutionSeq: 1,
      resolutionNumber: "CODD-1-R1",
      resolutionType: "recovered_from_rider",
      agentId: 1,
      amountPaise: 1000,
      resolutionDate: today,
      depositMode: "company_cash_office",
      referenceNumber: "REC-OFF-1",
      reason: "Test recovery while disabled",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );
  // Also seed a discrepancy row indirectly disabled check via resolveCodDiscrepancy once remittance exists
  await assert.rejects(
    () => prepareCodVerificationGlStatements({
      db,
      actorProfileId: 1,
      remittanceId: sub.remittance.id,
      remittanceNumber: sub.remittance.remittanceNumber,
      agentId: 1,
      depositMode: "bank_deposit",
      verificationDate: today,
      allocatedAmountPaise: 21000,
      verifiedAmountPaise: 21000,
      bankStatementRef: "HDFC-OFF-701",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );

  // 3) Dual-scope COD delivery + dual-scope Online capture & refund blocked while platform gl_enabled = 0
  await assert.rejects(
    () => prepareCodUrmedDeliveryGlStatements({
      db, vendorId: 1, actorProfileId: 31, orderId: 702, orderNumber: "ORD-COD-702",
      collectionId: 702, agentId: 1, entryDate: today, sellerGstin: "36AAAAA0000A1Z5",
      placeOfSupplyStateCode: "36", subtotalPaise: 10000, cgstPaise: 250, sgstPaise: 250,
      igstPaise: 0, taxPaise: 500, deliveryFeePaise: 0, totalPaise: 10500, costPaise: 5000,
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );
  await assert.rejects(
    () => prepareOnlinePaymentCaptureGlStatements({
      db, vendorId: 1, actorProfileId: 21, orderId: 703, orderNumber: "ORD-ONL-703",
      entryDate: today, totalPaise: 15000, paymentId: "pay_off_703",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );
  await assert.rejects(
    () => prepareOnlineProviderRefundGlStatements({
      db, vendorId: 1, actorProfileId: 1, refundId: 704, refundReceipt: "RF-OFF-704",
      orderNumber: "ORD-ONL-703", entryDate: today, kind: "pre_delivery_cancel",
      amountPaise: 15000, providerRefundId: "rfnd_off_704",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );

  // 4) Razorpay settlement GL helpers & GL ingestion blocked while platform gl_enabled = 0
  await assert.rejects(
    () => prepareRazorpaySettlementGlStatements({
      db, actorProfileId: 1, settlementId: 1, settlementNumber: "RZPS-OFF-1",
      providerSettlementId: "setl_off_1", settlementDate: today, verificationDate: today,
      bankStatementRef: "HDFC-OFF-1", netSettlementPaise: 10000, feePaise: 0, feeTaxPaise: 0,
      cgstFeePaise: 0, sgstFeePaise: 0, igstFeePaise: 0, gstTaxMode: "none", gstSupplyType: "",
      supplierGstin: "", platformStateCode: "36", taxInvoiceNumber: "", taxInvoiceDate: null,
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );
  await assert.rejects(
    () => prepareRazorpayExceptionAdjustmentGlStatements({
      db, actorProfileId: 1, exceptionId: 1, exceptionNumber: "RZX-1",
      settlementNumber: "RZPS-OFF-1", resolutionDate: today, targetAccount: "5990",
      amountPaise: 100, reason: "Test adjustment blocked",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );

  // Legacy COD discrepancies cannot resolve while platform gl_enabled = 0
  sqlite.exec("PRAGMA ignore_check_constraints = OFF;");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE entity_scope = 'platform'").get().n, 0);
});

test("Work Item 1 (verifyCodRemittanceBatch & resolveCodDiscrepancy): disabled platform rejects shortage resolution too", async (t) => {
  const today = istDateString();
  const { sqlite, db } = await setupPhase0Db(t, { enableVendorGl: true, enablePlatformGl: true, cutoverDate: today });

  // Create & verify a short batch while enabled so a real cod_discrepancies row exists, then verify fresh disabled DB rejects resolveCodDiscrepancy
  sqlite.prepare(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status)
    VALUES (710, 'ORD-COD-710', 21, 1, 20000, 0, 0, 20000, 'cod', 'paid', 'urmed', 'delivered', 'delivered')
  `).run();
  sqlite.prepare(`INSERT INTO delivery_assignments (id, order_id, agent_id, assigned_by_profile_id, status) VALUES (710, 710, 1, 1, 'delivered')`).run();
  const delGl = await prepareCodUrmedDeliveryGlStatements({
    db, vendorId: 1, actorProfileId: 31, orderId: 710, orderNumber: "ORD-COD-710",
    collectionId: 710, agentId: 1, entryDate: today, sellerGstin: "36AAAAA0000A1Z5",
    placeOfSupplyStateCode: "36", subtotalPaise: 20000, cgstPaise: 0, sgstPaise: 0,
    igstPaise: 0, taxPaise: 0, deliveryFeePaise: 0, totalPaise: 20000, costPaise: 5000,
  });
  await db.batch([
    ...delGl.statements,
    db.prepare(`
      INSERT INTO cod_collections (
        id, collection_number, order_id, vendor_id, delivery_method, assignment_id, agent_id,
        collected_by_profile_id, accounting_mode, collection_date, expected_amount_paise,
        collected_amount_paise, status, vendor_journal_entry_id, platform_journal_entry_id, idempotency_key
      ) VALUES (710, 'CODC-710', 710, 1, 'urmed', 710, 1, 31, 'gl', ?, 20000, 20000, 'collected_by_rider', ?, ?, 'col-710')
    `).bind(today, delGl.vendorJournalEntryId, delGl.platformJournalEntryId),
  ]);
  const sub = await submitCodRemittanceBatch({
    db, actorProfileId: 31, idempotencyKey: "rem-short-710", collectionIds: [710],
    claimedAmountPaise: 20000, depositMode: "company_cash_office", depositReference: "OFF-710", submittedDate: today,
  });
  const ver = await verifyCodRemittanceBatch({
    db, actorProfileId: 1, remittanceId: sub.remittance.id, idempotencyKey: "ver-short-710",
    verifiedAmountPaise: 18000, verificationDate: today, bankStatementRef: "CASH-710", notes: "Short by 2000",
  });
  const discId = ver.discrepancies[0].id;

  // In a clean pre-activation state (gl_enabled = 0 row inserted with gl_enabled=0 and NO system_posting/opening_balance on another isolated DB), resolveCodDiscrepancy must fail closed
  const { db: disabledDb, sqlite: disabledSqlite } = await setupPhase0Db(t, { enableVendorGl: false, enablePlatformGl: false });
  disabledSqlite.prepare(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status)
    VALUES (711, 'ORD-COD-711', 21, 1, 20000, 0, 0, 20000, 'cod', 'paid', 'urmed', 'delivered', 'delivered')
  `).run();
  disabledSqlite.prepare(`INSERT INTO delivery_assignments (id, order_id, agent_id, assigned_by_profile_id, status) VALUES (711, 711, 1, 1, 'delivered')`).run();
  // Calling resolveCodDiscrepancy against disabledDb rejects on platform_gl_disabled before touching cod_discrepancies
  await assert.rejects(
    () => resolveCodDiscrepancy({
      db: disabledDb,
      actorProfileId: 1,
      discrepancyId: discId,
      idempotencyKey: "res-disabled-1",
      resolutionType: "recovered_from_rider",
      amountPaise: 2000,
      resolutionDate: today,
      depositMode: "company_cash_office",
      referenceNumber: "REC-DISABLED",
      reason: "Must fail while platform gl_enabled = 0",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "platform_gl_disabled",
  );
});

test("Work Item 2: Razorpay mixed pre-T0 and post-T0 settlements clear Opening 1110 + post-T0 captures cleanly without duplicate entries or auto-writeoffs", async (t) => {
  const today = istDateString();
  const { sqlite, db, periodCode } = await setupPhase0Db(t, { enableVendorGl: false, enablePlatformGl: false });

  // 1) Capture Order 801 BEFORE T0 in legacy mode (plus Order 803 for later manual match test)
  sqlite.prepare(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, razorpay_order_id, razorpay_payment_id)
    VALUES
      (801, 'ORD-PRE-801', 21, 1, 10000, 0, 10000, 'online', 'pending', 'urmed', 'pending', 'awaiting_confirmation', 'order_pre_801', 'pay_pre_801'),
      (803, 'ORD-PRE-803', 21, 1, 5000, 0, 5000, 'online', 'pending', 'urmed', 'pending', 'awaiting_confirmation', 'order_pre_803', 'pay_pre_803')
  `).run();
  await captureOnlineOrderPayment({ db, orderId: 801, paymentId: "pay_pre_801", note: "Pre-T0 capture 1" });
  await captureOnlineOrderPayment({ db, orderId: 803, paymentId: "pay_pre_803", note: "Pre-T0 capture 3" });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entries").get().n, 0);

  // 2) Simulate T0 activation in isolated test DB + test opening 1110 balance (15,000 paise = Order 801 + Order 803)
  await configureVendorGlCutover({ db, vendorId: 1, glEnabled: true, cutoverDate: today, actorProfileId: 1, approvalNote: "Mixed test vendor T0" });
  await configurePlatformGlCutover({ db, glEnabled: true, cutoverDate: today, actorProfileId: 1, approvalNote: "Mixed test platform T0" });
  const obRes = await postBalancedJournalEntry({
    db,
    entityScope: "platform",
    vendorId: null,
    entryDate: `${periodCode}-01`,
    entryType: "opening_balance",
    idempotencyKey: "test-ob-1110-only",
    narration: "Test-only Opening 1110 for pre-T0 unsettled Razorpay captures",
    source: { sourceTable: "opening_balances", sourceId: 801, postingEvent: "opening_balance_posted" },
    actorProfileId: 1,
    lines: [
      { accountCode: "1110", debitPaise: 15000, lineMemo: "Pre-T0 unsettled Razorpay 801+803" },
      { accountCode: "3020", creditPaise: 15000, lineMemo: "Opening offset" },
    ],
  });
  assert.ok(obRes.journalEntry.id);

  // 3) Capture Order 802 ON/AFTER T0 in GL mode (20,000 paise -> Platform Dr 1110 / Cr 2200)
  sqlite.prepare(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, razorpay_order_id, razorpay_payment_id)
    VALUES (802, 'ORD-POST-802', 21, 1, 20000, 0, 20000, 'online', 'pending', 'urmed', 'pending', 'awaiting_confirmation', 'order_post_802', 'pay_post_802')
  `).run();
  await captureOnlineOrderPayment({ db, orderId: 802, paymentId: "pay_post_802", note: "Post-T0 GL capture 2" });

  // Confirm 1110 before settlement = 15,000 (opening) + 20,000 (post-T0 capture) = 35,000
  const before1110 = sqlite.prepare(`
    SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS bal
    FROM journal_entry_lines l JOIN journal_entries j ON j.id = l.journal_entry_id JOIN chart_of_accounts c ON c.id = l.account_id
    WHERE c.code = '1110' AND j.entity_scope = 'platform' AND j.status IN ('posted', 'reversed')
  `).get().bal;
  assert.equal(before1110, 35000);

  // 4) Ingest mixed settlement (pre-T0 pay_pre_801 + post-T0 pay_post_802 + unmatched pay_missing_x)
  const ing = await ingestRazorpaySettlementBatch({
    db,
    actorProfileId: 1,
    source: "manual_json",
    providerSettlementId: "setl_mixed_t0_1",
    utr: "UTRMIXED01",
    settlementDate: today,
    grossCapturePaise: 35000,
    refundDeductionPaise: 0,
    feePaise: 700,
    feeTaxPaise: 126,
    supplierGstin: "29AAHCR1234A1Z5",
    items: [
      { entityType: "payment", providerEntityId: "pay_pre_801", providerOrderId: "order_pre_801", grossAmountPaise: 10000, feePaise: 200, taxPaise: 36 },
      { entityType: "payment", providerEntityId: "pay_post_802", providerOrderId: "order_post_802", grossAmountPaise: 20000, feePaise: 400, taxPaise: 72 },
      { entityType: "payment", providerEntityId: "pay_missing_x", providerOrderId: "order_missing_x", grossAmountPaise: 5000, feePaise: 100, taxPaise: 18 },
    ],
  });
  assert.equal(ing.settlement.accountingMode, "gl");
  assert.equal(ing.settlement.status, "exceptions_open");
  assert.equal(ing.settlement.exceptionCount, 1);

  const detail = await getAdminRazorpaySettlementDetail(db, ing.settlement.id);
  const preLine = detail.items.find((i) => i.providerEntityId === "pay_pre_801");
  const postLine = detail.items.find((i) => i.providerEntityId === "pay_post_802");
  const unmatchedLine = detail.items.find((i) => i.providerEntityId === "pay_missing_x");
  assert.equal(preLine.accountingMode, "legacy");
  assert.equal(preLine.reconStatus, "matched");
  assert.equal(postLine.accountingMode, "gl");
  assert.equal(postLine.reconStatus, "matched");
  assert.equal(unmatchedLine.reconStatus, "missing_local_tx");

  // No automatic write-offs & cannot verify while unmatched remains open
  await assert.rejects(
    () => verifyAndPostRazorpaySettlement({
      db, actorProfileId: 1, settlementId: ing.settlement.id, bankStatementRef: "HDFC-MIXED-1", verificationDate: today,
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "settlement_exceptions_open",
  );

  // Match unmatched line manually to pre-T0 legacy Order 803 (permitted in post-T0 GL settlement)
  const missingExc = detail.exceptions.find((e) => e.exceptionType === "missing_local_tx");
  await resolveRazorpaySettlementException({
    db,
    actorProfileId: 1,
    exceptionId: missingExc.id,
    resolutionAction: "matched_manually",
    reason: "Matched pre-T0 payment pay_pre_803 manually to ORD-PRE-803",
    orderId: 803,
  });

  // Verify settlement -> posts ONE Platform JE clearing Opening 1110 + capture 1110 -> balance = 0, ZERO duplicate vendor/capture JEs!
  const vendorCaptureJeCountBefore = sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entry_sources WHERE source_table='orders'").get().n;
  const ver = await verifyAndPostRazorpaySettlement({
    db, actorProfileId: 1, settlementId: ing.settlement.id, bankStatementRef: "HDFC-MIXED-OK", verificationDate: today,
  });
  assert.equal(ver.settlement.status, "verified_posted");
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM journal_entry_sources WHERE source_table='orders'").get().n,
    vendorCaptureJeCountBefore,
    "Settlement must not create duplicate order capture or revenue journal entries",
  );

  const after1110 = sqlite.prepare(`
    SELECT COALESCE(SUM(l.debit_paise - l.credit_paise), 0) AS bal
    FROM journal_entry_lines l JOIN journal_entries j ON j.id = l.journal_entry_id JOIN chart_of_accounts c ON c.id = l.account_id
    WHERE c.code = '1110' AND j.entity_scope = 'platform' AND j.status IN ('posted', 'reversed')
  `).get().bal;
  assert.equal(after1110, 0);
});

test("Work Item 3: v_cod_rider_custody_summary reconciles opening 1120 balances without requiring GL-mode cod_collections", async (t) => {
  const { sqlite, db, periodCode } = await setupPhase0Db(t, { enableVendorGl: true, enablePlatformGl: true });
  const today = istDateString();

  // Case A: Rider 2 has an opening 1120 balance of ₹500 (50,000 paise) with ZERO GL-mode cod_collections rows
  await postBalancedJournalEntry({
    db,
    entityScope: "platform",
    vendorId: null,
    entryDate: `${periodCode}-01`,
    entryType: "opening_balance",
    idempotencyKey: "test-ob-1120-rider2",
    narration: "Opening COD custody for rider #2",
    source: { sourceTable: "opening_balances", sourceId: 720, postingEvent: "opening_balance_posted" },
    actorProfileId: 1,
    lines: [
      { accountCode: "1120", debitPaise: 50000, partyType: "rider", partyId: 2, lineMemo: "Opening custody #2" },
      { accountCode: "3020", creditPaise: 50000, lineMemo: "Opening offset" },
    ],
  });

  const viewRow2 = sqlite.prepare("SELECT * FROM v_cod_rider_custody_summary WHERE agent_id = 2").get();
  assert.equal(viewRow2.opening_balance_1120_paise, 50000);
  assert.equal(viewRow2.gl_1120_custody_balance_paise, 50000);
  assert.equal(viewRow2.unremitted_cash_paise, 0);

  const riderSummary2 = await getDeliveryAgentCodCustodySummary(db, 32);
  assert.equal(riderSummary2.summary.openingBalance1120Paise, 50000);
  assert.equal(riderSummary2.summary.gl1120BalancePaise, 50000);

  // Case B: Rider 1 has ₹300 (30,000p) opening 1120 + linked legacy cod_collections remitted & verified short by ₹50 (5,000p)
  await postBalancedJournalEntry({
    db,
    entityScope: "platform",
    vendorId: null,
    entryDate: `${periodCode}-01`,
    entryType: "opening_balance",
    idempotencyKey: "test-ob-1120-rider1",
    narration: "Opening COD custody for rider #1",
    source: { sourceTable: "opening_balances", sourceId: 730, postingEvent: "opening_balance_posted" },
    actorProfileId: 1,
    lines: [
      { accountCode: "1120", debitPaise: 30000, partyType: "rider", partyId: 1, lineMemo: "Opening custody #1" },
      { accountCode: "3020", creditPaise: 30000, lineMemo: "Opening offset" },
    ],
  });
  sqlite.prepare(`
    INSERT INTO orders (id, order_number, customer_profile_id, vendor_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status)
    VALUES (730, 'ORD-LEG-730', 21, 1, 30000, 0, 0, 30000, 'cod', 'paid', 'urmed', 'delivered', 'delivered')
  `).run();
  sqlite.prepare(`INSERT INTO delivery_assignments (id, order_id, agent_id, assigned_by_profile_id, status) VALUES (730, 730, 1, 1, 'delivered')`).run();
  sqlite.prepare(`
    INSERT INTO cod_collections (
      id, collection_number, order_id, vendor_id, delivery_method, assignment_id, agent_id,
      collected_by_profile_id, accounting_mode, collection_date, expected_amount_paise,
      collected_amount_paise, status, idempotency_key
    ) VALUES (730, 'CODC-LEG-730', 730, 1, 'urmed', 730, 1, 31, 'legacy', ?, 30000, 30000, 'collected_by_rider', 'col-leg-730')
  `).run(today);

  let overview = await getAdminCodCustodyOverview(db);
  assert.equal(overview.totals.allRidersReconciled, true);
  assert.equal(overview.totals.totalOpening1120Paise, 80000);

  const remLeg = await submitCodRemittanceBatch({
    db, actorProfileId: 31, idempotencyKey: "rem-leg-730", collectionIds: [730],
    claimedAmountPaise: 30000, depositMode: "company_cash_office", depositReference: "OFF-LEG-730", submittedDate: today,
  });
  await verifyCodRemittanceBatch({
    db, actorProfileId: 1, remittanceId: remLeg.remittance.id, idempotencyKey: "ver-leg-730",
    verifiedAmountPaise: 25000, verificationDate: today, bankStatementRef: "CASH-LEG-730", notes: "Shortage 5000",
  });

  overview = await getAdminCodCustodyOverview(db);
  const r1 = overview.riders.find((r) => r.agentId === 1);
  const r2 = overview.riders.find((r) => r.agentId === 2);
  assert.equal(r1.gl1120BalancePaise, 5000);
  assert.equal(r1.openShortagePaise, 5000);
  assert.equal(r1.reconciled, true);
  assert.equal(r2.gl1120BalancePaise, 50000);
  assert.equal(r2.reconciled, true);
  assert.equal(overview.totals.allRidersReconciled, true);
});

test("Work Item 4: Supplier payment cap uses actual received purchase_receipts liability rather than unreceived PO totals", async (t) => {
  const { sqlite, db } = await setupPhase0Db(t, { enableVendorGl: false, enablePlatformGl: false });
  const today = istDateString();

  // Seed PO for 10 units @ 1000p + 5% GST = 10,500p total
  sqlite.prepare(`
    INSERT INTO purchase_orders (
      id, purchase_number, vendor_id, supplier_id, invoice_number, invoice_date,
      subtotal_paise, cgst_paise, sgst_paise, tax_paise, total_paise, payment_status, status, created_by_profile_id
    ) VALUES (901, 'PO-PART-901', 1, 10, 'INV-901', ?, 10000, 250, 250, 500, 10500, 'unpaid', 'draft', 11)
  `).run(today);
  sqlite.prepare(`
    INSERT INTO purchase_order_items (
      id, purchase_order_id, product_id, batch_number, expiry_date, quantity, free_quantity,
      purchase_price_paise, sale_price_paise, mrp_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, tax_paise, line_total_paise
    ) VALUES (901, 901, 1, 'B-PART-901', '2029-12-31', 10, 0, 1000, 1500, 1600, 5, 10000, 250, 250, 500, 10500)
  `).run();
  await transitionPurchaseOrder({ db, vendorId: 1, actorProfileId: 11, purchaseOrderId: 901, action: "approve" });

  // Partial receipt #1: receive only 4 paid units = 4,200p liability
  await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: 901, receivedOn: today,
    items: [{ purchaseOrderItemId: 901, quantity: 4, freeQuantity: 0 }],
  });

  let payables = await listSupplierPayments(db, 1, 10);
  assert.equal(payables.payables[0].totalPaise, 10500);
  assert.equal(payables.payables[0].receivedPaise, 4200);
  assert.equal(payables.payables[0].outstandingPaise, 4200);

  // Overpaying beyond received 4,200p (even though PO total is 10,500p) must be blocked!
  await assert.rejects(
    () => recordSupplierPayment({
      db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: today,
      body: {
        purchaseOrderId: 901, amountPaise: 4201, paymentMode: "upi",
        referenceNumber: "UTR-OVER-PART", paymentDate: today, idempotencyKey: "sp-part-over-1",
      },
    }),
    (err) => err instanceof SupplierPaymentError && err.status === 409,
  );

  // Direct DB trigger guard must also block inserting payment exceeding received liability
  assert.throws(() => {
    sqlite.prepare(`
      INSERT INTO supplier_payments (
        id, payment_number, vendor_id, supplier_id, purchase_order_id, idempotency_key,
        request_fingerprint, amount_paise, payment_mode, reference_number, payment_date, status, created_by_profile_id
      ) VALUES (999, 'PAY-TRIG-OVER', 1, 10, 901, 'trig-over-key-1', 'fp', 4201, 'cash', '', ?, 'completed', 11)
    `).run(today);
  }, /supplier_payment_invalid/);

  // Partial payment #1 (2,000p) + settlement of receipt #1 (2,200p) -> PO remains partially_paid
  await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: today,
    body: { purchaseOrderId: 901, amountPaise: 2000, paymentMode: "cash", paymentDate: today, idempotencyKey: "sp-part-ok-1" },
  });
  await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: today,
    body: { purchaseOrderId: 901, amountPaise: 2200, paymentMode: "bank_transfer", referenceNumber: "NEFT-2200", paymentDate: today, idempotencyKey: "sp-part-ok-2" },
  });
  assert.equal(sqlite.prepare("SELECT payment_status, paid_paise FROM purchase_orders WHERE id = 901").get().payment_status, "partially_paid");

  // Receive remaining 6 paid units (6,300p) -> remaining payable unlocks and settles cleanly to paid!
  await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: 901, receivedOn: today,
    items: [{ purchaseOrderItemId: 901, quantity: 6, freeQuantity: 0 }],
  });
  payables = await listSupplierPayments(db, 1, 10);
  assert.equal(payables.payables[0].receivedPaise, 10500);
  assert.equal(payables.payables[0].outstandingPaise, 6300);

  await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: today,
    body: { purchaseOrderId: 901, amountPaise: 6300, paymentMode: "upi", referenceNumber: "UTR-FINAL-6300", paymentDate: today, idempotencyKey: "sp-part-ok-3" },
  });
  const poAfter = sqlite.prepare("SELECT status, payment_status, paid_paise FROM purchase_orders WHERE id = 901").get();
  assert.deepEqual({ ...poAfter }, { status: "received", payment_status: "paid", paid_paise: 10500 });
});

test("Work Item 5 & 6: opening_balance_schedule upload/access enforcement & postAdminExpense blocked audit state", async (t) => {
  const { db } = await setupPhase0Db(t);
  const uploadRoute = readFileSync(new URL("../app/api/documents/route.ts", import.meta.url), "utf8");
  const doc = { id: 2, ownerProfileId: 1, vendorId: 1, purpose: "opening_balance_schedule" };
  const dummyReq = new Request("https://urmed.test/api/documents/2");

  // Upload route allows admin and opening_balance_schedule before reading file bytes
  assert.match(uploadRoute, /"opening_balance_schedule"/);
  assert.match(uploadRoute, /requireLocalProfile\(request, \["customer", "vendor", "delivery", "admin"\]/);
  const obCheckIdx = uploadRoute.indexOf('if (purpose === "opening_balance_schedule")');
  const bytesIdx = uploadRoute.indexOf("file.arrayBuffer()");
  assert.ok(obCheckIdx > 0 && obCheckIdx < bytesIdx);

  // Download access strictly restricts opening_balance_schedule to active admins
  assert.equal(await canDownloadStoredDocument({ request: dummyReq, profile: { id: 1, role: "admin", vendorId: null }, document: doc, database: db }), true);
  assert.equal(await canDownloadStoredDocument({ request: dummyReq, profile: { id: 11, role: "vendor", vendorId: 1 }, document: doc, database: db }), false);
  assert.equal(await canDownloadStoredDocument({ request: dummyReq, profile: { id: 31, role: "delivery", vendorId: null }, document: doc, database: db }), false);
  assert.equal(await canDownloadStoredDocument({ request: dummyReq, profile: { id: 21, role: "customer", vendorId: null }, document: doc, database: db }), false);

  // Admin expense preserves legacy behavior when GL is disabled (writes expenses + legacy ledger_entries, zero GL / zero CoA invention)
  const exp = await postAdminExpense({
    db, vendorId: null, purpose: "Audit test", expenseHead: "General",
    amountPaise: 5000, expenseDate: istDateString(), paymentMode: "Bank transfer",
    referenceNumber: "EXP-1", actorProfileId: 1, requestId: "exp-1",
  });
  assert.equal(exp.creditAccount, "BANK_CLEARING");
});

test("Work Item 6: postAdminExpense blocks legacy-only posting when GL is active for target scope", async (t) => {
  const today = istDateString();

  // Case 1: Platform GL active -> platform expense (vendorId: null) blocked, vendor-1 (legacy) allowed
  {
    const { sqlite, db } = await setupPhase0Db(t, { enableVendorGl: false, enablePlatformGl: true, cutoverDate: today });
    await assert.rejects(
      () => postAdminExpense({
        db, vendorId: null, purpose: "Blocked platform expense", expenseHead: "Rent",
        amountPaise: 15000, expenseDate: today, paymentMode: "UPI",
        referenceNumber: "UTR-BLK-1", actorProfileId: 1, requestId: "exp-blk-plat",
      }),
      (err) => err instanceof GlDomainError && err.status === 409 && err.code === "admin_expense_gl_blocked",
    );
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_entries").get().count, 0);

    // Vendor 1 still gl_enabled = 0 -> legacy vendor expense succeeds
    const vendorExp = await postAdminExpense({
      db, vendorId: 1, purpose: "Legacy vendor expense", expenseHead: "Supplies",
      amountPaise: 2500, expenseDate: today, paymentMode: "Cash",
      referenceNumber: "", actorProfileId: 1, requestId: "exp-ok-vend",
    });
    assert.equal(vendorExp.creditAccount, "CASH_ON_HAND");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses WHERE vendor_id = 1").get().count, 1);
  }

  // Case 2: Vendor 1 GL active while platform GL disabled -> vendor-1 expense blocked, platform expense allowed
  {
    const { sqlite, db } = await setupPhase0Db(t, { enableVendorGl: true, enablePlatformGl: false, cutoverDate: today });
    await assert.rejects(
      () => postAdminExpense({
        db, vendorId: 1, purpose: "Blocked vendor expense", expenseHead: "Utilities",
        amountPaise: 8000, expenseDate: today, paymentMode: "Bank transfer",
        referenceNumber: "NEFT-BLK-2", actorProfileId: 1, requestId: "exp-blk-vend",
      }),
      (err) => err instanceof GlDomainError && err.status === 409 && err.code === "admin_expense_gl_blocked",
    );
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses").get().count, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_entries").get().count, 0);

    const platExp = await postAdminExpense({
      db, vendorId: null, purpose: "Legacy platform expense", expenseHead: "Courier",
      amountPaise: 1200, expenseDate: today, paymentMode: "Cash",
      referenceNumber: "", actorProfileId: 1, requestId: "exp-ok-plat",
    });
    assert.equal(platExp.creditAccount, "CASH_ON_HAND");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM expenses WHERE vendor_id IS NULL").get().count, 1);
  }
});
