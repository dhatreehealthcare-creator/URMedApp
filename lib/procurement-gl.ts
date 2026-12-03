import {
  type GstTaxLedgerEntryInput,
  type JournalLineInput,
  prepareBalancedJournalPosting,
} from "./gl-posting.ts";
import { GlDomainError } from "./gl-shared.ts";
import { resolveProcurementTaxContext } from "./procurement-gst.ts";
import type { SupplierPaymentMode } from "./supplier-payments.ts";

export type PreparedProcurementGlResult = {
  journalEntryId: number | null;
  journalNumber: string | null;
  statements: D1PreparedStatement[];
};

function buildInputGstLinesAndEntry(input: {
  side: "debit" | "credit";
  taxEvent: "purchase_receipt" | "debit_note_purchase";
  documentNumber: string;
  documentDate: string;
  supplierGstin: string;
  vendorGstin: string;
  placeOfSupplyStateCode: string;
  supplyType: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  lineMemoPrefix: string;
}): {
  taxLines: JournalLineInput[];
  gstTaxEntries: GstTaxLedgerEntryInput[];
} {
  const taxContext = resolveProcurementTaxContext({
    supplierGstin: input.supplierGstin,
    vendorGstin: input.vendorGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    supplyType: input.supplyType,
    taxPaise: input.taxPaise,
    requireForGl: true,
  });

  const splitSum = input.cgstPaise + input.sgstPaise + input.igstPaise;
  if (input.taxPaise !== splitSum) {
    throw new GlDomainError(
      `GST split mismatch (${splitSum} paise) against total tax (${input.taxPaise} paise)`,
      409,
      "gst_split_mismatch",
    );
  }
  if (input.taxPaise > 0) {
    if (taxContext.supplyType === "intrastate" && (input.igstPaise !== 0 || input.cgstPaise + input.sgstPaise !== input.taxPaise)) {
      throw new GlDomainError("Intrastate GST must allocate tax to CGST and SGST with zero IGST", 409, "gst_split_mismatch");
    }
    if (taxContext.supplyType === "interstate" && (input.cgstPaise !== 0 || input.sgstPaise !== 0 || input.igstPaise !== input.taxPaise)) {
      throw new GlDomainError("Interstate GST must allocate tax to IGST with zero CGST/SGST", 409, "gst_split_mismatch");
    }
  }

  const taxLines: JournalLineInput[] = [];
  const pushTaxLine = (accountCode: string, taxComponent: "cgst_input" | "sgst_input" | "igst_input", amount: number, label: string) => {
    if (amount <= 0) return;
    taxLines.push({
      accountCode,
      debitPaise: input.side === "debit" ? amount : 0,
      creditPaise: input.side === "credit" ? amount : 0,
      taxComponent,
      lineMemo: `${input.lineMemoPrefix} (${label})`,
    });
  };

  pushTaxLine("1521", "cgst_input", input.cgstPaise, "CGST Provisional Input");
  pushTaxLine("1522", "sgst_input", input.sgstPaise, "SGST Provisional Input");
  pushTaxLine("1523", "igst_input", input.igstPaise, "IGST Provisional Input");

  const gstTaxEntries: GstTaxLedgerEntryInput[] =
    taxContext.supplyType === "intrastate" || taxContext.supplyType === "interstate"
      ? [
          {
            direction: "input",
            taxEvent: input.taxEvent,
            documentNumber: input.documentNumber,
            documentDate: input.documentDate,
            counterpartyGstin: taxContext.supplierGstin,
            placeOfSupplyStateCode: taxContext.placeOfSupplyStateCode,
            supplyType: taxContext.supplyType,
            taxablePaise: input.taxablePaise,
            cgstPaise: input.cgstPaise,
            sgstPaise: input.sgstPaise,
            igstPaise: input.igstPaise,
            itcEligibility: "provisional",
          },
        ]
      : [];

  return { taxLines, gstTaxEntries };
}

