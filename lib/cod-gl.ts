import { assertPeriodAllowsEntryType, resolvePeriodForDate } from "./accounting-periods.ts";
import { assertPlatformGlActive } from "./gl-cutover.ts";
import { GlDomainError } from "./gl-shared.ts";
import { type JournalLineInput, prepareBalancedJournalPosting } from "./gl-posting.ts";
import { buildOutputGstLinesAndEntry, type PreparedSalesGlResult } from "./sales-gl.ts";

export type PreparedDualCodDeliveryGlResult = {
  vendorJournalEntryId: number;
  vendorJournalNumber: string;
  platformJournalEntryId: number;
  platformJournalNumber: string;
  statements: D1PreparedStatement[];
};

export type CodDepositMode =
  | "bank_deposit"
  | "upi_transfer"
  | "neft_imps"
  | "company_cash_office";

function buildVendorCodSaleLinesAndGst(input: {
  orderNumber: string;
  entryDate: string;
  sellerGstin: string;
  placeOfSupplyStateCode: string;
  debitAccountCode: "1011" | "2200";
  debitMemo: string;
  subtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
  costPaise: number;
}) {
  if (input.subtotalPaise + input.taxPaise + input.deliveryFeePaise !== input.totalPaise) {
    throw new GlDomainError("COD order subtotal, GST, and delivery fee must equal order total", 409, "order_total_mismatch");
  }
  const { taxLines, gstTaxEntries } = buildOutputGstLinesAndEntry({
    side: "credit",
    taxEvent: "sale_invoice",
    documentNumber: `GST-${input.orderNumber}`,
    documentDate: input.entryDate,
    sellerGstin: input.sellerGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    taxablePaise: input.subtotalPaise,
    cgstPaise: input.cgstPaise,
    sgstPaise: input.sgstPaise,
    igstPaise: input.igstPaise,
    taxPaise: input.taxPaise,
    lineMemoPrefix: `Order ${input.orderNumber}`,
  });

  const lines: JournalLineInput[] = [
    {
      accountCode: input.debitAccountCode,
      debitPaise: input.totalPaise,
      creditPaise: 0,
      lineMemo: input.debitMemo,
    },
  ];
  if (input.subtotalPaise > 0) {
    lines.push({
      accountCode: "4110",
      debitPaise: 0,
      creditPaise: input.subtotalPaise,
      lineMemo: `Online pharmacy sales ${input.orderNumber}`,
    });
  }
  lines.push(...taxLines);
  if (input.deliveryFeePaise > 0) {
    lines.push({
      accountCode: "4310",
      debitPaise: 0,
      creditPaise: input.deliveryFeePaise,
      lineMemo: `Delivery fee income ${input.orderNumber}`,
    });
  }
  if (input.costPaise > 0) {
    lines.push(
      {
        accountCode: "5011",
        debitPaise: input.costPaise,
        creditPaise: 0,
        lineMemo: `COGS for COD order ${input.orderNumber}`,
      },
      {
        accountCode: "1310",
        debitPaise: 0,
        creditPaise: input.costPaise,
        lineMemo: `Inventory reduction for COD order ${input.orderNumber}`,
      },
    );
  }
  return { lines, gstTaxEntries };
}

/**
 * Resolves and asserts that the platform accounting period allows system postings for `entryDate`.
 */
export async function assertPlatformPeriodOpen(db: D1Database, entryDate: string): Promise<void> {
  const platformPeriod = await resolvePeriodForDate(db, {
    entityScope: "platform",
    vendorId: null,
    entryDate,
  });
  assertPeriodAllowsEntryType(platformPeriod, "system_posting", entryDate);
}

/**
 * Derives the target GL asset account code for a COD deposit mode (`COD-OD-07` Approved Option A).
 * Account `1013` Bank Clearing is strictly excluded from COD remittance workflows.
 */
export function codDepositDebitAccountCode(depositMode: CodDepositMode): "1011" | "1012" {
  switch (depositMode) {
    case "company_cash_office":
      return "1011";
    case "bank_deposit":
    case "upi_transfer":
    case "neft_imps":
      return "1012";
  }
}

