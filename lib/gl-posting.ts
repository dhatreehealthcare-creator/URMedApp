import {
  assertPeriodAllowsEntryType,
  resolvePeriodForDate,
} from "./accounting-periods.ts";
import {
  type ChartOfAccountRow,
  isCoaAccountAllowedForScope,
} from "./chart-of-accounts.ts";
import { istDateString, requireIsoDate } from "./date-controls.ts";
import {
  buildRequestFingerprint,
  GlDomainError,
  type GlEntityScope,
  isUniqueConstraintError,
  prepareAccountingAuditStatement,
  resolveGlScope,
} from "./gl-shared.ts";
import { allocateEntityId } from "./sequence.ts";

export type JournalEntryType =
  | "system_posting"
  | "opening_balance"
  | "manual_adjustment"
  | "reversal"
  | "period_close";

export type JournalEntryStatus = "draft" | "posted" | "reversed";
export type PartyType = "" | "customer" | "supplier" | "rider" | "platform";
export type TaxComponent =
  | "none"
  | "cgst_output"
  | "sgst_output"
  | "igst_output"
  | "cgst_input"
  | "sgst_input"
  | "igst_input";

export type JournalLineInput = {
  accountCode?: string;
  accountId?: number;
  debitPaise?: number;
  creditPaise?: number;
  partyType?: PartyType;
  partyId?: number | null;
  taxComponent?: TaxComponent;
  lineMemo?: string;
};

export type JournalSourceReferenceInput = {
  sourceTable: string;
  sourceId: number;
  postingEvent: string;
};

export type GstTaxLedgerEntryInput = {
  direction: "output" | "input";
  taxEvent:
    | "sale_invoice"
    | "credit_note_sale"
    | "purchase_receipt"
    | "debit_note_purchase"
    | "expense_itc"
    | "itc_reversal"
    | "gstr3b_settlement";
  documentNumber: string;
  documentDate: string;
  counterpartyGstin?: string;
  placeOfSupplyStateCode?: string;
  supplyType: "intrastate" | "interstate";
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  itcEligibility?:
    | "not_applicable"
    | "eligible"
    | "provisional"
    | "blocked_17_5"
    | "reversed_rule_42"
    | "reversed_17_5_h"
    | "reversed_rule_37";
};

export type PostJournalEntryInput = {
  db: D1Database;
  entityScope: GlEntityScope;
  vendorId?: number | null;
  entryDate: string;
  entryType: Exclude<JournalEntryType, "reversal">;
  idempotencyKey: string;
  narration: string;
  actorProfileId: number;
  lines: JournalLineInput[];
  source: JournalSourceReferenceInput;
  gstTaxEntries?: GstTaxLedgerEntryInput[];
  requestId?: string;
};

export type JournalEntryHeaderRow = {
  id: number;
  journalNumber: string;
  entityScope: GlEntityScope;
  vendorId: number | null;
  periodId: number;
  periodCode: string;
  periodStatus: string;
  entryDate: string;
  entryType: JournalEntryType;
  idempotencyKey: string;
  requestFingerprint: string;
  narration: string;
  status: JournalEntryStatus;
  totalDebitPaise: number;
  totalCreditPaise: number;
  reversesJournalId: number | null;
  reversedByJournalId: number | null;
  createdByProfileId: number;
  postedByProfileId: number | null;
  postedAt: string | null;
  createdAt: string;
};

export type JournalEntryLineRow = {
  id: number;
  journalEntryId: number;
  lineNumber: number;
  accountId: number;
  accountCode: string;
  accountName: string;
  accountType: string;
  vendorId: number | null;
  entryDate: string;
  debitPaise: number;
  creditPaise: number;
  partyType: PartyType;
  partyId: number | null;
  taxComponent: TaxComponent;
  lineMemo: string;
  createdAt: string;
};

export type JournalEntrySourceRow = {
  id: number;
  journalEntryId: number;
  sourceTable: string;
  sourceId: number;
  postingEvent: string;
  createdAt: string;
};

export type JournalEntryDetail = {
  journalEntry: JournalEntryHeaderRow;
  lines: JournalEntryLineRow[];
  sources: JournalEntrySourceRow[];
  gstTaxEntries: Array<Record<string, unknown>>;
};

export type AccountingAuditLogRow = {
  id: number;
  entityScope: GlEntityScope;
  vendorId: number | null;
  actorProfileId: number;
  action: string;
  targetTable: string;
  targetId: number;
  beforeJson: string;
  afterJson: string;
  reason: string;
  requestId: string;
  createdAt: string;
};

const VALID_POSTING_ENTRY_TYPES = new Set<string>([
  "system_posting",
  "opening_balance",
  "manual_adjustment",
  "period_close",
]);
const VALID_PARTY_TYPES = new Set<PartyType>(["", "customer", "supplier", "rider", "platform"]);
const VALID_TAX_COMPONENTS = new Set<TaxComponent>([
  "none",
  "cgst_output",
  "sgst_output",
  "igst_output",
  "cgst_input",
  "sgst_input",
  "igst_input",
]);
const VALID_SOURCE_TOKEN_RE = /^[a-z0-9_]{2,64}$/;

const JE_HEADER_SELECT = `
  SELECT
    je.id,
    je.journal_number AS journalNumber,
    je.entity_scope AS entityScope,
    je.vendor_id AS vendorId,
    je.period_id AS periodId,
    p.period_code AS periodCode,
    p.status AS periodStatus,
    je.entry_date AS entryDate,
    je.entry_type AS entryType,
    je.idempotency_key AS idempotencyKey,
    je.request_fingerprint AS requestFingerprint,
    je.narration,
    je.status,
    je.total_debit_paise AS totalDebitPaise,
    je.total_credit_paise AS totalCreditPaise,
    je.reverses_journal_id AS reversesJournalId,
    je.reversed_by_journal_id AS reversedByJournalId,
    je.created_by_profile_id AS createdByProfileId,
    je.posted_by_profile_id AS postedByProfileId,
    je.posted_at AS postedAt,
    je.created_at AS createdAt
  FROM journal_entries je
  JOIN accounting_periods p ON p.id = je.period_id
`;

export function formatJournalNumber(entryDate: string, journalId: number) {
  return `JE-${entryDate.replaceAll("-", "").slice(0, 6)}-${String(journalId).padStart(6, "0")}`;
}

type ResolvedJournalLine = {
  lineNumber: number;
  accountId: number;
  accountCode: string;
  debitPaise: number;
  creditPaise: number;
  partyType: PartyType;
  partyId: number | null;
  taxComponent: TaxComponent;
  lineMemo: string;
};

