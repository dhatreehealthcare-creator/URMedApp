import type { DbClient, DbQueryable, DbTransaction } from "../db/client.ts";
import { UnsupportedD1TransactionError } from "../db/pg-errors.ts";
import { appendAuditEvent, appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";
import { REMINDER_PROCESSING_CRON } from "./scheduled-job-config.ts";
import {
  enqueueTransactionalEmailInTransaction,
  prepareTransactionalEmailEnqueueStatement,
} from "./transactional-email-outbox.ts";

export { REMINDER_PROCESSING_CRON };
export const REMINDER_DEFAULT_TIME_ZONE = "Asia/Kolkata";

export type ReminderDb = D1Database | DbClient | DbTransaction;

type DueRefill = {
  id: number;
  profileId: number;
  email: string;
  medicineName: string;
  dueDate: string;
  vendorId: number;
  inAppEnabled: number | boolean;
  emailEnabled: number | boolean;
  timeZone: string;
  localDate: string;
  localTime: string;
  lastNotifiedAt: string | null;
};

type DuePill = {
  id: number;
  profileId: number;
  email: string;
  medicineName: string;
  reminderTime: string;
  dosageInstructions: string;
  startDate: string;
  endDate: string | null;
  recurrenceRule: string;
  inAppEnabled: number | boolean;
  emailEnabled: number | boolean;
  timeZone: string;
  localDate: string;
  localTime: string;
  lastNotificationDate: string | null;
  lastEmailLocalDate: string | null;
};

export type ReminderProcessingWindow = {
  localDate: string;
  localTime: string;
  timeZone: string;
};

export type ReminderProcessingResult = {
  window: ReminderProcessingWindow;
  processed: { refills: number; pills: number; total: number };
  email: { queued: number; notEnabled: number };
};

export type ProcessRemindersInput = {
  db: ReminderDb;
  now?: Date | number | string;
  actorProfileId?: number | null;
  requestId?: string;
  limit?: number;
  timeZone?: string;
  appendAudit?: boolean;
};

const consentPredicate = `EXISTS (SELECT 1 FROM data_consents consent
  WHERE consent.profile_id=profile.id AND consent.purpose='health_reminders'
    AND consent.id=(SELECT MAX(latest.id) FROM data_consents latest
      WHERE latest.profile_id=profile.id AND latest.purpose='health_reminders')
    AND consent.consent_status='granted')`;

function isDbQueryable(db: ReminderDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && typeof db.query === "function");
}

function isPgQueryable(db: ReminderDb): db is DbClient | DbTransaction {
  return isDbQueryable(db) && db.engine === "postgres";
}

function assertD1Database(db: ReminderDb): D1Database {
  if (isDbQueryable(db)) {
    throw new UnsupportedD1TransactionError(
      "D1 DbClient wrapper does not support interactive D1Database.batch(); pass D1Database or a PostgreSQL DbClient.",
    );
  }
  return db;
}

function asDate(value: Date | number | string | undefined) {
  const date = value === undefined ? new Date() : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Reminder processing time is invalid");
  return date;
}

function dateShift(value: string, days: number) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function safeProfileWindow(now: Date | number | string | undefined, timeZone: string) {
  try {
    return reminderProcessingWindow(now, timeZone);
  } catch {
    return reminderProcessingWindow(now, REMINDER_DEFAULT_TIME_ZONE);
  }
}

function recurrenceDue(row: Pick<DuePill, "recurrenceRule" | "startDate">, localDate: string) {
  if (row.recurrenceRule === "daily") return true;
  const weekday = new Date(`${localDate}T00:00:00.000Z`).getUTCDay();
  if (row.recurrenceRule === "weekdays") return weekday >= 1 && weekday <= 5;
  return row.recurrenceRule === "weekly"
    && weekday === new Date(`${row.startDate}T00:00:00.000Z`).getUTCDay();
}

