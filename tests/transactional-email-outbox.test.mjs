import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  enqueueTransactionalEmail,
  listTransactionalEmailOutbox,
  prescriptionReviewEmailDedupeKey,
  processTransactionalEmailOutbox,
  retryDeadLetterEmail,
  TRANSACTIONAL_EMAIL_OUTBOX_CRON,
} from "../lib/transactional-email-outbox.ts";

class Statement {
  constructor(owner, sql) { this.owner = owner; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() { return this.owner.sqlite.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return { results: this.owner.sqlite.prepare(this.sql).all(...this.values) }; }
  async run() {
    const result = this.owner.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
}

class Database {
  constructor(sqlite) { this.sqlite = sqlite; }
  prepare(sql) { return new Statement(this, sql); }
  async batch(statements) {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

async function createOutboxFixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  const migration0048 = await readFile(new URL("../drizzle/0048_cool_gertrude_yorkes.sql", import.meta.url), "utf8");
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE account_profiles (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL, email_verified INTEGER NOT NULL, status TEXT NOT NULL
    );
    CREATE TABLE data_consents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, profile_id INTEGER NOT NULL, purpose TEXT NOT NULL, consent_status TEXT NOT NULL
    );
    CREATE TABLE notification_preferences (
      profile_id INTEGER NOT NULL, category TEXT NOT NULL, in_app_enabled INTEGER NOT NULL, email_enabled INTEGER NOT NULL,
      time_zone TEXT NOT NULL, UNIQUE(profile_id, category)
    );
    CREATE TABLE audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vendor_id INTEGER, actor_profile_id INTEGER,
      action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      before_json TEXT NOT NULL, after_json TEXT NOT NULL, reason TEXT NOT NULL, request_id TEXT NOT NULL,
      previous_event_hash TEXT NOT NULL, event_hash TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO account_profiles VALUES
      (1, 'customer@urmed.test', 1, 'active'),
      (2, 'unverified@urmed.test', 0, 'active');
    INSERT INTO notification_preferences VALUES
      (1, 'transactional', 1, 1, 'Asia/Kolkata'),
      (1, 'safety', 1, 1, 'Asia/Kolkata'),
      (1, 'reminder', 1, 1, 'Asia/Kolkata'),
      (2, 'transactional', 1, 1, 'Asia/Kolkata');
    INSERT INTO data_consents (profile_id, purpose, consent_status) VALUES
      (1, 'health_reminders', 'granted');
  `);
  sqlite.exec(migration0048.replaceAll("--> statement-breakpoint", ""));
  t.after(() => sqlite.close());
  return { sqlite, db: new Database(sqlite) };
}

test("successful outbox delivery enforces eligibility, passes idempotency key, and prevents duplicates", async (t) => {
  const { sqlite, db } = await createOutboxFixture(t);
  const now = "2026-11-27T01:00:00.000Z";
  const first = await enqueueTransactionalEmail(db, {
    profileId: 1,
    eventType: "order_placed",
    payload: { orderNumber: "UR20261127-AAA111", totalPaise: 12500, taxPaise: 595 },
    dedupeKey: "order_placed:UR20261127-AAA111",
    now,
  });
  const duplicate = await enqueueTransactionalEmail(db, {
    profileId: 1,
    eventType: "order_placed",
    payload: { orderNumber: "UR20261127-AAA111", totalPaise: 12500, taxPaise: 595 },
    dedupeKey: "order_placed:UR20261127-AAA111",
    now,
  });
  const unverified = await enqueueTransactionalEmail(db, {
    profileId: 2,
    eventType: "order_placed",
    payload: { orderNumber: "UR20261127-UNVER", totalPaise: 5000, taxPaise: 238 },
    dedupeKey: "order_placed:UR20261127-UNVER",
    now,
  });
  assert.equal(first.queued, true);
  assert.equal(duplicate.queued, false);
  assert.equal(unverified.queued, false);

  const sentCalls = [];
  const run1 = await processTransactionalEmailOutbox({
    db,
    now,
    leaseOwner: "worker-1",
    sender: async (to, subject, bodyHtml, options) => {
      sentCalls.push({ to, subject, bodyHtml, idempotencyKey: options.idempotencyKey });
      return { sent: true, providerMessageId: "re_msg_101" };
    },
  });
  assert.deepEqual({ claimed: run1.claimed, sent: run1.sent, retryWaiting: run1.retryWaiting, deadLettered: run1.deadLettered }, {
    claimed: 1,
    sent: 1,
    retryWaiting: 0,
    deadLettered: 0,
  });
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].idempotencyKey, "order_placed:UR20261127-AAA111");

  const run2 = await processTransactionalEmailOutbox({
    db,
    now: "2026-11-27T01:10:00.000Z",
    leaseOwner: "worker-2",
    sender: async () => { throw new Error("Must not resend already delivered email"); },
  });
  assert.equal(run2.claimed, 0);
  assert.equal(sqlite.prepare("SELECT status FROM transactional_email_outbox WHERE id=1").get().status, "sent");
});

test("transient Resend failures retry with backoff, exhaust into dead_letter, and support manual retry", async (t) => {
  const { sqlite, db } = await createOutboxFixture(t);
  await enqueueTransactionalEmail(db, {
    profileId: 1,
    eventType: "order_status_changed",
    payload: { orderNumber: "UR20261127-BBB222", status: "Confirmed", refillCreated: false },
    dedupeKey: "order_status:22:confirmed",
    now: "2026-11-27T01:00:00.000Z",
    maxAttempts: 2,
  });

  const attempt1 = await processTransactionalEmailOutbox({
    db,
    now: "2026-11-27T01:00:00.000Z",
    leaseOwner: "worker-1",
    random: () => 0,
    sender: async () => ({ sent: false, retryable: true, code: "provider_503", reason: "Service unavailable" }),
  });
  assert.equal(attempt1.retryWaiting, 1);
  const rowAfter1 = sqlite.prepare("SELECT status, attempt_count AS attemptCount, next_attempt_at AS nextAttemptAt FROM transactional_email_outbox WHERE id=1").get();
  assert.equal(rowAfter1.status, "retry_wait");
  assert.equal(rowAfter1.attemptCount, 1);

  const tooEarly = await processTransactionalEmailOutbox({
    db,
    now: "2026-11-27T01:00:10.000Z",
    leaseOwner: "worker-2",
    sender: async () => { throw new Error("Should respect next_attempt_at backoff"); },
  });
  assert.equal(tooEarly.claimed, 0);

  const attempt2 = await processTransactionalEmailOutbox({
    db,
    now: rowAfter1.nextAttemptAt,
    leaseOwner: "worker-3",
    sender: async () => ({ sent: false, retryable: true, code: "provider_503", reason: "Still failing" }),
  });
  assert.equal(attempt2.deadLettered, 1);
  assert.equal(sqlite.prepare("SELECT status FROM transactional_email_outbox WHERE id=1").get().status, "dead_letter");

  const listed = await listTransactionalEmailOutbox(db, "dead_letter");
  assert.equal(listed.counts.dead_letter, 1);
  assert.equal(listed.items.length, 1);

  await retryDeadLetterEmail({
    db,
    id: 1,
    actorProfileId: 99,
    now: "2026-11-27T02:00:00.000Z",
  });
  const attempt3 = await processTransactionalEmailOutbox({
    db,
    now: "2026-11-27T02:00:00.000Z",
    leaseOwner: "worker-4",
    sender: async () => ({ sent: true, providerMessageId: "re_msg_recovered" }),
  });
  assert.equal(attempt3.sent, 1);
  assert.equal(sqlite.prepare("SELECT status, provider_message_id AS id FROM transactional_email_outbox WHERE id=1").get().id, "re_msg_recovered");
});

test("cancelled when recipient revokes preference before delivery and expired lease is recovered", async (t) => {
  const { sqlite, db } = await createOutboxFixture(t);
  await enqueueTransactionalEmail(db, {
    profileId: 1,
    eventType: "order_placed",
    payload: { orderNumber: "UR20261127-CCC333", totalPaise: 9000, taxPaise: 429 },
    dedupeKey: "order_placed:UR20261127-CCC333",
    now: "2026-11-27T01:00:00.000Z",
  });
  sqlite.prepare("UPDATE notification_preferences SET email_enabled=0 WHERE profile_id=1 AND category='transactional'").run();
  const cancelledRun = await processTransactionalEmailOutbox({
    db,
    now: "2026-11-27T01:00:00.000Z",
    leaseOwner: "worker-1",
    sender: async () => { throw new Error("Must not email after opt-out"); },
  });
  assert.equal(cancelledRun.cancelled, 1);
  assert.equal(sqlite.prepare("SELECT status, last_error_code AS code FROM transactional_email_outbox WHERE id=1").get().code, "recipient_ineligible");

  sqlite.prepare("UPDATE notification_preferences SET email_enabled=1 WHERE profile_id=1 AND category='transactional'").run();
  await enqueueTransactionalEmail(db, {
    profileId: 1,
    eventType: "order_placed",
    payload: { orderNumber: "UR20261127-DDD444", totalPaise: 11000, taxPaise: 524 },
    dedupeKey: "order_placed:UR20261127-DDD444",
    now: "2026-11-27T01:00:00.000Z",
  });
  sqlite.prepare(`UPDATE transactional_email_outbox
    SET status='processing', attempt_count=1, lease_owner='crashed-worker', lease_expires_at='2026-11-27T01:05:00.000Z'
    WHERE id=2`).run();
  const recovered = await processTransactionalEmailOutbox({
    db,
    now: "2026-11-27T01:06:00.000Z",
    leaseOwner: "worker-2",
    sender: async () => ({ sent: true, providerMessageId: "re_msg_lease_ok" }),
  });
  assert.equal(recovered.recoveredLeases, 1);
  assert.equal(recovered.sent, 1);
});

test("repeated prescription review decisions generate distinct deduplication keys per review event", async (t) => {
  const { sqlite, db } = await createOutboxFixture(t);
  const key1 = prescriptionReviewEmailDedupeKey(55, "clarification_required", 101);
  const key2 = prescriptionReviewEmailDedupeKey(55, "clarification_required", 104);
  const key3 = prescriptionReviewEmailDedupeKey(55, "approved", 107);
  assert.notEqual(key1, key2);
  assert.notEqual(key2, key3);

  const first = await enqueueTransactionalEmail(db, {
    profileId: 1,
    eventType: "prescription_reviewed",
    payload: { prescriptionNumber: "RX-55", decision: "clarification_required" },
    dedupeKey: key1,
    now: "2026-11-27T01:00:00.000Z",
  });
  const second = await enqueueTransactionalEmail(db, {
    profileId: 1,
    eventType: "prescription_reviewed",
    payload: { prescriptionNumber: "RX-55", decision: "clarification_required" },
    dedupeKey: key2,
    now: "2026-11-27T02:00:00.000Z",
  });
  const duplicateReplay = await enqueueTransactionalEmail(db, {
    profileId: 1,
    eventType: "prescription_reviewed",
    payload: { prescriptionNumber: "RX-55", decision: "clarification_required" },
    dedupeKey: key2,
    now: "2026-11-27T02:00:00.000Z",
  });
  assert.equal(first.queued, true);
  assert.equal(second.queued, true);
  assert.equal(duplicateReplay.queued, false);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM transactional_email_outbox WHERE category='safety'").get().count, 2);
});

test("outbox cron schedule constant matches scheduled-job-config, vite config, worker, and artifact validation", async () => {
  const [config, vite, worker, artifact] = await Promise.all([
    readFile(new URL("../lib/scheduled-job-config.ts", import.meta.url), "utf8"),
    readFile(new URL("../vite.config.ts", import.meta.url), "utf8"),
    readFile(new URL("../worker/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../scripts/validate-artifact.sh", import.meta.url), "utf8"),
  ]);
  assert.match(config, /TRANSACTIONAL_EMAIL_OUTBOX_CRON = "7,17,27,37,47,57 \* \* \* \*"/);
  assert.match(vite, /TRANSACTIONAL_EMAIL_OUTBOX_CRON/);
  assert.match(worker, /TRANSACTIONAL_EMAIL_OUTBOX_CRON/);
  assert.match(artifact, new RegExp(TRANSACTIONAL_EMAIL_OUTBOX_CRON.replaceAll("*", "\\*")));
});
