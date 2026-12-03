import type { DbClient, DbTransaction } from "../db/client.ts";
import { istDateString, requireIsoDate } from "./date-controls.ts";
import { assertPlatformGlActive } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import {
  buildRequestFingerprint,
  GlDomainError,
  insertPgAccountingAudit,
  isPgDb,
  isUniqueConstraintError,
  prepareAccountingAuditStatement,
  runInOptionalPgReadOnly,
  runInOptionalPgTransaction,
} from "./gl-shared.ts";
import { allocateEntityId } from "./sequence.ts";
import {
  assertPlatformPeriodOpen,
  type CodDepositMode,
  codDepositDebitAccountCode,
  prepareCodDiscrepancyResolutionGlStatements,
  prepareCodVerificationGlStatements,
} from "./cod-gl.ts";

export type CodCustodyDb = D1Database | DbClient | DbTransaction;

function isPolicyBlockedFlag(raw: unknown): boolean {
  return raw === true || Number(raw) === 1;
}

export const DEFAULT_MAX_COD_CUSTODY_PAISE = 2_500_000;
export const DEFAULT_MAX_REMITTANCE_AGE_HOURS = 48;
const VALID_DEPOSIT_MODES = new Set<CodDepositMode>([
  "bank_deposit",
  "upi_transfer",
  "neft_imps",
  "company_cash_office",
]);
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export type CodCustodyPolicyRow = {
  id: number;
  agentId: number | null;
  maxCodCustodyPaise: number;
  maxRemittanceAgeHours: number;
  autoBlockDispatch: boolean;
  updatedAt: string;
};

export type RiderCustodyAlertSummary = {
  agentId: number;
  agentName: string;
  vehicleNumber: string;
  availabilityStatus: string;
  unremittedCashPaise: number;
  pendingVerificationPaise: number;
  openShortagePaise: number;
  openingBalance1120Paise: number;
  gl1120BalancePaise: number;
  totalCollectedPaise: number;
  oldestUnremittedCollectedAt: string | null;
  oldestUnremittedAgeHours: number;
  maxCodCustodyPaise: number;
  maxRemittanceAgeHours: number;
  autoBlockDispatch: boolean;
  custodyLimitBreached: boolean;
  remittanceSlaBreached: boolean;
  reconciled: boolean;
};

function formatCodDocNumber(prefix: string, dateIso: string, id: number): string {
  return `${prefix}-${dateIso.replaceAll("-", "")}-${id}`;
}

function validateIdempotencyKey(raw: unknown, label = "idempotencyKey"): string {
  const key = String(raw ?? "").trim();
  if (!IDEMPOTENCY_KEY_RE.test(key)) {
    throw new GlDomainError(
      `${label} must be 8–128 characters [A-Za-z0-9._:-]`,
      400,
      "cod_invalid_idempotency_key",
    );
  }
  return key;
}

function parseNonEmptyText(raw: unknown, label: string, minLen: number, maxLen: number): string {
  const value = String(raw ?? "").trim().slice(0, maxLen);
  if (value.length < minLen) {
    throw new GlDomainError(`${label} must be at least ${minLen} characters`, 400, "cod_invalid_text");
  }
  return value;
}

function parseDepositMode(raw: unknown): CodDepositMode {
  const mode = String(raw ?? "").trim().toLowerCase() as CodDepositMode;
  if (!VALID_DEPOSIT_MODES.has(mode)) {
    throw new GlDomainError(
      "depositMode must be bank_deposit, upi_transfer, neft_imps, or company_cash_office",
      400,
      "cod_invalid_deposit_mode",
    );
  }
  return mode;
}

function ageHoursSince(isoOrSqlTimestamp: string | null, nowMs = Date.now()): number {
  if (!isoOrSqlTimestamp) return 0;
  const trimmed = isoOrSqlTimestamp.trim().replace(/([+-]\d{2})$/, "$1:00");
  const withT = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  const hasTz = /(Z|[+-]\d{2}(?::?\d{2})?)$/i.test(withT);
  const normalized = hasTz ? withT : `${withT}Z`;
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed) || parsed >= nowMs) return 0;
  return Math.round(((nowMs - parsed) / 3_600_000) * 10) / 10;
}

/**
 * Resolves effective COD custody threshold policy for an agent (agent override -> platform default).
 */
