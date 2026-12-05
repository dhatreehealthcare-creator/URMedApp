import type { DbClient, DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../../lib/auth-server";
import { sha256 } from "../../../../lib/test-auth";
import { isStrictIsoDate } from "../../../../lib/date-controls";

const purposes = new Set(["order_fulfilment", "prescription_processing", "health_reminders", "marketing"]);
const recurrenceRules = new Set(["daily", "weekdays", "weekly"]);
const privateResponseHeaders = { "Cache-Control": "private, no-store" };
const DATA_CONSENT_LOCK_NAMESPACE = 1145261902; // 'DCNS'

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

function dateValue(value: unknown, optional = false) {
  const text = String(value ?? "").trim();
  if (optional && !text) return null;
  if (!isStrictIsoDate(text)) throw new Error("Enter a valid date");
  return text;
}

export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const payload = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(
          async (tx) => {
            const [remindersRes, consentsRes, notificationsRes] = await Promise.all([
              tx.query(
                `
                  SELECT id, medicine_name AS "medicineName", dosage_instructions AS "dosageInstructions",
                    reminder_time AS "reminderTime", start_date AS "startDate", end_date AS "endDate",
                    recurrence_rule AS "recurrenceRule", active, created_at AS "createdAt"
                  FROM pill_reminders
                  WHERE customer_profile_id = $1
                  ORDER BY active DESC, reminder_time, id DESC
                  LIMIT 100
                `,
                [profile.id],
              ),
              tx.query(
                `
                  SELECT purpose, policy_version AS "policyVersion", consent_status AS "consentStatus",
                    granted_at AS "grantedAt", withdrawn_at AS "withdrawnAt", created_at AS "createdAt"
                  FROM data_consents
                  WHERE profile_id = $1 AND id IN (
                    SELECT MAX(id) FROM data_consents WHERE profile_id = $1 GROUP BY purpose
                  )
                  ORDER BY purpose
                `,
                [profile.id],
              ),
              tx.query(
                `
                  SELECT id, notification_type AS "notificationType", severity, title, message,
                    reference_type AS "referenceType", reference_id AS "referenceId",
                    read_at AS "readAt", created_at AS "createdAt"
                  FROM notifications
                  WHERE profile_id = $1
                  ORDER BY CASE WHEN read_at IS NULL THEN 0 ELSE 1 END, id DESC
                  LIMIT 100
                `,
                [profile.id],
              ),
            ]);
            return {
              reminders: remindersRes.rows,
              consents: consentsRes.rows,
              notifications: notificationsRes.rows,
              policyVersion: "URMED-DPDP-2026.1",
            };
          },
          { isolationLevel: "repeatable_read", readOnly: true },
        );
      }

      const db = conn as D1Database;
      const [reminders, consents, notifications] = await Promise.all([
        db.prepare(`SELECT id, medicine_name AS medicineName, dosage_instructions AS dosageInstructions,
          reminder_time AS reminderTime, start_date AS startDate, end_date AS endDate,
          recurrence_rule AS recurrenceRule, active, created_at AS createdAt
          FROM pill_reminders WHERE customer_profile_id = ? ORDER BY active DESC, reminder_time, id DESC LIMIT 100`).bind(profile.id).all(),
        db.prepare(`SELECT purpose, policy_version AS policyVersion, consent_status AS consentStatus,
          granted_at AS grantedAt, withdrawn_at AS withdrawnAt, created_at AS createdAt
          FROM data_consents WHERE profile_id = ? AND id IN (
            SELECT MAX(id) FROM data_consents WHERE profile_id = ? GROUP BY purpose
          ) ORDER BY purpose`).bind(profile.id, profile.id).all(),
        db.prepare(`SELECT id,notification_type AS notificationType,severity,title,message,reference_type AS referenceType,
          reference_id AS referenceId,read_at AS readAt,created_at AS createdAt FROM notifications
          WHERE profile_id=? ORDER BY CASE WHEN read_at IS NULL THEN 0 ELSE 1 END,id DESC LIMIT 100`).bind(profile.id).all(),
      ]);
      return {
        reminders: reminders.results,
        consents: consents.results,
        notifications: notifications.results,
        policyVersion: "URMED-DPDP-2026.1",
      };
    });
    return Response.json(payload, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action ?? "");
    const requestId = request.headers.get("cf-ray") ?? "";

    if (action === "create_reminder") {
      const medicineName = String(body.medicineName ?? "").trim().slice(0, 160);
      const dosage = String(body.dosageInstructions ?? "").trim().slice(0, 300);
      const reminderTime = String(body.reminderTime ?? "").trim();
      const startDate = dateValue(body.startDate)!;
      const endDate = dateValue(body.endDate, true);
      const recurrenceRule = String(body.recurrenceRule ?? "daily");
      if (!medicineName || !/^([01]\d|2[0-3]):[0-5]\d$/.test(reminderTime)) {
        return Response.json({ error: "Medicine and a valid reminder time are required" }, { status: 400 });
      }
      if (!recurrenceRules.has(recurrenceRule)) {
        return Response.json({ error: "Reminder recurrence is invalid" }, { status: 400 });
      }
      if (endDate && endDate < startDate) {
        return Response.json({ error: "End date cannot be before start date" }, { status: 400 });
      }

      await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          await (conn as DbClient).transaction(async (tx) => {
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO pill_reminders (
                  customer_profile_id, medicine_name, dosage_instructions,
                  reminder_time, start_date, end_date, recurrence_rule, active
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
                RETURNING id
              `,
              [profile.id, medicineName, dosage, reminderTime, startDate, endDate, recurrenceRule],
            );
            if (!inserted || !Number.isSafeInteger(inserted.id) || inserted.id < 1) {
              throw new Error("Pill reminder could not be created");
            }
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: "pill_reminder.created",
              entityType: "pill_reminder",
              entityId: inserted.id,
              after: { medicineName, reminderTime, startDate, endDate, recurrenceRule },
              requestId,
            });
          });
          return;
        }

        const db = conn as D1Database;
        const result = await db.prepare(`INSERT INTO pill_reminders (customer_profile_id, medicine_name,
          dosage_instructions, reminder_time, start_date, end_date, recurrence_rule, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1)`).bind(profile.id, medicineName, dosage, reminderTime, startDate, endDate, recurrenceRule).run();
        await appendAuditEvent({
          actorProfileId: profile.id,
          action: "pill_reminder.created",
          entityType: "pill_reminder",
          entityId: Number(result.meta.last_row_id),
          after: { medicineName, reminderTime, startDate, endDate, recurrenceRule },
          requestId,
        }, db);
      });
      return Response.json({ created: true }, { status: 201, headers: privateResponseHeaders });
    }

    if (action === "update_reminder") {
      const id = Number(body.id);
      const medicineName = String(body.medicineName ?? "").trim().slice(0, 160);
      const dosage = String(body.dosageInstructions ?? "").trim().slice(0, 300);
      const reminderTime = String(body.reminderTime ?? "").trim();
      const startDate = dateValue(body.startDate)!;
      const endDate = dateValue(body.endDate, true);
      const recurrenceRule = String(body.recurrenceRule ?? "daily");
      const activeSpecified = body.active !== undefined;
      const activeValue = body.active ? 1 : 0;
      if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Reminder is invalid" }, { status: 400 });
      if (!medicineName || !/^([01]\d|2[0-3]):[0-5]\d$/.test(reminderTime)) {
        return Response.json({ error: "Medicine and a valid reminder time are required" }, { status: 400 });
      }
      if (!recurrenceRules.has(recurrenceRule)) return Response.json({ error: "Reminder recurrence is invalid" }, { status: 400 });
      if (endDate && endDate < startDate) return Response.json({ error: "End date cannot be before start date" }, { status: 400 });

      const found = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          return (conn as DbClient).transaction(async (tx) => {
            const before = await tx.queryOne<Record<string, unknown>>(
              `
                SELECT id, medicine_name AS "medicineName", dosage_instructions AS "dosageInstructions",
                  reminder_time AS "reminderTime", start_date AS "startDate", end_date AS "endDate",
                  recurrence_rule AS "recurrenceRule", active
                FROM pill_reminders
                WHERE id = $1 AND customer_profile_id = $2
                FOR UPDATE
              `,
              [id, profile.id],
            );
            if (!before) return false;
            const nextActive = activeSpecified ? Boolean(body.active) : Boolean(before.active);
            const updated = await tx.execute(
              `
                UPDATE pill_reminders
                SET medicine_name = $1, dosage_instructions = $2, reminder_time = $3,
                  start_date = $4, end_date = $5, recurrence_rule = $6, active = $7
                WHERE id = $8 AND customer_profile_id = $9
              `,
              [medicineName, dosage, reminderTime, startDate, endDate, recurrenceRule, nextActive, id, profile.id],
            );
            if (!updated.rowCount) return false;
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: "pill_reminder.updated",
              entityType: "pill_reminder",
              entityId: id,
              before,
              after: { medicineName, dosageInstructions: dosage, reminderTime, startDate, endDate, recurrenceRule, active: nextActive },
              requestId,
            });
            return true;
          });
        }

        const db = conn as D1Database;
        const before = await db.prepare(`SELECT id, medicine_name AS medicineName, dosage_instructions AS dosageInstructions,
          reminder_time AS reminderTime, start_date AS startDate, end_date AS endDate, recurrence_rule AS recurrenceRule, active
          FROM pill_reminders WHERE id = ? AND customer_profile_id = ? LIMIT 1`)
          .bind(id, profile.id).first<Record<string, unknown>>();
        if (!before) return false;
        const nextActive = activeSpecified ? activeValue : Number(before.active ? 1 : 0);
        const result = await db.prepare(`UPDATE pill_reminders
          SET medicine_name = ?, dosage_instructions = ?, reminder_time = ?, start_date = ?, end_date = ?, recurrence_rule = ?, active = ?
          WHERE id = ? AND customer_profile_id = ?`)
          .bind(medicineName, dosage, reminderTime, startDate, endDate, recurrenceRule, nextActive, id, profile.id).run();
        if (!result.meta.changes) return false;
        await appendAuditEvent({
          actorProfileId: profile.id,
          action: "pill_reminder.updated",
          entityType: "pill_reminder",
          entityId: id,
          before,
          after: { medicineName, dosageInstructions: dosage, reminderTime, startDate, endDate, recurrenceRule, active: Boolean(nextActive) },
          requestId,
        }, db);
        return true;
      });
      if (!found) return Response.json({ error: "Reminder not found" }, { status: 404 });
      return Response.json({ updated: true }, { headers: privateResponseHeaders });
    }

    if (action === "delete_reminder") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Reminder is invalid" }, { status: 400 });
      const deleted = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          return (conn as DbClient).transaction(async (tx) => {
            const before = await tx.queryOne<Record<string, unknown>>(
              `
                DELETE FROM pill_reminders
                WHERE id = $1 AND customer_profile_id = $2
                RETURNING id, medicine_name AS "medicineName", reminder_time AS "reminderTime"
              `,
              [id, profile.id],
            );
            if (!before) return false;
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: "pill_reminder.deleted",
              entityType: "pill_reminder",
              entityId: id,
              before,
              requestId,
            });
            return true;
          });
        }

        const db = conn as D1Database;
        const before = await db.prepare(`SELECT id, medicine_name AS medicineName, reminder_time AS reminderTime
          FROM pill_reminders WHERE id = ? AND customer_profile_id = ? LIMIT 1`)
          .bind(id, profile.id).first<Record<string, unknown>>();
        if (!before) return false;
        const result = await db.prepare("DELETE FROM pill_reminders WHERE id = ? AND customer_profile_id = ?").bind(id, profile.id).run();
        if (!result.meta.changes) return false;
        await appendAuditEvent({
          actorProfileId: profile.id,
          action: "pill_reminder.deleted",
          entityType: "pill_reminder",
          entityId: id,
          before,
          requestId,
        }, db);
        return true;
      });
      if (!deleted) return Response.json({ error: "Reminder not found" }, { status: 404 });
      return Response.json({ deleted: true }, { headers: privateResponseHeaders });
    }

    if (action === "toggle_reminder") {
      const id = Number(body.id);
      const activeBool = Boolean(body.active);
      const active = activeBool ? 1 : 0;
      if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Reminder is invalid" }, { status: 400 });
      const updated = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          return (conn as DbClient).transaction(async (tx) => {
            const row = await tx.queryOne<{ id: number }>(
              `
                UPDATE pill_reminders
                SET active = $1
                WHERE id = $2 AND customer_profile_id = $3
                RETURNING id
              `,
              [activeBool, id, profile.id],
            );
            if (!row) return false;
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: activeBool ? "pill_reminder.enabled" : "pill_reminder.disabled",
              entityType: "pill_reminder",
              entityId: id,
              after: { active: activeBool },
              requestId,
            });
            return true;
          });
        }

        const db = conn as D1Database;
        const result = await db.prepare("UPDATE pill_reminders SET active = ? WHERE id = ? AND customer_profile_id = ?").bind(active, id, profile.id).run();
        if (!result.meta.changes) return false;
        await appendAuditEvent({
          actorProfileId: profile.id,
          action: active ? "pill_reminder.enabled" : "pill_reminder.disabled",
          entityType: "pill_reminder",
          entityId: id,
          after: { active: Boolean(active) },
          requestId,
        }, db);
        return true;
      });
      if (!updated) return Response.json({ error: "Reminder not found" }, { status: 404 });
      return Response.json({ updated: true }, { headers: privateResponseHeaders });
    }

    if (action === "consent") {
      const purpose = String(body.purpose ?? "");
      const granted = Boolean(body.granted);
      if (!purposes.has(purpose)) return Response.json({ error: "Consent purpose is invalid" }, { status: 400 });
      const ipHash = await sha256(request.headers.get("cf-connecting-ip") ?? "unavailable");

      await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          await (conn as DbClient).transaction(async (tx) => {
            await tx.execute(
              "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
              [DATA_CONSENT_LOCK_NAMESPACE, `${profile.id}:${purpose}`],
            );
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO data_consents (
                  profile_id, purpose, policy_version, consent_status,
                  captured_ip_hash, granted_at, withdrawn_at
                )
                VALUES (
                  $1, $2, 'URMED-DPDP-2026.1', $3, $4,
                  CASE WHEN $5::boolean THEN CURRENT_TIMESTAMP ELSE NULL END,
                  CASE WHEN $5::boolean THEN NULL ELSE CURRENT_TIMESTAMP END
                )
                RETURNING id
              `,
              [profile.id, purpose, granted ? "granted" : "withdrawn", ipHash, granted],
            );
            if (!inserted || !Number.isSafeInteger(inserted.id) || inserted.id < 1) {
              throw new Error("Consent record could not be saved");
            }
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: granted ? "consent.granted" : "consent.withdrawn",
              entityType: "data_consent",
              entityId: purpose,
              after: { purpose, granted, policyVersion: "URMED-DPDP-2026.1" },
              requestId,
            });
          });
          return;
        }

        const db = conn as D1Database;
        await db.prepare(`INSERT INTO data_consents (profile_id, purpose, policy_version, consent_status,
          captured_ip_hash, granted_at, withdrawn_at) VALUES (?, ?, 'URMED-DPDP-2026.1', ?, ?,
          CASE WHEN ? THEN CURRENT_TIMESTAMP END, CASE WHEN ? THEN NULL ELSE CURRENT_TIMESTAMP END)`)
          .bind(profile.id, purpose, granted ? "granted" : "withdrawn", ipHash, granted ? 1 : 0, granted ? 1 : 0).run();
        await appendAuditEvent({
          actorProfileId: profile.id,
          action: granted ? "consent.granted" : "consent.withdrawn",
          entityType: "data_consent",
          entityId: purpose,
          after: { purpose, granted, policyVersion: "URMED-DPDP-2026.1" },
          requestId,
        }, db);
      });
      return Response.json({ updated: true }, { headers: privateResponseHeaders });
    }

    if (action === "read_notification") {
      const id = Number(body.id);
      if (!Number.isInteger(id)) return Response.json({ error: "Notification is invalid" }, { status: 400 });
      const updated = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          return (conn as DbClient).transaction(async (tx) => {
            const row = await tx.queryOne<{ id: number }>(
              `
                UPDATE notifications
                SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
                WHERE id = $1 AND profile_id = $2
                RETURNING id
              `,
              [id, profile.id],
            );
            return Boolean(row);
          });
        }

        const db = conn as D1Database;
        const result = await db.prepare(`UPDATE notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE id=? AND profile_id=?`).bind(id, profile.id).run();
        return Boolean(result.meta.changes);
      });
      if (!updated) return Response.json({ error: "Notification not found" }, { status: 404 });
      return Response.json({ updated: true }, { headers: privateResponseHeaders });
    }

    return Response.json({ error: "Safety action is invalid" }, { status: 400 });
  } catch (error) {
    if (error instanceof Error && /valid date/i.test(error.message)) return Response.json({ error: error.message }, { status: 400 });
    return errorResponse(error);
  }
}
