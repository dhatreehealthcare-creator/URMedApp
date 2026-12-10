import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildPurchaseWhere, parsePurchaseListQuery, purchaseFrom, purchaseStatusSql } from "../lib/vendor-purchases-list.ts";

const parse = (qs) => parsePurchaseListQuery(new URLSearchParams(qs));

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY, business_name TEXT);
    CREATE TABLE vendor_branches (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY, vendor_id INTEGER, supplier_id INTEGER, branch_id INTEGER, purchase_number TEXT, invoice_number TEXT, invoice_date TEXT, status TEXT, intake_stage TEXT NOT NULL DEFAULT 'draft');
    INSERT INTO suppliers VALUES (1, 'MedPlus Distributors'), (2, 'Other Supplier');
    INSERT INTO purchase_orders (id, vendor_id, supplier_id, branch_id, purchase_number, invoice_number, invoice_date, status) VALUES
      (1, 7, 1, NULL, 'PO-0001', 'INV-100', '2026-12-01', 'draft'),
      (2, 7, 1, NULL, 'PO-0002', 'INV_200', '2026-12-05', 'posted'),
      (3, 7, 2, NULL, 'PO-0003', 'INV-300', '2026-12-08', 'partially_received'),
      (4, 8, 1, NULL, 'PO-0004', 'INV-400', '2026-12-08', 'draft');
  `);
  return db;
}
const ids = (db, qs, vendor = 7) => {
  const { where, params } = buildPurchaseWhere(false, vendor, null, parse(qs), true);
  return db.prepare(`SELECT po.id ${purchaseFrom} WHERE ${where} ORDER BY po.id`).all(...params).map((row) => row.id);
};

test("the listing SQL runs on SQLite and is scoped to the vendor", () => {
  const db = database();
  assert.deepEqual(ids(db, ""), [1, 2, 3]);
  assert.deepEqual(ids(db, "", 8), [4]);
});

test("search matches PO number, invoice number and supplier; wildcards are literal", () => {
  const db = database();
  assert.deepEqual(ids(db, "q=PO-0003"), [3]);
  assert.deepEqual(ids(db, "q=medplus"), [1, 2]);
  assert.deepEqual(ids(db, "q=INV_200"), [2]);
  assert.deepEqual(ids(db, "q=%25"), []);
});

test("status and date filters combine; legacy posted counts as received", () => {
  const db = database();
  assert.deepEqual(ids(db, "status=received"), [2]);
  assert.deepEqual(ids(db, "status=partially_received&from=2026-12-06&to=2026-12-31"), [3]);
  assert.deepEqual(ids(db, "from=2026-12-02&to=2026-12-05"), [2]);
  const row = db.prepare(`SELECT ${purchaseStatusSql} AS status FROM purchase_orders po WHERE po.id = 2`).get();
  assert.equal(row.status, "received");
});

test("a draft sent for approval is listed as submitted, not as a draft", () => {
  const db = database();
  db.exec("UPDATE purchase_orders SET intake_stage = 'submitted' WHERE id = 1");
  assert.deepEqual(ids(db, "status=submitted"), [1]);
  assert.deepEqual(ids(db, "status=draft"), []);
  assert.deepEqual(ids(db, ""), [1, 2, 3]);
});

test("query parsing is bounded and postgres placeholders are sequential", () => {
  const q = parse("status=hacked&page=-1&pageSize=900&from=2026-13-40");
  assert.deepEqual([q.status, q.page, q.pageSize, q.from], ["all", 1, 50, ""]);
  const { where, params } = buildPurchaseWhere(true, 7, 3, parse("q=a&from=2026-12-01&to=2026-12-02&status=draft"), true);
  const numbers = [...new Set([...where.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  assert.deepEqual(numbers, Array.from({ length: params.length }, (_, i) => i + 1));
});
