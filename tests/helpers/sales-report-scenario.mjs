/**
 * One sales history, loaded into the real schema of either database, with the figures worked out by hand.
 * Triggers are switched off by the caller: the rows describe finished history, not new transactions.
 *
 * Period under test: 4–10 Dec 2026 (IST). Previous period: 27 Nov – 3 Dec.
 */
import assert from "node:assert/strict";
import { loadAdminSalesReport } from "../../lib/admin-reporting.ts";
import { offlineTables, onlineTables, overviewTables, salesCsv, salesPdf } from "../../lib/vendor-sales-export.ts";
import { loadOfflineSales, loadOnlineSales, loadSalesOverview, parseSalesListQuery, parseSalesPeriod } from "../../lib/vendor-sales-report.ts";

const sale = (id, vendor, branch, number, customer, phone, profile, payment, total) => ({
  id, vendor_id: vendor, branch_id: branch, sale_number: number, customer_name: customer, customer_phone: phone, customer_profile_id: profile,
  payment_mode: payment, gross_paise: total, discount_paise: 0, subtotal_paise: total, tax_paise: 0, cgst_paise: 0, sgst_paise: 0, igst_paise: 0,
  total_paise: total, idempotency_key: `key-${id}`, request_fingerprint: "a".repeat(64), place_of_supply_state_code: "36", created_by_profile_id: 1,
});
const saleItem = (id, saleId, product, quantity, line) => ({ id, offline_sale_id: saleId, inventory_id: product, product_id: product, quantity, paid_quantity: quantity, free_quantity: 0, line_total_paise: line, unit_price_paise: Math.round(line / quantity), taxable_paise: line, gst_percent: 0 });
const order = (id, number, status, payment, total, branch, customer, profile, createdAt) => ({
  id, vendor_id: 10, branch_id: branch, order_number: number, order_type: "online", order_status: status, payment_status: payment, total_paise: total,
  subtotal_paise: total, customer_name: customer, customer_profile_id: profile, created_at: createdAt, payment_method: "online",
});

export const FIXTURE = [
  ["categories", [{ id: 1, name: "Tablets" }]],
  ["manufacturers", [{ id: 1, name: "Cipla", normalized_name: "cipla" }]],
  ["products", [
    { id: 1, legacy_id: 101, name: "Amoxicillin 500mg", normalized_name: "amoxicillin 500mg", trade_name: "Amoxil", category_id: 1, manufacturer_id: 1 },
    { id: 2, legacy_id: 102, name: "Cough Syrup", normalized_name: "cough syrup", trade_name: "Coughex", category_id: null, manufacturer_id: null, manufacturer: "Local Labs" },
  ]],
  ["pharmacy_inventory", [{ id: 1, vendor_id: 10, product_id: 1, batch_number: "B1" }, { id: 2, vendor_id: 10, product_id: 2, batch_number: "B2" }]],
  ["offline_sales", [
    sale(1, 10, 1, "POS-1", "Rahul Kumar", "9000000001", null, "cash", 2500),
    sale(2, 10, 2, "POS-2", "Priya_Reddy", "", 5, "upi", 3000),
    sale(3, 10, 1, "POS-3", "Earlier Buyer", "", null, "cash", 1000),
    sale(4, 11, 3, "POS-OTHER", "Other Pharmacy Buyer", "9999999999", null, "cash", 900000),
    sale(5, 10, 1, "POS-NO-INVOICE", "Unfinished", "", null, "cash", 7777),
  ]],
  ["offline_sale_items", [saleItem(1, 1, 1, 2, 2000), saleItem(2, 1, 2, 1, 500), saleItem(3, 2, 1, 3, 3000), saleItem(4, 3, 1, 1, 1000), saleItem(5, 4, 1, 9, 900000), saleItem(6, 5, 1, 1, 7777)]],
  ["offline_sale_events", [
    { id: 1, offline_sale_id: 1, vendor_id: 10, event_type: "completed", created_at: "2026-12-10 04:29:23+00:00" },
    // 19:00 UTC on the 9th is 00:30 on the 10th in India.
    { id: 2, offline_sale_id: 2, vendor_id: 10, event_type: "completed", created_at: "2026-12-09 19:00:00+00:00" },
    { id: 3, offline_sale_id: 3, vendor_id: 10, event_type: "completed", created_at: "2026-12-01 06:00:00+00:00" },
    { id: 4, offline_sale_id: 4, vendor_id: 11, event_type: "completed", created_at: "2026-12-09 06:00:00+00:00" },
    { id: 5, offline_sale_id: 5, vendor_id: 10, event_type: "completed", created_at: "2026-12-09 06:00:00+00:00" },
  ]],
  ["orders", [
    order(1, "ORD-DONE", "completed", "paid", 2300, null, "Priya_Reddy", 5, "2026-12-07 08:00:00+00:00"),
    order(2, "ORD-DELIVERED-NOT-CLOSED", "delivered", "paid", 999, null, "Anil", 6, "2026-12-08 08:00:00+00:00"),
    order(3, "ORD-CANCELLED", "cancelled", "refunded", 888, null, "Suresh", 7, "2026-12-08 09:00:00+00:00"),
    order(4, "ORD-PENDING", "placed", "pending", 777, null, "Meena", 8, "2026-12-09 09:00:00+00:00"),
  ]],
  ["order_items", [
    { id: 1, order_id: 1, inventory_id: 2, product_id: 2, quantity: 4, paid_quantity: 4, free_quantity: 0, line_total_paise: 2000 },
    { id: 2, order_id: 2, inventory_id: 2, product_id: 2, quantity: 1, paid_quantity: 1, free_quantity: 0, line_total_paise: 999 },
    { id: 3, order_id: 3, inventory_id: 2, product_id: 2, quantity: 1, paid_quantity: 1, free_quantity: 0, line_total_paise: 888 },
    { id: 4, order_id: 4, inventory_id: 2, product_id: 2, quantity: 1, paid_quantity: 1, free_quantity: 0, line_total_paise: 777 },
  ]],
  ["tax_invoices", [
    ...[[1, "offline_sale", 1, 10], [2, "offline_sale", 2, 10], [3, "offline_sale", 3, 10], [4, "offline_sale", 4, 11]].map(([id, type, source, vendor]) => ({ id, source_type: type, source_id: source, vendor_id: vendor, invoice_number: `INV-${id}`, issued_at: "2026-12-09 06:00:00+00:00" })),
    { id: 5, source_type: "online_order", source_id: 1, vendor_id: 10, invoice_number: "INV-5", issued_at: "2026-12-08 10:00:00+00:00" },
  ]],
  ["sales_returns", [{ id: 1, vendor_id: 10, source_type: "offline", source_id: 1, return_number: "RET-1", status: "completed", return_category: "post_delivery_return", created_at: "2026-12-10 06:00:00+00:00", idempotency_key: "ret-1" }]],
  ["sales_return_items", [{ id: 1, sales_return_id: 1, inventory_id: 1, quantity: 1, paid_quantity: 1, free_quantity: 0, amount_paise: 1000 }]],
];