function filterDueRefills(
  rows: Array<Omit<DueRefill, "localDate" | "localTime"> & { reminderLeadDays: number }>,
  now: Date | number | string | undefined,
): DueRefill[] {
  const refills: DueRefill[] = [];
  for (const row of rows) {
    const window = safeProfileWindow(now, row.timeZone);
    if (dateShift(row.dueDate, -Number(row.reminderLeadDays)) > window.localDate) continue;
    if (row.lastNotifiedAt) {
      const lastNotifiedLocalDate = row.lastNotifiedAt.includes("Z") || /[+-]\d{2}:?\d{2}$/.test(row.lastNotifiedAt)
        ? safeProfileWindow(row.lastNotifiedAt, window.timeZone).localDate
        : row.lastNotifiedAt.slice(0, 10);
      if (lastNotifiedLocalDate >= window.localDate) continue;
    }
    refills.push({ ...row, localDate: window.localDate, localTime: window.localTime });
  }
  return refills;
}

function filterDuePills(
  rows: Array<
    Omit<DuePill, "localDate" | "localTime" | "lastNotificationDate"> & {
      lastNotificationDate?: string | null;
      lastNotificationCreatedAt?: string | null;
    }
  >,
  now: Date | number | string | undefined,
): DuePill[] {
  const pills: DuePill[] = [];
  for (const row of rows) {
    const window = safeProfileWindow(now, row.timeZone);
    if (row.startDate > window.localDate || (row.endDate && row.endDate < window.localDate)) continue;
    if (row.reminderTime > window.localTime || !recurrenceDue(row, window.localDate)) continue;
    const lastNotificationDate = row.lastNotificationCreatedAt
      ? safeProfileWindow(row.lastNotificationCreatedAt, window.timeZone).localDate
      : (row.lastNotificationDate ?? null);
    if ((lastNotificationDate && lastNotificationDate >= window.localDate)
      || (row.lastEmailLocalDate && row.lastEmailLocalDate >= window.localDate)) continue;
    pills.push({
      ...row,
      lastNotificationDate,
      localDate: window.localDate,
      localTime: window.localTime,
    });
  }
  return pills;
}

async function duePgReminderRows(
  db: DbQueryable,
  input: { now?: Date | number | string; timeZone?: string; limit?: number },
) {
  const candidateLimit = Math.min(2000, Math.max(4, Math.trunc(input.limit ?? 100) * 4));
  const fallbackTimeZone = input.timeZone ?? REMINDER_DEFAULT_TIME_ZONE;

  const refillCandidates = await db.query<Omit<DueRefill, "localDate" | "localTime"> & { reminderLeadDays: number }>(
    `SELECT r.id,
            profile.id AS "profileId",
            profile.email,
            r.medicine_name AS "medicineName",
            COALESCE(r.snoozed_until, r.due_date) AS "dueDate",
            r.vendor_id AS "vendorId",
            r.reminder_lead_days AS "reminderLeadDays",
            r.last_notified_at AS "lastNotifiedAt",
            COALESCE(preference.in_app_enabled, FALSE) AS "inAppEnabled",
            (profile.email_verified = TRUE AND COALESCE(preference.email_enabled, FALSE) = TRUE) AS "emailEnabled",
            COALESCE(preference.time_zone, $1) AS "timeZone"
     FROM refill_reminders r
     JOIN account_profiles profile ON profile.id = r.customer_profile_id
     LEFT JOIN notification_preferences preference
       ON preference.profile_id = profile.id AND preference.category = 'reminder'
     WHERE profile.status = 'active'
       AND r.status IN ('active', 'snoozed')
       AND ${consentPredicate}
       AND (
         COALESCE(preference.in_app_enabled, FALSE) = TRUE
         OR (profile.email_verified = TRUE AND COALESCE(preference.email_enabled, FALSE) = TRUE)
       )
     ORDER BY COALESCE(r.snoozed_until, r.due_date) ASC, r.id ASC
     LIMIT $2`,
    [fallbackTimeZone, candidateLimit],
  );

  const pillCandidates = await db.query<
    Omit<DuePill, "localDate" | "localTime" | "lastNotificationDate"> & {
      lastNotificationCreatedAt: string | null;
    }
  >(
    `SELECT p.id,
            profile.id AS "profileId",
            profile.email,
            p.medicine_name AS "medicineName",
            p.reminder_time AS "reminderTime",
            p.dosage_instructions AS "dosageInstructions",
            p.start_date AS "startDate",
            p.end_date AS "endDate",
            p.recurrence_rule AS "recurrenceRule",
            COALESCE(preference.in_app_enabled, FALSE) AS "inAppEnabled",
            (profile.email_verified = TRUE AND COALESCE(preference.email_enabled, FALSE) = TRUE) AS "emailEnabled",
            COALESCE(preference.time_zone, $1) AS "timeZone",
            (
              SELECT MAX(n.created_at)
              FROM notifications n
              WHERE n.profile_id = profile.id
                AND n.reference_type = 'pill_reminder'
                AND n.reference_id = p.id
            ) AS "lastNotificationCreatedAt",
            GREATEST(
              COALESCE((
                SELECT MAX(right(outbox.dedupe_key, 10))
                FROM transactional_email_outbox outbox
                WHERE outbox.profile_id = profile.id
                  AND outbox.event_type = 'pill_due'
                  AND outbox.dedupe_key LIKE 'pill_due:' || p.id::text || ':%'
              ), ''),
              COALESCE((
                SELECT MAX(right(event.entity_id, 10))
                FROM audit_events event
                WHERE event.actor_profile_id = profile.id
                  AND event.action IN ('reminder.email_sent', 'reminder.email_queued')
                  AND event.entity_type = 'pill_reminder'
                  AND event.entity_id LIKE p.id::text || ':%'
              ), '')
            ) AS "lastEmailLocalDate"
     FROM pill_reminders p
     JOIN account_profiles profile ON profile.id = p.customer_profile_id
     LEFT JOIN notification_preferences preference
       ON preference.profile_id = profile.id AND preference.category = 'reminder'
     WHERE profile.status = 'active'
       AND p.active = TRUE
       AND ${consentPredicate}
       AND (
         COALESCE(preference.in_app_enabled, FALSE) = TRUE
         OR (profile.email_verified = TRUE AND COALESCE(preference.email_enabled, FALSE) = TRUE)
       )
     ORDER BY p.reminder_time ASC, p.id ASC
     LIMIT $2`,
    [fallbackTimeZone, candidateLimit],
  );

  const limit = Math.min(500, Math.max(1, Math.trunc(input.limit ?? 100)));
  return {
    refills: filterDueRefills(refillCandidates.rows, input.now).slice(0, limit),
    pills: filterDuePills(pillCandidates.rows, input.now).slice(0, limit),
  };
}

