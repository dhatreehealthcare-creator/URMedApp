/**
 * The two reminder switches of the Stock Alerts screen. They apply to the whole pharmacy and are stored
 * in the existing notification_preferences table against the owner's profile. A missing row means on.
 * Switching one off stops new reminders of that kind; existing alerts and stock are untouched.
 */
import type { DbClient } from "../db/client.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";

export const ALERT_SETTING_CATEGORIES = { nearExpiry: "inventory_near_expiry", zeroStock: "inventory_zero_stock" } as const;
export type AlertSetting = keyof typeof ALERT_SETTING_CATEGORIES;
export type AlertSettings = Record<AlertSetting, boolean>;

type SettingsDb = D1Database | DbClient;
const isPg = (db: SettingsDb): db is DbClient => "engine" in db && db.engine === "postgres";

const SELECT = `SELECT preference.category AS category, preference.in_app_enabled AS enabled
  FROM vendors vendor JOIN notification_preferences preference ON preference.profile_id = vendor.profile_id
  WHERE vendor.id = ? AND preference.category IN ('inventory_near_expiry', 'inventory_zero_stock')`;

export async function loadAlertSettings(db: SettingsDb, vendorId: number): Promise<AlertSettings> {
  const rows = isPg(db)
    ? (await db.query<{ category: string; enabled: boolean }>(SELECT.replace("?", "$1"), [vendorId])).rows
    : (await db.prepare(SELECT).bind(vendorId).all<{ category: string; enabled: number }>()).results;
  const on = (category: string) => {
    const row = rows.find((item) => item.category === category);
    return row ? Boolean(row.enabled) : true;
  };
  return { nearExpiry: on(ALERT_SETTING_CATEGORIES.nearExpiry), zeroStock: on(ALERT_SETTING_CATEGORIES.zeroStock) };
}

export async function saveAlertSetting(db: SettingsDb, input: { vendorId: number; actorProfileId: number; setting: AlertSetting; enabled: boolean; requestId?: string }) {
  const { vendorId, actorProfileId, setting, enabled } = input;
  const category = ALERT_SETTING_CATEGORIES[setting];
  const audit = {
    vendorId, actorProfileId, action: "inventory_alert_setting.updated", entityType: "notification_preference",
    entityId: `${vendorId}:${category}`, after: { category, enabled }, requestId: input.requestId ?? "",
  };
  const upsert = `INSERT INTO notification_preferences (profile_id, category, in_app_enabled, email_enabled, sms_enabled, time_zone)
    SELECT profile_id, ?, ?, FALSE, FALSE, 'Asia/Kolkata' FROM vendors WHERE id = ?
    ON CONFLICT (profile_id, category) DO UPDATE SET in_app_enabled = excluded.in_app_enabled,
      version = notification_preferences.version + 1, updated_at = CURRENT_TIMESTAMP`;
  if (isPg(db)) {
    await db.transaction(async (tx) => {
      let index = 0;
      await tx.execute(upsert.replace(/\?/g, () => `$${++index}`), [category, enabled, vendorId]);
      await appendAuditEventInTransaction(tx, audit);
    });
  } else {
    const statement = db.prepare(upsert.replace(/FALSE, FALSE/, "0, 0")).bind(category, enabled ? 1 : 0, vendorId);
    await db.batch([statement, await prepareAuditEventStatement(audit, db)]);
  }
  return loadAlertSettings(db, vendorId);
}
