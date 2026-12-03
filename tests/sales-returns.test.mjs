import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { calculateSalesReturnComponents, processVendorSalesReturn, SalesReturnError } from "../lib/sales-returns.ts";

class Statement {
  constructor(owner, sql) { this.owner = owner; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() { return this.owner.sqlite.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return { results: this.owner.sqlite.prepare(this.sql).all(...this.values) }; }
  async run() {
    const result = this.owner.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
}

class D1 {
  constructor(sqlite) { this.sqlite = sqlite; }
  prepare(sql) { return new Statement(this, sql); }
  async batch(statements) {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

function setupDb(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE pharmacy_inventory (
      id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL, free_quantity INTEGER NOT NULL DEFAULT 0,
      purchase_price_paise INTEGER NOT NULL DEFAULT 0, sale_price_paise INTEGER NOT NULL, expiry_date TEXT,
      quarantine_status TEXT NOT NULL DEFAULT 'available', updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL, order_status TEXT NOT NULL,
      delivery_status TEXT NOT NULL, payment_status TEXT NOT NULL, total_paise INTEGER NOT NULL
    );
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL, unit_price_paise INTEGER NOT NULL,
      discount_paise INTEGER NOT NULL DEFAULT 0, taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, line_total_paise INTEGER NOT NULL,
      unit_cost_paise INTEGER NOT NULL DEFAULT 0, cost_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE offline_sales (
      id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL, payment_mode TEXT NOT NULL DEFAULT 'cash', total_paise INTEGER NOT NULL
    );
    CREATE TABLE offline_sale_events (
      id INTEGER PRIMARY KEY, offline_sale_id INTEGER NOT NULL, event_type TEXT NOT NULL
    );
    CREATE TABLE offline_sale_items (
      id INTEGER PRIMARY KEY, offline_sale_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL, unit_price_paise INTEGER NOT NULL,
      discount_paise INTEGER NOT NULL DEFAULT 0, taxable_paise INTEGER NOT NULL,
      cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, line_total_paise INTEGER NOT NULL,
      unit_cost_paise INTEGER NOT NULL DEFAULT 0, cost_paise INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, return_number TEXT NOT NULL UNIQUE, vendor_id INTEGER NOT NULL,
      source_type TEXT NOT NULL, source_id INTEGER NOT NULL, reason TEXT NOT NULL,
      credit_note_number TEXT NOT NULL UNIQUE,
      gross_paise INTEGER NOT NULL DEFAULT 0, discount_paise INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, refund_paise INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed', created_by_profile_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sales_return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, sales_return_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL, condition TEXT NOT NULL, disposition TEXT NOT NULL,
      gross_paise INTEGER NOT NULL DEFAULT 0, discount_paise INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, cost_paise INTEGER NOT NULL DEFAULT 0,
      amount_paise INTEGER NOT NULL
    );
    CREATE TABLE payment_refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, sales_return_id INTEGER,
      amount_paise INTEGER NOT NULL, status TEXT NOT NULL
    );
    CREATE TABLE stock_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL, quantity_delta INTEGER NOT NULL, balance_after INTEGER NOT NULL,
      reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL, reason TEXT NOT NULL, actor_profile_id INTEGER
    );
    CREATE TABLE ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, account_code TEXT NOT NULL,
      entry_date TEXT NOT NULL, description TEXT NOT NULL, debit_paise INTEGER NOT NULL,
      credit_paise INTEGER NOT NULL, reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL,
      created_by_profile_id INTEGER
    );
    CREATE TABLE audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER, actor_profile_id INTEGER,
      action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      before_json TEXT NOT NULL, after_json TEXT NOT NULL, reason TEXT NOT NULL, request_id TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL, event_hash TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);
  const triggerSql = readFileSync(new URL("../drizzle/0030_harden_runtime_integrity.sql", import.meta.url), "utf8");
  const start = triggerSql.indexOf("CREATE TRIGGER IF NOT EXISTS `sales_return_quantity_guard`");
  const end = triggerSql.indexOf("END;--> statement-breakpoint", start);
  sqlite.exec(triggerSql.slice(start, end + 4));

  t.after(() => sqlite.close());
  return { sqlite, db: new D1(sqlite) };
}