export async function getCodCustodyPolicy(
  db: CodCustodyDb,
  agentId: number | null = null,
): Promise<CodCustodyPolicyRow> {
  if (isPgDb(db)) {
    if (agentId !== null) {
      const specific = await db.queryOne<{
        id: number;
        agentId: number | null;
        maxCodCustodyPaise: number;
        maxRemittanceAgeHours: number;
        autoBlockDispatch: boolean | number;
        updatedAt: string;
      }>(
        `
          SELECT id, agent_id AS "agentId",
            max_cod_custody_paise AS "maxCodCustodyPaise",
            max_remittance_age_hours AS "maxRemittanceAgeHours",
            auto_block_dispatch AS "autoBlockDispatch",
            updated_at::text AS "updatedAt"
          FROM cod_custody_policies
          WHERE agent_id = $1
          LIMIT 1
        `,
        [agentId],
      );
      if (specific) {
        return {
          id: Number(specific.id),
          agentId: specific.agentId === null ? null : Number(specific.agentId),
          maxCodCustodyPaise: Number(specific.maxCodCustodyPaise),
          maxRemittanceAgeHours: Number(specific.maxRemittanceAgeHours),
          autoBlockDispatch: isPolicyBlockedFlag(specific.autoBlockDispatch),
          updatedAt: specific.updatedAt,
        };
      }
    }

    const def = await db.queryOne<{
      id: number;
      agentId: number | null;
      maxCodCustodyPaise: number;
      maxRemittanceAgeHours: number;
      autoBlockDispatch: boolean | number;
      updatedAt: string;
    }>(
      `
        SELECT id, agent_id AS "agentId",
          max_cod_custody_paise AS "maxCodCustodyPaise",
          max_remittance_age_hours AS "maxRemittanceAgeHours",
          auto_block_dispatch AS "autoBlockDispatch",
          updated_at::text AS "updatedAt"
        FROM cod_custody_policies
        WHERE agent_id IS NULL
        LIMIT 1
      `,
    );

    if (!def) {
      return {
        id: 0,
        agentId: null,
        maxCodCustodyPaise: DEFAULT_MAX_COD_CUSTODY_PAISE,
        maxRemittanceAgeHours: DEFAULT_MAX_REMITTANCE_AGE_HOURS,
        autoBlockDispatch: false,
        updatedAt: new Date().toISOString(),
      };
    }
    return {
      id: Number(def.id),
      agentId: def.agentId === null ? null : Number(def.agentId),
      maxCodCustodyPaise: Number(def.maxCodCustodyPaise),
      maxRemittanceAgeHours: Number(def.maxRemittanceAgeHours),
      autoBlockDispatch: isPolicyBlockedFlag(def.autoBlockDispatch),
      updatedAt: def.updatedAt,
    };
  }

  if (agentId !== null) {
    const specific = await db.prepare(`
      SELECT id, agent_id AS agentId,
        max_cod_custody_paise AS maxCodCustodyPaise,
        max_remittance_age_hours AS maxRemittanceAgeHours,
        auto_block_dispatch AS autoBlockDispatch,
        updated_at AS updatedAt
      FROM cod_custody_policies
      WHERE agent_id = ?
      LIMIT 1
    `).bind(agentId).first<{
      id: number; agentId: number | null; maxCodCustodyPaise: number;
      maxRemittanceAgeHours: number; autoBlockDispatch: number; updatedAt: string;
    }>();
    if (specific) {
      return {
        ...specific,
        autoBlockDispatch: Number(specific.autoBlockDispatch) === 1,
      };
    }
  }

  const def = await db.prepare(`
    SELECT id, agent_id AS agentId,
      max_cod_custody_paise AS maxCodCustodyPaise,
      max_remittance_age_hours AS maxRemittanceAgeHours,
      auto_block_dispatch AS autoBlockDispatch,
      updated_at AS updatedAt
    FROM cod_custody_policies
    WHERE agent_id IS NULL
    LIMIT 1
  `).first<{
    id: number; agentId: number | null; maxCodCustodyPaise: number;
    maxRemittanceAgeHours: number; autoBlockDispatch: number; updatedAt: string;
  }>();

  if (!def) {
    return {
      id: 0,
      agentId: null,
      maxCodCustodyPaise: DEFAULT_MAX_COD_CUSTODY_PAISE,
      maxRemittanceAgeHours: DEFAULT_MAX_REMITTANCE_AGE_HOURS,
      autoBlockDispatch: false,
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    ...def,
    autoBlockDispatch: Number(def.autoBlockDispatch) === 1,
  };
}

/**
 * Updates platform default or per-agent COD custody threshold policy (`COD-OD-09`).
 * Auto-dispatch blocking remains disabled (`false`) by default unless explicitly set.
 */
export async function upsertCodCustodyPolicy(input: {
  db: CodCustodyDb;
  actorProfileId: number;
  agentId?: number | null;
  maxCodCustodyPaise: number;
  maxRemittanceAgeHours: number;
  autoBlockDispatch?: boolean;
  reason?: string;
  requestId?: string;
}): Promise<CodCustodyPolicyRow> {
  const agentId = input.agentId === undefined || input.agentId === null ? null : Number(input.agentId);
  if (agentId !== null && (!Number.isInteger(agentId) || agentId < 1)) {
    throw new GlDomainError("agentId must be a valid delivery agent ID", 400, "cod_invalid_agent_id");
  }
  if (!Number.isInteger(input.maxCodCustodyPaise) || input.maxCodCustodyPaise < 0) {
    throw new GlDomainError("maxCodCustodyPaise must be a non-negative integer", 400, "cod_invalid_policy_cap");
  }
  if (!Number.isInteger(input.maxRemittanceAgeHours) || input.maxRemittanceAgeHours < 1 || input.maxRemittanceAgeHours > 720) {
    throw new GlDomainError("maxRemittanceAgeHours must be between 1 and 720 hours", 400, "cod_invalid_policy_sla");
  }
  const autoBlockBool = input.autoBlockDispatch === true;

  if (isPgDb(input.db)) {
    return runInOptionalPgTransaction(input.db, async (tx) => {
      if (agentId !== null) {
        const agent = await tx.queryOne<{ id: number }>(
          `SELECT id FROM delivery_agents WHERE id = $1 LIMIT 1`,
          [agentId],
        );
        if (!agent) {
          throw new GlDomainError("Delivery agent not found", 404, "cod_agent_not_found");
        }
      }

      const existing = agentId === null
        ? await tx.queryOne<{
            id: number;
            maxCodCustodyPaise: number;
            maxRemittanceAgeHours: number;
            autoBlockDispatch: boolean;
          }>(
            `
              SELECT id, max_cod_custody_paise AS "maxCodCustodyPaise",
                max_remittance_age_hours AS "maxRemittanceAgeHours",
                auto_block_dispatch AS "autoBlockDispatch"
              FROM cod_custody_policies
              WHERE agent_id IS NULL
              LIMIT 1
              FOR UPDATE
            `,
          )
        : await tx.queryOne<{
            id: number;
            maxCodCustodyPaise: number;
            maxRemittanceAgeHours: number;
            autoBlockDispatch: boolean;
          }>(
            `
              SELECT id, max_cod_custody_paise AS "maxCodCustodyPaise",
                max_remittance_age_hours AS "maxRemittanceAgeHours",
                auto_block_dispatch AS "autoBlockDispatch"
              FROM cod_custody_policies
              WHERE agent_id = $1
              LIMIT 1
              FOR UPDATE
            `,
            [agentId],
          );

      const nowIso = new Date().toISOString();
      let savedId: number;
      if (existing) {
        await tx.execute(
          `
            UPDATE cod_custody_policies
            SET max_cod_custody_paise = $1,
                max_remittance_age_hours = $2,
                auto_block_dispatch = $3,
                updated_by_profile_id = $4,
                updated_at = $5::timestamptz
            WHERE id = $6
          `,
          [input.maxCodCustodyPaise, input.maxRemittanceAgeHours, autoBlockBool, input.actorProfileId, nowIso, existing.id],
        );
        savedId = Number(existing.id);
      } else {
        const inserted = await tx.queryOne<{ id: number }>(
          `
            INSERT INTO cod_custody_policies (
              agent_id, max_cod_custody_paise, max_remittance_age_hours, auto_block_dispatch, updated_by_profile_id, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6::timestamptz)
            RETURNING id
          `,
          [agentId, input.maxCodCustodyPaise, input.maxRemittanceAgeHours, autoBlockBool, input.actorProfileId, nowIso],
        );
        savedId = Number(inserted?.id ?? (agentId ?? 1));
      }

      await insertPgAccountingAudit(tx, {
        entityScope: "platform",
        vendorId: null,
        actorProfileId: input.actorProfileId,
        action: "cod.custody_policy.updated",
        targetTable: "cod_custody_policies",
        targetId: savedId,
        before: existing
          ? {
              id: Number(existing.id),
              maxCodCustodyPaise: Number(existing.maxCodCustodyPaise),
              maxRemittanceAgeHours: Number(existing.maxRemittanceAgeHours),
              autoBlockDispatch: isPolicyBlockedFlag(existing.autoBlockDispatch),
            }
          : null,
        after: {
          agentId,
          maxCodCustodyPaise: input.maxCodCustodyPaise,
          maxRemittanceAgeHours: input.maxRemittanceAgeHours,
          autoBlockDispatch: autoBlockBool,
        },
        reason: String(input.reason ?? "").trim() || "Updated COD custody policy thresholds",
        requestId: input.requestId,
      });

      return getCodCustodyPolicy(tx, agentId);
    });
  }

  const autoBlock = autoBlockBool ? 1 : 0;
  if (agentId !== null) {
    const agent = await input.db.prepare("SELECT id FROM delivery_agents WHERE id = ? LIMIT 1").bind(agentId).first();
    if (!agent) {
      throw new GlDomainError("Delivery agent not found", 404, "cod_agent_not_found");
    }
  }

  const existing = await input.db.prepare(
    agentId === null
      ? "SELECT id, max_cod_custody_paise AS maxCodCustodyPaise, max_remittance_age_hours AS maxRemittanceAgeHours, auto_block_dispatch AS autoBlockDispatch FROM cod_custody_policies WHERE agent_id IS NULL LIMIT 1"
      : "SELECT id, max_cod_custody_paise AS maxCodCustodyPaise, max_remittance_age_hours AS maxRemittanceAgeHours, auto_block_dispatch AS autoBlockDispatch FROM cod_custody_policies WHERE agent_id = ? LIMIT 1",
  ).bind(...(agentId === null ? [] : [agentId])).first<{
    id: number;
    maxCodCustodyPaise: number;
    maxRemittanceAgeHours: number;
    autoBlockDispatch: number;
  }>();

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (existing) {
    statements.push(
      input.db.prepare(`
        UPDATE cod_custody_policies
        SET max_cod_custody_paise = ?,
            max_remittance_age_hours = ?,
            auto_block_dispatch = ?,
            updated_by_profile_id = ?,
            updated_at = ?
        WHERE id = ?
      `).bind(input.maxCodCustodyPaise, input.maxRemittanceAgeHours, autoBlock, input.actorProfileId, nowIso, existing.id),
    );
  } else {
    statements.push(
      input.db.prepare(`
        INSERT INTO cod_custody_policies (
          agent_id, max_cod_custody_paise, max_remittance_age_hours, auto_block_dispatch, updated_by_profile_id, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(agentId, input.maxCodCustodyPaise, input.maxRemittanceAgeHours, autoBlock, input.actorProfileId, nowIso),
    );
  }

  statements.push(
    prepareAccountingAuditStatement(input.db, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "cod.custody_policy.updated",
      targetTable: "cod_custody_policies",
      targetId: existing?.id ?? (agentId ?? 1),
      before: existing ?? null,
      after: {
        agentId,
        maxCodCustodyPaise: input.maxCodCustodyPaise,
        maxRemittanceAgeHours: input.maxRemittanceAgeHours,
        autoBlockDispatch: autoBlock === 1,
      },
      reason: String(input.reason ?? "").trim() || "Updated COD custody policy thresholds",
      requestId: input.requestId,
    }),
  );

  await input.db.batch(statements);
  return getCodCustodyPolicy(input.db, agentId);
}

/**
 * Returns delivery agent COD custody summary, unremitted collections, remittance batches, and shortages.
 * Excludes customer PII on delivered orders (`COD` privacy invariant).
 */
export async function getDeliveryAgentCodCustodySummary(
  db: CodCustodyDb,
  agentProfileId: number,
  options?: { limit?: number; nowMs?: number },
) {
  if (isPgDb(db)) {
    return runInOptionalPgReadOnly(db, async (tx) => {
      const agentRow = await tx.queryOne<{
        id: number;
        name: string;
        vehicleType: string;
        vehicleNumber: string;
        availabilityStatus: string;
      }>(
        `
          SELECT da.id, ap.name, da.vehicle_type AS "vehicleType", da.vehicle_number AS "vehicleNumber",
            da.availability_status AS "availabilityStatus"
          FROM delivery_agents da
          JOIN account_profiles ap ON ap.id = da.profile_id
          WHERE da.profile_id = $1
          LIMIT 1
        `,
        [agentProfileId],
      );
      if (!agentRow) {
        throw new GlDomainError("Delivery-agent profile not found", 404, "cod_agent_not_found");
      }
      const agent = { ...agentRow, id: Number(agentRow.id) };

      const limit = Math.min(Math.max(Number(options?.limit ?? 50) || 50, 1), 200);
      const policy = await getCodCustodyPolicy(tx, agent.id);
      const istMonthPrefix = `${istDateString().slice(0, 7)}-`;

      const [viewSummary, opsSummary, verifiedMtdRow, openCollections, remittances, discrepancies] = await Promise.all([
        tx.queryOne<{
          openShortagePaise: number;
          openingBalance1120Paise: number;
          gl1120BalancePaise: number;
        }>(
          `
            SELECT open_shortage_paise AS "openShortagePaise",
              opening_balance_1120_paise AS "openingBalance1120Paise",
              gl_1120_custody_balance_paise AS "gl1120BalancePaise"
            FROM v_cod_rider_custody_summary
            WHERE agent_id = $1
            LIMIT 1
          `,
          [agent.id],
        ),
        tx.queryOne<{
          unremittedPaise: number;
          pendingVerificationPaise: number;
          oldestUnremittedCollectedAt: string | null;
        }>(
          `
            SELECT
              COALESCE(SUM(CASE WHEN status = 'collected_by_rider' THEN collected_amount_paise ELSE 0 END), 0)::bigint AS "unremittedPaise",
              COALESCE(SUM(CASE WHEN status = 'remitted_pending_verification' THEN collected_amount_paise ELSE 0 END), 0)::bigint AS "pendingVerificationPaise",
              to_char(MIN(CASE WHEN status = 'collected_by_rider' THEN collected_at ELSE NULL END) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "oldestUnremittedCollectedAt"
            FROM cod_collections
            WHERE agent_id = $1 AND delivery_method = 'urmed'
          `,
          [agent.id],
        ),
        tx.queryOne<{ totalPaise: number }>(
          `
            SELECT COALESCE(SUM(verified_amount_paise), 0)::bigint AS "totalPaise"
            FROM cod_remittances
            WHERE agent_id = $1 AND status IN ('verified_matched', 'verified_short')
              AND to_char(submitted_date, 'YYYY-MM-') = $2
          `,
          [agent.id, istMonthPrefix],
        ),
        tx.query(
          `
            SELECT c.id, c.collection_number AS "collectionNumber", c.order_id AS "orderId",
              o.order_number AS "orderNumber", v.business_name AS "vendorName",
              c.collection_date::text AS "collectionDate", c.collected_at::text AS "collectedAt",
              c.collected_amount_paise AS "collectedAmountPaise", c.remitted_paise AS "remittedPaise",
              c.status
            FROM cod_collections c
            JOIN orders o ON o.id = c.order_id
            JOIN vendors v ON v.id = c.vendor_id
            WHERE c.agent_id = $1 AND c.delivery_method = 'urmed' AND c.status = 'collected_by_rider'
            ORDER BY c.id ASC
            LIMIT $2
          `,
          [agent.id, limit],
        ),
        tx.query(
          `
            SELECT r.id, r.remittance_number AS "remittanceNumber", r.submitted_date::text AS "submittedDate",
              r.deposit_mode AS "depositMode", r.bank_account_code AS "bankAccountCode",
              r.deposit_reference AS "depositReference", r.proof_document_id AS "proofDocumentId",
              r.allocated_amount_paise AS "allocatedAmountPaise", r.claimed_amount_paise AS "claimedAmountPaise",
              r.verified_amount_paise AS "verifiedAmountPaise", r.variance_paise AS "variancePaise",
              r.status, r.rejection_reason AS "rejectionReason", r.notes,
              r.submitted_at::text AS "submittedAt", r.verified_at::text AS "verifiedAt",
              (SELECT COUNT(*)::int FROM cod_remittance_allocations a WHERE a.remittance_id = r.id) AS "orderCount"
            FROM cod_remittances r
            WHERE r.agent_id = $1
            ORDER BY r.id DESC
            LIMIT $2
          `,
          [agent.id, limit],
        ),
        tx.query(
          `
            SELECT d.id, d.discrepancy_number AS "discrepancyNumber", d.remittance_id AS "remittanceId",
              d.discrepancy_type AS "discrepancyType", d.amount_paise AS "amountPaise",
              d.resolved_paise AS "resolvedPaise", d.resolution_status AS "resolutionStatus",
              d.recovery_reference AS "recoveryReference", d.approval_reason AS "approvalReason",
              d.created_at::text AS "createdAt", d.resolved_at::text AS "resolvedAt"
            FROM cod_discrepancies d
            WHERE d.agent_id = $1
            ORDER BY CASE WHEN d.resolution_status IN ('open_under_investigation','partially_resolved') THEN 0 ELSE 1 END, d.id DESC
            LIMIT $2
          `,
          [agent.id, limit],
        ),
      ]);

      const unremittedPaise = Number(opsSummary?.unremittedPaise ?? 0);
      const oldestUnremittedCollectedAt = opsSummary?.oldestUnremittedCollectedAt ?? null;
      const oldestAgeHours = ageHoursSince(oldestUnremittedCollectedAt, options?.nowMs);

      return {
        agent,
        policy,
        summary: {
          unremittedPaise,
          pendingVerificationPaise: Number(opsSummary?.pendingVerificationPaise ?? 0),
          openShortagePaise: Number(viewSummary?.openShortagePaise ?? 0),
          openingBalance1120Paise: Number(viewSummary?.openingBalance1120Paise ?? 0),
          verifiedMonthToDatePaise: Number(verifiedMtdRow?.totalPaise ?? 0),
          gl1120BalancePaise: Number(viewSummary?.gl1120BalancePaise ?? 0),
          oldestUnremittedCollectedAt,
          oldestUnremittedAgeHours: oldestAgeHours,
          custodyLimitBreached: unremittedPaise > policy.maxCodCustodyPaise,
          remittanceSlaBreached: unremittedPaise > 0 && oldestAgeHours > policy.maxRemittanceAgeHours,
        },
        openCollections: openCollections.rows.map((row) => ({
          ...row,
          id: Number(row.id),
          orderId: Number(row.orderId),
          collectedAmountPaise: Number(row.collectedAmountPaise),
          remittedPaise: Number(row.remittedPaise),
        })),
        remittances: remittances.rows.map((row) => ({
          ...row,
          id: Number(row.id),
          proofDocumentId: row.proofDocumentId === null ? null : Number(row.proofDocumentId),
          allocatedAmountPaise: Number(row.allocatedAmountPaise),
          claimedAmountPaise: Number(row.claimedAmountPaise),
          verifiedAmountPaise: Number(row.verifiedAmountPaise),
          variancePaise: Number(row.variancePaise),
          orderCount: Number(row.orderCount),
        })),
        discrepancies: discrepancies.rows.map((row) => ({
          ...row,
          id: Number(row.id),
          remittanceId: row.remittanceId === null ? null : Number(row.remittanceId),
          amountPaise: Number(row.amountPaise),
          resolvedPaise: Number(row.resolvedPaise),
        })),
      };
    });
  }

  const agent = await db.prepare(`
    SELECT da.id, ap.name, da.vehicle_type AS vehicleType, da.vehicle_number AS vehicleNumber,
      da.availability_status AS availabilityStatus
    FROM delivery_agents da
    JOIN account_profiles ap ON ap.id = da.profile_id
    WHERE da.profile_id = ?
    LIMIT 1
  `).bind(agentProfileId).first<{
    id: number;
    name: string;
    vehicleType: string;
    vehicleNumber: string;
    availabilityStatus: string;
  }>();
  if (!agent) {
    throw new GlDomainError("Delivery-agent profile not found", 404, "cod_agent_not_found");
  }

  const limit = Math.min(Math.max(Number(options?.limit ?? 50) || 50, 1), 200);
  const policy = await getCodCustodyPolicy(db, agent.id);
  const istMonthPrefix = `${istDateString().slice(0, 7)}-`;

  const [summaryRow, verifiedMtdRow, openCollections, remittances, discrepancies] = await Promise.all([
    db.prepare(`
      SELECT unremitted_cash_paise AS unremittedPaise,
        pending_verification_paise AS pendingVerificationPaise,
        open_shortage_paise AS openShortagePaise,
        opening_balance_1120_paise AS openingBalance1120Paise,
        gl_1120_custody_balance_paise AS gl1120BalancePaise,
        oldest_unremitted_collected_at AS oldestUnremittedCollectedAt
      FROM v_cod_rider_custody_summary
      WHERE agent_id = ?
      LIMIT 1
    `).bind(agent.id).first<{
      unremittedPaise: number;
      pendingVerificationPaise: number;
      openShortagePaise: number;
      openingBalance1120Paise: number;
      gl1120BalancePaise: number;
      oldestUnremittedCollectedAt: string | null;
    }>(),
    db.prepare(`
      SELECT COALESCE(SUM(verified_amount_paise), 0) AS totalPaise
      FROM cod_remittances
      WHERE agent_id = ? AND status IN ('verified_matched', 'verified_short')
        AND substr(submitted_date, 1, 8) = ?
    `).bind(agent.id, istMonthPrefix).first<{ totalPaise: number }>(),
    db.prepare(`
      SELECT c.id, c.collection_number AS collectionNumber, c.order_id AS orderId,
        o.order_number AS orderNumber, v.business_name AS vendorName,
        c.collection_date AS collectionDate, c.collected_at AS collectedAt,
        c.collected_amount_paise AS collectedAmountPaise, c.remitted_paise AS remittedPaise,
        c.status
      FROM cod_collections c
      JOIN orders o ON o.id = c.order_id
      JOIN vendors v ON v.id = c.vendor_id
      WHERE c.agent_id = ? AND c.delivery_method = 'urmed' AND c.status = 'collected_by_rider'
      ORDER BY c.id ASC
      LIMIT ?
    `).bind(agent.id, limit).all(),
    db.prepare(`
      SELECT r.id, r.remittance_number AS remittanceNumber, r.submitted_date AS submittedDate,
        r.deposit_mode AS depositMode, r.bank_account_code AS bankAccountCode,
        r.deposit_reference AS depositReference, r.proof_document_id AS proofDocumentId,
        r.allocated_amount_paise AS allocatedAmountPaise, r.claimed_amount_paise AS claimedAmountPaise,
        r.verified_amount_paise AS verifiedAmountPaise, r.variance_paise AS variancePaise,
        r.status, r.rejection_reason AS rejectionReason, r.notes,
        r.submitted_at AS submittedAt, r.verified_at AS verifiedAt,
        (SELECT COUNT(*) FROM cod_remittance_allocations a WHERE a.remittance_id = r.id) AS orderCount
      FROM cod_remittances r
      WHERE r.agent_id = ?
      ORDER BY r.id DESC
      LIMIT ?
    `).bind(agent.id, limit).all(),
    db.prepare(`
      SELECT d.id, d.discrepancy_number AS discrepancyNumber, d.remittance_id AS remittanceId,
        d.discrepancy_type AS discrepancyType, d.amount_paise AS amountPaise,
        d.resolved_paise AS resolvedPaise, d.resolution_status AS resolutionStatus,
        d.recovery_reference AS recoveryReference, d.approval_reason AS approvalReason,
        d.created_at AS createdAt, d.resolved_at AS resolvedAt
      FROM cod_discrepancies d
      WHERE d.agent_id = ?
      ORDER BY CASE WHEN d.resolution_status IN ('open_under_investigation','partially_resolved') THEN 0 ELSE 1 END, d.id DESC
      LIMIT ?
    `).bind(agent.id, limit).all(),
  ]);

  const unremittedPaise = Number(summaryRow?.unremittedPaise ?? 0);
  const oldestAgeHours = ageHoursSince(summaryRow?.oldestUnremittedCollectedAt ?? null, options?.nowMs);

  return {
    agent,
    policy,
    summary: {
      unremittedPaise,
      pendingVerificationPaise: Number(summaryRow?.pendingVerificationPaise ?? 0),
      openShortagePaise: Number(summaryRow?.openShortagePaise ?? 0),
      openingBalance1120Paise: Number(summaryRow?.openingBalance1120Paise ?? 0),
      verifiedMonthToDatePaise: Number(verifiedMtdRow?.totalPaise ?? 0),
      gl1120BalancePaise: Number(summaryRow?.gl1120BalancePaise ?? 0),
      oldestUnremittedCollectedAt: summaryRow?.oldestUnremittedCollectedAt ?? null,
      oldestUnremittedAgeHours: oldestAgeHours,
      custodyLimitBreached: unremittedPaise > policy.maxCodCustodyPaise,
      remittanceSlaBreached: unremittedPaise > 0 && oldestAgeHours > policy.maxRemittanceAgeHours,
    },
    openCollections: openCollections.results ?? [],
    remittances: remittances.results ?? [],
    discrepancies: discrepancies.results ?? [],
  };
}

/**
 * Submits a rider COD deposit batch (`cod_remittances`).
 * Enforces whole-order allocation (`COD-OD-09`), server-side `1011`/`1012` account derivation (`COD-OD-07`),
 * mandatory unique bank/UPI reference + proof upload, and ZERO GL posting prior to Admin verification.
 */
export async function submitCodRemittanceBatch(input: {
  db: CodCustodyDb;
  actorProfileId: number;
  idempotencyKey: unknown;
  collectionIds: unknown[];
  claimedAmountPaise: unknown;
  depositMode: unknown;
  depositReference?: unknown;
  depositTimestamp?: unknown;
  proofDocumentId?: unknown;
  notes?: unknown;
  submittedDate?: string;
  requestId?: string;
}) {
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const depositMode = parseDepositMode(input.depositMode);
  const bankAccountCode = codDepositDebitAccountCode(depositMode);
  const submittedDate = requireIsoDate(input.submittedDate ?? istDateString(), "submittedDate")!;
  const depositReference = String(input.depositReference ?? "").trim().slice(0, 100);
  const depositTimestamp = input.depositTimestamp ? String(input.depositTimestamp).trim().slice(0, 40) : null;
  const notes = String(input.notes ?? "").trim().slice(0, 300);

  if (!Array.isArray(input.collectionIds) || input.collectionIds.length === 0) {
    throw new GlDomainError("Select at least one open COD order collection to remit", 400, "cod_collections_required");
  }
  const uniqueIds: number[] = [];
  const seenIds = new Set<number>();
  for (const rawId of input.collectionIds) {
    const num = Number(rawId);
    if (!Number.isInteger(num) || num < 1) {
      throw new GlDomainError("COD collection reference is invalid", 400, "cod_invalid_collection_id");
    }
    if (seenIds.has(num)) {
      throw new GlDomainError("Duplicate COD collection ID in remittance batch", 400, "cod_duplicate_collection_id");
    }
    seenIds.add(num);
    uniqueIds.push(num);
  }
  uniqueIds.sort((a, b) => a - b);

  const claimedAmountPaise = Number(input.claimedAmountPaise);
  if (!Number.isInteger(claimedAmountPaise) || claimedAmountPaise < 1) {
    throw new GlDomainError("Claimed remittance amount must be a positive integer", 400, "cod_invalid_claimed_amount");
  }

  let proofDocumentId: number | null = null;
  if (input.proofDocumentId !== undefined && input.proofDocumentId !== null && input.proofDocumentId !== "") {
    const parsedProof = Number(input.proofDocumentId);
    if (!Number.isInteger(parsedProof) || parsedProof < 1) {
      throw new GlDomainError("Deposit proof document ID is invalid", 400, "cod_invalid_proof_document");
    }
    proofDocumentId = parsedProof;
  }

  if (depositMode !== "company_cash_office") {
    if (depositReference.length < 4) {
      throw new GlDomainError(
        "A unique deposit reference (UTR / slip number, >= 4 chars) is required for bank/UPI/NEFT remittances",
        400,
        "cod_deposit_reference_required",
      );
    }
    if (proofDocumentId === null) {
      throw new GlDomainError(
        "Uploaded cod_deposit_proof document is required for bank/UPI/NEFT remittances",
        400,
        "cod_deposit_proof_required",
      );
    }
  }

  if (isPgDb(input.db)) {
    const pgDb = input.db;
    const findExistingPg = async (conn: DbClient | DbTransaction, agentId: number) => {
      const row = await conn.queryOne<{
        id: number; remittanceNumber: string; agentId: number; submittedByProfileId: number;
        submittedDate: string; depositMode: string; bankAccountCode: string; depositReference: string;
        proofDocumentId: number | null; allocatedAmountPaise: number; claimedAmountPaise: number;
        verifiedAmountPaise: number; variancePaise: number; status: string; rejectionReason: string;
        notes: string; requestFingerprint: string; submittedAt: string;
      }>(
        `
          SELECT id, remittance_number AS "remittanceNumber", agent_id AS "agentId",
            submitted_by_profile_id AS "submittedByProfileId", submitted_date::text AS "submittedDate",
            deposit_mode AS "depositMode", bank_account_code AS "bankAccountCode",
            deposit_reference AS "depositReference", proof_document_id AS "proofDocumentId",
            allocated_amount_paise AS "allocatedAmountPaise", claimed_amount_paise AS "claimedAmountPaise",
            verified_amount_paise AS "verifiedAmountPaise", variance_paise AS "variancePaise",
            status, rejection_reason AS "rejectionReason", notes, request_fingerprint AS "requestFingerprint",
            submitted_at::text AS "submittedAt"
          FROM cod_remittances
          WHERE agent_id = $1 AND idempotency_key = $2
          LIMIT 1
        `,
        [agentId, idempotencyKey],
      );
      if (!row) return null;
      return {
        ...row,
        id: Number(row.id),
        agentId: Number(row.agentId),
        submittedByProfileId: Number(row.submittedByProfileId),
        proofDocumentId: row.proofDocumentId === null ? null : Number(row.proofDocumentId),
        allocatedAmountPaise: Number(row.allocatedAmountPaise),
        claimedAmountPaise: Number(row.claimedAmountPaise),
        verifiedAmountPaise: Number(row.verifiedAmountPaise),
        variancePaise: Number(row.variancePaise),
      };
    };

    let resolvedAgentId: number | null = null;
    let computedFingerprint = "";
    try {
      return await runInOptionalPgTransaction(pgDb, async (tx) => {
        const agentRow = await tx.queryOne<{ id: number }>(
          `SELECT id FROM delivery_agents WHERE profile_id = $1 LIMIT 1 FOR UPDATE`,
          [input.actorProfileId],
        );
        if (!agentRow) {
          throw new GlDomainError("Delivery-agent profile not found", 404, "cod_agent_not_found");
        }
        const agentId = Number(agentRow.id);
        resolvedAgentId = agentId;

        computedFingerprint = await buildRequestFingerprint({
          agentId,
          collectionIds: uniqueIds,
          claimedAmountPaise,
          depositMode,
          bankAccountCode,
          depositReference: depositReference.toUpperCase(),
          proofDocumentId,
          submittedDate,
        });

        const existing = await findExistingPg(tx, agentId);
        if (existing) {
          if (existing.requestFingerprint !== computedFingerprint) {
            throw new GlDomainError("Idempotency key already used for a different COD remittance", 409, "idempotency_conflict");
          }
          return { remittance: existing, replayed: true as const };
        }

        if (proofDocumentId !== null) {
          const doc = await tx.queryOne<{ id: number }>(
            `
              SELECT id FROM stored_documents
              WHERE id = $1 AND owner_profile_id = $2 AND purpose = 'cod_deposit_proof'
                AND status = 'active' AND malware_status = 'content_validated'
              LIMIT 1
            `,
            [proofDocumentId, input.actorProfileId],
          );
          if (!doc) {
            throw new GlDomainError("Deposit proof document could not be verified for this rider", 403, "cod_proof_forbidden");
          }
        }

        const collectionsRes = await tx.query<{
          id: number; agentId: number | null; deliveryMethod: string; collectedAmountPaise: number; status: string;
        }>(
          `
            SELECT id, agent_id AS "agentId", delivery_method AS "deliveryMethod",
              collected_amount_paise AS "collectedAmountPaise", status
            FROM cod_collections
            WHERE id = ANY($1::bigint[])
            ORDER BY id ASC
            FOR UPDATE
          `,
          [uniqueIds],
        );
        const collections = collectionsRes.rows;
        if (collections.length !== uniqueIds.length) {
          throw new GlDomainError("One or more COD collections were not found", 404, "cod_collection_not_found");
        }
        for (const col of collections) {
          if (col.deliveryMethod !== "urmed" || Number(col.agentId) !== agentId) {
            throw new GlDomainError("You may only remit URMed COD orders collected by yourself", 403, "cod_cross_rider_forbidden");
          }
          if (col.status !== "collected_by_rider") {
            throw new GlDomainError(
              `COD collection #${col.id} is currently ${col.status} and cannot be newly batched`,
              409,
              "cod_collection_not_open",
            );
          }
        }

        const allocatedAmountPaise = collections.reduce((sum, row) => sum + Number(row.collectedAmountPaise), 0);
        if (claimedAmountPaise !== allocatedAmountPaise) {
          throw new GlDomainError(
            `Claimed remittance (${claimedAmountPaise} paise) must match exact whole-order allocated total (${allocatedAmountPaise} paise) (COD-OD-09)`,
            400,
            "cod_whole_order_allocation_required",
          );
        }

        if (depositMode !== "company_cash_office") {
          const dupRef = await tx.queryOne<{ id: number }>(
            `
              SELECT id FROM cod_remittances
              WHERE deposit_mode = $1 AND upper(trim(deposit_reference)) = upper(trim($2))
                AND status <> 'rejected'
              LIMIT 1
            `,
            [depositMode, depositReference],
          );
          if (dupRef) {
            throw new GlDomainError(
              `Deposit reference ${depositReference} is already used on an active or verified remittance`,
              409,
              "duplicate_deposit_reference",
            );
          }
        }

        const seqRow = await tx.queryOne<{ id: number }>(
          `SELECT nextval(pg_get_serial_sequence('cod_remittances', 'id'))::bigint AS id`,
        );
        const remittanceId = Number(seqRow?.id ?? 0);
        if (!Number.isInteger(remittanceId) || remittanceId < 1) {
          throw new GlDomainError("Remittance identifier could not be allocated", 500, "cod_sequence_failed");
        }
        const remittanceNumber = formatCodDocNumber("CODR", submittedDate, remittanceId);
        const nowIso = new Date().toISOString();

        await tx.execute(
          `
            INSERT INTO cod_remittances (
              id, remittance_number, agent_id, submitted_by_profile_id, submitted_date,
              deposit_mode, bank_account_code, deposit_reference, deposit_timestamp, proof_document_id,
              allocated_amount_paise, claimed_amount_paise, verified_amount_paise, variance_paise,
              status, notes, idempotency_key, request_fingerprint, submitted_at, updated_at
            )
            VALUES (
              $1, $2, $3, $4, $5::date,
              $6, $7, $8, $9, $10,
              $11, $12, 0, 0,
              'submitted', $13, $14, $15, $16::timestamptz, $16::timestamptz
            )
          `,
          [
            remittanceId,
            remittanceNumber,
            agentId,
            input.actorProfileId,
            submittedDate,
            depositMode,
            bankAccountCode,
            depositReference,
            depositTimestamp,
            proofDocumentId,
            allocatedAmountPaise,
            claimedAmountPaise,
            notes,
            idempotencyKey,
            computedFingerprint,
            nowIso,
          ],
        );

        for (const col of collections) {
          await tx.execute(
            `
              INSERT INTO cod_remittance_allocations (
                remittance_id, collection_id, agent_id, allocated_paise, verified_paise, status
              )
              VALUES ($1, $2, $3, $4, 0, 'active')
            `,
            [remittanceId, Number(col.id), agentId, Number(col.collectedAmountPaise)],
          );
          const colUpd = await tx.execute(
            `
              UPDATE cod_collections
              SET remitted_paise = collected_amount_paise,
                  status = 'remitted_pending_verification',
                  updated_at = $1::timestamptz
              WHERE id = $2 AND agent_id = $3 AND status = 'collected_by_rider' AND remitted_paise = 0
            `,
            [nowIso, Number(col.id), agentId],
          );
          if (colUpd.rowCount !== 1) {
            throw new GlDomainError(
              "One or more selected COD orders were already batched in another remittance; refresh and retry",
              409,
              "cod_over_allocation",
            );
          }
        }

        await insertPgAccountingAudit(tx, {
          entityScope: "platform",
          vendorId: null,
          actorProfileId: input.actorProfileId,
          action: "cod.remittance.submitted",
          targetTable: "cod_remittances",
          targetId: remittanceId,
          after: {
            remittanceNumber,
            agentId,
            depositMode,
            bankAccountCode,
            depositReference,
            allocatedAmountPaise,
            collectionIds: uniqueIds,
          },
          reason: notes || `Rider submitted COD remittance ${remittanceNumber}`,
          requestId: input.requestId,
        });

        const saved = await findExistingPg(tx, agentId);
        if (!saved) throw new GlDomainError("Remittance could not be loaded after save", 500, "cod_load_failed");
        return { remittance: saved, replayed: false as const };
      });
    } catch (error) {
      if (resolvedAgentId !== null && computedFingerprint) {
        const raced = await findExistingPg(pgDb, resolvedAgentId).catch(() => null);
        if (raced) {
          if (raced.requestFingerprint !== computedFingerprint) {
            throw new GlDomainError("Idempotency key already used for a different COD remittance", 409, "idempotency_conflict");
          }
          return { remittance: raced, replayed: true as const };
        }
      }
      const msg = error instanceof Error ? error.message : String(error ?? "");
      if (/cod_remittances_bank_ref_uidx/i.test(msg)) {
        throw new GlDomainError(
          `Deposit reference ${depositReference} is already used on an active or verified remittance`,
          409,
          "duplicate_deposit_reference",
        );
      }
      if (/cod_over_allocation|cod_alloc_active_collection_uidx/i.test(msg)) {
        throw new GlDomainError(
          "One or more selected COD orders were already batched in another remittance; refresh and retry",
          409,
          "cod_over_allocation",
        );
      }
      if (error instanceof GlDomainError) throw error;
      mapPostingDbError(error);
    }
  }

  const agent = await input.db.prepare(`
    SELECT id FROM delivery_agents WHERE profile_id = ? LIMIT 1
  `).bind(input.actorProfileId).first<{ id: number }>();
  if (!agent) {
    throw new GlDomainError("Delivery-agent profile not found", 404, "cod_agent_not_found");
  }

  const fingerprint = await buildRequestFingerprint({
    agentId: agent.id,
    collectionIds: uniqueIds,
    claimedAmountPaise,
    depositMode,
    bankAccountCode,
    depositReference: depositReference.toUpperCase(),
    proofDocumentId,
    submittedDate,
  });

  const d1 = input.db;
  const findExisting = async () => d1.prepare(`
    SELECT id, remittance_number AS remittanceNumber, agent_id AS agentId,
      submitted_by_profile_id AS submittedByProfileId, submitted_date AS submittedDate,
      deposit_mode AS depositMode, bank_account_code AS bankAccountCode,
      deposit_reference AS depositReference, proof_document_id AS proofDocumentId,
      allocated_amount_paise AS allocatedAmountPaise, claimed_amount_paise AS claimedAmountPaise,
      verified_amount_paise AS verifiedAmountPaise, variance_paise AS variancePaise,
      status, rejection_reason AS rejectionReason, notes, request_fingerprint AS requestFingerprint,
      submitted_at AS submittedAt
    FROM cod_remittances
    WHERE agent_id = ? AND idempotency_key = ?
    LIMIT 1
  `).bind(agent.id, idempotencyKey).first<{
    id: number; remittanceNumber: string; agentId: number; submittedByProfileId: number;
    submittedDate: string; depositMode: string; bankAccountCode: string; depositReference: string;
    proofDocumentId: number | null; allocatedAmountPaise: number; claimedAmountPaise: number;
    verifiedAmountPaise: number; variancePaise: number; status: string; rejectionReason: string;
    notes: string; requestFingerprint: string; submittedAt: string;
  }>();

  const existing = await findExisting();
  if (existing) {
    if (existing.requestFingerprint !== fingerprint) {
      throw new GlDomainError("Idempotency key already used for a different COD remittance", 409, "idempotency_conflict");
    }
    return { remittance: existing, replayed: true as const };
  }

  if (proofDocumentId !== null) {
    const doc = await input.db.prepare(`
      SELECT id FROM stored_documents
      WHERE id = ? AND owner_profile_id = ? AND purpose = 'cod_deposit_proof'
        AND status = 'active' AND malware_status = 'content_validated'
      LIMIT 1
    `).bind(proofDocumentId, input.actorProfileId).first<{ id: number }>();
    if (!doc) {
      throw new GlDomainError("Deposit proof document could not be verified for this rider", 403, "cod_proof_forbidden");
    }
  }

  const placeholders = uniqueIds.map(() => "?").join(",");
  const collectionsResult = await input.db.prepare(`
    SELECT id, agent_id AS agentId, delivery_method AS deliveryMethod,
      collected_amount_paise AS collectedAmountPaise, status
    FROM cod_collections
    WHERE id IN (${placeholders})
    ORDER BY id ASC
  `).bind(...uniqueIds).all<{
    id: number; agentId: number | null; deliveryMethod: string; collectedAmountPaise: number; status: string;
  }>();

  const collections = collectionsResult.results ?? [];
  if (collections.length !== uniqueIds.length) {
    throw new GlDomainError("One or more COD collections were not found", 404, "cod_collection_not_found");
  }
  for (const col of collections) {
    if (col.deliveryMethod !== "urmed" || col.agentId !== agent.id) {
      throw new GlDomainError("You may only remit URMed COD orders collected by yourself", 403, "cod_cross_rider_forbidden");
    }
    if (col.status !== "collected_by_rider") {
      throw new GlDomainError(
        `COD collection #${col.id} is currently ${col.status} and cannot be newly batched`,
        409,
        "cod_collection_not_open",
      );
    }
  }

  const allocatedAmountPaise = collections.reduce((sum, row) => sum + Number(row.collectedAmountPaise), 0);
  if (claimedAmountPaise !== allocatedAmountPaise) {
    throw new GlDomainError(
      `Claimed remittance (${claimedAmountPaise} paise) must match exact whole-order allocated total (${allocatedAmountPaise} paise) (COD-OD-09)`,
      400,
      "cod_whole_order_allocation_required",
    );
  }

  if (depositMode !== "company_cash_office") {
    const dupRef = await input.db.prepare(`
      SELECT id FROM cod_remittances
      WHERE deposit_mode = ? AND upper(trim(deposit_reference)) = upper(trim(?))
        AND status <> 'rejected'
      LIMIT 1
    `).bind(depositMode, depositReference).first<{ id: number }>();
    if (dupRef) {
      throw new GlDomainError(
        `Deposit reference ${depositReference} is already used on an active or verified remittance`,
        409,
        "duplicate_deposit_reference",
      );
    }
  }

  const remittanceId = await allocateEntityId(input.db, "cod_remittances");
  const remittanceNumber = formatCodDocNumber("CODR", submittedDate, remittanceId);
  const nowIso = new Date().toISOString();

  const statements: D1PreparedStatement[] = [
    input.db.prepare(`
      INSERT INTO cod_remittances (
        id, remittance_number, agent_id, submitted_by_profile_id, submitted_date,
        deposit_mode, bank_account_code, deposit_reference, deposit_timestamp, proof_document_id,
        allocated_amount_paise, claimed_amount_paise, verified_amount_paise, variance_paise,
        status, notes, idempotency_key, request_fingerprint, submitted_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'submitted', ?, ?, ?, ?, ?)
    `).bind(
      remittanceId,
      remittanceNumber,
      agent.id,
      input.actorProfileId,
      submittedDate,
      depositMode,
      bankAccountCode,
      depositReference,
      depositTimestamp,
      proofDocumentId,
      allocatedAmountPaise,
      claimedAmountPaise,
      notes,
      idempotencyKey,
      fingerprint,
      nowIso,
      nowIso,
    ),
    ...collections.map((col) =>
      d1.prepare(`
        INSERT INTO cod_remittance_allocations (
          remittance_id, collection_id, agent_id, allocated_paise, verified_paise, status
        )
        VALUES (?, ?, ?, ?, 0, 'active')
      `).bind(remittanceId, col.id, agent.id, col.collectedAmountPaise),
    ),
    ...collections.map((col) =>
      d1.prepare(`
        UPDATE cod_collections
        SET remitted_paise = collected_amount_paise,
            status = 'remitted_pending_verification',
            updated_at = ?
        WHERE id = ? AND agent_id = ? AND status = 'collected_by_rider' AND remitted_paise = 0
      `).bind(nowIso, col.id, agent.id),
    ),
    prepareAccountingAuditStatement(input.db, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "cod.remittance.submitted",
      targetTable: "cod_remittances",
      targetId: remittanceId,
      after: {
        remittanceNumber,
        agentId: agent.id,
        depositMode,
        bankAccountCode,
        depositReference,
        allocatedAmountPaise,
        collectionIds: uniqueIds,
      },
      reason: notes || `Rider submitted COD remittance ${remittanceNumber}`,
      requestId: input.requestId,
    }),
  ];

  try {
    await input.db.batch(statements);
  } catch (error) {
    const raced = await findExisting().catch(() => null);
    if (raced) {
      if (raced.requestFingerprint !== fingerprint) {
        throw new GlDomainError("Idempotency key already used for a different COD remittance", 409, "idempotency_conflict");
      }
      return { remittance: raced, replayed: true as const };
    }
    const msg = error instanceof Error ? error.message : String(error ?? "");
    if (/cod_remittances_bank_ref_uidx/i.test(msg)) {
      throw new GlDomainError(
        `Deposit reference ${depositReference} is already used on an active or verified remittance`,
        409,
        "duplicate_deposit_reference",
      );
    }
    if (isUniqueConstraintError(error) || /cod_over_allocation|cod_alloc_active_collection_uidx/i.test(msg)) {
      throw new GlDomainError(
        "One or more selected COD orders were already batched in another remittance; refresh and retry",
        409,
        "cod_over_allocation",
      );
    }
    mapPostingDbError(error);
  }

  const saved = await findExisting();
  if (!saved) throw new GlDomainError("Remittance could not be loaded after save", 500, "cod_load_failed");
  return { remittance: saved, replayed: false as const };
}

