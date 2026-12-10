/**
 * One pharmacy's stock, loaded into the real schema of either database, with the expected alerts worked
 * out by hand. "Today" is 10 Dec 2026, so the three-month window ends on 10 Mar 2027.
 */
import assert from "node:assert/strict";
import { nearExpiryEnd } from "../../lib/expiry-window.ts";
import { listNotificationPreferences } from "../../lib/notification-preferences.ts";
import { loadAlertSettings, saveAlertSetting } from "../../lib/vendor-alert-settings.ts";
import { generateVendorInventoryAlerts } from "../../lib/vendor-inventory-alerts.ts";
import { transitionVendorNotification } from "../../lib/vendor-notifications.ts";
import { loadExpiryBatches, loadReminders, loadStockSummary, loadZeroStock, parseStockAlertsQuery } from "../../lib/vendor-stock-alerts.ts";

export const TODAY = "2026-12-10";
const stock = (id, vendor, branch, product, expiry, quantity, reserved = 0, reorder = 0) => ({
  id, vendor_id: vendor, branch_id: branch, product_id: product, batch_number: `B-${id}`, expiry_date: expiry, quantity,
  reserved_quantity: reserved, reorder_level: reorder, free_quantity: 0, reserved_free_quantity: 0, active: true, quarantine_status: "available", cold_chain_status: "not_applicable",
});
const product = (id, name) => ({ id, legacy_id: 100 + id, name, normalized_name: name.toLowerCase(), trade_name: `${name} Trade`, manufacturer: "Maker", category_id: null, manufacturer_id: null, active: true });

export const FIXTURE = [
  ["account_profiles", [[1, "owner"], [2, "other"]].map(([id, key]) => ({ id, auth_user_id: `auth-${key}`, role: "vendor", name: key, email: `${key}@urmed.test`, phone: `900000000${id}`, email_verified: true, phone_verified: true, status: "active" }))],
  ["vendors", [[10, 1], [11, 2]].map(([id, profile]) => ({ id, profile_id: profile, business_name: `Pharmacy ${id}`, phone: `800000000${id}`, email: `p${id}@urmed.test`, registration_status: "submitted", approval_status: "approved", compliance_status: "verified" }))],
  ["vendor_licences", [10, 11].map((vendor) => ({ id: vendor, vendor_id: vendor, licence_number: `L${vendor}`, verification_status: "verified", valid_from: "2025-01-01", valid_until: "2030-01-01" }))],
  ["pharmacists", [10, 11].map((vendor) => ({ id: vendor, vendor_id: vendor, full_name: "P", registration_number: `R${vendor}`, verification_status: "verified", active: true, valid_from: "2025-01-01", valid_until: "2030-01-01" }))],
  ["vendor_branches", [[1, 10, "MAIN", "Main Branch", true], [2, 10, "B2", "Second Branch", false], [3, 11, "MAIN", "Other Main", true]].map(([id, vendor, code, name, isDefault]) => ({ id, vendor_id: vendor, branch_code: code, name, is_default: isDefault, status: "active" }))],
  ["products", [product(1, "Amoxicillin"), product(2, "Pantoprazole"), product(3, "Cetirizine"), product(4, "Metformin"), product(5, "Atorvastatin"), product(6, "Azithromycin")]],
  ["pharmacy_inventory", [
    stock(101, 10, 1, 1, "2027-02-15", 24),
    stock(102, 10, 1, 2, "2027-03-10", 36),      // exactly three months: included
    stock(103, 10, 2, 2, "2027-03-11", 50),      // one day later: not yet
    stock(104, 10, 2, 1, "2026-12-09", 5),       // expired yesterday
    stock(105, 10, 1, 1, "2026-12-10", 2),       // expires today: still near expiry
    stock(106, 10, 1, 3, "2028-01-01", 0),       // zero in Main
    stock(107, 10, 2, 4, "2028-01-01", 7, 7),    // all reserved: nothing available
    stock(108, 10, 1, 5, "2028-01-01", 3, 0, 10),// low, not zero
    stock(109, 10, 2, 3, "2028-01-01", 4),       // Cetirizine is available in the second branch
    stock(110, 10, null, 6, "2026-11-01", 9),    // no branch (= Main), only expired stock
    stock(201, 11, 3, 1, "2027-01-01", 100),
  ]],
];

const scope = (branchId = null, vendorId = 10, defaultBranchId = 1) => ({ vendorId, branchId, defaultBranchId });
const query = (text = "") => parseStockAlertsQuery(new URLSearchParams(text));
const NOW = "2026-12-10T10:00:00.000Z";

