import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createPgPool,
  createPgPoolDbClient,
  isPgDomainTriggerError,
  withDomainDb,
} from "../../db/index.ts";
import {
  enqueueTransactionalEmail,
  enqueueTransactionalEmailInTransaction,
  listTransactionalEmailOutbox,
  prescriptionReviewEmailDedupeKey,
  processTransactionalEmailOutbox,
  retryDeadLetterEmail,
  TransactionalEmailOutboxError,
} from "../../lib/transactional-email-outbox.ts";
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

test("PG-IMPL-06 Transactional Email Outbox End-to-End on PostgreSQL 16", async (t) => {
  const isolatedDbName = "urmed_test_outbox";
  const adminPool = createPgPool(ADMIN_DATABASE_URL, 2);
  await adminPool.query(`DROP DATABASE IF EXISTS ${isolatedDbName} WITH (FORCE)`);
  await adminPool.query(`CREATE DATABASE ${isolatedDbName}`);

  const outboxDbUrl = withDbName(ADMIN_DATABASE_URL, isolatedDbName);
  const pool = createPgPool(outboxDbUrl, 8);
  // Dropping the database at the end can close idle connections; that is not a failure of the test.
  pool.on("error", () => {});
  adminPool.on("error", () => {});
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

  await db.execute(`
    INSERT INTO account_profiles (id, auth_user_id, email, name, role, status, email_verified) VALUES
      (1, 'outbox-auth-1', 'Customer@Urmed.test', 'Verified Customer', 'customer', 'active', TRUE),
      (2, 'outbox-auth-2', 'unverified@urmed.test', 'Unverified Customer', 'customer', 'active', FALSE),
      (99, 'outbox-auth-99', 'admin@urmed.test', 'Admin Operator', 'admin', 'active', TRUE);

    INSERT INTO notification_preferences (profile_id, category, in_app_enabled, email_enabled, sms_enabled, time_zone, version) VALUES
      (1, 'transactional', TRUE, TRUE, FALSE, 'Asia/Kolkata', 0),
      (1, 'safety', TRUE, TRUE, FALSE, 'Asia/Kolkata', 0),
      (1, 'reminder', FALSE, TRUE, FALSE, 'Asia/Kolkata', 0),
      (2, 'transactional', TRUE, TRUE, FALSE, 'Asia/Kolkata', 0);

    INSERT INTO data_consents (profile_id, purpose, policy_version, consent_status) VALUES
      (1, 'health_reminders', 'URMED-DPDP-2026.1', 'granted');
  `);

  await t.test("outbox creation (RETURNING id), eligibility, JSONB payload, dedupe idempotency, and delivery", async () => {
    const now = "2026-11-27T01:00:00.000Z";
    const createdInTx = await db.transaction((tx) =>
      enqueueTransactionalEmailInTransaction(tx, {
        profileId: 1,
        eventType: "order_placed",
        payload: { orderNumber: "UR20261127-PG01", totalPaise: 12500, taxPaise: 595 },
        dedupeKey: "order_placed:UR20261127-PG01",
        now,
      }),
    );
    assert.equal(createdInTx.queued, true);
    assert.ok(Number.isSafeInteger(createdInTx.id) && createdInTx.id >= 1);

    const duplicate = await enqueueTransactionalEmail(db, {
      profileId: 1,
      eventType: "order_placed",
      payload: { orderNumber: "UR20261127-PG01", totalPaise: 12500, taxPaise: 595 },
      dedupeKey: "order_placed:UR20261127-PG01",
      now,
    });
    const unverified = await enqueueTransactionalEmail(db, {
      profileId: 2,
      eventType: "order_placed",
      payload: { orderNumber: "UR20261127-UNVER", totalPaise: 5000, taxPaise: 238 },
      dedupeKey: "order_placed:UR20261127-UNVER",
      now,
    });
    assert.equal(duplicate.queued, false);
    assert.equal(unverified.queued, false);

    // Invalid lifecycle jump directly in PG is rejected by trigger
    await assert.rejects(
      () =>
        db.execute(
          "UPDATE transactional_email_outbox SET status = 'sent', sent_at = NOW(), provider_message_id = 'bypass' WHERE id = $1",
          [createdInTx.id],
        ),
      (err) => isPgDomainTriggerError(err),
    );

    const sentCalls = [];
    const run1 = await processTransactionalEmailOutbox({
      db,
      now,
      leaseOwner: "pg-worker-1",
      sender: async (to, subject, bodyHtml, options) => {
        // Verify row is ALREADY committed in 'processing' state before external sender runs (no open DB tx held across external I/O)
        const liveStatus = await db.queryOne(
          "SELECT status, lease_owner AS \"leaseOwner\" FROM transactional_email_outbox WHERE id = $1",
          [createdInTx.id],
        );
        assert.deepEqual(liveStatus, { status: "processing", leaseOwner: "pg-worker-1" });
        sentCalls.push({ to, subject, bodyHtml, idempotencyKey: options.idempotencyKey });
        return { sent: true, providerMessageId: "re_pg_101" };
      },
    });
    assert.deepEqual(
      { claimed: run1.claimed, sent: run1.sent, retryWaiting: run1.retryWaiting, deadLettered: run1.deadLettered },
      { claimed: 1, sent: 1, retryWaiting: 0, deadLettered: 0 },
    );
    assert.equal(sentCalls.length, 1);
    assert.equal(sentCalls[0].to, "customer@urmed.test");
    assert.equal(sentCalls[0].idempotencyKey, "order_placed:UR20261127-PG01");

    // Re-running must never resend delivered item
    const run2 = await processTransactionalEmailOutbox({
      db,
      now: "2026-11-27T01:10:00.000Z",
      leaseOwner: "pg-worker-2",
      sender: async () => {
        throw new Error("Must not resend already delivered email");
      },
    });
    assert.equal(run2.claimed, 0);
  });

  await t.test("transient failures, provider exception after claim, dead-letter exhaustion, rollback, and manual retry", async () => {
    const enq = await db.transaction((tx) =>
      enqueueTransactionalEmailInTransaction(tx, {
        profileId: 1,
        eventType: "order_status_changed",
        payload: { orderNumber: "UR20261127-PG02", status: "Confirmed", refillCreated: false },
        dedupeKey: "order_status:pg02:confirmed",
        now: "2026-11-27T02:00:00.000Z",
        maxAttempts: 2,
      }),
    );
    const id = enq.id;
    assert.ok(id);

    // 1) Provider throws exception after claim: caught safely, NEVER re-invoked in same run, moves to retry_wait
    let threwCalls = 0;
    const attempt1 = await processTransactionalEmailOutbox({
      db,
      now: "2026-11-27T02:00:00.000Z",
      leaseOwner: "pg-worker-1",
      random: () => 0,
      sender: async () => {
        threwCalls += 1;
        throw new Error("Bearer secret_token_xyz failed for Customer@Urmed.test");
      },
    });
    assert.equal(threwCalls, 1);
    assert.equal(attempt1.retryWaiting, 1);

    const row1 = await db.queryOne(
      `SELECT status, attempt_count AS "attemptCount", next_attempt_at AS "nextAttemptAt",
              last_error_code AS "lastErrorCode", last_error_reason AS "lastErrorReason"
       FROM transactional_email_outbox WHERE id = $1`,
      [id],
    );
    assert.equal(row1?.status, "retry_wait");
    assert.equal(row1?.attemptCount, 1);
    assert.equal(row1?.lastErrorCode, "sender_exception");
    assert.match(String(row1?.lastErrorReason), /\[redacted\]/);
    assert.match(String(row1?.lastErrorReason), /\[redacted-email\]/);

    // Too early before next_attempt_at -> must not claim
    const tooEarly = await processTransactionalEmailOutbox({
      db,
      now: "2026-11-27T02:00:10.000Z",
      leaseOwner: "pg-worker-2",
      sender: async () => {
        throw new Error("Should respect next_attempt_at backoff");
      },
    });
    assert.equal(tooEarly.claimed, 0);

    // 2) Second failure reaches maxAttempts -> dead_letter
    const attempt2 = await processTransactionalEmailOutbox({
      db,
      now: String(row1?.nextAttemptAt),
      leaseOwner: "pg-worker-3",
      sender: async () => ({ sent: false, retryable: true, code: "provider_503", reason: "Upstream 503" }),
    });
    assert.equal(attempt2.deadLettered, 1);

    const listed = await withDomainDb((scopedDb) => listTransactionalEmailOutbox(scopedDb, "dead_letter"), {
      connectionString: outboxDbUrl,
    });
    assert.equal(listed.counts.dead_letter, 1);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].recipient, "c***@urmed.test");

    // 3) Audit write failure rolls back manual retry atomically (status stays dead_letter)
    await db.execute(`
      CREATE OR REPLACE FUNCTION fn_test_fail_outbox_audit()
      RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.request_id = 'inject-outbox-audit-fail' THEN
          RAISE EXCEPTION 'injected_outbox_audit_fail' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_fail_outbox_audit
      BEFORE INSERT ON audit_events
      FOR EACH ROW EXECUTE FUNCTION fn_test_fail_outbox_audit();
    `);

    await assert.rejects(
      () =>
        retryDeadLetterEmail({
          db,
          id,
          actorProfileId: 99,
          requestId: "inject-outbox-audit-fail",
          now: "2026-11-27T03:00:00.000Z",
        }),
      /injected_outbox_audit_fail/,
    );

    await db.execute(`
      DROP TRIGGER test_fail_outbox_audit ON audit_events;
      DROP FUNCTION fn_test_fail_outbox_audit();
    `);

    const stillDead = await db.queryOne("SELECT status, attempt_count AS \"attemptCount\" FROM transactional_email_outbox WHERE id = $1", [id]);
    assert.deepEqual(stillDead, { status: "dead_letter", attemptCount: 2 });

    // 4) Valid manual retry + delivery succeeds & appends valid audit event
    await retryDeadLetterEmail({
      db,
      id,
      actorProfileId: 99,
      requestId: "pg-manual-retry-1",
      now: "2026-11-27T03:00:00.000Z",
    });
    const attempt3 = await processTransactionalEmailOutbox({
      db,
      now: "2026-11-27T03:00:00.000Z",
      leaseOwner: "pg-worker-4",
      sender: async () => ({ sent: true, providerMessageId: "re_pg_recovered" }),
    });
    assert.equal(attempt3.sent, 1);

    // Cannot manually retry an item that is no longer dead_letter
    await assert.rejects(
      () => retryDeadLetterEmail({ db, id, actorProfileId: 99, now: "2026-11-27T03:05:00.000Z" }),
      (err) => err instanceof TransactionalEmailOutboxError && err.status === 409,
    );
  });

  await t.test("concurrent SKIP LOCKED claiming, lease recovery, stale-worker protection, opt-out cancel, and review keys", async () => {
    const key1 = prescriptionReviewEmailDedupeKey(55, "clarification_required", 101);
    const key2 = prescriptionReviewEmailDedupeKey(55, "clarification_required", 104);
    assert.notEqual(key1, key2);

    // Enqueue 6 due messages for concurrent claiming across 3 parallel workers (limit = 2 each)
    const batchKeys = [];
    for (let i = 1; i <= 6; i += 1) {
      const k = `order_placed:CONC-PG-${i}`;
      batchKeys.push(k);
      await enqueueTransactionalEmail(db, {
        profileId: 1,
        eventType: "order_placed",
        payload: { orderNumber: `CONC-${i}`, totalPaise: 1000 * i, taxPaise: 50 * i },
        dedupeKey: k,
        now: "2026-11-27T04:00:00.000Z",
      });
    }

    const deliveredByKey = [];
    const workers = await Promise.all([
      processTransactionalEmailOutbox({
        db,
        now: "2026-11-27T04:00:00.000Z",
        leaseOwner: "conc-worker-1",
        limit: 2,
        sender: async (_to, _subj, _html, opts) => {
          await new Promise((r) => setTimeout(r, 15));
          deliveredByKey.push(opts.idempotencyKey);
          return { sent: true, providerMessageId: `msg-${opts.idempotencyKey}` };
        },
      }),
      processTransactionalEmailOutbox({
        db,
        now: "2026-11-27T04:00:00.000Z",
        leaseOwner: "conc-worker-2",
        limit: 2,
        sender: async (_to, _subj, _html, opts) => {
          await new Promise((r) => setTimeout(r, 15));
          deliveredByKey.push(opts.idempotencyKey);
          return { sent: true, providerMessageId: `msg-${opts.idempotencyKey}` };
        },
      }),
      processTransactionalEmailOutbox({
        db,
        now: "2026-11-27T04:00:00.000Z",
        leaseOwner: "conc-worker-3",
        limit: 2,
        sender: async (_to, _subj, _html, opts) => {
          await new Promise((r) => setTimeout(r, 15));
          deliveredByKey.push(opts.idempotencyKey);
          return { sent: true, providerMessageId: `msg-${opts.idempotencyKey}` };
        },
      }),
    ]);

    assert.equal(workers.reduce((sum, w) => sum + w.claimed, 0), 6);
    assert.equal(workers.reduce((sum, w) => sum + w.sent, 0), 6);
    assert.deepEqual([...deliveredByKey].sort(), [...batchKeys].sort());

    // Expired lease recovery + stale-worker overwrite protection
    const leaseItem = await db.transaction((tx) =>
      enqueueTransactionalEmailInTransaction(tx, {
        profileId: 1,
        eventType: "order_placed",
        payload: { orderNumber: "LEASE-PG-1", totalPaise: 9900, taxPaise: 450 },
        dedupeKey: "order_placed:LEASE-PG-1",
        now: "2026-11-27T05:00:00.000Z",
      }),
    );

    let releaseHungSender;
    const hungSenderGate = new Promise((resolve) => {
      releaseHungSender = resolve;
    });
    let notifyHungEntered;
    const hungEntered = new Promise((resolve) => {
      notifyHungEntered = resolve;
    });

    const hungWorkerPromise = processTransactionalEmailOutbox({
      db,
      now: "2026-11-27T05:00:00.000Z",
      leaseOwner: "hung-worker",
      leaseMilliseconds: 30_000,
      sender: async () => {
        notifyHungEntered();
        await hungSenderGate;
        return { sent: false, retryable: true, code: "late_failure", reason: "Late hung result" };
      },
    });

    await hungEntered;
    // Fast-forward past lease expiry -> recovery worker recovers lease & delivers successfully
    const recoveryRun = await processTransactionalEmailOutbox({
      db,
      now: "2026-11-27T05:01:00.000Z",
      leaseOwner: "recovery-worker",
      sender: async () => ({ sent: true, providerMessageId: "re_pg_lease_recovered" }),
    });
    assert.equal(recoveryRun.recoveredLeases, 1);
    assert.equal(recoveryRun.sent, 1);

    // Now release the hung worker: its stale completion MUST NOT overwrite 'sent' state!
    releaseHungSender();
    const hungSummary = await hungWorkerPromise;
    assert.equal(hungSummary.retryWaiting, 0);
    assert.equal(hungSummary.deadLettered, 0);
    const finalLeaseRow = await db.queryOne(
      "SELECT status, provider_message_id AS \"providerMessageId\" FROM transactional_email_outbox WHERE id = $1",
      [leaseItem.id],
    );
    assert.deepEqual(finalLeaseRow, { status: "sent", providerMessageId: "re_pg_lease_recovered" });

    // Recipient opt-out cancels queued item without calling sender
    await enqueueTransactionalEmail(db, {
      profileId: 1,
      eventType: "prescription_reviewed",
      payload: { prescriptionNumber: "RX-PG-OPT-OUT", decision: "approved" },
      dedupeKey: key1,
      now: "2026-11-27T06:00:00.000Z",
    });
    await db.execute("UPDATE notification_preferences SET email_enabled = FALSE, version = version + 1 WHERE profile_id = 1 AND category = 'safety'");
    const cancelRun = await processTransactionalEmailOutbox({
      db,
      now: "2026-11-27T06:00:00.000Z",
      leaseOwner: "cancel-worker",
      sender: async () => {
        throw new Error("Must not email after opt-out");
      },
    });
    assert.equal(cancelRun.cancelled, 1);
  });

  await t.test("audit hash chain integrity & gl_enabled boundary preserved", async () => {
    const audits = await db.query(
      `SELECT id, vendor_id, actor_profile_id, action, entity_type, entity_id,
              before_json, after_json, reason, request_id, previous_event_hash, event_hash, created_at
       FROM audit_events
       ORDER BY id ASC`,
    );
    assert.equal(audits.rows.length, 1);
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