test("cumulative pro-rata math distributes uneven discount and GST across partial returns without penny drift", () => {
  const line = {
    originalQuantity: 3,
    grossPaise: 3000,
    discountPaise: 100, // 33.33% remainder
    taxablePaise: 2900, // 2900 / 3 = 966.67
    cgstPaise: 174,     // 6% CGST
    sgstPaise: 174,     // 6% SGST
    igstPaise: 0,
    lineTotalPaise: 3248,
  };
  const first = calculateSalesReturnComponents({ line, priorReturnedQuantity: 0, returnQuantity: 1 });
  const second = calculateSalesReturnComponents({
    line, priorReturnedQuantity: 1, priorReturnedAmountPaise: first.refundPaise, returnQuantity: 1,
  });
  const third = calculateSalesReturnComponents({
    line, priorReturnedQuantity: 2, priorReturnedAmountPaise: first.refundPaise + second.refundPaise, returnQuantity: 1,
  });
  assert.equal(first.taxablePaise + first.taxPaise, first.refundPaise);
  assert.equal(second.taxablePaise + second.taxPaise, second.refundPaise);
  assert.equal(third.taxablePaise + third.taxPaise, third.refundPaise);
  assert.equal(first.discountPaise + second.discountPaise + third.discountPaise, line.discountPaise);
  assert.equal(first.taxablePaise + second.taxablePaise + third.taxablePaise, line.taxablePaise);
  assert.equal(first.cgstPaise + second.cgstPaise + third.cgstPaise, line.cgstPaise);
  assert.equal(first.sgstPaise + second.sgstPaise + third.sgstPaise, line.sgstPaise);
  assert.equal(first.refundPaise + second.refundPaise + third.refundPaise, line.lineTotalPaise);
});

test("offline discounted POS returns restore sealed stock, reverse CGST/SGST & IGST, and balance ledgers across multiple returns", async (t) => {
  const { sqlite, db } = setupDb(t);
  sqlite.exec(`
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, quantity, sale_price_paise, expiry_date) VALUES (10, 1, 100, 7, 1500, '2029-12-31');
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, quantity, sale_price_paise, expiry_date) VALUES (11, 1, 101, 5, 1000, '2029-12-31');
    INSERT INTO offline_sales (id, vendor_id, payment_mode, total_paise) VALUES (50, 1, 'cash', 3248);
    INSERT INTO offline_sale_events VALUES (1, 50, 'completed');
    INSERT INTO offline_sale_items (id, offline_sale_id, inventory_id, quantity, unit_price_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise) VALUES (1, 50, 10, 3, 1000, 100, 2900, 174, 174, 0, 3248);
    INSERT INTO offline_sales (id, vendor_id, payment_mode, total_paise) VALUES (51, 1, 'cash', 2124);
    INSERT INTO offline_sale_events VALUES (2, 51, 'completed');
    INSERT INTO offline_sale_items (id, offline_sale_id, inventory_id, quantity, unit_price_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise) VALUES (2, 51, 11, 2, 1000, 200, 1800, 0, 0, 324, 2124);
  `);

  const r1 = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 99, sourceType: "offline", sourceId: 50,
    inventoryId: 10, quantity: 1, condition: "sealed", reason: "Customer returned 1 unit", todayIso: "2026-11-27",
  });
  const r2 = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 99, sourceType: "offline", sourceId: 50,
    inventoryId: 10, quantity: 2, condition: "damaged", reason: "Remaining 2 damaged in transit", todayIso: "2026-11-27",
  });
  assert.equal(r1.refundPaise + r2.refundPaise, 3248);
  assert.equal(r1.disposition, "restocked");
  assert.equal(r2.disposition, "quarantined");
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id=10").get().quantity, 8);
  assert.equal(sqlite.prepare("SELECT quarantine_status FROM pharmacy_inventory WHERE id=10").get().quarantine_status, "returned_quarantine");

  await assert.rejects(
    processVendorSalesReturn({
      db, vendorId: 1, actorProfileId: 99, sourceType: "offline", sourceId: 50,
      inventoryId: 10, quantity: 1, condition: "sealed", reason: "Over return", todayIso: "2026-11-27",
    }),
    (err) => err instanceof SalesReturnError && err.status === 409,
  );

  const r3 = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 99, sourceType: "offline", sourceId: 51,
    inventoryId: 11, quantity: 2, condition: "sealed", reason: "Inter-state full return", todayIso: "2026-11-27",
  });
  assert.equal(r3.igstPaise, 324);
  assert.equal(r3.refundPaise, 2124);
  const igstLedger = sqlite.prepare("SELECT account_code, debit_paise FROM ledger_entries WHERE reference_id=? AND account_code='IGST_PAYABLE'").get(r3.returnId);
  assert.equal(igstLedger.debit_paise, 324);
  const sumDebits = sqlite.prepare("SELECT SUM(debit_paise) AS d, SUM(credit_paise) AS c FROM ledger_entries").get();
  assert.equal(sumDebits.d, sumDebits.c);
  assert.equal(sumDebits.d, 3248 + 2124);
});

