import type { DbClient, DbTransaction } from "../db/client.ts";
import { appendAuditEvent } from "./audit.ts";
import { istDateString, requireIsoDate } from "./date-controls.ts";
import {
  assertPlatformGlActive,
  getPlatformCutoverConfig,
  getVendorCutoverConfig,
} from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import {
  buildRequestFingerprint,
  GlDomainError,
  prepareAccountingAuditStatement,
  stableJsonString,
} from "./gl-shared.ts";
import { extractGstinStateCode, normalizeGstin, normalizeStateCode } from "./procurement-gst.ts";
import {
  fetchRazorpaySettlement,
  fetchRazorpaySettlementRecon,
  fetchRazorpaySettlements,
  type RazorpaySettlementRecord,
} from "./razorpay.ts";
import {
  prepareRazorpayExceptionAdjustmentGlStatements,
  prepareRazorpaySettlementGlStatements,
} from "./razorpay-settlement-gl.ts";
import {
  resolveSettlementFeeGstClassification,
  type FeeGstTaxMode,
} from "./razorpay-settlement-gst.ts";
import { allocateEntityId } from "./sequence.ts";

export type SettlementDb = D1Database | DbClient | DbTransaction;

function isPgSettlementDb(db: SettlementDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

function isPgTransaction(db: DbClient | DbTransaction): db is DbTransaction {
  return "isTransaction" in db && db.isTransaction === true;
}

async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (isPgTransaction(db)) {
    return fn(db);
  }
  return db.transaction(fn);
}

async function runInOptionalPgReadOnly<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (isPgTransaction(db)) {
    return fn(db);
  }
  return db.transaction(fn, { isolationLevel: "repeatable_read", readOnly: true });
}

async function insertPgAccountingAudit(
  tx: DbTransaction,
  input: {
    actorProfileId: number;
    action: string;
    targetTable: string;
    targetId: number | string;
    before?: unknown;
    after?: unknown;
    reason?: string;
    requestId?: string;
  },
): Promise<void> {
  await tx.execute(
    `
      INSERT INTO accounting_audit_log (
        entity_scope, vendor_id, actor_profile_id, action, target_table, target_id,
        before_json, after_json, reason, request_id
      )
      VALUES ('platform', NULL, $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)
    `,
    [
      input.actorProfileId,
      input.action,
      input.targetTable,
      typeof input.targetId === "number" ? input.targetId : Number(input.targetId) || 0,
      stableJsonString(input.before ?? {}),
      stableJsonString(input.after ?? {}),
      (input.reason ?? "").trim().slice(0, 500),
      (input.requestId ?? "").trim().slice(0, 120),
    ],
  );
}

export type SettlementIngestionSource = "webhook" | "api_sync" | "manual_csv" | "manual_json";
export type SettlementAccountingMode = "legacy" | "gl";
export type SettlementGstr2bStatus = "not_applicable" | "pending_gstr2b" | "matched_gstr2b" | "mismatch_gstr2b";

export type RazorpaySettlementConfigRow = {
  id: number;
  platformStateCode: string;
  razorpaySupplierGstin: string;
  mdrGstAccountMode: "provisional_152x";
  autoSyncEnabled: number;
  updatedByProfileId: number | null;
  createdAt: string;
  updatedAt: string;
};

export type SettlementLineInput = {
  entityType: "payment" | "refund" | "adjustment";
  providerEntityId: string;
  providerOrderId?: string;
  grossAmountPaise: number;
  feePaise?: number;
  taxPaise?: number;
  netPaise?: number;
  notes?: string;
};

export type IngestRazorpaySettlementInput = {
  db: SettlementDb;
  actorProfileId?: number | null;
  source: SettlementIngestionSource;
  idempotencyKey?: string;
  providerSettlementId: string;
  utr?: string;
  settlementDate: string;
  grossCapturePaise: number;
  refundDeductionPaise: number;
  adjustmentPaise?: number;
  feePaise: number;
  feeTaxPaise: number;
  cgstFeePaise?: number | null;
  sgstFeePaise?: number | null;
  igstFeePaise?: number | null;
  netSettlementPaise?: number;
  supplierGstin?: string | null;
  taxInvoiceNumber?: string | null;
  taxInvoiceDate?: string | null;
  notes?: string;
  rawSummary?: unknown;
  items: SettlementLineInput[];
  requestId?: string;
};

export type RazorpaySettlementRow = {
  id: number;
  settlementNumber: string;
  providerSettlementId: string;
  utr: string;
  settlementDate: string;
  ingestionSource: SettlementIngestionSource;
  accountingMode: SettlementAccountingMode;
  grossCapturePaise: number;
  refundDeductionPaise: number;
  adjustmentPaise: number;
  feePaise: number;
  feeTaxPaise: number;
  cgstFeePaise: number;
  sgstFeePaise: number;
  igstFeePaise: number;
  netSettlementPaise: number;
  matchedGrossPaise: number;
  matchedRefundPaise: number;
  exceptionCount: number;
  supplierGstin: string;
  supplierStateCode: string;
  gstSupplyType: "" | "intrastate" | "interstate";
  gstTaxMode: FeeGstTaxMode;
  taxInvoiceNumber: string;
  taxInvoiceDate: string | null;
  gstr2bStatus: SettlementGstr2bStatus;
  status: string;
  bankStatementRef: string;
  verificationDate: string | null;
  rejectionReason: string;
  notes: string;
  proofDocumentId: number | null;
  verifiedByProfileId: number | null;
  platformJournalEntryId: number | null;
  idempotencyKey: string;
  payloadHash: string;
  createdByProfileId: number | null;
  createdAt: string;
  verifiedAt: string | null;
  updatedAt: string;
};

function formatSettlementDocNumber(prefix: "RZPS" | "RZPE", date: string, id: number): string {
  const yyyymmdd = date.replaceAll("-", "");
  return `${prefix}-${yyyymmdd}-${String(id).padStart(4, "0")}`;
}

function assertPositiveIntOrZero(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) {
    throw new GlDomainError(`${label} must be a non-negative integer in paise`, 400, "invalid_paise_amount");
  }
  return num;
}

function assertSignedInt(value: unknown, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num)) {
    throw new GlDomainError(`${label} must be an integer in paise`, 400, "invalid_paise_amount");
  }
  return num;
}

function mapSettlementDbError(error: unknown): never {
  if (error instanceof GlDomainError) throw error;
  const msg = error instanceof Error ? error.message : String(error ?? "");
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  const constraint = error && typeof error === "object" && "constraint" in error
    ? String((error as { constraint?: unknown }).constraint ?? "")
    : "";
  const detailText = `${constraint} ${msg}`;

  if (/razorpay_settlement_direct_final_insert_forbidden|razorpay_settlement_immutable_or_invalid|razorpay_settlement_audit_immutable/i.test(detailText)) {
    throw new GlDomainError("Settlement audit guard rejected an invalid or immutable update", 409, "settlement_immutable");
  }
  if (/razorpay_settlement_exception_invalid_transition/i.test(detailText)) {
    throw new GlDomainError("Settlement exception resolution violates audit or GL posting requirements", 409, "exception_invalid_transition");
  }
  if (/razorpay_settlement_items_active_claim_uidx/i.test(detailText)) {
    throw new GlDomainError("One or more provider transactions are already claimed by an active settlement batch", 409, "duplicate_settlement_claim");
  }
  if (/razorpay_settlements_utr_uidx/i.test(detailText)) {
    throw new GlDomainError("A non-rejected settlement with this UTR already exists", 409, "duplicate_settlement_utr");
  }
  if (/razorpay_settlements_provider_id_uidx/i.test(detailText)) {
    throw new GlDomainError("A non-rejected settlement with this provider settlement ID already exists", 409, "duplicate_provider_settlement");
  }
  if (code === "23505" || /UNIQUE constraint failed/i.test(msg)) {
    throw new GlDomainError(`Duplicate settlement or idempotency key conflict (${constraint || msg})`, 409, "settlement_conflict");
  }
  if (code === "23503" || code === "23514" || /constraint failed/i.test(msg)) {
    throw new GlDomainError(`Settlement database constraint violation: ${constraint || msg}`, 409, "settlement_constraint_failed");
  }
  mapPostingDbError(error);
}

async function assertActiveAdmin(db: SettlementDb, actorProfileId: number): Promise<void> {
  if (!Number.isInteger(actorProfileId) || actorProfileId < 1) {
    throw new GlDomainError("An active administrator profile is required", 403, "admin_required");
  }
  const actor = isPgSettlementDb(db)
    ? await db.queryOne<{ id: number; role: string; status: string }>(
        `SELECT id, role, status FROM account_profiles WHERE id = $1 LIMIT 1`,
        [actorProfileId],
      )
    : await db.prepare(`
        SELECT id, role, status FROM account_profiles WHERE id = ? LIMIT 1
      `).bind(actorProfileId).first<{ id: number; role: string; status: string }>();
  if (!actor || actor.role !== "admin" || actor.status !== "active") {
    throw new GlDomainError("Only an active Finance/Platform administrator may perform this action", 403, "admin_required");
  }
}

export async function getRazorpaySettlementConfig(db: SettlementDb): Promise<RazorpaySettlementConfigRow> {
  if (isPgSettlementDb(db)) {
    const row = await db.queryOne<Omit<RazorpaySettlementConfigRow, "autoSyncEnabled"> & { autoSyncEnabled: boolean | number }>(
      `
        SELECT
          id,
          platform_state_code AS "platformStateCode",
          razorpay_supplier_gstin AS "razorpaySupplierGstin",
          mdr_gst_account_mode AS "mdrGstAccountMode",
          auto_sync_enabled AS "autoSyncEnabled",
          updated_by_profile_id AS "updatedByProfileId",
          created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM razorpay_settlement_configs
        WHERE id = 1
        LIMIT 1
      `,
    );
    if (row) {
      return { ...row, autoSyncEnabled: row.autoSyncEnabled ? 1 : 0 };
    }
    return {
      id: 1,
      platformStateCode: "36",
      razorpaySupplierGstin: "",
      mdrGstAccountMode: "provisional_152x",
      autoSyncEnabled: 0,
      updatedByProfileId: null,
      createdAt: "",
      updatedAt: "",
    };
  }

  const row = await db.prepare(`
    SELECT
      id,
      platform_state_code AS platformStateCode,
      razorpay_supplier_gstin AS razorpaySupplierGstin,
      mdr_gst_account_mode AS mdrGstAccountMode,
      auto_sync_enabled AS autoSyncEnabled,
      updated_by_profile_id AS updatedByProfileId,
      created_at AS createdAt,
      updated_at AS updatedAt
    FROM razorpay_settlement_configs
    WHERE id = 1
    LIMIT 1
  `).first<RazorpaySettlementConfigRow>();
  if (row) return row;
  return {
    id: 1,
    platformStateCode: "36",
    razorpaySupplierGstin: "",
    mdrGstAccountMode: "provisional_152x",
    autoSyncEnabled: 0,
    updatedByProfileId: null,
    createdAt: "",
    updatedAt: "",
  };
}

export async function updateRazorpaySettlementConfig(input: {
  db: SettlementDb;
  actorProfileId: number;
  platformStateCode?: string;
  razorpaySupplierGstin?: string;
  autoSyncEnabled?: boolean;
  reason?: string;
  requestId?: string;
}): Promise<RazorpaySettlementConfigRow> {
  if (isPgSettlementDb(input.db)) {
    return runInOptionalPgTransaction(input.db, async (tx) => {
      await assertActiveAdmin(tx, input.actorProfileId);
      const lockedRow = await tx.queryOne<{ id: number }>(
        `SELECT id FROM razorpay_settlement_configs WHERE id = 1 FOR UPDATE`,
      );
      const existing = await getRazorpaySettlementConfig(tx);
      const nextState = input.platformStateCode !== undefined
        ? normalizeStateCode(input.platformStateCode)
        : existing.platformStateCode;
      if (!nextState) {
        throw new GlDomainError("Platform GST state code must be a valid 2-digit state code (e.g. 36)", 400, "invalid_platform_state_code");
      }
      const rawGstin = input.razorpaySupplierGstin !== undefined
        ? normalizeGstin(input.razorpaySupplierGstin)
        : existing.razorpaySupplierGstin;
      if (rawGstin !== "" && !extractGstinStateCode(rawGstin)) {
        throw new GlDomainError("Razorpay supplier GSTIN format is invalid", 400, "invalid_supplier_gstin");
      }
      const nextAutoSyncBool = input.autoSyncEnabled !== undefined
        ? Boolean(input.autoSyncEnabled)
        : existing.autoSyncEnabled === 1;

      if (lockedRow) {
        await tx.execute(
          `
            UPDATE razorpay_settlement_configs
            SET platform_state_code = $1,
                razorpay_supplier_gstin = $2,
                auto_sync_enabled = $3,
                updated_by_profile_id = $4,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = 1
          `,
          [nextState, rawGstin, nextAutoSyncBool, input.actorProfileId],
        );
      } else {
        await tx.execute(
          `
            INSERT INTO razorpay_settlement_configs (
              id, platform_state_code, razorpay_supplier_gstin, mdr_gst_account_mode,
              auto_sync_enabled, updated_by_profile_id
            )
            VALUES (1, $1, $2, 'provisional_152x', $3, $4)
          `,
          [nextState, rawGstin, nextAutoSyncBool, input.actorProfileId],
        );
      }

      await insertPgAccountingAudit(tx, {
        actorProfileId: input.actorProfileId,
        action: "razorpay.settlement.config_updated",
        targetTable: "razorpay_settlement_configs",
        targetId: 1,
        before: {
          platformStateCode: existing.platformStateCode,
          razorpaySupplierGstin: existing.razorpaySupplierGstin,
          autoSyncEnabled: existing.autoSyncEnabled === 1,
        },
        after: {
          platformStateCode: nextState,
          razorpaySupplierGstin: rawGstin,
          autoSyncEnabled: nextAutoSyncBool,
        },
        reason: String(input.reason ?? "").trim() || "Updated Razorpay settlement GST / sync configuration",
        requestId: input.requestId,
      });

      return getRazorpaySettlementConfig(tx);
    });
  }

  const d1 = input.db as D1Database;
  await assertActiveAdmin(d1, input.actorProfileId);
  const existing = await getRazorpaySettlementConfig(d1);
  const nextState = input.platformStateCode !== undefined
    ? normalizeStateCode(input.platformStateCode)
    : existing.platformStateCode;
  if (!nextState) {
    throw new GlDomainError("Platform GST state code must be a valid 2-digit state code (e.g. 36)", 400, "invalid_platform_state_code");
  }
  const rawGstin = input.razorpaySupplierGstin !== undefined
    ? normalizeGstin(input.razorpaySupplierGstin)
    : existing.razorpaySupplierGstin;
  if (rawGstin !== "" && !extractGstinStateCode(rawGstin)) {
    throw new GlDomainError("Razorpay supplier GSTIN format is invalid", 400, "invalid_supplier_gstin");
  }
  const nextAutoSync = input.autoSyncEnabled !== undefined ? (input.autoSyncEnabled ? 1 : 0) : existing.autoSyncEnabled;
  const nowIso = new Date().toISOString();

  await d1.batch([
    d1.prepare(`
      UPDATE razorpay_settlement_configs
      SET platform_state_code = ?,
          razorpay_supplier_gstin = ?,
          auto_sync_enabled = ?,
          updated_by_profile_id = ?,
          updated_at = ?
      WHERE id = 1
    `).bind(nextState, rawGstin, nextAutoSync, input.actorProfileId, nowIso),
    prepareAccountingAuditStatement(d1, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "razorpay.settlement.config_updated",
      targetTable: "razorpay_settlement_configs",
      targetId: 1,
      before: {
        platformStateCode: existing.platformStateCode,
        razorpaySupplierGstin: existing.razorpaySupplierGstin,
        autoSyncEnabled: existing.autoSyncEnabled === 1,
      },
      after: {
        platformStateCode: nextState,
        razorpaySupplierGstin: rawGstin,
        autoSyncEnabled: nextAutoSync === 1,
      },
      reason: String(input.reason ?? "").trim() || "Updated Razorpay settlement GST / sync configuration",
      requestId: input.requestId,
    }),
  ]);

  return getRazorpaySettlementConfig(d1);
}

async function resolveSettlementBatchAccountingMode(
  db: SettlementDb,
  settlementDate: string,
  detectedModes: Set<SettlementAccountingMode>,
): Promise<SettlementAccountingMode> {
  const platformCfg = await getPlatformCutoverConfig(db);
  if (!platformCfg || platformCfg.glEnabled !== 1) {
    if (detectedModes.has("gl")) {
      throw new GlDomainError(
        "Platform General Ledger is disabled (platform gl_enabled = 0); GL settlement batches cannot be ingested",
        409,
        "platform_gl_disabled",
      );
    }
    return "legacy";
  }

  const cutoverDate = requireIsoDate(platformCfg.cutoverDate, "Platform GL cutover_date");
  if (!cutoverDate) {
    throw new GlDomainError("Active Platform GL cutover configuration is missing a valid cutover_date", 409, "invalid_cutover_config");
  }

  if (settlementDate < cutoverDate) {
    if (detectedModes.has("gl")) {
      throw new GlDomainError(
        `Settlement date ${settlementDate} precedes active Platform GL cutover date ${cutoverDate}; GL captures cannot be settled before cutover`,
        409,
        "pre_cutover_backdate_blocked",
      );
    }
    return "legacy";
  }

  if (isPgSettlementDb(db)) {
    throw new GlDomainError(
      "PostgreSQL GL settlement accounting is deferred while gl_enabled=0",
      409,
      "pg_gl_settlement_deferred",
    );
  }

  // Once Platform GL is enabled and settlementDate >= cutoverDate, post-cutover settlements
  // clear account 1110 through Platform GL (covering both Opening 1110 pre-T0 balances and post-T0 captures).
  return "gl";
}

async function resolveOrderCaptureAccountingMode(
  db: SettlementDb,
  orderId: number,
  vendorId: number,
): Promise<SettlementAccountingMode> {
  if (isPgSettlementDb(db)) {
    const glCapture = await db.queryOne<{ posted: number }>(
      `
        SELECT 1 AS posted
        FROM journal_entry_sources
        WHERE source_table = 'orders' AND source_id = $1 AND posting_event = 'online_payment_capture'
        LIMIT 1
      `,
      [orderId],
    );
    if (glCapture) return "gl";
    const legacyCapture = await db.queryOne<{ posted: number }>(
      `
        SELECT 1 AS posted
        FROM ledger_entries
        WHERE reference_type = 'online_payment_capture' AND reference_id = $1
        LIMIT 1
      `,
      [orderId],
    );
    if (legacyCapture) return "legacy";
    const cfg = await getVendorCutoverConfig(db, vendorId);
    return cfg?.glEnabled === 1 ? "gl" : "legacy";
  }

  const glCapture = await db.prepare(`
    SELECT 1 AS posted
    FROM journal_entry_sources
    WHERE source_table = 'orders' AND source_id = ? AND posting_event = 'online_payment_capture'
    LIMIT 1
  `).bind(orderId).first<{ posted: number }>();
  if (glCapture) return "gl";
  const legacyCapture = await db.prepare(`
    SELECT 1 AS posted
    FROM ledger_entries
    WHERE reference_type = 'online_payment_capture' AND reference_id = ?
    LIMIT 1
  `).bind(orderId).first<{ posted: number }>();
  if (legacyCapture) return "legacy";
  const cfg = await getVendorCutoverConfig(db, vendorId);
  return cfg?.glEnabled === 1 ? "gl" : "legacy";
}

