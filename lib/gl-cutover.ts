import type { DbClient, DbTransaction } from "../db/client.ts";
import { requireIsoDate } from "./date-controls.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import {
  GlDomainError,
  type GlEntityScope,
  prepareAccountingAuditStatement,
  resolveGlScope,
} from "./gl-shared.ts";

export type GlCutoverReadDb = D1Database | DbClient | DbTransaction;

function isPgCutoverDb(db: GlCutoverReadDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export type AccountingMode = "legacy" | "gl";

export type AccountingCutoverConfigRow = {
  id: number;
  entityScope: GlEntityScope;
  vendorId: number | null;
  cutoverDate: string | null;
  glEnabled: number;
  approvedByProfileId: number | null;
  approvalNote: string;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AccountingModeResolution =
  | { mode: "legacy"; glEnabled: false; cutoverDate: null }
  | { mode: "gl"; glEnabled: true; cutoverDate: string };

export type VendorAccountingModeResolution = AccountingModeResolution;
export type PlatformAccountingModeResolution = AccountingModeResolution;

function isMissingCutoverTableError(error: unknown): boolean {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
  if (code === "42P01") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /no such table:\s*accounting_cutover_configs/i.test(message);
}

async function getCutoverConfigForScope(
  db: GlCutoverReadDb,
  entityScope: GlEntityScope,
  vendorId?: number | null,
): Promise<AccountingCutoverConfigRow | null> {
  const scope = resolveGlScope(entityScope, vendorId);
  try {
    if (isPgCutoverDb(db)) {
      const row = scope.entityScope === "vendor"
        ? await db.queryOne<Omit<AccountingCutoverConfigRow, "glEnabled"> & { glEnabled: number | boolean }>(
            `
              SELECT
                id,
                entity_scope AS "entityScope",
                vendor_id AS "vendorId",
                cutover_date AS "cutoverDate",
                gl_enabled AS "glEnabled",
                approved_by_profile_id AS "approvedByProfileId",
                approval_note AS "approvalNote",
                activated_at AS "activatedAt",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
              FROM accounting_cutover_configs
              WHERE entity_scope = 'vendor' AND vendor_id = $1
              LIMIT 1
            `,
            [scope.vendorId],
          )
        : await db.queryOne<Omit<AccountingCutoverConfigRow, "glEnabled"> & { glEnabled: number | boolean }>(
            `
              SELECT
                id,
                entity_scope AS "entityScope",
                vendor_id AS "vendorId",
                cutover_date AS "cutoverDate",
                gl_enabled AS "glEnabled",
                approved_by_profile_id AS "approvedByProfileId",
                approval_note AS "approvalNote",
                activated_at AS "activatedAt",
                created_at AS "createdAt",
                updated_at AS "updatedAt"
              FROM accounting_cutover_configs
              WHERE entity_scope = 'platform' AND vendor_id IS NULL
              LIMIT 1
            `,
          );
      return row ? { ...row, glEnabled: row.glEnabled ? 1 : 0 } : null;
    }

    const d1 = db as D1Database;
    const whereClause =
      scope.entityScope === "vendor"
        ? "entity_scope = 'vendor' AND vendor_id = ?"
        : "entity_scope = 'platform' AND vendor_id IS NULL";
    const stmt = d1.prepare(`
      SELECT
        id,
        entity_scope AS entityScope,
        vendor_id AS vendorId,
        cutover_date AS cutoverDate,
        gl_enabled AS glEnabled,
        approved_by_profile_id AS approvedByProfileId,
        approval_note AS approvalNote,
        activated_at AS activatedAt,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM accounting_cutover_configs
      WHERE ${whereClause}
      LIMIT 1
    `);
    return await (scope.entityScope === "vendor" ? stmt.bind(scope.vendorId) : stmt).first<AccountingCutoverConfigRow>();
  } catch (error) {
    if (isMissingCutoverTableError(error)) {
      return null;
    }
    throw error;
  }
}

async function resolveScopeAccountingMode(
  db: GlCutoverReadDb,
  entityScope: GlEntityScope,
  vendorId: number | null,
  transactionDate?: string,
): Promise<AccountingModeResolution> {
  const config = await getCutoverConfigForScope(db, entityScope, vendorId);
  if (!config || !config.glEnabled) {
    return { mode: "legacy", glEnabled: false, cutoverDate: null };
  }

  const label = entityScope === "vendor" ? "Vendor GL cutover_date" : "Platform GL cutover_date";
  const cutoverDate = requireIsoDate(config.cutoverDate, label);
  if (!cutoverDate) {
    throw new GlDomainError("Active GL cutover configuration is missing a valid cutover_date", 409, "invalid_cutover_config");
  }

  if (transactionDate !== undefined && transactionDate !== "") {
    const normalizedTxDate = requireIsoDate(transactionDate, "Transaction date")!;
    if (normalizedTxDate < cutoverDate) {
      throw new GlDomainError(
        `Transaction date ${normalizedTxDate} precedes active GL cutover date ${cutoverDate}; backdating pre-cutover entries after GL activation is blocked`,
        409,
        "pre_cutover_backdate_blocked",
      );
    }
  }

  return { mode: "gl", glEnabled: true, cutoverDate };
}

/**
 * Fetches the vendor's GL cutover configuration, or `null` if unconfigured.
 * Isolated legacy `:memory:` test schemas lacking `accounting_cutover_configs`
 * resolve as `null` (legacy mode); all unexpected database errors still throw.
 */
export async function getVendorCutoverConfig(
  db: GlCutoverReadDb,
  vendorId: number,
): Promise<AccountingCutoverConfigRow | null> {
  return getCutoverConfigForScope(db, "vendor", vendorId);
}

/**
 * Fetches the platform's singleton GL cutover configuration (`entity_scope = 'platform'`),
 * or `null` if unconfigured or running on an isolated legacy `:memory:` schema.
 */
export async function getPlatformCutoverConfig(db: GlCutoverReadDb): Promise<AccountingCutoverConfigRow | null> {
  return getCutoverConfigForScope(db, "platform", null);
}

/**
 * Determines whether a vendor's operational transactions route to legacy
 * `ledger_entries` or the Stage 2C General Ledger, preventing dual posting and blocking
 * pre-cutover backdating once GL cutover is active.
 */
export async function resolveVendorAccountingMode(
  db: GlCutoverReadDb,
  vendorId: number,
  transactionDate?: string,
): Promise<VendorAccountingModeResolution> {
  return resolveScopeAccountingMode(db, "vendor", vendorId, transactionDate);
}

/**
 * Determines whether the platform entity has active GL cutover enabled (`gl_enabled = 1`)
 * and validates that `transactionDate` does not precede the platform `cutover_date`.
 */
export async function resolvePlatformAccountingMode(
  db: GlCutoverReadDb,
  transactionDate?: string,
): Promise<PlatformAccountingModeResolution> {
  return resolveScopeAccountingMode(db, "platform", null, transactionDate);
}

/**
 * Hard guardrail ensuring no platform-level GL posting executes while platform `gl_enabled = 0`
 * (or backdated prior to the configured platform `cutover_date`).
 */
export async function assertPlatformGlActive(
  db: GlCutoverReadDb,
  transactionDate?: string,
): Promise<{ cutoverDate: string }> {
  const resolved = await resolvePlatformAccountingMode(db, transactionDate);
  if (resolved.mode !== "gl") {
    throw new GlDomainError(
      "Platform General Ledger is disabled (platform gl_enabled = 0)",
      409,
      "platform_gl_disabled",
    );
  }
  return { cutoverDate: resolved.cutoverDate };
}

/**
 * Runtime guardrail confirming an operational event never dual-posts into both
 * legacy `ledger_entries` and GL `journal_entries`.
 */
export function assertNoLegacyDualPosting(mode: AccountingMode, expectedMode: AccountingMode, context: string): void {
  if (mode !== expectedMode) {
    throw new GlDomainError(
      `Accounting routing violation for ${context}: expected ${expectedMode} mode but received ${mode}`,
      500,
      "dual_posting_prevented",
    );
  }
}

async function configureScopeGlCutover(input: {
  db: D1Database;
  entityScope: GlEntityScope;
  vendorId: number | null;
  glEnabled: boolean;
  cutoverDate: string | null;
  actorProfileId: number;
  approvalNote?: string;
  requestId?: string;
}): Promise<AccountingCutoverConfigRow> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  if (!Number.isInteger(input.actorProfileId) || input.actorProfileId < 1) {
    throw new GlDomainError("Only an active company owner/admin may configure GL cutover", 403, "cutover_admin_required");
  }
  const actor = await input.db.prepare(`
    SELECT id, role, status
    FROM account_profiles
    WHERE id = ?
    LIMIT 1
  `).bind(input.actorProfileId).first<{ id: number; role: string; status: string }>();
  if (!actor || actor.status !== "active" || actor.role !== "admin") {
    throw new GlDomainError("Only an active company owner/admin may configure GL cutover", 403, "cutover_admin_required");
  }

  const existing = await getCutoverConfigForScope(input.db, scope.entityScope, scope.vendorId);
  const label = scope.entityScope === "vendor" ? "Vendor GL cutoverDate" : "Platform GL cutoverDate";
  const cleanNote = String(input.approvalNote ?? "").trim().slice(0, 500);
  const cleanCutoverDate = input.glEnabled
    ? requireIsoDate(input.cutoverDate, label)
    : null;

  if (input.glEnabled && !cleanCutoverDate) {
    throw new GlDomainError("Enabling GL cutover requires an explicit YYYY-MM-DD cutoverDate", 400, "missing_cutover_date");
  }
  if (!input.glEnabled && input.cutoverDate !== null && String(input.cutoverDate ?? "").trim() !== "") {
    throw new GlDomainError("Disabled GL cutover must leave cutoverDate empty/null", 400, "invalid_disabled_cutover_date");
  }

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];

  if (!existing) {
    statements.push(
      input.db.prepare(`
        INSERT INTO accounting_cutover_configs (
          entity_scope, vendor_id, cutover_date, gl_enabled,
          approved_by_profile_id, approval_note, activated_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        scope.entityScope,
        scope.vendorId,
        cleanCutoverDate,
        input.glEnabled ? 1 : 0,
        input.actorProfileId,
        cleanNote,
        input.glEnabled ? nowIso : null,
        nowIso,
      ),
    );
  } else {
    statements.push(
      input.db.prepare(`
        UPDATE accounting_cutover_configs
        SET cutover_date = ?,
            gl_enabled = ?,
            approved_by_profile_id = ?,
            approval_note = ?,
            activated_at = COALESCE(activated_at, ?),
            updated_at = ?
        WHERE id = ?
      `).bind(
        cleanCutoverDate,
        input.glEnabled ? 1 : 0,
        input.actorProfileId,
        cleanNote,
        input.glEnabled ? nowIso : null,
        nowIso,
        existing.id,
      ),
    );
  }

  statements.push(
    prepareAccountingAuditStatement(input.db, {
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      actorProfileId: input.actorProfileId,
      action: input.glEnabled ? "gl.cutover.enabled" : "gl.cutover.updated",
      targetTable: "accounting_cutover_configs",
      targetId: existing?.id ?? scope.vendorId ?? 1,
      before: existing
        ? { glEnabled: existing.glEnabled === 1, cutoverDate: existing.cutoverDate }
        : { glEnabled: false, cutoverDate: null },
      after: { glEnabled: input.glEnabled, cutoverDate: cleanCutoverDate },
      reason:
        cleanNote
        || (scope.entityScope === "vendor"
          ? "Vendor GL cutover configuration updated"
          : "Platform GL cutover configuration updated"),
      requestId: input.requestId,
    }),
  );

  try {
    await input.db.batch(statements);
  } catch (error) {
    mapPostingDbError(error);
  }

  const saved = await getCutoverConfigForScope(input.db, scope.entityScope, scope.vendorId);
  if (!saved) {
    throw new GlDomainError("Cutover configuration could not be loaded after save", 500, "cutover_save_failed");
  }
  return saved;
}

/**
 * Inserts or updates a vendor's GL cutover configuration (`gl_enabled = 0 | 1`).
 * Production remains disabled by default until an administrator explicitly configures a CA-approved `cutoverDate`.
 */
export async function configureVendorGlCutover(input: {
  db: D1Database;
  vendorId: number;
  glEnabled: boolean;
  cutoverDate: string | null;
  actorProfileId: number;
  approvalNote?: string;
  requestId?: string;
}): Promise<AccountingCutoverConfigRow> {
  return configureScopeGlCutover({ ...input, entityScope: "vendor" });
}

/**
 * Inserts or updates the platform entity's singleton GL cutover configuration (`gl_enabled = 0 | 1`).
 * Production remains disabled by default until an administrator configures an approved `cutoverDate`.
 */
export async function configurePlatformGlCutover(input: {
  db: D1Database;
  glEnabled: boolean;
  cutoverDate: string | null;
  actorProfileId: number;
  approvalNote?: string;
  requestId?: string;
}): Promise<AccountingCutoverConfigRow> {
  return configureScopeGlCutover({ ...input, entityScope: "platform", vendorId: null });
}
