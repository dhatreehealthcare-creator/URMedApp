import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createPgPoolDbClient } from "../db/client.ts";
import { loadAdminSalesReport } from "../lib/admin-reporting.ts";

const schema = `
  CREATE TEMP TABLE manufacturers(id bigint, name text);
  CREATE TEMP TABLE products(id bigint, name text, manufacturer text, manufacturer_id bigint);
  CREATE TEMP TABLE pharmacy_inventory(id bigint, product_id bigint);
  CREATE TEMP TABLE orders(id bigint, vendor_id bigint, order_status text);
  CREATE TEMP TABLE order_items(id bigint, order_id bigint, product_id bigint, quantity integer,
    taxable_paise bigint, cgst_paise bigint, sgst_paise bigint, igst_paise bigint, line_total_paise bigint);
  CREATE TEMP TABLE tax_invoices(id bigint, vendor_id bigint, source_type text, source_id bigint, issued_at timestamptz);
  CREATE TEMP TABLE offline_sales(id bigint, vendor_id bigint);
  CREATE TEMP TABLE offline_sale_events(id bigint, offline_sale_id bigint, event_type text, created_at timestamptz);
  CREATE TEMP TABLE offline_sale_items(id bigint, offline_sale_id bigint, product_id bigint, quantity integer,
    taxable_paise bigint, cgst_paise bigint, sgst_paise bigint, igst_paise bigint, line_total_paise bigint);
  CREATE TEMP TABLE sales_returns(id bigint, vendor_id bigint, source_type text, source_id bigint,
    return_category text, status text, created_at timestamptz);
  CREATE TEMP TABLE sales_return_items(id bigint, sales_return_id bigint, inventory_id bigint,
    quantity integer, taxable_paise bigint, tax_paise bigint, amount_paise bigint);
  CREATE TEMP TABLE payment_refunds(id bigint, order_id bigint, amount_paise bigint);
`;

const seed = `
  INSERT INTO manufacturers VALUES(1,'Test maker');
  INSERT INTO products VALUES(10,'Test medicine','Test maker',1);
  INSERT INTO pharmacy_inventory VALUES(100,10);
  INSERT INTO orders VALUES
    (1,1,'completed'),(6,1,'completed'),(4,1,'cancelled'),(7,1,'cancelled'),
    (8,1,'completed'),(20,1,'completed'),(21,1,'completed'),(22,1,'completed'),
    (23,1,'completed'),(24,1,'completed'),(25,1,'completed'),(26,1,'cancelled'),
    (30,1,'cancelled'),(31,1,'cancelled'),(32,1,'cancelled');
  INSERT INTO order_items VALUES
    (1,1,10,1,10000,600,600,0,11200),(2,6,10,1,10000,600,600,0,11200),
    (3,4,10,1,10000,600,600,0,11200),(4,7,10,1,10000,600,600,0,11200),
    (5,8,10,1,10000,600,600,0,11200),(6,20,10,1,10000,600,600,0,11200),
    (7,21,10,2,20000,1200,1200,0,22400),(8,22,10,1,10000,600,600,0,11200),
    (9,23,10,1,10000,600,600,0,11200),(10,24,10,2,20000,1200,1200,0,22400),
    (11,25,10,1,10000,600,600,0,11200),(12,26,10,1,10000,600,600,0,11200);
  INSERT INTO tax_invoices VALUES
    (1,1,'online_order',1,'2026-12-02T18:30:00Z'),
    (2,1,'online_order',6,'2026-12-03T06:00:00Z'),
    (3,1,'offline_sale',1,'2026-12-03T07:00:00Z'),
    (4,1,'online_order',8,'2026-12-02T18:29:59Z'),
    (5,1,'online_order',20,'2026-12-06T06:00:00Z'),
    (6,1,'online_order',21,'2026-12-07T06:00:00Z'),
    (7,1,'online_order',22,'2026-12-08T06:00:00Z'),
    (8,1,'online_order',23,'2026-12-09T06:00:00Z'),
    (9,1,'online_order',24,'2026-12-10T06:00:00Z'),
    (10,1,'online_order',26,'2026-12-13T06:00:00Z');
  INSERT INTO offline_sales VALUES(1,1),(2,1);
  INSERT INTO offline_sale_events VALUES
    (1,1,'completed','2026-12-03T07:00:00Z'),
    (2,2,'completed','2026-12-12T07:00:00Z');
  INSERT INTO offline_sale_items VALUES
    (1,1,10,1,10000,600,600,0,11200),
    (2,2,10,1,10000,600,600,0,11200);
  INSERT INTO sales_returns VALUES
    (1,1,'online',1,'post_delivery_return','completed','2026-12-03T08:00:00Z'),
    (2,1,'offline',1,'post_delivery_return','completed','2026-12-03T09:00:00Z'),
    (3,1,'online',4,'pre_delivery_cancel','completed','2026-12-03T10:00:00Z'),
    (4,1,'online',7,'pre_delivery_cancel','completed','2026-12-03T11:00:00Z'),
    (5,1,'online',30,'pre_delivery_cancel','completed','2026-12-05T08:00:00Z'),
    (6,1,'online',31,'pre_delivery_cancel','completed','2026-12-05T09:00:00Z'),
    (7,1,'online',21,'post_delivery_return','completed','2026-12-07T08:00:00Z'),
    (8,1,'online',22,'post_delivery_return','completed','2026-12-08T08:00:00Z'),
    (9,1,'online',24,'post_delivery_return','completed','2026-12-10T08:00:00Z'),
    (10,1,'online',24,'post_delivery_return','completed','2026-12-10T09:00:00Z'),
    (11,1,'online',25,'post_delivery_return','completed','2026-12-11T08:00:00Z'),
    (12,1,'online',26,'post_delivery_return','completed','2026-12-13T08:00:00Z'),
    (13,1,'online',32,'pre_delivery_cancel','completed','2026-12-04T08:00:00Z');
  INSERT INTO sales_return_items VALUES
    (1,1,100,1,10000,1200,11200),(2,2,100,1,10000,1200,11200),
    (3,3,100,1,10000,1200,11200),(4,4,100,1,10000,1200,11200),
    (5,5,100,1,10000,1200,11200),(6,6,100,1,10000,1200,11200),
    (7,7,100,1,10000,1200,11200),(8,8,100,1,10000,1200,11200),
    (9,9,100,1,10000,1200,11200),(10,10,100,1,10000,1200,11200),
    (11,11,100,1,10000,1200,11200),(12,12,100,1,10000,1200,11200),
    (13,13,100,1,10000,1200,11200);
  INSERT INTO payment_refunds VALUES(1,23,11200);
`;