async function resolveRefundAccountingMode(
  db: SettlementDb,
  refundId: number,
  vendorId: number,
): Promise<SettlementAccountingMode> {
  if (isPgSettlementDb(db)) {
    const glRef = await db.queryOne<{ posted: number }>(
      `
        SELECT 1 AS posted
        FROM journal_entry_sources
        WHERE source_table = 'payment_refunds' AND source_id = $1 AND posting_event = 'provider_refund_processed'
        LIMIT 1
      `,
      [refundId],
    );
    if (glRef) return "gl";
    const legacyRef = await db.queryOne<{ posted: number }>(
      `
        SELECT 1 AS posted
        FROM ledger_entries
        WHERE reference_type = 'payment_refund' AND reference_id = $1
        LIMIT 1
      `,
      [refundId],
    );
    if (legacyRef) return "legacy";
    const cfg = await getVendorCutoverConfig(db, vendorId);
    return cfg?.glEnabled === 1 ? "gl" : "legacy";
  }

  const glRef = await db.prepare(`
    SELECT 1 AS posted
    FROM journal_entry_sources
    WHERE source_table = 'payment_refunds' AND source_id = ? AND posting_event = 'provider_refund_processed'
    LIMIT 1
  `).bind(refundId).first<{ posted: number }>();
  if (glRef) return "gl";
  const legacyRef = await db.prepare(`
    SELECT 1 AS posted
    FROM ledger_entries
    WHERE reference_type = 'payment_refund' AND reference_id = ?
    LIMIT 1
  `).bind(refundId).first<{ posted: number }>();
  if (legacyRef) return "legacy";
  const cfg = await getVendorCutoverConfig(db, vendorId);
  return cfg?.glEnabled === 1 ? "gl" : "legacy";
}

const SETTLEMENT_SELECT_COLS = `
  id,
  settlement_number AS settlementNumber,
  provider_settlement_id AS providerSettlementId,
  utr,
  settlement_date AS settlementDate,
  ingestion_source AS ingestionSource,
  accounting_mode AS accountingMode,
  gross_capture_paise AS grossCapturePaise,
  refund_deduction_paise AS refundDeductionPaise,
  adjustment_paise AS adjustmentPaise,
  fee_paise AS feePaise,
  fee_tax_paise AS feeTaxPaise,
  cgst_fee_paise AS cgstFeePaise,
  sgst_fee_paise AS sgstFeePaise,
  igst_fee_paise AS igstFeePaise,
  net_settlement_paise AS netSettlementPaise,
  matched_gross_paise AS matchedGrossPaise,
  matched_refund_paise AS matchedRefundPaise,
  exception_count AS exceptionCount,
  supplier_gstin AS supplierGstin,
  supplier_state_code AS supplierStateCode,
  gst_supply_type AS gstSupplyType,
  gst_tax_mode AS gstTaxMode,
  tax_invoice_number AS taxInvoiceNumber,
  tax_invoice_date AS taxInvoiceDate,
  gstr2b_status AS gstr2bStatus,
  status,
  bank_statement_ref AS bankStatementRef,
  verification_date AS verificationDate,
  rejection_reason AS rejectionReason,
  notes,
  proof_document_id AS proofDocumentId,
  verified_by_profile_id AS verifiedByProfileId,
  platform_journal_entry_id AS platformJournalEntryId,
  idempotency_key AS idempotencyKey,
  payload_hash AS payloadHash,
  created_by_profile_id AS createdByProfileId,
  created_at AS createdAt,
  verified_at AS verifiedAt,
  updated_at AS updatedAt
`;

const PG_SETTLEMENT_SELECT_COLS = `
  id,
  settlement_number AS "settlementNumber",
  provider_settlement_id AS "providerSettlementId",
  utr,
  settlement_date AS "settlementDate",
  ingestion_source AS "ingestionSource",
  accounting_mode AS "accountingMode",
  gross_capture_paise AS "grossCapturePaise",
  refund_deduction_paise AS "refundDeductionPaise",
  adjustment_paise AS "adjustmentPaise",
  fee_paise AS "feePaise",
  fee_tax_paise AS "feeTaxPaise",
  cgst_fee_paise AS "cgstFeePaise",
  sgst_fee_paise AS "sgstFeePaise",
  igst_fee_paise AS "igstFeePaise",
  net_settlement_paise AS "netSettlementPaise",
  matched_gross_paise AS "matchedGrossPaise",
  matched_refund_paise AS "matchedRefundPaise",
  exception_count AS "exceptionCount",
  supplier_gstin AS "supplierGstin",
  supplier_state_code AS "supplierStateCode",
  gst_supply_type AS "gstSupplyType",
  gst_tax_mode AS "gstTaxMode",
  tax_invoice_number AS "taxInvoiceNumber",
  tax_invoice_date AS "taxInvoiceDate",
  gstr2b_status AS "gstr2bStatus",
  status,
  bank_statement_ref AS "bankStatementRef",
  verification_date AS "verificationDate",
  rejection_reason AS "rejectionReason",
  notes,
  proof_document_id AS "proofDocumentId",
  verified_by_profile_id AS "verifiedByProfileId",
  platform_journal_entry_id AS "platformJournalEntryId",
  idempotency_key AS "idempotencyKey",
  payload_hash AS "payloadHash",
  created_by_profile_id AS "createdByProfileId",
  created_at AS "createdAt",
  verified_at AS "verifiedAt",
  updated_at AS "updatedAt"
`;

function buildPgSafeSummaryJson(rawSummary: unknown): string {
  const serialized = JSON.stringify(rawSummary ?? {});
  if (serialized.length <= 8000) return serialized;
  return JSON.stringify({ truncated: true, preview: serialized.slice(0, 7900) });
}

type PlannedSettlementItem = {
  entityType: "payment" | "refund" | "adjustment";
  providerEntityId: string;
  providerOrderId: string;
  orderId: number | null;
  paymentRefundId: number | null;
  vendorId: number | null;
  accountingMode: SettlementAccountingMode;
  grossAmountPaise: number;
  feePaise: number;
  taxPaise: number;
  netPaise: number;
  reconStatus:
    | "matched"
    | "amount_mismatch"
    | "missing_local_tx"
    | "duplicate_claimed"
    | "adjustment_review";
  notes: string;
  exception?: {
    exceptionType: "missing_local_tx" | "amount_mismatch" | "duplicate_claim" | "settlement_adjustment";
    amountPaise: number;
    notes: string;
  };
};

type HeaderSettlementException = {
  exceptionType: "unmatched_bank_credit" | "rounding_variance" | "missing_gst_evidence" | "tax_classification_unavailable";
  amountPaise: number;
  notes: string;
};

type ValidatedSettlementBatch = {
  input: IngestRazorpaySettlementInput;
  providerSettlementId: string;
  settlementDate: string;
  utr: string;
  grossCapturePaise: number;
  refundDeductionPaise: number;
  adjustmentPaise: number;
  feePaise: number;
  feeTaxPaise: number;
  netSettlementPaise: number;
  taxInvoiceDate: string | null;
  taxInvoiceNumber: string;
  notes: string;
  idempotencyKey: string;
  payloadHash: string;
};

async function planSettlementItemsAndExceptions(
  db: SettlementDb,
  validated: ValidatedSettlementBatch,
) {
  const {
    input,
    settlementDate,
    grossCapturePaise,
    refundDeductionPaise,
    adjustmentPaise,
    feeTaxPaise,
  } = validated;

  const config = await getRazorpaySettlementConfig(db);
  const authoritativeSupplierGstin = normalizeGstin(input.supplierGstin) || config.razorpaySupplierGstin;
  const gstClass = resolveSettlementFeeGstClassification({
    platformStateCode: config.platformStateCode,
    supplierGstin: authoritativeSupplierGstin,
    feeTaxPaise,
    cgstFeePaise: input.cgstFeePaise,
    sgstFeePaise: input.sgstFeePaise,
    igstFeePaise: input.igstFeePaise,
  });

  const plannedItems: PlannedSettlementItem[] = [];
  const seenInBatch = new Set<string>();
  const detectedModes = new Set<SettlementAccountingMode>();
  let matchedGrossPaise = 0;
  let matchedRefundPaise = 0;
  let itemsNetClearingSumPaise = 0;

  for (let idx = 0; idx < input.items.length; idx++) {
    const raw = input.items[idx]!;
    const entityType = raw.entityType;
    if (entityType !== "payment" && entityType !== "refund" && entityType !== "adjustment") {
      throw new GlDomainError(`Line #${idx + 1} has invalid entityType`, 400, "invalid_settlement_item_type");
    }
    const providerEntityId = String(raw.providerEntityId ?? "").trim();
    if (!providerEntityId) {
      throw new GlDomainError(`Line #${idx + 1} providerEntityId is required`, 400, "missing_provider_entity_id");
    }
    const batchKey = `${entityType}:${providerEntityId}`;
    if (seenInBatch.has(batchKey)) {
      throw new GlDomainError(`Duplicate entity ${batchKey} inside the same settlement payload`, 400, "duplicate_batch_line");
    }
    seenInBatch.add(batchKey);

    const providerOrderId = String(raw.providerOrderId ?? "").trim();
    const itemFeePaise = assertPositiveIntOrZero(raw.feePaise ?? 0, `Line #${idx + 1} feePaise`);
    const itemTaxPaise = assertPositiveIntOrZero(raw.taxPaise ?? 0, `Line #${idx + 1} taxPaise`);
    const rawGross = assertSignedInt(raw.grossAmountPaise, `Line #${idx + 1} grossAmountPaise`);
    const itemNotes = String(raw.notes ?? "").trim().slice(0, 300);

    if (entityType === "payment") {
      if (rawGross <= 0) {
        throw new GlDomainError(`Payment line ${providerEntityId} must have positive grossAmountPaise`, 400, "invalid_payment_line_amount");
      }
      const computedLineNet = raw.netPaise !== undefined
        ? assertSignedInt(raw.netPaise, `Line #${idx + 1} netPaise`)
        : rawGross - itemFeePaise - itemTaxPaise;
      itemsNetClearingSumPaise += rawGross;

      const duplicateClaim = isPgSettlementDb(db)
        ? await db.queryOne<{ settlementNumber: string }>(
            `
              SELECT s.settlement_number AS "settlementNumber"
              FROM razorpay_settlement_items rsi
              JOIN razorpay_settlements s ON s.id = rsi.settlement_id
              WHERE rsi.entity_type = 'payment'
                AND rsi.provider_entity_id = $1
                AND rsi.recon_status IN ('matched', 'resolved')
                AND s.status <> 'rejected'
              LIMIT 1
              FOR SHARE OF s
            `,
            [providerEntityId],
          )
        : await db.prepare(`
            SELECT s.settlement_number AS settlementNumber
            FROM razorpay_settlement_items rsi
            JOIN razorpay_settlements s ON s.id = rsi.settlement_id
            WHERE rsi.entity_type = 'payment'
              AND rsi.provider_entity_id = ?
              AND rsi.recon_status IN ('matched', 'resolved')
              AND s.status <> 'rejected'
            LIMIT 1
          `).bind(providerEntityId).first<{ settlementNumber: string }>();

      const orderRow = isPgSettlementDb(db)
        ? await db.queryOne<{
            id: number;
            vendorId: number;
            totalPaise: number;
            paymentMethod: string;
            paymentStatus: string;
            razorpayOrderId: string;
            razorpayPaymentId: string;
          }>(
            `
              SELECT
                id,
                vendor_id AS "vendorId",
                total_paise AS "totalPaise",
                payment_method AS "paymentMethod",
                payment_status AS "paymentStatus",
                razorpay_order_id AS "razorpayOrderId",
                razorpay_payment_id AS "razorpayPaymentId"
              FROM orders
              WHERE razorpay_payment_id = $1
                 OR (razorpay_order_id = $2 AND $2 <> '')
              ORDER BY CASE WHEN razorpay_payment_id = $1 THEN 0 ELSE 1 END, id ASC
              LIMIT 1
              FOR SHARE
            `,
            [providerEntityId, providerOrderId],
          )
        : await db.prepare(`
            SELECT
              id,
              vendor_id AS vendorId,
              total_paise AS totalPaise,
              payment_method AS paymentMethod,
              payment_status AS paymentStatus,
              razorpay_order_id AS razorpayOrderId,
              razorpay_payment_id AS razorpayPaymentId
            FROM orders
            WHERE razorpay_payment_id = ?
               OR (razorpay_order_id = ? AND ? <> '')
            ORDER BY CASE WHEN razorpay_payment_id = ? THEN 0 ELSE 1 END, id ASC
            LIMIT 1
          `).bind(providerEntityId, providerOrderId, providerOrderId, providerEntityId).first<{
            id: number;
            vendorId: number;
            totalPaise: number;
            paymentMethod: string;
            paymentStatus: string;
            razorpayOrderId: string;
            razorpayPaymentId: string;
          }>();

      if (duplicateClaim) {
        plannedItems.push({
          entityType,
          providerEntityId,
          providerOrderId,
          orderId: orderRow?.id ?? null,
          paymentRefundId: null,
          vendorId: orderRow?.vendorId ?? null,
          accountingMode: orderRow ? await resolveOrderCaptureAccountingMode(db, orderRow.id, orderRow.vendorId) : "legacy",
          grossAmountPaise: rawGross,
          feePaise: itemFeePaise,
          taxPaise: itemTaxPaise,
          netPaise: computedLineNet,
          reconStatus: "duplicate_claimed",
          notes: itemNotes || `Already claimed in ${duplicateClaim.settlementNumber}`,
          exception: {
            exceptionType: "duplicate_claim",
            amountPaise: rawGross,
            notes: `Payment ${providerEntityId} already settled/claimed in ${duplicateClaim.settlementNumber}`,
          },
        });
      } else if (!orderRow || orderRow.paymentMethod !== "online" || !["paid", "refund_pending", "partially_refunded", "refunded"].includes(orderRow.paymentStatus)) {
        plannedItems.push({
          entityType,
          providerEntityId,
          providerOrderId,
          orderId: orderRow?.id ?? null,
          paymentRefundId: null,
          vendorId: orderRow?.vendorId ?? null,
          accountingMode: "legacy",
          grossAmountPaise: rawGross,
          feePaise: itemFeePaise,
          taxPaise: itemTaxPaise,
          netPaise: computedLineNet,
          reconStatus: "missing_local_tx",
          notes: itemNotes || "No matching captured online order found locally",
          exception: {
            exceptionType: "missing_local_tx",
            amountPaise: rawGross,
            notes: `Unmatched Razorpay capture ${providerEntityId}`,
          },
        });
      } else if (rawGross !== orderRow.totalPaise) {
        const mode = await resolveOrderCaptureAccountingMode(db, orderRow.id, orderRow.vendorId);
        detectedModes.add(mode);
        plannedItems.push({
          entityType,
          providerEntityId,
          providerOrderId: providerOrderId || orderRow.razorpayOrderId,
          orderId: orderRow.id,
          paymentRefundId: null,
          vendorId: orderRow.vendorId,
          accountingMode: mode,
          grossAmountPaise: rawGross,
          feePaise: itemFeePaise,
          taxPaise: itemTaxPaise,
          netPaise: computedLineNet,
          reconStatus: "amount_mismatch",
          notes: itemNotes || `Settled gross ${rawGross} != order total ${orderRow.totalPaise}`,
          exception: {
            exceptionType: "amount_mismatch",
            amountPaise: rawGross - orderRow.totalPaise,
            notes: `Payment ${providerEntityId}: settled ${rawGross} vs order ${orderRow.totalPaise}`,
          },
        });
      } else {
        const mode = await resolveOrderCaptureAccountingMode(db, orderRow.id, orderRow.vendorId);
        detectedModes.add(mode);
        matchedGrossPaise += rawGross;
        plannedItems.push({
          entityType,
          providerEntityId,
          providerOrderId: providerOrderId || orderRow.razorpayOrderId,
          orderId: orderRow.id,
          paymentRefundId: null,
          vendorId: orderRow.vendorId,
          accountingMode: mode,
          grossAmountPaise: rawGross,
          feePaise: itemFeePaise,
          taxPaise: itemTaxPaise,
          netPaise: computedLineNet,
          reconStatus: "matched",
          notes: itemNotes,
        });
      }
      continue;
    }

    if (entityType === "refund") {
      // Normalize refund grossAmountPaise as negative deduction magnitude.
      const refundAbs = Math.abs(rawGross);
      if (refundAbs <= 0) {
        throw new GlDomainError(`Refund line ${providerEntityId} must have non-zero amount`, 400, "invalid_refund_line_amount");
      }
      const signedGross = -refundAbs;
      const computedLineNet = raw.netPaise !== undefined
        ? assertSignedInt(raw.netPaise, `Line #${idx + 1} netPaise`)
        : signedGross - itemFeePaise - itemTaxPaise;
      itemsNetClearingSumPaise += signedGross;

      const duplicateClaim = isPgSettlementDb(db)
        ? await db.queryOne<{ settlementNumber: string }>(
            `
              SELECT s.settlement_number AS "settlementNumber"
              FROM razorpay_settlement_items rsi
              JOIN razorpay_settlements s ON s.id = rsi.settlement_id
              WHERE rsi.entity_type = 'refund'
                AND rsi.provider_entity_id = $1
                AND rsi.recon_status IN ('matched', 'resolved')
                AND s.status <> 'rejected'
              LIMIT 1
              FOR SHARE OF s
            `,
            [providerEntityId],
          )
        : await db.prepare(`
            SELECT s.settlement_number AS settlementNumber
            FROM razorpay_settlement_items rsi
            JOIN razorpay_settlements s ON s.id = rsi.settlement_id
            WHERE rsi.entity_type = 'refund'
              AND rsi.provider_entity_id = ?
              AND rsi.recon_status IN ('matched', 'resolved')
              AND s.status <> 'rejected'
            LIMIT 1
          `).bind(providerEntityId).first<{ settlementNumber: string }>();

      const refundRow = isPgSettlementDb(db)
        ? await db.queryOne<{
            id: number;
            orderId: number;
            vendorId: number;
            amountPaise: number;
            status: string;
            razorpayOrderId: string;
          }>(
            `
              SELECT
                pr.id,
                pr.order_id AS "orderId",
                pr.vendor_id AS "vendorId",
                pr.amount_paise AS "amountPaise",
                pr.status,
                o.razorpay_order_id AS "razorpayOrderId"
              FROM payment_refunds pr
              JOIN orders o ON o.id = pr.order_id
              WHERE pr.provider_refund_id = $1
              LIMIT 1
              FOR SHARE OF pr
            `,
            [providerEntityId],
          )
        : await db.prepare(`
            SELECT
              pr.id,
              pr.order_id AS orderId,
              pr.vendor_id AS vendorId,
              pr.amount_paise AS amountPaise,
              pr.status,
              o.razorpay_order_id AS razorpayOrderId
            FROM payment_refunds pr
            JOIN orders o ON o.id = pr.order_id
            WHERE pr.provider_refund_id = ?
            LIMIT 1
          `).bind(providerEntityId).first<{
            id: number;
            orderId: number;
            vendorId: number;
            amountPaise: number;
            status: string;
            razorpayOrderId: string;
          }>();

      if (duplicateClaim) {
        plannedItems.push({
          entityType,
          providerEntityId,
          providerOrderId,
          orderId: refundRow?.orderId ?? null,
          paymentRefundId: refundRow?.id ?? null,
          vendorId: refundRow?.vendorId ?? null,
          accountingMode: refundRow ? await resolveRefundAccountingMode(db, refundRow.id, refundRow.vendorId) : "legacy",
          grossAmountPaise: signedGross,
          feePaise: itemFeePaise,
          taxPaise: itemTaxPaise,
          netPaise: computedLineNet,
          reconStatus: "duplicate_claimed",
          notes: itemNotes || `Already claimed in ${duplicateClaim.settlementNumber}`,
          exception: {
            exceptionType: "duplicate_claim",
            amountPaise: signedGross,
            notes: `Refund ${providerEntityId} already settled/claimed in ${duplicateClaim.settlementNumber}`,
          },
        });
      } else if (!refundRow || refundRow.status !== "processed") {
        plannedItems.push({
          entityType,
          providerEntityId,
          providerOrderId,
          orderId: refundRow?.orderId ?? null,
          paymentRefundId: refundRow?.id ?? null,
          vendorId: refundRow?.vendorId ?? null,
          accountingMode: "legacy",
          grossAmountPaise: signedGross,
          feePaise: itemFeePaise,
          taxPaise: itemTaxPaise,
          netPaise: computedLineNet,
          reconStatus: "missing_local_tx",
          notes: itemNotes || "No matching processed local refund found",
          exception: {
            exceptionType: "missing_local_tx",
            amountPaise: signedGross,
            notes: `Unmatched Razorpay refund deduction ${providerEntityId}`,
          },
        });
      } else if (refundAbs !== refundRow.amountPaise) {
        const mode = await resolveRefundAccountingMode(db, refundRow.id, refundRow.vendorId);
        detectedModes.add(mode);
        plannedItems.push({
          entityType,
          providerEntityId,
          providerOrderId: providerOrderId || refundRow.razorpayOrderId,
          orderId: refundRow.orderId,
          paymentRefundId: refundRow.id,
          vendorId: refundRow.vendorId,
          accountingMode: mode,
          grossAmountPaise: signedGross,
          feePaise: itemFeePaise,
          taxPaise: itemTaxPaise,
          netPaise: computedLineNet,
          reconStatus: "amount_mismatch",
          notes: itemNotes || `Settled refund ${refundAbs} != local refund ${refundRow.amountPaise}`,
          exception: {
            exceptionType: "amount_mismatch",
            amountPaise: signedGross + refundRow.amountPaise,
            notes: `Refund ${providerEntityId}: settled ${refundAbs} vs local ${refundRow.amountPaise}`,
          },
        });
      } else {
        const mode = await resolveRefundAccountingMode(db, refundRow.id, refundRow.vendorId);
        detectedModes.add(mode);
        matchedRefundPaise += refundAbs;
        plannedItems.push({
          entityType,
          providerEntityId,
          providerOrderId: providerOrderId || refundRow.razorpayOrderId,
          orderId: refundRow.orderId,
          paymentRefundId: refundRow.id,
          vendorId: refundRow.vendorId,
          accountingMode: mode,
          grossAmountPaise: signedGross,
          feePaise: itemFeePaise,
          taxPaise: itemTaxPaise,
          netPaise: computedLineNet,
          reconStatus: "matched",
          notes: itemNotes,
        });
      }
      continue;
    }

    // Adjustment / holdback line requires Finance review before clearing.
    itemsNetClearingSumPaise += rawGross;
    const computedAdjNet = raw.netPaise !== undefined
      ? assertSignedInt(raw.netPaise, `Line #${idx + 1} netPaise`)
      : rawGross - itemFeePaise - itemTaxPaise;
    plannedItems.push({
      entityType,
      providerEntityId,
      providerOrderId,
      orderId: null,
      paymentRefundId: null,
      vendorId: null,
      accountingMode: "legacy",
      grossAmountPaise: rawGross,
      feePaise: itemFeePaise,
      taxPaise: itemTaxPaise,
      netPaise: computedAdjNet,
      reconStatus: "adjustment_review",
      notes: itemNotes || "Settlement adjustment / holdback requires Finance review",
      exception: {
        exceptionType: "settlement_adjustment",
        amountPaise: rawGross,
        notes: itemNotes || `Settlement adjustment ${providerEntityId} (${rawGross} paise)`,
      },
    });
  }

  const batchAccountingMode: SettlementAccountingMode = await resolveSettlementBatchAccountingMode(
    db,
    settlementDate,
    detectedModes,
  );

  const batchClearingPaise = grossCapturePaise - refundDeductionPaise + adjustmentPaise;
  const headerVsItemsDelta = batchClearingPaise - itemsNetClearingSumPaise;
  const headerExceptions: HeaderSettlementException[] = [];

  if (headerVsItemsDelta > 0) {
    headerExceptions.push({
      exceptionType: "unmatched_bank_credit",
      amountPaise: headerVsItemsDelta,
      notes: `Settlement clearing total (${batchClearingPaise}) exceeds sum of line items (${itemsNetClearingSumPaise}) by ${headerVsItemsDelta} paise`,
    });
  } else if (headerVsItemsDelta < 0) {
    headerExceptions.push({
      exceptionType: "rounding_variance",
      amountPaise: headerVsItemsDelta,
      notes: `Settlement clearing total (${batchClearingPaise}) is less than sum of line items (${itemsNetClearingSumPaise}) by ${Math.abs(headerVsItemsDelta)} paise`,
    });
  }
  if (gstClass.gstException) {
    headerExceptions.push({
      exceptionType: gstClass.gstException.exceptionType,
      amountPaise: feeTaxPaise,
      notes: gstClass.gstException.reason,
    });
  }

  const lineExceptionsCount = plannedItems.filter((item) => Boolean(item.exception)).length;
  const totalExceptionCount = lineExceptionsCount + headerExceptions.length;
  const initialStatus = totalExceptionCount > 0 ? "exceptions_open" : "ready_to_verify";

  return {
    gstClass,
    plannedItems,
    headerExceptions,
    batchAccountingMode,
    matchedGrossPaise,
    matchedRefundPaise,
    totalExceptionCount,
    initialStatus,
  };
}

