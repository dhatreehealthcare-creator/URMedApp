import type { DbClient, DbQueryable, DbTransaction } from "../db/client.ts";
import { UnsupportedD1TransactionError } from "../db/pg-errors.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";

export const NOTIFICATION_CATEGORIES = ["transactional", "safety", "reminder", "marketing"] as const;
export type NotificationCategory = typeof NOTIFICATION_CATEGORIES[number];
export const NOTIFICATION_POLICY_VERSION = "URMED-NOTIFICATIONS-2026.1";
export const DEFAULT_NOTIFICATION_TIME_ZONE = "Asia/Kolkata";

export type NotificationPreferenceDb = D1Database | DbClient | DbTransaction;

export type NotificationPreference = {
  category: NotificationCategory;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  smsEnabled: false;
  timeZone: string;
  version: number;
  updatedAt: string;
};

export class NotificationPreferenceError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "NotificationPreferenceError";
    this.status = status;
  }
}

export function normalizeIanaTimeZone(value: unknown) {
  const timeZone = String(value ?? "").trim();
  if (timeZone.length < 3 || timeZone.length > 64 || (timeZone !== "UTC" && !timeZone.includes("/")) || /^SystemV\//.test(timeZone)) {
    throw new NotificationPreferenceError("Choose a supported IANA time zone");
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format(new Date(0));
  } catch {
    throw new NotificationPreferenceError("Choose a supported IANA time zone");
  }
  return timeZone;
}

function asCategory(value: unknown): NotificationCategory {
  const category = String(value ?? "") as NotificationCategory;
  if (!NOTIFICATION_CATEGORIES.includes(category)) throw new NotificationPreferenceError("Notification category is invalid");
  return category;
}

const consentPurpose: Partial<Record<NotificationCategory, string>> = {
  reminder: "health_reminders",
  marketing: "marketing",
};

export function channelRules(category: NotificationCategory) {
  return {
    inAppRequired: category === "transactional" || category === "safety",
    emailRequiresVerifiedAddress: true as const,
    emailRequiresExplicitPreference: true as const,
    emailConsentPurpose: consentPurpose[category] ?? null,
    smsAvailable: false as const,
  };
}

function isDbQueryable(db: NotificationPreferenceDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && typeof db.query === "function");
}

function isPgQueryable(db: NotificationPreferenceDb): db is DbClient | DbTransaction {
  return isDbQueryable(db) && db.engine === "postgres";
}

function assertD1Database(db: NotificationPreferenceDb): D1Database {
  if (isDbQueryable(db)) {
    throw new UnsupportedD1TransactionError(
      "D1 DbClient wrapper does not support interactive D1Database.batch(); pass D1Database or a PostgreSQL DbClient.",
    );
  }
  return db;
}

function formatEligibilityResult(
  row: {
    emailVerified: unknown;
    inAppEnabled: unknown;
    emailEnabled: unknown;
    timeZone: unknown;
    consentGranted: unknown;
  } | null | undefined,
  category: NotificationCategory,
) {
  return {
    inApp: Boolean(row && (channelRules(category).inAppRequired || row.inAppEnabled)),
    email: Boolean(row?.emailVerified && row.emailEnabled && row.consentGranted),
    sms: false as const,
    timeZone: typeof row?.timeZone === "string" && row.timeZone.length > 0
      ? row.timeZone
      : DEFAULT_NOTIFICATION_TIME_ZONE,
  };
}

function mapPreferenceRows(rows: Record<string, unknown>[]): NotificationPreference[] {
  const byCategory = new Map(rows.map((row) => [String(row.category), row]));
  return NOTIFICATION_CATEGORIES.map((category): NotificationPreference => {
    const row = byCategory.get(category);
    return {
      category,
      inAppEnabled: row ? Boolean(row.inAppEnabled) : channelRules(category).inAppRequired,
      emailEnabled: Boolean(row?.emailEnabled),
      smsEnabled: false,
      timeZone: String(row?.timeZone ?? DEFAULT_NOTIFICATION_TIME_ZONE),
      version: Number(row?.version ?? 0),
      updatedAt: String(row?.updatedAt ?? ""),
    };
  });
}