/**
 * Returns admin platform COD custody overview, threshold breach alerts, pending remittances,
 * discrepancies, and 1120 / 2200 reconciliation checks.
 */
export async function getAdminCodCustodyOverview(
  db: CodCustodyDb,
  options?: { agentId?: number; status?: string; limit?: number; nowMs?: number },
) {
  const limit = Math.min(Math.max(Number(options?.limit ?? 100) || 100, 1), 250);

  if (isPgDb(db)) {
    return runInOptionalPgReadOnly(db, async (tx) => {
      const agentFilterParams: unknown[] = [];
      let agentFilterClause = "";
      if (options?.agentId) {
        agentFilterParams.push(options.agentId);
        agentFilterClause = `WHERE da.id = $1`;
      }

      const remParams: unknown[] = [];
      const remClauses: string[] = ["1 = 1"];
      if (options?.agentId) {
        remParams.push(options.agentId);
        remClauses.push(`r.agent_id = $${remParams.length}`);
      }
      if (options?.status) {
        remParams.push(options.status);
        remClauses.push(`r.status = $${remParams.length}`);
      }
      remParams.push(limit);

      const discParams: unknown[] = [];
      const discFilterClause = options?.agentId
        ? (() => {
            discParams.push(options.agentId);
            return `WHERE d.agent_id = $1`;
          })()
        : "";
      discParams.push(limit);

      const [defaultPolicy, agentPoliciesRes, riderRowsRes, remittancesRes, discrepanciesRes, clearing2200Res] = await Promise.all([
        getCodCustodyPolicy(tx, null),
        tx.query<{
          agentId: number;
          maxCodCustodyPaise: number;
          maxRemittanceAgeHours: number;
          autoBlockDispatch: boolean;
        }>(
          `
            SELECT agent_id AS "agentId", max_cod_custody_paise AS "maxCodCustodyPaise",
              max_remittance_age_hours AS "maxRemittanceAgeHours", auto_block_dispatch AS "autoBlockDispatch"
            FROM cod_custody_policies
            WHERE agent_id IS NOT NULL
          `,
        ),
        tx.query<{
          agentId: number;
          agentName: string;
          vehicleNumber: string;
          availabilityStatus: string;
          totalCollectedPaise: number;
          unremittedCashPaise: number;
          pendingVerificationPaise: number;
          oldestUnremittedCollectedAt: string | null;
          viewUnremittedCashPaise: number;
          viewPendingVerificationPaise: number;
          openShortagePaise: number;
          openingBalance1120Paise: number;
          gl1120BalancePaise: number;
          settledLegacyCollectionPaise: number;
        }>(
          `
            SELECT s.agent_id AS "agentId", s.agent_name AS "agentName", da.vehicle_number AS "vehicleNumber",
              da.availability_status AS "availabilityStatus",
              COALESCE(ops.total_collected_paise, 0)::bigint AS "totalCollectedPaise",
              COALESCE(ops.unremitted_cash_paise, 0)::bigint AS "unremittedCashPaise",
              COALESCE(ops.pending_verification_paise, 0)::bigint AS "pendingVerificationPaise",
              ops.oldest_unremitted_collected_at::text AS "oldestUnremittedCollectedAt",
              s.unremitted_cash_paise AS "viewUnremittedCashPaise",
              s.pending_verification_paise AS "viewPendingVerificationPaise",
              s.open_shortage_paise AS "openShortagePaise",
              s.opening_balance_1120_paise AS "openingBalance1120Paise",
              s.gl_1120_custody_balance_paise AS "gl1120BalancePaise",
              s.settled_legacy_collection_paise AS "settledLegacyCollectionPaise"
            FROM v_cod_rider_custody_summary s
            JOIN delivery_agents da ON da.id = s.agent_id
            LEFT JOIN (
              SELECT c.agent_id,
                COALESCE(SUM(c.collected_amount_paise), 0)::bigint AS total_collected_paise,
                COALESCE(SUM(CASE WHEN c.status = 'collected_by_rider' THEN c.collected_amount_paise ELSE 0 END), 0)::bigint AS unremitted_cash_paise,
                COALESCE(SUM(CASE WHEN c.status = 'remitted_pending_verification' THEN c.collected_amount_paise ELSE 0 END), 0)::bigint AS pending_verification_paise,
                MIN(CASE WHEN c.status = 'collected_by_rider' THEN c.collected_at ELSE NULL END) AS oldest_unremitted_collected_at
              FROM cod_collections c
              WHERE c.delivery_method = 'urmed'
              GROUP BY c.agent_id
            ) ops ON ops.agent_id = s.agent_id
            ${agentFilterClause}
            ORDER BY COALESCE(ops.unremitted_cash_paise, 0) DESC, s.gl_1120_custody_balance_paise DESC, s.agent_name ASC
          `,
          agentFilterParams,
        ),
        tx.query(
          `
            SELECT r.id, r.remittance_number AS "remittanceNumber", r.agent_id AS "agentId",
              ap.name AS "agentName", r.submitted_by_profile_id AS "submittedByProfileId",
              r.submitted_date::text AS "submittedDate", r.deposit_mode AS "depositMode",
              r.bank_account_code AS "bankAccountCode", r.deposit_reference AS "depositReference",
              r.proof_document_id AS "proofDocumentId", r.allocated_amount_paise AS "allocatedAmountPaise",
              r.verified_amount_paise AS "verifiedAmountPaise", r.variance_paise AS "variancePaise",
              r.status, r.rejection_reason AS "rejectionReason", r.notes,
              r.verification_journal_entry_id AS "verificationJournalEntryId",
              r.submitted_at::text AS "submittedAt", r.verified_at::text AS "verifiedAt",
              (SELECT COUNT(*)::int FROM cod_remittance_allocations a WHERE a.remittance_id = r.id) AS "orderCount"
            FROM cod_remittances r
            JOIN delivery_agents da ON da.id = r.agent_id
            JOIN account_profiles ap ON ap.id = da.profile_id
            WHERE ${remClauses.join(" AND ")}
            ORDER BY CASE WHEN r.status IN ('submitted','under_review') THEN 0 ELSE 1 END, r.id ASC
            LIMIT $${remParams.length}
          `,
          remParams,
        ),
        tx.query(
          `
            SELECT d.id, d.discrepancy_number AS "discrepancyNumber", d.agent_id AS "agentId",
              ap.name AS "agentName", d.remittance_id AS "remittanceId",
              d.discrepancy_type AS "discrepancyType", d.amount_paise AS "amountPaise",
              d.resolved_paise AS "resolvedPaise", d.resolution_status AS "resolutionStatus",
              d.recovery_reference AS "recoveryReference", d.approval_reason AS "approvalReason",
              d.approved_by_profile_id AS "approvedByProfileId",
              d.resolution_journal_entry_id AS "resolutionJournalEntryId",
              d.created_at::text AS "createdAt", d.resolved_at::text AS "resolvedAt"
            FROM cod_discrepancies d
            JOIN delivery_agents da ON da.id = d.agent_id
            JOIN account_profiles ap ON ap.id = da.profile_id
            ${discFilterClause}
            ORDER BY CASE WHEN d.resolution_status IN ('open_under_investigation','partially_resolved') THEN 0 ELSE 1 END, d.id DESC
            LIMIT $${discParams.length}
          `,
          discParams,
        ),
        tx.queryOne<{ vendorClearingDebitPaise: number; platformClearingCreditPaise: number }>(
          `
            SELECT
              COALESCE(SUM(CASE WHEN je.entity_scope = 'vendor' AND jes.source_table = 'orders' AND jes.posting_event = 'cod_order_delivered_vendor' THEN jel.debit_paise ELSE 0 END), 0)::bigint AS "vendorClearingDebitPaise",
              COALESCE(SUM(CASE WHEN je.entity_scope = 'platform' AND jes.source_table = 'cod_collections' AND jes.posting_event = 'cod_rider_collected' THEN jel.credit_paise ELSE 0 END), 0)::bigint AS "platformClearingCreditPaise"
            FROM journal_entry_lines jel
            JOIN journal_entries je ON je.id = jel.journal_entry_id
            JOIN journal_entry_sources jes ON jes.journal_entry_id = je.id
            JOIN chart_of_accounts coa ON coa.id = jel.account_id
            WHERE coa.code = '2200' AND je.status IN ('posted', 'reversed')
          `,
        ),
      ]);

      const policyByAgent = new Map(
        agentPoliciesRes.rows.map((row) => [Number(row.agentId), row]),
      );

      const riders: RiderCustodyAlertSummary[] = riderRowsRes.rows.map((row) => {
        const agentIdNum = Number(row.agentId);
        const specific = policyByAgent.get(agentIdNum);
        const maxCodCustodyPaise = Number(specific?.maxCodCustodyPaise ?? defaultPolicy.maxCodCustodyPaise);
        const maxRemittanceAgeHours = Number(specific?.maxRemittanceAgeHours ?? defaultPolicy.maxRemittanceAgeHours);
        const autoBlockDispatch = specific ? isPolicyBlockedFlag(specific.autoBlockDispatch) : defaultPolicy.autoBlockDispatch;
        const unremittedCashPaise = Number(row.unremittedCashPaise ?? 0);
        const pendingVerificationPaise = Number(row.pendingVerificationPaise ?? 0);
        const openShortagePaise = Number(row.openShortagePaise ?? 0);
        const openingBalance1120Paise = Number(row.openingBalance1120Paise ?? 0);
        const settledLegacyCollectionPaise = Number(row.settledLegacyCollectionPaise ?? 0);
        const gl1120BalancePaise = Number(row.gl1120BalancePaise ?? 0);
        const viewUnremitted = Number(row.viewUnremittedCashPaise ?? 0);
        const viewPending = Number(row.viewPendingVerificationPaise ?? 0);
        const oldestAgeHours = ageHoursSince(row.oldestUnremittedCollectedAt, options?.nowMs);
        return {
          agentId: agentIdNum,
          agentName: row.agentName,
          vehicleNumber: row.vehicleNumber,
          availabilityStatus: row.availabilityStatus,
          totalCollectedPaise: Number(row.totalCollectedPaise ?? 0),
          unremittedCashPaise,
          pendingVerificationPaise,
          openShortagePaise,
          openingBalance1120Paise,
          gl1120BalancePaise,
          oldestUnremittedCollectedAt: row.oldestUnremittedCollectedAt,
          oldestUnremittedAgeHours: oldestAgeHours,
          maxCodCustodyPaise,
          maxRemittanceAgeHours,
          autoBlockDispatch,
          custodyLimitBreached: unremittedCashPaise > maxCodCustodyPaise,
          remittanceSlaBreached: unremittedCashPaise > 0 && oldestAgeHours > maxRemittanceAgeHours,
          reconciled:
            gl1120BalancePaise
            === viewUnremitted
              + viewPending
              + openShortagePaise
              + openingBalance1120Paise
              - settledLegacyCollectionPaise,
        };
      });

      const totals = riders.reduce(
        (acc, r) => ({
          totalUnremittedPaise: acc.totalUnremittedPaise + r.unremittedCashPaise,
          totalPendingVerificationPaise: acc.totalPendingVerificationPaise + r.pendingVerificationPaise,
          totalOpenShortagePaise: acc.totalOpenShortagePaise + r.openShortagePaise,
          totalOpening1120Paise: acc.totalOpening1120Paise + r.openingBalance1120Paise,
          totalGl1120Paise: acc.totalGl1120Paise + r.gl1120BalancePaise,
          custodyAlertCount: acc.custodyAlertCount + (r.custodyLimitBreached ? 1 : 0),
          slaAlertCount: acc.slaAlertCount + (r.remittanceSlaBreached ? 1 : 0),
          allRidersReconciled: acc.allRidersReconciled && r.reconciled,
        }),
        {
          totalUnremittedPaise: 0,
          totalPendingVerificationPaise: 0,
          totalOpenShortagePaise: 0,
          totalOpening1120Paise: 0,
          totalGl1120Paise: 0,
          custodyAlertCount: 0,
          slaAlertCount: 0,
          allRidersReconciled: true,
        },
      );

      const vendor2200 = Number(clearing2200Res?.vendorClearingDebitPaise ?? 0);
      const platform2200 = Number(clearing2200Res?.platformClearingCreditPaise ?? 0);

      return {
        defaultPolicy,
        totals: {
          ...totals,
          vendorClearing2200DebitPaise: vendor2200,
          platformClearing2200CreditPaise: platform2200,
          clearing2200Reconciled: vendor2200 === platform2200,
        },
        riders,
        alerts: riders
          .filter((r) => r.custodyLimitBreached || r.remittanceSlaBreached)
          .map((r) => ({
            agentId: r.agentId,
            agentName: r.agentName,
            unremittedCashPaise: r.unremittedCashPaise,
            maxCodCustodyPaise: r.maxCodCustodyPaise,
            oldestUnremittedAgeHours: r.oldestUnremittedAgeHours,
            maxRemittanceAgeHours: r.maxRemittanceAgeHours,
            custodyLimitBreached: r.custodyLimitBreached,
            remittanceSlaBreached: r.remittanceSlaBreached,
          })),
        remittances: remittancesRes.rows.map((row) => ({
          ...row,
          id: Number(row.id),
          agentId: Number(row.agentId),
          submittedByProfileId: Number(row.submittedByProfileId),
          proofDocumentId: row.proofDocumentId === null ? null : Number(row.proofDocumentId),
          allocatedAmountPaise: Number(row.allocatedAmountPaise),
          verifiedAmountPaise: Number(row.verifiedAmountPaise),
          variancePaise: Number(row.variancePaise),
          verificationJournalEntryId: row.verificationJournalEntryId === null ? null : Number(row.verificationJournalEntryId),
          orderCount: Number(row.orderCount),
        })),
        discrepancies: discrepanciesRes.rows.map((row) => ({
          ...row,
          id: Number(row.id),
          agentId: Number(row.agentId),
          remittanceId: row.remittanceId === null ? null : Number(row.remittanceId),
          amountPaise: Number(row.amountPaise),
          resolvedPaise: Number(row.resolvedPaise),
          approvedByProfileId: row.approvedByProfileId === null ? null : Number(row.approvedByProfileId),
          resolutionJournalEntryId: row.resolutionJournalEntryId === null ? null : Number(row.resolutionJournalEntryId),
        })),
      };
    });
  }

  const agentFilterClause = options?.agentId ? "WHERE da.id = ?" : "";
  const agentFilterParams = options?.agentId ? [options.agentId] : [];

  const [defaultPolicy, agentPoliciesRes, riderRowsRes, remittancesRes, discrepanciesRes, clearing2200Res] = await Promise.all([
    getCodCustodyPolicy(db, null),
    db.prepare(`
      SELECT agent_id AS agentId, max_cod_custody_paise AS maxCodCustodyPaise,
        max_remittance_age_hours AS maxRemittanceAgeHours, auto_block_dispatch AS autoBlockDispatch
      FROM cod_custody_policies
      WHERE agent_id IS NOT NULL
    `).all<{
      agentId: number; maxCodCustodyPaise: number; maxRemittanceAgeHours: number; autoBlockDispatch: number;
    }>(),
    db.prepare(`
      SELECT s.agent_id AS agentId, s.agent_name AS agentName, da.vehicle_number AS vehicleNumber,
        da.availability_status AS availabilityStatus,
        s.total_collected_paise AS totalCollectedPaise,
        s.unremitted_cash_paise AS unremittedCashPaise,
        s.pending_verification_paise AS pendingVerificationPaise,
        s.open_shortage_paise AS openShortagePaise,
        s.opening_balance_1120_paise AS openingBalance1120Paise,
        s.gl_1120_custody_balance_paise AS gl1120BalancePaise,
        s.settled_legacy_collection_paise AS settledLegacyCollectionPaise,
        s.oldest_unremitted_collected_at AS oldestUnremittedCollectedAt
      FROM v_cod_rider_custody_summary s
      JOIN delivery_agents da ON da.id = s.agent_id
      ${agentFilterClause}
      ORDER BY s.unremitted_cash_paise DESC, s.gl_1120_custody_balance_paise DESC, s.agent_name ASC
    `).bind(...agentFilterParams).all<{
      agentId: number; agentName: string; vehicleNumber: string; availabilityStatus: string;
      totalCollectedPaise: number; unremittedCashPaise: number; pendingVerificationPaise: number;
      openShortagePaise: number; openingBalance1120Paise: number; gl1120BalancePaise: number;
      settledLegacyCollectionPaise: number; oldestUnremittedCollectedAt: string | null;
    }>(),
    db.prepare(`
      SELECT r.id, r.remittance_number AS remittanceNumber, r.agent_id AS agentId,
        ap.name AS agentName, r.submitted_by_profile_id AS submittedByProfileId,
        r.submitted_date AS submittedDate, r.deposit_mode AS depositMode,
        r.bank_account_code AS bankAccountCode, r.deposit_reference AS depositReference,
        r.proof_document_id AS proofDocumentId, r.allocated_amount_paise AS allocatedAmountPaise,
        r.verified_amount_paise AS verifiedAmountPaise, r.variance_paise AS variancePaise,
        r.status, r.rejection_reason AS rejectionReason, r.notes,
        r.verification_journal_entry_id AS verificationJournalEntryId,
        r.submitted_at AS submittedAt, r.verified_at AS verifiedAt,
        (SELECT COUNT(*) FROM cod_remittance_allocations a WHERE a.remittance_id = r.id) AS orderCount
      FROM cod_remittances r
      JOIN delivery_agents da ON da.id = r.agent_id
      JOIN account_profiles ap ON ap.id = da.profile_id
      WHERE 1 = 1
        ${options?.agentId ? "AND r.agent_id = ?" : ""}
        ${options?.status ? "AND r.status = ?" : ""}
      ORDER BY CASE WHEN r.status IN ('submitted','under_review') THEN 0 ELSE 1 END, r.id ASC
      LIMIT ?
    `).bind(
      ...(options?.agentId ? [options.agentId] : []),
      ...(options?.status ? [options.status] : []),
      limit,
    ).all(),
    db.prepare(`
      SELECT d.id, d.discrepancy_number AS discrepancyNumber, d.agent_id AS agentId,
        ap.name AS agentName, d.remittance_id AS remittanceId,
        d.discrepancy_type AS discrepancyType, d.amount_paise AS amountPaise,
        d.resolved_paise AS resolvedPaise, d.resolution_status AS resolutionStatus,
        d.recovery_reference AS recoveryReference, d.approval_reason AS approvalReason,
        d.approved_by_profile_id AS approvedByProfileId,
        d.resolution_journal_entry_id AS resolutionJournalEntryId,
        d.created_at AS createdAt, d.resolved_at AS resolvedAt
      FROM cod_discrepancies d
      JOIN delivery_agents da ON da.id = d.agent_id
      JOIN account_profiles ap ON ap.id = da.profile_id
      ${options?.agentId ? "WHERE d.agent_id = ?" : ""}
      ORDER BY CASE WHEN d.resolution_status IN ('open_under_investigation','partially_resolved') THEN 0 ELSE 1 END, d.id DESC
      LIMIT ?
    `).bind(...(options?.agentId ? [options.agentId] : []), limit).all(),
    db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN je.entity_scope = 'vendor' AND jes.source_table = 'orders' AND jes.posting_event = 'cod_order_delivered_vendor' THEN jel.debit_paise ELSE 0 END), 0) AS vendorClearingDebitPaise,
        COALESCE(SUM(CASE WHEN je.entity_scope = 'platform' AND jes.source_table = 'cod_collections' AND jes.posting_event = 'cod_rider_collected' THEN jel.credit_paise ELSE 0 END), 0) AS platformClearingCreditPaise
      FROM journal_entry_lines jel
      JOIN journal_entries je ON je.id = jel.journal_entry_id
      JOIN journal_entry_sources jes ON jes.journal_entry_id = je.id
      JOIN chart_of_accounts coa ON coa.id = jel.account_id
      WHERE coa.code = '2200' AND je.status IN ('posted', 'reversed')
    `).first<{ vendorClearingDebitPaise: number; platformClearingCreditPaise: number }>(),
  ]);

  const policyByAgent = new Map(
    (agentPoliciesRes.results ?? []).map((row) => [row.agentId, row]),
  );

  const riders: RiderCustodyAlertSummary[] = (riderRowsRes.results ?? []).map((row) => {
    const specific = policyByAgent.get(row.agentId);
    const maxCodCustodyPaise = specific?.maxCodCustodyPaise ?? defaultPolicy.maxCodCustodyPaise;
    const maxRemittanceAgeHours = specific?.maxRemittanceAgeHours ?? defaultPolicy.maxRemittanceAgeHours;
    const autoBlockDispatch = specific ? Number(specific.autoBlockDispatch) === 1 : defaultPolicy.autoBlockDispatch;
    const unremittedCashPaise = Number(row.unremittedCashPaise ?? 0);
    const pendingVerificationPaise = Number(row.pendingVerificationPaise ?? 0);
    const openShortagePaise = Number(row.openShortagePaise ?? 0);
    const openingBalance1120Paise = Number(row.openingBalance1120Paise ?? 0);
    const settledLegacyCollectionPaise = Number(row.settledLegacyCollectionPaise ?? 0);
    const gl1120BalancePaise = Number(row.gl1120BalancePaise ?? 0);
    const oldestAgeHours = ageHoursSince(row.oldestUnremittedCollectedAt, options?.nowMs);
    return {
      agentId: row.agentId,
      agentName: row.agentName,
      vehicleNumber: row.vehicleNumber,
      availabilityStatus: row.availabilityStatus,
      totalCollectedPaise: Number(row.totalCollectedPaise ?? 0),
      unremittedCashPaise,
      pendingVerificationPaise,
      openShortagePaise,
      openingBalance1120Paise,
      gl1120BalancePaise,
      oldestUnremittedCollectedAt: row.oldestUnremittedCollectedAt,
      oldestUnremittedAgeHours: oldestAgeHours,
      maxCodCustodyPaise,
      maxRemittanceAgeHours,
      autoBlockDispatch,
      custodyLimitBreached: unremittedCashPaise > maxCodCustodyPaise,
      remittanceSlaBreached: unremittedCashPaise > 0 && oldestAgeHours > maxRemittanceAgeHours,
      reconciled:
        gl1120BalancePaise
        === unremittedCashPaise
          + pendingVerificationPaise
          + openShortagePaise
          + openingBalance1120Paise
          - settledLegacyCollectionPaise,
    };
  });

  const totals = riders.reduce(
    (acc, r) => ({
      totalUnremittedPaise: acc.totalUnremittedPaise + r.unremittedCashPaise,
      totalPendingVerificationPaise: acc.totalPendingVerificationPaise + r.pendingVerificationPaise,
      totalOpenShortagePaise: acc.totalOpenShortagePaise + r.openShortagePaise,
      totalOpening1120Paise: acc.totalOpening1120Paise + r.openingBalance1120Paise,
      totalGl1120Paise: acc.totalGl1120Paise + r.gl1120BalancePaise,
      custodyAlertCount: acc.custodyAlertCount + (r.custodyLimitBreached ? 1 : 0),
      slaAlertCount: acc.slaAlertCount + (r.remittanceSlaBreached ? 1 : 0),
      allRidersReconciled: acc.allRidersReconciled && r.reconciled,
    }),
    {
      totalUnremittedPaise: 0,
      totalPendingVerificationPaise: 0,
      totalOpenShortagePaise: 0,
      totalOpening1120Paise: 0,
      totalGl1120Paise: 0,
      custodyAlertCount: 0,
      slaAlertCount: 0,
      allRidersReconciled: true,
    },
  );

  const vendor2200 = Number(clearing2200Res?.vendorClearingDebitPaise ?? 0);
  const platform2200 = Number(clearing2200Res?.platformClearingCreditPaise ?? 0);

  return {
    defaultPolicy,
    totals: {
      ...totals,
      vendorClearing2200DebitPaise: vendor2200,
      platformClearing2200CreditPaise: platform2200,
      clearing2200Reconciled: vendor2200 === platform2200,
    },
    riders,
    alerts: riders
      .filter((r) => r.custodyLimitBreached || r.remittanceSlaBreached)
      .map((r) => ({
        agentId: r.agentId,
        agentName: r.agentName,
        unremittedCashPaise: r.unremittedCashPaise,
        maxCodCustodyPaise: r.maxCodCustodyPaise,
        oldestUnremittedAgeHours: r.oldestUnremittedAgeHours,
        maxRemittanceAgeHours: r.maxRemittanceAgeHours,
        custodyLimitBreached: r.custodyLimitBreached,
        remittanceSlaBreached: r.remittanceSlaBreached,
      })),
    remittances: remittancesRes.results ?? [],
    discrepancies: discrepanciesRes.results ?? [],
  };
}

/**
 * Loads full Admin detail for a single COD remittance batch including allocated orders and verification record.
 */
export async function getAdminCodRemittanceDetail(db: CodCustodyDb, remittanceId: number) {
  if (!Number.isInteger(remittanceId) || remittanceId < 1) {
    throw new GlDomainError("Remittance ID is invalid", 400, "cod_invalid_remittance_id");
  }
  if (isPgDb(db)) {
    return runInOptionalPgReadOnly(db, async (tx) => {
      const remRow = await tx.queryOne<Record<string, unknown>>(
        `
          SELECT r.id, r.remittance_number AS "remittanceNumber", r.agent_id AS "agentId",
            ap.name AS "agentName", r.submitted_by_profile_id AS "submittedByProfileId",
            sub_ap.name AS "submittedByName", r.submitted_date::text AS "submittedDate",
            r.deposit_mode AS "depositMode", r.bank_account_code AS "bankAccountCode",
            r.deposit_reference AS "depositReference", r.deposit_timestamp AS "depositTimestamp",
            r.proof_document_id AS "proofDocumentId", r.allocated_amount_paise AS "allocatedAmountPaise",
            r.claimed_amount_paise AS "claimedAmountPaise", r.verified_amount_paise AS "verifiedAmountPaise",
            r.variance_paise AS "variancePaise", r.status, r.rejection_reason AS "rejectionReason",
            r.notes, r.verification_journal_entry_id AS "verificationJournalEntryId",
            je.journal_number AS "verificationJournalNumber",
            r.submitted_at::text AS "submittedAt", r.verified_at::text AS "verifiedAt"
          FROM cod_remittances r
          JOIN delivery_agents da ON da.id = r.agent_id
          JOIN account_profiles ap ON ap.id = da.profile_id
          JOIN account_profiles sub_ap ON sub_ap.id = r.submitted_by_profile_id
          LEFT JOIN journal_entries je ON je.id = r.verification_journal_entry_id
          WHERE r.id = $1
          LIMIT 1
        `,
        [remittanceId],
      );
      if (!remRow) return null;

      const [allocationsRes, verRow, discrepanciesRes] = await Promise.all([
        tx.query<Record<string, unknown>>(
          `
            SELECT a.id, a.collection_id AS "collectionId", c.collection_number AS "collectionNumber",
              c.order_id AS "orderId", o.order_number AS "orderNumber", v.business_name AS "businessName",
              c.collection_date::text AS "collectionDate", a.allocated_paise AS "allocatedPaise",
              a.verified_paise AS "verifiedPaise", a.status, c.status AS "collectionStatus"
            FROM cod_remittance_allocations a
            JOIN cod_collections c ON c.id = a.collection_id
            JOIN orders o ON o.id = c.order_id
            JOIN vendors v ON v.id = c.vendor_id
            WHERE a.remittance_id = $1
            ORDER BY a.id ASC
          `,
          [remittanceId],
        ),
        tx.queryOne<Record<string, unknown>>(
          `
            SELECT dv.id, dv.decision, dv.verified_by_profile_id AS "verifiedByProfileId",
              ver_ap.name AS "verifiedByName", dv.expected_paise AS "expectedPaise",
              dv.verified_paise AS "verifiedPaise", dv.variance_paise AS "variancePaise",
              dv.bank_statement_ref AS "bankStatementRef", dv.verification_date::text AS "verificationDate",
              dv.notes, dv.platform_journal_entry_id AS "platformJournalEntryId",
              dv.verified_at::text AS "verifiedAt"
            FROM cod_deposit_verifications dv
            JOIN account_profiles ver_ap ON ver_ap.id = dv.verified_by_profile_id
            WHERE dv.remittance_id = $1
            LIMIT 1
          `,
          [remittanceId],
        ),
        tx.query<Record<string, unknown>>(
          `
            SELECT id, discrepancy_number AS "discrepancyNumber", amount_paise AS "amountPaise",
              resolved_paise AS "resolvedPaise", resolution_status AS "resolutionStatus",
              created_at::text AS "createdAt", resolved_at::text AS "resolvedAt"
            FROM cod_discrepancies
            WHERE remittance_id = $1
            ORDER BY id DESC
          `,
          [remittanceId],
        ),
      ]);

      return {
        remittance: {
          ...remRow,
          id: Number(remRow.id),
          agentId: Number(remRow.agentId),
          submittedByProfileId: Number(remRow.submittedByProfileId),
          proofDocumentId: remRow.proofDocumentId === null ? null : Number(remRow.proofDocumentId),
          allocatedAmountPaise: Number(remRow.allocatedAmountPaise),
          claimedAmountPaise: Number(remRow.claimedAmountPaise),
          verifiedAmountPaise: Number(remRow.verifiedAmountPaise),
          variancePaise: Number(remRow.variancePaise),
          verificationJournalEntryId: remRow.verificationJournalEntryId === null ? null : Number(remRow.verificationJournalEntryId),
        },
        allocations: allocationsRes.rows.map((a) => ({
          ...a,
          id: Number(a.id),
          collectionId: Number(a.collectionId),
          orderId: Number(a.orderId),
          allocatedPaise: Number(a.allocatedPaise),
          verifiedPaise: Number(a.verifiedPaise),
        })),
        verification: verRow
          ? {
              ...verRow,
              id: Number(verRow.id),
              verifiedByProfileId: Number(verRow.verifiedByProfileId),
              expectedPaise: Number(verRow.expectedPaise),
              verifiedPaise: Number(verRow.verifiedPaise),
              variancePaise: Number(verRow.variancePaise),
              platformJournalEntryId: verRow.platformJournalEntryId === null ? null : Number(verRow.platformJournalEntryId),
            }
          : null,
        discrepancies: discrepanciesRes.rows.map((d) => ({
          ...d,
          id: Number(d.id),
          amountPaise: Number(d.amountPaise),
          resolvedPaise: Number(d.resolvedPaise),
        })),
      };
    });
  }
  const remittance = await db.prepare(`
    SELECT r.id, r.remittance_number AS remittanceNumber, r.agent_id AS agentId,
      ap.name AS agentName, r.submitted_by_profile_id AS submittedByProfileId,
      sub_ap.name AS submittedByName, r.submitted_date AS submittedDate,
      r.deposit_mode AS depositMode, r.bank_account_code AS bankAccountCode,
      r.deposit_reference AS depositReference, r.deposit_timestamp AS depositTimestamp,
      r.proof_document_id AS proofDocumentId, r.allocated_amount_paise AS allocatedAmountPaise,
      r.claimed_amount_paise AS claimedAmountPaise, r.verified_amount_paise AS verifiedAmountPaise,
      r.variance_paise AS variancePaise, r.status, r.rejection_reason AS rejectionReason,
      r.notes, r.verification_journal_entry_id AS verificationJournalEntryId,
      je.journal_number AS verificationJournalNumber,
      r.submitted_at AS submittedAt, r.verified_at AS verifiedAt
    FROM cod_remittances r
    JOIN delivery_agents da ON da.id = r.agent_id
    JOIN account_profiles ap ON ap.id = da.profile_id
    JOIN account_profiles sub_ap ON sub_ap.id = r.submitted_by_profile_id
    LEFT JOIN journal_entries je ON je.id = r.verification_journal_entry_id
    WHERE r.id = ?
    LIMIT 1
  `).bind(remittanceId).first();
  if (!remittance) return null;

  const [allocations, verification, discrepancies] = await Promise.all([
    db.prepare(`
      SELECT a.id, a.collection_id AS collectionId, c.collection_number AS collectionNumber,
        c.order_id AS orderId, o.order_number AS orderNumber, v.business_name AS businessName,
        c.collection_date AS collectionDate, a.allocated_paise AS allocatedPaise,
        a.verified_paise AS verifiedPaise, a.status, c.status AS collectionStatus
      FROM cod_remittance_allocations a
      JOIN cod_collections c ON c.id = a.collection_id
      JOIN orders o ON o.id = c.order_id
      JOIN vendors v ON v.id = c.vendor_id
      WHERE a.remittance_id = ?
      ORDER BY a.id ASC
    `).bind(remittanceId).all(),
    db.prepare(`
      SELECT dv.id, dv.decision, dv.verified_by_profile_id AS verifiedByProfileId,
        ver_ap.name AS verifiedByName, dv.expected_paise AS expectedPaise,
        dv.verified_paise AS verifiedPaise, dv.variance_paise AS variancePaise,
        dv.bank_statement_ref AS bankStatementRef, dv.verification_date AS verificationDate,
        dv.notes, dv.platform_journal_entry_id AS platformJournalEntryId,
        dv.verified_at AS verifiedAt
      FROM cod_deposit_verifications dv
      JOIN account_profiles ver_ap ON ver_ap.id = dv.verified_by_profile_id
      WHERE dv.remittance_id = ?
      LIMIT 1
    `).bind(remittanceId).first(),
    db.prepare(`
      SELECT id, discrepancy_number AS discrepancyNumber, amount_paise AS amountPaise,
        resolved_paise AS resolvedPaise, resolution_status AS resolutionStatus,
        created_at AS createdAt, resolved_at AS resolvedAt
      FROM cod_discrepancies
      WHERE remittance_id = ?
      ORDER BY id DESC
    `).bind(remittanceId).all(),
  ]);

  return {
    remittance,
    allocations: allocations.results ?? [],
    verification: verification ?? null,
    discrepancies: discrepancies.results ?? [],
  };
}

/**
 * Verifies a rider COD remittance batch (`COD-OD-04`, `COD-OD-05`, `COD-OD-07` Approved Options):
 * - Blocks self-verification (`HTTP 403 cod_self_verification_forbidden`).
 * - Blocks excess verification `verifiedAmountPaise > allocatedAmountPaise` (`HTTP 409`) and preserves audit log.
 * - Never touches `orders.payment_status` (`COD-OD-03`).
 */
export async function verifyCodRemittanceBatch(input: {
  db: CodCustodyDb;
  actorProfileId: number;
  remittanceId: number;
  idempotencyKey: unknown;
  verifiedAmountPaise: unknown;
  verificationDate?: unknown;
  bankStatementRef?: unknown;
  notes?: unknown;
  requestId?: string;
}) {
  if (!Number.isInteger(input.remittanceId) || input.remittanceId < 1) {
    throw new GlDomainError("Remittance ID is invalid", 400, "cod_invalid_remittance_id");
  }
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const verifiedAmountPaise = Number(input.verifiedAmountPaise);
  if (!Number.isInteger(verifiedAmountPaise) || verifiedAmountPaise < 1) {
    throw new GlDomainError("verifiedAmountPaise must be a positive integer (use reject for 0)", 400, "cod_invalid_verified_amount");
  }
  const verificationDate = requireIsoDate(String(input.verificationDate ?? istDateString()), "verificationDate")!;
  if (verificationDate > istDateString()) {
    throw new GlDomainError("verificationDate cannot be in the future", 400, "cod_future_verification_date");
  }
  const bankStatementRef = String(input.bankStatementRef ?? "").trim().slice(0, 120);
  const notes = String(input.notes ?? "").trim().slice(0, 300);

  if (isPgDb(input.db)) {
    const pgDb = input.db;
    const precheck = await runInOptionalPgTransaction(pgDb, async (tx) => {
      const rem = await tx.queryOne<{
        id: number; remittanceNumber: string; agentId: number; submittedByProfileId: number;
        submittedDate: string; depositMode: CodDepositMode; bankAccountCode: string;
        depositReference: string; proofDocumentId: number | null; allocatedAmountPaise: number;
        status: string;
      }>(
        `
          SELECT id, remittance_number AS "remittanceNumber", agent_id AS "agentId",
            submitted_by_profile_id AS "submittedByProfileId", submitted_date::text AS "submittedDate",
            deposit_mode AS "depositMode", bank_account_code AS "bankAccountCode",
            deposit_reference AS "depositReference", proof_document_id AS "proofDocumentId",
            allocated_amount_paise AS "allocatedAmountPaise", status
          FROM cod_remittances
          WHERE id = $1
          LIMIT 1
          FOR UPDATE
        `,
        [input.remittanceId],
      );
      if (!rem) {
        throw new GlDomainError("Remittance was not found", 404, "cod_remittance_not_found");
      }
      const allocatedAmountPaise = Number(rem.allocatedAmountPaise);
      if (Number(rem.submittedByProfileId) === input.actorProfileId) {
        throw new GlDomainError("Deposit submitter cannot verify their own remittance", 403, "cod_self_verification_forbidden");
      }
      if (verificationDate < rem.submittedDate) {
        throw new GlDomainError(
          `verificationDate ${verificationDate} cannot precede remittance submittedDate ${rem.submittedDate}`,
          400,
          "cod_invalid_verification_date",
        );
      }

      const existingVer = await tx.queryOne<{
        decision: string; verifiedPaise: number; verificationDate: string;
        bankStatementRef: string; idempotencyKey: string;
      }>(
        `
          SELECT decision, verified_paise AS "verifiedPaise",
            verification_date::text AS "verificationDate",
            bank_statement_ref AS "bankStatementRef",
            idempotency_key AS "idempotencyKey"
          FROM cod_deposit_verifications
          WHERE remittance_id = $1
          LIMIT 1
        `,
        [input.remittanceId],
      );
      if (existingVer) {
        if (
          existingVer.idempotencyKey === idempotencyKey
          && Number(existingVer.verifiedPaise) === verifiedAmountPaise
          && existingVer.verificationDate === verificationDate
          && existingVer.bankStatementRef === bankStatementRef
          && existingVer.decision !== "rejected"
        ) {
          const detail = await getAdminCodRemittanceDetail(tx, input.remittanceId);
          return { kind: "replay" as const, detail };
        }
        throw new GlDomainError("This remittance has already been finalized", 409, "cod_remittance_already_finalized");
      }

      if (!["submitted", "under_review"].includes(rem.status)) {
        throw new GlDomainError(`Remittance ${rem.remittanceNumber} is already ${rem.status}`, 409, "cod_remittance_already_finalized");
      }

      if (verifiedAmountPaise > allocatedAmountPaise) {
        await insertPgAccountingAudit(tx, {
          entityScope: "platform",
          vendorId: null,
          actorProfileId: input.actorProfileId,
          action: "cod.remittance.verify_excess_blocked",
          targetTable: "cod_remittances",
          targetId: Number(rem.id),
          before: { allocatedAmountPaise, status: rem.status },
          after: { attemptedVerifiedAmountPaise: verifiedAmountPaise, bankStatementRef },
          reason: notes || `Blocked excess remittance verification (${verifiedAmountPaise} > ${allocatedAmountPaise}) per COD-OD-05 Option B`,
          requestId: input.requestId,
        });
        return { kind: "excess_blocked" as const, allocatedAmountPaise };
      }

      if (rem.depositMode !== "company_cash_office") {
        if (bankStatementRef.length < 3) {
          throw new GlDomainError(
            "Bank statement or confirmed UPI/NEFT receipt reference (>= 3 chars) is required (COD-OD-07 Option A)",
            400,
            "cod_bank_confirmation_required",
          );
        }
        if (!rem.proofDocumentId || rem.depositReference.trim().length < 4) {
          throw new GlDomainError(
            "Remittance is missing required deposit reference or cod_deposit_proof attachment",
            409,
            "cod_proof_missing",
          );
        }
      }

      const shortagePaise = allocatedAmountPaise - verifiedAmountPaise;
      if (shortagePaise > 0 && notes.length < 5) {
        throw new GlDomainError("Explanation notes (>= 5 chars) are required for shortage verification", 400, "cod_shortage_notes_required");
      }

      const allocSumRow = await tx.queryOne<{ allocCount: number; allocSum: number }>(
        `
          SELECT COUNT(*)::int AS "allocCount", COALESCE(SUM(allocated_paise), 0)::bigint AS "allocSum"
          FROM cod_remittance_allocations
          WHERE remittance_id = $1 AND status = 'active'
        `,
        [Number(rem.id)],
      );
      if (!Number(allocSumRow?.allocCount ?? 0) || Number(allocSumRow?.allocSum ?? 0) !== allocatedAmountPaise) {
        throw new GlDomainError("Remittance allocations do not reconcile to batch total", 409, "cod_allocation_mismatch");
      }

      return { kind: "ready" as const };
    });

    if (precheck.kind === "replay") {
      return { ...precheck.detail, replayed: true as const };
    }
    if (precheck.kind === "excess_blocked") {
      throw new GlDomainError(
        `Verified deposit (${verifiedAmountPaise} paise) exceeds allocated COD batch total (${precheck.allocatedAmountPaise} paise). Add missing COD orders or resolve excess offline before verifying.`,
        409,
        "cod_excess_verification_blocked",
      );
    }

    await assertPlatformGlActive(pgDb, verificationDate);
    throw new GlDomainError(
      "PostgreSQL COD remittance verification requires Stage 2C platform GL posting",
      409,
      "pg_cod_gl_deferred",
    );
  }

  const rem = await input.db.prepare(`
    SELECT id, remittance_number AS remittanceNumber, agent_id AS agentId,
      submitted_by_profile_id AS submittedByProfileId, submitted_date AS submittedDate,
      deposit_mode AS depositMode, bank_account_code AS bankAccountCode,
      deposit_reference AS depositReference, proof_document_id AS proofDocumentId,
      allocated_amount_paise AS allocatedAmountPaise, status
    FROM cod_remittances
    WHERE id = ?
    LIMIT 1
  `).bind(input.remittanceId).first<{
    id: number; remittanceNumber: string; agentId: number; submittedByProfileId: number;
    submittedDate: string; depositMode: CodDepositMode; bankAccountCode: string;
    depositReference: string; proofDocumentId: number | null; allocatedAmountPaise: number;
    status: string;
  }>();
  if (!rem) {
    throw new GlDomainError("Remittance was not found", 404, "cod_remittance_not_found");
  }
  if (rem.submittedByProfileId === input.actorProfileId) {
    throw new GlDomainError("Deposit submitter cannot verify their own remittance", 403, "cod_self_verification_forbidden");
  }
  if (verificationDate < rem.submittedDate) {
    throw new GlDomainError(
      `verificationDate ${verificationDate} cannot precede remittance submittedDate ${rem.submittedDate}`,
      400,
      "cod_invalid_verification_date",
    );
  }

  // Idempotent replay check
  const existingVer = await input.db.prepare(`
    SELECT id, decision, expected_paise AS expectedPaise, verified_paise AS verifiedPaise,
      variance_paise AS variancePaise, bank_statement_ref AS bankStatementRef,
      verification_date AS verificationDate, notes, platform_journal_entry_id AS platformJournalEntryId,
      idempotency_key AS idempotencyKey, verified_at AS verifiedAt
    FROM cod_deposit_verifications
    WHERE remittance_id = ?
    LIMIT 1
  `).bind(input.remittanceId).first<{
    id: number; decision: string; expectedPaise: number; verifiedPaise: number;
    variancePaise: number; bankStatementRef: string; verificationDate: string;
    notes: string; platformJournalEntryId: number | null; idempotencyKey: string; verifiedAt: string;
  }>();

  if (existingVer) {
    if (
      existingVer.idempotencyKey === idempotencyKey
      && existingVer.verifiedPaise === verifiedAmountPaise
      && existingVer.verificationDate === verificationDate
      && existingVer.bankStatementRef === bankStatementRef
      && existingVer.decision !== "rejected"
    ) {
      const detail = await getAdminCodRemittanceDetail(input.db, input.remittanceId);
      return { ...detail, replayed: true as const };
    }
    throw new GlDomainError("This remittance has already been finalized", 409, "cod_remittance_already_finalized");
  }

  if (!["submitted", "under_review"].includes(rem.status)) {
    throw new GlDomainError(`Remittance ${rem.remittanceNumber} is already ${rem.status}`, 409, "cod_remittance_already_finalized");
  }

  // COD-OD-05 Approved Option B: Reject excess with HTTP 409 and preserve immutable audit log.
  if (verifiedAmountPaise > rem.allocatedAmountPaise) {
    const excessAudit = prepareAccountingAuditStatement(input.db, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "cod.remittance.verify_excess_blocked",
      targetTable: "cod_remittances",
      targetId: rem.id,
      before: { allocatedAmountPaise: rem.allocatedAmountPaise, status: rem.status },
      after: { attemptedVerifiedAmountPaise: verifiedAmountPaise, bankStatementRef },
      reason: notes || `Blocked excess remittance verification (${verifiedAmountPaise} > ${rem.allocatedAmountPaise}) per COD-OD-05 Option B`,
      requestId: input.requestId,
    });
    await input.db.batch([excessAudit]);
    throw new GlDomainError(
      `Verified deposit (${verifiedAmountPaise} paise) exceeds allocated COD batch total (${rem.allocatedAmountPaise} paise). Add missing COD orders or resolve excess offline before verifying.`,
      409,
      "cod_excess_verification_blocked",
    );
  }

  if (rem.depositMode !== "company_cash_office") {
    if (bankStatementRef.length < 3) {
      throw new GlDomainError(
        "Bank statement or confirmed UPI/NEFT receipt reference (>= 3 chars) is required (COD-OD-07 Option A)",
        400,
        "cod_bank_confirmation_required",
      );
    }
    if (!rem.proofDocumentId || rem.depositReference.trim().length < 4) {
      throw new GlDomainError(
        "Remittance is missing required deposit reference or cod_deposit_proof attachment",
        409,
        "cod_proof_missing",
      );
    }
  }

  const shortagePaise = rem.allocatedAmountPaise - verifiedAmountPaise;
  const decision = shortagePaise === 0 ? "verified_matched" : "verified_short";
  if (shortagePaise > 0 && notes.length < 5) {
    throw new GlDomainError("Explanation notes (>= 5 chars) are required for shortage verification", 400, "cod_shortage_notes_required");
  }

  const allocationsRes = await input.db.prepare(`
    SELECT id, collection_id AS collectionId, allocated_paise AS allocatedPaise
    FROM cod_remittance_allocations
    WHERE remittance_id = ? AND status = 'active'
    ORDER BY id ASC
  `).bind(rem.id).all<{ id: number; collectionId: number; allocatedPaise: number }>();

  const allocations = allocationsRes.results ?? [];
  const allocSum = allocations.reduce((sum, a) => sum + Number(a.allocatedPaise), 0);
  if (!allocations.length || allocSum !== rem.allocatedAmountPaise) {
    throw new GlDomainError("Remittance allocations do not reconcile to batch total", 409, "cod_allocation_mismatch");
  }

  await assertPlatformGlActive(input.db, verificationDate);
  await assertPlatformPeriodOpen(input.db, verificationDate);

  const glPrepared = await prepareCodVerificationGlStatements({
    db: input.db,
    actorProfileId: input.actorProfileId,
    remittanceId: rem.id,
    remittanceNumber: rem.remittanceNumber,
    agentId: rem.agentId,
    depositMode: rem.depositMode,
    verificationDate,
    allocatedAmountPaise: rem.allocatedAmountPaise,
    verifiedAmountPaise,
    bankStatementRef,
    requestId: input.requestId,
  });

  if (!glPrepared.journalEntryId) {
    throw new GlDomainError("Platform verification journal could not be prepared", 500, "cod_verification_je_failed");
  }

  const verificationId = await allocateEntityId(input.db, "cod_deposit_verifications");
  const discrepancyId = shortagePaise > 0 ? await allocateEntityId(input.db, "cod_discrepancies") : null;
  const discrepancyNumber = discrepancyId ? formatCodDocNumber("CODD", verificationDate, discrepancyId) : null;
  const nowIso = new Date().toISOString();

  // FIFO allocation of verified cash across whole-order allocations so GL 1120 === sum(open buckets) holds identically.
  let remainingVerified = verifiedAmountPaise;
  const allocUpdates: D1PreparedStatement[] = [];
  const collectionUpdates: D1PreparedStatement[] = [];
  let primaryShortCollectionId: number | null = null;

  for (const alloc of allocations) {
    const shareVerified = Math.min(Number(alloc.allocatedPaise), remainingVerified);
    remainingVerified -= shareVerified;
    const isShortCollection = shareVerified < Number(alloc.allocatedPaise);
    if (isShortCollection && primaryShortCollectionId === null) {
      primaryShortCollectionId = alloc.collectionId;
    }
    allocUpdates.push(
      input.db.prepare(`
        UPDATE cod_remittance_allocations
        SET verified_paise = ?, status = 'verified'
        WHERE id = ? AND status = 'active'
      `).bind(shareVerified, alloc.id),
      // collection status transitions from 'remitted_pending_verification' -> 'verified_settled' or 'settled_with_shortage'.
    );
    collectionUpdates.push(
      input.db.prepare(`
        UPDATE cod_collections
        SET verified_paise = ?,
            status = ?,
            updated_at = ?
        WHERE id = ? AND status = 'remitted_pending_verification'
      `).bind(shareVerified, isShortCollection ? "settled_with_shortage" : "verified_settled", nowIso, alloc.collectionId),
    );
  }

  const statements: D1PreparedStatement[] = [
    ...glPrepared.statements,
    input.db.prepare(`
      INSERT INTO cod_deposit_verifications (
        id, remittance_id, decision, verified_by_profile_id, submitted_by_profile_id,
        expected_paise, verified_paise, variance_paise, bank_statement_ref,
        verification_date, notes, platform_journal_entry_id, idempotency_key, verified_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      verificationId,
      rem.id,
      decision,
      input.actorProfileId,
      rem.submittedByProfileId,
      rem.allocatedAmountPaise,
      verifiedAmountPaise,
      -shortagePaise,
      bankStatementRef,
      verificationDate,
      notes,
      glPrepared.journalEntryId,
      idempotencyKey,
      nowIso,
    ),
    input.db.prepare(`
      UPDATE cod_remittances
      SET status = ?,
          verified_amount_paise = ?,
          variance_paise = ?,
          notes = CASE WHEN ? <> '' THEN ? ELSE notes END,
          verification_journal_entry_id = ?,
          verified_at = ?,
          updated_at = ?
      WHERE id = ? AND status IN ('submitted', 'under_review')
    `).bind(
      decision,
      verifiedAmountPaise,
      -shortagePaise,
      notes,
      notes,
      glPrepared.journalEntryId,
      nowIso,
      nowIso,
      rem.id,
    ),
    ...allocUpdates,
    ...collectionUpdates,
  ];

  if (discrepancyId && discrepancyNumber) {
    statements.push(
      input.db.prepare(`
        INSERT INTO cod_discrepancies (
          id, discrepancy_number, agent_id, remittance_id, collection_id,
          discrepancy_type, amount_paise, resolved_paise, resolution_status,
          created_by_profile_id, initial_journal_entry_id, idempotency_key, created_at
        )
        VALUES (?, ?, ?, ?, ?, 'shortage', ?, 0, 'open_under_investigation', ?, ?, ?, ?)
      `).bind(
        discrepancyId,
        discrepancyNumber,
        rem.agentId,
        rem.id,
        primaryShortCollectionId,
        shortagePaise,
        input.actorProfileId,
        glPrepared.journalEntryId,
        `cod:disc:rem:${rem.id}`,
        nowIso,
      ),
    );
  }

  statements.push(
    prepareAccountingAuditStatement(input.db, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: decision === "verified_matched" ? "cod.remittance.verified_matched" : "cod.remittance.verified_short",
      targetTable: "cod_remittances",
      targetId: rem.id,
      before: { status: rem.status, allocatedAmountPaise: rem.allocatedAmountPaise },
      after: {
        decision,
        verifiedAmountPaise,
        shortagePaise,
        bankAccountCode: rem.bankAccountCode,
        bankStatementRef,
        platformJournalEntryId: glPrepared.journalEntryId,
        discrepancyId,
      },
      reason: notes || `Verified COD remittance ${rem.remittanceNumber}`,
      requestId: input.requestId,
    }),
  );

  try {
    await input.db.batch(statements);
  } catch (error) {
    const raced = await input.db.prepare(
      "SELECT idempotency_key AS idempotencyKey, verified_paise AS verifiedPaise, verification_date AS verificationDate, bank_statement_ref AS bankStatementRef, decision FROM cod_deposit_verifications WHERE remittance_id = ? LIMIT 1",
    ).bind(rem.id).first<{
      idempotencyKey: string; verifiedPaise: number; verificationDate: string; bankStatementRef: string; decision: string;
    }>().catch(() => null);
    if (
      raced
      && raced.idempotencyKey === idempotencyKey
      && raced.verifiedPaise === verifiedAmountPaise
      && raced.verificationDate === verificationDate
      && raced.bankStatementRef === bankStatementRef
      && raced.decision !== "rejected"
    ) {
      const detail = await getAdminCodRemittanceDetail(input.db, rem.id);
      return { ...detail, replayed: true as const };
    }
    mapPostingDbError(error);
  }

  const detail = await getAdminCodRemittanceDetail(input.db, rem.id);
  return { ...detail, replayed: false as const };
}