async function ingestPgSettlementBatchInTx(
  tx: DbTransaction,
  validated: ValidatedSettlementBatch,
): Promise<{ settlement: RazorpaySettlementRow; duplicate: boolean }> {
  const {
    input,
    providerSettlementId,
    settlementDate,
    utr,
    grossCapturePaise,
    refundDeductionPaise,
    adjustmentPaise,
    feePaise,
    feeTaxPaise,
    netSettlementPaise,
    taxInvoiceDate,
    taxInvoiceNumber,
    notes,
    idempotencyKey,
    payloadHash,
  } = validated;

  // Serialize concurrent ingestion attempts targeting the same provider settlement ID.
  await tx.execute(
    `SELECT pg_advisory_xact_lock(hashtext($1))`,
    [`rzp_setl:${providerSettlementId}`],
  );

  const existingActive = await tx.queryOne<RazorpaySettlementRow>(
    `
      SELECT ${PG_SETTLEMENT_SELECT_COLS}
      FROM razorpay_settlements
      WHERE provider_settlement_id = $1 AND status <> 'rejected'
      LIMIT 1
      FOR UPDATE
    `,
    [providerSettlementId],
  );
  if (existingActive) {
    if (existingActive.payloadHash !== payloadHash) {
      throw new GlDomainError(
        `Settlement ${providerSettlementId} already exists with different financial figures`,
        409,
        "settlement_payload_conflict",
      );
    }
    return { settlement: existingActive, duplicate: true };
  }

  const existingByIdemp = await tx.queryOne<RazorpaySettlementRow>(
    `
      SELECT ${PG_SETTLEMENT_SELECT_COLS}
      FROM razorpay_settlements
      WHERE idempotency_key = $1
      LIMIT 1
      FOR UPDATE
    `,
    [idempotencyKey],
  );
  if (existingByIdemp) {
    if (existingByIdemp.payloadHash !== payloadHash) {
      throw new GlDomainError("Idempotency key already used for a different settlement payload", 409, "idempotency_conflict");
    }
    return { settlement: existingByIdemp, duplicate: true };
  }

  const existingAnyProvider = await tx.queryOne<{ id: number }>(
    `SELECT id FROM razorpay_settlements WHERE provider_settlement_id = $1 AND status <> 'rejected' LIMIT 1`,
    [providerSettlementId],
  );
  if (existingAnyProvider) {
    throw new GlDomainError(
      "A non-rejected settlement with this provider settlement ID already exists",
      409,
      "duplicate_provider_settlement",
    );
  }

  const {
    gstClass,
    plannedItems,
    headerExceptions,
    batchAccountingMode,
    matchedGrossPaise,
    matchedRefundPaise,
    totalExceptionCount,
    initialStatus,
  } = await planSettlementItemsAndExceptions(tx, validated);

  let saved: RazorpaySettlementRow | null = null;
  try {
    const seqRow = await tx.queryOne<{ id: number }>(
      `SELECT nextval(pg_get_serial_sequence('razorpay_settlements', 'id'))::bigint AS id`,
    );
    const settlementId = Number(seqRow?.id ?? 0);
    if (!Number.isInteger(settlementId) || settlementId < 1) {
      throw new GlDomainError("Failed to allocate settlement identifier", 500, "settlement_sequence_failed");
    }
    const settlementNumber = formatSettlementDocNumber("RZPS", settlementDate, settlementId);

    saved = await tx.queryOne<RazorpaySettlementRow>(
      `
        INSERT INTO razorpay_settlements (
          id, settlement_number, provider_settlement_id, utr, settlement_date,
          ingestion_source, accounting_mode,
          gross_capture_paise, refund_deduction_paise, adjustment_paise, fee_paise, fee_tax_paise,
          cgst_fee_paise, sgst_fee_paise, igst_fee_paise, net_settlement_paise,
          matched_gross_paise, matched_refund_paise, exception_count,
          supplier_gstin, supplier_state_code, gst_supply_type, gst_tax_mode,
          tax_invoice_number, tax_invoice_date, gstr2b_status,
          status, notes, idempotency_key, payload_hash, raw_summary_json, created_by_profile_id
        )
        VALUES (
          $1, $2, $3, $4, $5::date,
          $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16,
          $17, $18, $19,
          $20, $21, $22, $23,
          $24, $25::date, $26,
          $27, $28, $29, $30, $31::jsonb, $32
        )
        RETURNING ${PG_SETTLEMENT_SELECT_COLS}
      `,
      [
        settlementId,
        settlementNumber,
        providerSettlementId,
        utr,
        settlementDate,
        input.source,
        batchAccountingMode,
        grossCapturePaise,
        refundDeductionPaise,
        adjustmentPaise,
        feePaise,
        feeTaxPaise,
        gstClass.cgstFeePaise,
        gstClass.sgstFeePaise,
        gstClass.igstFeePaise,
        netSettlementPaise,
        matchedGrossPaise,
        matchedRefundPaise,
        totalExceptionCount,
        gstClass.supplierGstin,
        gstClass.supplierStateCode,
        gstClass.supplyType,
        gstClass.gstTaxMode,
        taxInvoiceNumber,
        taxInvoiceDate,
        gstClass.gstr2bStatus,
        initialStatus,
        notes,
        idempotencyKey,
        payloadHash,
        buildPgSafeSummaryJson(input.rawSummary),
        input.actorProfileId ?? null,
      ],
    );

    for (const item of plannedItems) {
      const insertedItem = await tx.queryOne<{ id: number }>(
        `
          INSERT INTO razorpay_settlement_items (
            settlement_id, entity_type, provider_entity_id, provider_order_id,
            order_id, payment_refund_id, vendor_id, accounting_mode,
            gross_amount_paise, fee_paise, tax_paise, net_paise, recon_status, notes
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
          RETURNING id
        `,
        [
          settlementId,
          item.entityType,
          item.providerEntityId,
          item.providerOrderId,
          item.orderId,
          item.paymentRefundId,
          item.vendorId,
          item.orderId || item.paymentRefundId ? item.accountingMode : batchAccountingMode,
          item.grossAmountPaise,
          item.feePaise,
          item.taxPaise,
          item.netPaise,
          item.reconStatus,
          item.notes,
        ],
      );
      if (item.exception) {
        const excSeq = await tx.queryOne<{ id: number }>(
          `SELECT nextval(pg_get_serial_sequence('razorpay_settlement_exceptions', 'id'))::bigint AS id`,
        );
        const excId = Number(excSeq?.id ?? 0);
        const excNum = formatSettlementDocNumber("RZPE", settlementDate, excId);
        await tx.execute(
          `
            INSERT INTO razorpay_settlement_exceptions (
              id, exception_number, settlement_id, settlement_item_id,
              exception_type, amount_paise, status, idempotency_key
            )
            VALUES ($1, $2, $3, $4, $5, $6, 'open_under_investigation', $7)
          `,
          [
            excId,
            excNum,
            settlementId,
            insertedItem?.id ?? null,
            item.exception.exceptionType,
            item.exception.amountPaise,
            `rzp-exc:${settlementId}:${item.entityType}:${item.providerEntityId}`,
          ],
        );
      }
    }

    for (let hIdx = 0; hIdx < headerExceptions.length; hIdx++) {
      const hExc = headerExceptions[hIdx]!;
      const excSeq = await tx.queryOne<{ id: number }>(
        `SELECT nextval(pg_get_serial_sequence('razorpay_settlement_exceptions', 'id'))::bigint AS id`,
      );
      const excId = Number(excSeq?.id ?? 0);
      const excNum = formatSettlementDocNumber("RZPE", settlementDate, excId);
      await tx.execute(
        `
          INSERT INTO razorpay_settlement_exceptions (
            id, exception_number, settlement_id, settlement_item_id,
            exception_type, amount_paise, status, resolution_reason, idempotency_key
          )
          VALUES ($1, $2, $3, NULL, $4, $5, 'open_under_investigation', '', $6)
        `,
        [
          excId,
          excNum,
          settlementId,
          hExc.exceptionType,
          hExc.amountPaise,
          `rzp-exc-hdr:${settlementId}:${hExc.exceptionType}:${hIdx}`,
        ],
      );
    }

    if (input.actorProfileId) {
      await insertPgAccountingAudit(tx, {
        actorProfileId: input.actorProfileId,
        action: "razorpay.settlement.ingested",
        targetTable: "razorpay_settlements",
        targetId: settlementId,
        before: null,
        after: {
          settlementNumber,
          providerSettlementId,
          source: input.source,
          accountingMode: batchAccountingMode,
          grossCapturePaise,
          refundDeductionPaise,
          adjustmentPaise,
          feePaise,
          feeTaxPaise,
          netSettlementPaise,
          gstTaxMode: gstClass.gstTaxMode,
          exceptionCount: totalExceptionCount,
          status: initialStatus,
        },
        reason: notes || `Ingested Razorpay settlement ${providerSettlementId} (${input.source})`,
        requestId: input.requestId,
      });
    }
  } catch (error) {
    mapSettlementDbError(error);
  }

  if (!saved) {
    throw new GlDomainError("Failed to read ingested settlement batch", 500, "settlement_load_failed");
  }
  return { settlement: saved, duplicate: false };
}

/**
 * Ingests a Razorpay settlement batch + recon lines idempotently without posting any GL entries.
 * Performs exact line-level matching, duplicate claim checks, and strict no-fabrication GST classification.
 */
