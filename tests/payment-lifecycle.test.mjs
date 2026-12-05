import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  beginFullOrderRefund,
  beginOrderRefund,
  canRequestFullRefund,
  canRequestPartialRefund,
  PaymentLifecycleError,
  reconcileProviderRefund,
} from "../lib/payment-lifecycle.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

function refundable(overrides = {}) {
  return {
    paymentMethod: "online", paymentStatus: "paid", inventoryStatus: "committed",
    orderStatus: "placed", deliveryStatus: "awaiting_confirmation", providerPaymentId: "pay_test",
    ...overrides,
  };
}

test("canonical full-refund eligibility protects fulfilment and captured stock boundaries", () => {
  assert.equal(canRequestFullRefund(refundable(), "customer"), true);
  assert.equal(canRequestFullRefund(refundable({ deliveryStatus: "confirmed" }), "customer"), false);
  assert.equal(canRequestFullRefund(refundable({ deliveryStatus: "confirmed", orderStatus: "accepted" }), "vendor"), true);
  assert.equal(canRequestFullRefund(refundable({ deliveryStatus: "picked_up", orderStatus: "processing" }), "vendor"), false);
  assert.equal(canRequestFullRefund(refundable({ paymentStatus: "failed" }), "customer"), false);
  assert.equal(canRequestFullRefund(refundable({ inventoryStatus: "released" }), "customer"), false);
  assert.equal(canRequestFullRefund(refundable({ orderStatus: "cancelled" }), "admin"), false);
});