/**
 * Prepares balanced GL statements for an accepted Goods Receipt Note (`purchase_receipts`).
 * Posts Dr `1310` Inventory (paid cost), Dr `1521/1522/1523` Provisional Input GST, Cr `2011` Supplier AP,
 * plus `gst_tax_ledger` (`input` / `purchase_receipt` / `provisional`).
 */
export async function preparePurchaseReceiptGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  receiptId: number;
  receiptNumber: string;
  receivedOn: string;
  supplierId: number;
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  supplierGstin: string;
  vendorGstin: string;
  placeOfSupplyStateCode: string;
  supplyType: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  totalPaise: number;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<PreparedProcurementGlResult> {
  if (input.totalPaise === 0 && input.taxablePaise === 0 && input.taxPaise === 0) {
    return { journalEntryId: null, journalNumber: null, statements: [] };
  }
  if (input.taxablePaise + input.taxPaise !== input.totalPaise) {
    throw new GlDomainError("GRN taxable amount plus GST must equal total payable", 409, "grn_amount_mismatch");
  }

  const { taxLines, gstTaxEntries } = buildInputGstLinesAndEntry({
    side: "debit",
    taxEvent: "purchase_receipt",
    documentNumber: input.invoiceNumber || input.receiptNumber,
    documentDate: input.invoiceDate || input.receivedOn,
    supplierGstin: input.supplierGstin,
    vendorGstin: input.vendorGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    supplyType: input.supplyType,
    taxablePaise: input.taxablePaise,
    cgstPaise: input.cgstPaise,
    sgstPaise: input.sgstPaise,
    igstPaise: input.igstPaise,
    taxPaise: input.taxPaise,
    lineMemoPrefix: `${input.receiptNumber} (${input.supplierName})`,
  });

  const lines: JournalLineInput[] = [];
  if (input.taxablePaise > 0) {
    lines.push({
      accountCode: "1310",
      debitPaise: input.taxablePaise,
      creditPaise: 0,
      lineMemo: `Purchase receipt ${input.receiptNumber} inventory (${input.invoiceNumber})`,
    });
  }
  lines.push(...taxLines);
  lines.push({
    accountCode: "2011",
    debitPaise: 0,
    creditPaise: input.totalPaise,
    partyType: "supplier",
    partyId: input.supplierId,
    lineMemo: `Supplier payable ${input.supplierName} (${input.invoiceNumber})`,
  });

  const keySuffix = input.idempotencyKey ? input.idempotencyKey : `receipt:${input.receiptId}`;
  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.receivedOn,
    entryType: "system_posting",
    idempotencyKey: `gl:grn:${input.receiptId}:${keySuffix}`.slice(0, 128),
    narration: `GRN ${input.receiptNumber} (${input.invoiceNumber}) from ${input.supplierName}`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines,
    source: {
      sourceTable: "purchase_receipts",
      sourceId: input.receiptId,
      postingEvent: "purchase_receipt_received",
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
 * Prepares balanced GL statements for a completed Supplier Return (`supplier_returns`).
 * Posts Dr `2011` Supplier AP, Cr `1310` Saleable Inventory (or `1320` Quarantined/Expired Inventory),
 * Cr `1521/1522/1523` Provisional Input GST, plus `gst_tax_ledger` (`input` / `debit_note_purchase`).
 */
export async function prepareSupplierReturnGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  returnId: number;
  returnNumber: string;
  entryDate: string;
  supplierId: number;
  supplierName: string;
  supplierGstin: string;
  vendorGstin: string;
  placeOfSupplyStateCode: string;
  supplyType: string;
  quarantineStatus: string;
  subtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  totalPaise: number;
  reason: string;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<PreparedProcurementGlResult> {
  if (input.totalPaise === 0 && input.subtotalPaise === 0 && input.taxPaise === 0) {
    return { journalEntryId: null, journalNumber: null, statements: [] };
  }
  if (input.subtotalPaise + input.taxPaise !== input.totalPaise) {
    throw new GlDomainError("Supplier return subtotal plus GST must equal total return value", 409, "return_amount_mismatch");
  }

  const inventoryAccountCode = input.quarantineStatus === "available" ? "1310" : "1320";
  const { taxLines, gstTaxEntries } = buildInputGstLinesAndEntry({
    side: "credit",
    taxEvent: "debit_note_purchase",
    documentNumber: input.returnNumber,
    documentDate: input.entryDate,
    supplierGstin: input.supplierGstin,
    vendorGstin: input.vendorGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    supplyType: input.supplyType,
    taxablePaise: input.subtotalPaise,
    cgstPaise: input.cgstPaise,
    sgstPaise: input.sgstPaise,
    igstPaise: input.igstPaise,
    taxPaise: input.taxPaise,
    lineMemoPrefix: `${input.returnNumber} (${input.supplierName})`,
  });

  const lines: JournalLineInput[] = [
    {
      accountCode: "2011",
      debitPaise: input.totalPaise,
      creditPaise: 0,
      partyType: "supplier",
      partyId: input.supplierId,
      lineMemo: `Debit note / supplier return ${input.returnNumber} (${input.supplierName})`,
    },
  ];
  if (input.subtotalPaise > 0) {
    lines.push({
      accountCode: inventoryAccountCode,
      debitPaise: 0,
      creditPaise: input.subtotalPaise,
      lineMemo: `Supplier return ${input.returnNumber} (${input.quarantineStatus})`,
    });
  }
  lines.push(...taxLines);

  const keySuffix = input.idempotencyKey ? input.idempotencyKey : `return:${input.returnId}`;
  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:sret:${input.returnId}:${keySuffix}`.slice(0, 128),
    narration: `Supplier return ${input.returnNumber} to ${input.supplierName}: ${input.reason}`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines,
    source: {
      sourceTable: "supplier_returns",
      sourceId: input.returnId,
      postingEvent: "supplier_return_completed",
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
 * Prepares balanced GL statements for a recorded Supplier Payment (`supplier_payments`).
 * Posts Dr `2011` Supplier AP, Cr `1011` Cash on Hand (when `paymentMode === 'cash'`)
 * or `1013` Bank Clearing (for `bank_transfer`, `upi`, `cheque`, `card`).
 */
export async function prepareSupplierPaymentGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  paymentId: number;
  paymentNumber: string;
  paymentDate: string;
  supplierId: number;
  supplierName: string;
  paymentMode: SupplierPaymentMode;
  amountPaise: number;
  purchaseNumber: string;
  referenceNumber: string;
  requestId?: string;
}): Promise<PreparedProcurementGlResult> {
  const settlementAccountCode = input.paymentMode === "cash" ? "1011" : "1013";
  const refSuffix = input.referenceNumber ? ` / Ref ${input.referenceNumber}` : "";

  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.paymentDate,
    entryType: "system_posting",
    idempotencyKey: `gl:spay:${input.paymentId}:${input.paymentNumber}`.slice(0, 128),
    narration: `Supplier payment ${input.paymentNumber} (${input.paymentMode}) for ${input.purchaseNumber} to ${input.supplierName}${refSuffix}`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: "2011",
        debitPaise: input.amountPaise,
        creditPaise: 0,
        partyType: "supplier",
        partyId: input.supplierId,
        lineMemo: `Supplier settlement ${input.paymentNumber} (${input.purchaseNumber})`,
      },
      {
        accountCode: settlementAccountCode,
        debitPaise: 0,
        creditPaise: input.amountPaise,
        lineMemo: `Settlement via ${input.paymentMode}${refSuffix}`,
      },
    ],
    source: {
      sourceTable: "supplier_payments",
      sourceId: input.paymentId,
      postingEvent: "supplier_payment_recorded",
    },
    gstTaxEntries: [],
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