export async function ingestRazorpaySettlementBatch(
  input: IngestRazorpaySettlementInput,
): Promise<{ settlement: RazorpaySettlementRow; duplicate: boolean }> {
  const providerSettlementId = String(input.providerSettlementId ?? "").trim();
  if (!providerSettlementId) {
    throw new GlDomainError("providerSettlementId is required", 400, "missing_provider_settlement_id");
  }
  const settlementDate = requireIsoDate(input.settlementDate, "settlementDate")!;
  const utr = String(input.utr ?? "").trim().slice(0, 64);
  const grossCapturePaise = assertPositiveIntOrZero(input.grossCapturePaise, "grossCapturePaise");
  const refundDeductionPaise = assertPositiveIntOrZero(input.refundDeductionPaise, "refundDeductionPaise");
  const adjustmentPaise = assertSignedInt(input.adjustmentPaise ?? 0, "adjustmentPaise");
  const feePaise = assertPositiveIntOrZero(input.feePaise, "feePaise");
  const feeTaxPaise = assertPositiveIntOrZero(input.feeTaxPaise, "feeTaxPaise");
  const computedNet = grossCapturePaise - refundDeductionPaise + adjustmentPaise - feePaise - feeTaxPaise;
  if (input.netSettlementPaise !== undefined && assertSignedInt(input.netSettlementPaise, "netSettlementPaise") !== computedNet) {
    throw new GlDomainError(
      `Net settlement (${input.netSettlementPaise} paise) does not match gross - refunds + adjustments - fee - feeTax (${computedNet} paise)`,
      400,
      "settlement_net_mismatch",
    );
  }
  const netSettlementPaise = computedNet;

  if (!Array.isArray(input.items)) {
    throw new GlDomainError("Settlement items array is required", 400, "invalid_settlement_items");
  }

  const taxInvoiceDate = input.taxInvoiceDate ? requireIsoDate(input.taxInvoiceDate, "taxInvoiceDate") : null;
  const taxInvoiceNumber = String(input.taxInvoiceNumber ?? "").trim().slice(0, 80);
  const notes = String(input.notes ?? "").trim().slice(0, 500);
  const idempotencyKey = String(input.idempotencyKey ?? "").trim()
    || `rzp-setl-ingest:${providerSettlementId}`;

  const payloadHash = await buildRequestFingerprint({
    providerSettlementId,
    utr,
    settlementDate,
    grossCapturePaise,
    refundDeductionPaise,
    adjustmentPaise,
    feePaise,
    feeTaxPaise,
    netSettlementPaise,
    supplierGstin: normalizeGstin(input.supplierGstin),
    items: input.items.map((item) => ({
      entityType: item.entityType,
      providerEntityId: String(item.providerEntityId ?? "").trim(),
      grossAmountPaise: item.grossAmountPaise,
    })),
  });

  const validated: ValidatedSettlementBatch = {
    input,
    providerSettlementId,
    settlementDate,
    utr,
    grossCapturePaise,
    refundDeductionPaise,
    adjustmentPaise,
    feePaise,
    feeTaxPaise,
    netSettlementPaise,
    taxInvoiceDate,
    taxInvoiceNumber,
    notes,
    idempotencyKey,
    payloadHash,
  };

  if (isPgSettlementDb(input.db)) {
    return runInOptionalPgTransaction(input.db, (tx) => ingestPgSettlementBatchInTx(tx, validated));
  }

  const d1 = input.db as D1Database;
  const existingActive = await d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS}
    FROM razorpay_settlements
    WHERE provider_settlement_id = ? AND status <> 'rejected'
    LIMIT 1
  `).bind(providerSettlementId).first<RazorpaySettlementRow>();

  if (existingActive) {
    if (existingActive.payloadHash !== payloadHash) {
      throw new GlDomainError(
        `Settlement ${providerSettlementId} already exists with different financial figures`,
        409,
        "settlement_payload_conflict",
      );
    }
    return { settlement: existingActive, duplicate: true };
  }

  const existingByIdemp = await d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS}
    FROM razorpay_settlements
    WHERE idempotency_key = ?
    LIMIT 1
  `).bind(idempotencyKey).first<RazorpaySettlementRow>();
  if (existingByIdemp) {
    if (existingByIdemp.payloadHash !== payloadHash) {
      throw new GlDomainError("Idempotency key already used for a different settlement payload", 409, "idempotency_conflict");
    }
    return { settlement: existingByIdemp, duplicate: true };
  }

  const {
    gstClass,
    plannedItems,
    headerExceptions,
    batchAccountingMode,
    matchedGrossPaise,
    matchedRefundPaise,
    totalExceptionCount,
    initialStatus,
  } = await planSettlementItemsAndExceptions(d1, validated);

  const settlementId = await allocateEntityId(d1, "razorpay_settlements");
  const settlementNumber = formatSettlementDocNumber("RZPS", settlementDate, settlementId);





  const statements: D1PreparedStatement[] = [
    d1.prepare(`
      INSERT INTO razorpay_settlements (
        id, settlement_number, provider_settlement_id, utr, settlement_date,
        ingestion_source, accounting_mode,
        gross_capture_paise, refund_deduction_paise, adjustment_paise, fee_paise, fee_tax_paise,
        cgst_fee_paise, sgst_fee_paise, igst_fee_paise, net_settlement_paise,
        matched_gross_paise, matched_refund_paise, exception_count,
        supplier_gstin, supplier_state_code, gst_supply_type, gst_tax_mode,
        tax_invoice_number, tax_invoice_date, gstr2b_status,
        status, notes, idempotency_key, payload_hash, raw_summary_json, created_by_profile_id
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      settlementId,
      settlementNumber,
      providerSettlementId,
      utr,
      settlementDate,
      input.source,
      batchAccountingMode,
      grossCapturePaise,
      refundDeductionPaise,
      adjustmentPaise,
      feePaise,
      feeTaxPaise,
      gstClass.cgstFeePaise,
      gstClass.sgstFeePaise,
      gstClass.igstFeePaise,
      netSettlementPaise,
      matchedGrossPaise,
      matchedRefundPaise,
      totalExceptionCount,
      gstClass.supplierGstin,
      gstClass.supplierStateCode,
      gstClass.supplyType,
      gstClass.gstTaxMode,
      taxInvoiceNumber,
      taxInvoiceDate,
      gstClass.gstr2bStatus,
      initialStatus,
      notes,
      idempotencyKey,
      payloadHash,
      JSON.stringify(input.rawSummary ?? {}).slice(0, 8000),
      input.actorProfileId ?? null,
    ),
  ];

  for (const item of plannedItems) {
    statements.push(
      d1.prepare(`
        INSERT INTO razorpay_settlement_items (
          settlement_id, entity_type, provider_entity_id, provider_order_id,
          order_id, payment_refund_id, vendor_id, accounting_mode,
          gross_amount_paise, fee_paise, tax_paise, net_paise, recon_status, notes
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        settlementId,
        item.entityType,
        item.providerEntityId,
        item.providerOrderId,
        item.orderId,
        item.paymentRefundId,
        item.vendorId,
        item.orderId || item.paymentRefundId ? item.accountingMode : batchAccountingMode,
        item.grossAmountPaise,
        item.feePaise,
        item.taxPaise,
        item.netPaise,
        item.reconStatus,
        item.notes,
      ),
    );
    if (item.exception) {
      const excId = await allocateEntityId(d1, "razorpay_settlement_exceptions");
      const excNum = formatSettlementDocNumber("RZPE", settlementDate, excId);
      statements.push(
        d1.prepare(`
          INSERT INTO razorpay_settlement_exceptions (
            id, exception_number, settlement_id, settlement_item_id,
            exception_type, amount_paise, status, idempotency_key
          )
          VALUES (
            ?, ?, ?,
            (SELECT id FROM razorpay_settlement_items WHERE settlement_id = ? AND entity_type = ? AND provider_entity_id = ? LIMIT 1),
            ?, ?, 'open_under_investigation', ?
          )
        `).bind(
          excId,
          excNum,
          settlementId,
          settlementId,
          item.entityType,
          item.providerEntityId,
          item.exception.exceptionType,
          item.exception.amountPaise,
          `rzp-exc:${settlementId}:${item.entityType}:${item.providerEntityId}`,
        ),
      );
    }
  }

  for (let hIdx = 0; hIdx < headerExceptions.length; hIdx++) {
    const hExc = headerExceptions[hIdx]!;
    const excId = await allocateEntityId(d1, "razorpay_settlement_exceptions");
    const excNum = formatSettlementDocNumber("RZPE", settlementDate, excId);
    statements.push(
      d1.prepare(`
        INSERT INTO razorpay_settlement_exceptions (
          id, exception_number, settlement_id, settlement_item_id,
          exception_type, amount_paise, status, resolution_reason, idempotency_key
        )
        VALUES (?, ?, ?, NULL, ?, ?, 'open_under_investigation', '', ?)
      `).bind(
        excId,
        excNum,
        settlementId,
        hExc.exceptionType,
        hExc.amountPaise,
        `rzp-exc-hdr:${settlementId}:${hExc.exceptionType}:${hIdx}`,
      ),
    );
  }

  if (input.actorProfileId) {
    statements.push(
      prepareAccountingAuditStatement(d1, {
        entityScope: "platform",
        vendorId: null,
        actorProfileId: input.actorProfileId,
        action: "razorpay.settlement.ingested",
        targetTable: "razorpay_settlements",
        targetId: settlementId,
        before: null,
        after: {
          settlementNumber,
          providerSettlementId,
          source: input.source,
          accountingMode: batchAccountingMode,
          grossCapturePaise,
          refundDeductionPaise,
          adjustmentPaise,
          feePaise,
          feeTaxPaise,
          netSettlementPaise,
          gstTaxMode: gstClass.gstTaxMode,
          exceptionCount: totalExceptionCount,
          status: initialStatus,
        },
        reason: notes || `Ingested Razorpay settlement ${providerSettlementId} (${input.source})`,
        requestId: input.requestId,
      }),
    );
  }

  try {
    await d1.batch(statements);
  } catch (error) {
    mapSettlementDbError(error);
  }

  const saved = await d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1
  `).bind(settlementId).first<RazorpaySettlementRow>();
  if (!saved) {
    throw new GlDomainError("Failed to read ingested settlement batch", 500, "settlement_load_failed");
  }
  return { settlement: saved, duplicate: false };
}

/**
 * Syncs one settlement (or date batch) from Razorpay Settlements + Combined Recon API.
 * Strictly ingests and matches without posting any GL entries (`RZP-OD-01`, `RZP-OD-02`).
 */
export async function syncRazorpaySettlementsFromApi(input: {
  db: SettlementDb;
  actorProfileId: number;
  settlementId?: string;
  settlementDate?: string;
  supplierGstin?: string;
  taxInvoiceNumber?: string;
  taxInvoiceDate?: string;
  requestId?: string;
}): Promise<{ synced: Array<{ settlement: RazorpaySettlementRow; duplicate: boolean }> }> {
  await assertActiveAdmin(input.db, input.actorProfileId);

  let targets: RazorpaySettlementRecord[] = [];
  if (input.settlementId && input.settlementId.trim()) {
    targets = [await fetchRazorpaySettlement(input.settlementId.trim())];
  } else {
    const cleanDate = input.settlementDate ? requireIsoDate(input.settlementDate, "settlementDate")! : istDateString();
    const [yearStr, monthStr, dayStr] = cleanDate.split("-");
    const list = await fetchRazorpaySettlements({ count: 25 });
    const createdDayList = list.filter((item) => {
      if (!item.created_at) return true;
      const d = istDateString(new Date(item.created_at * 1000));
      return d === cleanDate;
    });
    targets = createdDayList.length > 0 ? createdDayList : list.slice(0, 10);
    if (!targets.length) {
      return { synced: [] };
    }
    const reconAll = await fetchRazorpaySettlementRecon({
      year: Number(yearStr),
      month: Number(monthStr),
      day: Number(dayStr),
      count: 100,
    });
    const synced: Array<{ settlement: RazorpaySettlementRow; duplicate: boolean }> = [];
    for (const setl of targets) {
      const sDate = setl.created_at ? istDateString(new Date(setl.created_at * 1000)) : cleanDate;
      const matchedRecon = reconAll.filter((r) => r.settlement_id === setl.id);
      const { grossCapture, refundDed, adjustment, lines } = buildLinesFromReconItems(matchedRecon);
      const res = await ingestRazorpaySettlementBatch({
        db: input.db,
        actorProfileId: input.actorProfileId,
        source: "api_sync",
        providerSettlementId: setl.id,
        utr: setl.utr,
        settlementDate: sDate,
        grossCapturePaise: grossCapture,
        refundDeductionPaise: refundDed,
        adjustmentPaise: adjustment,
        feePaise: setl.fees,
        feeTaxPaise: setl.tax,
        netSettlementPaise: setl.amount,
        supplierGstin: input.supplierGstin || setl.supplier_gstin,
        taxInvoiceNumber: input.taxInvoiceNumber || setl.tax_invoice_number,
        taxInvoiceDate: input.taxInvoiceDate || setl.tax_invoice_date,
        rawSummary: { settlement: setl, reconCount: matchedRecon.length },
        items: lines,
        requestId: input.requestId,
      });
      synced.push(res);
    }
    return { synced };
  }

  const single = targets[0]!;
  const sDate = single.created_at ? istDateString(new Date(single.created_at * 1000)) : istDateString();
  const [y, m, d] = sDate.split("-").map(Number);
  const reconItems = (await fetchRazorpaySettlementRecon({ year: y!, month: m!, day: d!, count: 100 }))
    .filter((r) => r.settlement_id === single.id);
  const { grossCapture, refundDed, adjustment, lines } = buildLinesFromReconItems(reconItems);
  const ingested = await ingestRazorpaySettlementBatch({
    db: input.db,
    actorProfileId: input.actorProfileId,
    source: "api_sync",
    providerSettlementId: single.id,
    utr: single.utr,
    settlementDate: sDate,
    grossCapturePaise: grossCapture,
    refundDeductionPaise: refundDed,
    adjustmentPaise: adjustment,
    feePaise: single.fees,
    feeTaxPaise: single.tax,
    netSettlementPaise: single.amount,
    supplierGstin: input.supplierGstin || single.supplier_gstin,
    taxInvoiceNumber: input.taxInvoiceNumber || single.tax_invoice_number,
    taxInvoiceDate: input.taxInvoiceDate || single.tax_invoice_date,
    rawSummary: { settlement: single, reconCount: reconItems.length },
    items: lines,
    requestId: input.requestId,
  });
  return { synced: [ingested] };
}

function buildLinesFromReconItems(
  items: Array<{
    entity_id: string;
    type: string;
    debit: number;
    credit: number;
    amount: number;
    fee: number;
    tax: number;
    order_id: string;
    description?: string;
  }>,
) {
  let grossCapture = 0;
  let refundDed = 0;
  let adjustment = 0;
  const lines: SettlementLineInput[] = [];
  for (const item of items) {
    if (item.type === "payment") {
      const amt = Math.abs(item.amount || item.credit);
      grossCapture += amt;
      lines.push({
        entityType: "payment",
        providerEntityId: item.entity_id,
        providerOrderId: item.order_id,
        grossAmountPaise: amt,
        feePaise: item.fee,
        taxPaise: item.tax,
        netPaise: amt - item.fee - item.tax,
      });
    } else if (item.type === "refund") {
      const amt = Math.abs(item.amount || item.debit);
      refundDed += amt;
      lines.push({
        entityType: "refund",
        providerEntityId: item.entity_id,
        providerOrderId: item.order_id,
        grossAmountPaise: -amt,
        feePaise: item.fee,
        taxPaise: item.tax,
        netPaise: -amt - item.fee - item.tax,
      });
    } else {
      const signed = item.credit > 0 ? item.credit : -Math.abs(item.debit || item.amount);
      adjustment += signed;
      lines.push({
        entityType: "adjustment",
        providerEntityId: item.entity_id,
        providerOrderId: item.order_id,
        grossAmountPaise: signed,
        feePaise: item.fee,
        taxPaise: item.tax,
        netPaise: signed - item.fee - item.tax,
        notes: item.description ?? "",
      });
    }
  }
  return { grossCapture, refundDed, adjustment, lines };
}

function parseCsvRow(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseIntegerOrRupeesToPaise(raw: string | undefined, isPaiseColumn: boolean, label: string): number {
  const clean = String(raw ?? "").trim();
  if (!clean) return 0;
  const num = Number(clean);
  if (!Number.isFinite(num)) {
    throw new GlDomainError(`CSV value '${clean}' for ${label} is not a valid number`, 400, "invalid_csv_number");
  }
  return isPaiseColumn ? Math.round(num) : Math.round(num * 100);
}

/**
 * Parses a manual CSV settlement import into structured settlement batches (`RZP-OD-01`).
 */
export function parseRazorpaySettlementCsv(csvText: string): Array<Omit<IngestRazorpaySettlementInput, "db" | "actorProfileId" | "source">> {
  const rawLines = String(csvText ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (rawLines.length < 2) {
    throw new GlDomainError("CSV import requires a header row and at least one transaction row", 400, "empty_csv");
  }
  const headers = parseCsvRow(rawLines[0]!).map((h) => h.toLowerCase().replace(/[^a-z0-9_]/g, "_"));
  const colIndex = (names: string[]) => {
    for (const n of names) {
      const idx = headers.indexOf(n);
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const setlIdIdx = colIndex(["settlement_id", "provider_settlement_id"]);
  const dateIdx = colIndex(["settlement_date", "settled_at", "date"]);
  const entityIdIdx = colIndex(["entity_id", "provider_entity_id", "transaction_id"]);
  const typeIdx = colIndex(["type", "entity_type"]);
  if (setlIdIdx < 0 || dateIdx < 0 || entityIdIdx < 0 || typeIdx < 0) {
    throw new GlDomainError(
      "CSV must include settlement_id, settlement_date, entity_id, and type columns",
      400,
      "invalid_csv_headers",
    );
  }
  const utrIdx = colIndex(["settlement_utr", "utr"]);
  const orderIdIdx = colIndex(["order_id", "provider_order_id"]);
  const amtPaiseIdx = colIndex(["amount_paise", "gross_paise"]);
  const amtRupeeIdx = colIndex(["amount", "gross_amount"]);
  const feePaiseIdx = colIndex(["fee_paise"]);
  const feeRupeeIdx = colIndex(["fee"]);
  const taxPaiseIdx = colIndex(["tax_paise", "fee_tax_paise"]);
  const taxRupeeIdx = colIndex(["tax", "fee_tax"]);
  const gstinIdx = colIndex(["supplier_gstin", "razorpay_gstin"]);
  const invNoIdx = colIndex(["tax_invoice_number", "invoice_number"]);
  const invDateIdx = colIndex(["tax_invoice_date", "invoice_date"]);
  const cgstPaiseIdx = colIndex(["cgst_paise", "cgst_fee_paise"]);
  const sgstPaiseIdx = colIndex(["sgst_paise", "sgst_fee_paise"]);
  const igstPaiseIdx = colIndex(["igst_paise", "igst_fee_paise"]);

  if (amtPaiseIdx < 0 && amtRupeeIdx < 0) {
    throw new GlDomainError("CSV must include amount_paise or amount column", 400, "invalid_csv_headers");
  }

  type Group = {
    providerSettlementId: string;
    utr: string;
    settlementDate: string;
    grossCapturePaise: number;
    refundDeductionPaise: number;
    adjustmentPaise: number;
    feePaise: number;
    feeTaxPaise: number;
    supplierGstin?: string;
    taxInvoiceNumber?: string;
    taxInvoiceDate?: string;
    cgstFeePaise?: number;
    sgstFeePaise?: number;
    igstFeePaise?: number;
    items: SettlementLineInput[];
  };
  const groups = new Map<string, Group>();

  for (let i = 1; i < rawLines.length; i++) {
    const cols = parseCsvRow(rawLines[i]!);
    const sid = cols[setlIdIdx] ?? "";
    const sDate = requireIsoDate((cols[dateIdx] ?? "").slice(0, 10), `CSV row #${i} settlement_date`)!;
    const eid = cols[entityIdIdx] ?? "";
    const eTypeRaw = (cols[typeIdx] ?? "").toLowerCase();
    const entityType: "payment" | "refund" | "adjustment" =
      eTypeRaw === "payment" || eTypeRaw === "refund" || eTypeRaw === "adjustment"
        ? eTypeRaw
        : (() => {
            throw new GlDomainError(`CSV row #${i} has invalid type '${eTypeRaw}'`, 400, "invalid_csv_type");
          })();

    const grossRaw = amtPaiseIdx >= 0
      ? parseIntegerOrRupeesToPaise(cols[amtPaiseIdx], true, `row #${i} amount_paise`)
      : parseIntegerOrRupeesToPaise(cols[amtRupeeIdx], false, `row #${i} amount`);
    const feeVal = feePaiseIdx >= 0
      ? parseIntegerOrRupeesToPaise(cols[feePaiseIdx], true, `row #${i} fee_paise`)
      : parseIntegerOrRupeesToPaise(cols[feeRupeeIdx], false, `row #${i} fee`);
    const taxVal = taxPaiseIdx >= 0
      ? parseIntegerOrRupeesToPaise(cols[taxPaiseIdx], true, `row #${i} tax_paise`)
      : parseIntegerOrRupeesToPaise(cols[taxRupeeIdx], false, `row #${i} tax`);

    let grp = groups.get(sid);
    if (!grp) {
      grp = {
        providerSettlementId: sid,
        utr: utrIdx >= 0 ? cols[utrIdx] ?? "" : "",
        settlementDate: sDate,
        grossCapturePaise: 0,
        refundDeductionPaise: 0,
        adjustmentPaise: 0,
        feePaise: 0,
        feeTaxPaise: 0,
        supplierGstin: gstinIdx >= 0 && cols[gstinIdx] ? cols[gstinIdx] : undefined,
        taxInvoiceNumber: invNoIdx >= 0 && cols[invNoIdx] ? cols[invNoIdx] : undefined,
        taxInvoiceDate: invDateIdx >= 0 && cols[invDateIdx] ? cols[invDateIdx] : undefined,
        cgstFeePaise: undefined,
        sgstFeePaise: undefined,
        igstFeePaise: undefined,
        items: [],
      };
      groups.set(sid, grp);
    }

    if (entityType === "payment") {
      grp.grossCapturePaise += Math.abs(grossRaw);
    } else if (entityType === "refund") {
      grp.refundDeductionPaise += Math.abs(grossRaw);
    } else {
      grp.adjustmentPaise += grossRaw;
    }
    grp.feePaise += feeVal;
    grp.feeTaxPaise += taxVal;
    if (cgstPaiseIdx >= 0 && cols[cgstPaiseIdx] !== undefined && cols[cgstPaiseIdx] !== "") {
      grp.cgstFeePaise = (grp.cgstFeePaise ?? 0) + parseIntegerOrRupeesToPaise(cols[cgstPaiseIdx], true, `row #${i} cgst_paise`);
    }
    if (sgstPaiseIdx >= 0 && cols[sgstPaiseIdx] !== undefined && cols[sgstPaiseIdx] !== "") {
      grp.sgstFeePaise = (grp.sgstFeePaise ?? 0) + parseIntegerOrRupeesToPaise(cols[sgstPaiseIdx], true, `row #${i} sgst_paise`);
    }
    if (igstPaiseIdx >= 0 && cols[igstPaiseIdx] !== undefined && cols[igstPaiseIdx] !== "") {
      grp.igstFeePaise = (grp.igstFeePaise ?? 0) + parseIntegerOrRupeesToPaise(cols[igstPaiseIdx], true, `row #${i} igst_paise`);
    }

    grp.items.push({
      entityType,
      providerEntityId: eid,
      providerOrderId: orderIdIdx >= 0 ? cols[orderIdIdx] ?? "" : "",
      grossAmountPaise: entityType === "refund" ? -Math.abs(grossRaw) : grossRaw,
      feePaise: feeVal,
      taxPaise: taxVal,
    });
  }

  return Array.from(groups.values()).map((g) => ({
    ...g,
    netSettlementPaise: g.grossCapturePaise - g.refundDeductionPaise + g.adjustmentPaise - g.feePaise - g.feeTaxPaise,
  }));
}