test("0042 enforces refund ownership, amount, terminal state, evidence relation, and immutability", () => {
  const database = new DatabaseSync(":memory:");
  database.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE account_profiles (id INTEGER PRIMARY KEY);
    CREATE TABLE vendors (id INTEGER PRIMARY KEY);
    CREATE TABLE expenses (id INTEGER PRIMARY KEY);
    CREATE TABLE categories (id INTEGER PRIMARY KEY);
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,vendor_id INTEGER NOT NULL,customer_profile_id INTEGER NOT NULL,
      payment_method TEXT NOT NULL,payment_status TEXT NOT NULL,inventory_status TEXT NOT NULL,
      razorpay_payment_id TEXT NOT NULL,total_paise INTEGER NOT NULL
    );
    CREATE TABLE sales_returns (
      id INTEGER PRIMARY KEY,vendor_id INTEGER NOT NULL,source_type TEXT NOT NULL,
      source_id INTEGER NOT NULL,refund_paise INTEGER NOT NULL
    );
  `);
  database.exec(read("../drizzle/0042_solid_hardball.sql").replaceAll("--> statement-breakpoint", ""));
  database.exec(`INSERT INTO account_profiles VALUES (1),(2);
    INSERT INTO vendors VALUES (10);
    INSERT INTO orders VALUES (100,10,1,'online','paid','committed','pay_100',11800);
    INSERT INTO orders VALUES (101,10,1,'online','paid','committed','pay_101',5900);
  `);
  const insert = database.prepare(`INSERT INTO payment_refunds
    (order_id,vendor_id,customer_profile_id,provider_payment_id,refund_receipt,amount_paise,reason,requested_by_profile_id)
    VALUES (?,?,?,?,?,?,?,?)`);
  insert.run(100, 10, 1, "pay_100", "URMED-RF-100", 11800, "Customer cancelled", 1);
  assert.throws(() => insert.run(101, 10, 2, "pay_101", "URMED-RF-WRONG-TENANT", 5900, "Wrong customer", 2), /payment_refund_order_mismatch/);
  assert.throws(() => insert.run(101, 10, 1, "pay_101", "URMED-RF-WRONG-AMOUNT", 5901, "Wrong amount", 1), /payment_refund_order_mismatch/);

  database.prepare("INSERT INTO sales_returns VALUES (500,10,'online',100,11800)").run();
  database.prepare("UPDATE payment_refunds SET sales_return_id=500 WHERE order_id=100").run();
  assert.throws(() => database.prepare("UPDATE payment_refunds SET sales_return_id=999 WHERE order_id=100").run(), /payment_refund_invalid_transition/);
  database.prepare(`UPDATE payment_refunds SET provider_refund_id='rfnd_100',status='processed',
    processed_at=CURRENT_TIMESTAMP WHERE order_id=100`).run();
  assert.equal(database.prepare("SELECT status FROM payment_refunds WHERE order_id=100").get().status, "processed");
  assert.throws(() => database.prepare(`UPDATE payment_refunds SET status='failed',failure_reason='late failure',
    failed_at=CURRENT_TIMESTAMP WHERE order_id=100`).run(), /payment_refund_invalid_transition/);
  assert.throws(() => database.prepare("DELETE FROM payment_refunds WHERE order_id=100").run(), /payment_refund_delete_forbidden/);

  insert.run(101, 10, 1, "pay_101", "URMED-RF-101", 5900, "Duplicate retry test", 1);
  assert.throws(() => insert.run(101, 10, 1, "pay_101", "URMED-RF-101-B", 5900, "Duplicate retry test", 1), /UNIQUE/);
  database.prepare(`UPDATE payment_refunds SET status='failed',failure_reason='provider unavailable',
    failed_at=CURRENT_TIMESTAMP WHERE order_id=101`).run();
  database.prepare(`UPDATE payment_refunds SET status='pending',failure_reason='',failed_at=NULL
    WHERE order_id=101`).run();
  assert.equal(database.prepare("SELECT status FROM payment_refunds WHERE order_id=101").get().status, "pending");
  database.close();
});

test("payment HTTP contracts verify provider values, separate events, refunds, retries, and receipt ownership", () => {
  const verify = read("../app/api/payments/razorpay/verify/route.ts");
  const webhook = read("../app/api/webhooks/razorpay/route.ts");
  const refund = read("../app/api/payments/razorpay/refund/route.ts");
  const receipt = read("../app/api/customer/orders/[id]/receipt/route.ts");
  const tracking = read("../app/api/orders/[id]/tracking/route.ts");
  assert.match(verify, /fetchRazorpayPayment/);
  assert.match(verify, /providerPayment\.amount !== order\.totalPaise/);
  assert.match(verify, /providerPayment\.currency !== "INR"/);
  assert.match(webhook, /eventType === "payment\.captured"/);
  assert.doesNotMatch(webhook, /eventType === "payment\.captured" \|\| payment\.status/);
  assert.match(webhook, /payload\?\.refund\?\.entity/);
  assert.match(webhook, /refund\.currency !== "INR"/);
  assert.match(refund, /X-Refund-Idempotency|createRazorpayRefund/);
  assert.match(refund, /beginFullOrderRefund/);
  assert.match(read("../lib/payment-lifecycle.ts"), /refund\.vendor_id,'online',refund\.order_id/);
  assert.match(read("../drizzle/0042_solid_hardball.sql"), /return_record\.source_type = 'online'/);
  assert.match(tracking, /Use the verified refund action/);
  assert.match(receipt, /current_order\.customer_profile_id=\?/);
  assert.match(receipt, /Payment evidence only/);
});

test("packaged Worker covers local Razorpay checkout, refund failure/retry, signed finality, races, and evidence", () => {
  const harness = read("../scripts/test-integration.mjs");
  const integration = read("./integration/phase0-api.integration.test.mjs");
  assert.match(harness, /url\.hostname !== "api\.razorpay\.com"/);
  assert.match(harness, /x-refund-idempotency/);
  assert.match(integration, /checkout and signed webhook race is idempotent/);
  assert.match(integration, /deterministic Razorpay refund failure/);
  assert.match(integration, /retry failed refund with identical idempotency body/);
  assert.match(integration, /refund\.created after local failure/);
  assert.match(integration, /signed refund processed webhook/);
  assert.match(integration, /late failed webhook cannot reverse processed refund/);
  assert.match(integration, /concurrent processed refund requests remain idempotent/);
  assert.match(integration, /cross-customer payment receipt isolation/);
  assert.match(integration, /refundLedgerAccounts/);
});

test("0049 enables multi-refund partial lifecycle, balance caps, failure recovery, and atomic payment status derivation", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE account_profiles (id INTEGER PRIMARY KEY);
    CREATE TABLE vendors (id INTEGER PRIMARY KEY);
    CREATE TABLE expenses (id INTEGER PRIMARY KEY);
    CREATE TABLE categories (id INTEGER PRIMARY KEY);
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY, order_number TEXT NOT NULL, vendor_id INTEGER NOT NULL,
      customer_profile_id INTEGER NOT NULL, total_paise INTEGER NOT NULL,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL, payment_status TEXT NOT NULL,
      inventory_status TEXT NOT NULL, order_status TEXT NOT NULL,
      delivery_status TEXT NOT NULL, razorpay_payment_id TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, return_number TEXT, vendor_id INTEGER NOT NULL,
      source_type TEXT NOT NULL, source_id INTEGER NOT NULL, reason TEXT,
      credit_note_number TEXT,
      gross_paise INTEGER NOT NULL DEFAULT 0, discount_paise INTEGER NOT NULL DEFAULT 0,
      taxable_paise INTEGER NOT NULL DEFAULT 0, cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0, igst_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0, refund_paise INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'completed',
      created_by_profile_id INTEGER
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
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL, unit_price_paise INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0, taxable_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0, sgst_paise INTEGER NOT NULL DEFAULT 0,
      igst_paise INTEGER NOT NULL DEFAULT 0, cost_paise INTEGER NOT NULL DEFAULT 0,
      line_total_paise INTEGER NOT NULL
    );
    CREATE TABLE pharmacy_inventory (
      id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL, quantity INTEGER NOT NULL, updated_at TEXT
    );
    CREATE TABLE stock_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, inventory_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL, quantity_delta INTEGER NOT NULL, balance_after INTEGER NOT NULL,
      reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL, reason TEXT, actor_profile_id INTEGER
    );
    CREATE TABLE delivery_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, status TEXT NOT NULL,
      actor_profile_id INTEGER, note TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE ledger_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER NOT NULL, account_code TEXT NOT NULL,
      entry_date TEXT NOT NULL, description TEXT NOT NULL, debit_paise INTEGER NOT NULL,
      credit_paise INTEGER NOT NULL, reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL,
      created_by_profile_id INTEGER
    );
    CREATE TABLE notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id INTEGER NOT NULL, vendor_id INTEGER NOT NULL,
      notification_type TEXT NOT NULL, severity TEXT NOT NULL, title TEXT NOT NULL,
      message TEXT NOT NULL, reference_type TEXT NOT NULL, reference_id INTEGER NOT NULL
    );
  `);
  sqlite.exec(read("../drizzle/0042_solid_hardball.sql").replaceAll("--> statement-breakpoint", ""));
  sqlite.exec(read("../drizzle/0049_stage1b_financial_integrity.sql").replaceAll("--> statement-breakpoint", ""));

  sqlite.exec(`
    INSERT INTO account_profiles VALUES (1),(2);
    INSERT INTO vendors VALUES (10);
    INSERT INTO orders (id, order_number, vendor_id, customer_profile_id, total_paise, payment_method, payment_status, inventory_status, order_status, delivery_status, razorpay_payment_id, updated_at)
    VALUES (200, 'ORD-200', 10, 1, 10000, 'online', 'paid', 'committed', 'completed', 'delivered', 'pay_200', CURRENT_TIMESTAMP);
  `);

  class Stmt {
    constructor(sql) { this.sql = sql; this.values = []; }
    bind(...v) { this.values = v; return this; }
    async first() { return sqlite.prepare(this.sql).get(...this.values) ?? null; }
    async all() { return { results: sqlite.prepare(this.sql).all(...this.values) }; }
    async run() {
      const r = sqlite.prepare(this.sql).run(...this.values);
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    }
  }
  const db = {
    prepare: (sql) => new Stmt(sql),
    async batch(stmts) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const res = [];
        for (const s of stmts) res.push(await s.run());
        sqlite.exec("COMMIT");
        return res;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };

  assert.equal(canRequestPartialRefund({
    paymentMethod: "online", paymentStatus: "paid", inventoryStatus: "committed",
    orderStatus: "completed", providerPaymentId: "pay_200",
  }, "vendor", 10000), true);
  assert.equal(canRequestPartialRefund({
    paymentMethod: "online", paymentStatus: "paid", inventoryStatus: "committed",
    orderStatus: "completed", providerPaymentId: "pay_200",
  }, "customer", 10000), false);

  await assert.rejects(
    beginOrderRefund({ db, orderId: 200, actorProfileId: 1, actorRole: "customer", reason: "Customer partial attempt", amountPaise: 4000 }),
    (err) => err instanceof PaymentLifecycleError && err.status === 403,
  );

  // First partial refund: 4000 paise
  const first = await beginOrderRefund({
    db, orderId: 200, actorProfileId: 2, actorRole: "vendor",
    reason: "Partial shortage adjustment", amountPaise: 4000, idempotencyKey: "partial-1",
  });
  assert.equal(first.status, "pending");
  assert.equal(first.amountPaise, 4000);
  assert.equal(sqlite.prepare("SELECT payment_status FROM orders WHERE id=200").get().payment_status, "refund_pending");

  // Concurrent second partial refund blocked while first is pending
  await assert.rejects(
    beginOrderRefund({
      db, orderId: 200, actorProfileId: 2, actorRole: "vendor",
      reason: "Concurrent second partial", amountPaise: 2000, idempotencyKey: "partial-2",
    }),
    (err) => err instanceof PaymentLifecycleError && err.status === 409,
  );

  // Settle first partial refund via webhook -> order payment_status = partially_refunded
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_200", providerRefundId: "rfnd_200_1",
    refundReceipt: first.refundReceipt, amountPaise: 4000, status: "processed", actorProfileId: 2,
  });
  assert.equal(sqlite.prepare("SELECT payment_status FROM orders WHERE id=200").get().payment_status, "partially_refunded");

  // Reject over-balance refund (remaining is 6000)
  await assert.rejects(
    beginOrderRefund({
      db, orderId: 200, actorProfileId: 2, actorRole: "vendor",
      reason: "Exceeds remaining balance", amountPaise: 6001, idempotencyKey: "partial-excess",
    }),
    (err) => err instanceof PaymentLifecycleError && err.status === 409,
  );

  // Second partial refund (6000) fails initially, restores payment_status to partially_refunded (NOT paid!), retries and settles to refunded
  const second = await beginOrderRefund({
    db, orderId: 200, actorProfileId: 2, actorRole: "vendor",
    reason: "Returned remaining items", amountPaise: 6000, idempotencyKey: "partial-2",
  });
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_200", providerRefundId: "", refundReceipt: second.refundReceipt,
    amountPaise: 6000, status: "failed", failureReason: "Gateway timeout", actorProfileId: 2,
  });
  assert.equal(sqlite.prepare("SELECT payment_status FROM orders WHERE id=200").get().payment_status, "partially_refunded");

  const retried = await beginOrderRefund({
    db, orderId: 200, actorProfileId: 2, actorRole: "vendor",
    reason: "Returned remaining items", amountPaise: 6000, idempotencyKey: "partial-2",
  });
  assert.equal(retried.retry, true);
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_200", providerRefundId: "rfnd_200_2",
    refundReceipt: retried.refundReceipt, amountPaise: 6000, status: "processed", actorProfileId: 2,
  });
  assert.equal(sqlite.prepare("SELECT payment_status FROM orders WHERE id=200").get().payment_status, "refunded");
  const totalDebits = sqlite.prepare("SELECT SUM(debit_paise) AS d, SUM(credit_paise) AS c FROM ledger_entries").get();
  assert.deepEqual({ ...totalDebits }, { d: 10000, c: 10000 });

  // Also verify full pre-acceptance customer cancellation refund (sales_return_id linked while pending), failure, retry, and settlement
  sqlite.exec(`
    INSERT INTO orders (id, order_number, vendor_id, customer_profile_id, total_paise, payment_method, payment_status, inventory_status, order_status, delivery_status, razorpay_payment_id, updated_at)
    VALUES (201, 'ORD-201', 10, 1, 5000, 'online', 'paid', 'committed', 'placed', 'awaiting_confirmation', 'pay_201', CURRENT_TIMESTAMP);
    INSERT INTO pharmacy_inventory VALUES (30, 10, 8, CURRENT_TIMESTAMP);
    INSERT INTO order_items (id, order_id, inventory_id, quantity, line_total_paise) VALUES (1, 201, 30, 2, 5000);
  `);
  const fullRefund = await beginFullOrderRefund({
    db, orderId: 201, actorProfileId: 1, actorRole: "customer", reason: "Customer cancelled order 201",
  });
  assert.equal(fullRefund.status, "pending");
  assert.ok(fullRefund.salesReturnId);
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_201", providerRefundId: "", refundReceipt: fullRefund.refundReceipt,
    amountPaise: 5000, status: "failed", failureReason: "Deterministic provider failure", actorProfileId: 1,
  });
  const fullRetry = await beginFullOrderRefund({
    db, orderId: 201, actorProfileId: 1, actorRole: "customer", reason: "Customer cancelled order 201",
  });
  assert.equal(fullRetry.retry, true);
  await reconcileProviderRefund({
    db, providerPaymentId: "pay_201", providerRefundId: "rfnd_201", refundReceipt: fullRetry.refundReceipt,
    amountPaise: 5000, status: "processed", actorProfileId: 1,
  });
  assert.equal(sqlite.prepare("SELECT payment_status FROM orders WHERE id=201").get().payment_status, "refunded");
});
