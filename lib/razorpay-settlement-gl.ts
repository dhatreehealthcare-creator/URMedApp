import { assertPeriodAllowsEntryType, resolvePeriodForDate } from "./accounting-periods.ts";
import { assertPlatformGlActive } from "./gl-cutover.ts";
import {
  type GstTaxLedgerEntryInput,
  type JournalLineInput,
  prepareBalancedJournalPosting,
} from "./gl-posting.ts";
import { GlDomainError } from "./gl-shared.ts";
import type { FeeGstTaxMode } from "./razorpay-settlement-gst.ts";
import type { PreparedSalesGlResult } from "./sales-gl.ts";

async function assertPlatformPeriodOpen(db: D1Database, entryDate: string): Promise<void> {
  const platformPeriod = await resolvePeriodForDate(db, {
    entityScope: "platform",
    vendorId: null,
    entryDate,
  });
  assertPeriodAllowsEntryType(platformPeriod, "system_posting", entryDate);
}

/**
 * Prepares balanced platform GL statements when Finance Admin verifies a Razorpay settlement
 * payout batch against actual bank receipt (`RZP-OD-02`, `RZP-OD-04`, `RZP-OD-05`).
 *
 * Positive net settlement:
 * - Dr 1012 Bank Current Account (`netSettlementPaise`)
 * - Dr 5310 Razorpay MDR Fees (`feePaise`)
 * - Dr 1523 (interstate IGST) OR Dr 1521+1522 (intrastate CGST/SGST) provisional ITC (`feeTaxPaise`)
 * - Cr 1110 Razorpay Clearing (`netSettlementPaise + feePaise + feeTaxPaise`)
 *
 * Negative net settlement (refunds + MDR exceed captures, debited from Bank 1012):
 * - Dr 5310 (`feePaise`), Dr 152x (`feeTaxPaise`), Dr 1110 (if clearing < 0)
 * - Cr 1012 Bank Current Account (`ABS(netSettlementPaise)`), Cr 1110 (if clearing > 0)
 */