async function recalculateSettlementReconSummary(db: SettlementDb, settlementId: number): Promise<void> {
  if (isPgSettlementDb(db)) {
    const agg = await db.queryOne<{ matchedGrossPaise: number; matchedRefundPaise: number }>(
      `
        SELECT
          COALESCE(SUM(CASE WHEN entity_type = 'payment' AND recon_status IN ('matched', 'resolved') THEN gross_amount_paise ELSE 0 END), 0)::bigint AS "matchedGrossPaise",
          COALESCE(SUM(CASE WHEN entity_type = 'refund' AND recon_status IN ('matched', 'resolved') THEN ABS(gross_amount_paise) ELSE 0 END), 0)::bigint AS "matchedRefundPaise"
        FROM razorpay_settlement_items
        WHERE settlement_id = $1
      `,
      [settlementId],
    );

    const openExc = await db.queryOne<{ openCount: number }>(
      `
        SELECT COUNT(*)::bigint AS "openCount"
        FROM razorpay_settlement_exceptions
        WHERE settlement_id = $1 AND status = 'open_under_investigation'
      `,
      [settlementId],
    );

    const openCount = Number(openExc?.openCount ?? 0);
    const nextStatus = openCount > 0 ? "exceptions_open" : "ready_to_verify";

    await db.execute(
      `
        UPDATE razorpay_settlements
        SET matched_gross_paise = $1,
            matched_refund_paise = $2,
            exception_count = $3,
            status = CASE WHEN status IN ('verified_posted', 'verified_legacy', 'rejected') THEN status ELSE $4 END,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $5
      `,
      [
        Number(agg?.matchedGrossPaise ?? 0),
        Number(agg?.matchedRefundPaise ?? 0),
        openCount,
        nextStatus,
        settlementId,
      ],
    );
    return;
  }

  const d1 = db as D1Database;
  const agg = await d1.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN entity_type = 'payment' AND recon_status IN ('matched', 'resolved') THEN gross_amount_paise ELSE 0 END), 0) AS matchedGrossPaise,
      COALESCE(SUM(CASE WHEN entity_type = 'refund' AND recon_status IN ('matched', 'resolved') THEN ABS(gross_amount_paise) ELSE 0 END), 0) AS matchedRefundPaise
    FROM razorpay_settlement_items
    WHERE settlement_id = ?
  `).bind(settlementId).first<{ matchedGrossPaise: number; matchedRefundPaise: number }>();

  const openExc = await d1.prepare(`
    SELECT COUNT(*) AS openCount
    FROM razorpay_settlement_exceptions
    WHERE settlement_id = ? AND status = 'open_under_investigation'
  `).bind(settlementId).first<{ openCount: number }>();

  const openCount = Number(openExc?.openCount ?? 0);
  const nextStatus = openCount > 0 ? "exceptions_open" : "ready_to_verify";
  const nowIso = new Date().toISOString();

  await d1.prepare(`
    UPDATE razorpay_settlements
    SET matched_gross_paise = ?,
        matched_refund_paise = ?,
        exception_count = ?,
        status = CASE WHEN status IN ('verified_posted', 'verified_legacy', 'rejected') THEN status ELSE ? END,
        updated_at = ?
    WHERE id = ?
  `).bind(
    Number(agg?.matchedGrossPaise ?? 0),
    Number(agg?.matchedRefundPaise ?? 0),
    openCount,
    nextStatus,
    nowIso,
    settlementId,
  ).run();
}

type ResolveSettlementExceptionInput = {
  db: SettlementDb;
  actorProfileId: number;
  exceptionId: number;
  resolutionAction:
    | "matched_manually"
    | "adjusted_to_5990"
    | "adjusted_to_4330"
    | "gst_evidence_verified"
    | "dismissed_rejected";
  reason: string;
  resolutionDate?: string;
  orderId?: number | null;
  paymentRefundId?: number | null;
  supplierGstin?: string | null;
  taxInvoiceNumber?: string | null;
  taxInvoiceDate?: string | null;
  cgstFeePaise?: number | null;
  sgstFeePaise?: number | null;
  igstFeePaise?: number | null;
  requestId?: string;
};

const VALID_EXCEPTION_RESOLUTIONS = new Set<ResolveSettlementExceptionInput["resolutionAction"]>([
  "matched_manually",
  "adjusted_to_5990",
  "adjusted_to_4330",
  "gst_evidence_verified",
  "dismissed_rejected",
]);

async function resolvePgSettlementExceptionInTx(
  tx: DbTransaction,
  input: ResolveSettlementExceptionInput,
  reason: string,
): Promise<RazorpaySettlementRow | null> {
  await assertActiveAdmin(tx, input.actorProfileId);
  if (!VALID_EXCEPTION_RESOLUTIONS.has(input.resolutionAction)) {
    throw new GlDomainError("Unsupported exception resolution action", 400, "invalid_exception_action");
  }

  // Tier E canonical lock order: lock razorpay_settlements FOR UPDATE before items/exceptions
  const parentSettlement = await tx.queryOne<{ id: number }>(
    `
      SELECT s.id
      FROM razorpay_settlements s
      JOIN razorpay_settlement_exceptions exc ON exc.settlement_id = s.id
      WHERE exc.id = $1
      FOR UPDATE OF s
    `,
    [input.exceptionId],
  );
  if (!parentSettlement) {
    throw new GlDomainError("Settlement exception not found", 404, "exception_not_found");
  }

  const exc = await tx.queryOne<{
    id: number;
    exceptionNumber: string;
    settlementId: number;
    settlementItemId: number | null;
    exceptionType: string;
    amountPaise: number;
    status: string;
    settlementNumber: string;
    accountingMode: SettlementAccountingMode;
    feeTaxPaise: number;
    settlementStatus: string;
  }>(
    `
      SELECT
        exc.id,
        exc.exception_number AS "exceptionNumber",
        exc.settlement_id AS "settlementId",
        exc.settlement_item_id AS "settlementItemId",
        exc.exception_type AS "exceptionType",
        exc.amount_paise AS "amountPaise",
        exc.status,
        s.settlement_number AS "settlementNumber",
        s.accounting_mode AS "accountingMode",
        s.fee_tax_paise AS "feeTaxPaise",
        s.status AS "settlementStatus"
      FROM razorpay_settlement_exceptions exc
      JOIN razorpay_settlements s ON s.id = exc.settlement_id
      WHERE exc.id = $1
      LIMIT 1
      FOR UPDATE OF exc
    `,
    [input.exceptionId],
  );

  if (!exc) {
    throw new GlDomainError("Settlement exception not found", 404, "exception_not_found");
  }
  if (exc.status !== "open_under_investigation") {
    throw new GlDomainError("Settlement exception is already resolved", 409, "exception_already_resolved");
  }
  if (exc.settlementStatus === "verified_posted" || exc.settlementStatus === "verified_legacy" || exc.settlementStatus === "rejected") {
    throw new GlDomainError("Cannot resolve exception on a finalized settlement batch", 409, "settlement_finalized");
  }

  const platformCfg = await getPlatformCutoverConfig(tx);
  if (platformCfg?.glEnabled === 1 || exc.accountingMode === "gl") {
    throw new GlDomainError(
      "PostgreSQL GL settlement reconciliation is deferred while gl_enabled=0",
      409,
      "pg_gl_settlement_deferred",
    );
  }

  if (input.resolutionAction === "adjusted_to_5990" || input.resolutionAction === "adjusted_to_4330") {
    if (exc.exceptionType === "missing_gst_evidence" || exc.exceptionType === "tax_classification_unavailable") {
      throw new GlDomainError("GST evidence exceptions cannot be written off to 5990 or 4330", 409, "gst_writeoff_forbidden");
    }
    if (exc.amountPaise === 0) {
      throw new GlDomainError("Zero-amount exception cannot post a variance journal entry", 400, "invalid_adjustment_amount");
    }
    if (input.resolutionAction === "adjusted_to_5990" && exc.amountPaise > 0) {
      throw new GlDomainError(
        "Expense write-off (5990) applies only to negative shortfalls; surplus credits must use 4330",
        409,
        "variance_direction_mismatch",
      );
    }
    if (input.resolutionAction === "adjusted_to_4330" && exc.amountPaise < 0) {
      throw new GlDomainError(
        "Gain adjustment (4330) applies only to positive surpluses; negative shortfalls must use 5990",
        409,
        "variance_direction_mismatch",
      );
    }
    throw new GlDomainError("GL adjustment entries (5990/4330) require GL-enabled settlement mode", 409, "gl_mode_required");
  }

  try {
    if (input.resolutionAction === "gst_evidence_verified") {
      if (exc.exceptionType !== "missing_gst_evidence" && exc.exceptionType !== "tax_classification_unavailable") {
        throw new GlDomainError("gst_evidence_verified applies only to GST evidence/classification exceptions", 400, "invalid_exception_action");
      }
      const config = await getRazorpaySettlementConfig(tx);
      const gstClass = resolveSettlementFeeGstClassification({
        platformStateCode: config.platformStateCode,
        supplierGstin: normalizeGstin(input.supplierGstin) || config.razorpaySupplierGstin,
        feeTaxPaise: exc.feeTaxPaise,
        cgstFeePaise: input.cgstFeePaise,
        sgstFeePaise: input.sgstFeePaise,
        igstFeePaise: input.igstFeePaise,
      });
      if (gstClass.gstException) {
        throw new GlDomainError(gstClass.gstException.reason, 409, gstClass.gstException.exceptionType);
      }
      const invDate = input.taxInvoiceDate ? requireIsoDate(input.taxInvoiceDate, "taxInvoiceDate") : null;
      const invNo = String(input.taxInvoiceNumber ?? "").trim().slice(0, 80);

      await tx.execute(
        `
          UPDATE razorpay_settlements
          SET supplier_gstin = $1,
              supplier_state_code = $2,
              gst_supply_type = $3,
              gst_tax_mode = $4,
              cgst_fee_paise = $5,
              sgst_fee_paise = $6,
              igst_fee_paise = $7,
              tax_invoice_number = CASE WHEN $8::text <> '' THEN $8::text ELSE tax_invoice_number END,
              tax_invoice_date = COALESCE($9::date, tax_invoice_date),
              gstr2b_status = $10,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $11
        `,
        [
          gstClass.supplierGstin,
          gstClass.supplierStateCode,
          gstClass.supplyType,
          gstClass.gstTaxMode,
          gstClass.cgstFeePaise,
          gstClass.sgstFeePaise,
          gstClass.igstFeePaise,
          invNo,
          invDate,
          gstClass.gstr2bStatus,
          exc.settlementId,
        ],
      );
    } else if (input.resolutionAction === "matched_manually") {
      if (!exc.settlementItemId) {
        throw new GlDomainError("Only line-level missing/mismatched items can be matched manually", 400, "invalid_exception_action");
      }
      const item = await tx.queryOne<{
        id: number;
        entityType: "payment" | "refund" | "adjustment";
        providerEntityId: string;
        grossAmountPaise: number;
      }>(
        `
          SELECT
            id,
            entity_type AS "entityType",
            provider_entity_id AS "providerEntityId",
            gross_amount_paise AS "grossAmountPaise"
          FROM razorpay_settlement_items
          WHERE id = $1
          LIMIT 1
          FOR UPDATE
        `,
        [exc.settlementItemId],
      );
      if (!item || item.entityType === "adjustment") {
        throw new GlDomainError("Adjustment lines cannot use matched_manually", 400, "invalid_exception_action");
      }
      if (item.entityType === "payment") {
        const orderId = Number(input.orderId);
        if (!Number.isInteger(orderId) || orderId < 1) {
          throw new GlDomainError("Valid orderId is required for manual payment match", 400, "order_id_required");
        }
        const orderRow = await tx.queryOne<{
          id: number;
          vendorId: number;
          totalPaise: number;
          paymentMethod: string;
          paymentStatus: string;
        }>(
          `
            SELECT
              id,
              vendor_id AS "vendorId",
              total_paise AS "totalPaise",
              payment_method AS "paymentMethod",
              payment_status AS "paymentStatus"
            FROM orders
            WHERE id = $1
            LIMIT 1
            FOR SHARE
          `,
          [orderId],
        );
        if (!orderRow || orderRow.paymentMethod !== "online" || orderRow.totalPaise !== item.grossAmountPaise) {
          throw new GlDomainError("Selected order does not match settled online capture amount", 409, "manual_match_amount_mismatch");
        }
        const mode = await resolveOrderCaptureAccountingMode(tx, orderRow.id, orderRow.vendorId);
        if (exc.accountingMode === "legacy" && mode === "gl") {
          throw new GlDomainError("Post-cutover GL order cannot be matched into a pre-cutover legacy settlement batch", 409, "mixed_accounting_modes_in_settlement");
        }
        await tx.execute(
          `
            UPDATE razorpay_settlement_items
            SET order_id = $1, vendor_id = $2, accounting_mode = $3, recon_status = 'resolved', notes = $4
            WHERE id = $5
          `,
          [orderRow.id, orderRow.vendorId, mode, `Manual match: ${reason}`, item.id],
        );
      } else {
        const refundId = Number(input.paymentRefundId);
        if (!Number.isInteger(refundId) || refundId < 1) {
          throw new GlDomainError("Valid paymentRefundId is required for manual refund match", 400, "refund_id_required");
        }
        const refRow = await tx.queryOne<{
          id: number;
          orderId: number;
          vendorId: number;
          amountPaise: number;
          status: string;
        }>(
          `
            SELECT
              id,
              order_id AS "orderId",
              vendor_id AS "vendorId",
              amount_paise AS "amountPaise",
              status
            FROM payment_refunds
            WHERE id = $1
            LIMIT 1
            FOR SHARE
          `,
          [refundId],
        );
        if (!refRow || refRow.status !== "processed" || refRow.amountPaise !== Math.abs(item.grossAmountPaise)) {
          throw new GlDomainError("Selected refund does not match settled refund deduction amount", 409, "manual_match_amount_mismatch");
        }
        const mode = await resolveRefundAccountingMode(tx, refRow.id, refRow.vendorId);
        if (exc.accountingMode === "legacy" && mode === "gl") {
          throw new GlDomainError("Post-cutover GL refund cannot be matched into a pre-cutover legacy settlement batch", 409, "mixed_accounting_modes_in_settlement");
        }
        await tx.execute(
          `
            UPDATE razorpay_settlement_items
            SET order_id = $1, payment_refund_id = $2, vendor_id = $3, accounting_mode = $4, recon_status = 'resolved', notes = $5
            WHERE id = $6
          `,
          [refRow.orderId, refRow.id, refRow.vendorId, mode, `Manual match: ${reason}`, item.id],
        );
      }
    }

    const updatedExc = await tx.queryOne<{ id: number }>(
      `
        UPDATE razorpay_settlement_exceptions
        SET status = $1,
            resolution_reason = $2,
            resolved_by_profile_id = $3,
            resolution_journal_entry_id = NULL,
            resolved_at = CURRENT_TIMESTAMP
        WHERE id = $4 AND status = 'open_under_investigation'
        RETURNING id
      `,
      [input.resolutionAction, reason, input.actorProfileId, exc.id],
    );
    if (!updatedExc) {
      throw new GlDomainError("Settlement exception is already resolved", 409, "exception_already_resolved");
    }

    await insertPgAccountingAudit(tx, {
      actorProfileId: input.actorProfileId,
      action: `razorpay.settlement.exception_${input.resolutionAction}`,
      targetTable: "razorpay_settlement_exceptions",
      targetId: exc.id,
      before: { status: exc.status, amountPaise: exc.amountPaise },
      after: { status: input.resolutionAction, journalEntryId: null },
      reason,
      requestId: input.requestId,
    });

    await recalculateSettlementReconSummary(tx, exc.settlementId);
  } catch (error) {
    mapSettlementDbError(error);
  }

  return tx.queryOne<RazorpaySettlementRow>(
    `SELECT ${PG_SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = $1 LIMIT 1`,
    [exc.settlementId],
  );
}

/**
 * Resolves an open settlement reconciliation or tax exception (`RZP-OD-04`, `RZP-OD-05`).
 */
export async function resolveRazorpaySettlementException(input: ResolveSettlementExceptionInput) {
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (reason.length < 5) {
    throw new GlDomainError("Exception resolution reason must be at least 5 characters", 400, "exception_reason_required");
  }
  const resolutionDate = input.resolutionDate
    ? requireIsoDate(input.resolutionDate, "resolutionDate")!
    : istDateString();

  if (isPgSettlementDb(input.db)) {
    return runInOptionalPgTransaction(input.db, (tx) =>
      resolvePgSettlementExceptionInTx(tx, { ...input, resolutionDate }, reason),
    );
  }

  const d1 = input.db as D1Database;
  await assertActiveAdmin(d1, input.actorProfileId);

  const exc = await d1.prepare(`
    SELECT
      exc.id,
      exc.exception_number AS exceptionNumber,
      exc.settlement_id AS settlementId,
      exc.settlement_item_id AS settlementItemId,
      exc.exception_type AS exceptionType,
      exc.amount_paise AS amountPaise,
      exc.status,
      s.settlement_number AS settlementNumber,
      s.accounting_mode AS accountingMode,
      s.fee_tax_paise AS feeTaxPaise,
      s.status AS settlementStatus
    FROM razorpay_settlement_exceptions exc
    JOIN razorpay_settlements s ON s.id = exc.settlement_id
    WHERE exc.id = ?
    LIMIT 1
  `).bind(input.exceptionId).first<{
    id: number;
    exceptionNumber: string;
    settlementId: number;
    settlementItemId: number | null;
    exceptionType: string;
    amountPaise: number;
    status: string;
    settlementNumber: string;
    accountingMode: SettlementAccountingMode;
    feeTaxPaise: number;
    settlementStatus: string;
  }>();

  if (!exc) {
    throw new GlDomainError("Settlement exception not found", 404, "exception_not_found");
  }
  if (exc.status !== "open_under_investigation") {
    throw new GlDomainError("Settlement exception is already resolved", 409, "exception_already_resolved");
  }
  if (exc.settlementStatus === "verified_posted" || exc.settlementStatus === "verified_legacy" || exc.settlementStatus === "rejected") {
    throw new GlDomainError("Cannot resolve exception on a finalized settlement batch", 409, "settlement_finalized");
  }

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  let journalId: number | null = null;

  if (input.resolutionAction === "gst_evidence_verified") {
    if (exc.exceptionType !== "missing_gst_evidence" && exc.exceptionType !== "tax_classification_unavailable") {
      throw new GlDomainError("gst_evidence_verified applies only to GST evidence/classification exceptions", 400, "invalid_exception_action");
    }
    const config = await getRazorpaySettlementConfig(d1);
    const gstClass = resolveSettlementFeeGstClassification({
      platformStateCode: config.platformStateCode,
      supplierGstin: normalizeGstin(input.supplierGstin) || config.razorpaySupplierGstin,
      feeTaxPaise: exc.feeTaxPaise,
      cgstFeePaise: input.cgstFeePaise,
      sgstFeePaise: input.sgstFeePaise,
      igstFeePaise: input.igstFeePaise,
    });
    if (gstClass.gstException) {
      throw new GlDomainError(gstClass.gstException.reason, 409, gstClass.gstException.exceptionType);
    }
    const invDate = input.taxInvoiceDate ? requireIsoDate(input.taxInvoiceDate, "taxInvoiceDate") : null;
    const invNo = String(input.taxInvoiceNumber ?? "").trim().slice(0, 80);

    statements.push(
      d1.prepare(`
        UPDATE razorpay_settlements
        SET supplier_gstin = ?,
            supplier_state_code = ?,
            gst_supply_type = ?,
            gst_tax_mode = ?,
            cgst_fee_paise = ?,
            sgst_fee_paise = ?,
            igst_fee_paise = ?,
            tax_invoice_number = CASE WHEN ? <> '' THEN ? ELSE tax_invoice_number END,
            tax_invoice_date = COALESCE(?, tax_invoice_date),
            gstr2b_status = ?,
            updated_at = ?
        WHERE id = ?
      `).bind(
        gstClass.supplierGstin,
        gstClass.supplierStateCode,
        gstClass.supplyType,
        gstClass.gstTaxMode,
        gstClass.cgstFeePaise,
        gstClass.sgstFeePaise,
        gstClass.igstFeePaise,
        invNo,
        invNo,
        invDate,
        gstClass.gstr2bStatus,
        nowIso,
        exc.settlementId,
      ),
    );
  } else if (input.resolutionAction === "matched_manually") {
    if (!exc.settlementItemId) {
      throw new GlDomainError("Only line-level missing/mismatched items can be matched manually", 400, "invalid_exception_action");
    }
    const item = await d1.prepare(`
      SELECT id, entity_type AS entityType, provider_entity_id AS providerEntityId, gross_amount_paise AS grossAmountPaise
      FROM razorpay_settlement_items
      WHERE id = ?
      LIMIT 1
    `).bind(exc.settlementItemId).first<{
      id: number;
      entityType: "payment" | "refund" | "adjustment";
      providerEntityId: string;
      grossAmountPaise: number;
    }>();
    if (!item || item.entityType === "adjustment") {
      throw new GlDomainError("Adjustment lines cannot use matched_manually", 400, "invalid_exception_action");
    }
    if (item.entityType === "payment") {
      const orderId = Number(input.orderId);
      if (!Number.isInteger(orderId) || orderId < 1) {
        throw new GlDomainError("Valid orderId is required for manual payment match", 400, "order_id_required");
      }
      const orderRow = await d1.prepare(`
        SELECT id, vendor_id AS vendorId, total_paise AS totalPaise, payment_method AS paymentMethod, payment_status AS paymentStatus
        FROM orders WHERE id = ? LIMIT 1
      `).bind(orderId).first<{ id: number; vendorId: number; totalPaise: number; paymentMethod: string; paymentStatus: string }>();
      if (!orderRow || orderRow.paymentMethod !== "online" || orderRow.totalPaise !== item.grossAmountPaise) {
        throw new GlDomainError("Selected order does not match settled online capture amount", 409, "manual_match_amount_mismatch");
      }
      const mode = await resolveOrderCaptureAccountingMode(d1, orderRow.id, orderRow.vendorId);
      if (exc.accountingMode === "legacy" && mode === "gl") {
        throw new GlDomainError("Post-cutover GL order cannot be matched into a pre-cutover legacy settlement batch", 409, "mixed_accounting_modes_in_settlement");
      }
      statements.push(
        d1.prepare(`
          UPDATE razorpay_settlement_items
          SET order_id = ?, vendor_id = ?, accounting_mode = ?, recon_status = 'resolved', notes = ?
          WHERE id = ?
        `).bind(orderRow.id, orderRow.vendorId, mode, `Manual match: ${reason}`, item.id),
      );
    } else {
      const refundId = Number(input.paymentRefundId);
      if (!Number.isInteger(refundId) || refundId < 1) {
        throw new GlDomainError("Valid paymentRefundId is required for manual refund match", 400, "refund_id_required");
      }
      const refRow = await d1.prepare(`
        SELECT id, order_id AS orderId, vendor_id AS vendorId, amount_paise AS amountPaise, status
        FROM payment_refunds WHERE id = ? LIMIT 1
      `).bind(refundId).first<{ id: number; orderId: number; vendorId: number; amountPaise: number; status: string }>();
      if (!refRow || refRow.status !== "processed" || refRow.amountPaise !== Math.abs(item.grossAmountPaise)) {
        throw new GlDomainError("Selected refund does not match settled refund deduction amount", 409, "manual_match_amount_mismatch");
      }
      const mode = await resolveRefundAccountingMode(d1, refRow.id, refRow.vendorId);
      if (exc.accountingMode === "legacy" && mode === "gl") {
        throw new GlDomainError("Post-cutover GL refund cannot be matched into a pre-cutover legacy settlement batch", 409, "mixed_accounting_modes_in_settlement");
      }
      statements.push(
        d1.prepare(`
          UPDATE razorpay_settlement_items
          SET order_id = ?, payment_refund_id = ?, vendor_id = ?, accounting_mode = ?, recon_status = 'resolved', notes = ?
          WHERE id = ?
        `).bind(refRow.orderId, refRow.id, refRow.vendorId, mode, `Manual match: ${reason}`, item.id),
      );
    }
  } else if (input.resolutionAction === "adjusted_to_5990" || input.resolutionAction === "adjusted_to_4330") {
    if (exc.exceptionType === "missing_gst_evidence" || exc.exceptionType === "tax_classification_unavailable") {
      throw new GlDomainError("GST evidence exceptions cannot be written off to 5990 or 4330", 409, "gst_writeoff_forbidden");
    }
    if (exc.amountPaise === 0) {
      throw new GlDomainError("Zero-amount exception cannot post a variance journal entry", 400, "invalid_adjustment_amount");
    }
    if (input.resolutionAction === "adjusted_to_5990" && exc.amountPaise > 0) {
      throw new GlDomainError(
        "Expense write-off (5990) applies only to negative shortfalls; surplus credits must use 4330",
        409,
        "variance_direction_mismatch",
      );
    }
    if (input.resolutionAction === "adjusted_to_4330" && exc.amountPaise < 0) {
      throw new GlDomainError(
        "Gain adjustment (4330) applies only to positive surpluses; negative shortfalls must use 5990",
        409,
        "variance_direction_mismatch",
      );
    }
    const adjAbsPaise = Math.abs(exc.amountPaise);
    if (exc.accountingMode !== "gl") {
      throw new GlDomainError("GL adjustment entries (5990/4330) require GL-enabled settlement mode", 409, "gl_mode_required");
    }
    await assertPlatformGlActive(d1, resolutionDate);
    const targetAccount = input.resolutionAction === "adjusted_to_5990" ? "5990" : "4330";
    const glPrepared = await prepareRazorpayExceptionAdjustmentGlStatements({
      db: d1,
      actorProfileId: input.actorProfileId,
      exceptionId: exc.id,
      exceptionNumber: exc.exceptionNumber,
      settlementNumber: exc.settlementNumber,
      resolutionDate,
      targetAccount,
      amountPaise: adjAbsPaise,
      reason,
      requestId: input.requestId,
    });
    journalId = glPrepared.journalEntryId;
    statements.push(...glPrepared.statements);

    if (exc.settlementItemId) {
      statements.push(
        d1.prepare(`
          UPDATE razorpay_settlement_items
          SET recon_status = 'resolved', notes = ?
          WHERE id = ?
        `).bind(`Resolved (${targetAccount}): ${reason}`, exc.settlementItemId),
      );
    }
  }

  statements.push(
    d1.prepare(`
      UPDATE razorpay_settlement_exceptions
      SET status = ?,
          resolution_reason = ?,
          resolved_by_profile_id = ?,
          resolution_journal_entry_id = ?,
          resolved_at = ?
      WHERE id = ? AND status = 'open_under_investigation'
    `).bind(
      input.resolutionAction,
      reason,
      input.actorProfileId,
      journalId,
      nowIso,
      exc.id,
    ),
    prepareAccountingAuditStatement(d1, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: `razorpay.settlement.exception_${input.resolutionAction}`,
      targetTable: "razorpay_settlement_exceptions",
      targetId: exc.id,
      before: { status: exc.status, amountPaise: exc.amountPaise },
      after: { status: input.resolutionAction, journalEntryId: journalId },
      reason,
      requestId: input.requestId,
    }),
  );

  try {
    await d1.batch(statements);
    await recalculateSettlementReconSummary(d1, exc.settlementId);
  } catch (error) {
    mapSettlementDbError(error);
  }

  return d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1
  `).bind(exc.settlementId).first<RazorpaySettlementRow>();
}