function buildPreferenceSettings(
  preferences: NotificationPreference[],
  emailVerified: unknown,
  consentRows: Array<{ purpose: string; consentStatus: string }>,
) {
  const granted = new Set(
    consentRows.filter((row) => row.consentStatus === "granted").map((row) => row.purpose),
  );
  return {
    policyVersion: NOTIFICATION_POLICY_VERSION,
    emailVerified: Boolean(emailVerified),
    smsAvailable: false as const,
    preferences: preferences.map((preference) => ({
      ...preference,
      rules: channelRules(preference.category),
      requiredConsentGranted: consentPurpose[preference.category]
        ? granted.has(consentPurpose[preference.category]!)
        : true,
    })),
  };
}

async function listNotificationPreferencesQueryable(db: DbQueryable, profileId: number) {
  const result = await db.query<Record<string, unknown>>(
    `SELECT category,
       in_app_enabled AS "inAppEnabled",
       email_enabled AS "emailEnabled",
       sms_enabled AS "smsEnabled",
       time_zone AS "timeZone",
       version,
       updated_at AS "updatedAt"
     FROM notification_preferences
     WHERE profile_id = $1 AND category IN ('transactional','safety','reminder','marketing')
     ORDER BY CASE category WHEN 'transactional' THEN 1 WHEN 'safety' THEN 2 WHEN 'reminder' THEN 3 ELSE 4 END`,
    [profileId],
  );
  return mapPreferenceRows(result.rows);
}

export async function listNotificationPreferences(
  db: NotificationPreferenceDb,
  profileId: number,
) {
  if (isPgQueryable(db)) {
    return listNotificationPreferencesQueryable(db, profileId);
  }
  const d1 = assertD1Database(db);
  const result = await d1.prepare(`SELECT category,in_app_enabled AS inAppEnabled,
    email_enabled AS emailEnabled,sms_enabled AS smsEnabled,time_zone AS timeZone,
    version,updated_at AS updatedAt FROM notification_preferences
    WHERE profile_id=? AND category IN ('transactional','safety','reminder','marketing') ORDER BY CASE category WHEN 'transactional' THEN 1 WHEN 'safety' THEN 2 WHEN 'reminder' THEN 3 ELSE 4 END`)
    .bind(profileId).all<Record<string, unknown>>();
  return mapPreferenceRows(result.results);
}

async function loadPgPreferenceSettings(db: DbQueryable, profileId: number) {
  const preferences = await listNotificationPreferencesQueryable(db, profileId);
  const profile = await db.queryOne<{ emailVerified: boolean }>(
    `SELECT email_verified AS "emailVerified"
     FROM account_profiles
     WHERE id = $1 AND status = 'active'
     LIMIT 1`,
    [profileId],
  );
  const consents = await db.query<{ purpose: string; consentStatus: string }>(
    `SELECT DISTINCT ON (consent.purpose)
       consent.purpose,
       consent.consent_status AS "consentStatus"
     FROM data_consents consent
     WHERE consent.profile_id = $1
     ORDER BY consent.purpose, consent.id DESC`,
    [profileId],
  );
  return buildPreferenceSettings(preferences, profile?.emailVerified, consents.rows);
}

export async function notificationPreferenceSettings(
  db: NotificationPreferenceDb,
  profileId: number,
) {
  if (isPgQueryable(db)) {
    if ("isTransaction" in db && !db.isTransaction) {
      return db.transaction(
        (tx) => loadPgPreferenceSettings(tx, profileId),
        { isolationLevel: "repeatable_read", readOnly: true },
      );
    }
    return loadPgPreferenceSettings(db, profileId);
  }
  const d1 = assertD1Database(db);
  const [preferences, profile, consents] = await Promise.all([
    listNotificationPreferences(d1, profileId),
    d1.prepare("SELECT email_verified AS emailVerified FROM account_profiles WHERE id=? AND status='active' LIMIT 1")
      .bind(profileId).first<{ emailVerified: number }>(),
    d1.prepare(`SELECT consent.purpose,consent.consent_status AS consentStatus
      FROM data_consents consent WHERE consent.profile_id=? AND consent.id IN (
        SELECT MAX(latest.id) FROM data_consents latest WHERE latest.profile_id=? GROUP BY latest.purpose
      )`).bind(profileId, profileId).all<{ purpose: string; consentStatus: string }>(),
  ]);
  return buildPreferenceSettings(preferences, profile?.emailVerified, consents.results);
}