/**
 * Rejects a pending COD remittance batch with zero GL impact, releasing linked collections back to `collected_by_rider`.
 */
export async function rejectCodRemittanceBatch(input: {
  db: CodCustodyDb;
  actorProfileId: number;
  remittanceId: number;
  idempotencyKey: unknown;
  reason: unknown;
  requestId?: string;
}) {
  if (!Number.isInteger(input.remittanceId) || input.remittanceId < 1) {
    throw new GlDomainError("Remittance ID is invalid", 400, "cod_invalid_remittance_id");
  }
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const reason = parseNonEmptyText(input.reason, "Rejection reason", 5, 300);

  if (isPgDb(input.db)) {
    const pgDb = input.db;
    try {
      return await runInOptionalPgTransaction(pgDb, async (tx) => {
        const rem = await tx.queryOne<{
          id: number; remittanceNumber: string; agentId: number; submittedByProfileId: number;
          allocatedAmountPaise: number; status: string;
        }>(
          `
            SELECT id, remittance_number AS "remittanceNumber", agent_id AS "agentId",
              submitted_by_profile_id AS "submittedByProfileId", allocated_amount_paise AS "allocatedAmountPaise",
              status
            FROM cod_remittances
            WHERE id = $1
            LIMIT 1
            FOR UPDATE
          `,
          [input.remittanceId],
        );
        if (!rem) {
          throw new GlDomainError("Remittance was not found", 404, "cod_remittance_not_found");
        }
        if (Number(rem.submittedByProfileId) === input.actorProfileId) {
          throw new GlDomainError("Deposit submitter cannot finalize or reject their own remittance", 403, "cod_self_verification_forbidden");
        }

        const existingVer = await tx.queryOne<{ decision: string; notes: string; idempotencyKey: string }>(
          `
            SELECT decision, notes, idempotency_key AS "idempotencyKey"
            FROM cod_deposit_verifications
            WHERE remittance_id = $1
            LIMIT 1
          `,
          [Number(rem.id)],
        );
        if (existingVer) {
          if (existingVer.idempotencyKey === idempotencyKey && existingVer.decision === "rejected" && existingVer.notes === reason) {
            const detail = await getAdminCodRemittanceDetail(tx, Number(rem.id));
            return { ...detail, replayed: true as const };
          }
          throw new GlDomainError("This remittance has already been finalized", 409, "cod_remittance_already_finalized");
        }
        if (!["submitted", "under_review"].includes(rem.status)) {
          throw new GlDomainError(`Remittance ${rem.remittanceNumber} is already ${rem.status}`, 409, "cod_remittance_already_finalized");
        }

        const allocationsRes = await tx.query<{ id: number; collectionId: number }>(
          `
            SELECT id, collection_id AS "collectionId"
            FROM cod_remittance_allocations
            WHERE remittance_id = $1 AND status = 'active'
            ORDER BY id ASC
            FOR UPDATE
          `,
          [Number(rem.id)],
        );
        const allocations = allocationsRes.rows;
        const collectionIds = allocations.map((a) => Number(a.collectionId)).sort((a, b) => a - b);
        if (collectionIds.length > 0) {
          await tx.query(
            `SELECT id FROM cod_collections WHERE id = ANY($1::bigint[]) ORDER BY id ASC FOR UPDATE`,
            [collectionIds],
          );
        }

        const nowIso = new Date().toISOString();
        const verificationDate = istDateString();
        const allocatedAmountPaise = Number(rem.allocatedAmountPaise);

        await tx.execute(
          `
            INSERT INTO cod_deposit_verifications (
              remittance_id, decision, verified_by_profile_id, submitted_by_profile_id,
              expected_paise, verified_paise, variance_paise, bank_statement_ref,
              verification_date, notes, platform_journal_entry_id, idempotency_key, verified_at
            )
            VALUES ($1, 'rejected', $2, $3, $4, 0, $5, '', $6::date, $7, NULL, $8, $9::timestamptz)
          `,
          [
            Number(rem.id),
            input.actorProfileId,
            Number(rem.submittedByProfileId),
            allocatedAmountPaise,
            -allocatedAmountPaise,
            verificationDate,
            reason,
            idempotencyKey,
            nowIso,
          ],
        );

        await tx.execute(
          `
            UPDATE cod_remittances
            SET status = 'rejected',
                rejection_reason = $1,
                verified_at = $2::timestamptz,
                updated_at = $2::timestamptz
            WHERE id = $3 AND status IN ('submitted', 'under_review')
          `,
          [reason, nowIso, Number(rem.id)],
        );

        for (const alloc of allocations) {
          await tx.execute(
            `
              UPDATE cod_remittance_allocations
              SET status = 'released_rejected'
              WHERE id = $1 AND status = 'active'
            `,
            [Number(alloc.id)],
          );
          await tx.execute(
            `
              UPDATE cod_collections
              SET remitted_paise = 0,
                  status = 'collected_by_rider',
                  updated_at = $1::timestamptz
              WHERE id = $2 AND status = 'remitted_pending_verification'
            `,
            [nowIso, Number(alloc.collectionId)],
          );
        }

        await insertPgAccountingAudit(tx, {
          entityScope: "platform",
          vendorId: null,
          actorProfileId: input.actorProfileId,
          action: "cod.remittance.rejected",
          targetTable: "cod_remittances",
          targetId: Number(rem.id),
          before: { status: rem.status, allocatedAmountPaise },
          after: { status: "rejected", releasedCollections: allocations.length },
          reason,
          requestId: input.requestId,
        });

        const detail = await getAdminCodRemittanceDetail(tx, Number(rem.id));
        return { ...detail, replayed: false as const };
      });
    } catch (error) {
      const raced = await pgDb.queryOne<{ decision: string; notes: string; idempotencyKey: string }>(
        `SELECT decision, notes, idempotency_key AS "idempotencyKey" FROM cod_deposit_verifications WHERE remittance_id = $1 LIMIT 1`,
        [input.remittanceId],
      ).catch(() => null);
      if (raced && raced.idempotencyKey === idempotencyKey && raced.decision === "rejected" && raced.notes === reason) {
        const detail = await getAdminCodRemittanceDetail(pgDb, input.remittanceId);
        return { ...detail, replayed: true as const };
      }
      if (error instanceof GlDomainError) throw error;
      mapPostingDbError(error);
    }
  }

  const rem = await input.db.prepare(`
    SELECT id, remittance_number AS remittanceNumber, agent_id AS agentId,
      submitted_by_profile_id AS submittedByProfileId, allocated_amount_paise AS allocatedAmountPaise,
      status
    FROM cod_remittances
    WHERE id = ?
    LIMIT 1
  `).bind(input.remittanceId).first<{
    id: number; remittanceNumber: string; agentId: number; submittedByProfileId: number;
    allocatedAmountPaise: number; status: string;
  }>();
  if (!rem) {
    throw new GlDomainError("Remittance was not found", 404, "cod_remittance_not_found");
  }
  if (rem.submittedByProfileId === input.actorProfileId) {
    throw new GlDomainError("Deposit submitter cannot finalize or reject their own remittance", 403, "cod_self_verification_forbidden");
  }

  const existingVer = await input.db.prepare(`
    SELECT decision, notes, idempotency_key AS idempotencyKey
    FROM cod_deposit_verifications
    WHERE remittance_id = ?
    LIMIT 1
  `).bind(rem.id).first<{ decision: string; notes: string; idempotencyKey: string }>();

  if (existingVer) {
    if (existingVer.idempotencyKey === idempotencyKey && existingVer.decision === "rejected" && existingVer.notes === reason) {
      const detail = await getAdminCodRemittanceDetail(input.db, rem.id);
      return { ...detail, replayed: true as const };
    }
    throw new GlDomainError("This remittance has already been finalized", 409, "cod_remittance_already_finalized");
  }
  if (!["submitted", "under_review"].includes(rem.status)) {
    throw new GlDomainError(`Remittance ${rem.remittanceNumber} is already ${rem.status}`, 409, "cod_remittance_already_finalized");
  }

  const allocationsRes = await input.db.prepare(`
    SELECT id, collection_id AS collectionId
    FROM cod_remittance_allocations
    WHERE remittance_id = ? AND status = 'active'
  `).bind(rem.id).all<{ id: number; collectionId: number }>();
  const allocations = allocationsRes.results ?? [];

  const verificationId = await allocateEntityId(input.db, "cod_deposit_verifications");
  const nowIso = new Date().toISOString();
  const verificationDate = istDateString();

  const d1 = input.db;
  const statements: D1PreparedStatement[] = [
    d1.prepare(`
      INSERT INTO cod_deposit_verifications (
        id, remittance_id, decision, verified_by_profile_id, submitted_by_profile_id,
        expected_paise, verified_paise, variance_paise, bank_statement_ref,
        verification_date, notes, platform_journal_entry_id, idempotency_key, verified_at
      )
      VALUES (?, ?, 'rejected', ?, ?, ?, 0, ?, '', ?, ?, NULL, ?, ?)
    `).bind(
      verificationId,
      rem.id,
      input.actorProfileId,
      rem.submittedByProfileId,
      rem.allocatedAmountPaise,
      -rem.allocatedAmountPaise,
      verificationDate,
      reason,
      idempotencyKey,
      nowIso,
    ),
    d1.prepare(`
      UPDATE cod_remittances
      SET status = 'rejected',
          rejection_reason = ?,
          verified_at = ?,
          updated_at = ?
      WHERE id = ? AND status IN ('submitted', 'under_review')
    `).bind(reason, nowIso, nowIso, rem.id),
    ...allocations.map((alloc) =>
      d1.prepare(`
        UPDATE cod_remittance_allocations
        SET status = 'released_rejected'
        WHERE id = ? AND status = 'active'
      `).bind(alloc.id),
    ),
    ...allocations.map((alloc) =>
      d1.prepare(`
        UPDATE cod_collections
        SET remitted_paise = 0,
            status = 'collected_by_rider',
            updated_at = ?
        WHERE id = ? AND status = 'remitted_pending_verification'
      `).bind(nowIso, alloc.collectionId),
    ),
    prepareAccountingAuditStatement(input.db, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "cod.remittance.rejected",
      targetTable: "cod_remittances",
      targetId: rem.id,
      before: { status: rem.status, allocatedAmountPaise: rem.allocatedAmountPaise },
      after: { status: "rejected", releasedCollections: allocations.length },
      reason,
      requestId: input.requestId,
    }),
  ];

  try {
    await input.db.batch(statements);
  } catch (error) {
    const raced = await input.db.prepare(
      "SELECT decision, notes, idempotency_key AS idempotencyKey FROM cod_deposit_verifications WHERE remittance_id = ? LIMIT 1",
    ).bind(rem.id).first<{ decision: string; notes: string; idempotencyKey: string }>().catch(() => null);
    if (raced && raced.idempotencyKey === idempotencyKey && raced.decision === "rejected" && raced.notes === reason) {
      const detail = await getAdminCodRemittanceDetail(input.db, rem.id);
      return { ...detail, replayed: true as const };
    }
    mapPostingDbError(error);
  }

  const detail = await getAdminCodRemittanceDetail(input.db, rem.id);
  return { ...detail, replayed: false as const };
}