/**
 * Finance Admin verification of actual company bank credit (`1012`) & GL posting (`RZP-OD-02`, `04`, `05`).
 */
export async function verifyAndPostRazorpaySettlement(input: {
  db: SettlementDb;
  actorProfileId: number;
  settlementId: number;
  idempotencyKey?: string;
  bankStatementRef: string;
  verificationDate?: string;
  taxInvoiceNumber?: string;
  taxInvoiceDate?: string;
  notes?: string;
  requestId?: string;
}) {
  await assertActiveAdmin(input.db, input.actorProfileId);
  const bankStatementRef = String(input.bankStatementRef ?? "").trim().slice(0, 80);
  if (bankStatementRef.length < 4) {
    throw new GlDomainError("Bank statement / UTR receipt confirmation reference (>= 4 chars) is required", 400, "bank_ref_required");
  }
  const verificationDate = input.verificationDate
    ? requireIsoDate(input.verificationDate, "verificationDate")!
    : istDateString();
  const idempotencyKey = String(input.idempotencyKey ?? "").trim()
    || `rzp-setl-verify:${input.settlementId}`;

  if (isPgSettlementDb(input.db)) {
    return runInOptionalPgTransaction(input.db, async (tx) => {
      const setl = await tx.queryOne<RazorpaySettlementRow>(
        `SELECT ${PG_SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = $1 LIMIT 1 FOR UPDATE`,
        [input.settlementId],
      );
      if (!setl) {
        throw new GlDomainError("Razorpay settlement batch not found", 404, "settlement_not_found");
      }

      if (setl.status === "verified_posted" || setl.status === "verified_legacy") {
        const existingVerDate = setl.verificationDate
          ? String(setl.verificationDate).slice(0, 10)
          : "";
        if (setl.bankStatementRef === bankStatementRef && existingVerDate === verificationDate) {
          return { settlement: setl, duplicate: true };
        }
        throw new GlDomainError("Settlement batch has already been verified", 409, "duplicate_settlement_verification");
      }
      if (setl.status === "rejected") {
        throw new GlDomainError("Rejected settlement batches cannot be verified", 409, "settlement_rejected");
      }

      const openExc = await tx.queryOne<{ openCount: number }>(
        `
          SELECT COUNT(*)::int AS "openCount"
          FROM razorpay_settlement_exceptions
          WHERE settlement_id = $1 AND status = 'open_under_investigation'
        `,
        [Number(setl.id)],
      );
      if (Number(openExc?.openCount ?? 0) > 0 || Number(setl.exceptionCount ?? 0) > 0) {
        throw new GlDomainError(
          "Resolve all open reconciliation and GST exceptions before verifying settlement",
          409,
          "settlement_exceptions_open",
        );
      }

      const clearingRequired = Number(setl.netSettlementPaise) + Number(setl.feePaise) + Number(setl.feeTaxPaise);
      const resolvedVarianceNet = await tx.queryOne<{ adjNetPaise: number }>(
        `
          SELECT COALESCE(SUM(
            CASE
              WHEN status = 'adjusted_to_4330' THEN ABS(amount_paise)
              WHEN status = 'adjusted_to_5990' THEN -ABS(amount_paise)
              ELSE 0
            END
          ), 0)::bigint AS "adjNetPaise"
          FROM razorpay_settlement_exceptions
          WHERE settlement_id = $1 AND settlement_item_id IS NULL
        `,
        [Number(setl.id)],
      );

      const reconciledLineClearing = await tx.queryOne<{ lineClearingPaise: number }>(
        `
          SELECT COALESCE(SUM(
            CASE
              WHEN entity_type = 'payment' AND recon_status IN ('matched', 'resolved') THEN gross_amount_paise
              WHEN entity_type = 'refund' AND recon_status IN ('matched', 'resolved') THEN gross_amount_paise
              WHEN entity_type = 'adjustment' AND recon_status = 'resolved' THEN gross_amount_paise
              ELSE 0
            END
          ), 0)::bigint AS "lineClearingPaise"
          FROM razorpay_settlement_items
          WHERE settlement_id = $1
        `,
        [Number(setl.id)],
      );

      const maxAllowedClearing =
        Number(reconciledLineClearing?.lineClearingPaise ?? 0) + Number(resolvedVarianceNet?.adjNetPaise ?? 0);
      if (clearingRequired > maxAllowedClearing) {
        throw new GlDomainError(
          `Unexplained settlement surplus detected (${clearingRequired} > ${maxAllowedClearing}); verify items or resolve exception first`,
          409,
          "unexplained_settlement_surplus",
        );
      }

      if (setl.accountingMode === "gl") {
        await assertPlatformGlActive(tx, verificationDate);
        throw new GlDomainError(
          "PostgreSQL GL settlement verification is deferred until Stage 2C platform GL posting",
          409,
          "pg_gl_settlement_deferred",
        );
      }

      const invDate = input.taxInvoiceDate ? requireIsoDate(input.taxInvoiceDate, "taxInvoiceDate") : setl.taxInvoiceDate;
      const invNo = String(input.taxInvoiceNumber ?? setl.taxInvoiceNumber ?? "").trim().slice(0, 80);
      const nowIso = new Date().toISOString();
      const notes = String(input.notes ?? setl.notes ?? "").trim().slice(0, 500);

      const settledOrdersRes = await tx.query<{ orderId: number }>(
        `
          SELECT DISTINCT order_id AS "orderId"
          FROM razorpay_settlement_items
          WHERE settlement_id = $1
            AND entity_type = 'payment'
            AND recon_status IN ('matched', 'resolved')
            AND order_id IS NOT NULL
          ORDER BY order_id ASC
        `,
        [Number(setl.id)],
      );
      const settledOrderIds = settledOrdersRes.rows.map((row) => Number(row.orderId)).sort((a, b) => a - b);

      let updated: RazorpaySettlementRow | null = null;
      try {
        updated = await tx.queryOne<RazorpaySettlementRow>(
          `
            UPDATE razorpay_settlements
            SET status = 'verified_legacy',
                bank_statement_ref = $1,
                verification_date = $2::date,
                tax_invoice_number = $3,
                tax_invoice_date = $4::date,
                notes = $5,
                verified_by_profile_id = $6,
                platform_journal_entry_id = NULL,
                verified_at = $7::timestamptz,
                updated_at = $7::timestamptz
            WHERE id = $8 AND status = 'ready_to_verify'
            RETURNING ${PG_SETTLEMENT_SELECT_COLS}
          `,
          [
            bankStatementRef,
            verificationDate,
            invNo,
            invDate || null,
            notes,
            input.actorProfileId,
            nowIso,
            Number(setl.id),
          ],
        );
        if (!updated) {
          throw new GlDomainError("Concurrent verification conflict; refresh settlement batch", 409, "duplicate_settlement_verification");
        }

        if (settledOrderIds.length > 0) {
          await tx.query(
            `SELECT id FROM orders WHERE id = ANY($1::bigint[]) ORDER BY id ASC FOR UPDATE`,
            [settledOrderIds],
          );
          await tx.execute(
            `
              UPDATE orders
              SET provider_settlement_ref = $1,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = ANY($2::bigint[])
                AND (provider_settlement_ref = '' OR provider_settlement_ref = $1)
            `,
            [setl.settlementNumber, settledOrderIds],
          );
        }

        await insertPgAccountingAudit(tx, {
          actorProfileId: input.actorProfileId,
          action: "razorpay.settlement.verified",
          targetTable: "razorpay_settlements",
          targetId: Number(setl.id),
          before: { status: setl.status },
          after: {
            status: "verified_legacy",
            bankStatementRef,
            verificationDate,
            platformJournalEntryId: null,
            idempotencyKey,
          },
          reason: `Verified Razorpay settlement ${setl.settlementNumber} against ${bankStatementRef}`,
          requestId: input.requestId,
        });
      } catch (error) {
        mapSettlementDbError(error);
      }

      return { settlement: updated, duplicate: false };
    });
  }

  const d1 = input.db;
  const setl = await d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1
  `).bind(input.settlementId).first<RazorpaySettlementRow>();
  if (!setl) {
    throw new GlDomainError("Razorpay settlement batch not found", 404, "settlement_not_found");
  }

  if (setl.status === "verified_posted" || setl.status === "verified_legacy") {
    if (setl.bankStatementRef === bankStatementRef && setl.verificationDate === verificationDate) {
      return { settlement: setl, duplicate: true };
    }
    throw new GlDomainError("Settlement batch has already been verified", 409, "duplicate_settlement_verification");
  }
  if (setl.status === "rejected") {
    throw new GlDomainError("Rejected settlement batches cannot be verified", 409, "settlement_rejected");
  }

  const openExc = await d1.prepare(`
    SELECT COUNT(*) AS openCount
    FROM razorpay_settlement_exceptions
    WHERE settlement_id = ? AND status = 'open_under_investigation'
  `).bind(setl.id).first<{ openCount: number }>();
  if (Number(openExc?.openCount ?? 0) > 0 || setl.exceptionCount > 0) {
    throw new GlDomainError(
      "Resolve all open reconciliation and GST exceptions before verifying settlement",
      409,
      "settlement_exceptions_open",
    );
  }

  // Ensure matched clearing capacity covers netClearing (= net + fee + feeTax), blocking unexplained surplus.
  const clearingRequired = setl.netSettlementPaise + setl.feePaise + setl.feeTaxPaise;
  // Header-only variance adjustments (where no item row already holds the adjusted settled amount)
  const resolvedVarianceNet = await d1.prepare(`
    SELECT COALESCE(SUM(
      CASE
        WHEN status = 'adjusted_to_4330' THEN ABS(amount_paise)
        WHEN status = 'adjusted_to_5990' THEN -ABS(amount_paise)
        ELSE 0
      END
    ), 0) AS adjNetPaise
    FROM razorpay_settlement_exceptions
    WHERE settlement_id = ? AND settlement_item_id IS NULL
  `).bind(setl.id).first<{ adjNetPaise: number }>();

  const reconciledLineClearing = await d1.prepare(`
    SELECT COALESCE(SUM(
      CASE
        WHEN entity_type = 'payment' AND recon_status IN ('matched', 'resolved') THEN gross_amount_paise
        WHEN entity_type = 'refund' AND recon_status IN ('matched', 'resolved') THEN gross_amount_paise
        WHEN entity_type = 'adjustment' AND recon_status = 'resolved' THEN gross_amount_paise
        ELSE 0
      END
    ), 0) AS lineClearingPaise
    FROM razorpay_settlement_items
    WHERE settlement_id = ?
  `).bind(setl.id).first<{ lineClearingPaise: number }>();

  const maxAllowedClearing = Number(reconciledLineClearing?.lineClearingPaise ?? 0) + Number(resolvedVarianceNet?.adjNetPaise ?? 0);
  if (clearingRequired > maxAllowedClearing) {
    throw new GlDomainError(
      `Unexplained settlement surplus detected (${clearingRequired} > ${maxAllowedClearing}); verify items or resolve exception first`,
      409,
      "unexplained_settlement_surplus",
    );
  }

  const config = await getRazorpaySettlementConfig(d1);
  const invDate = input.taxInvoiceDate ? requireIsoDate(input.taxInvoiceDate, "taxInvoiceDate") : setl.taxInvoiceDate;
  const invNo = String(input.taxInvoiceNumber ?? setl.taxInvoiceNumber ?? "").trim().slice(0, 80);
  const nowIso = new Date().toISOString();
  const notes = String(input.notes ?? setl.notes ?? "").trim().slice(0, 500);

  let platformJournalEntryId: number | null = null;
  let glStatements: D1PreparedStatement[] = [];
  let nextStatus: "verified_posted" | "verified_legacy" = "verified_legacy";

  if (setl.accountingMode === "gl") {
    await assertPlatformGlActive(d1, verificationDate);
    nextStatus = "verified_posted";
    const glPrepared = await prepareRazorpaySettlementGlStatements({
      db: d1,
      actorProfileId: input.actorProfileId,
      settlementId: setl.id,
      settlementNumber: setl.settlementNumber,
      providerSettlementId: setl.providerSettlementId,
      settlementDate: setl.settlementDate,
      verificationDate,
      bankStatementRef,
      netSettlementPaise: setl.netSettlementPaise,
      feePaise: setl.feePaise,
      feeTaxPaise: setl.feeTaxPaise,
      cgstFeePaise: setl.cgstFeePaise,
      sgstFeePaise: setl.sgstFeePaise,
      igstFeePaise: setl.igstFeePaise,
      gstTaxMode: setl.gstTaxMode,
      gstSupplyType: setl.gstSupplyType,
      supplierGstin: setl.supplierGstin,
      platformStateCode: config.platformStateCode,
      taxInvoiceNumber: invNo,
      taxInvoiceDate: invDate,
      requestId: input.requestId,
    });
    platformJournalEntryId = glPrepared.journalEntryId;
    glStatements = glPrepared.statements;
  }

  const settledPaymentOrders = await d1.prepare(`
    SELECT DISTINCT order_id AS orderId
    FROM razorpay_settlement_items
    WHERE settlement_id = ?
      AND entity_type = 'payment'
      AND recon_status IN ('matched', 'resolved')
      AND order_id IS NOT NULL
  `).bind(setl.id).all<{ orderId: number }>();

  const orderUpdateStatements = (settledPaymentOrders.results ?? []).map((row) =>
    d1.prepare(`
      UPDATE orders
      SET provider_settlement_ref = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND (provider_settlement_ref = '' OR provider_settlement_ref = ?)
    `).bind(setl.settlementNumber, row.orderId, setl.settlementNumber),
  );

  const settleUpdateIdx = glStatements.length;
  const statements: D1PreparedStatement[] = [
    ...glStatements,
    d1.prepare(`
      UPDATE razorpay_settlements
      SET status = ?,
          bank_statement_ref = ?,
          verification_date = ?,
          tax_invoice_number = ?,
          tax_invoice_date = ?,
          notes = ?,
          verified_by_profile_id = ?,
          platform_journal_entry_id = ?,
          verified_at = ?,
          updated_at = ?
      WHERE id = ? AND status = 'ready_to_verify'
    `).bind(
      nextStatus,
      bankStatementRef,
      verificationDate,
      invNo,
      invDate,
      notes,
      input.actorProfileId,
      platformJournalEntryId,
      nowIso,
      nowIso,
      setl.id,
    ),
    ...orderUpdateStatements,
    prepareAccountingAuditStatement(d1, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "razorpay.settlement.verified",
      targetTable: "razorpay_settlements",
      targetId: setl.id,
      before: { status: setl.status },
      after: {
        status: nextStatus,
        bankStatementRef,
        verificationDate,
        platformJournalEntryId,
        idempotencyKey,
      },
      reason: `Verified Razorpay settlement ${setl.settlementNumber} against ${bankStatementRef}`,
      requestId: input.requestId,
    }),
  ];

  let results: D1Result[];
  try {
    results = await d1.batch(statements);
  } catch (error) {
    mapSettlementDbError(error);
  }

  if (!results[settleUpdateIdx]?.meta.changes) {
    throw new GlDomainError("Concurrent verification conflict; refresh settlement batch", 409, "duplicate_settlement_verification");
  }

  const updated = await d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1
  `).bind(setl.id).first<RazorpaySettlementRow>();
  if (!updated) {
    throw new GlDomainError("Failed to reload verified settlement batch", 500, "settlement_load_failed");
  }
  return { settlement: updated, duplicate: false };
}