function validateSourceReference(source: JournalSourceReferenceInput | undefined | null): JournalSourceReferenceInput {
  if (!source || typeof source !== "object") {
    throw new GlDomainError("Journal entry requires a valid source reference", 400, "je_missing_source");
  }
  const sourceTable = String(source.sourceTable ?? "").trim();
  const postingEvent = String(source.postingEvent ?? "").trim();
  const sourceId = Number(source.sourceId);
  if (!VALID_SOURCE_TOKEN_RE.test(sourceTable)) {
    throw new GlDomainError("Journal sourceTable must be 2–64 lowercase identifier characters", 400, "je_invalid_source");
  }
  if (!Number.isInteger(sourceId) || sourceId < 1) {
    throw new GlDomainError("Journal sourceId must be a positive integer", 400, "je_invalid_source");
  }
  if (!VALID_SOURCE_TOKEN_RE.test(postingEvent)) {
    throw new GlDomainError("Journal postingEvent must be 2–64 lowercase identifier characters", 400, "je_invalid_source");
  }
  return { sourceTable, sourceId, postingEvent };
}

async function resolveAndValidateLines(
  db: D1Database,
  entityScope: GlEntityScope,
  rawLines: JournalLineInput[],
): Promise<{ lines: ResolvedJournalLine[]; totalDebitPaise: number; totalCreditPaise: number }> {
  if (!Array.isArray(rawLines) || rawLines.length < 2) {
    throw new GlDomainError("A balanced journal entry requires at least two lines", 400, "je_insufficient_lines");
  }

  const requestedCodes = new Set<string>();
  const requestedIds = new Set<number>();
  for (const line of rawLines) {
    if (line.accountCode) requestedCodes.add(String(line.accountCode).trim());
    if (line.accountId !== undefined) requestedIds.add(Number(line.accountId));
  }

  const allAccounts = await db.prepare(`
    SELECT
      id, code, parent_id AS parentId, name, account_type AS accountType,
      sub_type AS subType, normal_balance AS normalBalance, entity_scope AS entityScope,
      is_group AS isGroup, control_subledger AS controlSubledger,
      active, system_locked AS systemLocked, created_at AS createdAt
    FROM chart_of_accounts
  `).all<ChartOfAccountRow>();

  const byCode = new Map<string, ChartOfAccountRow>();
  const byId = new Map<number, ChartOfAccountRow>();
  for (const row of allAccounts.results ?? []) {
    byCode.set(row.code, row);
    byId.set(row.id, row);
  }

  const resolved: ResolvedJournalLine[] = [];
  let totalDebitPaise = 0;
  let totalCreditPaise = 0;

  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index];
    if (!raw || typeof raw !== "object") {
      throw new GlDomainError(`Journal line #${index + 1} is malformed`, 400, "je_invalid_line");
    }

    let account: ChartOfAccountRow | undefined;
    if (raw.accountId !== undefined) {
      const idNum = Number(raw.accountId);
      if (!Number.isInteger(idNum) || idNum < 1) {
        throw new GlDomainError(`Journal line #${index + 1} accountId is invalid`, 400, "je_invalid_account");
      }
      account = byId.get(idNum);
    } else if (raw.accountCode) {
      account = byCode.get(String(raw.accountCode).trim());
    } else {
      throw new GlDomainError(`Journal line #${index + 1} must specify accountCode or accountId`, 400, "je_missing_account");
    }

    if (!account) {
      throw new GlDomainError(
        `Chart of Accounts entry for line #${index + 1} (${raw.accountCode ?? raw.accountId}) was not found`,
        404,
        "coa_not_found",
      );
    }
    if (account.isGroup === 1) {
      throw new GlDomainError(
        `Group header account '${account.code} - ${account.name}' cannot receive direct postings`,
        409,
        "coa_group_account_forbidden",
      );
    }
    if (account.active !== 1) {
      throw new GlDomainError(
        `Inactive account '${account.code} - ${account.name}' cannot receive postings`,
        409,
        "coa_account_inactive",
      );
    }
    if (!isCoaAccountAllowedForScope(account.entityScope, entityScope)) {
      throw new GlDomainError(
        `Account '${account.code}' (scope '${account.entityScope}') is not valid for '${entityScope}' journals`,
        409,
        "coa_scope_mismatch",
      );
    }

    const debitPaise = raw.debitPaise === undefined ? 0 : Number(raw.debitPaise);
    const creditPaise = raw.creditPaise === undefined ? 0 : Number(raw.creditPaise);
    if (!Number.isInteger(debitPaise) || debitPaise < 0 || !Number.isInteger(creditPaise) || creditPaise < 0) {
      throw new GlDomainError(`Journal line #${index + 1} amounts must be non-negative integer paise`, 400, "je_invalid_amount");
    }
    if ((debitPaise > 0 && creditPaise > 0) || (debitPaise === 0 && creditPaise === 0)) {
      throw new GlDomainError(
        `Journal line #${index + 1} must be strictly positive on exactly one side (debit OR credit)`,
        400,
        "je_invalid_line_sides",
      );
    }

    const partyType = String(raw.partyType ?? "") as PartyType;
    if (!VALID_PARTY_TYPES.has(partyType)) {
      throw new GlDomainError(`Journal line #${index + 1} partyType is invalid`, 400, "je_invalid_party_type");
    }
    let partyId: number | null = null;
    if (raw.partyId !== undefined && raw.partyId !== null) {
      const parsedPartyId = Number(raw.partyId);
      if (!Number.isInteger(parsedPartyId) || parsedPartyId < 1) {
        throw new GlDomainError(`Journal line #${index + 1} partyId must be a positive integer`, 400, "je_invalid_party_id");
      }
      partyId = parsedPartyId;
    }

    if (account.controlSubledger === "customer_ar" && (partyType !== "customer" || partyId === null)) {
      throw new GlDomainError(
        `Control account '${account.code}' requires partyType='customer' and a valid customer partyId`,
        400,
        "je_control_party_required",
      );
    }
    if (account.controlSubledger === "supplier_ap" && (partyType !== "supplier" || partyId === null)) {
      throw new GlDomainError(
        `Control account '${account.code}' requires partyType='supplier' and a valid supplier partyId`,
        400,
        "je_control_party_required",
      );
    }
    if (account.controlSubledger === "cod_rider" && (partyType !== "rider" || partyId === null)) {
      throw new GlDomainError(
        `Control account '${account.code}' requires partyType='rider' and a valid delivery agent partyId`,
        400,
        "je_control_party_required",
      );
    }

    const taxComponent = String(raw.taxComponent ?? "none") as TaxComponent;
    if (!VALID_TAX_COMPONENTS.has(taxComponent)) {
      throw new GlDomainError(`Journal line #${index + 1} taxComponent is invalid`, 400, "je_invalid_tax_component");
    }

    const lineMemo = String(raw.lineMemo ?? "").trim().slice(0, 240);
    totalDebitPaise += debitPaise;
    totalCreditPaise += creditPaise;
    resolved.push({
      lineNumber: index + 1,
      accountId: account.id,
      accountCode: account.code,
      debitPaise,
      creditPaise,
      partyType,
      partyId,
      taxComponent,
      lineMemo,
    });
  }

  if (totalDebitPaise <= 0 || totalCreditPaise <= 0) {
    throw new GlDomainError("Journal entry total must be strictly positive", 400, "je_zero_total");
  }
  if (totalDebitPaise !== totalCreditPaise) {
    throw new GlDomainError(
      `Journal entry is unbalanced: debit ${totalDebitPaise} paise != credit ${totalCreditPaise} paise`,
      400,
      "je_unbalanced",
    );
  }

  return { lines: resolved, totalDebitPaise, totalCreditPaise };
}