test("online sales returns preserve historical line price/discount/GST despite current inventory price changes and enforce order state & balance", async (t) => {
  const { sqlite, db } = setupDb(t);
  sqlite.exec(`
    -- Current sale_price_paise raised to 9999 after sale; original order sold at 1000 with 100 discount and 12% GST
    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, quantity, sale_price_paise, expiry_date) VALUES (20, 1, 200, 10, 9999, '2029-12-31');
    INSERT INTO orders VALUES (70, 1, 'completed', 'delivered', 'paid', 2056);
    INSERT INTO order_items (id, order_id, inventory_id, quantity, unit_price_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise) VALUES (1, 70, 20, 2, 1000, 100, 1900, 114, 114, 0, 2128);
    INSERT INTO orders VALUES (71, 2, 'completed', 'delivered', 'paid', 1000);
    INSERT INTO order_items (id, order_id, inventory_id, quantity, unit_price_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise) VALUES (2, 71, 20, 1, 1000, 0, 1000, 0, 0, 0, 1000);
    INSERT INTO orders VALUES (72, 1, 'cancelled', 'cancelled', 'paid', 2000);
    INSERT INTO order_items (id, order_id, inventory_id, quantity, unit_price_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise) VALUES (3, 72, 20, 2, 1000, 0, 2000, 0, 0, 0, 2000);
  `);

  const ret = await processVendorSalesReturn({
    db, vendorId: 1, actorProfileId: 5, sourceType: "online", sourceId: 70,
    inventoryId: 20, quantity: 1, condition: "sealed", reason: "Historical price check", todayIso: "2026-11-27",
  });
  assert.equal(ret.discountPaise, 50);
  assert.equal(ret.taxablePaise, 950);
  assert.equal(ret.taxPaise, 114);
  assert.equal(ret.refundPaise, 1064);
  const gstPayable = sqlite.prepare("SELECT account_code, debit_paise FROM ledger_entries WHERE reference_id=? AND account_code='GST_PAYABLE'").get(ret.returnId);
  assert.equal(gstPayable.debit_paise, 114);

  // Cross-vendor isolation rejected with 404
  await assert.rejects(
    processVendorSalesReturn({
      db, vendorId: 1, actorProfileId: 5, sourceType: "online", sourceId: 71,
      inventoryId: 20, quantity: 1, condition: "sealed", reason: "Wrong tenant", todayIso: "2026-11-27",
    }),
    (err) => err instanceof SalesReturnError && err.status === 404,
  );
  // Cancelled online order rejected with 409
  await assert.rejects(
    processVendorSalesReturn({
      db, vendorId: 1, actorProfileId: 5, sourceType: "online", sourceId: 72,
      inventoryId: 20, quantity: 1, condition: "sealed", reason: "Cancelled order", todayIso: "2026-11-27",
    }),
    (err) => err instanceof SalesReturnError && err.status === 409,
  );
  // Standalone partial payment refund leaves insufficient headroom -> 409
  sqlite.exec("INSERT INTO payment_refunds (order_id, sales_return_id, amount_paise, status) VALUES (70, NULL, 900, 'processed')");
  await assert.rejects(
    processVendorSalesReturn({
      db, vendorId: 1, actorProfileId: 5, sourceType: "online", sourceId: 70,
      inventoryId: 20, quantity: 1, condition: "sealed", reason: "Exceeds remaining balance", todayIso: "2026-11-27",
    }),
    (err) => err instanceof SalesReturnError && err.status === 409,
  );
});