const params = (text = "") => new URLSearchParams(text);
const period = parseSalesPeriod(params("from=2026-12-04&to=2026-12-10"), "2026-12-10");
const everywhere = { vendorId: 10, branchId: null, defaultBranchId: 1 };

export async function runSalesScenario(t, db) {
  await t.test("overview totals, comparison, customers and returns", async () => {
    const data = await loadSalesOverview(db, everywhere, period);
    assert.deepEqual(data.totals, { totalPaise: 6500, offlinePaise: 4500, onlinePaise: 2000, grossPaise: 7500, returnedPaise: 1000, orders: 3, items: 9, customers: 2 });
    assert.equal(data.change.totalPaise, 550);
    assert.equal(data.change.offlinePaise, 350);
    assert.equal(data.change.onlinePaise, null, "no earlier online sales to compare with");
  });

  await t.test("trend, categories, top medicines and recent sales", async () => {
    const data = await loadSalesOverview(db, everywhere, period);
    assert.equal(data.trend.interval, "day");
    assert.equal(data.trend.points.length, 7);
    assert.deepEqual(data.trend.points.filter((p) => p.offlinePaise || p.onlinePaise).map((p) => [p.from, p.offlinePaise, p.onlinePaise]), [["2026-12-08", 0, 2000], ["2026-12-10", 4500, 0]]);
    assert.deepEqual(data.categories, [{ name: "Tablets", amountPaise: 4000, percent: 61.5 }, { name: "Uncategorised", amountPaise: 2500, percent: 38.5 }]);
    assert.deepEqual(data.topMedicines.map((m) => [m.name, m.manufacturer, m.quantity, m.amountPaise]), [["Cough Syrup", "Local Labs", 5, 2500], ["Amoxicillin 500mg", "Cipla", 4, 4000]]);
    assert.deepEqual(data.recent.map((s) => [s.channel, s.number, s.totalPaise]), [["offline", "POS-1", 2500], ["offline", "POS-2", 3000], ["online", "ORD-DONE", 2300]]);
  });

  await t.test("reconciles with the existing admin sales report", async () => {
    const admin = await loadAdminSalesReport(db, new URL("https://x.test/?vendorId=10&dateFrom=2026-12-04&dateTo=2026-12-10"));
    const data = await loadSalesOverview(db, everywhere, period);
    assert.equal(Number(admin.summary.netSalesPaise), data.totals.totalPaise);
    assert.equal(Number(admin.summary.returnedPaise), data.totals.returnedPaise);
    assert.equal(Number(admin.summary.transactions), data.totals.orders);
  });

  await t.test("branches do not overlap and add up to all branches", async () => {
    const first = (await loadSalesOverview(db, { ...everywhere, branchId: 1 }, period)).totals;
    const second = (await loadSalesOverview(db, { ...everywhere, branchId: 2 }, period)).totals;
    assert.deepEqual([first.offlinePaise, first.onlinePaise], [1500, 2000]);
    assert.deepEqual([second.offlinePaise, second.onlinePaise], [3000, 0]);
    assert.equal(first.totalPaise + second.totalPaise, 6500);
  });

  await t.test("another pharmacy only ever sees its own sales", async () => {
    const other = await loadSalesOverview(db, { vendorId: 11, branchId: null, defaultBranchId: 3 }, period);
    assert.equal(other.totals.totalPaise, 900000);
    assert.deepEqual(other.recent.map((s) => s.number), ["POS-OTHER"]);
    const mine = await loadOfflineSales(db, everywhere, period, parseSalesListQuery(params(), "offline"));
    assert.ok(!mine.rows.some((row) => row.number === "POS-OTHER"));
  });

  await t.test("an empty period is all zeros with nothing to compare", async () => {
    const data = await loadSalesOverview(db, everywhere, parseSalesPeriod(params("from=2025-01-01&to=2025-01-07"), "2026-12-10"));
    assert.equal(data.totals.totalPaise, 0);
    assert.equal(data.change.totalPaise, null);
    assert.deepEqual([data.categories, data.topMedicines, data.recent], [[], [], []]);
  });

  await t.test("offline report: totals, search, filters and pagination", async () => {
    const load = (text) => loadOfflineSales(db, everywhere, period, parseSalesListQuery(params(text), "offline"));
    const everything = await load("");
    assert.deepEqual(everything.rows.map((r) => [r.number, r.status, r.items, r.quantity]), [["POS-1", "partially_returned", 2, 3], ["POS-2", "completed", 1, 3]]);
    assert.deepEqual([everything.summary.count, everything.summary.totalPaise, everything.summary.returnedPaise], [2, 5500, 1000]);
    assert.deepEqual((await load("q=rahul")).rows.map((r) => r.number), ["POS-1"]);
    assert.deepEqual((await load("q=pos-2")).rows.map((r) => r.number), ["POS-2"]);
    assert.deepEqual((await load("q=r_y")).rows.map((r) => r.number), [], "_ is searched literally");
    assert.deepEqual((await load("q=priya_")).rows.map((r) => r.number), ["POS-2"]);
    assert.deepEqual((await load("payment=upi")).rows.map((r) => r.number), ["POS-2"]);
    assert.deepEqual((await load("status=completed")).rows.map((r) => r.number), ["POS-2"]);
    assert.equal((await load("status=returned")).summary.count, 0);
    const paged = await load("pageSize=5&page=2");
    assert.deepEqual([paged.rows.length, paged.pagination.total], [0, 2]);
    const branch = await loadOfflineSales(db, { ...everywhere, branchId: 2 }, period, parseSalesListQuery(params(), "offline"));
    assert.deepEqual(branch.rows.map((r) => r.number), ["POS-2"]);
  });

  await t.test("online report: every order listed, only completed ones counted as sales", async () => {
    const load = (text) => loadOnlineSales(db, everywhere, period, parseSalesListQuery(params(text), "online"));
    const everything = await load("");
    assert.deepEqual(everything.rows.map((r) => r.number), ["ORD-PENDING", "ORD-CANCELLED", "ORD-DELIVERED-NOT-CLOSED", "ORD-DONE"]);
    assert.deepEqual(everything.summary, { count: 4, totalPaise: 4964, completedCount: 1, completedPaise: 2300, cancelledCount: 1 });
    assert.deepEqual((await load("status=cancelled")).rows.map((r) => r.number), ["ORD-CANCELLED"]);
    assert.deepEqual((await load("payment=pending")).rows.map((r) => r.number), ["ORD-PENDING"]);
    assert.deepEqual((await load("q=anil")).rows.map((r) => r.number), ["ORD-DELIVERED-NOT-CLOSED"]);
    assert.deepEqual((await load("q=ord-done")).rows.map((r) => r.number), ["ORD-DONE"]);
    assert.equal((await loadOnlineSales(db, { ...everywhere, branchId: 2 }, period, parseSalesListQuery(params(), "online"))).summary.count, 0);
  });

  await t.test("exports carry the same figures as the screen, as CSV and PDF", async () => {
    const [overview, offline, online] = await Promise.all([
      loadSalesOverview(db, everywhere, period),
      loadOfflineSales(db, everywhere, period, parseSalesListQuery(params(), "offline"), true),
      loadOnlineSales(db, everywhere, period, parseSalesListQuery(params(), "online"), true),
    ]);
    for (const [title, tables, expected] of [["Overview", overviewTables(overview), "Total sales (INR),65.00"], ["Offline", offlineTables(offline), "2,55.00,0.00,0.00,55.00,10.00"], ["Online", onlineTables(online), "4,49.64,1,23.00,1"]]) {
      const doc = { title, meta: [["Period", "2026-12-04 to 2026-12-10"], ["Branch", "All branches"]], tables };
      const csv = salesCsv(doc);
      assert.ok(csv.includes(expected), `${title} CSV: ${csv}`);
      assert.ok(csv.includes("All branches"));
      const pdf = await salesPdf(doc);
      assert.equal(Buffer.from(pdf.slice(0, 5)).toString(), "%PDF-");
    }
  });
}