type ValidatedUpdateInput = {
  profileId: number;
  category: NotificationCategory;
  requiredInApp: boolean;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  timeZone: string;
  expectedVersion: number;
  requiredPurpose?: string;
  requestId: string;
};

function validateUpdateInput(input: {
  profileId: number;
  emailVerified: boolean;
  category: unknown;
  inAppEnabled: unknown;
  emailEnabled: unknown;
  smsEnabled: unknown;
  timeZone: unknown;
  expectedVersion: unknown;
  requestId?: string;
}): ValidatedUpdateInput {
  const category = asCategory(input.category);
  const requiredInApp = channelRules(category).inAppRequired;
  const inAppEnabled = requiredInApp || input.inAppEnabled === true;
  if (requiredInApp && input.inAppEnabled === false) {
    throw new NotificationPreferenceError("In-app notifications are required for transactional and safety events", 409);
  }
  const emailEnabled = input.emailEnabled === true;
  if (input.smsEnabled === true) {
    throw new NotificationPreferenceError("SMS notifications are unavailable until a provider and explicit consent are configured");
  }
  if (emailEnabled && !input.emailVerified) {
    throw new NotificationPreferenceError("Verify your account email before enabling email notifications", 409);
  }
  const timeZone = normalizeIanaTimeZone(input.timeZone);
  const expectedVersion = Number(input.expectedVersion);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    throw new NotificationPreferenceError("Preference version is invalid");
  }
  return {
    profileId: input.profileId,
    category,
    requiredInApp,
    inAppEnabled,
    emailEnabled,
    timeZone,
    expectedVersion,
    requiredPurpose: consentPurpose[category],
    requestId: input.requestId ?? "",
  };
}

function buildAuditInput(
  validated: ValidatedUpdateInput,
  current: { inAppEnabled: boolean | number; emailEnabled: boolean | number; timeZone: string; version: number },
) {
  return {
    actorProfileId: validated.profileId,
    action: "notification_preference.updated",
    entityType: "notification_preference",
    entityId: `${validated.profileId}:${validated.category}`,
    before: {
      inAppEnabled: Boolean(current.inAppEnabled),
      emailEnabled: Boolean(current.emailEnabled),
      timeZone: current.timeZone,
      version: current.version,
    },
    after: {
      inAppEnabled: validated.inAppEnabled,
      emailEnabled: validated.emailEnabled,
      smsEnabled: false,
      timeZone: validated.timeZone,
      version: current.version + 1,
    },
    requestId: validated.requestId,
  };
}