/**
 * Marks a non-verified settlement batch `rejected` and releases claimed lines cleanly.
 */
export async function rejectRazorpaySettlement(input: {
  db: SettlementDb;
  actorProfileId: number;
  settlementId: number;
  reason: string;
  requestId?: string;
}) {
  await assertActiveAdmin(input.db, input.actorProfileId);
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (reason.length < 5) {
    throw new GlDomainError("Rejection reason must be at least 5 characters", 400, "rejection_reason_required");
  }

  if (isPgSettlementDb(input.db)) {
    return runInOptionalPgTransaction(input.db, async (tx) => {
      const setl = await tx.queryOne<RazorpaySettlementRow>(
        `SELECT ${PG_SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = $1 LIMIT 1 FOR UPDATE`,
        [input.settlementId],
      );
      if (!setl) {
        throw new GlDomainError("Settlement batch not found", 404, "settlement_not_found");
      }
      if (setl.status === "verified_posted" || setl.status === "verified_legacy") {
        throw new GlDomainError("Verified settlement batches cannot be rejected", 409, "settlement_already_verified");
      }
      if (setl.status === "rejected") {
        return setl;
      }

      const postedAdj = await tx.queryOne<{ posted: number }>(
        `
          SELECT 1 AS posted
          FROM razorpay_settlement_exceptions
          WHERE settlement_id = $1 AND resolution_journal_entry_id IS NOT NULL
          LIMIT 1
        `,
        [Number(setl.id)],
      );
      if (postedAdj) {
        throw new GlDomainError(
          "Cannot reject a settlement batch after exception variance journal entries have been posted; reverse those journals first",
          409,
          "settlement_has_posted_exception_journals",
        );
      }

      const nowIso = new Date().toISOString();
      let updated: RazorpaySettlementRow | null = null;
      try {
        await tx.execute(
          `
            UPDATE razorpay_settlement_exceptions
            SET status = 'dismissed_rejected',
                resolution_reason = $1,
                resolved_by_profile_id = $2,
                resolved_at = $3::timestamptz
            WHERE settlement_id = $4 AND status = 'open_under_investigation'
          `,
          [`Rejected batch: ${reason}`.slice(0, 500), input.actorProfileId, nowIso, Number(setl.id)],
        );
        await tx.execute(
          `
            UPDATE razorpay_settlement_items
            SET recon_status = 'rejected_released'
            WHERE settlement_id = $1
          `,
          [Number(setl.id)],
        );
        updated = await tx.queryOne<RazorpaySettlementRow>(
          `
            UPDATE razorpay_settlements
            SET status = 'rejected',
                rejection_reason = $1,
                exception_count = 0,
                verified_by_profile_id = $2,
                updated_at = $3::timestamptz
            WHERE id = $4 AND status IN ('ingested', 'exceptions_open', 'ready_to_verify')
            RETURNING ${PG_SETTLEMENT_SELECT_COLS}
          `,
          [reason, input.actorProfileId, nowIso, Number(setl.id)],
        );
        if (!updated) {
          throw new GlDomainError("Settlement status changed concurrently", 409, "settlement_state_conflict");
        }

        await insertPgAccountingAudit(tx, {
          actorProfileId: input.actorProfileId,
          action: "razorpay.settlement.rejected",
          targetTable: "razorpay_settlements",
          targetId: Number(setl.id),
          before: { status: setl.status },
          after: { status: "rejected", rejectionReason: reason },
          reason,
          requestId: input.requestId,
        });
      } catch (error) {
        mapSettlementDbError(error);
      }
      return updated;
    });
  }

  const d1 = input.db;
  const setl = await d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1
  `).bind(input.settlementId).first<RazorpaySettlementRow>();
  if (!setl) {
    throw new GlDomainError("Settlement batch not found", 404, "settlement_not_found");
  }
  if (setl.status === "verified_posted" || setl.status === "verified_legacy") {
    throw new GlDomainError("Verified settlement batches cannot be rejected", 409, "settlement_already_verified");
  }
  if (setl.status === "rejected") {
    return setl;
  }

  const postedAdj = await d1.prepare(`
    SELECT 1 AS posted
    FROM razorpay_settlement_exceptions
    WHERE settlement_id = ? AND resolution_journal_entry_id IS NOT NULL
    LIMIT 1
  `).bind(setl.id).first<{ posted: number }>();
  if (postedAdj) {
    throw new GlDomainError(
      "Cannot reject a settlement batch after exception variance journal entries have been posted; reverse those journals first",
      409,
      "settlement_has_posted_exception_journals",
    );
  }

  const nowIso = new Date().toISOString();
  const res = await d1.batch([
    d1.prepare(`
      UPDATE razorpay_settlement_exceptions
      SET status = 'dismissed_rejected',
          resolution_reason = ?,
          resolved_by_profile_id = ?,
          resolved_at = ?
      WHERE settlement_id = ? AND status = 'open_under_investigation'
    `).bind(`Rejected batch: ${reason}`.slice(0, 500), input.actorProfileId, nowIso, setl.id),
    d1.prepare(`
      UPDATE razorpay_settlement_items
      SET recon_status = 'rejected_released'
      WHERE settlement_id = ?
    `).bind(setl.id),
    d1.prepare(`
      UPDATE razorpay_settlements
      SET status = 'rejected',
          rejection_reason = ?,
          exception_count = 0,
          verified_by_profile_id = ?,
          updated_at = ?
      WHERE id = ? AND status IN ('ingested', 'exceptions_open', 'ready_to_verify')
    `).bind(reason, input.actorProfileId, nowIso, setl.id),
    prepareAccountingAuditStatement(d1, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "razorpay.settlement.rejected",
      targetTable: "razorpay_settlements",
      targetId: setl.id,
      before: { status: setl.status },
      after: { status: "rejected", rejectionReason: reason },
      reason,
      requestId: input.requestId,
    }),
  ]);
  if (!res[2]?.meta.changes) {
    throw new GlDomainError("Settlement status changed concurrently", 409, "settlement_state_conflict");
  }
  return d1.prepare(`SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1`)
    .bind(setl.id).first<RazorpaySettlementRow>();
}

/**
 * Updates GSTR-2B / Tax Invoice tracking visibility on a settlement without modifying GL amounts (`Section 5`).
 */
export async function updateSettlementGstr2bStatus(input: {
  db: SettlementDb;
  actorProfileId: number;
  settlementId: number;
  gstr2bStatus: SettlementGstr2bStatus;
  taxInvoiceNumber?: string;
  taxInvoiceDate?: string | null;
  reason?: string;
  requestId?: string;
}) {
  const validStatuses = new Set(["not_applicable", "pending_gstr2b", "matched_gstr2b", "mismatch_gstr2b"]);
  if (!validStatuses.has(input.gstr2bStatus)) {
    throw new GlDomainError("Invalid GSTR-2B reconciliation status", 400, "invalid_gstr2b_status");
  }

  if (isPgSettlementDb(input.db)) {
    return runInOptionalPgTransaction(input.db, async (tx) => {
      await assertActiveAdmin(tx, input.actorProfileId);
      const setl = await tx.queryOne<RazorpaySettlementRow>(
        `
          SELECT ${PG_SETTLEMENT_SELECT_COLS}
          FROM razorpay_settlements
          WHERE id = $1
          LIMIT 1
          FOR UPDATE
        `,
        [input.settlementId],
      );
      if (!setl) throw new GlDomainError("Settlement batch not found", 404, "settlement_not_found");
      if (setl.status === "rejected") {
        throw new GlDomainError("Rejected settlements cannot update GSTR-2B status", 409, "settlement_rejected");
      }
      const invDate = input.taxInvoiceDate ? requireIsoDate(input.taxInvoiceDate, "taxInvoiceDate") : setl.taxInvoiceDate;
      const invNo = input.taxInvoiceNumber !== undefined
        ? String(input.taxInvoiceNumber).trim().slice(0, 80)
        : setl.taxInvoiceNumber;

      let updated: RazorpaySettlementRow | null = null;
      try {
        updated = await tx.queryOne<RazorpaySettlementRow>(
          `
            UPDATE razorpay_settlements
            SET gstr2b_status = $1,
                tax_invoice_number = $2,
                tax_invoice_date = $3::date,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $4
            RETURNING ${PG_SETTLEMENT_SELECT_COLS}
          `,
          [input.gstr2bStatus, invNo, invDate, setl.id],
        );
        await insertPgAccountingAudit(tx, {
          actorProfileId: input.actorProfileId,
          action: "razorpay.settlement.gstr2b_updated",
          targetTable: "razorpay_settlements",
          targetId: setl.id,
          before: { gstr2bStatus: setl.gstr2bStatus, taxInvoiceNumber: setl.taxInvoiceNumber },
          after: { gstr2bStatus: input.gstr2bStatus, taxInvoiceNumber: invNo, taxInvoiceDate: invDate },
          reason: String(input.reason ?? "").trim() || `Updated GSTR-2B reconciliation status to ${input.gstr2bStatus}`,
          requestId: input.requestId,
        });
      } catch (error) {
        mapSettlementDbError(error);
      }
      return updated;
    });
  }

  const d1 = input.db as D1Database;
  await assertActiveAdmin(d1, input.actorProfileId);
  const setl = await d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1
  `).bind(input.settlementId).first<RazorpaySettlementRow>();
  if (!setl) throw new GlDomainError("Settlement batch not found", 404, "settlement_not_found");
  if (setl.status === "rejected") {
    throw new GlDomainError("Rejected settlements cannot update GSTR-2B status", 409, "settlement_rejected");
  }
  const invDate = input.taxInvoiceDate ? requireIsoDate(input.taxInvoiceDate, "taxInvoiceDate") : setl.taxInvoiceDate;
  const invNo = input.taxInvoiceNumber !== undefined
    ? String(input.taxInvoiceNumber).trim().slice(0, 80)
    : setl.taxInvoiceNumber;

  await d1.batch([
    d1.prepare(`
      UPDATE razorpay_settlements
      SET gstr2b_status = ?,
          tax_invoice_number = ?,
          tax_invoice_date = ?,
          updated_at = ?
      WHERE id = ?
    `).bind(input.gstr2bStatus, invNo, invDate, new Date().toISOString(), setl.id),
    prepareAccountingAuditStatement(d1, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "razorpay.settlement.gstr2b_updated",
      targetTable: "razorpay_settlements",
      targetId: setl.id,
      before: { gstr2bStatus: setl.gstr2bStatus, taxInvoiceNumber: setl.taxInvoiceNumber },
      after: { gstr2bStatus: input.gstr2bStatus, taxInvoiceNumber: invNo, taxInvoiceDate: invDate },
      reason: String(input.reason ?? "").trim() || `Updated GSTR-2B reconciliation status to ${input.gstr2bStatus}`,
      requestId: input.requestId,
    }),
  ]);
  return d1.prepare(`SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1`)
    .bind(setl.id).first<RazorpaySettlementRow>();
}