async function dueReminderRows(input: Pick<ProcessRemindersInput, "db" | "now" | "timeZone" | "limit">) {
  if (isPgQueryable(input.db)) {
    if ("isTransaction" in input.db && !input.db.isTransaction) {
      return input.db.transaction(
        (tx) => duePgReminderRows(tx, input),
        { isolationLevel: "repeatable_read", readOnly: true },
      );
    }
    return duePgReminderRows(input.db, input);
  }

  const d1 = assertD1Database(input.db);
  const candidateLimit = Math.min(2000, Math.max(4, Math.trunc(input.limit ?? 100) * 4));
  const fallbackTimeZone = input.timeZone ?? REMINDER_DEFAULT_TIME_ZONE;
  const [refillCandidates, pillCandidates] = await Promise.all([
    d1.prepare(`SELECT r.id,profile.id AS profileId,profile.email,r.medicine_name AS medicineName,
      COALESCE(r.snoozed_until,r.due_date) AS dueDate,r.vendor_id AS vendorId,r.reminder_lead_days AS reminderLeadDays,
      r.last_notified_at AS lastNotifiedAt,
      COALESCE(preference.in_app_enabled,0) AS inAppEnabled,
      CASE WHEN profile.email_verified=1 AND COALESCE(preference.email_enabled,0)=1 THEN 1 ELSE 0 END AS emailEnabled,
      COALESCE(preference.time_zone,?) AS timeZone
      FROM refill_reminders r JOIN account_profiles profile ON profile.id=r.customer_profile_id
      LEFT JOIN notification_preferences preference ON preference.profile_id=profile.id AND preference.category='reminder'
      WHERE profile.status='active' AND r.status IN ('active','snoozed') AND ${consentPredicate}
        AND (COALESCE(preference.in_app_enabled,0)=1
          OR (profile.email_verified=1 AND COALESCE(preference.email_enabled,0)=1))
      ORDER BY date(COALESCE(r.snoozed_until,r.due_date)),r.id LIMIT ?`)
      .bind(fallbackTimeZone, candidateLimit).all<Omit<DueRefill, "localDate" | "localTime"> & { reminderLeadDays: number }>(),
    d1.prepare(`SELECT p.id,profile.id AS profileId,profile.email,p.medicine_name AS medicineName,
      p.reminder_time AS reminderTime,p.dosage_instructions AS dosageInstructions,
      p.start_date AS startDate,p.end_date AS endDate,p.recurrence_rule AS recurrenceRule,
      COALESCE(preference.in_app_enabled,0) AS inAppEnabled,
      CASE WHEN profile.email_verified=1 AND COALESCE(preference.email_enabled,0)=1 THEN 1 ELSE 0 END AS emailEnabled,
      COALESCE(preference.time_zone,?) AS timeZone,
      (SELECT MAX(date(n.created_at)) FROM notifications n WHERE n.profile_id=profile.id
        AND n.reference_type='pill_reminder' AND n.reference_id=p.id) AS lastNotificationDate,
      MAX(
        COALESCE((SELECT MAX(substr(outbox.dedupe_key,-10)) FROM transactional_email_outbox outbox
          WHERE outbox.profile_id=profile.id AND outbox.event_type='pill_due'
            AND outbox.dedupe_key LIKE 'pill_due:'||CAST(p.id AS TEXT)||':%'), ''),
        COALESCE((SELECT MAX(substr(event.entity_id,-10)) FROM audit_events event
          WHERE event.actor_profile_id=profile.id AND event.action IN ('reminder.email_sent','reminder.email_queued')
            AND event.entity_type='pill_reminder' AND event.entity_id LIKE CAST(p.id AS TEXT)||':%'), '')
      ) AS lastEmailLocalDate
      FROM pill_reminders p JOIN account_profiles profile ON profile.id=p.customer_profile_id
      LEFT JOIN notification_preferences preference ON preference.profile_id=profile.id AND preference.category='reminder'
      WHERE profile.status='active' AND p.active=1 AND ${consentPredicate}
        AND (COALESCE(preference.in_app_enabled,0)=1
          OR (profile.email_verified=1 AND COALESCE(preference.email_enabled,0)=1))
      ORDER BY p.reminder_time,p.id LIMIT ?`)
      .bind(fallbackTimeZone, candidateLimit).all<Omit<DuePill, "localDate" | "localTime">>(),
  ]);

  const limit = Math.min(500, Math.max(1, Math.trunc(input.limit ?? 100)));
  return {
    refills: filterDueRefills(refillCandidates.results, input.now).slice(0, limit),
    pills: filterDuePills(pillCandidates.results, input.now).slice(0, limit),
  };
}