function validateGstTaxEntries(entries: GstTaxLedgerEntryInput[] | undefined): GstTaxLedgerEntryInput[] {
  if (!entries || entries.length === 0) return [];
  return entries.map((entry, idx) => {
    if (!["output", "input"].includes(entry.direction)) {
      throw new GlDomainError(`GST tax entry #${idx + 1} direction is invalid`, 400, "je_invalid_gst_entry");
    }
    if (!["intrastate", "interstate"].includes(entry.supplyType)) {
      throw new GlDomainError(`GST tax entry #${idx + 1} supplyType is invalid`, 400, "je_invalid_gst_entry");
    }
    const documentNumber = String(entry.documentNumber ?? "").trim();
    if (!documentNumber) {
      throw new GlDomainError(`GST tax entry #${idx + 1} documentNumber is required`, 400, "je_invalid_gst_entry");
    }
    const documentDate = requireIsoDate(entry.documentDate, `GST documentDate #${idx + 1}`)!;
    for (const [label, amount] of [
      ["taxablePaise", entry.taxablePaise],
      ["cgstPaise", entry.cgstPaise],
      ["sgstPaise", entry.sgstPaise],
      ["igstPaise", entry.igstPaise],
    ] as const) {
      if (!Number.isInteger(amount) || amount < 0) {
        throw new GlDomainError(`GST tax entry #${idx + 1} ${label} must be a non-negative integer`, 400, "je_invalid_gst_entry");
      }
    }
    return {
      ...entry,
      documentNumber,
      documentDate,
      counterpartyGstin: String(entry.counterpartyGstin ?? "").trim().toUpperCase(),
      placeOfSupplyStateCode: String(entry.placeOfSupplyStateCode ?? "").trim(),
      itcEligibility: entry.itcEligibility ?? "not_applicable",
    };
  });
}

export function mapPostingDbError(error: unknown): never {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  if (/accounting_period_closed/i.test(msg)) {
    throw new GlDomainError("Accounting period is closed", 409, "accounting_period_closed");
  }
  if (/accounting_period_soft_closed/i.test(msg)) {
    throw new GlDomainError("Accounting period is soft-closed for system postings", 409, "accounting_period_soft_closed");
  }
  if (/journal_entry_line_invalid|coa_group_or_inactive|coa_scope_mismatch|control_party_required/i.test(msg)) {
    throw new GlDomainError("One or more journal lines violate Chart of Accounts or control-party rules", 409, "je_line_constraint_failed");
  }
  if (/journal_entry_post_invalid|journal_entry_draft_invalid/i.test(msg)) {
    throw new GlDomainError("Journal entry failed database posting balance or period checks", 409, "je_post_constraint_failed");
  }
  if (/journal_entry_immutable/i.test(msg)) {
    throw new GlDomainError("Posted or reversed journal entries are immutable", 409, "journal_entry_immutable");
  }
  if (/gst_tax_ledger_/i.test(msg)) {
    throw new GlDomainError("GST tax ledger entry violates posting integrity rules", 409, "gst_tax_ledger_invalid");
  }
  if (/cutover_config_locked/i.test(msg)) {
    throw new GlDomainError("GL cutover configuration is locked once postings exist", 409, "cutover_config_locked");
  }
  if (/cutover_admin_required/i.test(msg)) {
    throw new GlDomainError("Only an active company owner/admin may configure GL cutover", 403, "cutover_admin_required");
  }
  if (/cod_self_verification_forbidden/i.test(msg)) {
    throw new GlDomainError("Deposit submitter cannot verify their own remittance", 403, "cod_self_verification_forbidden");
  }
  if (/cod_excess_verification_blocked/i.test(msg)) {
    throw new GlDomainError("Verified deposit amount cannot exceed allocated COD batch total (COD-OD-05 Option B)", 409, "cod_excess_verification_blocked");
  }
  if (/cod_admin_required/i.test(msg)) {
    throw new GlDomainError("Only an active administrator may verify or resolve COD remittances", 403, "cod_admin_required");
  }
  if (/cod_deposit_verifications\.idempotency_key/i.test(msg)) {
    throw new GlDomainError("This verification idempotency key was already used for another remittance", 409, "idempotency_conflict");
  }
  if (/cod_over_allocation|cod_remittance_already_finalized|cod_remittance_finalized|cod_collection_invalid|cod_collection_immutable|cod_verification_invalid|cod_discrepancy_invalid|cod_discrepancy_over_resolved|cod_discrepancy_resolution_invalid/i.test(msg)) {
    throw new GlDomainError("COD custody or remittance state changed concurrently; refresh and retry", 409, "cod_state_conflict");
  }
  throw error;
}

