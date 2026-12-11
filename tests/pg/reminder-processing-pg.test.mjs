import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createPgPool,
  createPgPoolDbClient,
  withDomainDb,
} from "../../db/index.ts";
import {
  getDueReminderCounts,
  processDueReminders,
} from "../../lib/reminder-processing.ts";
import { processTransactionalEmailOutbox } from "../../lib/transactional-email-outbox.ts";
import { sha256Hex } from "../../lib/signatures.ts";

const ADMIN_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

function withDbName(connectionString, dbName) {
  const url = new URL(connectionString);
  url.pathname = `/${dbName}`;
  return url.toString();
}

function exportDrizzleSchemaSql() {
  return execFileSync(
    process.execPath,
    ["node_modules/drizzle-kit/bin.cjs", "export", "--config", "drizzle.config.ts"],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    },
  );
}

async function computeExpectedAuditHash(row) {
  return sha256Hex(
    JSON.stringify({
      vendorId: row.vendor_id,
      actorProfileId: row.actor_profile_id,
      action: row.action,
      entityType: row.entity_type,
      entityId: String(row.entity_id),
      beforeJson: row.before_json,
      afterJson: row.after_json,
      reason: row.reason,
      requestId: row.request_id,
      previousHash: row.previous_event_hash,
      createdAt: row.created_at,
    }),
  );
}

