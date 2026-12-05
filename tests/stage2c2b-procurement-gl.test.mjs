import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createAccountingPeriod, transitionAccountingPeriodStatus } from "../lib/accounting-periods.ts";
import { seedDefaultChartOfAccounts } from "../lib/chart-of-accounts.ts";
import { istDateString } from "../lib/date-controls.ts";
import { configureVendorGlCutover } from "../lib/gl-cutover.ts";
import { receivePurchaseOrder, PurchaseTransitionError, transitionPurchaseOrder } from "../lib/purchase-lifecycle.ts";
import { recordSupplierPayment, SupplierPaymentError } from "../lib/supplier-payments.ts";
import { completeSupplierReturn, PurchaseLifecycleError } from "../lib/supplier-returns.ts";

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

async function setupStage2c2bDb(t, { enableGl = true, cutoverDate = "2026-11-01" } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE account_profiles (
      id INTEGER PRIMARY KEY,
      auth_user_id TEXT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'vendor',
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE vendors (
      id INTEGER PRIMARY KEY,
      business_name TEXT NOT NULL,
      gst_number TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE suppliers (
      id INTEGER PRIMARY KEY,
      vendor_id INTEGER NOT NULL,
      business_name TEXT NOT NULL,
      gst_number TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE purchase_orders (
      id INTEGER PRIMARY KEY,
      purchase_number TEXT NOT NULL,
      vendor_id INTEGER NOT NULL,
      supplier_id INTEGER NOT NULL,
      invoice_number TEXT NOT NULL,
      invoice_date TEXT NOT NULL,
      subtotal_paise INTEGER NOT NULL,
      tax_paise INTEGER NOT NULL,
      total_paise INTEGER NOT NULL,
      paid_paise INTEGER NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      status TEXT NOT NULL,
      created_by_profile_id INTEGER NOT NULL,
      approved_by_profile_id INTEGER,
      approved_at TEXT,
      cancelled_by_profile_id INTEGER,
      cancelled_at TEXT,
      cancellation_reason TEXT NOT NULL DEFAULT '',
      posted_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE purchase_order_items (
      id INTEGER PRIMARY KEY,
      purchase_order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      inventory_id INTEGER,
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      manufacturing_date TEXT,
      dosage TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL,
      free_quantity INTEGER NOT NULL DEFAULT 0,
      received_quantity INTEGER NOT NULL DEFAULT 0,
      received_free_quantity INTEGER NOT NULL DEFAULT 0,
      purchase_price_paise INTEGER NOT NULL,
      sale_price_paise INTEGER NOT NULL,
      mrp_paise INTEGER NOT NULL,
      gst_percent INTEGER NOT NULL,
      taxable_paise INTEGER NOT NULL,
      tax_paise INTEGER NOT NULL,
      line_total_paise INTEGER NOT NULL
    );
    CREATE TABLE pharmacy_inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      manufacturing_date TEXT,
      dosage TEXT NOT NULL DEFAULT '',
      purchase_price_paise INTEGER NOT NULL,
      sale_price_paise INTEGER NOT NULL,
      mrp_paise INTEGER NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 0,
      free_quantity INTEGER NOT NULL DEFAULT 0,
      gst_percent INTEGER NOT NULL DEFAULT 0,
      quarantine_status TEXT NOT NULL DEFAULT 'available',
      active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(vendor_id, product_id, batch_number)
    );
    CREATE TABLE purchase_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT UNIQUE NOT NULL,
      vendor_id INTEGER NOT NULL,
      purchase_order_id INTEGER NOT NULL,
      received_on TEXT NOT NULL,
      notes TEXT NOT NULL,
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
    CREATE TABLE stock_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL,
      inventory_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL,
      quantity_delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      actor_profile_id INTEGER NOT NULL
    );
    CREATE TABLE ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER,
      account_code TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      debit_paise INTEGER NOT NULL,
      credit_paise INTEGER NOT NULL,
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
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      reason TEXT NOT NULL,
      request_id TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL,
      event_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE entity_sequences (
      entity_name TEXT PRIMARY KEY NOT NULL,
      last_value INTEGER NOT NULL DEFAULT 0
    );
  `);

  const raw0039 = migrationSql("../drizzle/0039_purchase_lifecycle.sql");
  sqlite.exec(raw0039.slice(raw0039.indexOf("CREATE TRIGGER")));
  const raw0050 = migrationSql("../drizzle/0050_stage2b_subledger_foundations.sql");
  sqlite.exec(raw0050.slice(
    raw0050.indexOf("CREATE TABLE IF NOT EXISTS `supplier_payments`"),
    raw0050.indexOf("CREATE TABLE IF NOT EXISTS `customer_credit_collections`"),
  ));
  sqlite.exec(migrationSql("../drizzle/0051_stage2c_gl_foundation.sql"));
  sqlite.exec(migrationSql("../drizzle/0052_stage2c2a_gl_hardening.sql"));
  sqlite.exec(migrationSql("../drizzle/0053_stage2c2b_procurement_gst_gl.sql"));

  const db = new SqliteD1Mock(sqlite);

  sqlite.exec(`
    INSERT INTO account_profiles (id, auth_user_id, name, role) VALUES
      (1, 'auth-admin', 'Company Admin', 'admin'),
      (11, 'auth-vendor-1', 'Telangana Pharmacy Owner', 'vendor'),
      (22, 'auth-vendor-2', 'Other Pharmacy Owner', 'vendor');
    INSERT INTO vendors (id, business_name, gst_number) VALUES
      (1, 'TS Central Meds', '36AAACT1234F1Z5'),
      (2, 'KA Other Meds', '29AAACK1234F1Z2');
    INSERT INTO products (id, name) VALUES (1, 'Azithromycin 500mg'), (2, 'Paracetamol 650mg');
    INSERT INTO suppliers (id, vendor_id, business_name, gst_number) VALUES
      (10, 1, 'TS Intra Distributors', '36AABCT9999A1Z1'),
      (11, 1, 'MH Inter Pharma', '27AABCM8888B1Z2'),
      (12, 1, 'Unclassified Supplier', ''),
      (20, 2, 'KA Local Distributors', '29AABCK7777C1Z3');
  `);

  await seedDefaultChartOfAccounts(db);
  const novPeriod = await createAccountingPeriod({
    db,
    entityScope: "vendor",
    vendorId: 1,
    periodCode: "2026-11",
    actorProfileId: 11,
  });
  const currentPeriodCode = istDateString().slice(0, 7);
  const currentPeriod = currentPeriodCode === "2026-11"
    ? novPeriod
    : await createAccountingPeriod({
        db,
        entityScope: "vendor",
        vendorId: 1,
        periodCode: currentPeriodCode,
        actorProfileId: 11,
      });

  if (enableGl) {
    await configureVendorGlCutover({
      db,
      vendorId: 1,
      glEnabled: true,
      cutoverDate,
      actorProfileId: 1,
      approvalNote: "CA approved Stage 2C.2B cutover test date",
    });
  }

  t.after(() => sqlite.close());
  return { sqlite, db, novPeriod, currentPeriod };
}

function seedPurchaseOrder(sqlite, {
  id = 101,
  vendorId = 1,
  supplierId = 10,
  invoiceNumber = `INV-${id}`,
  invoiceDate = "2026-11-10",
  supplierGstin = "",
  placeOfSupplyStateCode = "",
  supplyType = "",
  itemId = id * 10,
  batchNumber = `B-${id}`,
  orderedQty = 10,
  freeQty = 2,
  unitCostPaise = 1000,
  gstPercent = 12,
  status = "draft",
} = {}) {
  const taxablePaise = unitCostPaise * orderedQty;
  const taxPaise = Math.round((taxablePaise * gstPercent) / 100);
  const totalPaise = taxablePaise + taxPaise;
  sqlite.prepare(`
    INSERT INTO purchase_orders (
      id, purchase_number, vendor_id, supplier_id, invoice_number, invoice_date,
      supplier_gstin, place_of_supply_state_code, supply_type,
      subtotal_paise, tax_paise, total_paise, status, created_by_profile_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 11)
  `).run(
    id, `PO-${id}`, vendorId, supplierId, invoiceNumber, invoiceDate,
    supplierGstin, placeOfSupplyStateCode, supplyType,
    taxablePaise, taxPaise, totalPaise, status,
  );
  sqlite.prepare(`
    INSERT INTO purchase_order_items (
      id, purchase_order_id, product_id, batch_number, expiry_date,
      quantity, free_quantity, purchase_price_paise, sale_price_paise, mrp_paise,
      gst_percent, taxable_paise, tax_paise, line_total_paise
    ) VALUES (?, ?, 1, ?, '2028-12-31', ?, ?, ?, 1400, 1500, ?, ?, ?, ?)
  `).run(itemId, id, batchNumber, orderedQty, freeQty, unitCostPaise, gstPercent, taxablePaise, taxPaise, totalPaise);
  return { id, itemId, taxablePaise, taxPaise, totalPaise };
}

test("Stage 2C.2B: GL disabled default preserves legacy ledger_entries with zero GL journals", async (t) => {
  const { sqlite, db } = await setupStage2c2bDb(t, { enableGl: false });
  const po = seedPurchaseOrder(sqlite, { id: 100, supplierId: 12, orderedQty: 5, freeQty: 1, unitCostPaise: 1000, gstPercent: 12 });
  await transitionPurchaseOrder({ db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, action: "approve" });
  const grn = await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, receivedOn: "2026-11-12",
    items: [{ purchaseOrderItemId: po.itemId, quantity: 5, freeQuantity: 1 }],
  });
  assert.equal(grn.status, "received");

  await completeSupplierReturn({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: po.itemId, quantity: 1, freeQuantity: 0,
    reason: "Damaged outer strip returned",
  });
  await recordSupplierPayment({
    db, vendorId: 1, supplierId: 12, actorProfileId: 11, todayIso: "2026-11-15",
    body: { purchaseOrderId: po.id, amountPaise: 2000, paymentMode: "upi", paymentDate: "2026-11-15", referenceNumber: "UTR123", idempotencyKey: "legacy-pay-1" },
  });

  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM gst_tax_ledger").get().c, 0);
  assert.ok(sqlite.prepare("SELECT COUNT(*) AS c FROM ledger_entries").get().c >= 6);
});

test("Stage 2C.2B Workstream A: draft/approve/cancel emit 0 GL; intrastate paid+free GRN posts 1310+1521/1522 vs 2011 and pro-rata partial GRNs reconcile", async (t) => {
  const { sqlite, db } = await setupStage2c2bDb(t, { enableGl: true, cutoverDate: "2026-11-01" });

  // Draft + Cancel emit 0 GL
  const cancelledPo = seedPurchaseOrder(sqlite, { id: 201, supplierId: 10 });
  await transitionPurchaseOrder({ db, vendorId: 1, actorProfileId: 11, purchaseOrderId: cancelledPo.id, action: "approve" });
  await transitionPurchaseOrder({ db, vendorId: 1, actorProfileId: 11, purchaseOrderId: cancelledPo.id, action: "cancel", reason: "No longer needed" });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c, 0);

  // Intrastate PO: 10 paid @ ₹100 (10000p) + 2 free @ ₹0, 5% GST = ₹500 total tax (250 CGST + 250 SGST) -> wait odd tax split check!
  // Use unitCost=1001p * 5 = 5005p @ 5% GST -> 250p? Use 1000p * 5 @ 5% -> 250p (125 CGST / 125 SGST). Even better: odd paise 1010p * 5 = 5050p @ 5% -> 253p tax -> CGST 126 + SGST 127!
  const po = seedPurchaseOrder(sqlite, {
    id: 202,
    supplierId: 10,
    orderedQty: 5,
    freeQty: 2,
    unitCostPaise: 1010,
    gstPercent: 5,
  });
  await transitionPurchaseOrder({ db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, action: "approve" });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c, 0);

  // Partial GRN 1: 2 paid + 1 free
  const grn1 = await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, receivedOn: "2026-11-12",
    idempotencyKey: "grn-202-part-1",
    items: [{ purchaseOrderItemId: po.itemId, quantity: 2, freeQuantity: 1 }],
  });
  assert.equal(grn1.status, "partially_received");
  assert.equal(grn1.replayed, false);

  // Idempotent replay of Partial GRN 1
  const grn1Replay = await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, receivedOn: "2026-11-12",
    idempotencyKey: "grn-202-part-1",
    items: [{ purchaseOrderItemId: po.itemId, quantity: 2, freeQuantity: 1 }],
  });
  assert.equal(grn1Replay.replayed, true);
  assert.equal(grn1Replay.receiptId, grn1.receiptId);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c, 1);

  // Conflicting idempotency key
  await assert.rejects(
    receivePurchaseOrder({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, receivedOn: "2026-11-12",
      idempotencyKey: "grn-202-part-1",
      items: [{ purchaseOrderItemId: po.itemId, quantity: 3, freeQuantity: 0 }],
    }),
    (err) => err instanceof PurchaseTransitionError && err.status === 409,
  );

  // Partial GRN 2: remaining 3 paid + 1 free
  const grn2 = await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, receivedOn: "2026-11-13",
    idempotencyKey: "grn-202-part-2",
    items: [{ purchaseOrderItemId: po.itemId, quantity: 3, freeQuantity: 1 }],
  });
  assert.equal(grn2.status, "received");

  // Verify 0 legacy ledger rows & exact balanced GL entries
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM ledger_entries").get().c, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c, 2);

  const accountTotals = sqlite.prepare(`
    SELECT coa.code, SUM(jel.debit_paise) AS debits, SUM(jel.credit_paise) AS credits
    FROM journal_entry_lines jel
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    GROUP BY coa.code
  `).all();
  const byCode = Object.fromEntries(accountTotals.map((r) => [r.code, r]));

  assert.equal(byCode["1310"].debits, po.taxablePaise);
  assert.equal(byCode["1521"].debits + byCode["1522"].debits, po.taxPaise);
  assert.equal(byCode["1523"], undefined);
  assert.equal(byCode["1511"], undefined);
  assert.equal(byCode["2011"].credits, po.totalPaise);

  // Supplier party check & gst_tax_ledger provisional check
  const partyCheck = sqlite.prepare(`
    SELECT jel.party_type, jel.party_id
    FROM journal_entry_lines jel JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code = '2011'
  `).all();
  assert.ok(partyCheck.every((p) => p.party_type === "supplier" && p.party_id === 10));

  const gstRows = sqlite.prepare("SELECT * FROM gst_tax_ledger ORDER BY id").all();
  assert.equal(gstRows.length, 2);
  assert.ok(gstRows.every((g) => g.direction === "input" && g.tax_event === "purchase_receipt" && g.supply_type === "intrastate" && g.itc_eligibility === "provisional"));
  assert.equal(gstRows.reduce((s, g) => s + g.cgst_paise + g.sgst_paise, 0), po.taxPaise);

  // Inventory includes free units at ₹0 paid cost
  const inv = sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE vendor_id = 1 AND batch_number = 'B-202'").get();
  assert.equal(inv.quantity, 7);
  assert.equal(inv.free_quantity, 2);
});

test("Stage 2C.2B Workstream A: interstate GRN uses 1523 IGST; missing GST classification & closed period & pre-cutover backdate fail atomically", async (t) => {
  const { sqlite, db, novPeriod } = await setupStage2c2bDb(t, { enableGl: true, cutoverDate: "2026-11-10" });

  // Interstate GRN -> 1523 IGST only
  const interPo = seedPurchaseOrder(sqlite, {
    id: 301, supplierId: 11, invoiceDate: "2026-11-11", orderedQty: 4, freeQty: 0, unitCostPaise: 2500, gstPercent: 18,
  });
  await transitionPurchaseOrder({ db, vendorId: 1, actorProfileId: 11, purchaseOrderId: interPo.id, action: "approve" });
  await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: interPo.id, receivedOn: "2026-11-12",
    items: [{ purchaseOrderItemId: interPo.itemId, quantity: 4, freeQuantity: 0 }],
  });
  const igstLine = sqlite.prepare(`
    SELECT coa.code, jel.debit_paise, jel.tax_component
    FROM journal_entry_lines jel JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code IN ('1521', '1522', '1523')
  `).all();
  assert.equal(igstLine.length, 1);
  assert.equal(igstLine[0].code, "1523");
  assert.equal(igstLine[0].debit_paise, interPo.taxPaise);
  assert.equal(igstLine[0].tax_component, "igst_input");

  // Pre-cutover backdate rejected
  const backdatePo = seedPurchaseOrder(sqlite, {
    id: 302, supplierId: 10, invoiceDate: "2026-11-05", status: "approved",
  });
  await assert.rejects(
    receivePurchaseOrder({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderId: backdatePo.id, receivedOn: "2026-11-06",
      items: [{ purchaseOrderItemId: backdatePo.itemId, quantity: 1, freeQuantity: 0 }],
    }),
    (err) => err instanceof PurchaseTransitionError && err.status === 409 && /cutover date/i.test(err.message),
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM purchase_receipts WHERE purchase_order_id = 302").get().c, 0);

  // Missing supplier GSTIN rejected without fabricating GST metadata
  const noGstPo = seedPurchaseOrder(sqlite, {
    id: 303, supplierId: 12, invoiceDate: "2026-11-12", gstPercent: 12, status: "approved",
  });
  await assert.rejects(
    receivePurchaseOrder({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderId: noGstPo.id, receivedOn: "2026-11-12",
      items: [{ purchaseOrderItemId: noGstPo.itemId, quantity: 2, freeQuantity: 0 }],
    }),
    (err) => err instanceof PurchaseTransitionError && err.status === 409,
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM purchase_receipts WHERE purchase_order_id = 303").get().c, 0);
  assert.equal(sqlite.prepare("SELECT received_quantity FROM purchase_order_items WHERE purchase_order_id = 303").get().received_quantity, 0);

  // Cross-vendor isolation
  await assert.rejects(
    receivePurchaseOrder({
      db, vendorId: 2, actorProfileId: 22, purchaseOrderId: noGstPo.id, receivedOn: "2026-11-12",
      items: [{ purchaseOrderItemId: noGstPo.itemId, quantity: 1, freeQuantity: 0 }],
    }),
    (err) => err instanceof PurchaseTransitionError && err.status === 404,
  );

  // Closed accounting period blocks GRN atomically (zero partial receipt, zero journal)
  await transitionAccountingPeriodStatus({
    db, entityScope: "vendor", vendorId: 1, periodId: novPeriod.id, targetStatus: "closed", actorProfileId: 11,
  });
  const closedPeriodPo = seedPurchaseOrder(sqlite, {
    id: 304, supplierId: 10, invoiceDate: "2026-11-12", status: "approved",
  });
  await assert.rejects(
    receivePurchaseOrder({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderId: closedPeriodPo.id, receivedOn: "2026-11-14",
      items: [{ purchaseOrderItemId: closedPeriodPo.itemId, quantity: 2, freeQuantity: 0 }],
    }),
    (err) => err instanceof PurchaseTransitionError && err.status === 409,
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM purchase_receipts WHERE purchase_order_id = 304").get().c, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries WHERE status = 'draft'").get().c, 0);
});

test("Stage 2C.2B Workstream B: supplier returns credit 1310/1320 + 1521-1523, handle free units at ₹0, reject over-returns, and isolate closed periods", async (t) => {
  const { sqlite, db, currentPeriod } = await setupStage2c2bDb(t, { enableGl: true, cutoverDate: "2026-11-01" });
  const po = seedPurchaseOrder(sqlite, {
    id: 401, supplierId: 10, invoiceDate: "2026-11-10", orderedQty: 5, freeQty: 2, unitCostPaise: 1000, gstPercent: 12, status: "approved",
  });
  await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, receivedOn: "2026-11-11",
    items: [{ purchaseOrderItemId: po.itemId, quantity: 5, freeQuantity: 2 }],
  });

  // Partial saleable return: 2 paid + 1 free (returns ₹2000 taxable + ₹240 GST = ₹2240)
  const ret1 = await completeSupplierReturn({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: po.itemId,
    quantity: 2, freeQuantity: 1, reason: "Damaged blister packs returned", idempotencyKey: "sret-401-1",
  });
  assert.equal(ret1.taxablePaise, 2000);
  assert.equal(ret1.taxPaise, 240);
  assert.equal(ret1.totalPaise, 2240);

  // Idempotent replay
  const ret1Replay = await completeSupplierReturn({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: po.itemId,
    quantity: 2, freeQuantity: 1, reason: "Damaged blister packs returned", idempotencyKey: "sret-401-1",
  });
  assert.equal(ret1Replay.replayed, true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM supplier_returns").get().c, 1);

  // Free-only return (1 free unit, 0 paid): decrements inventory, emits 0 GL journal
  const retFree = await completeSupplierReturn({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: po.itemId,
    quantity: 0, freeQuantity: 1, reason: "Returning surplus free bonus units",
  });
  assert.equal(retFree.totalPaise, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c, 2); // 1 GRN + 1 Return

  // Over-return rejected
  await assert.rejects(
    completeSupplierReturn({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: po.itemId,
      quantity: 4, freeQuantity: 0, reason: "Trying to return beyond remaining 3 paid units",
    }),
    (err) => err instanceof PurchaseLifecycleError && err.status === 409,
  );

  // Quarantined inventory return credits 1320 instead of 1310
  sqlite.prepare("UPDATE pharmacy_inventory SET quarantine_status = 'quarantined' WHERE vendor_id = 1 AND batch_number = 'B-401'").run();
  await completeSupplierReturn({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: po.itemId,
    quantity: 1, freeQuantity: 0, reason: "Quarantined stock returned to distributor",
  });
  const qCredits = sqlite.prepare(`
    SELECT coa.code, jel.credit_paise
    FROM journal_entry_lines jel
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code = '1320'
  `).all();
  assert.equal(qCredits.length, 1);
  assert.equal(qCredits[0].credit_paise, 1000);

  // GST tax ledger check on debit notes & immutability triggers
  const debitNotes = sqlite.prepare("SELECT * FROM gst_tax_ledger WHERE tax_event = 'debit_note_purchase'").all();
  assert.equal(debitNotes.length, 2);
  assert.throws(() => {
    sqlite.prepare("UPDATE gst_tax_ledger SET taxable_paise = 999 WHERE id = ?").run(debitNotes[0].id);
  }, /gst_tax_ledger_immutable/);
  assert.throws(() => {
    sqlite.prepare("DELETE FROM gst_tax_ledger WHERE id = ?").run(debitNotes[0].id);
  }, /gst_tax_ledger_immutable/);

  // Close period -> return blocked cleanly without inventory change
  const qtyBeforeClosed = sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE vendor_id = 1 AND batch_number = 'B-401'").get().quantity;
  await transitionAccountingPeriodStatus({
    db, entityScope: "vendor", vendorId: 1, periodId: currentPeriod.id, targetStatus: "closed", actorProfileId: 11,
  });
  await assert.rejects(
    completeSupplierReturn({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: po.itemId,
      quantity: 1, freeQuantity: 0, reason: "Should fail when period is closed",
    }),
    (err) => err instanceof PurchaseLifecycleError && err.status === 409,
  );
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE vendor_id = 1 AND batch_number = 'B-401'").get().quantity, qtyBeforeClosed);
});

test("Stage 2C.2B Workstream C & Cutover Guardrails: supplier payments post 2011 vs 1011/1013, enforce idempotency/overpayment/closed-period rollback, and lock cutover config", async (t) => {
  const { sqlite, db, novPeriod } = await setupStage2c2bDb(t, { enableGl: true, cutoverDate: "2026-11-01" });
  const po = seedPurchaseOrder(sqlite, {
    id: 501, supplierId: 10, invoiceDate: "2026-11-10", orderedQty: 10, freeQty: 0, unitCostPaise: 1000, gstPercent: 12, status: "approved",
  });
  await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po.id, receivedOn: "2026-11-10",
    items: [{ purchaseOrderItemId: po.itemId, quantity: 10, freeQuantity: 0 }],
  });
  // Total AP = 11200p. Partial cash payment = 5000p (Cr 1011), partial UPI payment = 6200p (Cr 1013).
  const p1 = await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-12",
    body: {
      purchaseOrderId: po.id, amountPaise: 5000, paymentMode: "cash", paymentDate: "2026-11-12",
      referenceNumber: "CASH-1", idempotencyKey: "pay-gl-cash-1",
    },
  });
  assert.equal(p1.replayed, false);

  const p1Replay = await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-12",
    body: {
      purchaseOrderId: po.id, amountPaise: 5000, paymentMode: "cash", paymentDate: "2026-11-12",
      referenceNumber: "CASH-1", idempotencyKey: "pay-gl-cash-1",
    },
  });
  assert.equal(p1Replay.replayed, true);

  // Conflicting idempotency key rejected
  await assert.rejects(
    recordSupplierPayment({
      db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-12",
      body: {
        purchaseOrderId: po.id, amountPaise: 4000, paymentMode: "cash", paymentDate: "2026-11-12",
        referenceNumber: "CASH-1", idempotencyKey: "pay-gl-cash-1",
      },
    }),
    (err) => err instanceof SupplierPaymentError && err.status === 409,
  );

  // Overpayment rejected
  await assert.rejects(
    recordSupplierPayment({
      db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-13",
      body: {
        purchaseOrderId: po.id, amountPaise: 6201, paymentMode: "upi", paymentDate: "2026-11-13",
        referenceNumber: "UPI-OVER", idempotencyKey: "pay-gl-over-1",
      },
    }),
    (err) => err instanceof SupplierPaymentError && err.status === 409,
  );

  // Final UPI settlement
  await recordSupplierPayment({
    db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-13",
    body: {
      purchaseOrderId: po.id, amountPaise: 6200, paymentMode: "upi", paymentDate: "2026-11-13",
      referenceNumber: "UPI-FINAL", idempotencyKey: "pay-gl-upi-2",
    },
  });

  // Check AP net balance for supplier 10 === 0 (11200 Cr from GRN - 5000 Dr - 6200 Dr)
  const apNet = sqlite.prepare(`
    SELECT COALESCE(SUM(jel.credit_paise - jel.debit_paise), 0) AS netPaise
    FROM journal_entry_lines jel JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code = '2011' AND jel.party_type = 'supplier' AND jel.party_id = 10
  `).get().netPaise;
  assert.equal(apNet, 0);

  // Cash 1011 credited 5000, Bank Clearing 1013 credited 6200
  const settleCredits = sqlite.prepare(`
    SELECT coa.code, SUM(jel.credit_paise) AS credits
    FROM journal_entry_lines jel JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code IN ('1011', '1013')
    GROUP BY coa.code
  `).all();
  const settleMap = Object.fromEntries(settleCredits.map((r) => [r.code, r.credits]));
  assert.equal(settleMap["1011"], 5000);
  assert.equal(settleMap["1013"], 6200);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM ledger_entries").get().c, 0);

  // Cutover config locked once postings exist (cannot disable or change cutover_date)
  await assert.rejects(
    configureVendorGlCutover({
      db, vendorId: 1, glEnabled: false, cutoverDate: null, actorProfileId: 1, approvalNote: "Attempt disable",
    }),
    /locked/i,
  );
  await assert.rejects(
    configureVendorGlCutover({
      db, vendorId: 1, glEnabled: true, cutoverDate: "2026-11-05", actorProfileId: 1, approvalNote: "Attempt shift",
    }),
    /locked/i,
  );

  // Closed period blocks payment and leaves ZERO supplier_payments row
  const po2 = seedPurchaseOrder(sqlite, {
    id: 502, supplierId: 10, invoiceDate: "2026-11-10", orderedQty: 2, freeQty: 0, unitCostPaise: 1000, gstPercent: 12, status: "approved",
  });
  await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: po2.id, receivedOn: "2026-11-10",
    items: [{ purchaseOrderItemId: po2.itemId, quantity: 2, freeQuantity: 0 }],
  });
  await transitionAccountingPeriodStatus({
    db, entityScope: "vendor", vendorId: 1, periodId: novPeriod.id, targetStatus: "closed", actorProfileId: 11,
  });
  await assert.rejects(
    recordSupplierPayment({
      db, vendorId: 1, supplierId: 10, actorProfileId: 11, todayIso: "2026-11-15",
      body: {
        purchaseOrderId: po2.id, amountPaise: 1000, paymentMode: "bank_transfer", paymentDate: "2026-11-15",
        referenceNumber: "NEFT-FAIL", idempotencyKey: "pay-closed-period-1",
      },
    }),
    (err) => err instanceof SupplierPaymentError && err.status === 409,
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM supplier_payments WHERE purchase_order_id = 502").get().c, 0);
  assert.equal(sqlite.prepare("SELECT paid_paise FROM purchase_orders WHERE id = 502").get().paid_paise, 0);
});

test("Stage 2C.2B Regression Fixes: orderedFreeQuantity validation, concurrent supplier-return atomicity, and admin-only cutover authorization", async (t) => {
  const { sqlite, db } = await setupStage2c2bDb(t, { enableGl: false });

  // Fix 3: Unauthorized / non-admin / inactive-admin cutover attempts fail at service & DB trigger layers
  sqlite.exec("INSERT INTO account_profiles (id, auth_user_id, name, role, status) VALUES (99, 'auth-inactive-admin', 'Disabled Admin', 'admin', 'inactive')");
  for (const [label, actorId] of [["vendor role", 11], ["inactive admin", 99], ["missing profile", 99999]]) {
    await assert.rejects(
      configureVendorGlCutover({
        db, vendorId: 2, glEnabled: true, cutoverDate: "2026-11-01", actorProfileId: actorId, approvalNote: `Attempt by ${label}`,
      }),
      (err) => err?.status === 403 && err?.code === "cutover_admin_required",
    );
  }
  assert.throws(() => {
    sqlite.prepare(`
      INSERT INTO accounting_cutover_configs
        (entity_scope, vendor_id, cutover_date, gl_enabled, approved_by_profile_id)
      VALUES ('vendor', 2, '2026-11-01', 1, 11)
    `).run();
  }, /cutover_admin_required/);
  sqlite.prepare(`
    INSERT INTO accounting_cutover_configs (entity_scope, vendor_id, cutover_date, gl_enabled)
    VALUES ('vendor', 2, NULL, 0)
  `).run();
  assert.throws(() => {
    sqlite.prepare(`
      UPDATE accounting_cutover_configs
      SET gl_enabled = 1, cutover_date = '2026-11-01', approved_by_profile_id = 11
      WHERE entity_scope = 'vendor' AND vendor_id = 2
    `).run();
  }, /cutover_admin_required/);
  assert.equal(sqlite.prepare("SELECT gl_enabled FROM accounting_cutover_configs WHERE vendor_id = 2").get().gl_enabled, 0);

  // Active admin activates GL cutover for vendor 1 cleanly
  await configureVendorGlCutover({
    db, vendorId: 1, glEnabled: true, cutoverDate: "2026-11-01", actorProfileId: 1, approvalNote: "CA approved",
  });

  // Fix 2: orderedFreeQuantity > orderedQuantity (2 paid + 5 free) is accepted; > orderedFreeQuantity fails
  const bonusPo = seedPurchaseOrder(sqlite, {
    id: 601, supplierId: 10, invoiceDate: "2026-11-10", orderedQty: 2, freeQty: 5, unitCostPaise: 1000, gstPercent: 12, status: "approved",
  });
  await assert.rejects(
    receivePurchaseOrder({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderId: bonusPo.id, receivedOn: "2026-11-11",
      items: [{ purchaseOrderItemId: bonusPo.itemId, quantity: 2, freeQuantity: 6 }],
    }),
    (err) => err instanceof PurchaseTransitionError && /exceeds/.test(err.message),
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM purchase_receipts WHERE purchase_order_id = 601").get().c, 0);

  const bonusGrn = await receivePurchaseOrder({
    db, vendorId: 1, actorProfileId: 11, purchaseOrderId: bonusPo.id, receivedOn: "2026-11-11",
    items: [{ purchaseOrderItemId: bonusPo.itemId, quantity: 2, freeQuantity: 5 }],
  });
  assert.equal(bonusGrn.status, "received");
  const bonusInv = sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE vendor_id = 1 AND batch_number = 'B-601'").get();
  assert.equal(bonusInv.quantity, 7);
  assert.equal(bonusInv.free_quantity, 5);

  // Fix 1a: Concurrent free-quantity depletion before db.batch aborts inside trigger with zero committed return/GL
  const journalsBeforeRace = sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c;
  const returnsBeforeRace = sqlite.prepare("SELECT COUNT(*) AS c FROM supplier_returns").get().c;
  const gstBeforeRace = sqlite.prepare("SELECT COUNT(*) AS c FROM gst_tax_ledger").get().c;

  db.beforeNextBatch = () => {
    sqlite.prepare("UPDATE pharmacy_inventory SET quantity = quantity - 2, free_quantity = free_quantity - 2 WHERE vendor_id = 1 AND batch_number = 'B-601'").run();
  };
  await assert.rejects(
    completeSupplierReturn({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: bonusPo.itemId,
      quantity: 0, freeQuantity: 5, reason: "Concurrent free depletion race check",
    }),
    (err) => err instanceof PurchaseLifecycleError && err.status === 409,
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM supplier_returns").get().c, returnsBeforeRace);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM supplier_return_items").get().c, returnsBeforeRace);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c, journalsBeforeRace);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM gst_tax_ledger").get().c, gstBeforeRace);

  // Fix 1b: Concurrent competing paid+free return calls on remaining stock (only 2 paid + 3 free left)
  const raceResults = await Promise.allSettled([
    completeSupplierReturn({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: bonusPo.itemId,
      quantity: 2, freeQuantity: 2, reason: "Concurrent return winner", idempotencyKey: "race-ret-a",
    }),
    completeSupplierReturn({
      db, vendorId: 1, actorProfileId: 11, purchaseOrderItemId: bonusPo.itemId,
      quantity: 2, freeQuantity: 2, reason: "Concurrent return loser", idempotencyKey: "race-ret-b",
    }),
  ]);
  const fulfilledCount = raceResults.filter((r) => r.status === "fulfilled").length;
  const rejectedCount = raceResults.filter((r) => r.status === "rejected").length;
  assert.equal(fulfilledCount, 1);
  assert.equal(rejectedCount, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM supplier_returns").get().c, returnsBeforeRace + 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM journal_entries").get().c, journalsBeforeRace + 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM gst_tax_ledger").get().c, gstBeforeRace + 1);
  const invAfterRace = sqlite.prepare("SELECT quantity, free_quantity FROM pharmacy_inventory WHERE vendor_id = 1 AND batch_number = 'B-601'").get();
  assert.equal(invAfterRace.quantity, 1);
  assert.equal(invAfterRace.free_quantity, 1);
});