export async function getJournalEntryDetail(
  db: D1Database,
  input: { journalEntryId: number; entityScope?: GlEntityScope; vendorId?: number | null },
): Promise<JournalEntryDetail | null> {
  if (!Number.isInteger(input.journalEntryId) || input.journalEntryId < 1) return null;
  let header: JournalEntryHeaderRow | null = null;
  if (input.entityScope) {
    const scope = resolveGlScope(input.entityScope, input.vendorId);
    header = await db.prepare(`
      ${JE_HEADER_SELECT}
      WHERE je.id = ? AND je.entity_scope = ? AND je.vendor_id IS ?
    `).bind(input.journalEntryId, scope.entityScope, scope.vendorId).first<JournalEntryHeaderRow>();
  } else {
    header = await db.prepare(`${JE_HEADER_SELECT} WHERE je.id = ?`).bind(input.journalEntryId).first<JournalEntryHeaderRow>();
  }
  if (!header) return null;

  const [lines, sources, gstTax] = await Promise.all([
    db.prepare(`
      SELECT
        l.id,
        l.journal_entry_id AS journalEntryId,
        l.line_number AS lineNumber,
        l.account_id AS accountId,
        coa.code AS accountCode,
        coa.name AS accountName,
        coa.account_type AS accountType,
        l.vendor_id AS vendorId,
        l.entry_date AS entryDate,
        l.debit_paise AS debitPaise,
        l.credit_paise AS creditPaise,
        l.party_type AS partyType,
        l.party_id AS partyId,
        l.tax_component AS taxComponent,
        l.line_memo AS lineMemo,
        l.created_at AS createdAt
      FROM journal_entry_lines l
      JOIN chart_of_accounts coa ON coa.id = l.account_id
      WHERE l.journal_entry_id = ?
      ORDER BY l.line_number ASC
    `).bind(header.id).all<JournalEntryLineRow>(),
    db.prepare(`
      SELECT id, journal_entry_id AS journalEntryId, source_table AS sourceTable,
        source_id AS sourceId, posting_event AS postingEvent, created_at AS createdAt
      FROM journal_entry_sources
      WHERE journal_entry_id = ?
      ORDER BY id ASC
    `).bind(header.id).all<JournalEntrySourceRow>(),
    db.prepare(`
      SELECT id, journal_entry_id AS journalEntryId, vendor_id AS vendorId, direction,
        tax_event AS taxEvent, document_number AS documentNumber, document_date AS documentDate,
        counterparty_gstin AS counterpartyGstin, place_of_supply_state_code AS placeOfSupplyStateCode,
        supply_type AS supplyType, taxable_paise AS taxablePaise, cgst_paise AS cgstPaise,
        sgst_paise AS sgstPaise, igst_paise AS igstPaise, itc_eligibility AS itcEligibility,
        created_at AS createdAt
      FROM gst_tax_ledger
      WHERE journal_entry_id = ?
      ORDER BY id ASC
    `).bind(header.id).all<Record<string, unknown>>(),
  ]);

  return {
    journalEntry: header,
    lines: lines.results ?? [],
    sources: sources.results ?? [],
    gstTaxEntries: gstTax.results ?? [],
  };
}

async function findExistingByIdempotency(
  db: D1Database,
  scope: { entityScope: GlEntityScope; vendorId: number | null },
  idempotencyKey: string,
): Promise<{ id: number; requestFingerprint: string; status: JournalEntryStatus } | null> {
  return await db.prepare(`
    SELECT id, request_fingerprint AS requestFingerprint, status
    FROM journal_entries
    WHERE entity_scope = ? AND vendor_id IS ? AND idempotency_key = ?
    LIMIT 1
  `).bind(scope.entityScope, scope.vendorId, idempotencyKey).first<{
    id: number;
    requestFingerprint: string;
    status: JournalEntryStatus;
  }>();
}

/**
 * Creates a validated draft journal entry (header + lines + source link) without yet flipping status to 'posted'.
 */
export async function createDraftJournalEntry(input: PostJournalEntryInput): Promise<JournalEntryDetail> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  const entryDate = requireIsoDate(input.entryDate, "Journal entryDate")!;
  const narration = String(input.narration ?? "").trim();
  if (narration.length < 3 || narration.length > 400) {
    throw new GlDomainError("Journal narration must be 3–400 characters", 400, "je_invalid_narration");
  }
  const idempotencyKey = String(input.idempotencyKey ?? "").trim();
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw new GlDomainError("Journal idempotencyKey must be 8–128 characters", 400, "je_invalid_idempotency_key");
  }
  if (!VALID_POSTING_ENTRY_TYPES.has(input.entryType)) {
    throw new GlDomainError("Journal entryType is invalid", 400, "je_invalid_entry_type");
  }

  const source = validateSourceReference(input.source);
  const { lines } = await resolveAndValidateLines(input.db, scope.entityScope, input.lines);
  const gstEntries = validateGstTaxEntries(input.gstTaxEntries);

  const period = await resolvePeriodForDate(input.db, {
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
    entryDate,
  });
  assertPeriodAllowsEntryType(period, input.entryType, entryDate);

  const fingerprint = await buildRequestFingerprint({
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
    periodId: period.id,
    entryDate,
    entryType: input.entryType,
    narration,
    source,
    lines: lines.map((l) => ({
      accountId: l.accountId,
      debitPaise: l.debitPaise,
      creditPaise: l.creditPaise,
      partyType: l.partyType,
      partyId: l.partyId,
      taxComponent: l.taxComponent,
      lineMemo: l.lineMemo,
    })),
    gstTaxEntries: gstEntries,
  });

  const existingIdemp = await findExistingByIdempotency(input.db, scope, idempotencyKey);
  if (existingIdemp) {
    if (existingIdemp.requestFingerprint === fingerprint) {
      const detail = await getJournalEntryDetail(input.db, {
        journalEntryId: existingIdemp.id,
        entityScope: scope.entityScope,
        vendorId: scope.vendorId,
      });
      if (detail) return detail;
    }
    throw new GlDomainError("Idempotency key already used with a different journal payload", 409, "idempotency_conflict");
  }

  const existingSource = await input.db.prepare(`
    SELECT journal_entry_id AS journalEntryId
    FROM journal_entry_sources
    WHERE source_table = ? AND source_id = ? AND posting_event = ?
    LIMIT 1
  `).bind(source.sourceTable, source.sourceId, source.postingEvent).first<{ journalEntryId: number }>();
  if (existingSource) {
    throw new GlDomainError(
      `Source (${source.sourceTable}#${source.sourceId}, ${source.postingEvent}) already links to journal #${existingSource.journalEntryId}`,
      409,
      "duplicate_source_posting",
    );
  }

  const journalId = await allocateEntityId(input.db, "journal_entries");
  const journalNumber = formatJournalNumber(entryDate, journalId);

  const statements: D1PreparedStatement[] = [
    input.db.prepare(`
      INSERT INTO journal_entries (
        id, journal_number, entity_scope, vendor_id, period_id, entry_date, entry_type,
        idempotency_key, request_fingerprint, narration, status,
        total_debit_paise, total_credit_paise, created_by_profile_id
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 0, 0, ?)
    `).bind(
      journalId,
      journalNumber,
      scope.entityScope,
      scope.vendorId,
      period.id,
      entryDate,
      input.entryType,
      idempotencyKey,
      fingerprint,
      narration,
      input.actorProfileId,
    ),
    ...lines.map((line) =>
      input.db.prepare(`
        INSERT INTO journal_entry_lines (
          journal_entry_id, line_number, account_id, vendor_id, entry_date,
          debit_paise, credit_paise, party_type, party_id, tax_component, line_memo
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        journalId,
        line.lineNumber,
        line.accountId,
        scope.vendorId,
        entryDate,
        line.debitPaise,
        line.creditPaise,
        line.partyType,
        line.partyId,
        line.taxComponent,
        line.lineMemo,
      ),
    ),
    input.db.prepare(`
      INSERT INTO journal_entry_sources (journal_entry_id, source_table, source_id, posting_event)
      VALUES (?, ?, ?, ?)
    `).bind(journalId, source.sourceTable, source.sourceId, source.postingEvent),
    ...gstEntries.map((gst) =>
      input.db.prepare(`
        INSERT INTO gst_tax_ledger (
          journal_entry_id, vendor_id, direction, tax_event, document_number, document_date,
          counterparty_gstin, place_of_supply_state_code, supply_type,
          taxable_paise, cgst_paise, sgst_paise, igst_paise, itc_eligibility
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        journalId,
        scope.vendorId,
        gst.direction,
        gst.taxEvent,
        gst.documentNumber,
        gst.documentDate,
        gst.counterpartyGstin ?? "",
        gst.placeOfSupplyStateCode ?? "",
        gst.supplyType,
        gst.taxablePaise,
        gst.cgstPaise,
        gst.sgstPaise,
        gst.igstPaise,
        gst.itcEligibility ?? "not_applicable",
      ),
    ),
  ];

  try {
    await input.db.batch(statements);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new GlDomainError("Draft journal collided with an existing idempotency key or source link", 409, "idempotency_conflict");
    }
    mapPostingDbError(error);
  }

  const created = await getJournalEntryDetail(input.db, {
    journalEntryId: journalId,
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
  });
  if (!created) throw new GlDomainError("Draft journal entry could not be loaded", 500, "je_load_failed");
  return created;
}