async function updatePgPreferenceInTransaction(
  tx: DbTransaction,
  validated: ValidatedUpdateInput,
) {
  if ((validated.inAppEnabled || validated.emailEnabled) && validated.requiredPurpose) {
    const consent = await tx.queryOne<{ consentStatus: string }>(
      `SELECT consent_status AS "consentStatus"
       FROM data_consents
       WHERE profile_id = $1 AND purpose = $2
       ORDER BY id DESC
       LIMIT 1`,
      [validated.profileId, validated.requiredPurpose],
    );
    if (consent?.consentStatus !== "granted") {
      throw new NotificationPreferenceError(
        `Grant ${validated.requiredPurpose.replaceAll("_", " ")} consent before enabling this notification category`,
        409,
      );
    }
  }

  await tx.execute(
    `INSERT INTO notification_preferences (
       profile_id, category, in_app_enabled, email_enabled, sms_enabled, time_zone
     )
     VALUES ($1, $2, $3, FALSE, FALSE, $4)
     ON CONFLICT (profile_id, category) DO NOTHING`,
    [validated.profileId, validated.category, validated.requiredInApp, DEFAULT_NOTIFICATION_TIME_ZONE],
  );

  const current = await tx.queryOne<{
    inAppEnabled: boolean;
    emailEnabled: boolean;
    timeZone: string;
    version: number;
  }>(
    `SELECT in_app_enabled AS "inAppEnabled",
            email_enabled AS "emailEnabled",
            time_zone AS "timeZone",
            version
     FROM notification_preferences
     WHERE profile_id = $1 AND category = $2
     LIMIT 1
     FOR UPDATE`,
    [validated.profileId, validated.category],
  );
  if (!current) {
    throw new NotificationPreferenceError("Notification preference is unavailable", 404);
  }

  const unchanged = current.inAppEnabled === validated.inAppEnabled
    && current.emailEnabled === validated.emailEnabled
    && current.timeZone === validated.timeZone;
  if (unchanged && current.version >= validated.expectedVersion) {
    return { updated: false as const, unchanged: true as const };
  }
  if (current.version !== validated.expectedVersion) {
    throw new NotificationPreferenceError("Notification preference changed. Refresh before retrying", 409);
  }

  const now = new Date().toISOString();
  const updateResult = await tx.execute(
    `UPDATE notification_preferences
     SET email_enabled = $1,
         sms_enabled = FALSE,
         in_app_enabled = $2,
         time_zone = $3,
         version = version + 1,
         updated_at = $4
     WHERE profile_id = $5 AND category = $6 AND version = $7`,
    [
      validated.emailEnabled,
      validated.inAppEnabled,
      validated.timeZone,
      now,
      validated.profileId,
      validated.category,
      validated.expectedVersion,
    ],
  );
  if (updateResult.rowCount !== 1) {
    throw new NotificationPreferenceError("Notification preference changed. Refresh before retrying", 409);
  }

  await appendAuditEventInTransaction(tx, buildAuditInput(validated, current));
  return { updated: true as const };
}

export async function updateNotificationPreference(input: {
  db: NotificationPreferenceDb;
  profileId: number;
  emailVerified: boolean;
  category: unknown;
  inAppEnabled: unknown;
  emailEnabled: unknown;
  smsEnabled: unknown;
  timeZone: unknown;
  expectedVersion: unknown;
  requestId?: string;
}) {
  const validated = validateUpdateInput(input);

  if (isPgQueryable(input.db)) {
    if (input.db.isTransaction) {
      return updatePgPreferenceInTransaction(input.db, validated);
    }
    return input.db.transaction((tx) => updatePgPreferenceInTransaction(tx, validated));
  }

  const db = assertD1Database(input.db);
  if ((validated.inAppEnabled || validated.emailEnabled) && validated.requiredPurpose) {
    const consent = await db.prepare(`SELECT consent_status AS consentStatus FROM data_consents
      WHERE profile_id=? AND purpose=? ORDER BY id DESC LIMIT 1`).bind(validated.profileId, validated.requiredPurpose)
      .first<{ consentStatus: string }>();
    if (consent?.consentStatus !== "granted") {
      throw new NotificationPreferenceError(
        `Grant ${validated.requiredPurpose.replaceAll("_", " ")} consent before enabling this notification category`,
        409,
      );
    }
  }
  await db.prepare(`INSERT OR IGNORE INTO notification_preferences
    (profile_id,category,in_app_enabled,email_enabled,sms_enabled,time_zone)
    VALUES (?,?,?,0,0,'${DEFAULT_NOTIFICATION_TIME_ZONE}')`)
    .bind(validated.profileId, validated.category, validated.requiredInApp ? 1 : 0).run();
  const current = await db.prepare(`SELECT in_app_enabled AS inAppEnabled,email_enabled AS emailEnabled,time_zone AS timeZone,version
    FROM notification_preferences WHERE profile_id=? AND category=? LIMIT 1`)
    .bind(validated.profileId, validated.category)
    .first<{ inAppEnabled: number; emailEnabled: number; timeZone: string; version: number }>();
  if (!current) throw new NotificationPreferenceError("Notification preference is unavailable", 404);
  const unchanged = Boolean(current.inAppEnabled) === validated.inAppEnabled
    && Boolean(current.emailEnabled) === validated.emailEnabled
    && current.timeZone === validated.timeZone;
  if (unchanged && current.version >= validated.expectedVersion) {
    return { updated: false as const, unchanged: true as const };
  }
  if (current.version !== validated.expectedVersion) {
    throw new NotificationPreferenceError("Notification preference changed. Refresh before retrying", 409);
  }
  const now = new Date().toISOString();
  const update = db.prepare(`UPDATE notification_preferences SET email_enabled=?,sms_enabled=0,
    in_app_enabled=?,time_zone=?,version=version+1,updated_at=?
    WHERE profile_id=? AND category=? AND version=?`)
    .bind(
      validated.emailEnabled ? 1 : 0,
      validated.inAppEnabled ? 1 : 0,
      validated.timeZone,
      now,
      validated.profileId,
      validated.category,
      validated.expectedVersion,
    );
  const audit = await prepareAuditEventStatement(
    buildAuditInput(validated, current),
    db,
    { whenPreviousStatementChanged: true },
  );
  const results = await db.batch([update, audit]);
  if (Number(results[0]?.meta.changes ?? 0) !== 1 || Number(results[1]?.meta.changes ?? 0) !== 1) {
    throw new NotificationPreferenceError("Notification preference changed. Refresh before retrying", 409);
  }
  return { updated: true as const };
}