export async function getAdminRazorpaySettlementOverview(db: SettlementDb, opts?: { status?: string; limit?: number }) {
  const limit = Math.min(Math.max(1, Number(opts?.limit ?? 30)), 100);

  if (isPgSettlementDb(db)) {
    return runInOptionalPgReadOnly(db, async (tx) => {
      const config = await getRazorpaySettlementConfig(tx);

      const reconView = await tx.queryOne<{
        gl1110PlatformBalancePaise: number;
        gl1110LegacyVendorBalancePaise: number;
        settledNetBankPaise: number;
        settledMdrFeePaise: number;
        settledFeeGstPaise: number;
        openExceptionCount: number;
      }>(`
        SELECT
          gl_1110_platform_balance_paise AS "gl1110PlatformBalancePaise",
          gl_1110_legacy_vendor_balance_paise AS "gl1110LegacyVendorBalancePaise",
          settled_net_bank_paise AS "settledNetBankPaise",
          settled_mdr_fee_paise AS "settledMdrFeePaise",
          settled_fee_gst_paise AS "settledFeeGstPaise",
          open_exception_count AS "openExceptionCount"
        FROM v_razorpay_clearing_reconciliation
      `);

      const unsettledCapturesRow = await tx.queryOne<{ count: number; totalPaise: number }>(`
        SELECT
          COUNT(*)::bigint AS count,
          COALESCE(SUM(o.total_paise), 0)::bigint AS "totalPaise"
        FROM orders o
        JOIN journal_entry_sources jes ON jes.source_table = 'orders' AND jes.source_id = o.id AND jes.posting_event = 'online_payment_capture'
        JOIN journal_entries je ON je.id = jes.journal_entry_id AND je.entity_scope = 'platform' AND je.status IN ('posted', 'reversed')
        WHERE o.payment_method = 'online'
          AND NOT EXISTS (
            SELECT 1
            FROM razorpay_settlement_items rsi
            JOIN razorpay_settlements rs ON rs.id = rsi.settlement_id
            WHERE rsi.entity_type = 'payment'
              AND rsi.order_id = o.id
              AND rsi.recon_status IN ('matched', 'resolved')
              AND rs.status = 'verified_posted'
          )
      `);

      const unsettledRefundsRow = await tx.queryOne<{ count: number; totalPaise: number }>(`
        SELECT
          COUNT(*)::bigint AS count,
          COALESCE(SUM(pr.amount_paise), 0)::bigint AS "totalPaise"
        FROM payment_refunds pr
        JOIN journal_entry_sources jes ON jes.source_table = 'payment_refunds' AND jes.source_id = pr.id AND jes.posting_event = 'provider_refund_processed_platform'
        JOIN journal_entries je ON je.id = jes.journal_entry_id AND je.entity_scope = 'platform' AND je.status IN ('posted', 'reversed')
        WHERE pr.status = 'processed'
          AND NOT EXISTS (
            SELECT 1
            FROM razorpay_settlement_items rsi
            JOIN razorpay_settlements rs ON rs.id = rsi.settlement_id
            WHERE rsi.entity_type = 'refund'
              AND rsi.payment_refund_id = pr.id
              AND rsi.recon_status IN ('matched', 'resolved')
              AND rs.status = 'verified_posted'
          )
      `);

      const varianceAdjustmentsRow = await tx.queryOne<{ varianceOffsetPaise: number }>(`
        SELECT COALESCE(SUM(
          CASE
            WHEN exc.status = 'adjusted_to_4330' THEN ABS(exc.amount_paise)
            WHEN exc.status = 'adjusted_to_5990' THEN -ABS(exc.amount_paise)
            ELSE 0
          END
        ), 0)::bigint AS "varianceOffsetPaise"
        FROM razorpay_settlement_exceptions exc
        JOIN razorpay_settlements rs ON rs.id = exc.settlement_id
        WHERE rs.status <> 'verified_posted' AND rs.status <> 'rejected'
      `);

      const filterStatus = opts?.status && opts.status !== "all" ? opts.status : null;
      const settlementsRes = filterStatus
        ? await tx.query<RazorpaySettlementRow>(
            `
              SELECT ${PG_SETTLEMENT_SELECT_COLS}
              FROM razorpay_settlements
              WHERE status = $1
              ORDER BY settlement_date DESC, id DESC
              LIMIT $2
            `,
            [filterStatus, limit],
          )
        : await tx.query<RazorpaySettlementRow>(
            `
              SELECT ${PG_SETTLEMENT_SELECT_COLS}
              FROM razorpay_settlements
              ORDER BY settlement_date DESC, id DESC
              LIMIT $1
            `,
            [limit],
          );

      const exceptionsRes = await tx.query(`
        SELECT
          exc.id,
          exc.exception_number AS "exceptionNumber",
          exc.settlement_id AS "settlementId",
          rs.settlement_number AS "settlementNumber",
          rs.provider_settlement_id AS "providerSettlementId",
          exc.settlement_item_id AS "settlementItemId",
          exc.exception_type AS "exceptionType",
          exc.amount_paise AS "amountPaise",
          exc.status,
          exc.resolution_reason AS "resolutionReason",
          exc.resolved_by_profile_id AS "resolvedByProfileId",
          exc.resolution_journal_entry_id AS "resolutionJournalEntryId",
          exc.created_at AS "createdAt",
          exc.resolved_at AS "resolvedAt"
        FROM razorpay_settlement_exceptions exc
        JOIN razorpay_settlements rs ON rs.id = exc.settlement_id
        ORDER BY CASE WHEN exc.status = 'open_under_investigation' THEN 0 ELSE 1 END, exc.id DESC
        LIMIT 60
      `);

      const clearing2200Res = await tx.query<{ vendorId: number; businessName: string; vendorNet2200ReceivablePaise: number }>(`
        SELECT
          v.id AS "vendorId",
          v.business_name AS "businessName",
          COALESCE(SUM(CASE WHEN je.entity_scope = 'vendor' AND coa.code = '2200' THEN jel.debit_paise - jel.credit_paise ELSE 0 END), 0)::bigint AS "vendorNet2200ReceivablePaise"
        FROM vendors v
        LEFT JOIN journal_entries je ON je.vendor_id = v.id AND je.entity_scope = 'vendor' AND je.status IN ('posted', 'reversed')
        LEFT JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
        LEFT JOIN chart_of_accounts coa ON coa.id = jel.account_id
        GROUP BY v.id, v.business_name
        HAVING COALESCE(SUM(CASE WHEN je.entity_scope = 'vendor' AND coa.code = '2200' THEN jel.debit_paise - jel.credit_paise ELSE 0 END), 0) <> 0
        ORDER BY v.id ASC
      `);

      const platform2200Total = await tx.queryOne<{ netPayablePaise: number }>(`
        SELECT COALESCE(SUM(jel.credit_paise - jel.debit_paise), 0)::bigint AS "netPayablePaise"
        FROM journal_entry_lines jel
        JOIN journal_entries je ON je.id = jel.journal_entry_id
        JOIN chart_of_accounts coa ON coa.id = jel.account_id
        WHERE je.entity_scope = 'platform' AND je.status IN ('posted', 'reversed') AND coa.code = '2200'
      `);

      const gl1110PlatformBalancePaise = Number(reconView?.gl1110PlatformBalancePaise ?? 0);
      const unsettledCapturesPaise = Number(unsettledCapturesRow?.totalPaise ?? 0);
      const unsettledRefundsPaise = Number(unsettledRefundsRow?.totalPaise ?? 0);
      const pendingVarianceOffsetPaise = Number(varianceAdjustmentsRow?.varianceOffsetPaise ?? 0);
      const expectedOpen1110Paise = unsettledCapturesPaise - unsettledRefundsPaise + pendingVarianceOffsetPaise;

      return {
        config,
        summary: {
          gl1110PlatformBalancePaise,
          gl1110LegacyVendorBalancePaise: Number(reconView?.gl1110LegacyVendorBalancePaise ?? 0),
          unsettledCapturesCount: Number(unsettledCapturesRow?.count ?? 0),
          unsettledCapturesPaise,
          unsettledRefundsCount: Number(unsettledRefundsRow?.count ?? 0),
          unsettledRefundsPaise,
          expectedOpen1110Paise,
          reconciled1110: gl1110PlatformBalancePaise === expectedOpen1110Paise,
          settledNetBankPaise: Number(reconView?.settledNetBankPaise ?? 0),
          settledMdrFeePaise: Number(reconView?.settledMdrFeePaise ?? 0),
          settledFeeGstPaise: Number(reconView?.settledFeeGstPaise ?? 0),
          openExceptionCount: Number(reconView?.openExceptionCount ?? 0),
        },
        interEntity2200Summary: {
          platformPayable2200Paise: Number(platform2200Total?.netPayablePaise ?? 0),
          vendors: clearing2200Res.rows,
        },
        settlements: settlementsRes.rows,
        exceptions: exceptionsRes.rows,
      };
    });
  }

  const d1 = db as D1Database;
  const config = await getRazorpaySettlementConfig(d1);

  const reconView = await d1.prepare(`
    SELECT
      gl_1110_platform_balance_paise AS gl1110PlatformBalancePaise,
      gl_1110_legacy_vendor_balance_paise AS gl1110LegacyVendorBalancePaise,
      settled_net_bank_paise AS settledNetBankPaise,
      settled_mdr_fee_paise AS settledMdrFeePaise,
      settled_fee_gst_paise AS settledFeeGstPaise,
      open_exception_count AS openExceptionCount
    FROM v_razorpay_clearing_reconciliation
  `).first<{
    gl1110PlatformBalancePaise: number;
    gl1110LegacyVendorBalancePaise: number;
    settledNetBankPaise: number;
    settledMdrFeePaise: number;
    settledFeeGstPaise: number;
    openExceptionCount: number;
  }>();

  // Compute unsettled GL captures & unsettled GL processed refunds on Platform 1110
  const unsettledCapturesRow = await d1.prepare(`
    SELECT
      COUNT(*) AS count,
      COALESCE(SUM(o.total_paise), 0) AS totalPaise
    FROM orders o
    JOIN journal_entry_sources jes ON jes.source_table = 'orders' AND jes.source_id = o.id AND jes.posting_event = 'online_payment_capture'
    JOIN journal_entries je ON je.id = jes.journal_entry_id AND je.entity_scope = 'platform' AND je.status IN ('posted', 'reversed')
    WHERE o.payment_method = 'online'
      AND NOT EXISTS (
        SELECT 1
        FROM razorpay_settlement_items rsi
        JOIN razorpay_settlements rs ON rs.id = rsi.settlement_id
        WHERE rsi.entity_type = 'payment'
          AND rsi.order_id = o.id
          AND rsi.recon_status IN ('matched', 'resolved')
          AND rs.status = 'verified_posted'
      )
  `).first<{ count: number; totalPaise: number }>();

  const unsettledRefundsRow = await d1.prepare(`
    SELECT
      COUNT(*) AS count,
      COALESCE(SUM(pr.amount_paise), 0) AS totalPaise
    FROM payment_refunds pr
    JOIN journal_entry_sources jes ON jes.source_table = 'payment_refunds' AND jes.source_id = pr.id AND jes.posting_event = 'provider_refund_processed_platform'
    JOIN journal_entries je ON je.id = jes.journal_entry_id AND je.entity_scope = 'platform' AND je.status IN ('posted', 'reversed')
    WHERE pr.status = 'processed'
      AND NOT EXISTS (
        SELECT 1
        FROM razorpay_settlement_items rsi
        JOIN razorpay_settlements rs ON rs.id = rsi.settlement_id
        WHERE rsi.entity_type = 'refund'
          AND rsi.payment_refund_id = pr.id
          AND rsi.recon_status IN ('matched', 'resolved')
          AND rs.status = 'verified_posted'
      )
  `).first<{ count: number; totalPaise: number }>();

  const varianceAdjustmentsRow = await d1.prepare(`
    SELECT COALESCE(SUM(
      CASE
        WHEN exc.status = 'adjusted_to_4330' THEN ABS(exc.amount_paise)
        WHEN exc.status = 'adjusted_to_5990' THEN -ABS(exc.amount_paise)
        ELSE 0
      END
    ), 0) AS varianceOffsetPaise
    FROM razorpay_settlement_exceptions exc
    JOIN razorpay_settlements rs ON rs.id = exc.settlement_id
    WHERE rs.status <> 'verified_posted' AND rs.status <> 'rejected'
  `).first<{ varianceOffsetPaise: number }>();

  const whereStatus = opts?.status && opts.status !== "all" ? `WHERE status = ?` : "";
  const settlementsQuery = `
    SELECT ${SETTLEMENT_SELECT_COLS}
    FROM razorpay_settlements
    ${whereStatus}
    ORDER BY settlement_date DESC, id DESC
    LIMIT ?
  `;
  const settlementsRes = whereStatus
    ? await d1.prepare(settlementsQuery).bind(opts!.status!, limit).all<RazorpaySettlementRow>()
    : await d1.prepare(settlementsQuery).bind(limit).all<RazorpaySettlementRow>();

  const exceptionsRes = await d1.prepare(`
    SELECT
      exc.id,
      exc.exception_number AS exceptionNumber,
      exc.settlement_id AS settlementId,
      rs.settlement_number AS settlementNumber,
      rs.provider_settlement_id AS providerSettlementId,
      exc.settlement_item_id AS settlementItemId,
      exc.exception_type AS exceptionType,
      exc.amount_paise AS amountPaise,
      exc.status,
      exc.resolution_reason AS resolutionReason,
      exc.resolved_by_profile_id AS resolvedByProfileId,
      exc.resolution_journal_entry_id AS resolutionJournalEntryId,
      exc.created_at AS createdAt,
      exc.resolved_at AS resolvedAt
    FROM razorpay_settlement_exceptions exc
    JOIN razorpay_settlements rs ON rs.id = exc.settlement_id
    ORDER BY CASE WHEN exc.status = 'open_under_investigation' THEN 0 ELSE 1 END, exc.id DESC
    LIMIT 60
  `).all();

  // Read-only Inter-Entity 2200 balance summary by vendor (RZP-OD-06)
  const clearing2200Res = await d1.prepare(`
    SELECT
      v.id AS vendorId,
      v.business_name AS businessName,
      COALESCE(SUM(CASE WHEN je.entity_scope = 'vendor' AND coa.code = '2200' THEN jel.debit_paise - jel.credit_paise ELSE 0 END), 0) AS vendorNet2200ReceivablePaise
    FROM vendors v
    LEFT JOIN journal_entries je ON je.vendor_id = v.id AND je.entity_scope = 'vendor' AND je.status IN ('posted', 'reversed')
    LEFT JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
    LEFT JOIN chart_of_accounts coa ON coa.id = jel.account_id
    GROUP BY v.id, v.business_name
    HAVING vendorNet2200ReceivablePaise <> 0
    ORDER BY v.id ASC
  `).all<{ vendorId: number; businessName: string; vendorNet2200ReceivablePaise: number }>();

  const platform2200Total = await d1.prepare(`
    SELECT COALESCE(SUM(jel.credit_paise - jel.debit_paise), 0) AS netPayablePaise
    FROM journal_entry_lines jel
    JOIN journal_entries je ON je.id = jel.journal_entry_id
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE je.entity_scope = 'platform' AND je.status IN ('posted', 'reversed') AND coa.code = '2200'
  `).first<{ netPayablePaise: number }>();

  const gl1110PlatformBalancePaise = Number(reconView?.gl1110PlatformBalancePaise ?? 0);
  const unsettledCapturesPaise = Number(unsettledCapturesRow?.totalPaise ?? 0);
  const unsettledRefundsPaise = Number(unsettledRefundsRow?.totalPaise ?? 0);
  const pendingVarianceOffsetPaise = Number(varianceAdjustmentsRow?.varianceOffsetPaise ?? 0);
  const expectedOpen1110Paise = unsettledCapturesPaise - unsettledRefundsPaise + pendingVarianceOffsetPaise;

  return {
    config,
    summary: {
      gl1110PlatformBalancePaise,
      gl1110LegacyVendorBalancePaise: Number(reconView?.gl1110LegacyVendorBalancePaise ?? 0),
      unsettledCapturesCount: Number(unsettledCapturesRow?.count ?? 0),
      unsettledCapturesPaise,
      unsettledRefundsCount: Number(unsettledRefundsRow?.count ?? 0),
      unsettledRefundsPaise,
      expectedOpen1110Paise,
      reconciled1110: gl1110PlatformBalancePaise === expectedOpen1110Paise,
      settledNetBankPaise: Number(reconView?.settledNetBankPaise ?? 0),
      settledMdrFeePaise: Number(reconView?.settledMdrFeePaise ?? 0),
      settledFeeGstPaise: Number(reconView?.settledFeeGstPaise ?? 0),
      openExceptionCount: Number(reconView?.openExceptionCount ?? 0),
    },
    interEntity2200Summary: {
      platformPayable2200Paise: Number(platform2200Total?.netPayablePaise ?? 0),
      vendors: clearing2200Res.results ?? [],
    },
    settlements: settlementsRes.results ?? [],
    exceptions: exceptionsRes.results ?? [],
  };
}

export async function getAdminRazorpaySettlementDetail(db: SettlementDb, settlementId: number) {
  if (isPgSettlementDb(db)) {
    return runInOptionalPgReadOnly(db, async (tx) => {
      const settlement = await tx.queryOne<RazorpaySettlementRow>(
        `SELECT ${PG_SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = $1 LIMIT 1`,
        [settlementId],
      );
      if (!settlement) {
        throw new GlDomainError("Razorpay settlement batch not found", 404, "settlement_not_found");
      }

      const itemsRes = await tx.query(
        `
          SELECT
            rsi.id,
            rsi.entity_type AS "entityType",
            rsi.provider_entity_id AS "providerEntityId",
            rsi.provider_order_id AS "providerOrderId",
            rsi.order_id AS "orderId",
            o.order_number AS "orderNumber",
            rsi.payment_refund_id AS "paymentRefundId",
            pr.refund_receipt AS "refundReceipt",
            rsi.vendor_id AS "vendorId",
            v.business_name AS "vendorName",
            rsi.accounting_mode AS "accountingMode",
            rsi.gross_amount_paise AS "grossAmountPaise",
            rsi.fee_paise AS "feePaise",
            rsi.tax_paise AS "taxPaise",
            rsi.net_paise AS "netPaise",
            rsi.recon_status AS "reconStatus",
            rsi.notes,
            rsi.created_at AS "createdAt"
          FROM razorpay_settlement_items rsi
          LEFT JOIN orders o ON o.id = rsi.order_id
          LEFT JOIN payment_refunds pr ON pr.id = rsi.payment_refund_id
          LEFT JOIN vendors v ON v.id = rsi.vendor_id
          WHERE rsi.settlement_id = $1
          ORDER BY rsi.id ASC
        `,
        [settlementId],
      );

      const exceptionsRes = await tx.query(
        `
          SELECT
            id,
            exception_number AS "exceptionNumber",
            settlement_item_id AS "settlementItemId",
            exception_type AS "exceptionType",
            amount_paise AS "amountPaise",
            status,
            resolution_reason AS "resolutionReason",
            resolved_by_profile_id AS "resolvedByProfileId",
            resolution_journal_entry_id AS "resolutionJournalEntryId",
            created_at AS "createdAt",
            resolved_at AS "resolvedAt"
          FROM razorpay_settlement_exceptions
          WHERE settlement_id = $1
          ORDER BY id ASC
        `,
        [settlementId],
      );

      return {
        settlement,
        items: itemsRes.rows,
        exceptions: exceptionsRes.rows,
      };
    });
  }

  const d1 = db as D1Database;
  const settlement = await d1.prepare(`
    SELECT ${SETTLEMENT_SELECT_COLS} FROM razorpay_settlements WHERE id = ? LIMIT 1
  `).bind(settlementId).first<RazorpaySettlementRow>();
  if (!settlement) {
    throw new GlDomainError("Razorpay settlement batch not found", 404, "settlement_not_found");
  }

  const itemsRes = await d1.prepare(`
    SELECT
      rsi.id,
      rsi.entity_type AS entityType,
      rsi.provider_entity_id AS providerEntityId,
      rsi.provider_order_id AS providerOrderId,
      rsi.order_id AS orderId,
      o.order_number AS orderNumber,
      rsi.payment_refund_id AS paymentRefundId,
      pr.refund_receipt AS refundReceipt,
      rsi.vendor_id AS vendorId,
      v.business_name AS vendorName,
      rsi.accounting_mode AS accountingMode,
      rsi.gross_amount_paise AS grossAmountPaise,
      rsi.fee_paise AS feePaise,
      rsi.tax_paise AS taxPaise,
      rsi.net_paise AS netPaise,
      rsi.recon_status AS reconStatus,
      rsi.notes,
      rsi.created_at AS createdAt
    FROM razorpay_settlement_items rsi
    LEFT JOIN orders o ON o.id = rsi.order_id
    LEFT JOIN payment_refunds pr ON pr.id = rsi.payment_refund_id
    LEFT JOIN vendors v ON v.id = rsi.vendor_id
    WHERE rsi.settlement_id = ?
    ORDER BY rsi.id ASC
  `).bind(settlementId).all();

  const exceptionsRes = await d1.prepare(`
    SELECT
      id,
      exception_number AS exceptionNumber,
      settlement_item_id AS settlementItemId,
      exception_type AS exceptionType,
      amount_paise AS amountPaise,
      status,
      resolution_reason AS resolutionReason,
      resolved_by_profile_id AS resolvedByProfileId,
      resolution_journal_entry_id AS resolutionJournalEntryId,
      created_at AS createdAt,
      resolved_at AS resolvedAt
    FROM razorpay_settlement_exceptions
    WHERE settlement_id = ?
    ORDER BY id ASC
  `).bind(settlementId).all();

  return {
    settlement,
    items: itemsRes.results ?? [],
    exceptions: exceptionsRes.results ?? [],
  };
}

/**
 * Helper to append an audit event cleanly inside non-batched contexts if needed.
 */
export { appendAuditEvent };