/**
 * Validates all structural, period, CoA, control-party, source, and balance invariants
 * on an existing draft journal entry before posting.
 */
export async function validateDraftJournalEntry(
  db: D1Database,
  input: { journalEntryId: number; entityScope: GlEntityScope; vendorId?: number | null },
): Promise<{
  detail: JournalEntryDetail;
  totalDebitPaise: number;
  totalCreditPaise: number;
}> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  const detail = await getJournalEntryDetail(db, {
    journalEntryId: input.journalEntryId,
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
  });
  if (!detail) {
    throw new GlDomainError("Journal entry was not found", 404, "je_not_found");
  }
  if (detail.journalEntry.status !== "draft") {
    throw new GlDomainError(
      `Journal entry ${detail.journalEntry.journalNumber} is already ${detail.journalEntry.status}`,
      409,
      "je_not_draft",
    );
  }
  if (detail.sources.length < 1) {
    throw new GlDomainError("Draft journal entry has no linked source reference", 400, "je_missing_source");
  }
  const period = await resolvePeriodForDate(db, {
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
    entryDate: detail.journalEntry.entryDate,
  });
  assertPeriodAllowsEntryType(period, detail.journalEntry.entryType, detail.journalEntry.entryDate);

  const { totalDebitPaise, totalCreditPaise } = await resolveAndValidateLines(
    db,
    scope.entityScope,
    detail.lines.map((l) => ({
      accountId: l.accountId,
      debitPaise: l.debitPaise,
      creditPaise: l.creditPaise,
      partyType: l.partyType,
      partyId: l.partyId,
      taxComponent: l.taxComponent,
      lineMemo: l.lineMemo,
    })),
  );

  return { detail, totalDebitPaise, totalCreditPaise };
}

/**
 * Commits an existing draft journal entry to 'posted' and appends an immutable audit log record.
 */
export async function commitDraftJournalEntry(input: {
  db: D1Database;
  journalEntryId: number;
  entityScope: GlEntityScope;
  vendorId?: number | null;
  actorProfileId: number;
  requestId?: string;
}): Promise<JournalEntryDetail> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  const { detail, totalDebitPaise, totalCreditPaise } = await validateDraftJournalEntry(input.db, {
    journalEntryId: input.journalEntryId,
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
  });
  const postedAt = new Date().toISOString();

  try {
    await input.db.batch([
      input.db.prepare(`
        UPDATE journal_entries
        SET status = 'posted',
            total_debit_paise = ?,
            total_credit_paise = ?,
            posted_by_profile_id = ?,
            posted_at = ?
        WHERE id = ? AND status = 'draft'
      `).bind(totalDebitPaise, totalCreditPaise, input.actorProfileId, postedAt, detail.journalEntry.id),
      prepareAccountingAuditStatement(input.db, {
        entityScope: scope.entityScope,
        vendorId: scope.vendorId,
        actorProfileId: input.actorProfileId,
        action: "journal.posted",
        targetTable: "journal_entries",
        targetId: detail.journalEntry.id,
        before: { status: "draft" },
        after: {
          status: "posted",
          journalNumber: detail.journalEntry.journalNumber,
          entryType: detail.journalEntry.entryType,
          entryDate: detail.journalEntry.entryDate,
          totalDebitPaise,
          totalCreditPaise,
        },
        reason: detail.journalEntry.narration,
        requestId: input.requestId,
      }),
    ]);
  } catch (error) {
    mapPostingDbError(error);
  }

  const posted = await getJournalEntryDetail(input.db, {
    journalEntryId: detail.journalEntry.id,
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
  });
  if (!posted || posted.journalEntry.status !== "posted") {
    throw new GlDomainError("Draft journal entry could not be committed cleanly", 409, "je_post_conflict");
  }
  return posted;
}

export type PreparedBalancedJournalPosting =
  | {
      replayed: true;
      detail: JournalEntryDetail;
    }
  | {
      replayed: false;
      journalId: number;
      journalNumber: string;
      entryDate: string;
      totalDebitPaise: number;
      totalCreditPaise: number;
      scope: { entityScope: GlEntityScope; vendorId: number | null };
      idempotencyKey: string;
      fingerprint: string;
      statements: D1PreparedStatement[];
    };

/**
 * Validates all journal inputs, COA rules, period rules, idempotency & source locks, and returns
 * the exact ordered D1 statements (`draft -> lines -> sources -> gst_tax_ledger -> posted -> audit`)
 * so callers (including operational services) can commit them inside a single atomic `db.batch()`.
 */
