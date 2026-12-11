import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { expenseCreditAccountForPaymentMode, postAdminExpense } from "../lib/admin-expense.ts";
import { loadAdminSalesReport, loadAdminStockReport } from "../lib/admin-reporting.ts";
import { listCustomerReceivables, listVendorReceivables, recordCustomerCreditCollection, CustomerReceivableError } from "../lib/customer-credit-collections.ts";
import { istDateString } from "../lib/date-controls.ts";
import { applyInventoryAdjustment, completeInventoryCount } from "../lib/inventory-adjustments.ts";
import { captureOnlineOrderPayment } from "../lib/inventory-reservations.ts";
import { beginOrderRefund, reconcileProviderRefund } from "../lib/payment-lifecycle.ts";
import { receivePurchaseOrder, PurchaseTransitionError, transitionPurchaseOrder } from "../lib/purchase-lifecycle.ts";
import { processVendorSalesReturn } from "../lib/sales-returns.ts";
import { listSupplierPayments, recordSupplierPayment, SupplierPaymentError } from "../lib/supplier-payments.ts";
import { completeSupplierReturn } from "../lib/supplier-returns.ts";

class Stmt {
  constructor(sqlite, sql) { this.sqlite = sqlite; this.sql = sql; this.values = []; }
  bind(...v) { this.values = v; return this; }
  async first() { return this.sqlite.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return { results: this.sqlite.prepare(this.sql).all(...this.values) }; }
  async run() {
    const r = this.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

class D1Mock {
  constructor(sqlite) { this.sqlite = sqlite; }
  prepare(sql) { return new Stmt(this.sqlite, sql); }
  async batch(stmts) {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const res = [];
      for (const s of stmts) res.push(await s.run());
      this.sqlite.exec("COMMIT");
      return res;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

const migrationSql = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), "utf8")
  .replaceAll("--> statement-breakpoint", "");

function setupFinancialDb(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE account_profiles (
      id INTEGER PRIMARY KEY, auth_user_id TEXT, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'vendor',
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE vendors (
      id INTEGER PRIMARY KEY, business_name TEXT NOT NULL, address TEXT NOT NULL DEFAULT 'Store Addr',
      email TEXT NOT NULL DEFAULT 'rx@store.test', gst_number TEXT NOT NULL DEFAULT '36ABCDE1234F1Z5',
      latitude TEXT DEFAULT '17.43', longitude TEXT DEFAULT '78.40'
    );
    CREATE TABLE manufacturers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE products (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, manufacturer TEXT DEFAULT '', manufacturer_id INTEGER,
      hsn_code TEXT DEFAULT '30049099', active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE pharmacy_inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      batch_number TEXT NOT NULL, expiry_date TEXT NOT NULL, manufacturing_date TEXT,
      dosage TEXT NOT NULL DEFAULT '', purchase_price_paise INTEGER NOT NULL DEFAULT 0,
      sale_price_paise INTEGER NOT NULL DEFAULT 0, mrp_paise INTEGER NOT NULL DEFAULT 0,
      quantity INTEGER NOT NULL DEFAULT 0, free_quantity INTEGER NOT NULL DEFAULT 0,
      reserved_quantity INTEGER NOT NULL DEFAULT 0, reorder_level INTEGER NOT NULL DEFAULT 5,
      gst_percent INTEGER NOT NULL DEFAULT 5, quarantine_status TEXT NOT NULL DEFAULT 'available',
      cold_chain_status TEXT NOT NULL DEFAULT 'not_applicable', last_counted_at TEXT,
      active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(vendor_id, product_id, batch_number)
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY, order_number TEXT NOT NULL, vendor_id INTEGER NOT NULL,
      customer_profile_id INTEGER NOT NULL, subtotal_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, delivery_fee_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL, payment_method TEXT NOT NULL, payment_status TEXT NOT NULL,
      delivery_method TEXT NOT NULL DEFAULT 'urmed',
      inventory_status TEXT NOT NULL, order_status TEXT NOT NULL, delivery_status TEXT NOT NULL,
      place_of_supply_state_code TEXT NOT NULL DEFAULT '36', customer_name TEXT NOT NULL DEFAULT 'Customer',
      delivery_address TEXT NOT NULL DEFAULT 'Hyderabad', razorpay_payment_id TEXT NOT NULL DEFAULT '',
      reservation_expires_at TEXT,
      captured_at TEXT, delivered_at TEXT, provider_settlement_ref TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL DEFAULT 1, quantity INTEGER NOT NULL, unit_price_paise INTEGER NOT NULL,
      discount_paise INTEGER NOT NULL DEFAULT 0, taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, unit_cost_paise INTEGER NOT NULL DEFAULT 0,
      cost_paise INTEGER NOT NULL DEFAULT 0, line_total_paise INTEGER NOT NULL
    );
    CREATE TABLE inventory_reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, order_item_id INTEGER NOT NULL,
      vendor_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL, quantity INTEGER NOT NULL,
      status TEXT NOT NULL, expires_at TEXT NOT NULL, committed_at TEXT, committed_by_profile_id INTEGER,
      status_reason TEXT DEFAULT '', updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE offline_sales (
      id INTEGER PRIMARY KEY, sale_number TEXT NOT NULL, vendor_id INTEGER NOT NULL,
      customer_profile_id INTEGER, customer_name TEXT NOT NULL DEFAULT 'Walk-in',
      customer_phone TEXT NOT NULL DEFAULT '', buyer_gstin TEXT NOT NULL DEFAULT '',
      place_of_supply_state_code TEXT NOT NULL DEFAULT '36',
      gross_paise INTEGER NOT NULL DEFAULT 0, discount_paise INTEGER NOT NULL DEFAULT 0,
      subtotal_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, total_paise INTEGER NOT NULL,
      payment_mode TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE offline_sale_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, offline_sale_id INTEGER NOT NULL, vendor_id INTEGER NOT NULL,
      event_type TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE offline_sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, offline_sale_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL, quantity INTEGER NOT NULL, unit_price_paise INTEGER NOT NULL,
      discount_paise INTEGER NOT NULL DEFAULT 0, taxable_paise INTEGER NOT NULL,
      cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, unit_cost_paise INTEGER NOT NULL DEFAULT 0,
      cost_paise INTEGER NOT NULL DEFAULT 0, line_total_paise INTEGER NOT NULL
    );
    CREATE TABLE tax_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_number TEXT NOT NULL UNIQUE, vendor_id INTEGER NOT NULL,
      source_type TEXT NOT NULL, source_id INTEGER NOT NULL, source_number TEXT NOT NULL,
      seller_name TEXT NOT NULL, seller_address TEXT NOT NULL, seller_email TEXT NOT NULL,
      seller_gstin TEXT NOT NULL, buyer_name TEXT NOT NULL, buyer_address TEXT NOT NULL,
      buyer_gstin TEXT NOT NULL, place_of_supply_state_code TEXT NOT NULL, payment_mode TEXT NOT NULL,
      currency TEXT NOT NULL, gross_paise INTEGER NOT NULL, discount_paise INTEGER NOT NULL,
      subtotal_paise INTEGER NOT NULL, cgst_paise INTEGER NOT NULL, sgst_paise INTEGER NOT NULL,
      igst_paise INTEGER NOT NULL, delivery_fee_paise INTEGER NOT NULL, total_paise INTEGER NOT NULL,
      snapshot_version INTEGER NOT NULL, issued_by_profile_id INTEGER NOT NULL,
      issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE suppliers (
      id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL, business_name TEXT NOT NULL,
      gst_number TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE purchase_orders (
      id INTEGER PRIMARY KEY, purchase_number TEXT NOT NULL, vendor_id INTEGER NOT NULL,
      supplier_id INTEGER NOT NULL, invoice_number TEXT NOT NULL, invoice_date TEXT NOT NULL,
      supplier_gstin TEXT NOT NULL DEFAULT '', place_of_supply_state_code TEXT NOT NULL DEFAULT '',
      supply_type TEXT NOT NULL DEFAULT '',
      subtotal_paise INTEGER NOT NULL, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL, total_paise INTEGER NOT NULL,
      paid_paise INTEGER NOT NULL DEFAULT 0, payment_status TEXT NOT NULL DEFAULT 'unpaid',
      status TEXT NOT NULL, created_by_profile_id INTEGER NOT NULL,
      approved_by_profile_id INTEGER, approved_at TEXT, cancelled_by_profile_id INTEGER,
      cancelled_at TEXT, cancellation_reason TEXT NOT NULL DEFAULT '', posted_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE purchase_order_items (
      id INTEGER PRIMARY KEY, purchase_order_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      inventory_id INTEGER, batch_number TEXT NOT NULL, expiry_date TEXT NOT NULL,
      manufacturing_date TEXT, dosage TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL,
      free_quantity INTEGER NOT NULL DEFAULT 0, received_quantity INTEGER NOT NULL DEFAULT 0,
      received_free_quantity INTEGER NOT NULL DEFAULT 0, purchase_price_paise INTEGER NOT NULL,
      sale_price_paise INTEGER NOT NULL, mrp_paise INTEGER NOT NULL, gst_percent INTEGER NOT NULL,
      taxable_paise INTEGER NOT NULL, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL, line_total_paise INTEGER NOT NULL
    );
    CREATE TABLE purchase_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_number TEXT UNIQUE NOT NULL,
      vendor_id INTEGER NOT NULL, purchase_order_id INTEGER NOT NULL, received_on TEXT NOT NULL,
      notes TEXT NOT NULL,
      idempotency_key TEXT NOT NULL DEFAULT '', request_fingerprint TEXT NOT NULL DEFAULT '',
      supplier_gstin TEXT NOT NULL DEFAULT '', place_of_supply_state_code TEXT NOT NULL DEFAULT '',
      supply_type TEXT NOT NULL DEFAULT '', subtotal_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, tax_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL DEFAULT 0,
      received_by_profile_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE purchase_receipt_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_receipt_id INTEGER NOT NULL,
      purchase_order_item_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL, free_quantity INTEGER NOT NULL,
      purchase_price_paise INTEGER NOT NULL DEFAULT 0, gst_percent INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      line_total_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE supplier_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, return_number TEXT UNIQUE NOT NULL,
      vendor_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL, purchase_order_id INTEGER NOT NULL,
      debit_note_number TEXT UNIQUE NOT NULL, reason TEXT NOT NULL,
      idempotency_key TEXT NOT NULL DEFAULT '', request_fingerprint TEXT NOT NULL DEFAULT '',
      supplier_gstin TEXT NOT NULL DEFAULT '', place_of_supply_state_code TEXT NOT NULL DEFAULT '',
      supply_type TEXT NOT NULL DEFAULT '',
      taxable_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'completed',
      created_by_profile_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE supplier_return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_return_id INTEGER NOT NULL,
      purchase_order_item_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL, free_quantity INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0, taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, amount_paise INTEGER NOT NULL,
      disposition TEXT NOT NULL DEFAULT 'returned_to_supplier'
    );
    CREATE TABLE sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, return_number TEXT UNIQUE NOT NULL,
      vendor_id INTEGER NOT NULL, source_type TEXT NOT NULL, source_id INTEGER NOT NULL,
      return_category TEXT NOT NULL DEFAULT 'post_delivery_return',
      receivable_offset_paise INTEGER NOT NULL DEFAULT 0,
      idempotency_key TEXT NOT NULL DEFAULT '', request_fingerprint TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL, credit_note_number TEXT UNIQUE NOT NULL,
      gross_paise INTEGER NOT NULL DEFAULT 0, discount_paise INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, refund_paise INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed', created_by_profile_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sales_return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sales_return_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL, quantity INTEGER NOT NULL, condition TEXT NOT NULL,
      disposition TEXT NOT NULL, gross_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0, taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, tax_paise INTEGER NOT NULL DEFAULT 0,
      cost_paise INTEGER NOT NULL DEFAULT 0, amount_paise INTEGER NOT NULL
    );
    CREATE TABLE expenses (
      id INTEGER PRIMARY KEY, vendor_id INTEGER, purpose TEXT NOT NULL, expense_head TEXT NOT NULL,
      amount_paise INTEGER NOT NULL, expense_date TEXT NOT NULL, payment_mode TEXT NOT NULL,
      reference_number TEXT NOT NULL, created_by_profile_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE categories (id INTEGER PRIMARY KEY);
    CREATE TABLE inventory_adjustment_reason_codes (
      code TEXT PRIMARY KEY, label TEXT NOT NULL, direction TEXT NOT NULL,
      requires_notes INTEGER NOT NULL, active INTEGER NOT NULL, sort_order INTEGER NOT NULL
    );
    CREATE TABLE inventory_count_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_number TEXT UNIQUE NOT NULL,
      idempotency_key TEXT NOT NULL, vendor_id INTEGER NOT NULL, scope_label TEXT NOT NULL,
      notes TEXT NOT NULL, status TEXT NOT NULL, line_count INTEGER NOT NULL,
      variance_line_count INTEGER NOT NULL, net_variance_quantity INTEGER NOT NULL,
      completed_by_profile_id INTEGER NOT NULL, completed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(vendor_id, idempotency_key)
    );
    CREATE TABLE inventory_count_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, count_session_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL, expected_quantity INTEGER NOT NULL,
      counted_quantity INTEGER NOT NULL, variance_quantity INTEGER NOT NULL,
      reserved_quantity_snapshot INTEGER NOT NULL, UNIQUE(count_session_id, inventory_id)
    );
    CREATE TABLE inventory_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, adjustment_number TEXT UNIQUE NOT NULL,
      idempotency_key TEXT NOT NULL, vendor_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      source_type TEXT NOT NULL, source_id INTEGER, reason_code TEXT NOT NULL,
      reason_label TEXT NOT NULL, expected_quantity INTEGER NOT NULL,
      quantity_before INTEGER NOT NULL, quantity_delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL, reserved_quantity_snapshot INTEGER NOT NULL,
      unit_cost_paise INTEGER NOT NULL DEFAULT 0, cost_paise INTEGER NOT NULL DEFAULT 0,
      free_quantity_delta INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL,
      created_by_profile_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(vendor_id, idempotency_key)
    );
    CREATE TABLE stock_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL, quantity_delta INTEGER NOT NULL, balance_after INTEGER NOT NULL,
      reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL, reason TEXT NOT NULL,
      actor_profile_id INTEGER NOT NULL
    );
    CREATE TABLE ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER, account_code TEXT NOT NULL,
      entry_date TEXT NOT NULL, description TEXT NOT NULL, debit_paise INTEGER NOT NULL,
      credit_paise INTEGER NOT NULL, reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL,
      created_by_profile_id INTEGER
    );
    CREATE TABLE delivery_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, status TEXT NOT NULL,
      actor_profile_id INTEGER, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id INTEGER NOT NULL, vendor_id INTEGER NOT NULL,
      notification_type TEXT NOT NULL, severity TEXT NOT NULL, title TEXT NOT NULL,
      message TEXT NOT NULL, reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL
    );
    CREATE TABLE audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER, actor_profile_id INTEGER,
      action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      before_json TEXT NOT NULL, after_json TEXT NOT NULL, reason TEXT NOT NULL, request_id TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL, event_hash TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE entity_sequences (
      entity_name TEXT PRIMARY KEY NOT NULL, last_value INTEGER NOT NULL DEFAULT 0
    );
  `);
  sqlite.exec(migrationSql("../drizzle/0042_solid_hardball.sql"));
  sqlite.exec(migrationSql("../drizzle/0049_stage1b_financial_integrity.sql"));
  // Execute only the CREATE TABLE / INDEX / TRIGGER statements from 0050 (columns are already defined cleanly above)
  const raw0050 = migrationSql("../drizzle/0050_stage2b_subledger_foundations.sql");
  const splitIdx = raw0050.indexOf("CREATE TABLE IF NOT EXISTS `supplier_payments`");
  sqlite.exec(raw0050.slice(splitIdx));

  sqlite.exec(`
    INSERT INTO account_profiles VALUES (1, 'auth-cust-1', 'Asha Rao', 'customer', 'active');
    INSERT INTO account_profiles VALUES (2, 'auth-cust-2', 'Vikram Das', 'customer', 'active');
    INSERT INTO account_profiles VALUES (11, 'auth-vendor-1', 'Pharmacy Owner', 'vendor', 'active');
    INSERT INTO vendors (id, business_name) VALUES (1, 'Central Meds');
    INSERT INTO manufacturers VALUES (1, 'Safe Pharma');
    INSERT INTO products (id, name, manufacturer, manufacturer_id) VALUES (1, 'Amoxicillin 500mg', 'Safe Pharma', 1);
    INSERT INTO suppliers (id, vendor_id, business_name) VALUES (10, 1, 'Metro Distributors');
    INSERT OR IGNORE INTO entity_sequences (entity_name, last_value) VALUES ('purchase_receipts', 0), ('supplier_returns', 0);
    INSERT INTO inventory_adjustment_reason_codes VALUES
      ('damage', 'Damaged stock', 'decrease', 1, 1, 10),
      ('found_stock', 'Found stock', 'increase', 1, 1, 20),
      ('cycle_count_variance', 'Cycle-count variance', 'both', 0, 1, 40);
  `);

  t.after(() => sqlite.close());
  return { sqlite, db: new D1Mock(sqlite) };
}

test("TF-020: online payment capture posts advance liability, linked return avoids duplicate debit, and pre-delivery cancel avoids SALES_RETURNS", async (t) => {
  const { sqlite, db } = setupFinancialDb(t);
  sqlite.exec(`
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, quantity, free_quantity, gst_percent)
    VALUES (100, 1, 1, 'B-ONL', '2029-12-31', 400, 1000, 10, 0, 18);
    INSERT INTO orders (id, order_number, vendor_id, customer_profile_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, inventory_status, order_status, delivery_status)
    VALUES (10, 'ORD-PRE', 1, 1, 2000, 360, 0, 2360, 'online', 'pending', 'reserved', 'awaiting_payment', 'awaiting_confirmation');
    INSERT INTO order_items (order_id, inventory_id, product_id, quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, unit_cost_paise, cost_paise, line_total_paise)
    VALUES (10, 100, 1, 2, 1000, 2000, 180, 180, 400, 800, 2360);
    INSERT INTO inventory_reservations (order_id, order_item_id, vendor_id, inventory_id, quantity, status, expires_at)
    VALUES (10, 1, 1, 100, 2, 'active', datetime('now', '+15 minutes'));
  `);

  await captureOnlineOrderPayment({
    db, orderId: 10, paymentId: "pay_pre_10", actorProfileId: 1, note: "Customer paid",
  });
  assert.ok(sqlite.prepare("SELECT captured_at FROM orders WHERE id=10").get().captured_at);
  assert.deepEqual(
    sqlite.prepare("SELECT account_code, debit_paise, credit_paise FROM ledger_entries WHERE reference_type='online_payment_capture' AND reference_id=10 ORDER BY id").all().map((r) => ({ ...r })),
    [
      { account_code: "RAZORPAY_CLEARING", debit_paise: 2360, credit_paise: 0 },
      { account_code: "CUSTOMER_ADVANCES", debit_paise: 0, credit_paise: 2360 },
    ],
  );

  // Pre-delivery cancellation: clears CUSTOMER_ADVANCES and RAZORPAY_CLEARING without creating SALES_RETURNS
  const cancelRefund = await beginOrderRefund({
    db, orderId: 10, actorProfileId: 1, actorRole: "customer", reason: "Cancelled before pharmacy acceptance",
  });
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_pre_10", providerRefundId: "rfnd_pre_10",
    refundReceipt: cancelRefund.refundReceipt, amountPaise: 2360, status: "processed", actorProfileId: 1,
  });
  assert.deepEqual(
    sqlite.prepare("SELECT account_code, debit_paise, credit_paise FROM ledger_entries WHERE reference_type='payment_refund' AND reference_id=? ORDER BY id").all(cancelRefund.id).map((r) => ({ ...r })),
    [
      { account_code: "CUSTOMER_ADVANCES", debit_paise: 2360, credit_paise: 0 },
      { account_code: "RAZORPAY_CLEARING", debit_paise: 0, credit_paise: 2360 },
    ],
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM ledger_entries WHERE account_code='SALES_RETURNS'").get().c, 0);

  // Delivered online order: linked sales return + standalone partial GST reversal + tax_invoices_insert_guard allowed
  sqlite.exec(`
    INSERT INTO orders (id, order_number, vendor_id, customer_profile_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, inventory_status, order_status, delivery_status, razorpay_payment_id)
    VALUES (20, 'ORD-DEL', 1, 1, 10000, 1800, 0, 11800, 'online', 'paid', 'committed', 'completed', 'delivered', 'pay_del_20');
    INSERT INTO order_items (order_id, inventory_id, product_id, quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, unit_cost_paise, cost_paise, line_total_paise)
    VALUES (20, 100, 1, 10, 1000, 10000, 900, 900, 400, 4000, 11800);
  `);

  const ret = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 11, sourceType: "online", sourceId: 20, inventoryId: 100,
    quantity: 5, condition: "sealed", reason: "Half returned after delivery", todayIso: "2026-11-27",
  });
  assert.equal(ret.taxablePaise, 5000);
  assert.equal(ret.taxPaise, 900);
  assert.equal(ret.refundPaise, 5900);
  assert.equal(ret.costPaise, 2000);

  // Link Razorpay partial refund #1 to that sales return -> must settle CUSTOMER_REFUNDS vs RAZORPAY_CLEARING (no extra SALES_RETURNS)
  const linkedRf = await beginOrderRefund({
    db, orderId: 20, actorProfileId: 11, actorRole: "vendor",
    amountPaise: 5900, salesReturnId: ret.returnId, idempotencyKey: "stage2b-linked-1", reason: "Refund returned half",
  });
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_del_20", providerRefundId: "rfnd_del_1",
    refundReceipt: linkedRf.refundReceipt, amountPaise: 5900, status: "processed", actorProfileId: 11,
  });
  assert.deepEqual(
    sqlite.prepare("SELECT account_code, debit_paise, credit_paise FROM ledger_entries WHERE reference_type='payment_refund' AND reference_id=? ORDER BY id").all(linkedRf.id).map((r) => ({ ...r })),
    [
      { account_code: "CUSTOMER_REFUNDS", debit_paise: 5900, credit_paise: 0 },
      { account_code: "RAZORPAY_CLEARING", debit_paise: 0, credit_paise: 5900 },
    ],
  );
  // Tax invoice still allowed while partially_refunded (TF-024)
  sqlite.prepare(`INSERT INTO tax_invoices (invoice_number, vendor_id, source_type, source_id, source_number,
    seller_name, seller_address, seller_email, seller_gstin, buyer_name, buyer_address, buyer_gstin,
    place_of_supply_state_code, payment_mode, currency, gross_paise, discount_paise, subtotal_paise,
    cgst_paise, sgst_paise, igst_paise, delivery_fee_paise, total_paise, snapshot_version, issued_by_profile_id)
    VALUES ('GST-ORD-DEL', 1, 'online_order', 20, 'ORD-DEL', 'Central Meds', 'Store Addr', 'rx@store.test',
      '36ABCDE1234F1Z5', 'Customer', 'Hyderabad', '', '36', 'online', 'INR', 10000, 0, 10000, 900, 900, 0, 0, 11800, 1, 11)`).run();

  // Standalone partial refund #2 on remaining 5900 -> must reverse proportional GST (900) and revenue (5000)
  const standaloneRf = await beginOrderRefund({
    db, orderId: 20, actorProfileId: 11, actorRole: "vendor",
    amountPaise: 5900, idempotencyKey: "stage2b-standalone-2", reason: "Post-delivery goodwill balance refund",
  });
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_del_20", providerRefundId: "rfnd_del_2",
    refundReceipt: standaloneRf.refundReceipt, amountPaise: 5900, status: "processed", actorProfileId: 11,
  });
  assert.deepEqual(
    sqlite.prepare("SELECT account_code, debit_paise, credit_paise FROM ledger_entries WHERE reference_type='payment_refund' AND reference_id=? ORDER BY id").all(standaloneRf.id).map((r) => ({ ...r })),
    [
      { account_code: "SALES_RETURNS", debit_paise: 5000, credit_paise: 0 },
      { account_code: "GST_PAYABLE", debit_paise: 900, credit_paise: 0 },
      { account_code: "RAZORPAY_CLEARING", debit_paise: 0, credit_paise: 5900 },
    ],
  );
  const netBalance = sqlite.prepare("SELECT SUM(debit_paise) AS d, SUM(credit_paise) AS c FROM ledger_entries").get();
  assert.equal(netBalance.d, netBalance.c);
});

test("TF-022 & TF-023: purchases split GST_INPUT, guard batch cost overwrite, value paid-only stock, track free returns at 0, and settle payables", async (t) => {
  const { sqlite, db } = setupFinancialDb(t);
  sqlite.exec(`
    INSERT INTO purchase_orders (id, purchase_number, vendor_id, supplier_id, invoice_number, invoice_date, subtotal_paise, tax_paise, total_paise, status, created_by_profile_id)
    VALUES (100, 'PO-2B', 1, 10, 'INV-2B', '2026-10-01', 10000, 500, 10500, 'draft', 11);
    INSERT INTO purchase_order_items (id, purchase_order_id, product_id, batch_number, expiry_date, manufacturing_date, dosage,
      quantity, free_quantity, purchase_price_paise, sale_price_paise, mrp_paise, gst_percent, taxable_paise, tax_paise, line_total_paise)
    VALUES (500, 100, 1, 'B-2B', '2030-08-01', '2026-01-01', '500mg', 10, 2, 1000, 1500, 1600, 5, 10000, 500, 10500);
  `);
  await transitionPurchaseOrder({ db, vendorId: 1, actorProfileId: 11, purchaseOrderId: 100, action: "approve" });
  await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: 100, receivedOn: "2026-10-02",
    items: [{ purchaseOrderItemId: 500, quantity: 6, freeQuantity: 2 }],
  });

  // Inventory has 8 physical (6 paid + 2 free), valued only at paid cost = 6 * 1000 = 6000 paise
  const inv = sqlite.prepare("SELECT id, quantity, free_quantity FROM pharmacy_inventory WHERE batch_number='B-2B'").get();
  assert.equal(inv.quantity, 8);
  assert.equal(inv.free_quantity, 2);
  const stockReport = await loadAdminStockReport(db, new URL("https://urmed.test/api?groupBy=medicine"));
  assert.equal(stockReport.rows[0].stockCostPaise, 6000);
  assert.equal(stockReport.rows[0].freeQuantity, 2);

  // Conflicting cost on active batch in another PO must fail loudly instead of overwriting cost
  sqlite.exec(`
    INSERT INTO purchase_orders (id, purchase_number, vendor_id, supplier_id, invoice_number, invoice_date, subtotal_paise, tax_paise, total_paise, status, created_by_profile_id)
    VALUES (101, 'PO-2B-CONFLICT', 1, 10, 'INV-2B-C', '2026-10-02', 4400, 220, 4620, 'approved', 11);
    INSERT INTO purchase_order_items (id, purchase_order_id, product_id, batch_number, expiry_date, manufacturing_date, dosage,
      quantity, free_quantity, purchase_price_paise, sale_price_paise, mrp_paise, gst_percent, taxable_paise, tax_paise, line_total_paise)
    VALUES (501, 101, 1, 'B-2B', '2030-08-01', '2026-01-01', '500mg', 4, 0, 1100, 1500, 1600, 5, 4400, 220, 4620);
  `);
  await assert.rejects(
    receivePurchaseOrder({ db, vendorId: 1, actorProfileId: 11, purchaseOrderId: 101, receivedOn: "2026-10-03", items: [{ purchaseOrderItemId: 501, quantity: 4 }] }),
    (err) => err instanceof PurchaseTransitionError && /different unit cost/.test(err.message),
  );

  // Receive remaining 4 paid units on PO-2B
  await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: 100, receivedOn: "2026-10-03",
    items: [{ purchaseOrderItemId: 500, quantity: 4, freeQuantity: 0 }],
  });

  // Free return must charge Rs 0; returning 1 paid unit reverses 1000 taxable + 50 GST_INPUT = 1050 ACCOUNTS_PAYABLE
  const freeRet = await completeSupplierReturn({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: 500,
    quantity: 0, freeQuantity: 2, reason: "Damaged bonus strip",
  });
  assert.equal(freeRet.totalPaise, 0);
  assert.equal(freeRet.freeQuantity, 2);
  assert.equal(sqlite.prepare("SELECT free_quantity FROM pharmacy_inventory WHERE id=?").get(inv.id).free_quantity, 0);

  const paidRet = await completeSupplierReturn({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: 500,
    quantity: 1, reason: "Short-expiry unit",
  });
  assert.equal(paidRet.taxablePaise, 1000);
  assert.equal(paidRet.taxPaise, 50);
  assert.equal(paidRet.totalPaise, 1050);

  // Outstanding payable on PO-2B = 10500 - 1050 = 9450
  const beforePay = await listSupplierPayments(db, 1, 10);
  assert.equal(beforePay.payables[0].outstandingPaise, 9450);

  // Partial payment (5000) + replay + overpayment rejection + full settlement (4450)
  const p1 = await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-27",
    body: {
      purchaseOrderId: 100, amountPaise: 5000, paymentMode: "upi",
      referenceNumber: "UTR-2B-001", paymentDate: "2026-11-27", idempotencyKey: "sp-key-1",
    },
  });
  assert.equal(p1.replayed, false);
  const p1Replay = await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-27",
    body: {
      purchaseOrderId: 100, amountPaise: 5000, paymentMode: "upi",
      referenceNumber: "UTR-2B-001", paymentDate: "2026-11-27", idempotencyKey: "sp-key-1",
    },
  });
  assert.equal(p1Replay.replayed, true);
  assert.equal(sqlite.prepare("SELECT payment_status, paid_paise FROM purchase_orders WHERE id=100").get().payment_status, "partially_paid");

  await assert.rejects(
    recordSupplierPayment({
      db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-27",
      body: { purchaseOrderId: 100, amountPaise: 4451, paymentMode: "cash", paymentDate: "2026-11-27", idempotencyKey: "sp-key-over" },
    }),
    (err) => err instanceof SupplierPaymentError && err.status === 409,
  );

  await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-27",
    body: { purchaseOrderId: 100, amountPaise: 4450, paymentMode: "cash", paymentDate: "2026-11-27", idempotencyKey: "sp-key-2" },
  });
  assert.deepEqual(
    { ...sqlite.prepare("SELECT payment_status, paid_paise FROM purchase_orders WHERE id=100").get() },
    { payment_status: "paid", paid_paise: 9450 },
  );

  // Shrinkage write-off & cycle count gain ledger posting (TF-023)
  await applyInventoryAdjustment({
    db, vendorId: 1, actorProfileId: 11, inventoryId: inv.id, expectedQuantity: 9,
    quantityDelta: -2, reasonCode: "damage", notes: "Damaged during shelf transfer", idempotencyKey: "adj-dmg-1",
  });
  await completeInventoryCount({
    db, vendorId: 1, actorProfileId: 11, scopeLabel: "Spot recount", notes: "Found 1 misplaced strip",
    idempotencyKey: "cnt-gain-1", lines: [{ inventoryId: inv.id, expectedQuantity: 7, countedQuantity: 8 }],
  });
  assert.deepEqual(
    sqlite.prepare("SELECT account_code, debit_paise, credit_paise FROM ledger_entries WHERE reference_type='inventory_adjustment' ORDER BY id").all().map((r) => ({ ...r })),
    [
      { account_code: "INVENTORY_SHRINKAGE", debit_paise: 2000, credit_paise: 0 },
      { account_code: "INVENTORY", debit_paise: 0, credit_paise: 2000 },
      { account_code: "INVENTORY", debit_paise: 1000, credit_paise: 0 },
      { account_code: "INVENTORY_ADJUSTMENT_GAIN", debit_paise: 0, credit_paise: 1000 },
    ],
  );
  const netBalance = sqlite.prepare("SELECT SUM(debit_paise) AS d, SUM(credit_paise) AS c FROM ledger_entries").get();
  assert.equal(netBalance.d, netBalance.c);
});

test("TF-025 & TF-026: credit receivables respect returns, IST boundaries, expense accounts, and tax-exclusive sales report", async (t) => {
  const { sqlite, db } = setupFinancialDb(t);
  sqlite.exec(`
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise, quantity, free_quantity, gst_percent)
    VALUES (100, 1, 1, 'B-AR', '2029-12-31', 500, 1000, 10, 0, 5);
    -- UTC 2026-08-01 18:45:00 -> IST 2026-08-02 00:15:00
    INSERT INTO offline_sales (id, sale_number, vendor_id, customer_profile_id, customer_name, customer_phone, gross_paise, subtotal_paise, cgst_paise, sgst_paise, tax_paise, total_paise, payment_mode, created_at)
    VALUES (700, 'POS-AR-1', 1, 1, 'Asha Rao', '9876543210', 2000, 2000, 50, 50, 100, 2100, 'credit', '2026-08-01 18:45:00');
    INSERT INTO offline_sale_events (offline_sale_id, vendor_id, event_type, created_at)
    VALUES (700, 1, 'completed', '2026-08-01 18:45:00');
    INSERT INTO offline_sale_items (offline_sale_id, inventory_id, product_id, quantity, unit_price_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, unit_cost_paise, cost_paise, line_total_paise)
    VALUES (700, 100, 1, 2, 1000, 2000, 50, 50, 0, 500, 1000, 2100);
    INSERT INTO tax_invoices (invoice_number, vendor_id, source_type, source_id, source_number,
      seller_name, seller_address, seller_email, seller_gstin, buyer_name, buyer_address,
      buyer_gstin, place_of_supply_state_code, payment_mode, currency, gross_paise,
      discount_paise, subtotal_paise, cgst_paise, sgst_paise, igst_paise,
      delivery_fee_paise, total_paise, snapshot_version, issued_by_profile_id, issued_at)
    VALUES ('GST-POS-AR-1', 1, 'offline_sale', 700, 'POS-AR-1',
      'Central Meds', 'Store Addr', 'rx@store.test', '36ABCDE1234F1Z5',
      'Asha Rao', '', '', '36', 'credit', 'INR', 2000,
      0, 2000, 50, 50, 0, 0, 2100, 1, 11, '2026-08-01 18:45:00');
  `);

  // IST check: 18:45 UTC on Aug 1 is Aug 2 in Asia/Kolkata
  assert.equal(istDateString(new Date("2026-08-01T18:45:00.000Z")), "2026-08-02");

  // Tax-exclusive report grouped on IST 2026-08-02
  const salesReport = await loadAdminSalesReport(db, new URL("https://urmed.test/api?dateFrom=2026-08-02&dateTo=2026-08-02&groupBy=date"));
  assert.equal(salesReport.summary.grossSalesPaise, 2100);
  assert.equal(salesReport.summary.grossTaxablePaise, 2000);
  assert.equal(salesReport.summary.gstCollectedPaise, 100);
  assert.equal(salesReport.summary.netTaxableSalesPaise, 2000);
  assert.equal(salesReport.summary.netGstPaise, 100);

  // Return 1 unit from credit sale -> reduces collectible balance from 2100 to 1050 AND credits ACCOUNTS_RECEIVABLE
  await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 11, sourceType: "offline", sourceId: 700,
    inventoryId: 100, quantity: 1, condition: "sealed", reason: "Half returned on credit", todayIso: "2026-11-27",
  });
  const returnAr = sqlite.prepare("SELECT account_code, credit_paise FROM ledger_entries WHERE reference_type='sales_return' AND account_code='ACCOUNTS_RECEIVABLE'").get();
  assert.equal(returnAr.credit_paise, 1050);

  const vendorRecs = await listVendorReceivables(db, 1);
  assert.equal(vendorRecs.receivables[0].outstandingPaise, 1050);

  // Collect 450 cash + 600 UPI, check customer scoping & overpayment rejection
  await recordCustomerCreditCollection({
    db, vendorId: 1, actorProfileId: 11, todayIso: "2026-11-27",
    body: { offlineSaleId: 700, amountPaise: 450, paymentMode: "cash", collectionDate: "2026-11-27", idempotencyKey: "ar-col-001" },
  });
  await assert.rejects(
    recordCustomerCreditCollection({
      db, vendorId: 1, actorProfileId: 11, todayIso: "2026-11-27",
      body: { offlineSaleId: 700, amountPaise: 601, paymentMode: "upi", referenceNumber: "UTR-AR", collectionDate: "2026-11-27", idempotencyKey: "ar-over-001" },
    }),
    (err) => err instanceof CustomerReceivableError && err.status === 409,
  );
  await recordCustomerCreditCollection({
    db, vendorId: 1, actorProfileId: 11, todayIso: "2026-11-27",
    body: { offlineSaleId: 700, amountPaise: 600, paymentMode: "upi", referenceNumber: "UTR-AR-2", collectionDate: "2026-11-27", idempotencyKey: "ar-col-002" },
  });

  // Customer 1 sees 0 outstanding after settlement; Customer 2 sees nothing
  assert.equal((await listCustomerReceivables(db, 1)).totalOutstandingPaise, 0);
  assert.equal((await listCustomerReceivables(db, 2)).receivables.length, 0);

  // Expense credit mode mapping (TF-026)
  assert.equal(expenseCreditAccountForPaymentMode("Cash"), "CASH_ON_HAND");
  assert.equal(expenseCreditAccountForPaymentMode("UPI"), "BANK_CLEARING");
  const cashExp = await postAdminExpense({
    db, vendorId: 1, purpose: "Petty courier", expenseHead: "Logistics",
    amountPaise: 500, expenseDate: "2026-11-27", paymentMode: "cash", referenceNumber: "", actorProfileId: 11,
  });
  assert.equal(cashExp.creditAccount, "CASH_ON_HAND");
});
