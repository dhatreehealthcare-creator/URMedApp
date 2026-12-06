import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { completeOfflineSale } from "../lib/offline-pos.ts";
import { applyInventoryAdjustment, completeInventoryCount } from "../lib/inventory-adjustments.ts";
import {
  captureOnlineOrderPayment,
  prepareOnlineOrderReservation,
  releaseExpiredReservations,
  releaseOrderReservations,
} from "../lib/inventory-reservations.ts";
import { receivePurchaseOrder, transitionPurchaseOrder } from "../lib/purchase-lifecycle.ts";
import { processVendorSalesReturn } from "../lib/sales-returns.ts";
import { computeAvailableQuantity, assertNonNegativeInventoryInvariant } from "../lib/stock-ledger.ts";
import { completeSupplierReturn } from "../lib/supplier-returns.ts";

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

function seedGroup2Fixture(sqlite) {
  const mfg = sqlite.prepare("SELECT id, name FROM manufacturers ORDER BY id LIMIT 1").get();
  sqlite.exec(`
    INSERT OR IGNORE INTO categories (id, name, status) VALUES (960, 'General Medicine', 'active');
    INSERT INTO account_profiles (id, auth_user_id, role, name, email, phone, email_verified, phone_verified, status) VALUES
      (960, 'test:g2-owner', 'vendor', 'G2 Pharmacy Owner', 'g2-owner@medby.test', '9200000960', 1, 1, 'active'),
      (961, 'test:g2-customer', 'customer', 'G2 Customer', 'g2-customer@medby.test', '9200000961', 1, 1, 'active');

    INSERT INTO vendors (
      id, profile_id, business_name, owner_name, email, phone, address, licence_number,
      gst_number, registration_status, registration_submitted_at, approval_status, compliance_status, home_delivery
    ) VALUES (
      960, 960, 'Medby Group2 Pharmacy', 'G2 Pharmacy Owner', 'g2-owner@medby.test', '9200000960',
      '10-1 Jubilee Hills, Hyderabad', 'DL-TS-960', '36AAACG9600F1Z2', 'submitted',
      CURRENT_TIMESTAMP, 'approved', 'verified', 1
    );

    INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority, valid_from, valid_until, verification_status)
    VALUES (960, 'DL-TS-960', '20B', 'retail', 'TS Drug Control', date('now', '-1 year'), date('now', '+2 years'), 'verified');

    INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from, valid_until, verification_status, active)
    VALUES (960, 960, 'G2 Pharmacist', 'TS Pharmacy Council', 'RPH-960', date('now', '-1 year'), date('now', '+2 years'), 'verified', 1);

    INSERT INTO vendor_branches (id, vendor_id, branch_code, name, address, pincode, phone, is_default, status) VALUES
      (9601, 960, 'HYD-MAIN', 'Main Branch', 'Jubilee Hills', '500033', '9200000960', 1, 'active'),
      (9602, 960, 'HYD-WEST', 'West Annex Branch', 'Gachibowli', '500032', '9200000969', 0, 'active');

    INSERT INTO suppliers (id, vendor_id, business_name, contact_name, phone, gst_number, status) VALUES
      (960, 960, 'Apex Pharma Distributors', 'Kiran', '9000000960', '36AAAAP9600F1Z2', 'active');

    INSERT INTO products (
      id, legacy_id, category_id, name, normalized_name, trade_name, normalized_trade_name,
      generic_name, normalized_generic_name, composition, manufacturer, manufacturer_id,
      units_per_pack, prescription_required, gst_percent, hsn_code, drug_schedule,
      governance_status, cold_chain_required, active, source
    ) VALUES
      (996001, 996001, 960, 'Medby G2 Paracetamol 650', 'medby g2 paracetamol 650', 'Medby G2 Paracetamol 650', 'medby g2 paracetamol 650',
       'Paracetamol', 'paracetamol', 'Paracetamol 650 mg', '${String(mfg.name).replace(/'/g, "''")}', ${mfg.id},
       10, 0, 12, '30049099', 'OTC', 'approved', 0, 1, 'manual'),
      (996002, 996002, 960, 'Medby G2 Cetirizine 10', 'medby g2 cetirizine 10', 'Medby G2 Cetirizine 10', 'medby g2 cetirizine 10',
       'Cetirizine', 'cetirizine', 'Cetirizine 10 mg', '${String(mfg.name).replace(/'/g, "''")}', ${mfg.id},
       10, 0, 12, '30049099', 'OTC', 'approved', 0, 1, 'manual');
  `);
}