export async function prepareBalancedJournalPosting(
  input: PostJournalEntryInput,
): Promise<PreparedBalancedJournalPosting> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  const entryDate = requireIsoDate(input.entryDate, "Journal entryDate")!;
  const narration = String(input.narration ?? "").trim();
  if (narration.length < 3 || narration.length > 400) {
    throw new GlDomainError("Journal narration must be 3–400 characters", 400, "je_invalid_narration");
  }
  const idempotencyKey = String(input.idempotencyKey ?? "").trim();
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw new GlDomainError("Journal idempotencyKey must be 8–128 characters", 400, "je_invalid_idempotency_key");
  }
  if (!VALID_POSTING_ENTRY_TYPES.has(input.entryType)) {
    throw new GlDomainError("Journal entryType is invalid", 400, "je_invalid_entry_type");
  }

  const source = validateSourceReference(input.source);
  const { lines, totalDebitPaise, totalCreditPaise } = await resolveAndValidateLines(
    input.db,
    scope.entityScope,
    input.lines,
  );
  const gstEntries = validateGstTaxEntries(input.gstTaxEntries);

  const period = await resolvePeriodForDate(input.db, {
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
    entryDate,
  });
  assertPeriodAllowsEntryType(period, input.entryType, entryDate);

  const fingerprint = await buildRequestFingerprint({
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
    periodId: period.id,
    entryDate,
    entryType: input.entryType,
    narration,
    source,
    lines: lines.map((l) => ({
      accountId: l.accountId,
      debitPaise: l.debitPaise,
      creditPaise: l.creditPaise,
      partyType: l.partyType,
      partyId: l.partyId,
      taxComponent: l.taxComponent,
      lineMemo: l.lineMemo,
    })),
    gstTaxEntries: gstEntries,
  });

  const existingByKey = await findExistingByIdempotency(input.db, scope, idempotencyKey);
  if (existingByKey) {
    if (existingByKey.requestFingerprint === fingerprint && existingByKey.status !== "draft") {
      const existingDetail = await getJournalEntryDetail(input.db, {
        journalEntryId: existingByKey.id,
        entityScope: scope.entityScope,
        vendorId: scope.vendorId,
      });
      if (existingDetail) {
        return { replayed: true, detail: existingDetail };
      }
    }
    throw new GlDomainError("Idempotency key already used with a different journal payload", 409, "idempotency_conflict");
  }

  const existingSource = await input.db.prepare(`
    SELECT journal_entry_id AS journalEntryId
    FROM journal_entry_sources
    WHERE source_table = ? AND source_id = ? AND posting_event = ?
    LIMIT 1
  `).bind(source.sourceTable, source.sourceId, source.postingEvent).first<{ journalEntryId: number }>();
  if (existingSource) {
    throw new GlDomainError(
      `Source (${source.sourceTable}#${source.sourceId}, ${source.postingEvent}) already posted under journal #${existingSource.journalEntryId}`,
      409,
      "duplicate_source_posting",
    );
  }

  const journalId = await allocateEntityId(input.db, "journal_entries");
  const journalNumber = formatJournalNumber(entryDate, journalId);
  const postedAt = new Date().toISOString();

  const statements: D1PreparedStatement[] = [
    input.db.prepare(`
      INSERT INTO journal_entries (
        id, journal_number, entity_scope, vendor_id, period_id, entry_date, entry_type,
        idempotency_key, request_fingerprint, narration, status,
        total_debit_paise, total_credit_paise, created_by_profile_id
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 0, 0, ?)
    `).bind(
      journalId,
      journalNumber,
      scope.entityScope,
      scope.vendorId,
      period.id,
      entryDate,
      input.entryType,
      idempotencyKey,
      fingerprint,
      narration,
      input.actorProfileId,
    ),
    ...lines.map((line) =>
      input.db.prepare(`
        INSERT INTO journal_entry_lines (
          journal_entry_id, line_number, account_id, vendor_id, entry_date,
          debit_paise, credit_paise, party_type, party_id, tax_component, line_memo
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        journalId,
        line.lineNumber,
        line.accountId,
        scope.vendorId,
        entryDate,
        line.debitPaise,
        line.creditPaise,
        line.partyType,
        line.partyId,
        line.taxComponent,
        line.lineMemo,
      ),
    ),
    input.db.prepare(`
      INSERT INTO journal_entry_sources (journal_entry_id, source_table, source_id, posting_event)
      VALUES (?, ?, ?, ?)
    `).bind(journalId, source.sourceTable, source.sourceId, source.postingEvent),
    ...gstEntries.map((gst) =>
      input.db.prepare(`
        INSERT INTO gst_tax_ledger (
          journal_entry_id, vendor_id, direction, tax_event, document_number, document_date,
          counterparty_gstin, place_of_supply_state_code, supply_type,
          taxable_paise, cgst_paise, sgst_paise, igst_paise, itc_eligibility
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        journalId,
        scope.vendorId,
        gst.direction,
        gst.taxEvent,
        gst.documentNumber,
        gst.documentDate,
        gst.counterpartyGstin ?? "",
        gst.placeOfSupplyStateCode ?? "",
        gst.supplyType,
        gst.taxablePaise,
        gst.cgstPaise,
        gst.sgstPaise,
        gst.igstPaise,
        gst.itcEligibility ?? "not_applicable",
      ),
    ),
    input.db.prepare(`
      UPDATE journal_entries
      SET status = 'posted',
          total_debit_paise = ?,
          total_credit_paise = ?,
          posted_by_profile_id = ?,
          posted_at = ?
      WHERE id = ? AND status = 'draft'
    `).bind(totalDebitPaise, totalCreditPaise, input.actorProfileId, postedAt, journalId),
    prepareAccountingAuditStatement(input.db, {
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      actorProfileId: input.actorProfileId,
      action: "journal.posted",
      targetTable: "journal_entries",
      targetId: journalId,
      before: { status: "draft" },
      after: {
        status: "posted",
        journalNumber,
        entryType: input.entryType,
        entryDate,
        totalDebitPaise,
        totalCreditPaise,
        source,
      },
      reason: narration,
      requestId: input.requestId,
    }),
  ];

  return {
    replayed: false,
    journalId,
    journalNumber,
    entryDate,
    totalDebitPaise,
    totalCreditPaise,
    scope,
    idempotencyKey,
    fingerprint,
    statements,
  };
}

/**
 * Central GL Posting Service entry point: atomically validates and posts a balanced journal entry
 * (`draft -> lines -> sources -> gst_tax_ledger -> posted -> audit`) inside a single D1 `db.batch()`.
 * Guarantees idempotency on `(entityScope, vendorId, idempotencyKey)` and rejects conflicting duplicates.
 */
