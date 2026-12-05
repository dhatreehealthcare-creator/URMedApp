import { requireIsoDate } from "./date-controls.ts";
import {
  GlDomainError,
  type GlEntityScope,
  isUniqueConstraintError,
  prepareAccountingAuditStatement,
  resolveGlScope,
} from "./gl-shared.ts";

export type AccountingPeriodStatus = "open" | "soft_closed" | "closed";

export type AccountingPeriodRow = {
  id: number;
  entityScope: GlEntityScope;
  vendorId: number | null;
  fiscalYear: string;
  periodCode: string;
  startDate: string;
  endDate: string;
  status: AccountingPeriodStatus;
  softClosedAt: string | null;
  softClosedByProfileId: number | null;
  closedAt: string | null;
  closedByProfileId: number | null;
  reopenedAt: string | null;
  reopenedByProfileId: number | null;
  reopenReason: string;
  closingJournalEntryId: number | null;
  createdByProfileId: number | null;
  createdAt: string;
};

const PERIOD_CODE_RE = /^(\d{4})-(\d{2})$/;

const PERIOD_SELECT = `
  SELECT
    id,
    entity_scope AS entityScope,
    vendor_id AS vendorId,
    fiscal_year AS fiscalYear,
    period_code AS periodCode,
    start_date AS startDate,
    end_date AS endDate,
    status,
    soft_closed_at AS softClosedAt,
    soft_closed_by_profile_id AS softClosedByProfileId,
    closed_at AS closedAt,
    closed_by_profile_id AS closedByProfileId,
    reopened_at AS reopenedAt,
    reopened_by_profile_id AS reopenedByProfileId,
    reopen_reason AS reopenReason,
    closing_journal_entry_id AS closingJournalEntryId,
    created_by_profile_id AS createdByProfileId,
    created_at AS createdAt
  FROM accounting_periods
`;

export function parsePeriodCode(periodCode: string): { periodCode: string; year: number; month: number } {
  const normalized = String(periodCode ?? "").trim();
  const match = PERIOD_CODE_RE.exec(normalized);
  if (!match) {
    throw new GlDomainError("Accounting periodCode must follow YYYY-MM", 400, "period_invalid_code");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) {
    throw new GlDomainError("Accounting periodCode month or year is out of range", 400, "period_invalid_code");
  }
  return { periodCode: normalized, year, month };
}

/**
 * Computes Indian Financial Year label (April 1 – March 31) for a YYYY-MM period code.
 */
export function fiscalYearForPeriodCode(periodCode: string): string {
  const { year, month } = parsePeriodCode(periodCode);
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, "0");
  return `FY${startYear}-${endShort}`;
}