class Statement {
  constructor(sqlite, sql) { this.sqlite = sqlite; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async all() { return { results: this.sqlite.prepare(this.sql).all(...this.values) }; }
  async first() { return this.sqlite.prepare(this.sql).get(...this.values) ?? null; }
}

function reportUrl(from, to = from, extra = "") {
  return new URL(`http://127.0.0.1/api/admin/reports/sales?dateFrom=${from}&dateTo=${to}&${extra}`);
}

function metrics(summary) {
  return Object.fromEntries([
    "transactions", "returnTransactions", "soldQuantity", "returnedQuantity",
    "grossSalesPaise", "returnedPaise", "netSalesPaise",
  ].map((key) => [key, Number(summary[key])]));
}

async function checkCases(db, t) {
  const cases = [
    ["December 3 reproduction: two uninvoiced cancellations excluded", "2026-12-03", { transactions: 3, returnTransactions: 2, soldQuantity: 3, returnedQuantity: 2, grossSalesPaise: 33600, returnedPaise: 22400, netSalesPaise: 11200 }],
    ["single pre-delivery cancellation without invoice", "2026-12-04", { transactions: 0, returnTransactions: 0, soldQuantity: 0, returnedQuantity: 0, grossSalesPaise: 0, returnedPaise: 0, netSalesPaise: 0 }],
    ["multiple pre-delivery cancellations without invoices", "2026-12-05", { transactions: 0, returnTransactions: 0, soldQuantity: 0, returnedQuantity: 0, grossSalesPaise: 0, returnedPaise: 0, netSalesPaise: 0 }],
    ["completed invoiced sale without return", "2026-12-06", { transactions: 1, returnTransactions: 0, soldQuantity: 1, returnedQuantity: 0, grossSalesPaise: 11200, returnedPaise: 0, netSalesPaise: 11200 }],
    ["invoiced sale with valid partial return", "2026-12-07", { transactions: 1, returnTransactions: 1, soldQuantity: 2, returnedQuantity: 1, grossSalesPaise: 22400, returnedPaise: 11200, netSalesPaise: 11200 }],
    ["invoiced sale with valid full return", "2026-12-08", { transactions: 1, returnTransactions: 1, soldQuantity: 1, returnedQuantity: 1, grossSalesPaise: 11200, returnedPaise: 11200, netSalesPaise: 0 }],
    ["refund without qualifying sales return", "2026-12-09", { transactions: 1, returnTransactions: 0, soldQuantity: 1, returnedQuantity: 0, grossSalesPaise: 11200, returnedPaise: 0, netSalesPaise: 11200 }],
    ["two returns do not duplicate sale aggregation", "2026-12-10", { transactions: 1, returnTransactions: 2, soldQuantity: 2, returnedQuantity: 2, grossSalesPaise: 22400, returnedPaise: 22400, netSalesPaise: 0 }],
    ["return without source invoice is excluded", "2026-12-11", { transactions: 0, returnTransactions: 0, soldQuantity: 0, returnedQuantity: 0, grossSalesPaise: 0, returnedPaise: 0, netSalesPaise: 0 }],
    ["offline completion without invoice is excluded", "2026-12-12", { transactions: 0, returnTransactions: 0, soldQuantity: 0, returnedQuantity: 0, grossSalesPaise: 0, returnedPaise: 0, netSalesPaise: 0 }],
    ["cancelled order after invoice is not a completed sale", "2026-12-13", { transactions: 0, returnTransactions: 0, soldQuantity: 0, returnedQuantity: 0, grossSalesPaise: 0, returnedPaise: 0, netSalesPaise: 0 }],
    ["one second before IST midnight stays on December 2", "2026-12-02", { transactions: 1, returnTransactions: 0, soldQuantity: 1, returnedQuantity: 0, grossSalesPaise: 11200, returnedPaise: 0, netSalesPaise: 11200 }],
  ];
  for (const [label, date, expected] of cases) {
    await t.test(label, async () => {
      const report = await loadAdminSalesReport(db, reportUrl(date));
      assert.deepEqual(metrics(report.summary), expected);
      assert.equal(report.summary.netTaxableSalesPaise, report.summary.grossTaxablePaise - report.summary.returnedTaxablePaise);
      assert.equal(report.summary.netGstPaise, report.summary.gstCollectedPaise - report.summary.gstReversedPaise);
    });
  }
  await t.test("explicit date range, channel and grouping retain the same totals", async () => {
    const combined = await loadAdminSalesReport(db, reportUrl("2026-12-02", "2026-12-03", "groupBy=medicine&vendorId=1"));
    assert.deepEqual(metrics(combined.summary), {
      transactions: 4, returnTransactions: 2, soldQuantity: 4, returnedQuantity: 2,
      grossSalesPaise: 44800, returnedPaise: 22400, netSalesPaise: 22400,
    });
    const offline = await loadAdminSalesReport(db, reportUrl("2026-12-03", "2026-12-03", "channel=offline"));
    assert.equal(offline.summary.grossSalesPaise, 11200);
    assert.equal(offline.summary.returnedPaise, 11200);
    assert.equal(offline.summary.returnTransactions, 1);
    const otherVendor = await loadAdminSalesReport(db, reportUrl("2026-12-03", "2026-12-03", "vendorId=2"));
    assert.equal(otherVendor.summary.grossSalesPaise, 0);
    assert.equal(otherVendor.summary.returnedPaise, 0);
  });
  return await loadAdminSalesReport(db, reportUrl("2026-12-03"));
}

test("D1 sales calculation covers cancellation, return, refund, and IST cases", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(schema);
  sqlite.exec(seed);
  const d1 = { prepare: (sql) => new Statement(sqlite, sql) };
  const report = await checkCases(d1, t);
  assert.equal(report.summary.netSalesPaise, 11200);
});

test("local PostgreSQL sales calculation matches the D1 scenario matrix", async (t) => {
  const rawVars = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const vars = Object.fromEntries([...rawVars.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)]
    .map((match) => [match[1], match[2].trim().replace(/^['"]|['"]$/g, "")]));
  assert.equal(vars.URMED_USE_POSTGRES, "1", "PostgreSQL must be explicitly selected for this local test");
  const connectionString = vars.DATABASE_URL;
  const target = new URL(connectionString);
  assert.ok(["127.0.0.1", "localhost"].includes(target.hostname), "PostgreSQL test must stay local");
  const db = createPgPoolDbClient(connectionString);
  t.after(() => db.close());
  await db.transaction(async (tx) => {
    // TEMP tables shadow public tables only in this connection; the shared database is not reset or changed.
    await tx.execute(schema);
    await tx.execute(seed);
    const report = await checkCases(tx, t);
    assert.equal(report.summary.netSalesPaise, 11200);
  });
});