export function reminderProcessingWindow(
  now?: Date | number | string,
  timeZone = REMINDER_DEFAULT_TIME_ZONE,
): ReminderProcessingWindow {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(asDate(now));
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  const localDate = `${value("year")}-${value("month")}-${value("day")}`;
  const localTime = `${value("hour")}:${value("minute")}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate) || !/^\d{2}:\d{2}$/.test(localTime)) {
    throw new Error("Reminder processing window could not be determined");
  }
  return { localDate, localTime, timeZone };
}

export async function getDueReminderCounts(input: Pick<ProcessRemindersInput, "db" | "now" | "timeZone">) {
  const window = reminderProcessingWindow(input.now, input.timeZone);
  const due = await dueReminderRows({ ...input, limit: 500 });
  return {
    window,
    status: {
      dueRefills: due.refills.length,
      duePills: due.pills.length,
    },
  };
}

async function runPgItemTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (db.isTransaction) {
    return fn(db);
  }
  return db.transaction(fn, {
    retryOnConflict: { idempotentDbOnly: true, maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50 },
  });
}

async function processPgRefillItem(
  tx: DbTransaction,
  row: DueRefill,
  scheduledAt: Date,
  fallbackTimeZone: string,
): Promise<{ processed: boolean; emailQueued: boolean; emailNotEnabled: boolean }> {
  // Lock exclusively on r while leaving outer-joined preferences unlocked; concurrent workers skip locked rows immediately.
  const locked = await tx.queryOne<{
    id: number;
    profileId: number;
    medicineName: string;
    dueDate: string;
    vendorId: number;
    reminderLeadDays: number;
    lastNotifiedAt: string | null;
    inAppEnabled: boolean;
    emailEnabled: boolean;
    timeZone: string;
  }>(
    `SELECT r.id,
            profile.id AS "profileId",
            r.medicine_name AS "medicineName",
            COALESCE(r.snoozed_until, r.due_date) AS "dueDate",
            r.vendor_id AS "vendorId",
            r.reminder_lead_days AS "reminderLeadDays",
            r.last_notified_at AS "lastNotifiedAt",
            COALESCE(preference.in_app_enabled, FALSE) AS "inAppEnabled",
            (profile.email_verified = TRUE AND COALESCE(preference.email_enabled, FALSE) = TRUE) AS "emailEnabled",
            COALESCE(preference.time_zone, $2) AS "timeZone"
     FROM refill_reminders r
     JOIN account_profiles profile ON profile.id = r.customer_profile_id
     LEFT JOIN notification_preferences preference
       ON preference.profile_id = profile.id AND preference.category = 'reminder'
     WHERE r.id = $1
       AND r.status IN ('active', 'snoozed')
       AND profile.status = 'active'
       AND ${consentPredicate}
       AND (
         COALESCE(preference.in_app_enabled, FALSE) = TRUE
         OR (profile.email_verified = TRUE AND COALESCE(preference.email_enabled, FALSE) = TRUE)
       )
     FOR UPDATE OF r SKIP LOCKED`,
    [row.id, fallbackTimeZone],
  );
  if (!locked) return { processed: false, emailQueued: false, emailNotEnabled: false };

  const liveWindow = safeProfileWindow(scheduledAt, locked.timeZone);
  if (dateShift(locked.dueDate, -Number(locked.reminderLeadDays)) > liveWindow.localDate) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }
  if (locked.lastNotifiedAt && safeProfileWindow(locked.lastNotifiedAt, liveWindow.timeZone).localDate >= liveWindow.localDate) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }

  const notifiedIso = scheduledAt.toISOString();
  const updated = await tx.execute(
    `UPDATE refill_reminders
     SET last_notified_at = $1::timestamptz,
         updated_at = $1::timestamptz
     WHERE id = $2
       AND (
         last_notified_at IS NULL
         OR (last_notified_at AT TIME ZONE $3)::date < $4::date
       )`,
    [notifiedIso, locked.id, liveWindow.timeZone, liveWindow.localDate],
  );
  if (updated.rowCount !== 1) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }

  if (locked.inAppEnabled) {
    await tx.execute(
      `INSERT INTO notifications (
         profile_id, vendor_id, notification_type, severity, title, message,
         reference_type, reference_id, created_at
       )
       VALUES ($1, $2, 'refill_due', 'info', 'Medicine refill reminder', $3, 'refill_reminder', $4, $5::timestamptz)`,
      [
        locked.profileId,
        locked.vendorId,
        `${locked.medicineName} is due for refill on ${locked.dueDate}. Review current stock and prescription requirements before ordering.`,
        locked.id,
        notifiedIso,
      ],
    );
  }

  if (!locked.emailEnabled) {
    return { processed: true, emailQueued: false, emailNotEnabled: true };
  }

  const enq = await enqueueTransactionalEmailInTransaction(tx, {
    profileId: locked.profileId,
    eventType: "refill_due",
    payload: { medicineName: locked.medicineName, dueDate: locked.dueDate },
    dedupeKey: `refill_due:${locked.id}:${liveWindow.localDate}`,
    now: scheduledAt,
  });
  return { processed: true, emailQueued: enq.queued, emailNotEnabled: false };
}

async function processPgPillItem(
  tx: DbTransaction,
  row: DuePill,
  scheduledAt: Date,
  fallbackTimeZone: string,
  requestId: string,
): Promise<{ processed: boolean; emailQueued: boolean; emailNotEnabled: boolean }> {
  const locked = await tx.queryOne<{
    id: number;
    profileId: number;
    medicineName: string;
    reminderTime: string;
    dosageInstructions: string;
    startDate: string;
    endDate: string | null;
    recurrenceRule: string;
    inAppEnabled: boolean;
    emailEnabled: boolean;
    timeZone: string;
  }>(
    `SELECT p.id,
            profile.id AS "profileId",
            p.medicine_name AS "medicineName",
            p.reminder_time AS "reminderTime",
            p.dosage_instructions AS "dosageInstructions",
            p.start_date AS "startDate",
            p.end_date AS "endDate",
            p.recurrence_rule AS "recurrenceRule",
            COALESCE(preference.in_app_enabled, FALSE) AS "inAppEnabled",
            (profile.email_verified = TRUE AND COALESCE(preference.email_enabled, FALSE) = TRUE) AS "emailEnabled",
            COALESCE(preference.time_zone, $2) AS "timeZone"
     FROM pill_reminders p
     JOIN account_profiles profile ON profile.id = p.customer_profile_id
     LEFT JOIN notification_preferences preference
       ON preference.profile_id = profile.id AND preference.category = 'reminder'
     WHERE p.id = $1
       AND p.active = TRUE
       AND profile.status = 'active'
       AND ${consentPredicate}
       AND (
         COALESCE(preference.in_app_enabled, FALSE) = TRUE
         OR (profile.email_verified = TRUE AND COALESCE(preference.email_enabled, FALSE) = TRUE)
       )
     FOR UPDATE OF p SKIP LOCKED`,
    [row.id, fallbackTimeZone],
  );
  if (!locked) return { processed: false, emailQueued: false, emailNotEnabled: false };

  const liveWindow = safeProfileWindow(scheduledAt, locked.timeZone);
  if (locked.startDate > liveWindow.localDate || (locked.endDate && locked.endDate < liveWindow.localDate)) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }
  if (locked.reminderTime > liveWindow.localTime || !recurrenceDue(locked, liveWindow.localDate)) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }

  const notifiedIso = scheduledAt.toISOString();
  const dedupeKey = `pill_due:${locked.id}:${liveWindow.localDate}`;

  // Guard against already-sent notification or email on the live profile date before mutating.
  const existingNotification = await tx.queryOne<{ id: number }>(
    `SELECT id
     FROM notifications
     WHERE profile_id = $1
       AND reference_type = 'pill_reminder'
       AND reference_id = $2
       AND (created_at AT TIME ZONE $3)::date = $4::date
     LIMIT 1`,
    [locked.profileId, locked.id, liveWindow.timeZone, liveWindow.localDate],
  );
  if (existingNotification) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }

  const existingEmailOrAudit = await tx.queryOne<{ found: number }>(
    `SELECT 1 AS found
     FROM transactional_email_outbox
     WHERE dedupe_key = $1
     UNION ALL
     SELECT 1 AS found
     FROM audit_events
     WHERE actor_profile_id = $2
       AND action IN ('reminder.email_sent', 'reminder.email_queued')
       AND entity_type = 'pill_reminder'
       AND entity_id = $3
     LIMIT 1`,
    [dedupeKey, locked.profileId, `${locked.id}:${liveWindow.localDate}`],
  );
  if (existingEmailOrAudit) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }

  if (locked.inAppEnabled) {
    await tx.execute(
      `INSERT INTO notifications (
         profile_id, notification_type, severity, title, message,
         reference_type, reference_id, created_at
       )
       VALUES ($1, 'pill_due', 'info', 'Medicine reminder', $2, 'pill_reminder', $3, $4::timestamptz)`,
      [
        locked.profileId,
        `${locked.medicineName} at ${locked.reminderTime}. ${locked.dosageInstructions}`.trim(),
        locked.id,
        notifiedIso,
      ],
    );
    if (!locked.emailEnabled) {
      return { processed: true, emailQueued: false, emailNotEnabled: true };
    }
    const enq = await enqueueTransactionalEmailInTransaction(tx, {
      profileId: locked.profileId,
      eventType: "pill_due",
      payload: {
        medicineName: locked.medicineName,
        reminderTime: locked.reminderTime,
        dosageInstructions: locked.dosageInstructions,
      },
      dedupeKey,
      now: scheduledAt,
    });
    return { processed: true, emailQueued: enq.queued, emailNotEnabled: false };
  }

  if (!locked.emailEnabled) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }

  const enq = await enqueueTransactionalEmailInTransaction(tx, {
    profileId: locked.profileId,
    eventType: "pill_due",
    payload: {
      medicineName: locked.medicineName,
      reminderTime: locked.reminderTime,
      dosageInstructions: locked.dosageInstructions,
    },
    dedupeKey,
    now: scheduledAt,
  });
  if (!enq.queued) {
    return { processed: false, emailQueued: false, emailNotEnabled: false };
  }

  await appendAuditEventInTransaction(tx, {
    actorProfileId: locked.profileId,
    action: "reminder.email_queued",
    entityType: "pill_reminder",
    entityId: `${locked.id}:${liveWindow.localDate}`,
    after: {
      category: "reminder",
      channel: "email",
      dedupeKey,
      localDate: liveWindow.localDate,
      timeZone: liveWindow.timeZone,
    },
    requestId,
  });
  return { processed: true, emailQueued: true, emailNotEnabled: false };
}

async function processPgDueReminders(input: ProcessRemindersInput & { db: DbClient | DbTransaction }): Promise<ReminderProcessingResult> {
  const scheduledAt = asDate(input.now);
  const fallbackTimeZone = input.timeZone ?? REMINDER_DEFAULT_TIME_ZONE;
  const window = reminderProcessingWindow(scheduledAt, fallbackTimeZone);
  const limit = Math.min(500, Math.max(1, Math.trunc(input.limit ?? 100)));
  const { refills, pills } = await dueReminderRows({ ...input, now: scheduledAt, limit });

  let processedRefills = 0;
  let processedPills = 0;
  let emailsQueued = 0;
  let emailsNotEnabled = 0;

  for (const row of refills) {
    const outcome = await runPgItemTransaction(input.db, (tx) =>
      processPgRefillItem(tx, row, scheduledAt, fallbackTimeZone),
    );
    if (!outcome.processed) continue;
    processedRefills++;
    if (outcome.emailNotEnabled) emailsNotEnabled++;
    else if (outcome.emailQueued) emailsQueued++;
  }

  for (const row of pills) {
    const outcome = await runPgItemTransaction(input.db, (tx) =>
      processPgPillItem(tx, row, scheduledAt, fallbackTimeZone, input.requestId ?? ""),
    );
    if (!outcome.processed) continue;
    processedPills++;
    if (outcome.emailNotEnabled) emailsNotEnabled++;
    else if (outcome.emailQueued) emailsQueued++;
  }

  const result: ReminderProcessingResult = {
    window,
    processed: {
      refills: processedRefills,
      pills: processedPills,
      total: processedRefills + processedPills,
    },
    email: { queued: emailsQueued, notEnabled: emailsNotEnabled },
  };
  if (input.appendAudit !== false && result.processed.total > 0) {
    await appendAuditEvent({
      actorProfileId: input.actorProfileId ?? null,
      action: "reminders.processed",
      entityType: "notification_batch",
      entityId: `reminders:${window.localDate}T${window.localTime}`,
      after: result,
      requestId: input.requestId ?? "",
    }, input.db);
  }
  return result;
}

export async function processDueReminders(input: ProcessRemindersInput): Promise<ReminderProcessingResult> {
  if (isPgQueryable(input.db)) {
    return processPgDueReminders({ ...input, db: input.db });
  }

  const db = assertD1Database(input.db);
  const scheduledAt = asDate(input.now);
  const window = reminderProcessingWindow(scheduledAt, input.timeZone);
  const limit = Math.min(500, Math.max(1, Math.trunc(input.limit ?? 100)));
  const { refills, pills } = await dueReminderRows({ ...input, now: scheduledAt, limit });
  let processedRefills = 0;
  let processedPills = 0;
  let emailsQueued = 0;
  let emailsNotEnabled = 0;
  for (const row of refills) {
    const createdAt = `${row.localDate}T${row.localTime}:00`;
    const statements = [
      db.prepare(`INSERT INTO notifications
        (profile_id,vendor_id,notification_type,severity,title,message,reference_type,reference_id,created_at)
        SELECT ?,?,'refill_due','info','Medicine refill reminder',?,'refill_reminder',?,?
        WHERE ?=1 AND EXISTS (SELECT 1 FROM refill_reminders WHERE id=?
          AND (last_notified_at IS NULL OR date(last_notified_at)<date(?)))`)
        .bind(row.profileId, row.vendorId,
          `${row.medicineName} is due for refill on ${row.dueDate}. Review current stock and prescription requirements before ordering.`,
          row.id, createdAt, row.inAppEnabled, row.id, row.localDate),
      db.prepare(`UPDATE refill_reminders SET last_notified_at=?,updated_at=? WHERE id=?
        AND (last_notified_at IS NULL OR date(last_notified_at)<date(?))`)
        .bind(createdAt, createdAt, row.id, row.localDate),
    ];
    if (row.emailEnabled) {
      statements.push(prepareTransactionalEmailEnqueueStatement(db, {
        profileId: row.profileId,
        eventType: "refill_due",
        payload: { medicineName: row.medicineName, dueDate: row.dueDate },
        dedupeKey: `refill_due:${row.id}:${row.localDate}`,
        now: scheduledAt,
        whenPreviousStatementChanged: true,
      }));
    }
    const results = await db.batch(statements);
    if (!Number(results[1]?.meta.changes ?? 0)) continue;
    processedRefills++;
    if (!row.emailEnabled) { emailsNotEnabled++; continue; }
    if (Number(results[2]?.meta.changes ?? 0) === 1) emailsQueued++;
  }
  for (const row of pills) {
    const createdAt = `${row.localDate}T${row.localTime}:00`;
    const dedupeKey = `pill_due:${row.id}:${row.localDate}`;
    if (row.inAppEnabled) {
      const statements = [
        db.prepare(`INSERT INTO notifications
          (profile_id,notification_type,severity,title,message,reference_type,reference_id,created_at)
          SELECT ?,'pill_due','info','Medicine reminder',?,'pill_reminder',?,?
          WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE profile_id=? AND reference_type='pill_reminder'
            AND reference_id=? AND date(created_at)=date(?))`)
          .bind(row.profileId, `${row.medicineName} at ${row.reminderTime}. ${row.dosageInstructions}`.trim(),
            row.id, createdAt, row.profileId, row.id, row.localDate),
      ];
      if (row.emailEnabled) {
        statements.push(prepareTransactionalEmailEnqueueStatement(db, {
          profileId: row.profileId,
          eventType: "pill_due",
          payload: {
            medicineName: row.medicineName,
            reminderTime: row.reminderTime,
            dosageInstructions: row.dosageInstructions,
          },
          dedupeKey,
          now: scheduledAt,
          whenPreviousStatementChanged: true,
        }));
      }
      const results = await db.batch(statements);
      if (!Number(results[0]?.meta.changes ?? 0)) continue;
      processedPills++;
      if (!row.emailEnabled) { emailsNotEnabled++; continue; }
      if (Number(results[1]?.meta.changes ?? 0) === 1) emailsQueued++;
      continue;
    }
    const enqueue = prepareTransactionalEmailEnqueueStatement(db, {
      profileId: row.profileId,
      eventType: "pill_due",
      payload: {
        medicineName: row.medicineName,
        reminderTime: row.reminderTime,
        dosageInstructions: row.dosageInstructions,
      },
      dedupeKey,
      now: scheduledAt,
    });
    const audit = await prepareAuditEventStatement({
      actorProfileId: row.profileId,
      action: "reminder.email_queued",
      entityType: "pill_reminder",
      entityId: `${row.id}:${row.localDate}`,
      after: { category: "reminder", channel: "email", dedupeKey, localDate: row.localDate, timeZone: row.timeZone },
      requestId: input.requestId ?? "",
    }, db, { whenPreviousStatementChanged: true });
    const results = await db.batch([enqueue, audit]);
    if (!Number(results[0]?.meta.changes ?? 0)) continue;
    processedPills++;
    emailsQueued++;
  }
  const result: ReminderProcessingResult = {
    window,
    processed: {
      refills: processedRefills,
      pills: processedPills,
      total: processedRefills + processedPills,
    },
    email: { queued: emailsQueued, notEnabled: emailsNotEnabled },
  };
  if (input.appendAudit !== false && result.processed.total > 0) {
    await appendAuditEvent({
      actorProfileId: input.actorProfileId ?? null,
      action: "reminders.processed",
      entityType: "notification_batch",
      entityId: `reminders:${window.localDate}T${window.localTime}`,
      after: result,
      requestId: input.requestId ?? "",
    }, db);
  }
  return result;
}