export async function postBalancedJournalEntry(
  input: PostJournalEntryInput,
): Promise<JournalEntryDetail & { replayed: boolean }> {
  const prepared = await prepareBalancedJournalPosting(input);
  if (prepared.replayed) {
    return { ...prepared.detail, replayed: true };
  }

  try {
    await input.db.batch(prepared.statements);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const winner = await findExistingByIdempotency(input.db, prepared.scope, prepared.idempotencyKey);
      if (winner && winner.requestFingerprint === prepared.fingerprint && winner.status !== "draft") {
        const replay = await getJournalEntryDetail(input.db, {
          journalEntryId: winner.id,
          entityScope: prepared.scope.entityScope,
          vendorId: prepared.scope.vendorId,
        });
        if (replay) return { ...replay, replayed: true };
      }
      throw new GlDomainError(
        "Concurrent or conflicting journal posting rejected by uniqueness constraint",
        409,
        "idempotency_conflict",
      );
    }
    mapPostingDbError(error);
  }

  const created = await getJournalEntryDetail(input.db, {
    journalEntryId: prepared.journalId,
    entityScope: prepared.scope.entityScope,
    vendorId: prepared.scope.vendorId,
  });
  if (!created) throw new GlDomainError("Posted journal entry could not be loaded", 500, "je_load_failed");
  return { ...created, replayed: false };
}

/**
 * Creates an opposite-sided reversal journal entry, posts it in an active open/soft_closed period,
 * links `reverses_journal_id` <-> `reversed_by_journal_id`, and flips target status -> 'reversed' atomically.
 */