/**
 * Prepares balanced dual-scope GL statements for an `urmed` delivery-agent COD delivery
 * (`COD-OD-01`, `COD-OD-02`, `COD-OD-03`, `COD-OD-06`):
 * - Vendor JE (`vendor_id`): Dr `2200` (gross `totalPaise`) / Cr `4110`, `2310/2320/2330`, `4310` + `Dr 5011 / Cr 1310`
 * - Platform JE (`platform`): Dr `1120` (`party_type = 'rider', party_id = agentId`) / Cr `2200` (`totalPaise`)
 * Validates BOTH vendor and platform `open`/`soft_closed` periods and symmetric `2200` clearing.
 */
export async function prepareCodUrmedDeliveryGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  orderId: number;
  orderNumber: string;
  collectionId: number;
  agentId: number;
  entryDate: string;
  sellerGstin: string;
  placeOfSupplyStateCode: string;
  subtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
  costPaise: number;
  requestId?: string;
}): Promise<PreparedDualCodDeliveryGlResult> {
  if (!Number.isInteger(input.agentId) || input.agentId < 1) {
    throw new GlDomainError("A valid delivery agent is required for Medby COD GL posting", 409, "cod_agent_required");
  }
  if (!Number.isInteger(input.totalPaise) || input.totalPaise <= 0) {
    throw new GlDomainError("Medby COD order total must be positive", 409, "order_total_invalid");
  }

  // Explicitly preflight platform GL activation and accounting period before preparing statements.
  await assertPlatformGlActive(input.db, input.entryDate);
  await assertPlatformPeriodOpen(input.db, input.entryDate);

  const { lines: vendorLines, gstTaxEntries } = buildVendorCodSaleLinesAndGst({
    orderNumber: input.orderNumber,
    entryDate: input.entryDate,
    sellerGstin: input.sellerGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    debitAccountCode: "2200",
    debitMemo: `Gross COD receivable from platform clearing (${input.orderNumber})`,
    subtotalPaise: input.subtotalPaise,
    cgstPaise: input.cgstPaise,
    sgstPaise: input.sgstPaise,
    igstPaise: input.igstPaise,
    taxPaise: input.taxPaise,
    deliveryFeePaise: input.deliveryFeePaise,
    totalPaise: input.totalPaise,
    costPaise: input.costPaise,
  });

  const vendorPrepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:cod-del-vendor:${input.orderId}`.slice(0, 128),
    narration: `Medby COD order delivered ${input.orderNumber} (vendor)`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: vendorLines,
    source: {
      sourceTable: "orders",
      sourceId: input.orderId,
      postingEvent: "cod_order_delivered_vendor",
    },
    gstTaxEntries,
    requestId: input.requestId,
  });

  const platformPrepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "platform",
    vendorId: null,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:cod-del-platform:${input.orderId}`.slice(0, 128),
    narration: `Medby COD cash custody ${input.orderNumber} (rider #${input.agentId})`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: "1120",
        debitPaise: input.totalPaise,
        creditPaise: 0,
        partyType: "rider",
        partyId: input.agentId,
        lineMemo: `COD collected by rider #${input.agentId} for ${input.orderNumber}`,
      },
      {
        accountCode: "2200",
        debitPaise: 0,
        creditPaise: input.totalPaise,
        lineMemo: `Inter-entity payable to vendor #${input.vendorId} for ${input.orderNumber}`,
      },
    ],
    source: {
      sourceTable: "cod_collections",
      sourceId: input.collectionId,
      postingEvent: "cod_rider_collected",
    },
    requestId: input.requestId,
  });

  if (vendorPrepared.replayed && platformPrepared.replayed) {
    return {
      vendorJournalEntryId: vendorPrepared.detail.journalEntry.id,
      vendorJournalNumber: vendorPrepared.detail.journalEntry.journalNumber,
      platformJournalEntryId: platformPrepared.detail.journalEntry.id,
      platformJournalNumber: platformPrepared.detail.journalEntry.journalNumber,
      statements: [],
    };
  }
  if (vendorPrepared.replayed || platformPrepared.replayed) {
    throw new GlDomainError(
      "Partial dual-entity COD delivery journal state detected; manual inspection required",
      409,
      "cod_dual_journal_mismatch",
    );
  }

  return {
    vendorJournalEntryId: vendorPrepared.journalId,
    vendorJournalNumber: vendorPrepared.journalNumber,
    platformJournalEntryId: platformPrepared.journalId,
    platformJournalNumber: platformPrepared.journalNumber,
    statements: [...vendorPrepared.statements, ...platformPrepared.statements],
  };
}