export async function prepareRazorpaySettlementGlStatements(input: {
  db: D1Database;
  actorProfileId: number;
  settlementId: number;
  settlementNumber: string;
  providerSettlementId: string;
  settlementDate: string;
  verificationDate: string;
  bankStatementRef: string;
  netSettlementPaise: number;
  feePaise: number;
  feeTaxPaise: number;
  cgstFeePaise: number;
  sgstFeePaise: number;
  igstFeePaise: number;
  gstTaxMode: FeeGstTaxMode;
  gstSupplyType: "" | "intrastate" | "interstate";
  supplierGstin: string;
  platformStateCode: string;
  taxInvoiceNumber: string;
  taxInvoiceDate: string | null;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (!Number.isInteger(input.feePaise) || input.feePaise < 0 || !Number.isInteger(input.feeTaxPaise) || input.feeTaxPaise < 0) {
    throw new GlDomainError("Settlement MDR fee and tax must be non-negative integer paise", 400, "invalid_settlement_amounts");
  }
  if (input.feeTaxPaise > 0 && input.gstTaxMode !== "provisional_igst_1523" && input.gstTaxMode !== "provisional_cgst_sgst_1521_1522") {
    throw new GlDomainError(
      "Authoritative supplier GSTIN and verified tax classification are required before posting MDR fee GST",
      409,
      "missing_gst_evidence",
    );
  }

  await assertPlatformGlActive(input.db, input.verificationDate);
  await assertPlatformPeriodOpen(input.db, input.verificationDate);

  const lines: JournalLineInput[] = [];
  const gstTaxEntries: GstTaxLedgerEntryInput[] = [];

  if (input.netSettlementPaise > 0) {
    lines.push({
      accountCode: "1012",
      debitPaise: input.netSettlementPaise,
      creditPaise: 0,
      lineMemo: `Razorpay bank payout ${input.settlementNumber} (${input.bankStatementRef})`,
    });
  } else if (input.netSettlementPaise < 0) {
    lines.push({
      accountCode: "1012",
      debitPaise: 0,
      creditPaise: Math.abs(input.netSettlementPaise),
      lineMemo: `Razorpay negative settlement bank debit ${input.settlementNumber} (${input.bankStatementRef})`,
    });
  }

  if (input.feePaise > 0) {
    lines.push({
      accountCode: "5310",
      debitPaise: input.feePaise,
      creditPaise: 0,
      lineMemo: `Razorpay MDR fees ${input.providerSettlementId}`,
    });
  }

  if (input.feeTaxPaise > 0) {
    if (input.gstTaxMode === "provisional_igst_1523") {
      if (input.igstFeePaise !== input.feeTaxPaise || input.cgstFeePaise !== 0 || input.sgstFeePaise !== 0) {
        throw new GlDomainError("Provisional IGST split does not equal fee tax total", 409, "gst_split_mismatch");
      }
      lines.push({
        accountCode: "1523",
        debitPaise: input.igstFeePaise,
        creditPaise: 0,
        taxComponent: "igst_input",
        lineMemo: `Razorpay MDR IGST provisional (${input.settlementNumber})`,
      });
    } else {
      if (input.cgstFeePaise + input.sgstFeePaise !== input.feeTaxPaise || input.igstFeePaise !== 0) {
        throw new GlDomainError("Provisional CGST/SGST split does not equal fee tax total", 409, "gst_split_mismatch");
      }
      if (input.cgstFeePaise > 0) {
        lines.push({
          accountCode: "1521",
          debitPaise: input.cgstFeePaise,
          creditPaise: 0,
          taxComponent: "cgst_input",
          lineMemo: `Razorpay MDR CGST provisional (${input.settlementNumber})`,
        });
      }
      if (input.sgstFeePaise > 0) {
        lines.push({
          accountCode: "1522",
          debitPaise: input.sgstFeePaise,
          creditPaise: 0,
          taxComponent: "sgst_input",
          lineMemo: `Razorpay MDR SGST provisional (${input.settlementNumber})`,
        });
      }
    }

    if (!input.gstSupplyType || !input.supplierGstin) {
      throw new GlDomainError("GST supply type and supplier GSTIN are required for fee GST ledger entry", 409, "missing_gst_evidence");
    }

    gstTaxEntries.push({
      direction: "input",
      taxEvent: "expense_itc",
      documentNumber: input.taxInvoiceNumber || input.settlementNumber,
      documentDate: input.taxInvoiceDate || input.settlementDate,
      counterpartyGstin: input.supplierGstin,
      placeOfSupplyStateCode: input.platformStateCode,
      supplyType: input.gstSupplyType,
      taxablePaise: input.feePaise,
      cgstPaise: input.cgstFeePaise,
      sgstPaise: input.sgstFeePaise,
      igstPaise: input.igstFeePaise,
      itcEligibility: "provisional",
    });
  }

  const clearingPaise = input.netSettlementPaise + input.feePaise + input.feeTaxPaise;
  if (clearingPaise > 0) {
    lines.push({
      accountCode: "1110",
      debitPaise: 0,
      creditPaise: clearingPaise,
      lineMemo: `Clear Razorpay settlement ${input.providerSettlementId}`,
    });
  } else if (clearingPaise < 0) {
    lines.push({
      accountCode: "1110",
      debitPaise: Math.abs(clearingPaise),
      creditPaise: 0,
      lineMemo: `Clear Razorpay refund-heavy settlement ${input.providerSettlementId}`,
    });
  }

  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "platform",
    vendorId: null,
    entryDate: input.verificationDate,
    entryType: "system_posting",
    idempotencyKey: `gl:rzp-setl:${input.settlementId}:${input.providerSettlementId}`.slice(0, 128),
    narration: `Razorpay settlement ${input.settlementNumber} (${input.providerSettlementId}, bank ref ${input.bankStatementRef})`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines,
    source: {
      sourceTable: "razorpay_settlements",
      sourceId: input.settlementId,
      postingEvent: "razorpay_settlement_verified",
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
 * Prepares balanced platform GL statements for explicit Finance Admin approved variance
 * resolution (`5990` expense loss or `4330` gain) against `1110` (`RZP-OD-05`).
 */
export async function prepareRazorpayExceptionAdjustmentGlStatements(input: {
  db: D1Database;
  actorProfileId: number;
  exceptionId: number;
  exceptionNumber: string;
  settlementNumber: string;
  resolutionDate: string;
  targetAccount: "5990" | "4330";
  amountPaise: number;
  reason: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
    throw new GlDomainError("Exception adjustment amount must be a positive integer", 400, "invalid_adjustment_amount");
  }
  await assertPlatformGlActive(input.db, input.resolutionDate);
  await assertPlatformPeriodOpen(input.db, input.resolutionDate);

  const lines: JournalLineInput[] =
    input.targetAccount === "5990"
      ? [
          {
            accountCode: "5990",
            debitPaise: input.amountPaise,
            creditPaise: 0,
            lineMemo: `Razorpay variance adjustment ${input.exceptionNumber}: ${input.reason}`.slice(0, 240),
          },
          {
            accountCode: "1110",
            debitPaise: 0,
            creditPaise: input.amountPaise,
            lineMemo: `Clear Razorpay variance ${input.settlementNumber} (${input.exceptionNumber})`,
          },
        ]
      : [
          {
            accountCode: "1110",
            debitPaise: input.amountPaise,
            creditPaise: 0,
            lineMemo: `Razorpay gain adjustment ${input.settlementNumber} (${input.exceptionNumber})`,
          },
          {
            accountCode: "4330",
            debitPaise: 0,
            creditPaise: input.amountPaise,
            lineMemo: `Razorpay variance gain ${input.exceptionNumber}: ${input.reason}`.slice(0, 240),
          },
        ];

  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "platform",
    vendorId: null,
    entryDate: input.resolutionDate,
    entryType: "system_posting",
    idempotencyKey: `gl:rzp-exc:${input.exceptionId}:${input.targetAccount}`.slice(0, 128),
    narration: `Razorpay exception ${input.exceptionNumber} resolved to ${input.targetAccount} (${input.reason})`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines,
    source: {
      sourceTable: "razorpay_settlement_exceptions",
      sourceId: input.exceptionId,
      postingEvent: "razorpay_exception_resolved",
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
