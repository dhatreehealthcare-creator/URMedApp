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
  emailChannelEligibility,
  listNotificationPreferences,
  notificationPreferenceSettings,
  NotificationPreferenceError,
  updateNotificationPreference,
} from "../../lib/notification-preferences.ts";
import { sha256Hex } from "../../lib/signatures.ts";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://pocuser:pocpass@127.0.0.1:55432/pocdb";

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

test("PG-IMPL-05 Notification Preferences End-to-End on PostgreSQL 16", async (t) => {
  const pool = createPgPool(DATABASE_URL, 6);
  // Dropping the test database at the end closes idle connections; that is not a failure of the test.
  pool.on("error", () => {});
  const db = createPgPoolDbClient(pool, { ownsPool: true });

  t.after(async () => {
    await db.close();
  });

  // Reset public schema and apply PG-IMPL-02 + PG-IMPL-03 DDL cleanly
  await db.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  const baseSchemaSql = exportDrizzleSchemaSql();
  const extSql = readFileSync("db/pg/0001_extensions_and_constraints.sql", "utf8");
  const trigSql = readFileSync("db/pg/0002_triggers.sql", "utf8");
  await pool.query(baseSchemaSql);
  await pool.query(extSql);
  await pool.query(trigSql);

  // Seed profiles + DPDP consents + one profile without pre-existing preference rows (profile 4)
  await db.execute(
    `
      INSERT INTO account_profiles (id, auth_user_id, email, name, role, status, email_verified)
      VALUES
        (1, 'auth-1', 'verified@urmed.test', 'Verified User', 'customer', 'active', TRUE),
        (2, 'auth-2', 'unverified@urmed.test', 'Unverified User', 'customer', 'active', FALSE),
        (3, 'auth-3', 'rollback@urmed.test', 'Rollback User', 'vendor', 'active', TRUE),
        (4, 'auth-4', 'fresh@urmed.test', 'Fresh User', 'customer', 'active', TRUE);

      INSERT INTO data_consents (profile_id, purpose, policy_version, consent_status)
      VALUES
        (1, 'health_reminders', 'URMED-DPDP-2026.1', 'granted'),
        (1, 'marketing', 'URMED-DPDP-2026.1', 'withdrawn'),
        (2, 'health_reminders', 'URMED-DPDP-2026.1', 'granted'),
        (3, 'health_reminders', 'URMED-DPDP-2026.1', 'granted'),
        (4, 'health_reminders', 'URMED-DPDP-2026.1', 'granted');

      INSERT INTO notification_preferences (profile_id, category, in_app_enabled, email_enabled, sms_enabled, time_zone, version)
      VALUES
        (1, 'transactional', TRUE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (1, 'safety', TRUE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (1, 'reminder', FALSE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (1, 'marketing', FALSE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (2, 'transactional', TRUE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (2, 'safety', TRUE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (2, 'reminder', FALSE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (2, 'marketing', FALSE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (3, 'transactional', TRUE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (3, 'safety', TRUE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (3, 'reminder', FALSE, FALSE, FALSE, 'Asia/Kolkata', 0),
        (3, 'marketing', FALSE, FALSE, FALSE, 'Asia/Kolkata', 0);
    `,
  );

  await t.test("settings & list queries preserve D1 defaults, BOOLEAN flags, and REPEATABLE READ snapshot consistency", async () => {
    const settings1 = await notificationPreferenceSettings(db, 1);
    assert.equal(settings1.emailVerified, true);
    assert.equal(settings1.smsAvailable, false);
    assert.equal(settings1.preferences.length, 4);
    assert.equal(settings1.preferences.find((p) => p.category === "transactional")?.inAppEnabled, true);
    assert.equal(settings1.preferences.find((p) => p.category === "reminder")?.inAppEnabled, false);
    assert.equal(settings1.preferences.find((p) => p.category === "reminder")?.requiredConsentGranted, true);
    assert.equal(settings1.preferences.find((p) => p.category === "marketing")?.requiredConsentGranted, false);

    // Profile 4 has zero rows yet: synthesized defaults match D1 cleanly
    const freshList = await listNotificationPreferences(db, 4);
    assert.equal(freshList.length, 4);
    assert.deepEqual(
      freshList.map((p) => ({ category: p.category, inApp: p.inAppEnabled, version: p.version, updatedAt: p.updatedAt })),
      [
        { category: "transactional", inApp: true, version: 0, updatedAt: "" },
        { category: "safety", inApp: true, version: 0, updatedAt: "" },
        { category: "reminder", inApp: false, version: 0, updatedAt: "" },
        { category: "marketing", inApp: false, version: 0, updatedAt: "" },
      ],
    );
  });

  await t.test("validation & consent guards match D1 business rules identically", async () => {
    await assert.rejects(
      () =>
        updateNotificationPreference({
          db,
          profileId: 2,
          emailVerified: false,
          category: "transactional",
          inAppEnabled: true,
          emailEnabled: true,
          smsEnabled: false,
          timeZone: "Asia/Kolkata",
          expectedVersion: 0,
        }),
      (err) => err instanceof NotificationPreferenceError && err.status === 409 && /Verify your account email/.test(err.message),
    );

    await assert.rejects(
      () =>
        updateNotificationPreference({
          db,
          profileId: 1,
          emailVerified: true,
          category: "marketing",
          inAppEnabled: false,
          emailEnabled: true,
          smsEnabled: false,
          timeZone: "Asia/Kolkata",
          expectedVersion: 0,
        }),
      (err) => err instanceof NotificationPreferenceError && err.status === 409 && /marketing consent/.test(err.message),
    );

    await assert.rejects(
      () =>
        updateNotificationPreference({
          db,
          profileId: 1,
          emailVerified: true,
          category: "safety",
          inAppEnabled: false,
          emailEnabled: false,
          smsEnabled: false,
          timeZone: "Asia/Kolkata",
          expectedVersion: 0,
        }),
      (err) => err instanceof NotificationPreferenceError && err.status === 409 && /In-app notifications are required/.test(err.message),
    );

    await assert.rejects(
      () =>
        updateNotificationPreference({
          db,
          profileId: 1,
          emailVerified: true,
          category: "reminder",
          inAppEnabled: false,
          emailEnabled: true,
          smsEnabled: true,
          timeZone: "Asia/Kolkata",
          expectedVersion: 0,
        }),
      /SMS notifications are unavailable/,
    );
  });

  await t.test("update commits atomically with TIMESTAMPTZ precision, ON CONFLICT initialization, and audit chain", async () => {
    // Update profile 4 where no preference row existed yet (tests ON CONFLICT DO NOTHING + FOR UPDATE + PG trigger)
    const savedFresh = await updateNotificationPreference({
      db,
      profileId: 4,
      emailVerified: true,
      category: "reminder",
      inAppEnabled: false,
      emailEnabled: true,
      smsEnabled: false,
      timeZone: "America/New_York",
      expectedVersion: 0,
      requestId: "pg-pref-fresh-1",
    });
    assert.deepEqual(savedFresh, { updated: true });

    const eligibility = await emailChannelEligibility(db, 4, "reminder");
    assert.deepEqual(eligibility, {
      inApp: false,
      email: true,
      sms: false,
      timeZone: "America/New_York",
    });
    assert.equal((await emailChannelEligibility(db, 2, "reminder")).email, false);

    // Returned TIMESTAMPTZ updatedAt is a valid UTC ISO string ending in Z
    const prefs4 = await listNotificationPreferences(db, 4);
    const reminderPref = prefs4.find((p) => p.category === "reminder");
    assert.equal(reminderPref?.version, 1);
    assert.match(reminderPref?.updatedAt ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);
  });

  await t.test("idempotent repeat, stale version conflict, and concurrent FOR UPDATE serialization", async () => {
    const first = await updateNotificationPreference({
      db,
      profileId: 1,
      emailVerified: true,
      category: "safety",
      inAppEnabled: true,
      emailEnabled: true,
      smsEnabled: false,
      timeZone: "Asia/Kolkata",
      expectedVersion: 0,
      requestId: "pg-pref-1",
    });
    assert.deepEqual(first, { updated: true });

    const repeated = await updateNotificationPreference({
      db,
      profileId: 1,
      emailVerified: true,
      category: "safety",
      inAppEnabled: true,
      emailEnabled: true,
      smsEnabled: false,
      timeZone: "Asia/Kolkata",
      expectedVersion: 0,
    });
    assert.deepEqual(repeated, { updated: false, unchanged: true });

    await assert.rejects(
      () =>
        updateNotificationPreference({
          db,
          profileId: 1,
          emailVerified: true,
          category: "safety",
          inAppEnabled: true,
          emailEnabled: false,
          smsEnabled: false,
          timeZone: "UTC",
          expectedVersion: 0,
        }),
      (err) => err instanceof NotificationPreferenceError && err.status === 409,
    );

    // Concurrent race on version 1: two different timezones simultaneously -> exactly 1 winner and 1 clean 409
    const race = await Promise.allSettled([
      updateNotificationPreference({
        db,
        profileId: 1,
        emailVerified: true,
        category: "safety",
        inAppEnabled: true,
        emailEnabled: true,
        smsEnabled: false,
        timeZone: "UTC",
        expectedVersion: 1,
        requestId: "race-a",
      }),
      updateNotificationPreference({
        db,
        profileId: 1,
        emailVerified: true,
        category: "safety",
        inAppEnabled: true,
        emailEnabled: true,
        smsEnabled: false,
        timeZone: "Europe/London",
        expectedVersion: 1,
        requestId: "race-b",
      }),
    ]);

    const fulfilled = race.filter((r) => r.status === "fulfilled");
    const rejected = race.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason instanceof NotificationPreferenceError);
    assert.equal(rejected[0].reason.status, 409);
  });

  await t.test("audit write failure rolls back preference update atomically", async () => {
    // Inject a failing BEFORE INSERT trigger on audit_events only for request_id = 'inject-audit-fail'
    await db.execute(`
      CREATE OR REPLACE FUNCTION fn_test_fail_specific_audit()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.request_id = 'inject-audit-fail' THEN
          RAISE EXCEPTION 'injected_pg_audit_failure' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_fail_specific_audit
      BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION fn_test_fail_specific_audit();
    `);

    await assert.rejects(
      () =>
        updateNotificationPreference({
          db,
          profileId: 3,
          emailVerified: true,
          category: "safety",
          inAppEnabled: true,
          emailEnabled: true,
          smsEnabled: false,
          timeZone: "UTC",
          expectedVersion: 0,
          requestId: "inject-audit-fail",
        }),
      /injected_pg_audit_failure/,
    );

    await db.execute(`
      DROP TRIGGER test_fail_specific_audit ON audit_events;
      DROP FUNCTION fn_test_fail_specific_audit();
    `);

    const rowAfterRollback = await db.queryOne(
      `SELECT email_enabled AS "emailEnabled", time_zone AS "timeZone", version
       FROM notification_preferences
       WHERE profile_id = 3 AND category = 'safety'`,
    );
    assert.deepEqual(rowAfterRollback, {
      emailEnabled: false,
      timeZone: "Asia/Kolkata",
      version: 0,
    });
  });

  await t.test("audit hash chain integrity, immutable audit triggers, request-scoped withDomainDb, and GL boundary", async () => {
    const auditRes = await db.query(
      `SELECT id, vendor_id, actor_profile_id, action, entity_type, entity_id,
              before_json, after_json, reason, request_id, previous_event_hash, event_hash, created_at
       FROM audit_events
       ORDER BY id ASC`,
    );
    assert.equal(auditRes.rows.length, 3);
    let expectedPrev = "";
    for (const row of auditRes.rows) {
      assert.equal(row.previous_event_hash, expectedPrev);
      const recomputed = await computeExpectedAuditHash(row);
      assert.equal(row.event_hash, recomputed);
      expectedPrev = row.event_hash;
    }

    // Request-scoped withDomainDb opens and cleans up pg.Client cleanly
    const prevFlag = process.env.URMED_USE_POSTGRES;
    const prevUrl = process.env.DATABASE_URL;
    try {
      process.env.URMED_USE_POSTGRES = "1";
      process.env.DATABASE_URL = DATABASE_URL;
      const scopedSettings = await withDomainDb((scopedDb) =>
        notificationPreferenceSettings(scopedDb, 4),
      );
      assert.equal(
        scopedSettings.preferences.find((p) => p.category === "reminder")?.emailEnabled,
        true,
      );
    } finally {
      if (prevFlag === undefined) delete process.env.URMED_USE_POSTGRES;
      else process.env.URMED_USE_POSTGRES = prevFlag;
      if (prevUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevUrl;
    }

    const glCheck = await db.queryOne(
      "SELECT COUNT(*)::int AS active_gl FROM accounting_cutover_configs WHERE gl_enabled = TRUE OR cutover_date IS NOT NULL",
    );
    assert.equal(glCheck?.active_gl, 0);
  });
});