export async function reverseJournalEntry(input: {
  db: D1Database;
  journalEntryId: number;
  entityScope: GlEntityScope;
  vendorId?: number | null;
  reversalDate?: string;
  reason: string;
  idempotencyKey: string;
  actorProfileId: number;
  requestId?: string;
}): Promise<{
  reversal: JournalEntryDetail;
  reversedJournal: JournalEntryHeaderRow;
  replayed: boolean;
}> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  if (!Number.isInteger(input.journalEntryId) || input.journalEntryId < 1) {
    throw new GlDomainError("Target journalEntryId is invalid", 400, "je_invalid_id");
  }
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 5 || reason.length > 400) {
    throw new GlDomainError("Reversal reason must be 5–400 characters", 400, "je_reversal_reason_required");
  }
  const idempotencyKey = String(input.idempotencyKey ?? "").trim();
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw new GlDomainError("Reversal idempotencyKey must be 8–128 characters", 400, "je_invalid_idempotency_key");
  }
  const reversalDate = requireIsoDate(input.reversalDate ?? istDateString(), "Journal reversalDate")!;

  const fingerprint = await buildRequestFingerprint({
    action: "reverse_journal_entry",
    journalEntryId: input.journalEntryId,
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
    reversalDate,
    reason,
  });

  const existingIdemp = await findExistingByIdempotency(input.db, scope, idempotencyKey);
  if (existingIdemp) {
    if (existingIdemp.requestFingerprint === fingerprint && existingIdemp.status !== "draft") {
      const [revDetail, origDetail] = await Promise.all([
        getJournalEntryDetail(input.db, {
          journalEntryId: existingIdemp.id,
          entityScope: scope.entityScope,
          vendorId: scope.vendorId,
        }),
        getJournalEntryDetail(input.db, {
          journalEntryId: input.journalEntryId,
          entityScope: scope.entityScope,
          vendorId: scope.vendorId,
        }),
      ]);
      if (revDetail && origDetail) {
        return { reversal: revDetail, reversedJournal: origDetail.journalEntry, replayed: true };
      }
    }
    throw new GlDomainError("Idempotency key already used with a different reversal payload", 409, "idempotency_conflict");
  }

  const target = await getJournalEntryDetail(input.db, {
    journalEntryId: input.journalEntryId,
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
  });
  if (!target) {
    throw new GlDomainError("Target journal entry was not found", 404, "je_not_found");
  }
  if (target.journalEntry.status === "reversed" || target.journalEntry.reversedByJournalId !== null) {
    throw new GlDomainError(
      `Journal entry ${target.journalEntry.journalNumber} has already been reversed`,
      409,
      "je_already_reversed",
    );
  }
  if (target.journalEntry.status !== "posted") {
    throw new GlDomainError("Only posted journal entries can be reversed", 409, "je_not_posted");
  }
  if (target.journalEntry.entryType === "reversal") {
    throw new GlDomainError("A reversal journal entry cannot itself be reversed", 409, "je_cannot_reverse_reversal");
  }
  if (target.lines.length < 2) {
    throw new GlDomainError("Target journal entry has invalid line structure", 409, "je_invalid_target");
  }

  const period = await resolvePeriodForDate(input.db, {
    entityScope: scope.entityScope,
    vendorId: scope.vendorId,
    entryDate: reversalDate,
  });
  assertPeriodAllowsEntryType(period, "reversal", reversalDate);

  const reversalId = await allocateEntityId(input.db, "journal_entries");
  const reversalNumber = formatJournalNumber(reversalDate, reversalId);
  const postedAt = new Date().toISOString();
  const narration = `Reversal of ${target.journalEntry.journalNumber}: ${reason}`.slice(0, 400);
  const totalDebitPaise = target.journalEntry.totalCreditPaise;
  const totalCreditPaise = target.journalEntry.totalDebitPaise;

  const flippedLines = target.lines.map((line, idx) => ({
    lineNumber: idx + 1,
    accountId: line.accountId,
    debitPaise: line.creditPaise,
    creditPaise: line.debitPaise,
    partyType: line.partyType,
    partyId: line.partyId,
    taxComponent: line.taxComponent,
    lineMemo: line.lineMemo ? `Reversal: ${line.lineMemo}`.slice(0, 240) : `Reversal of ${target.journalEntry.journalNumber}`,
  }));

  const statements: D1PreparedStatement[] = [
    input.db.prepare(`
      INSERT INTO journal_entries (
        id, journal_number, entity_scope, vendor_id, period_id, entry_date, entry_type,
        idempotency_key, request_fingerprint, narration, status,
        total_debit_paise, total_credit_paise, reverses_journal_id, created_by_profile_id
      )
      VALUES (?, ?, ?, ?, ?, ?, 'reversal', ?, ?, ?, 'draft', 0, 0, ?, ?)
    `).bind(
      reversalId,
      reversalNumber,
      scope.entityScope,
      scope.vendorId,
      period.id,
      reversalDate,
      idempotencyKey,
      fingerprint,
      narration,
      target.journalEntry.id,
      input.actorProfileId,
    ),
    ...flippedLines.map((line) =>
      input.db.prepare(`
        INSERT INTO journal_entry_lines (
          journal_entry_id, line_number, account_id, vendor_id, entry_date,
          debit_paise, credit_paise, party_type, party_id, tax_component, line_memo
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        reversalId,
        line.lineNumber,
        line.accountId,
        scope.vendorId,
        reversalDate,
        line.debitPaise,
        line.creditPaise,
        line.partyType,
        line.partyId,
        line.taxComponent,
        line.lineMemo,
      ),
    ),
    input.db.prepare(`
      INSERT INTO journal_entry_sources (journal_entry_id, source_table, source_id, posting_event)
      VALUES (?, 'journal_entries', ?, 'reversal')
    `).bind(reversalId, target.journalEntry.id),
    input.db.prepare(`
      UPDATE journal_entries
      SET status = 'posted',
          total_debit_paise = ?,
          total_credit_paise = ?,
          posted_by_profile_id = ?,
          posted_at = ?
      WHERE id = ? AND status = 'draft'
    `).bind(totalDebitPaise, totalCreditPaise, input.actorProfileId, postedAt, reversalId),
    input.db.prepare(`
      UPDATE journal_entries
      SET status = 'reversed',
          reversed_by_journal_id = ?
      WHERE id = ? AND status = 'posted' AND reversed_by_journal_id IS NULL
    `).bind(reversalId, target.journalEntry.id),
    prepareAccountingAuditStatement(input.db, {
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
      actorProfileId: input.actorProfileId,
      action: "journal.reversed",
      targetTable: "journal_entries",
      targetId: target.journalEntry.id,
      before: {
        status: "posted",
        journalNumber: target.journalEntry.journalNumber,
        reversedByJournalId: null,
      },
      after: {
        status: "reversed",
        journalNumber: target.journalEntry.journalNumber,
        reversedByJournalId: reversalId,
        reversalJournalNumber: reversalNumber,
        reversalDate,
      },
      reason,
      requestId: input.requestId,
    }),
  ];

  try {
    await input.db.batch(statements);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const winner = await findExistingByIdempotency(input.db, scope, idempotencyKey);
      if (winner && winner.requestFingerprint === fingerprint && winner.status !== "draft") {
        const [revDetail, origDetail] = await Promise.all([
          getJournalEntryDetail(input.db, {
            journalEntryId: winner.id,
            entityScope: scope.entityScope,
            vendorId: scope.vendorId,
          }),
          getJournalEntryDetail(input.db, {
            journalEntryId: target.journalEntry.id,
            entityScope: scope.entityScope,
            vendorId: scope.vendorId,
          }),
        ]);
        if (revDetail && origDetail) {
          return { reversal: revDetail, reversedJournal: origDetail.journalEntry, replayed: true };
        }
      }
      throw new GlDomainError(
        `Journal entry ${target.journalEntry.journalNumber} has already been reversed or collided concurrently`,
        409,
        "je_already_reversed",
      );
    }
    mapPostingDbError(error);
  }

  const [revDetail, origDetail] = await Promise.all([
    getJournalEntryDetail(input.db, {
      journalEntryId: reversalId,
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
    }),
    getJournalEntryDetail(input.db, {
      journalEntryId: target.journalEntry.id,
      entityScope: scope.entityScope,
      vendorId: scope.vendorId,
    }),
  ]);
  if (!revDetail || !origDetail) {
    throw new GlDomainError("Reversal journal could not be reloaded", 500, "je_reversal_load_failed");
  }
  return { reversal: revDetail, reversedJournal: origDetail.journalEntry, replayed: false };
}

export async function listJournalEntries(
  db: D1Database,
  input: {
    entityScope: GlEntityScope;
    vendorId?: number | null;
    periodId?: number;
    status?: JournalEntryStatus;
    fromDate?: string;
    toDate?: string;
    limit?: number;
  },
): Promise<JournalEntryHeaderRow[]> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  const clauses = ["je.entity_scope = ?", "je.vendor_id IS ?"];
  const params: unknown[] = [scope.entityScope, scope.vendorId];

  if (input.periodId !== undefined) {
    if (!Number.isInteger(input.periodId) || input.periodId < 1) {
      throw new GlDomainError("periodId filter is invalid", 400, "period_invalid_id");
    }
    clauses.push("je.period_id = ?");
    params.push(input.periodId);
  }
  if (input.status) {
    if (!["draft", "posted", "reversed"].includes(input.status)) {
      throw new GlDomainError("status filter is invalid", 400, "je_invalid_status");
    }
    clauses.push("je.status = ?");
    params.push(input.status);
  }
  if (input.fromDate) {
    clauses.push("je.entry_date >= ?");
    params.push(requireIsoDate(input.fromDate, "fromDate")!);
  }
  if (input.toDate) {
    clauses.push("je.entry_date <= ?");
    params.push(requireIsoDate(input.toDate, "toDate")!);
  }
  const limit = Math.min(Math.max(Number(input.limit ?? 50) || 50, 1), 200);
  params.push(limit);

  const result = await db.prepare(`
    ${JE_HEADER_SELECT}
    WHERE ${clauses.join(" AND ")}
    ORDER BY je.entry_date DESC, je.id DESC
    LIMIT ?
  `).bind(...params).all<JournalEntryHeaderRow>();
  return result.results ?? [];
}

export async function listAccountingAuditLog(
  db: D1Database,
  input: {
    entityScope: GlEntityScope;
    vendorId?: number | null;
    action?: string;
    limit?: number;
  },
): Promise<AccountingAuditLogRow[]> {
  const scope = resolveGlScope(input.entityScope, input.vendorId);
  const clauses = ["entity_scope = ?", "vendor_id IS ?"];
  const params: unknown[] = [scope.entityScope, scope.vendorId];
  if (input.action) {
    clauses.push("action = ?");
    params.push(input.action.trim());
  }
  const limit = Math.min(Math.max(Number(input.limit ?? 50) || 50, 1), 200);
  params.push(limit);

  const result = await db.prepare(`
    SELECT
      id,
      entity_scope AS entityScope,
      vendor_id AS vendorId,
      actor_profile_id AS actorProfileId,
      action,
      target_table AS targetTable,
      target_id AS targetId,
      before_json AS beforeJson,
      after_json AS afterJson,
      reason,
      request_id AS requestId,
      created_at AS createdAt
    FROM accounting_audit_log
    WHERE ${clauses.join(" AND ")}
    ORDER BY id DESC
    LIMIT ?
  `).bind(...params).all<AccountingAuditLogRow>();
  return result.results ?? [];
}