test("Group 2 inventory engine enforces branch isolation, 3-axis ledger snapshots, reservation races, returns, and non-negative invariants", async () => {
  assert.equal(computeAvailableQuantity(10, 4), 6);
  assert.throws(() => assertNonNegativeInventoryInvariant({ physical: 3, reserved: 5 }), /Available stock cannot be negative/);

  const sqlite = buildMigratedDb();
  const db = new D1Adapter(sqlite);
  seedGroup2Fixture(sqlite);

  // 1. Direct DB trigger rejects negative available stock (`physical - reserved < 0`)
  sqlite.exec(`
    INSERT INTO pharmacy_inventory (
      id, vendor_id, branch_id, product_id, batch_number, expiry_date,
      purchase_price_paise, sale_price_paise, quantity, reserved_quantity, gst_percent, quarantine_status, active
    ) VALUES (
      96001, 960, 9602, 996001, 'BATCH-SHARED', '2028-12-31',
      1500, 2800, 12, 0, 12, 'available', 1
    );
  `);
  assert.throws(
    () => sqlite.exec(`UPDATE pharmacy_inventory SET reserved_quantity = 15 WHERE id = 96001`),
    /available_stock|negative|constraint|bounds_invalid/i,
  );

  // 2. Purchase Order lifecycle: draft + approve do not mutate stock; partial receipt adds only received qty & respects idempotency
  const poInsert = sqlite.prepare(`
    INSERT INTO purchase_orders (
      vendor_id, branch_id, supplier_id, purchase_number, invoice_number, invoice_date,
      status, subtotal_paise, tax_paise, total_paise, created_by_profile_id
    ) VALUES (960, 9601, 960, 'PO-G2-001', 'INV-G2-001', '2026-12-01', 'draft', 15000, 1800, 16800, 960)
  `).run();
  const poId = Number(poInsert.lastInsertRowid);

  // Same batch_number 'BATCH-SHARED' cleanly inserted in Branch 9601 while Branch 9602 also holds 'BATCH-SHARED'!
  const poItem1Insert = sqlite.prepare(`
    INSERT INTO purchase_order_items (
      purchase_order_id, product_id, batch_number, expiry_date, dosage,
      quantity, free_quantity, ordered_pack_count, units_per_pack, pack_label,
      purchase_price_paise, sale_price_paise, mrp_paise, gst_percent,
      taxable_paise, tax_paise, line_total_paise
    ) VALUES (?, 996001, 'BATCH-SHARED', '2028-12-31', '650 mg', 10, 0, 1, 10, '10s Strip', 1500, 2800, 3500, 12, 15000, 1800, 16800)
  `).run(poId);
  const poItem1Id = Number(poItem1Insert.lastInsertRowid);

  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS cnt FROM pharmacy_inventory WHERE branch_id = 9601").get().cnt,
    0,
    "Draft PO must not create inventory",
  );

  await transitionPurchaseOrder({ db, vendorId: 960, actorProfileId: 960, purchaseOrderId: poId, action: "approve" });
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS cnt FROM pharmacy_inventory WHERE branch_id = 9601").get().cnt,
    0,
    "Approved PO must not create inventory before physical GRN receipt",
  );

  const partialReceipt = await receivePurchaseOrder({
    db,
    vendorId: 960,
    actorProfileId: 960,
    purchaseOrderId: poId,
    receivedOn: "2026-12-05",
    idempotencyKey: "g2-po-receipt-1",
    notes: "Partial batch received",
    items: [{ purchaseOrderItemId: poItem1Id, quantity: 6, freeQuantity: 0 }],
  });
  assert.equal(partialReceipt.status, "partially_received");

  // Duplicate receipt replay with same idempotencyKey must NOT double-post physical stock
  const replayedReceipt = await receivePurchaseOrder({
    db,
    vendorId: 960,
    actorProfileId: 960,
    purchaseOrderId: poId,
    receivedOn: "2026-12-05",
    idempotencyKey: "g2-po-receipt-1",
    notes: "Partial batch received",
    items: [{ purchaseOrderItemId: poItem1Id, quantity: 6, freeQuantity: 0 }],
  });
  assert.equal(replayedReceipt.replayed, true);

  const branchAInvAfterPart = sqlite.prepare(`
    SELECT id, quantity, reserved_quantity, damaged_quantity, expired_quantity
    FROM pharmacy_inventory WHERE vendor_id = 960 AND branch_id = 9601 AND product_id = 996001
  `).get();
  assert.equal(branchAInvAfterPart.quantity, 6);
  assert.equal(branchAInvAfterPart.reserved_quantity, 0);

  // Duplicate batch inside SAME branch fails unique constraint
  assert.throws(
    () => sqlite.exec(`
      INSERT INTO pharmacy_inventory (vendor_id, branch_id, product_id, batch_number, expiry_date, sale_price_paise, quantity)
      VALUES (960, 9601, 996001, 'BATCH-SHARED', '2029-01-01', 2800, 1)
    `),
    /unique/i,
  );

  // Receive remaining 4 -> total physical in Branch A = 10; check received_pack_count populated
  await receivePurchaseOrder({
    db,
    vendorId: 960,
    actorProfileId: 960,
    purchaseOrderId: poId,
    receivedOn: "2026-12-05",
    idempotencyKey: "g2-po-receipt-2",
    notes: "Remaining batch received",
    items: [{ purchaseOrderItemId: poItem1Id, quantity: 4, freeQuantity: 0 }],
  });
  const poItemRow = sqlite.prepare("SELECT received_quantity, received_pack_count FROM purchase_order_items WHERE id = ?").get(poItem1Id);
  assert.equal(poItemRow.received_quantity, 10);
  assert.equal(poItemRow.received_pack_count, 1);

  const branchABatchId = branchAInvAfterPart.id;
  const grnLedgers = sqlite.prepare(`
    SELECT movement_type, physical_before, physical_after, reserved_before, reserved_after, available_before, available_after
    FROM stock_ledger WHERE inventory_id = ? AND movement_type = 'purchase_received' ORDER BY id
  `).all(branchABatchId);
  assert.equal(grnLedgers.length, 2);
  assert.deepEqual(
    grnLedgers.map((r) => [r.physical_before, r.physical_after, r.available_before, r.available_after]),
    [[0, 6, 0, 6], [6, 10, 6, 10]],
  );

  // 3. POS Sale: Branch A deduction leaves Branch B untouched; insufficient stock & multi-line failure roll back atomically
  const posSale = await completeOfflineSale({
    database: db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    requestId: "g2-pos-req-1",
    body: {
      idempotencyKey: "g2-pos-sale-1",
      customerName: "Walk-in Counter",
      paymentMode: "cash",
      placeOfSupplyStateCode: "36",
      items: [{ productId: 996001, quantity: 3 }],
    },
  });
  assert.equal(posSale.replayed, false);
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).quantity, 7);
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = 96001").get().quantity, 12, "Branch B untouched");

  // Multi-item POS rollback when second product has zero stock in Branch A
  await assert.rejects(
    () => completeOfflineSale({
      database: db,
      vendorId: 960,
      branchId: 9601,
      actorProfileId: 960,
      requestId: "g2-pos-req-2",
      body: {
        idempotencyKey: "g2-pos-fail-1",
        customerName: "Rollback Test",
        paymentMode: "cash",
        placeOfSupplyStateCode: "36",
        items: [
          { productId: 996001, quantity: 2 },
          { productId: 996002, quantity: 1 },
        ],
      },
    }),
    /enough|no longer available/i,
  );
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).quantity, 7, "Failed multi-line POS must leave Branch A stock at 7");

  // Cross-branch sale exceeding Branch A available stock (10 requested when Branch A has 7 and Branch B has 12) must fail
  await assert.rejects(
    () => completeOfflineSale({
      database: db,
      vendorId: 960,
      branchId: 9601,
      actorProfileId: 960,
      requestId: "g2-pos-req-3",
      body: {
        idempotencyKey: "g2-pos-overstock-1",
        customerName: "Oversell Test",
        paymentMode: "cash",
        placeOfSupplyStateCode: "36",
        items: [{ productId: 996001, quantity: 8 }],
      },
    }),
    /enough/i,
  );

  // 4. Online Order reservation -> payment capture -> idempotent no-double-deduction -> reservation expiry & cancel release
  const futureExp = new Date(Date.now() + 15 * 60_000).toISOString();
  const order1Insert = sqlite.prepare(`
    INSERT INTO orders (
      order_number, customer_profile_id, vendor_id, branch_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, prescription_status,
      place_of_supply_state_code, customer_name, customer_phone, delivery_address, latitude, longitude,
      inventory_status, reservation_expires_at
    ) VALUES (
      'ORD-G2-1', 961, 960, 9601, 10000, 1200, 0, 11200,
      'online', 'pending', 'pickup', 'awaiting_payment', 'awaiting_confirmation', 'not_required',
      '36', 'G2 Customer', '9200000961', 'Hyderabad', '17.4', '78.4',
      'reserved', ?
    )
  `).run(futureExp);
  const order1Id = Number(order1Insert.lastInsertRowid);
  sqlite.prepare(`
    INSERT INTO order_items (
      order_id, inventory_id, product_id, product_name, batch_number,
      quantity, paid_quantity, free_quantity, unit_price_paise, gst_percent,
      taxable_paise, cgst_paise, sgst_paise, line_total_paise, unit_cost_paise, cost_paise
    ) VALUES (?, ?, 996001, 'Medby G2 Paracetamol 650', 'BATCH-SHARED', 4, 4, 0, 2800, 12, 11200, 672, 672, 12544, 1500, 6000)
  `).run(order1Id, branchABatchId);
  await prepareOnlineOrderReservation(db, {
    orderNumber: "ORD-G2-1",
    inventoryId: branchABatchId,
    expiresAt: futureExp,
    trackPaidFree: true,
  }).run();

  const afterReserve = sqlite.prepare("SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId);
  assert.equal(afterReserve.quantity, 7);
  assert.equal(afterReserve.reserved_quantity, 4);
  assert.equal(computeAvailableQuantity(afterReserve.quantity, afterReserve.reserved_quantity), 3);

  // Last-unit race / over-reservation: attempting to reserve 4 more units when only 3 available is blocked by trigger
  const orderRaceInsert = sqlite.prepare(`
    INSERT INTO orders (
      order_number, customer_profile_id, vendor_id, branch_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, prescription_status,
      place_of_supply_state_code, customer_name, customer_phone, delivery_address, latitude, longitude,
      inventory_status, reservation_expires_at
    ) VALUES (
      'ORD-G2-RACE', 961, 960, 9601, 10000, 1200, 0, 11200,
      'online', 'pending', 'pickup', 'awaiting_payment', 'awaiting_confirmation', 'not_required',
      '36', 'G2 Customer', '9200000961', 'Hyderabad', '17.4', '78.4',
      'reserved', ?
    )
  `).run(futureExp);
  const orderRaceId = Number(orderRaceInsert.lastInsertRowid);
  await assert.rejects(
    async () => {
      sqlite.prepare(`
        INSERT INTO order_items (
          order_id, inventory_id, product_id, product_name, batch_number,
          quantity, paid_quantity, free_quantity, unit_price_paise, gst_percent, line_total_paise
        ) VALUES (?, ?, 996001, 'Medby G2 Paracetamol 650', 'BATCH-SHARED', 4, 4, 0, 2800, 12, 11200)
      `).run(orderRaceId, branchABatchId);
      await prepareOnlineOrderReservation(db, {
        orderNumber: "ORD-G2-RACE",
        inventoryId: branchABatchId,
        expiresAt: futureExp,
        trackPaidFree: true,
      }).run();
    },
    /stock_unavailable|insufficient|available|constraint|negative/i,
  );
  assert.equal(sqlite.prepare("SELECT reserved_quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).reserved_quantity, 4);

  // Fulfil/capture Order 1 -> physical becomes 7 - 4 = 3, reserved becomes 0, available stays 3!
  await captureOnlineOrderPayment({
    db,
    orderId: order1Id,
    paymentId: "pay_g2_1",
    actorProfileId: 960,
    note: "Verified online payment",
  });
  // Replay capture must be idempotent (no double deduction)
  const capDup = await captureOnlineOrderPayment({
    db,
    orderId: order1Id,
    paymentId: "pay_g2_1",
    actorProfileId: 960,
    note: "Verified online payment",
  });
  assert.equal(capDup.duplicate, true);
  const afterCapture = sqlite.prepare("SELECT quantity, reserved_quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId);
  assert.equal(afterCapture.quantity, 3);
  assert.equal(afterCapture.reserved_quantity, 0);

  const onlineSaleLedger = sqlite.prepare(`
    SELECT physical_before, physical_after, reserved_before, reserved_after, available_before, available_after
    FROM stock_ledger WHERE inventory_id = ? AND movement_type = 'online_sale' AND reference_id = ?
  `).get(branchABatchId, order1Id);
  assert.deepEqual(
    [
      onlineSaleLedger.physical_before,
      onlineSaleLedger.physical_after,
      onlineSaleLedger.reserved_before,
      onlineSaleLedger.reserved_after,
      onlineSaleLedger.available_before,
      onlineSaleLedger.available_after,
    ],
    [7, 3, 4, 0, 3, 3],
  );

  // Expiry release + explicit cancel release write 3-axis order_expire / order_release ledger entries
  const pastExp = new Date(Date.now() - 60_000).toISOString();
  const orderExpInsert = sqlite.prepare(`
    INSERT INTO orders (
      order_number, customer_profile_id, vendor_id, branch_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, prescription_status,
      place_of_supply_state_code, customer_name, customer_phone, delivery_address, latitude, longitude,
      inventory_status, reservation_expires_at
    ) VALUES (
      'ORD-G2-EXP', 961, 960, 9601, 2800, 336, 0, 3136,
      'online', 'pending', 'pickup', 'awaiting_payment', 'awaiting_confirmation', 'not_required',
      '36', 'G2 Customer', '9200000961', 'Hyderabad', '17.4', '78.4',
      'reserved', ?
    )
  `).run(futureExp);
  const orderExpId = Number(orderExpInsert.lastInsertRowid);
  sqlite.prepare(`
    INSERT INTO order_items (
      order_id, inventory_id, product_id, product_name, batch_number,
      quantity, paid_quantity, free_quantity, unit_price_paise, gst_percent, line_total_paise,
      unit_cost_paise, cost_paise
    ) VALUES (?, ?, 996001, 'Medby G2 Paracetamol 650', 'BATCH-SHARED', 2, 2, 0, 2800, 12, 6272, 1500, 3000)
  `).run(orderExpId, branchABatchId);
  await prepareOnlineOrderReservation(db, {
    orderNumber: "ORD-G2-EXP",
    inventoryId: branchABatchId,
    expiresAt: futureExp,
    trackPaidFree: true,
  }).run();
  // Fast-forward reservation expiry to past to exercise releaseExpiredReservations
  sqlite.prepare("UPDATE inventory_reservations SET expires_at = ? WHERE order_id = ?").run(pastExp, orderExpId);
  assert.equal(sqlite.prepare("SELECT reserved_quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).reserved_quantity, 2);

  const expiredRes = await releaseExpiredReservations(db);
  assert.equal(expiredRes.reservationsReleased, 1);
  assert.equal(sqlite.prepare("SELECT reserved_quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).reserved_quantity, 0);
  const expireLedger = sqlite.prepare(`
    SELECT physical_before, physical_after, reserved_before, reserved_after, available_before, available_after
    FROM stock_ledger WHERE inventory_id = ? AND movement_type = 'order_expire' AND reference_id = ?
  `).get(branchABatchId, orderExpId);
  assert.deepEqual(
    [expireLedger.physical_before, expireLedger.physical_after, expireLedger.reserved_before, expireLedger.reserved_after, expireLedger.available_before, expireLedger.available_after],
    [3, 3, 2, 0, 1, 3],
  );

  // Release on manual cancellation
  const orderRelInsert = sqlite.prepare(`
    INSERT INTO orders (
      order_number, customer_profile_id, vendor_id, branch_id, subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
      payment_method, payment_status, delivery_method, order_status, delivery_status, prescription_status,
      place_of_supply_state_code, customer_name, customer_phone, delivery_address, latitude, longitude,
      inventory_status, reservation_expires_at
    ) VALUES (
      'ORD-G2-REL', 961, 960, 9601, 2800, 336, 0, 3136,
      'online', 'pending', 'pickup', 'awaiting_payment', 'awaiting_confirmation', 'not_required',
      '36', 'G2 Customer', '9200000961', 'Hyderabad', '17.4', '78.4',
      'reserved', ?
    )
  `).run(futureExp);
  const orderRelId = Number(orderRelInsert.lastInsertRowid);
  sqlite.prepare(`
    INSERT INTO order_items (
      order_id, inventory_id, product_id, product_name, batch_number,
      quantity, paid_quantity, free_quantity, unit_price_paise, gst_percent, line_total_paise,
      unit_cost_paise, cost_paise
    ) VALUES (?, ?, 996001, 'Medby G2 Paracetamol 650', 'BATCH-SHARED', 1, 1, 0, 2800, 12, 3136, 1500, 1500)
  `).run(orderRelId, branchABatchId);
  await prepareOnlineOrderReservation(db, {
    orderNumber: "ORD-G2-REL",
    inventoryId: branchABatchId,
    expiresAt: futureExp,
    trackPaidFree: true,
  }).run();
  await releaseOrderReservations({ db, orderId: orderRelId, status: "released", reason: "Customer cancelled", actorProfileId: 961 });
  assert.equal(sqlite.prepare("SELECT reserved_quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).reserved_quantity, 0);

  // 5. Customer returns: saleable vs damaged vs expired
  sqlite.prepare("UPDATE orders SET delivery_status = 'delivered', order_status = 'completed' WHERE id = ?").run(order1Id);
  // 5a: Sealed (saleable) return restores +1 physical
  const saleableRet = await processVendorSalesReturn({
    db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    sourceType: "online",
    sourceId: order1Id,
    inventoryId: branchABatchId,
    quantity: 1,
    condition: "sealed",
    reason: "Unopened strip returned",
    idempotencyKey: "g2-ret-sealed-1",
  });
  assert.equal(saleableRet.replayed, false);
  // Replay must NOT double-restock
  const saleableRetDup = await processVendorSalesReturn({
    db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    sourceType: "online",
    sourceId: order1Id,
    inventoryId: branchABatchId,
    quantity: 1,
    condition: "sealed",
    reason: "Unopened strip returned",
    idempotencyKey: "g2-ret-sealed-1",
  });
  assert.equal(saleableRetDup.replayed, true);
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).quantity, 4);

  // 5b: Damaged return must NOT increase sellable quantity; increments damaged_quantity & writes 0-delta quarantine ledger
  await processVendorSalesReturn({
    db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    sourceType: "online",
    sourceId: order1Id,
    inventoryId: branchABatchId,
    quantity: 1,
    condition: "damaged",
    reason: "Crushed blister pack",
    idempotencyKey: "g2-ret-damaged-1",
  });
  const afterDamaged = sqlite.prepare("SELECT quantity, damaged_quantity, expired_quantity, quarantine_status FROM pharmacy_inventory WHERE id = ?").get(branchABatchId);
  assert.equal(afterDamaged.quantity, 4, "Damaged return must never add to sellable stock");
  assert.equal(afterDamaged.damaged_quantity, 1);
  assert.equal(afterDamaged.expired_quantity, 0);
  assert.equal(afterDamaged.quarantine_status, "returned_quarantine");

  // 5c: Expired return increments expired_quantity cleanly with 0 sellable addition
  await processVendorSalesReturn({
    db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    sourceType: "online",
    sourceId: order1Id,
    inventoryId: branchABatchId,
    quantity: 1,
    condition: "expired",
    reason: "Expired item returned",
    idempotencyKey: "g2-ret-expired-1",
  });
  const afterExpired = sqlite.prepare("SELECT quantity, damaged_quantity, expired_quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId);
  assert.equal(afterExpired.quantity, 4);
  assert.equal(afterExpired.damaged_quantity, 1);
  assert.equal(afterExpired.expired_quantity, 1);

  // Restore quarantine_status to test manual adjustment & supplier return cleanly in Branch A
  sqlite.exec(`UPDATE pharmacy_inventory SET quarantine_status = 'available' WHERE id = ${branchABatchId}`);

  // 6. Supplier Return: branch-owned batch deduction & duplicate guard
  const supRet = await completeSupplierReturn({
    db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    purchaseOrderItemId: poItem1Id,
    quantity: 1,
    freeQuantity: 0,
    reason: "Damaged carton unit returned to supplier",
    idempotencyKey: "g2-sup-ret-1",
  });
  assert.equal(supRet.replayed, false);
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).quantity, 3);
  const supRetDup = await completeSupplierReturn({
    db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    purchaseOrderItemId: poItem1Id,
    quantity: 1,
    freeQuantity: 0,
    reason: "Damaged carton unit returned to supplier",
    idempotencyKey: "g2-sup-ret-1",
  });
  assert.equal(supRetDup.replayed, true);
  assert.equal(sqlite.prepare("SELECT quantity FROM pharmacy_inventory WHERE id = ?").get(branchABatchId).quantity, 3);

  // 7. Stock Adjustments & Cycle Counts: cross-branch guard, negative available prevention, 3-axis audit ledger
  await assert.rejects(
    () => applyInventoryAdjustment({
      db,
      vendorId: 960,
      branchId: 9602,
      actorProfileId: 960,
      inventoryId: branchABatchId,
      expectedQuantity: 3,
      quantityDelta: -1,
      reasonCode: "breakage",
      notes: "Wrong branch attempt",
      idempotencyKey: "g2-adj-cross-branch",
    }),
    /branch/i,
  );

  // Cannot reduce physical below reserved: create reservation of 2, then try -2 adjustment (leaving 1 < 2)
  sqlite.exec(`UPDATE pharmacy_inventory SET reserved_quantity = 2 WHERE id = ${branchABatchId}`);
  await assert.rejects(
    () => applyInventoryAdjustment({
      db,
      vendorId: 960,
      branchId: 9601,
      actorProfileId: 960,
      inventoryId: branchABatchId,
      expectedQuantity: 3,
      quantityDelta: -2,
      reasonCode: "breakage",
      notes: "Would violate Available = Physical - Reserved",
      idempotencyKey: "g2-adj-neg-avail",
    }),
    /reserved/i,
  );
  // Allowed -1 adjustment leaves physical=2, reserved=2, available=0
  const adjOk = await applyInventoryAdjustment({
    db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    inventoryId: branchABatchId,
    expectedQuantity: 3,
    quantityDelta: -1,
    reasonCode: "breakage",
    notes: "Single vial cracked",
    idempotencyKey: "g2-adj-ok",
  });
  assert.equal(adjOk.balanceAfter, 2);

  // Cycle count audit with 0 variance succeeds and stamps branch_id on inventory_count_sessions
  const countRes = await completeInventoryCount({
    db,
    vendorId: 960,
    branchId: 9601,
    actorProfileId: 960,
    scopeLabel: "Branch A Shelf 1",
    notes: "End-of-day audit",
    idempotencyKey: "g2-count-1",
    lines: [{ inventoryId: branchABatchId, expectedQuantity: 2, countedQuantity: 2 }],
  });
  assert.equal(countRes.duplicate, false);
  const countSession = sqlite.prepare("SELECT branch_id FROM inventory_count_sessions WHERE session_number = ?").get(countRes.sessionNumber);
  assert.equal(countSession.branch_id, 9601);

  // Final ledger reconciliation check: every ledger entry preserves exact 3-axis invariant
  const allLedgers = sqlite.prepare(`
    SELECT movement_type, physical_before, physical_after, reserved_before, reserved_after, available_before, available_after
    FROM stock_ledger WHERE inventory_id = ? ORDER BY id ASC
  `).all(branchABatchId);
  assert.ok(allLedgers.length >= 8);
  for (const entry of allLedgers) {
    assert.equal(entry.available_before, entry.physical_before - entry.reserved_before);
    assert.equal(entry.available_after, entry.physical_after - entry.reserved_after);
    assert.ok(entry.available_after >= 0, `Ledger ${entry.movement_type} recorded negative available stock`);
  }
});

test("Group 2 genuine Promise.all concurrent stock races enforce single-winner, idempotency, rollback, and 3-axis invariants", async () => {
  const sqlite = buildMigratedDb();
  const db = new D1Adapter(sqlite);
  seedGroup2Fixture(sqlite);

  const stockSnap = (invId) => ({
    ...sqlite
      .prepare("SELECT quantity, reserved_quantity, (quantity - reserved_quantity) AS available FROM pharmacy_inventory WHERE id = ?")
      .get(invId),
  });

  // Scenario A: Two simultaneous online order reservations competing for the last available unit
  sqlite.exec(`
    INSERT INTO pharmacy_inventory (
      id, vendor_id, branch_id, product_id, batch_number, expiry_date,
      purchase_price_paise, sale_price_paise, quantity, reserved_quantity, gst_percent, quarantine_status, active
    ) VALUES (
      97001, 960, 9601, 996001, 'CONC-RES-1', '2028-12-31',
      1500, 2800, 1, 0, 12, 'available', 1
    );
  `);
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  const attemptConcurrentOnlineReserve = async (orderNumber) => {
    const preflight = await db
      .prepare("SELECT id, quantity, reserved_quantity FROM pharmacy_inventory WHERE id = ?")
      .bind(97001)
      .first();
    assert.ok(preflight && preflight.quantity - preflight.reserved_quantity >= 1);
    return db.batch([
      db.prepare(`
        INSERT INTO orders (
          order_number, customer_profile_id, vendor_id, branch_id, subtotal_paise, tax_paise, total_paise,
          payment_method, delivery_method, customer_name, prescription_status, order_status, payment_status,
          inventory_status, reservation_expires_at
        ) VALUES (?, 961, 960, 9601, 2500, 300, 2800, 'online', 'pickup', 'G2 Customer', 'not_required', 'pending_payment', 'pending', 'reserved', ?)
      `).bind(orderNumber, expiresAt),
      db.prepare(`
        INSERT INTO order_items (order_id, inventory_id, product_id, product_name, batch_number, quantity, paid_quantity, free_quantity, unit_price_paise, cost_paise, line_total_paise)
        SELECT id, 97001, 996001, 'Medby G2 Paracetamol 650', 'CONC-RES-1', 1, 1, 0, 2800, 1500, 2800
        FROM orders WHERE order_number = ?
      `).bind(orderNumber),
      prepareOnlineOrderReservation(db, {
        orderNumber,
        inventoryId: 97001,
        expiresAt,
        trackPaidFree: true,
      }),
    ]);
  };

  const reserveRace = await Promise.allSettled([
    attemptConcurrentOnlineReserve("ORD-CONC-1"),
    attemptConcurrentOnlineReserve("ORD-CONC-2"),
  ]);
  assert.equal(
    reserveRace.filter((r) => r.status === "fulfilled").length,
    1,
    `Exactly one online reservation may win last unit: ${reserveRace.map((r) => (r.status === "rejected" ? String(r.reason) : "ok")).join(" | ")}`,
  );
  assert.equal(reserveRace.filter((r) => r.status === "rejected").length, 1, "Second simultaneous reservation must reject");
  assert.deepEqual(stockSnap(97001), { quantity: 1, reserved_quantity: 1, available: 0 });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS cnt FROM inventory_reservations WHERE inventory_id = 97001 AND status = 'active'").get().cnt, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE order_number IN ('ORD-CONC-1', 'ORD-CONC-2')").get().cnt, 1, "Losing reservation batch must roll back order insert");

  // Scenario D1 (simultaneous cancellation) followed by D2 (simultaneous fulfilment capture) on orders
  const winnerOrderId = sqlite.prepare("SELECT id FROM orders WHERE order_number IN ('ORD-CONC-1', 'ORD-CONC-2')").get().id;
  const cancelRace = await Promise.allSettled([
    releaseOrderReservations({ db, orderId: winnerOrderId, status: "released", reason: "Concurrent cancel 1", actorProfileId: 961 }),
    releaseOrderReservations({ db, orderId: winnerOrderId, status: "released", reason: "Concurrent cancel 2", actorProfileId: 961 }),
  ]);
  assert.equal(cancelRace.filter((r) => r.status === "fulfilled").length, 2, "Idempotent concurrent releases resolve cleanly without double release");
  assert.deepEqual(stockSnap(97001), { quantity: 1, reserved_quantity: 0, available: 1 });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS cnt FROM inventory_reservations WHERE order_id = ? AND status = 'released'").get(winnerOrderId).cnt, 1);

  // Re-reserve the 1 unit cleanly and race two simultaneous captureOnlineOrderPayment fulfilment calls
  await db.batch([
    db.prepare(`
      INSERT INTO orders (
        order_number, customer_profile_id, vendor_id, branch_id, subtotal_paise, tax_paise, total_paise,
        payment_method, delivery_method, customer_name, prescription_status, order_status, payment_status,
        inventory_status, reservation_expires_at
      ) VALUES ('ORD-CONC-CAP', 961, 960, 9601, 2500, 300, 2800, 'online', 'pickup', 'G2 Customer', 'not_required', 'pending_payment', 'pending', 'reserved', ?)
    `).bind(expiresAt),
    db.prepare(`
      INSERT INTO order_items (order_id, inventory_id, product_id, product_name, batch_number, quantity, paid_quantity, free_quantity, unit_price_paise, cost_paise, line_total_paise)
      SELECT id, 97001, 996001, 'Medby G2 Paracetamol 650', 'CONC-RES-1', 1, 1, 0, 2800, 1500, 2800
      FROM orders WHERE order_number = 'ORD-CONC-CAP'
    `),
    prepareOnlineOrderReservation(db, {
      orderNumber: "ORD-CONC-CAP",
      inventoryId: 97001,
      expiresAt,
      trackPaidFree: true,
    }),
  ]);
  const capOrderId = sqlite.prepare("SELECT id FROM orders WHERE order_number = 'ORD-CONC-CAP'").get().id;
  const captureRace = await Promise.allSettled([
    captureOnlineOrderPayment({ db, orderId: capOrderId, paymentId: "pay_conc_1", actorProfileId: 961, note: "Concurrent capture 1" }),
    captureOnlineOrderPayment({ db, orderId: capOrderId, paymentId: "pay_conc_1", actorProfileId: 961, note: "Concurrent capture 2" }),
  ]);
  assert.equal(captureRace.filter((r) => r.status === "fulfilled").length, 2, "Simultaneous identical payment capture is idempotent");
  assert.deepEqual(stockSnap(97001), { quantity: 0, reserved_quantity: 0, available: 0 }, "Stock committed exactly once");

  // Scenario B: Two simultaneous POS sales attempting to sell the last available unit
  sqlite.exec(`
    INSERT INTO pharmacy_inventory (
      id, vendor_id, branch_id, product_id, batch_number, expiry_date,
      purchase_price_paise, sale_price_paise, quantity, reserved_quantity, gst_percent, quarantine_status, active
    ) VALUES (
      97002, 960, 9602, 996002, 'CONC-POS-1', '2028-12-31',
      500, 1000, 1, 0, 12, 'available', 1
    );
  `);
  const posRace = await Promise.allSettled([
    completeOfflineSale({
      database: db,
      vendorId: 960,
      branchId: 9602,
      actorProfileId: 960,
      requestId: "conc-pos-req-1",
      body: {
        idempotencyKey: "conc-pos-key-1",
        customerName: "POS Racer 1",
        paymentMode: "cash",
        placeOfSupplyStateCode: "36",
        items: [{ productId: 996002, quantity: 1 }],
      },
    }),
    completeOfflineSale({
      database: db,
      vendorId: 960,
      branchId: 9602,
      actorProfileId: 960,
      requestId: "conc-pos-req-2",
      body: {
        idempotencyKey: "conc-pos-key-2",
        customerName: "POS Racer 2",
        paymentMode: "cash",
        placeOfSupplyStateCode: "36",
        items: [{ productId: 996002, quantity: 1 }],
      },
    }),
  ]);
  assert.equal(posRace.filter((r) => r.status === "fulfilled").length, 1, "Exactly one simultaneous POS sale wins last unit");
  assert.equal(posRace.filter((r) => r.status === "rejected").length, 1, "Losing POS sale must fail cleanly");
  assert.deepEqual(stockSnap(97002), { quantity: 0, reserved_quantity: 0, available: 0 });
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS cnt FROM stock_ledger WHERE inventory_id = 97002 AND movement_type = 'offline_sale'").get().cnt,
    1,
  );
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS cnt FROM offline_sales WHERE idempotency_key IN ('conc-pos-key-1', 'conc-pos-key-2')").get().cnt,
    1,
    "Failed POS race leaves zero offline_sales row",
  );

  // Scenario C: Two simultaneous purchase receipt posts (same idempotencyKey + competing partial over-receipt race)
  const concPo = sqlite.prepare(`
    INSERT INTO purchase_orders (
      vendor_id, branch_id, supplier_id, purchase_number, invoice_number, invoice_date,
      status, subtotal_paise, tax_paise, total_paise, created_by_profile_id
    ) VALUES (960, 9601, 960, 'PO-CONC-1', 'INV-CONC-1', '2026-12-01', 'draft', 6000, 720, 6720, 960)
  `).run();
  const concPoId = Number(concPo.lastInsertRowid);
  const concPoItem = sqlite.prepare(`
    INSERT INTO purchase_order_items (
      purchase_order_id, product_id, batch_number, expiry_date, dosage,
      quantity, free_quantity, ordered_pack_count, units_per_pack, pack_label,
      purchase_price_paise, sale_price_paise, mrp_paise, gst_percent,
      taxable_paise, tax_paise, line_total_paise
    ) VALUES (?, 996001, 'CONC-PO-BATCH', '2028-12-31', '650 mg', 4, 0, 1, 4, '4s Strip', 1500, 2800, 3500, 12, 6000, 720, 6720)
  `).run(concPoId);
  const concPoItemId = Number(concPoItem.lastInsertRowid);
  await transitionPurchaseOrder({ db, vendorId: 960, actorProfileId: 960, purchaseOrderId: concPoId, action: "approve" });

  // C1: Identical idempotencyKey racing simultaneously must receive stock at most once
  const sameKeyGrnRace = await Promise.allSettled([
    receivePurchaseOrder({
      db, vendorId: 960, actorProfileId: 960, purchaseOrderId: concPoId,
      receivedOn: "2026-12-06", idempotencyKey: "conc-grn-same-key", notes: "Race 1",
      items: [{ purchaseOrderItemId: concPoItemId, quantity: 1, freeQuantity: 0 }],
    }),
    receivePurchaseOrder({
      db, vendorId: 960, actorProfileId: 960, purchaseOrderId: concPoId,
      receivedOn: "2026-12-06", idempotencyKey: "conc-grn-same-key", notes: "Race 1",
      items: [{ purchaseOrderItemId: concPoItemId, quantity: 1, freeQuantity: 0 }],
    }),
  ]);
  const sameKeyFulfilled = sameKeyGrnRace.filter((r) => r.status === "fulfilled");
  assert.ok(sameKeyFulfilled.length >= 1, "At least one concurrent identical receipt call commits");
  const concPoInv = sqlite
    .prepare("SELECT id, quantity, reserved_quantity FROM pharmacy_inventory WHERE vendor_id = 960 AND branch_id = 9601 AND batch_number = 'CONC-PO-BATCH'")
    .get();
  assert.equal(concPoInv.quantity, 1, "Simultaneous duplicate receipt request must only add physical quantity = 1");

  // C2: Two distinct-key receipts each trying to receive 2 of the remaining 3 units simultaneously -> only 1 wins (total 3 <= 4)
  const distinctKeyGrnRace = await Promise.allSettled([
    receivePurchaseOrder({
      db, vendorId: 960, actorProfileId: 960, purchaseOrderId: concPoId,
      receivedOn: "2026-12-06", idempotencyKey: "conc-grn-distinct-1", notes: "Partial race 1",
      items: [{ purchaseOrderItemId: concPoItemId, quantity: 2, freeQuantity: 0 }],
    }),
    receivePurchaseOrder({
      db, vendorId: 960, actorProfileId: 960, purchaseOrderId: concPoId,
      receivedOn: "2026-12-06", idempotencyKey: "conc-grn-distinct-2", notes: "Partial race 2",
      items: [{ purchaseOrderItemId: concPoItemId, quantity: 2, freeQuantity: 0 }],
    }),
  ]);
  assert.equal(distinctKeyGrnRace.filter((r) => r.status === "fulfilled").length, 1, "Only one distinct 2-unit partial receipt may succeed when 3 remain");
  assert.equal(distinctKeyGrnRace.filter((r) => r.status === "rejected").length, 1, "Over-receiving concurrent partial receipt must reject cleanly");
  assert.deepEqual(stockSnap(concPoInv.id), { quantity: 3, reserved_quantity: 0, available: 3 });

  // Verify global 3-axis ledger invariant across all concurrency race batches
  const raceLedgers = sqlite.prepare(`
    SELECT movement_type, physical_before, physical_after, reserved_before, reserved_after, available_before, available_after
    FROM stock_ledger WHERE inventory_id IN (97001, 97002, ?) ORDER BY id ASC
  `).all(concPoInv.id);
  assert.ok(raceLedgers.length >= 5);
  for (const row of raceLedgers) {
    assert.equal(row.available_before, row.physical_before - row.reserved_before);
    assert.equal(row.available_after, row.physical_after - row.reserved_after);
    assert.ok(row.available_after >= 0);
  }
});