export function defaultMonthDateRange(periodCode: string): { startDate: string; endDate: string } {
  const { year, month } = parsePeriodCode(periodCode);
  const startDate = `${periodCode}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const endDate = `${periodCode}-${String(lastDay).padStart(2, "0")}`;
  return { startDate, endDate };
}

export async function getAccountingPeriodById(
  db: D1Database,
  periodId: number,
  scope?: { entityScope: GlEntityScope; vendorId: number | null },
): Promise<AccountingPeriodRow | null> {
  if (!Number.isInteger(periodId) || periodId < 1) return null;
  if (!scope) {
    return await db.prepare(`${PERIOD_SELECT} WHERE id = ?`).bind(periodId).first<AccountingPeriodRow>();
  }
  return await db.prepare(`
    ${PERIOD_SELECT}
    WHERE id = ? AND entity_scope = ? AND vendor_id IS ?
  `).bind(periodId, scope.entityScope, scope.vendorId).first<AccountingPeriodRow>();
}

export async function listAccountingPeriods(
  db: D1Database,
  input: {
    entityScope: GlEntityScope;
    vendorId?: number | null;
    status?: AccountingPeriodStatus;
  },
): Promise<AccountingPeriodRow[]> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  const clauses = ["entity_scope = ?", "vendor_id IS ?"];
  const params: unknown[] = [scope.entityScope, scope.vendorId];
  if (input.status) {
    if (!["open", "soft_closed", "closed"].includes(input.status)) {
      throw new GlDomainError("Accounting period status filter is invalid", 400, "period_invalid_status");
    }
    clauses.push("status = ?");
    params.push(input.status);
  }
  const result = await db.prepare(`
    ${PERIOD_SELECT}
    WHERE ${clauses.join(" AND ")}
    ORDER BY start_date DESC, id DESC
  `).bind(...params).all<AccountingPeriodRow>();
  return result.results ?? [];
}

export async function resolvePeriodForDate(
  db: D1Database,
  input: {
    entityScope: GlEntityScope;
    vendorId: number | null;
    entryDate: string;
  },
): Promise<AccountingPeriodRow | null> {
  return await db.prepare(`
    ${PERIOD_SELECT}
    WHERE entity_scope = ?
      AND vendor_id IS ?
      AND ? BETWEEN start_date AND end_date
    LIMIT 1
  `).bind(input.entityScope, input.vendorId, input.entryDate).first<AccountingPeriodRow>();
}

export function assertPeriodAllowsEntryType(
  period: AccountingPeriodRow | null,
  entryType: "system_posting" | "opening_balance" | "manual_adjustment" | "reversal" | "period_close",
  entryDate: string,
): asserts period is AccountingPeriodRow {
  if (!period) {
    throw new GlDomainError(
      `No accounting period exists covering ${entryDate}`,
      409,
      "accounting_period_missing",
    );
  }
  if (period.status === "closed") {
    throw new GlDomainError(
      `Accounting period ${period.periodCode} is closed and rejects all postings`,
      409,
      "accounting_period_closed",
    );
  }
  if (period.status === "soft_closed" && entryType === "system_posting") {
    throw new GlDomainError(
      `Accounting period ${period.periodCode} is soft-closed; routine system postings are blocked`,
      409,
      "accounting_period_soft_closed",
    );
  }
}

export async function createAccountingPeriod(input: {
  db: D1Database;
  entityScope: GlEntityScope;
  vendorId?: number | null;
  periodCode: string;
  startDate?: string;
  endDate?: string;
  actorProfileId: number;
  requestId?: string;
}): Promise<AccountingPeriodRow> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  const { periodCode } = parsePeriodCode(input.periodCode);
  const defaults = defaultMonthDateRange(periodCode);
  const startDate = input.startDate ? requireIsoDate(input.startDate, "Period startDate")! : defaults.startDate;
  const endDate = input.endDate ? requireIsoDate(input.endDate, "Period endDate")! : defaults.endDate;

  if (startDate > endDate) {
    throw new GlDomainError("Accounting period startDate must be on or before endDate", 400, "period_invalid_range");
  }
  if (!startDate.startsWith(`${periodCode}-`) || !endDate.startsWith(`${periodCode}-`)) {
    throw new GlDomainError(
      `Period dates [${startDate} .. ${endDate}] must fall inside month ${periodCode}`,
      400,
      "period_range_month_mismatch",
    );
  }

  if (scope.entityScope === "vendor") {
    const vendor = await input.db.prepare("SELECT id FROM vendors WHERE id = ?").bind(scope.vendorId).first<{ id: number }>();
    if (!vendor) {
      throw new GlDomainError("Vendor was not found", 404, "vendor_not_found");
    }
  }

  const overlap = await input.db.prepare(`
    SELECT id, period_code AS periodCode
    FROM accounting_periods
    WHERE entity_scope = ?
      AND vendor_id IS ?
      AND (
        period_code = ?
        OR NOT (? < start_date OR ? > end_date)
      )
    LIMIT 1
  `).bind(scope.entityScope, scope.vendorId, periodCode, endDate, startDate).first<{ id: number; periodCode: string }>();

  if (overlap) {
    throw new GlDomainError(
      `Accounting period ${periodCode} overlaps or duplicates existing period ${overlap.periodCode}`,
      409,
      "accounting_period_overlap",
    );
  }

  const fiscalYear = fiscalYearForPeriodCode(periodCode);
  try {
    const insert = await input.db.prepare(`
      INSERT INTO accounting_periods (
        entity_scope, vendor_id, fiscal_year, period_code, start_date, end_date,
        status, created_by_profile_id
      )
      VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
    `).bind(
      scope.entityScope,
      scope.vendorId,
      fiscalYear,
      periodCode,
      startDate,
      endDate,
      input.actorProfileId,
    ).run();

    const periodId = Number(insert.meta?.last_row_id ?? 0);
    const created = await getAccountingPeriodById(input.db, periodId, scope);
    if (!created) {
      throw new GlDomainError("Created accounting period could not be loaded", 500, "period_create_failed");
    }

    await prepareAccountingAuditStatement(input.db, {
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      actorProfileId: input.actorProfileId,
      action: "period.created",
      targetTable: "accounting_periods",
      targetId: created.id,
      before: {},
      after: {
        fiscalYear: created.fiscalYear,
        periodCode: created.periodCode,
        startDate: created.startDate,
        endDate: created.endDate,
        status: created.status,
      },
      reason: `Opened accounting period ${created.periodCode} (${created.fiscalYear})`,
      requestId: input.requestId,
    }).run();

    return created;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error ?? "");
    if (isUniqueConstraintError(error) || /accounting_period_overlap/i.test(msg)) {
      throw new GlDomainError(
        `Accounting period ${periodCode} already exists or overlaps an active range`,
        409,
        "accounting_period_overlap",
      );
    }
    throw error;
  }
}

export async function transitionAccountingPeriodStatus(input: {
  db: D1Database;
  periodId: number;
  entityScope: GlEntityScope;
  vendorId?: number | null;
  targetStatus: AccountingPeriodStatus;
  reason?: string;
  actorProfileId: number;
  requestId?: string;
}): Promise<AccountingPeriodRow> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  if (!Number.isInteger(input.periodId) || input.periodId < 1) {
    throw new GlDomainError("Accounting period identifier is invalid", 400, "period_invalid_id");
  }
  if (!["open", "soft_closed", "closed"].includes(input.targetStatus)) {
    throw new GlDomainError("Target period status must be open, soft_closed, or closed", 400, "period_invalid_status");
  }

  const existing = await getAccountingPeriodById(input.db, input.periodId, scope);
  if (!existing) {
    throw new GlDomainError("Accounting period was not found", 404, "period_not_found");
  }
  if (existing.status === input.targetStatus) {
    throw new GlDomainError(
      `Accounting period ${existing.periodCode} is already ${existing.status}`,
      409,
      "period_status_unchanged",
    );
  }

  const reason = String(input.reason ?? "").trim();
  const isReopenFromClosed = existing.status === "closed" && input.targetStatus !== "closed";
  if (isReopenFromClosed) {
    const actor = await input.db.prepare(`
      SELECT id, role, status
      FROM account_profiles
      WHERE id = ?
      LIMIT 1
    `).bind(input.actorProfileId).first<{ id: number; role: string; status: string }>();
    if (!actor || actor.status !== "active" || actor.role !== "admin") {
      throw new GlDomainError(
        "Only an active company owner/admin may reopen a closed accounting period",
        403,
        "period_reopen_forbidden",
      );
    }
    if (reason.length < 5) {
      throw new GlDomainError(
        "Reopening a closed accounting period requires an explicit reason (minimum 5 characters)",
        400,
        "period_reopen_reason_required",
      );
    }
  }

  if (input.targetStatus === "closed") {
    const draftCount = await input.db.prepare(`
      SELECT COUNT(*) AS count
      FROM journal_entries
      WHERE period_id = ? AND status = 'draft'
    `).bind(existing.id).first<{ count: number }>();
    if (Number(draftCount?.count ?? 0) > 0) {
      throw new GlDomainError(
        `Cannot close period ${existing.periodCode} while draft journal entries remain open`,
        409,
        "period_has_draft_journals",
      );
    }
  }

  const nowIso = new Date().toISOString();
  const updateStmt = input.targetStatus === "soft_closed"
    ? input.db.prepare(`
        UPDATE accounting_periods
        SET status = 'soft_closed',
            soft_closed_at = ?,
            soft_closed_by_profile_id = ?,
            reopened_at = CASE WHEN status = 'closed' THEN ? ELSE reopened_at END,
            reopened_by_profile_id = CASE WHEN status = 'closed' THEN ? ELSE reopened_by_profile_id END,
            reopen_reason = CASE WHEN status = 'closed' THEN ? ELSE reopen_reason END
        WHERE id = ? AND status = ?
      `).bind(nowIso, input.actorProfileId, nowIso, input.actorProfileId, reason, existing.id, existing.status)
    : input.targetStatus === "closed"
      ? input.db.prepare(`
          UPDATE accounting_periods
          SET status = 'closed',
              closed_at = ?,
              closed_by_profile_id = ?
          WHERE id = ? AND status = ?
        `).bind(nowIso, input.actorProfileId, existing.id, existing.status)
      : input.db.prepare(`
          UPDATE accounting_periods
          SET status = 'open',
              reopened_at = ?,
              reopened_by_profile_id = ?,
              reopen_reason = ?
          WHERE id = ? AND status = ?
        `).bind(nowIso, input.actorProfileId, reason || existing.reopenReason, existing.id, existing.status);

  const auditAction = isReopenFromClosed
    ? "period.reopened"
    : input.targetStatus === "soft_closed"
      ? "period.soft_closed"
      : input.targetStatus === "closed"
        ? "period.closed"
        : "period.reopened_from_soft_closed";

  await input.db.batch([
    updateStmt,
    prepareAccountingAuditStatement(input.db, {
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      actorProfileId: input.actorProfileId,
      action: auditAction,
      targetTable: "accounting_periods",
      targetId: existing.id,
      before: { status: existing.status, periodCode: existing.periodCode },
      after: { status: input.targetStatus, periodCode: existing.periodCode },
      reason: reason || `Period ${existing.periodCode} transitioned ${existing.status} -> ${input.targetStatus}`,
      requestId: input.requestId,
    }),
  ]);

  const updated = await getAccountingPeriodById(input.db, existing.id, scope);
  if (!updated || updated.status !== input.targetStatus) {
    throw new GlDomainError("Accounting period status transition conflicted with a concurrent update", 409, "period_transition_conflict");
  }
  return updated;
}
