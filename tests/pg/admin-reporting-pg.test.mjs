import assert from "node:assert/strict";
import test from "node:test";
import { createPgPoolDbClient } from "../../db/client.ts";
import {
  loadAdminStockReport, loadAdminSalesReport, loadAdminExpenseReport, loadAdminDeliveryReport,
} from "../../lib/admin-reporting.ts";

const connectionString = process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";
const reportUrl = (query) => new URL(`https://urmed.test/api/admin/reports?dateFrom=2026-08-01&dateTo=2026-08-31&${query}`);

test("PostgreSQL reports preserve grouping, totals, IST dates, and delivery SLA fields", async (t) => {
  const db = createPgPoolDbClient(connectionString);
  t.after(() => db.close());
  await db.transaction(async (tx) => {
    // Temporary tables isolate the SQL behavior from the shared integration database.
    await tx.execute(`
      CREATE TEMP TABLE manufacturers(id bigint, name text);
      CREATE TEMP TABLE vendors(id bigint, business_name text, latitude text, longitude text);
      CREATE TEMP TABLE products(id bigint, name text, manufacturer text, manufacturer_id bigint);
      CREATE TEMP TABLE pharmacy_inventory(id bigint, vendor_id bigint, product_id bigint, expiry_date date,
        purchase_price_paise bigint, sale_price_paise bigint, quantity integer, free_quantity integer,
        reserved_quantity integer, reorder_level integer, quarantine_status text, cold_chain_status text, active boolean);
      CREATE TEMP TABLE orders(id bigint, order_number text, vendor_id bigint, order_status text, delivery_method text,
        delivery_status text, payment_method text, payment_status text, delivery_fee_paise bigint,
        total_paise bigint, created_at timestamptz, latitude text, longitude text);
      CREATE TEMP TABLE order_items(order_id bigint, product_id bigint, quantity integer, taxable_paise bigint,
        cgst_paise bigint, sgst_paise bigint, igst_paise bigint, line_total_paise bigint);
      CREATE TEMP TABLE tax_invoices(vendor_id bigint, source_type text, source_id bigint, issued_at timestamptz);
      CREATE TEMP TABLE offline_sales(id bigint, vendor_id bigint);
      CREATE TEMP TABLE offline_sale_events(offline_sale_id bigint, event_type text, created_at timestamptz);
      CREATE TEMP TABLE offline_sale_items(offline_sale_id bigint, product_id bigint, quantity integer,
        taxable_paise bigint, cgst_paise bigint, sgst_paise bigint, igst_paise bigint, line_total_paise bigint);
      CREATE TEMP TABLE sales_returns(id bigint, vendor_id bigint, source_type text, source_id bigint,
        return_category text, status text, created_at timestamptz);
      CREATE TEMP TABLE sales_return_items(sales_return_id bigint, inventory_id bigint, quantity integer,
        taxable_paise bigint, tax_paise bigint, amount_paise bigint);
      CREATE TEMP TABLE expenses(id bigint, vendor_id bigint, expense_date date, expense_head text,
        purpose text, payment_mode text, amount_paise bigint, reference_number text DEFAULT '');
      CREATE TEMP TABLE vendor_public_locations(vendor_id bigint, publication_status text, latitude text, longitude text);
      CREATE TEMP TABLE account_profiles(id bigint, name text);
      CREATE TEMP TABLE delivery_agents(id bigint, profile_id bigint);
      CREATE TEMP TABLE delivery_assignments(id bigint, order_id bigint, agent_id bigint, status text,
        assigned_at timestamptz, picked_up_at timestamptz, delivered_at timestamptz);
      CREATE TEMP TABLE delivery_events(order_id bigint, status text, created_at timestamptz);
    `);
    await tx.execute(`
      INSERT INTO manufacturers VALUES (1,'Safe Pharma');
      INSERT INTO vendors VALUES (1,'Central Pharmacy','17.4300','78.4000');
      INSERT INTO products VALUES (10,'Example Tablet','Legacy Safe',1),(11,'Second Medicine','Other Maker',NULL);
      INSERT INTO pharmacy_inventory VALUES
        (100,1,10,'2099-01-01',500,900,10,2,3,4,'available','not_applicable',TRUE),
        (101,1,11,'2099-02-01',300,500,4,0,0,2,'quality_hold','not_applicable',TRUE);
      INSERT INTO orders VALUES
        (200,'ORD-200',1,'completed','urmed','delivered','cod','paid',500,2600,'2026-08-01T20:00:00Z','17.4400','78.4100'),
        (201,'ORD-201',1,'cancelled','pharmacy','cancelled','online','failed',0,900,'2026-08-02T10:00:00Z','17.4500','78.4200');
      INSERT INTO order_items VALUES (200,10,2,2000,50,50,0,2100),(201,10,1,857,21,22,0,900);
      INSERT INTO tax_invoices VALUES (1,'online_order',200,'2026-08-01T20:00:00Z'),
        (1,'offline_sale',300,'2026-08-03T12:00:00Z');
      INSERT INTO offline_sales VALUES (300,1);
      INSERT INTO offline_sale_events VALUES (300,'completed','2026-08-03T12:00:00Z');
      INSERT INTO offline_sale_items VALUES (300,10,1,900,22,23,0,945);
      INSERT INTO sales_returns VALUES (400,1,'online',200,'post_delivery_return','completed','2026-08-04T12:00:00Z');
      INSERT INTO sales_return_items VALUES (400,100,1,1000,50,1050);
      INSERT INTO expenses VALUES (500,1,'2026-08-02','Utilities','Electricity','Bank transfer',3000),
        (501,NULL,'2026-08-03','Hosting','Platform hosting','Card',2000);
      INSERT INTO vendor_public_locations VALUES (1,'published','17.4300','78.4000');
      INSERT INTO account_profiles VALUES (1,'Assigned Rider');
      INSERT INTO delivery_agents VALUES (1,1);
      INSERT INTO delivery_assignments VALUES (1,200,1,'delivered','2026-08-01T20:10:00Z',
        '2026-08-01T20:30:00Z','2026-08-01T21:30:00Z');
    `);

    const stock = await loadAdminStockReport(tx, reportUrl("groupBy=medicine&vendorId=1"));
    assert.equal(stock.summary.total, 2);
    assert.equal(stock.summary.freeQuantity, 2);
    assert.equal(stock.rows.find((row) => row.medicineId === 10).availableQuantity, 7);
    assert.equal(stock.rows.find((row) => row.medicineId === 10).stockCostPaise, 4000);
    const quarantined = await loadAdminStockReport(tx, reportUrl("groupBy=manufacturer&stockState=quarantined"));
    assert.deepEqual(quarantined.rows.map((row) => row.manufacturerName), ["Other Maker"]);
    assert.equal((await loadAdminStockReport(tx, reportUrl("stockState=expired"))).summary.total, 0);

    const sales = await loadAdminSalesReport(tx, reportUrl("groupBy=date"));
    assert.equal(sales.summary.transactions, 2);
    assert.equal(sales.summary.returnTransactions, 1);
    assert.equal(sales.summary.netSalesPaise, 1995);
    assert.equal(sales.summary.netGstPaise, 95);
    assert.ok(sales.rows.some((row) => row.activityDate === "2026-08-02" && row.channel === "online"));
    const medicineSales = await loadAdminSalesReport(tx, reportUrl("groupBy=medicine&channel=offline"));
    assert.equal(medicineSales.rows[0].medicineName, "Example Tablet");
    assert.equal(medicineSales.rows[0].netSalesPaise, 945);

    const expense = await loadAdminExpenseReport(tx, reportUrl("groupBy=store"));
    assert.equal(expense.summary.amountPaise, 5000);
    assert.equal(expense.summary.entryCount, 2);
    assert.equal((await loadAdminExpenseReport(tx, reportUrl("groupBy=entry&scope=platform"))).rows[0].expenseId, 501);
    assert.equal((await loadAdminExpenseReport(tx, reportUrl("groupBy=head&payment=bank"))).rows[0].amountPaise, 3000);

    const delivery = await loadAdminDeliveryReport(tx, reportUrl("method=urmed&sla=met"), new Date("2026-08-05T00:00:00Z"));
    assert.equal(delivery.summary.total, 1);
    assert.equal(delivery.rows[0].orderNumber, "ORD-200");
    assert.equal(delivery.rows[0].elapsedMinutes, 90);
    assert.equal(delivery.rows[0].slaStatus, "met");
    assert.ok(delivery.rows[0].estimatedDistanceKm > 0);
    assert.equal((await loadAdminDeliveryReport(tx, reportUrl("cod=due"), new Date("2026-08-05T00:00:00Z"))).summary.total, 0);
  });
});