test("PG-IMPL-07 Reminder Processing End-to-End on PostgreSQL 16", async (t) => {
  const isolatedDbName = "urmed_test_reminders";
  const adminPool = createPgPool(ADMIN_DATABASE_URL, 2);
  await adminPool.query(`DROP DATABASE IF EXISTS ${isolatedDbName} WITH (FORCE)`);
  await adminPool.query(`CREATE DATABASE ${isolatedDbName}`);

  const remindersDbUrl = withDbName(ADMIN_DATABASE_URL, isolatedDbName);
  const pool = createPgPool(remindersDbUrl, 8);
  // Dropping the test database at the end closes idle connections; that is not a failure of the test.
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });

  t.after(async () => {
    await db.close();
    await adminPool.query(`DROP DATABASE IF EXISTS ${isolatedDbName} WITH (FORCE)`).catch(() => {});
    await adminPool.end();
  });

  const baseSchemaSql = exportDrizzleSchemaSql();
  const extSql = readFileSync("db/pg/0001_extensions_and_constraints.sql", "utf8");
  const trigSql = readFileSync("db/pg/0002_triggers.sql", "utf8");
  await pool.query(baseSchemaSql);
  await pool.query(extSql);
  await pool.query(trigSql);

  // Seed FK prerequisites (profiles, vendor, catalog, orders, order_items, consents, prefs, reminders)
  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, email, name, role, status, email_verified) VALUES
      (1, 'rem-auth-1', 'active@example.test', 'Active User', 'customer', 'active', TRUE),
      (2, 'rem-auth-2', 'revoked@example.test', 'Revoked User', 'customer', 'active', TRUE),
      (3, 'rem-auth-3', 'inactive@example.test', 'Inactive User', 'customer', 'inactive', TRUE),
      (4, 'rem-auth-4', 'email-only@example.test', 'NY Email Only User', 'customer', 'active', TRUE),
      (5, 'rem-auth-5', 'vendor@example.test', 'Vendor Owner', 'vendor', 'active', TRUE),
      (6, 'rem-auth-6', 'race@example.test', 'Race User', 'customer', 'active', TRUE);

    INSERT INTO vendors (id, profile_id, business_name, owner_name, phone, address, licence_number, gst_number)
    VALUES (20, 5, 'Care Pharmacy', 'Vendor Owner', '9999900020', 'Hyderabad', 'LIC-20', '36AAACT1234F1Z5');

    INSERT INTO dosage_forms (id, code, slug, name, status, sort_order)
    VALUES (1, 'TAB', 'tablet', 'Tablet', 'active', 1);

    INSERT INTO products (id, legacy_id, name, normalized_name, manufacturer, dosage_form_id, strength_value, strength_unit, pack_size_value, pack_size_unit, drug_schedule, gst_percent, governance_status, active)
    VALUES (1, 100001, 'Dolo 650', 'dolo 650', 'Acme Labs', 1, '650', 'mg', '15', 'tablet', 'OTC', 12, 'approved', TRUE);

    INSERT INTO pharmacy_inventory (id, vendor_id, product_id, batch_number, expiry_date, sale_price_paise, quantity, quarantine_status, active)
    VALUES (1, 20, 1, 'B1', '2028-12-31', 500, 50, 'available', TRUE);

    INSERT INTO orders (id, order_number, vendor_id, customer_profile_id, customer_name, customer_phone, delivery_address, delivery_method, payment_method, payment_status, order_status, delivery_status, inventory_status, subtotal_paise, tax_paise, delivery_fee_paise, total_paise, place_of_supply_state_code)
    VALUES (100, 'ORD-REM-100', 20, 1, 'Active User', '9999900001', 'Hyd', 'pickup', 'cod', 'paid', 'completed', 'delivered', 'committed', 1000, 0, 0, 1000, '36');

    INSERT INTO order_items (id, order_id, inventory_id, product_id, product_name, batch_number, quantity, unit_price_paise, line_total_paise)
    VALUES
      (101, 100, 1, 1, 'Dolo 650', 'B1', 1, 500, 500),
      (102, 100, 1, 1, 'Dolo 650', 'B1', 1, 500, 500),
      (103, 100, 1, 1, 'Dolo 650', 'B1', 1, 500, 500),
      (104, 100, 1, 1, 'Dolo 650', 'B1', 1, 500, 500);

    INSERT INTO data_consents (id, profile_id, purpose, policy_version, consent_status) VALUES
      (1, 1, 'health_reminders', 'URMED-DPDP-2026.1', 'granted'),
      (2, 2, 'health_reminders', 'URMED-DPDP-2026.1', 'granted'),
      (3, 2, 'health_reminders', 'URMED-DPDP-2026.1', 'revoked'),
      (4, 3, 'health_reminders', 'URMED-DPDP-2026.1', 'granted'),
      (5, 4, 'health_reminders', 'URMED-DPDP-2026.1', 'granted'),
      (6, 6, 'health_reminders', 'URMED-DPDP-2026.1', 'granted');

    INSERT INTO notification_preferences (profile_id, category, in_app_enabled, email_enabled, sms_enabled, time_zone, version) VALUES
      (1, 'reminder', TRUE, TRUE, FALSE, 'Asia/Kolkata', 0),
      (2, 'reminder', TRUE, TRUE, FALSE, 'Asia/Kolkata', 0),
      (3, 'reminder', TRUE, TRUE, FALSE, 'Asia/Kolkata', 0),
      (4, 'reminder', FALSE, TRUE, FALSE, 'America/New_York', 0),
      (6, 'reminder', TRUE, TRUE, FALSE, 'Asia/Kolkata', 0);

    INSERT INTO refill_reminders (id, customer_profile_id, source_order_id, source_order_item_id, vendor_id, product_id, medicine_name, due_date, reminder_lead_days, status, snoozed_until) VALUES
      (10, 1, 100, 101, 20, 1, 'Refill medicine', '2026-08-15', 3, 'active', NULL),
      (11, 2, 100, 102, 20, 1, 'No consent refill', '2026-08-15', 3, 'active', NULL),
      (12, 3, 100, 103, 20, 1, 'Inactive refill', '2026-08-15', 3, 'active', NULL),
      (13, 1, 100, 104, 20, 1, 'Future snoozed refill', '2026-08-15', 3, 'snoozed', '2026-08-25');

    INSERT INTO pill_reminders (id, customer_profile_id, product_id, medicine_name, dosage_instructions, reminder_time, start_date, end_date, recurrence_rule, active) VALUES
      (20, 1, 1, 'Morning tablet', 'After breakfast', '08:30', '2026-08-01', NULL, 'daily', TRUE),
      (21, 1, 1, 'Future tablet', 'After lunch', '10:30', '2026-08-01', NULL, 'daily', TRUE),
      (22, 2, 1, 'No consent tablet', '', '08:00', '2026-08-01', NULL, 'daily', TRUE),
      (23, 3, 1, 'Inactive tablet', '', '08:00', '2026-08-01', NULL, 'daily', TRUE),
      (24, 4, 1, 'New York tablet', '', '00:30', '2026-08-01', NULL, 'daily', TRUE),
      (25, 1, 1, 'Ended tablet', '', '08:00', '2026-08-01', '2026-08-10', 'daily', TRUE);
  `);

  const scheduledAt = "2026-08-13T04:35:00.000Z"; // 10:05 IST and 00:35 EDT (America/New_York)

  await t.test("selection, consent/status filtering, scheduling, outbox queueing, and idempotent retries", async () => {
    const counts = await getDueReminderCounts({ db, now: scheduledAt });
    assert.deepEqual(counts.status, { dueRefills: 1, duePills: 2 });

    const first = await processDueReminders({
      db,
      now: scheduledAt,
      requestId: "pg-rem-run-1",
    });
    assert.deepEqual(first.processed, { refills: 1, pills: 2, total: 3 });
    assert.deepEqual(first.email, { queued: 3, notEnabled: 0 });

    const notifCount = await db.queryOne("SELECT COUNT(*)::int AS count FROM notifications");
    assert.equal(notifCount?.count, 2); // NY email-only user (id=4) must NOT create in-app notification

    const refillRow = await db.queryOne(
      "SELECT last_notified_at AS \"lastNotifiedAt\" FROM refill_reminders WHERE id = 10",
    );
    assert.equal(refillRow?.lastNotifiedAt, scheduledAt);

    const outboxRows = await db.query(
      "SELECT event_type AS \"eventType\", dedupe_key AS \"dedupeKey\", status FROM transactional_email_outbox ORDER BY id",
    );
    assert.deepEqual(outboxRows.rows, [
      { eventType: "refill_due", dedupeKey: "refill_due:10:2026-08-13", status: "queued" },
      { eventType: "pill_due", dedupeKey: "pill_due:24:2026-08-13", status: "queued" },
      { eventType: "pill_due", dedupeKey: "pill_due:20:2026-08-13", status: "queued" },
    ]);

    const auditSummary = await db.queryOne(
      "SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE action = 'reminders.processed')::int AS batches, COUNT(*) FILTER (WHERE action = 'reminder.email_queued')::int AS email_queued FROM audit_events",
    );
    assert.deepEqual(auditSummary, { total: 2, batches: 1, email_queued: 1 });

    // Repeated run in same local day must be a strict no-op
    const repeated = await processDueReminders({
      db,
      now: scheduledAt,
      requestId: "pg-rem-run-2",
    });
    assert.deepEqual(repeated.processed, { refills: 0, pills: 0, total: 0 });
    assert.equal((await db.queryOne("SELECT COUNT(*)::int AS count FROM audit_events"))?.count, 2);

    // Outbox processes the queued PG reminder emails outside any open DB tx
    const delivered = await processTransactionalEmailOutbox({
      db,
      now: scheduledAt,
      leaseOwner: "pg-rem-outbox-worker",
      sender: async (_to, _subj, _html, opts) => ({
        sent: true,
        providerMessageId: `pg_rem_${opts.idempotencyKey}`,
      }),
    });
    assert.equal(delivered.claimed, 3);
    assert.equal(delivered.sent, 3);
  });

  await t.test("concurrent workers claim without duplicates or deadlocks via FOR UPDATE SKIP LOCKED", async () => {
    await db.execute(`
      INSERT INTO order_items (id, order_id, inventory_id, product_id, product_name, batch_number, quantity, unit_price_paise, line_total_paise)
      VALUES
        (201, 100, 1, 1, 'Dolo 650', 'B1', 1, 500, 500),
        (202, 100, 1, 1, 'Dolo 650', 'B1', 1, 500, 500);

      INSERT INTO refill_reminders (id, customer_profile_id, source_order_id, source_order_item_id, vendor_id, product_id, medicine_name, due_date, reminder_lead_days, status)
      VALUES
        (30, 6, 100, 201, 20, 1, 'Concurrent Refill A', '2026-08-15', 3, 'active'),
        (31, 6, 100, 202, 20, 1, 'Concurrent Refill B', '2026-08-15', 3, 'active');

      INSERT INTO pill_reminders (id, customer_profile_id, product_id, medicine_name, dosage_instructions, reminder_time, start_date, recurrence_rule, active)
      VALUES
        (40, 6, 1, 'Concurrent Pill A', '1 tab', '08:00', '2026-08-01', 'daily', TRUE),
        (41, 6, 1, 'Concurrent Pill B', '1 tab', '08:15', '2026-08-01', 'daily', TRUE);
    `);

    const [workerA, workerB] = await Promise.all([
      processDueReminders({ db, now: scheduledAt, requestId: "conc-a", appendAudit: false }),
      processDueReminders({ db, now: scheduledAt, requestId: "conc-b", appendAudit: false }),
    ]);

    assert.equal(workerA.processed.refills + workerB.processed.refills, 2);
    assert.equal(workerA.processed.pills + workerB.processed.pills, 2);
    assert.equal(workerA.email.queued + workerB.email.queued, 4);

    const exactNotifs = await db.queryOne(
      "SELECT COUNT(*)::int AS count FROM notifications WHERE profile_id = 6",
    );
    assert.equal(exactNotifs?.count, 4);

    const exactOutbox = await db.queryOne(
      "SELECT COUNT(*)::int AS count FROM transactional_email_outbox WHERE profile_id = 6",
    );
    assert.equal(exactOutbox?.count, 4);
  });

  await t.test("cancellation/consent revocation guard and transaction rollback parity on audit failure", async () => {
    // Email-only pill where audit write fails -> outbox enqueue MUST roll back atomically!
    await db.execute(`
      INSERT INTO pill_reminders (id, customer_profile_id, product_id, medicine_name, dosage_instructions, reminder_time, start_date, recurrence_rule, active)
      VALUES (50, 4, 1, 'Rollback Pill', 'Take at night', '00:25', '2026-08-01', 'daily', TRUE);

      CREATE OR REPLACE FUNCTION fn_test_fail_rem_audit()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.request_id = 'inject-rem-audit-fail' THEN
          RAISE EXCEPTION 'injected_rem_audit_failure' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_fail_rem_audit
      BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION fn_test_fail_rem_audit();
    `);

    await assert.rejects(
      () => processDueReminders({ db, now: scheduledAt, requestId: "inject-rem-audit-fail" }),
      /injected_rem_audit_failure/,
    );

    await db.execute(`
      DROP TRIGGER test_fail_rem_audit ON audit_events;
      DROP FUNCTION fn_test_fail_rem_audit();
    `);

    const rolledBackOutbox = await db.queryOne(
      "SELECT COUNT(*)::int AS count FROM transactional_email_outbox WHERE dedupe_key = 'pill_due:50:2026-08-13'",
    );
    assert.equal(rolledBackOutbox?.count, 0);

    // Deactivate pill 50 before processing -> must produce 0 due pills
    await db.execute("UPDATE pill_reminders SET active = FALSE WHERE id = 50");
    const afterCancel = await withDomainDb((scopedDb) => getDueReminderCounts({ db: scopedDb, now: scheduledAt }), {
      connectionString: remindersDbUrl,
    });
    assert.deepEqual(afterCancel.status, { dueRefills: 0, duePills: 0 });
  });

  await t.test("audit hash chain integrity & GL boundary untouched", async () => {
    const audits = await db.query(
      `SELECT id, vendor_id, actor_profile_id, action, entity_type, entity_id,
              before_json, after_json, reason, request_id, previous_event_hash, event_hash, created_at
       FROM audit_events
       ORDER BY id ASC`,
    );
    assert.equal(audits.rows.length, 2);
    let prev = "";
    for (const row of audits.rows) {
      assert.equal(row.previous_event_hash, prev);
      assert.equal(row.event_hash, await computeExpectedAuditHash(row));
      prev = row.event_hash;
    }

    const glCheck = await db.queryOne(
      "SELECT COUNT(*)::int AS active_gl FROM accounting_cutover_configs WHERE gl_enabled = TRUE OR cutover_date IS NOT NULL",
    );
    assert.equal(glCheck?.active_gl, 0);
  });
});