/**
 * Prepares single-scope (`vendor`) GL statements for pharmacy self-delivery (`pharmacy`) or
 * store pickup (`pickup`) COD orders (`COD-OD-01` Approved Option A):
 * - Dr `1011` Cash on Hand (vendor) / Cr `4110`, `2310/2320/2330`, `4310` + `Dr 5011 / Cr 1310`
 * - Zero `1120` rider custody entries and zero `2200` inter-entity clearing entries.
 */
export async function prepareCodSelfDeliveryGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  orderId: number;
  orderNumber: string;
  entryDate: string;
  sellerGstin: string;
  placeOfSupplyStateCode: string;
  subtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
  costPaise: number;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (!Number.isInteger(input.totalPaise) || input.totalPaise <= 0) {
    throw new GlDomainError("COD self-delivery/pickup order total must be positive", 409, "order_total_invalid");
  }

  const { lines, gstTaxEntries } = buildVendorCodSaleLinesAndGst({
    orderNumber: input.orderNumber,
    entryDate: input.entryDate,
    sellerGstin: input.sellerGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    debitAccountCode: "1011",
    debitMemo: `Cash collected directly on ${input.orderNumber}`,
    subtotalPaise: input.subtotalPaise,
    cgstPaise: input.cgstPaise,
    sgstPaise: input.sgstPaise,
    igstPaise: input.igstPaise,
    taxPaise: input.taxPaise,
    deliveryFeePaise: input.deliveryFeePaise,
    totalPaise: input.totalPaise,
    costPaise: input.costPaise,
  });

  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:cod-self-del:${input.orderId}`.slice(0, 128),
    narration: `Store/self-delivery COD order ${input.orderNumber}`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines,
    source: {
      sourceTable: "orders",
      sourceId: input.orderId,
      postingEvent: "cod_self_delivered",
    },
    gstTaxEntries,
    requestId: input.requestId,
  });

  if (prepared.replayed) {
    return {
      journalEntryId: prepared.detail.journalEntry.id,
      journalNumber: prepared.detail.journalEntry.journalNumber,
      statements: [],
    };
  }
  return {
    journalEntryId: prepared.journalId,
    journalNumber: prepared.journalNumber,
    statements: prepared.statements,
  };
}

/**
 * Prepares balanced platform-scope GL statements when an independent Admin verifies a rider COD remittance
 * (`COD-OD-04`, `COD-OD-05`, `COD-OD-07` Approved Options):
 * - Rejects `verifiedAmountPaise > allocatedAmountPaise` (`HTTP 409 cod_excess_verification_blocked`).
 * - Debits `1012` (bank/UPI/NEFT/IMPS) or `1011` (`company_cash_office`), never `1013`.
 * - Credits `1120` (`party_type = 'rider'`) strictly for `verifiedAmountPaise` (any shortage remains in `1120`).
 */
export async function prepareCodVerificationGlStatements(input: {
  db: D1Database;
  actorProfileId: number;
  remittanceId: number;
  remittanceNumber: string;
  agentId: number;
  depositMode: CodDepositMode;
  verificationDate: string;
  allocatedAmountPaise: number;
  verifiedAmountPaise: number;
  bankStatementRef: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (!Number.isInteger(input.verifiedAmountPaise) || input.verifiedAmountPaise < 1) {
    throw new GlDomainError("Verified remittance amount must be a positive integer", 400, "cod_verified_amount_invalid");
  }
  if (input.verifiedAmountPaise > input.allocatedAmountPaise) {
    throw new GlDomainError(
      "Verified deposit amount cannot exceed allocated COD batch total (COD-OD-05 Option B)",
      409,
      "cod_excess_verification_blocked",
    );
  }

  await assertPlatformGlActive(input.db, input.verificationDate);
  const debitAccountCode = codDepositDebitAccountCode(input.depositMode);
  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "platform",
    vendorId: null,
    entryDate: input.verificationDate,
    entryType: "system_posting",
    idempotencyKey: `gl:cod-verify:${input.remittanceId}`.slice(0, 128),
    narration: `COD remittance ${input.remittanceNumber} verified (${input.depositMode})`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: debitAccountCode,
        debitPaise: input.verifiedAmountPaise,
        creditPaise: 0,
        lineMemo: `${input.remittanceNumber} confirmed (${input.bankStatementRef || input.depositMode})`.slice(0, 240),
      },
      {
        accountCode: "1120",
        debitPaise: 0,
        creditPaise: input.verifiedAmountPaise,
        partyType: "rider",
        partyId: input.agentId,
        lineMemo: `Cleared rider #${input.agentId} COD custody for ${input.remittanceNumber}`.slice(0, 240),
      },
    ],
    source: {
      sourceTable: "cod_remittances",
      sourceId: input.remittanceId,
      postingEvent: "cod_remittance_verified",
    },
    requestId: input.requestId,
  });

  if (prepared.replayed) {
    return {
      journalEntryId: prepared.detail.journalEntry.id,
      journalNumber: prepared.detail.journalEntry.journalNumber,
      statements: [],
    };
  }
  return {
    journalEntryId: prepared.journalId,
    journalNumber: prepared.journalNumber,
    statements: prepared.statements,
  };
}