/** @param sql runs one SELECT/UPDATE and returns rows, for either database */
export async function runStockAlertsScenario(t, db, sql) {
  const notifications = (where = "1=1") => sql(`SELECT id, vendor_id, notification_type AS type, reference_id AS ref, lifecycle_status AS status, lifecycle_version AS version FROM notifications WHERE ${where} ORDER BY id`);
  const generate = (extra = {}) => generateVendorInventoryAlerts({ db, processingDate: TODAY, limit: 500, ...extra });
  const open = async (type, vendor = 10) => (await notifications(`vendor_id = ${vendor} AND notification_type = '${type}' AND lifecycle_status <> 'resolved'`)).map((row) => Number(row.ref)).sort((a, b) => a - b);

  await t.test("three calendar months, including month ends", () => {
    assert.equal(nearExpiryEnd("2026-12-10"), "2027-03-10");
    assert.equal(nearExpiryEnd("2026-11-30"), "2027-02-28");
    assert.equal(nearExpiryEnd("2027-11-30"), "2028-02-29");
    assert.equal(nearExpiryEnd("2026-01-31"), "2026-04-30");
  });

  await t.test("counts: near expiry, expired, zero stock and affected units, per branch and pharmacy", async () => {
    assert.deepEqual(await loadStockSummary(db, scope(), TODAY), { nearExpiryBatches: 3, expiredBatches: 2, zeroStockProducts: 4, affectedUnits: 76 });
    assert.deepEqual(await loadStockSummary(db, scope(1), TODAY), { nearExpiryBatches: 3, expiredBatches: 1, zeroStockProducts: 2, affectedUnits: 71 });
    assert.deepEqual(await loadStockSummary(db, scope(2), TODAY), { nearExpiryBatches: 0, expiredBatches: 1, zeroStockProducts: 2, affectedUnits: 5 });
    assert.equal((await loadStockSummary(db, scope(null, 11, 3), TODAY)).nearExpiryBatches, 1);
  });

  await t.test("batch list: boundary dates, order, expired shown separately, search and paging", async () => {
    const near = await loadExpiryBatches(db, scope(), TODAY, query());
    assert.deepEqual(near.rows.map((r) => [r.batchNumber, r.daysRemaining, r.availableQuantity, r.status]), [["B-105", 0, 2, "expiring_soon"], ["B-101", 67, 24, "expiring_soon"], ["B-102", 90, 36, "expiring_soon"]]);
    const expired = await loadExpiryBatches(db, scope(), TODAY, query("period=expired"));
    assert.deepEqual(expired.rows.map((r) => [r.batchNumber, r.branch, r.quantity, r.availableQuantity, r.status]), [["B-110", "Main Branch", 9, 0, "expired"], ["B-104", "Second Branch", 5, 0, "expired"]]);
    assert.equal((await loadExpiryBatches(db, scope(), TODAY, query("period=all"))).pagination.total, 9);
    assert.deepEqual((await loadExpiryBatches(db, scope(), TODAY, query("q=panto"))).rows.map((r) => r.batchNumber), ["B-102"]);
    assert.deepEqual((await loadExpiryBatches(db, scope(), TODAY, query("batch=b-101"))).rows.map((r) => r.batchNumber), ["B-101"]);
    assert.equal((await loadExpiryBatches(db, scope(), TODAY, query("batch=%25"))).pagination.total, 0, "% is searched literally");
    const second = await loadExpiryBatches(db, scope(), TODAY, query("period=all&pageSize=5&page=2"));
    assert.deepEqual([second.rows.length, second.pagination.totalPages], [4, 2]);
    assert.ok(!(await loadExpiryBatches(db, scope(), TODAY, query("period=all"))).rows.some((r) => r.batchNumber === "B-201"), "another pharmacy's batch");
    assert.throws(() => query("period=soon"), /valid expiry period/);
  });

  await t.test("zero stock: reserved and expired stock do not count, low stock is not zero", async () => {
    const all = await loadZeroStock(db, scope(), TODAY, query());
    assert.deepEqual(all.rows.map((r) => [r.name, r.branch]), [["Amoxicillin", "Second Branch"], ["Azithromycin", "Main Branch"], ["Cetirizine", "Main Branch"], ["Metformin", "Second Branch"]]);
    assert.ok(!all.rows.some((r) => r.name === "Atorvastatin"), "low stock");
    assert.equal(all.rows[0].lastStockAt, null, "no movement is invented");
    assert.equal(all.rows[0].code, "101");
    assert.deepEqual((await loadZeroStock(db, scope(2), TODAY, query("q=metf"))).rows.map((r) => r.name), ["Metformin"]);
  });

  await t.test("the generator alerts once per condition, for one pharmacy when asked", async () => {
    const first = await generate({ vendorId: 10 });
    assert.deepEqual(first.generated, { nearExpiry: 3, stock: 3, total: 6 });
    assert.deepEqual(await open("inventory_near_expiry"), [101, 102, 105]);
    assert.deepEqual(await open("inventory_zero_stock"), [4, 6]);
    assert.deepEqual(await open("inventory_low_stock"), [5]);
    assert.equal((await notifications("vendor_id = 11")).length, 0);
    assert.equal((await generate({ vendorId: 10 })).generated.total, 0, "no duplicates");
    assert.equal((await generate()).generated.nearExpiry, 1, "the scheduled run covers everyone");
  });

  await t.test("reminders disappear when acknowledged or snoozed, and snooze ends", async () => {
    const before = await loadReminders(db, scope(), TODAY, NOW);
    assert.equal(before.nearExpiry.length, 3);
    assert.equal(before.zeroStock.length, 2);
    const [first, second] = before.nearExpiry;
    await transitionVendorNotification({ db, vendorId: 10, actorProfileId: 1, notificationId: first.id, expectedVersion: first.version, action: "acknowledge", now: NOW });
    await transitionVendorNotification({ db, vendorId: 10, actorProfileId: 1, notificationId: second.id, expectedVersion: second.version, action: "snooze", snoozedUntil: "2026-12-12T00:00:00.000Z", now: NOW });
    assert.equal((await loadReminders(db, scope(), TODAY, NOW)).nearExpiry.length, 1);
    assert.equal((await loadReminders(db, scope(), TODAY, "2026-12-13T00:00:00.000Z")).nearExpiry.length, 2, "snooze over");
    assert.equal((await loadReminders(db, scope(2), TODAY, NOW)).nearExpiry.length, 0, "other branch");
    await assert.rejects(transitionVendorNotification({ db, vendorId: 11, actorProfileId: 2, notificationId: first.id, expectedVersion: 1, action: "acknowledge", now: NOW }), /not found/i);
  });

  await t.test("restocking closes the zero-stock alert, and running out again raises a new one", async () => {
    await sql("UPDATE pharmacy_inventory SET reserved_quantity = 0 WHERE id = 107");
    assert.equal((await loadReminders(db, scope(), TODAY, NOW)).zeroStock.length, 1, "no longer out of stock, so no popup");
    assert.equal((await generate({ vendorId: 10 })).resolved, 1);
    assert.deepEqual(await open("inventory_zero_stock"), [6]);
    await sql("UPDATE pharmacy_inventory SET reserved_quantity = 7 WHERE id = 107");
    assert.equal((await generate({ vendorId: 10 })).generated.stock, 1);
    assert.deepEqual(await open("inventory_zero_stock"), [4, 6]);
    assert.equal((await notifications("reference_id = 4 AND notification_type = 'inventory_zero_stock'")).length, 2, "history kept");
  });

  await t.test("low stock that runs out becomes a zero-stock alert", async () => {
    await sql("UPDATE pharmacy_inventory SET quantity = 0 WHERE id = 108");
    const result = await generate({ vendorId: 10 });
    assert.deepEqual([result.resolved, result.generated.stock], [1, 1]);
    assert.deepEqual(await open("inventory_zero_stock"), [4, 5, 6]);
    assert.deepEqual(await open("inventory_low_stock"), []);
  });

  await t.test("reminder switches persist, stop only new alerts of that kind, and delete nothing", async () => {
    assert.deepEqual(await loadAlertSettings(db, 10), { nearExpiry: true, zeroStock: true });
    const set = (setting, enabled) => saveAlertSetting(db, { vendorId: 10, actorProfileId: 1, setting, enabled });
    assert.deepEqual(await set("nearExpiry", false), { nearExpiry: false, zeroStock: true });
    assert.deepEqual(await set("zeroStock", false), { nearExpiry: false, zeroStock: false });
    assert.deepEqual(await loadAlertSettings(db, 11), { nearExpiry: true, zeroStock: true }, "other pharmacy unchanged");
    const before = (await notifications()).length;
    await sql("UPDATE pharmacy_inventory SET expiry_date = '2027-01-20' WHERE id = 103");
    await sql("UPDATE pharmacy_inventory SET quantity = 0 WHERE id = 109");
    await sql("UPDATE pharmacy_inventory SET quantity = 0 WHERE id = 106");
    assert.equal((await generate({ vendorId: 10 })).generated.total, 0);
    assert.equal((await notifications()).length, before);
    assert.deepEqual(await set("nearExpiry", true), { nearExpiry: true, zeroStock: false });
    await set("nearExpiry", true);
    assert.equal((await generate({ vendorId: 10 })).generated.nearExpiry, 1);
    await set("zeroStock", true);
    assert.equal((await generate({ vendorId: 10 })).generated.stock, 1, "Cetirizine, now empty everywhere");
    const rows = await sql("SELECT COUNT(*) AS c FROM notification_preferences WHERE profile_id = 1 AND category LIKE 'inventory_%'");
    assert.equal(Number(rows[0].c), 2, "one row per switch");
    assert.deepEqual((await listNotificationPreferences(db, 1)).map((p) => p.category), ["transactional", "safety", "reminder", "marketing"], "account preference screens are unaffected");
    const audit = await sql("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'inventory_alert_setting.updated'");
    assert.equal(Number(audit[0].c), 5);
  });
}