export async function emailChannelEligibility(
  db: NotificationPreferenceDb,
  profileId: number,
  category: NotificationCategory,
) {
  const purpose = consentPurpose[category] ?? null;

  if (isPgQueryable(db)) {
    const row = await db.queryOne<{
      emailVerified: boolean;
      inAppEnabled: boolean;
      emailEnabled: boolean;
      timeZone: string;
      consentGranted: boolean;
    }>(
      `SELECT profile.email_verified AS "emailVerified",
              COALESCE(preference.in_app_enabled, FALSE) AS "inAppEnabled",
              COALESCE(preference.email_enabled, FALSE) AS "emailEnabled",
              COALESCE(preference.time_zone, $1) AS "timeZone",
              CASE
                WHEN $2::text IS NULL THEN TRUE
                ELSE EXISTS (
                  SELECT 1
                  FROM data_consents consent
                  WHERE consent.profile_id = profile.id
                    AND consent.purpose = $2::text
                    AND consent.id = (
                      SELECT MAX(latest.id)
                      FROM data_consents latest
                      WHERE latest.profile_id = profile.id
                        AND latest.purpose = $2::text
                    )
                    AND consent.consent_status = 'granted'
                )
              END AS "consentGranted"
       FROM account_profiles profile
       LEFT JOIN notification_preferences preference
         ON preference.profile_id = profile.id
        AND preference.category = $3
       WHERE profile.id = $4
         AND profile.status = 'active'
       LIMIT 1`,
      [DEFAULT_NOTIFICATION_TIME_ZONE, purpose, category, profileId],
    );
    return formatEligibilityResult(row, category);
  }

  const d1 = assertD1Database(db);
  const row = await d1.prepare(`SELECT profile.email_verified AS emailVerified,
    COALESCE(preference.in_app_enabled,0) AS inAppEnabled,
    COALESCE(preference.email_enabled,0) AS emailEnabled,
    COALESCE(preference.time_zone,'${DEFAULT_NOTIFICATION_TIME_ZONE}') AS timeZone,
    CASE WHEN ? IS NULL THEN 1 ELSE EXISTS(
      SELECT 1 FROM data_consents consent WHERE consent.profile_id=profile.id AND consent.purpose=?
        AND consent.id=(SELECT MAX(latest.id) FROM data_consents latest WHERE latest.profile_id=profile.id AND latest.purpose=?)
        AND consent.consent_status='granted') END AS consentGranted
    FROM account_profiles profile LEFT JOIN notification_preferences preference
      ON preference.profile_id=profile.id AND preference.category=?
    WHERE profile.id=? AND profile.status='active' LIMIT 1`)
    .bind(purpose, purpose, purpose, category, profileId)
    .first<{ emailVerified: number; inAppEnabled: number; emailEnabled: number; timeZone: string; consentGranted: number }>();
  return formatEligibilityResult(row, category);
}

export async function notificationChannelEligibility(
  db: NotificationPreferenceDb,
  profileId: number,
  category: NotificationCategory,
) {
  return emailChannelEligibility(db, profileId, category);
}