/**
 * Resolves an open rider cash shortage discrepancy (`COD-OD-04` Approved Option A):
 * - `'recovered_from_rider'`: `Dr 1012/1011 / Cr 1120` (`party = rider`)
 * - `'approved_shortage_writeoff'`: `Dr 5320 / Cr 1120` (`party = rider`, explicit non-rider Admin approval + reason + audit log)
 */
export async function resolveCodDiscrepancy(input: {
  db: CodCustodyDb;
  actorProfileId: number;
  discrepancyId: number;
  idempotencyKey: unknown;
  resolutionType: unknown;
  amountPaise: unknown;
  resolutionDate?: unknown;
  depositMode?: unknown;
  referenceNumber?: unknown;
  reason: unknown;
  requestId?: string;
}) {
  if (!Number.isInteger(input.discrepancyId) || input.discrepancyId < 1) {
    throw new GlDomainError("Discrepancy ID is invalid", 400, "cod_invalid_discrepancy_id");
  }
  const idempotencyKey = validateIdempotencyKey(input.idempotencyKey);
  const resolutionType = String(input.resolutionType ?? "").trim() as
    | "recovered_from_rider"
    | "approved_shortage_writeoff";
  if (!["recovered_from_rider", "approved_shortage_writeoff"].includes(resolutionType)) {
    throw new GlDomainError(
      "resolutionType must be recovered_from_rider or approved_shortage_writeoff",
      400,
      "cod_invalid_resolution_type",
    );
  }
  const amountPaise = Number(input.amountPaise);
  if (!Number.isInteger(amountPaise) || amountPaise < 1) {
    throw new GlDomainError("Resolution amountPaise must be a positive integer", 400, "cod_resolution_amount_invalid");
  }
  const resolutionDate = requireIsoDate(String(input.resolutionDate ?? istDateString()), "resolutionDate")!;
  if (resolutionDate > istDateString()) {
    throw new GlDomainError("resolutionDate cannot be in the future", 400, "cod_future_resolution_date");
  }
  const reason = parseNonEmptyText(input.reason, "Resolution reason", 5, 300);

  let depositMode: CodDepositMode | undefined;
  let referenceNumber = "";
  if (resolutionType === "recovered_from_rider") {
    depositMode = parseDepositMode(input.depositMode ?? "upi_transfer");
    referenceNumber = String(input.referenceNumber ?? "").trim().slice(0, 100);
    if (depositMode !== "company_cash_office" && referenceNumber.length < 3) {
      throw new GlDomainError(
        "A payment reference (>= 3 chars) is required for non-cash rider shortage recovery",
        400,
        "cod_recovery_ref_required",
      );
    }
  }

  if (isPgDb(input.db)) {
    const pgDb = input.db;
    const replay = await runInOptionalPgReadOnly(pgDb, async (tx) => {
      const existingStep = await tx.queryOne<{
        id: number; discrepancyId: number; resolutionNumber: string; resolutionType: string;
        amountPaise: number; resolutionDate: string; reason: string; journalEntryId: number | null;
        discrepancyStatus: string;
      }>(
        `
          SELECT r.id, r.discrepancy_id AS "discrepancyId", r.resolution_number AS "resolutionNumber",
            r.resolution_type AS "resolutionType", r.amount_paise AS "amountPaise",
            r.resolution_date::text AS "resolutionDate", r.reason,
            r.journal_entry_id AS "journalEntryId", d.resolution_status AS "discrepancyStatus"
          FROM cod_discrepancy_resolutions r
          JOIN cod_discrepancies d ON d.id = r.discrepancy_id
          WHERE r.idempotency_key = $1
          LIMIT 1
        `,
        [idempotencyKey],
      );
      if (existingStep) {
        if (
          Number(existingStep.discrepancyId) === input.discrepancyId
          && existingStep.resolutionType === resolutionType
          && Number(existingStep.amountPaise) === amountPaise
          && existingStep.resolutionDate === resolutionDate
          && existingStep.reason === reason
        ) {
          return {
            ...existingStep,
            id: Number(existingStep.id),
            discrepancyId: Number(existingStep.discrepancyId),
            amountPaise: Number(existingStep.amountPaise),
            journalEntryId: existingStep.journalEntryId === null ? null : Number(existingStep.journalEntryId),
          };
        }
        throw new GlDomainError("Idempotency key already used for a different discrepancy resolution", 409, "idempotency_conflict");
      }
      return null;
    });
    if (replay) {
      return { resolution: replay, replayed: true as const };
    }

    await assertPlatformGlActive(pgDb, resolutionDate);
    throw new GlDomainError(
      "PostgreSQL COD discrepancy resolution requires Stage 2C platform GL posting",
      409,
      "pg_cod_gl_deferred",
    );
  }

  const existingStep = await input.db.prepare(`
    SELECT r.id, r.discrepancy_id AS discrepancyId, r.resolution_number AS resolutionNumber,
      r.resolution_type AS resolutionType, r.amount_paise AS amountPaise, r.resolution_date AS resolutionDate,
      r.reason, r.journal_entry_id AS journalEntryId, d.resolution_status AS discrepancyStatus
    FROM cod_discrepancy_resolutions r
    JOIN cod_discrepancies d ON d.id = r.discrepancy_id
    WHERE r.idempotency_key = ?
    LIMIT 1
  `).bind(idempotencyKey).first<{
    id: number; discrepancyId: number; resolutionNumber: string; resolutionType: string;
    amountPaise: number; resolutionDate: string; reason: string; journalEntryId: number | null;
    discrepancyStatus: string;
  }>();

  if (existingStep) {
    if (
      existingStep.discrepancyId === input.discrepancyId
      && existingStep.resolutionType === resolutionType
      && existingStep.amountPaise === amountPaise
      && existingStep.resolutionDate === resolutionDate
      && existingStep.reason === reason
    ) {
      return { resolution: existingStep, replayed: true as const };
    }
    throw new GlDomainError("Idempotency key already used for a different discrepancy resolution", 409, "idempotency_conflict");
  }

  await assertPlatformGlActive(input.db, resolutionDate);

  const disc = await input.db.prepare(`
    SELECT d.id, d.discrepancy_number AS discrepancyNumber, d.agent_id AS agentId,
      da.profile_id AS agentProfileId, d.remittance_id AS remittanceId,
      d.amount_paise AS amountPaise, d.resolved_paise AS resolvedPaise, d.resolution_status AS resolutionStatus
    FROM cod_discrepancies d
    JOIN delivery_agents da ON da.id = d.agent_id
    WHERE d.id = ?
    LIMIT 1
  `).bind(input.discrepancyId).first<{
    id: number; discrepancyNumber: string; agentId: number; agentProfileId: number;
    remittanceId: number | null; amountPaise: number; resolvedPaise: number; resolutionStatus: string;
  }>();
  if (!disc) {
    throw new GlDomainError("COD discrepancy not found", 404, "cod_discrepancy_not_found");
  }
  if (disc.agentProfileId === input.actorProfileId) {
    throw new GlDomainError("A delivery agent cannot approve resolution of their own COD shortage", 403, "cod_self_resolution_forbidden");
  }

  const remainingOpen = Number(disc.amountPaise) - Number(disc.resolvedPaise);
  if (remainingOpen <= 0) {
    throw new GlDomainError("COD discrepancy is already completely resolved", 409, "cod_discrepancy_closed");
  }
  if (amountPaise > remainingOpen) {
    throw new GlDomainError(
      `Resolution amount (${amountPaise} paise) exceeds open shortage (${remainingOpen} paise)`,
      409,
      "cod_discrepancy_over_resolved",
    );
  }

  const seqRow = await input.db.prepare(`
    SELECT COUNT(*) + 1 AS nextSeq FROM cod_discrepancy_resolutions WHERE discrepancy_id = ?
  `).bind(disc.id).first<{ nextSeq: number }>();
  const resolutionSeq = Number(seqRow?.nextSeq ?? 1);
  const resolutionNumber = `${disc.discrepancyNumber}-R${resolutionSeq}`;

  await assertPlatformGlActive(input.db, resolutionDate);
  await assertPlatformPeriodOpen(input.db, resolutionDate);

  const glPrepared = await prepareCodDiscrepancyResolutionGlStatements({
    db: input.db,
    actorProfileId: input.actorProfileId,
    discrepancyId: disc.id,
    discrepancyNumber: disc.discrepancyNumber,
    resolutionSeq,
    resolutionNumber,
    resolutionType,
    agentId: disc.agentId,
    amountPaise,
    resolutionDate,
    depositMode,
    referenceNumber,
    reason,
    requestId: input.requestId,
  });

  if (!glPrepared.journalEntryId) {
    throw new GlDomainError("Discrepancy resolution journal could not be prepared", 500, "cod_resolution_je_failed");
  }

  const newResolvedPaise = Number(disc.resolvedPaise) + amountPaise;
  const fullyResolved = newResolvedPaise === Number(disc.amountPaise);
  const newStatus = fullyResolved ? resolutionType : "partially_resolved";
  const nowIso = new Date().toISOString();

  // Distribute resolved shortage across batch's settled_with_shortage collections FIFO.
  const collectionUpdates: D1PreparedStatement[] = [];
  if (disc.remittanceId) {
    const shortCols = await input.db.prepare(`
      SELECT c.id, c.collected_amount_paise AS collectedAmountPaise, c.verified_paise AS verifiedPaise,
        c.shortage_resolved_paise AS shortageResolvedPaise
      FROM cod_remittance_allocations a
      JOIN cod_collections c ON c.id = a.collection_id
      WHERE a.remittance_id = ? AND c.status = 'settled_with_shortage'
      ORDER BY a.id ASC
    `).bind(disc.remittanceId).all<{
      id: number; collectedAmountPaise: number; verifiedPaise: number; shortageResolvedPaise: number;
    }>();
    let toDistribute = amountPaise;
    for (const col of shortCols.results ?? []) {
      if (toDistribute <= 0) break;
      const openColShortage = Number(col.collectedAmountPaise) - Number(col.verifiedPaise) - Number(col.shortageResolvedPaise);
      if (openColShortage <= 0) continue;
      const slice = Math.min(openColShortage, toDistribute);
      toDistribute -= slice;
      collectionUpdates.push(
        input.db.prepare(`
          UPDATE cod_collections
          SET shortage_resolved_paise = shortage_resolved_paise + ?,
              updated_at = ?
          WHERE id = ? AND status = 'settled_with_shortage'
        `).bind(slice, nowIso, col.id),
      );
    }
  }

  const statements: D1PreparedStatement[] = [
    ...glPrepared.statements,
    input.db.prepare(`
      INSERT INTO cod_discrepancy_resolutions (
        discrepancy_id, resolution_number, resolution_type, amount_paise, resolution_date,
        deposit_mode, reference_number, reason, approved_by_profile_id, journal_entry_id, idempotency_key
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      disc.id,
      resolutionNumber,
      resolutionType,
      amountPaise,
      resolutionDate,
      depositMode ?? "",
      referenceNumber,
      reason,
      input.actorProfileId,
      glPrepared.journalEntryId,
      idempotencyKey,
    ),
    input.db.prepare(`
      UPDATE cod_discrepancies
      SET resolved_paise = ?,
          resolution_status = ?,
          recovery_reference = CASE WHEN ? <> '' THEN ? ELSE recovery_reference END,
          approval_reason = ?,
          approved_by_profile_id = ?,
          resolution_journal_entry_id = ?,
          resolved_at = CASE WHEN ? THEN ? ELSE resolved_at END
      WHERE id = ? AND resolved_paise = ?
    `).bind(
      newResolvedPaise,
      newStatus,
      referenceNumber,
      referenceNumber,
      reason,
      input.actorProfileId,
      glPrepared.journalEntryId,
      fullyResolved ? 1 : 0,
      nowIso,
      disc.id,
      disc.resolvedPaise,
    ),
    ...collectionUpdates,
    prepareAccountingAuditStatement(input.db, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: resolutionType === "recovered_from_rider"
        ? "cod.discrepancy.recovered_from_rider"
        : "cod.discrepancy.approved_shortage_writeoff",
      targetTable: "cod_discrepancies",
      targetId: disc.id,
      before: { resolvedPaise: disc.resolvedPaise, resolutionStatus: disc.resolutionStatus },
      after: {
        resolutionNumber,
        resolutionType,
        amountPaise,
        newResolvedPaise,
        resolutionStatus: newStatus,
        referenceNumber,
        journalEntryId: glPrepared.journalEntryId,
      },
      reason,
      requestId: input.requestId,
    }),
  ];

  try {
    await input.db.batch(statements);
  } catch (error) {
    const raced = await input.db.prepare(
      "SELECT id, discrepancy_id AS discrepancyId, resolution_number AS resolutionNumber, resolution_type AS resolutionType, amount_paise AS amountPaise, resolution_date AS resolutionDate, reason, journal_entry_id AS journalEntryId FROM cod_discrepancy_resolutions WHERE idempotency_key = ? LIMIT 1",
    ).bind(idempotencyKey).first<{
      id: number; discrepancyId: number; resolutionNumber: string; resolutionType: string;
      amountPaise: number; resolutionDate: string; reason: string; journalEntryId: number | null;
    }>().catch(() => null);
    if (
      raced
      && raced.discrepancyId === input.discrepancyId
      && raced.resolutionType === resolutionType
      && raced.amountPaise === amountPaise
      && raced.resolutionDate === resolutionDate
      && raced.reason === reason
    ) {
      return { resolution: raced, replayed: true as const };
    }
    mapPostingDbError(error);
  }

  const saved = await input.db.prepare(`
    SELECT r.id, r.discrepancy_id AS discrepancyId, r.resolution_number AS resolutionNumber,
      r.resolution_type AS resolutionType, r.amount_paise AS amountPaise, r.resolution_date AS resolutionDate,
      r.reason, r.journal_entry_id AS journalEntryId, d.resolution_status AS discrepancyStatus,
      d.resolved_paise AS totalResolvedPaise
    FROM cod_discrepancy_resolutions r
    JOIN cod_discrepancies d ON d.id = r.discrepancy_id
    WHERE r.idempotency_key = ?
    LIMIT 1
  `).bind(idempotencyKey).first();

  return { resolution: saved, replayed: false as const };
}