/**
 * Prepares balanced platform-scope GL statements to resolve an open rider COD shortage discrepancy
 * (`COD-OD-04` Approved Option A):
 * - `'recovered_from_rider'`: `Dr 1012` (bank/UPI/NEFT/IMPS) or `Dr 1011` (`company_cash_office`) / `Cr 1120` (`party = rider`)
 * - `'approved_shortage_writeoff'`: `Dr 5320` / `Cr 1120` (`party = rider`)
 */
export async function prepareCodDiscrepancyResolutionGlStatements(input: {
  db: D1Database;
  actorProfileId: number;
  discrepancyId: number;
  discrepancyNumber: string;
  resolutionSeq: number;
  resolutionNumber: string;
  resolutionType: "recovered_from_rider" | "approved_shortage_writeoff";
  agentId: number;
  amountPaise: number;
  resolutionDate: string;
  depositMode?: CodDepositMode;
  referenceNumber?: string;
  reason: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (!Number.isInteger(input.amountPaise) || input.amountPaise < 1) {
    throw new GlDomainError("Shortage resolution amount must be positive", 400, "cod_resolution_amount_invalid");
  }

  await assertPlatformGlActive(input.db, input.resolutionDate);
  let debitAccountCode: "1011" | "1012" | "5320";
  let debitMemo: string;
  if (input.resolutionType === "recovered_from_rider") {
    const mode = input.depositMode ?? "upi_transfer";
    debitAccountCode = codDepositDebitAccountCode(mode);
    debitMemo = `Rider shortage recovery ${input.resolutionNumber} (${input.referenceNumber || mode})`;
  } else {
    debitAccountCode = "5320";
    debitMemo = `Approved rider shortage write-off ${input.resolutionNumber}: ${input.reason}`;
  }

  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "platform",
    vendorId: null,
    entryDate: input.resolutionDate,
    entryType: "system_posting",
    idempotencyKey: `gl:cod-disc-res:${input.discrepancyId}:${input.resolutionSeq}`.slice(0, 128),
    narration: `${input.discrepancyNumber} ${input.resolutionType} (${input.resolutionNumber})`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: debitAccountCode,
        debitPaise: input.amountPaise,
        creditPaise: 0,
        lineMemo: debitMemo.slice(0, 240),
      },
      {
        accountCode: "1120",
        debitPaise: 0,
        creditPaise: input.amountPaise,
        partyType: "rider",
        partyId: input.agentId,
        lineMemo: `Cleared rider #${input.agentId} shortage ${input.discrepancyNumber} (${input.resolutionNumber})`.slice(0, 240),
      },
    ],
    source: {
      sourceTable: "cod_discrepancies",
      sourceId: input.discrepancyId,
      postingEvent: `cod_discrepancy_resolved_${input.resolutionSeq}`,
    },
    requestId: input.requestId,
  });

  if (prepared.replayed) {
    return {
      journalEntryId: prepared.detail.journalEntry.id,
      journalNumber: prepared.detail.journalEntry.journalNumber,
      statements: [],
    };
  }
  return {
    journalEntryId: prepared.journalId,
    journalNumber: prepared.journalNumber,
    statements: prepared.statements,
  };
}
