import { assertPeriodAllowsEntryType, resolvePeriodForDate } from "./accounting-periods.ts";
import { assertPlatformGlActive } from "./gl-cutover.ts";
import {
  type GstTaxLedgerEntryInput,
  type JournalLineInput,
  prepareBalancedJournalPosting,
} from "./gl-posting.ts";
import { GlDomainError } from "./gl-shared.ts";

export type PreparedSalesGlResult = {
  journalEntryId: number | null;
  journalNumber: string | null;
  statements: D1PreparedStatement[];
};

export type OutputSupplyContext = {
  supplyType: "intrastate" | "interstate";
  placeOfSupplyStateCode: string;
};

/**
 * Resolves intrastate vs interstate supply classification from seller GSTIN state code,
 * buyer place-of-supply state code, and actual tax component amounts.
 */
export function resolveOutputSupplyContext(input: {
  sellerGstin?: string;
  placeOfSupplyStateCode?: string;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
}): OutputSupplyContext {
  const splitSum = input.cgstPaise + input.sgstPaise + input.igstPaise;
  if (input.taxPaise !== splitSum) {
    throw new GlDomainError(
      `Output GST split mismatch (${splitSum} paise) against total tax (${input.taxPaise} paise)`,
      409,
      "gst_split_mismatch",
    );
  }

  const sellerGstin = String(input.sellerGstin ?? "").trim().toUpperCase();
  const sellerState = /^\d{2}/.test(sellerGstin) ? sellerGstin.slice(0, 2) : "";
  const rawPos = String(input.placeOfSupplyStateCode ?? "").trim();
  const posState = /^\d{2}$/.test(rawPos) ? rawPos : sellerState || "00";

  let supplyType: "intrastate" | "interstate";
  if (input.igstPaise > 0) {
    supplyType = "interstate";
  } else if (input.cgstPaise > 0 || input.sgstPaise > 0) {
    supplyType = "intrastate";
  } else if (sellerState && posState && posState !== "00" && posState !== sellerState) {
    supplyType = "interstate";
  } else {
    supplyType = "intrastate";
  }

  if (input.taxPaise > 0) {
    if (supplyType === "intrastate" && (input.igstPaise !== 0 || input.cgstPaise + input.sgstPaise !== input.taxPaise)) {
      throw new GlDomainError("Intrastate output GST must allocate to CGST and SGST with zero IGST", 409, "gst_split_mismatch");
    }
    if (supplyType === "interstate" && (input.cgstPaise !== 0 || input.sgstPaise !== 0 || input.igstPaise !== input.taxPaise)) {
      throw new GlDomainError("Interstate output GST must allocate to IGST with zero CGST/SGST", 409, "gst_split_mismatch");
    }
  }

  return {
    supplyType,
    placeOfSupplyStateCode: posState,
  };
}

export function buildOutputGstLinesAndEntry(input: {
  side: "debit" | "credit";
  taxEvent: "sale_invoice" | "credit_note_sale";
  documentNumber: string;
  documentDate: string;
  sellerGstin?: string;
  counterpartyGstin?: string;
  placeOfSupplyStateCode?: string;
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
  const context = resolveOutputSupplyContext({
    sellerGstin: input.sellerGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    cgstPaise: input.cgstPaise,
    sgstPaise: input.sgstPaise,
    igstPaise: input.igstPaise,
    taxPaise: input.taxPaise,
  });

  const taxLines: JournalLineInput[] = [];
  const pushTaxLine = (accountCode: string, taxComponent: "cgst_output" | "sgst_output" | "igst_output", amount: number, label: string) => {
    if (amount <= 0) return;
    taxLines.push({
      accountCode,
      debitPaise: input.side === "debit" ? amount : 0,
      creditPaise: input.side === "credit" ? amount : 0,
      taxComponent,
      lineMemo: `${input.lineMemoPrefix} (${label})`,
    });
  };

  pushTaxLine("2310", "cgst_output", input.cgstPaise, "CGST Output");
  pushTaxLine("2320", "sgst_output", input.sgstPaise, "SGST Output");
  pushTaxLine("2330", "igst_output", input.igstPaise, "IGST Output");

  const gstTaxEntries: GstTaxLedgerEntryInput[] = input.taxablePaise > 0 || input.taxPaise > 0
    ? [
        {
          direction: "output",
          taxEvent: input.taxEvent,
          documentNumber: input.documentNumber,
          documentDate: input.documentDate,
          counterpartyGstin: String(input.counterpartyGstin ?? "").trim().toUpperCase(),
          placeOfSupplyStateCode: context.placeOfSupplyStateCode,
          supplyType: context.supplyType,
          taxablePaise: input.taxablePaise,
          cgstPaise: input.cgstPaise,
          sgstPaise: input.sgstPaise,
          igstPaise: input.igstPaise,
          itcEligibility: "not_applicable",
        },
      ]
    : [];

  return { taxLines, gstTaxEntries };
}

function posPaymentAssetAccountCode(paymentMode: "cash" | "upi" | "card" | "credit" | "bank_transfer"): string {
  switch (paymentMode) {
    case "cash":
      return "1011";
    case "upi":
    case "card":
    case "bank_transfer":
      return "1013";
    case "credit":
      return "1210";
  }
}

/**
 * Prepares balanced GL statements for a completed counter POS sale (`offline_sales`):
 * - Dr `1011` Cash / `1013` Bank Clearing / `1210` Customer AR (`party = customer`)
 * - Cr `4120` POS Sales (`subtotalPaise`) + Cr `2310/2320/2330` Output GST
 * - Dr `5011` COGS / Cr `1310` Saleable Inventory (paid-first cost when > 0; free units = 0)
 * - Plus `gst_tax_ledger` (`output` / `sale_invoice`).
 */
export async function prepareOfflineSaleGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  saleId: number;
  saleNumber: string;
  entryDate: string;
  paymentMode: "cash" | "upi" | "card" | "credit";
  customerProfileId: number | null;
  customerName: string;
  sellerGstin: string;
  buyerGstin: string;
  placeOfSupplyStateCode: string;
  subtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  totalPaise: number;
  costPaise: number;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (input.subtotalPaise + input.taxPaise !== input.totalPaise) {
    throw new GlDomainError("POS taxable subtotal plus GST must equal sale total", 409, "pos_total_mismatch");
  }
  if (input.paymentMode === "credit" && (!Number.isInteger(input.customerProfileId) || (input.customerProfileId ?? 0) < 1)) {
    throw new GlDomainError("Customer profile identity is required for credit POS GL posting", 400, "customer_ar_party_required");
  }
  if (input.totalPaise === 0 && input.costPaise === 0) {
    return { journalEntryId: null, journalNumber: null, statements: [] };
  }

  const { taxLines, gstTaxEntries } = buildOutputGstLinesAndEntry({
    side: "credit",
    taxEvent: "sale_invoice",
    documentNumber: `GST-${input.saleNumber}`,
    documentDate: input.entryDate,
    sellerGstin: input.sellerGstin,
    counterpartyGstin: input.buyerGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    taxablePaise: input.subtotalPaise,
    cgstPaise: input.cgstPaise,
    sgstPaise: input.sgstPaise,
    igstPaise: input.igstPaise,
    taxPaise: input.taxPaise,
    lineMemoPrefix: `POS ${input.saleNumber}`,
  });

  const lines: JournalLineInput[] = [];
  if (input.totalPaise > 0) {
    const assetCode = posPaymentAssetAccountCode(input.paymentMode);
    lines.push({
      accountCode: assetCode,
      debitPaise: input.totalPaise,
      creditPaise: 0,
      ...(assetCode === "1210"
        ? { partyType: "customer" as const, partyId: input.customerProfileId! }
        : {}),
      lineMemo: `POS receipt ${input.saleNumber} (${input.paymentMode})`,
    });
  }
  if (input.subtotalPaise > 0) {
    lines.push({
      accountCode: "4120",
      debitPaise: 0,
      creditPaise: input.subtotalPaise,
      lineMemo: `Counter POS sales ${input.saleNumber}`,
    });
  }
  lines.push(...taxLines);
  if (input.costPaise > 0) {
    lines.push(
      {
        accountCode: "5011",
        debitPaise: input.costPaise,
        creditPaise: 0,
        lineMemo: `COGS for POS sale ${input.saleNumber}`,
      },
      {
        accountCode: "1310",
        debitPaise: 0,
        creditPaise: input.costPaise,
        lineMemo: `Inventory reduction for POS sale ${input.saleNumber}`,
      },
    );
  }

  const keySuffix = input.idempotencyKey ? input.idempotencyKey : `sale:${input.saleId}`;
  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:pos:${input.saleId}:${keySuffix}`.slice(0, 128),
    narration: `POS sale ${input.saleNumber} (${input.paymentMode}, ${input.customerName})`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines,
    source: {
      sourceTable: "offline_sales",
      sourceId: input.saleId,
      postingEvent: "offline_sale_completed",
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
 * Prepares balanced GL statements for a customer credit receivable collection (`customer_credit_collections`).
 */
export async function prepareCustomerCreditCollectionGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  collectionId: number;
  collectionNumber: string;
  collectionDate: string;
  customerProfileId: number;
  saleNumber: string;
  paymentMode: "cash" | "upi" | "card" | "bank_transfer";
  amountPaise: number;
  referenceNumber: string;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (!Number.isInteger(input.customerProfileId) || input.customerProfileId < 1) {
    throw new GlDomainError("Customer profile identity is required for credit collection GL posting", 400, "customer_ar_party_required");
  }
  const debitCode = posPaymentAssetAccountCode(input.paymentMode);
  const keySuffix = input.idempotencyKey ? input.idempotencyKey : `col:${input.collectionId}`;
  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.collectionDate,
    entryType: "system_posting",
    idempotencyKey: `gl:ar-col:${input.collectionId}:${keySuffix}`.slice(0, 128),
    narration: `Customer credit collection ${input.collectionNumber} for ${input.saleNumber}${input.referenceNumber ? ` (${input.referenceNumber})` : ""}`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: debitCode,
        debitPaise: input.amountPaise,
        creditPaise: 0,
        lineMemo: `Receipt ${input.collectionNumber} (${input.paymentMode})`,
      },
      {
        accountCode: "1210",
        debitPaise: 0,
        creditPaise: input.amountPaise,
        partyType: "customer",
        partyId: input.customerProfileId,
        lineMemo: `AR settled for ${input.saleNumber}`,
      },
    ],
    source: {
      sourceTable: "customer_credit_collections",
      sourceId: input.collectionId,
      postingEvent: "customer_credit_collected",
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
 * Prepares balanced dual-scope GL statements for an online prepaid Razorpay capture (`orders`, `RZP-OD-03` Option A):
 * - Platform: `Dr 1110` Razorpay Clearing / `Cr 2200` Inter-Entity Settlement Clearing (`totalPaise`)
 * - Vendor:   `Dr 2200` Inter-Entity Settlement Clearing / `Cr 2110` Customer Advances (`totalPaise`)
 * Validates BOTH platform and vendor `open`/`soft_closed` accounting periods and commits atomically.
 */
export async function prepareOnlinePaymentCaptureGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  orderId: number;
  orderNumber: string;
  entryDate: string;
  totalPaise: number;
  paymentId: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  await assertPlatformGlActive(input.db, input.entryDate);
  const platformPeriod = await resolvePeriodForDate(input.db, {
    entityScope: "platform",
    vendorId: null,
    entryDate: input.entryDate,
  });
  assertPeriodAllowsEntryType(platformPeriod, "system_posting", input.entryDate);

  const platformPrepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "platform",
    vendorId: null,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:online-cap:platform:${input.orderId}:${input.paymentId}`.slice(0, 128),
    narration: `Online payment capture for ${input.orderNumber} (${input.paymentId}, platform clearing)`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: "1110",
        debitPaise: input.totalPaise,
        creditPaise: 0,
        lineMemo: `Razorpay capture ${input.paymentId}`,
      },
      {
        accountCode: "2200",
        debitPaise: 0,
        creditPaise: input.totalPaise,
        lineMemo: `Inter-entity payable to vendor #${input.vendorId} for ${input.orderNumber}`,
      },
    ],
    source: {
      sourceTable: "orders",
      sourceId: input.orderId,
      postingEvent: "online_payment_capture",
    },
    requestId: input.requestId,
  });

  const vendorPrepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:online-cap:vendor:${input.orderId}:${input.paymentId}`.slice(0, 128),
    narration: `Online payment capture for ${input.orderNumber} (${input.paymentId}, vendor)`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: "2200",
        debitPaise: input.totalPaise,
        creditPaise: 0,
        lineMemo: `Prepaid order receivable from platform clearing (${input.orderNumber})`,
      },
      {
        accountCode: "2110",
        debitPaise: 0,
        creditPaise: input.totalPaise,
        lineMemo: `Customer advance for ${input.orderNumber}`,
      },
    ],
    source: {
      sourceTable: "orders",
      sourceId: input.orderId,
      postingEvent: "online_payment_capture_vendor",
    },
    requestId: input.requestId,
  });

  if (platformPrepared.replayed && vendorPrepared.replayed) {
    return {
      journalEntryId: vendorPrepared.detail.journalEntry.id,
      journalNumber: vendorPrepared.detail.journalEntry.journalNumber,
      statements: [],
    };
  }
  if (platformPrepared.replayed || vendorPrepared.replayed) {
    throw new GlDomainError(
      "Partial dual-entity online capture journal state detected; manual inspection required",
      409,
      "online_dual_journal_mismatch",
    );
  }
  return {
    journalEntryId: vendorPrepared.journalId,
    journalNumber: vendorPrepared.journalNumber,
    statements: [...platformPrepared.statements, ...vendorPrepared.statements],
  };
}

/**
 * Prepares balanced GL statements for a delivered prepaid online order:
 * - Dr `2110` Customer Advances (`totalPaise`)
 * - Cr `4110` Online Sales (`subtotalPaise`), Cr `2310/2320/2330` Output GST, Cr `4310` Delivery Fee Income (`deliveryFeePaise`)
 * - Dr `5011` COGS / Cr `1310` Saleable Inventory (`costPaise` if > 0)
 * - Plus `gst_tax_ledger` (`output` / `sale_invoice`).
 */
export async function prepareOnlineOrderDeliveryGlStatements(input: {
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
  if (input.subtotalPaise + input.taxPaise + input.deliveryFeePaise !== input.totalPaise) {
    throw new GlDomainError("Online order subtotal, GST, and delivery fee must equal order total", 409, "order_total_mismatch");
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
      accountCode: "2110",
      debitPaise: input.totalPaise,
      creditPaise: 0,
      lineMemo: `Advance recognized on delivery of ${input.orderNumber}`,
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
        lineMemo: `COGS for online order ${input.orderNumber}`,
      },
      {
        accountCode: "1310",
        debitPaise: 0,
        creditPaise: input.costPaise,
        lineMemo: `Inventory reduction for online order ${input.orderNumber}`,
      },
    );
  }

  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:online-del:${input.orderId}`.slice(0, 128),
    narration: `Online order delivered ${input.orderNumber}`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines,
    source: {
      sourceTable: "orders",
      sourceId: input.orderId,
      postingEvent: "online_order_delivered",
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
 * Prepares balanced GL statements for a post-delivery item sales return (`sales_returns`):
 * - Dr `4210` (online) or `4220` (offline) Sales Returns + Dr `2310/2320/2330` Output GST
 * - Cr `1210` Customer AR (`receivableOffsetPaise`, if credit POS sale) + Cr `2120` Customer Refunds Payable
 * - Reverses COGS (`Cr 5011`) into `1310` Saleable Inventory if saleable, OR into `1320` Quarantine
 *   with immediate impairment (`Dr 5110/5120`, `Cr 1320`) when damaged/expired.
 * - Section 17(5)(h) ITC reversal (`5130`/`151x`) remains deferred per `OD-06`.
 */
export async function prepareSalesReturnGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  returnId: number;
  returnNumber: string;
  creditNoteNumber: string;
  entryDate: string;
  sourceType: "online" | "offline";
  condition: "sealed" | "unopened" | "damaged" | "expired";
  saleable: boolean;
  sellerGstin: string;
  counterpartyGstin: string;
  placeOfSupplyStateCode: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxPaise: number;
  refundPaise: number;
  receivableOffsetPaise: number;
  customerProfileId: number | null;
  costPaise: number;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (input.taxablePaise + input.taxPaise !== input.refundPaise) {
    throw new GlDomainError("Sales return taxable value plus GST must equal refund amount", 409, "sales_return_amount_mismatch");
  }
  const customerRefundCreditPaise = input.refundPaise - input.receivableOffsetPaise;
  if (customerRefundCreditPaise < 0) {
    throw new GlDomainError("Receivable offset cannot exceed sales return total", 409, "sales_return_offset_invalid");
  }
  if (input.receivableOffsetPaise > 0 && (!Number.isInteger(input.customerProfileId) || (input.customerProfileId ?? 0) < 1)) {
    throw new GlDomainError("Customer profile identity is required to offset AR on sales return", 400, "customer_ar_party_required");
  }
  if (input.refundPaise === 0 && input.costPaise === 0) {
    return { journalEntryId: null, journalNumber: null, statements: [] };
  }

  const { taxLines, gstTaxEntries } = buildOutputGstLinesAndEntry({
    side: "debit",
    taxEvent: "credit_note_sale",
    documentNumber: input.creditNoteNumber,
    documentDate: input.entryDate,
    sellerGstin: input.sellerGstin,
    counterpartyGstin: input.counterpartyGstin,
    placeOfSupplyStateCode: input.placeOfSupplyStateCode,
    taxablePaise: input.taxablePaise,
    cgstPaise: input.cgstPaise,
    sgstPaise: input.sgstPaise,
    igstPaise: input.igstPaise,
    taxPaise: input.taxPaise,
    lineMemoPrefix: `Credit note ${input.creditNoteNumber}`,
  });

  const lines: JournalLineInput[] = [];
  if (input.taxablePaise > 0) {
    lines.push({
      accountCode: input.sourceType === "online" ? "4210" : "4220",
      debitPaise: input.taxablePaise,
      creditPaise: 0,
      lineMemo: `Sales return ${input.creditNoteNumber}`,
    });
  }
  lines.push(...taxLines);
  if (input.receivableOffsetPaise > 0) {
    lines.push({
      accountCode: "1210",
      debitPaise: 0,
      creditPaise: input.receivableOffsetPaise,
      partyType: "customer",
      partyId: input.customerProfileId!,
      lineMemo: `Customer AR reduced by ${input.creditNoteNumber}`,
    });
  }
  if (customerRefundCreditPaise > 0) {
    lines.push({
      accountCode: "2120",
      debitPaise: 0,
      creditPaise: customerRefundCreditPaise,
      lineMemo: `Refund payable for ${input.creditNoteNumber}`,
    });
  }

  if (input.costPaise > 0) {
    if (input.saleable) {
      lines.push(
        {
          accountCode: "1310",
          debitPaise: input.costPaise,
          creditPaise: 0,
          lineMemo: `Restocked saleable return ${input.returnNumber}`,
        },
        {
          accountCode: "5011",
          debitPaise: 0,
          creditPaise: input.costPaise,
          lineMemo: `COGS reversed for restocked return ${input.returnNumber}`,
        },
      );
    } else {
      const lossCode = input.condition === "expired" ? "5120" : "5110";
      lines.push(
        {
          accountCode: "1320",
          debitPaise: input.costPaise,
          creditPaise: 0,
          lineMemo: `Quarantined return intake ${input.returnNumber}`,
        },
        {
          accountCode: "5011",
          debitPaise: 0,
          creditPaise: input.costPaise,
          lineMemo: `COGS reversed for returned stock ${input.returnNumber}`,
        },
        {
          accountCode: lossCode,
          debitPaise: input.costPaise,
          creditPaise: 0,
          lineMemo: `Immediate impairment of non-saleable return ${input.returnNumber} (${input.condition})`,
        },
        {
          accountCode: "1320",
          debitPaise: 0,
          creditPaise: input.costPaise,
          lineMemo: `Quarantined return impairment ${input.returnNumber}`,
        },
      );
    }
  }

  const keySuffix = input.idempotencyKey ? input.idempotencyKey : `ret:${input.returnId}`;
  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:sret:${input.returnId}:${keySuffix}`.slice(0, 128),
    narration: `Sales return ${input.returnNumber} (${input.creditNoteNumber})`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines,
    source: {
      sourceTable: "sales_returns",
      sourceId: input.returnId,
      postingEvent: "sales_return_completed",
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
 * Prepares balanced GL statements for an offline counter refund payout (`refund_payouts`).
 */
export async function prepareOfflineRefundPayoutGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  payoutId: number;
  payoutNumber: string;
  payoutDate: string;
  returnNumber: string;
  paymentMode: "cash" | "upi" | "card" | "bank_transfer";
  amountPaise: number;
  referenceNumber: string;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  const creditCode = posPaymentAssetAccountCode(input.paymentMode);
  const keySuffix = input.idempotencyKey ? input.idempotencyKey : `payout:${input.payoutId}`;
  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.payoutDate,
    entryType: "system_posting",
    idempotencyKey: `gl:rpout:${input.payoutId}:${keySuffix}`.slice(0, 128),
    narration: `Counter refund payout ${input.payoutNumber} for ${input.returnNumber}${input.referenceNumber ? ` (${input.referenceNumber})` : ""}`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: "2120",
        debitPaise: input.amountPaise,
        creditPaise: 0,
        lineMemo: `Customer refund settled (${input.payoutNumber})`,
      },
      {
        accountCode: creditCode,
        debitPaise: 0,
        creditPaise: input.amountPaise,
        lineMemo: `Payout ${input.payoutNumber} (${input.paymentMode})`,
      },
    ],
    source: {
      sourceTable: "refund_payouts",
      sourceId: input.payoutId,
      postingEvent: "refund_payout_completed",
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
 * Prepares balanced dual-scope GL statements for a processed Razorpay provider refund (`payment_refunds`, `RZP-OD-03` Option A):
 * - Vendor:   `Dr 2110|2120` Customer Advance / Refund Payable / `Cr 2200` Inter-Entity Settlement Clearing
 * - Platform: `Dr 2200` Inter-Entity Settlement Clearing / `Cr 1110` Razorpay Clearing
 * Validates BOTH vendor and platform accounting periods and commits atomically.
 */
export async function prepareOnlineProviderRefundGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  refundId: number;
  refundReceipt: string;
  orderNumber: string;
  entryDate: string;
  kind: "pre_delivery_cancel" | "linked_sales_return";
  amountPaise: number;
  providerRefundId: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  await assertPlatformGlActive(input.db, input.entryDate);
  const platformPeriod = await resolvePeriodForDate(input.db, {
    entityScope: "platform",
    vendorId: null,
    entryDate: input.entryDate,
  });
  assertPeriodAllowsEntryType(platformPeriod, "system_posting", input.entryDate);

  const debitAccount = input.kind === "linked_sales_return" ? "2120" : "2110";
  const debitMemo = input.kind === "linked_sales_return"
    ? `Refund settled for linked sales return (${input.refundReceipt})`
    : `Pre-delivery cancellation refund (${input.refundReceipt})`;

  const vendorPrepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:rzp-ref:vendor:${input.refundId}:${input.providerRefundId || input.refundReceipt}`.slice(0, 128),
    narration: `Online refund ${input.refundReceipt} for ${input.orderNumber} (vendor)`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: debitAccount,
        debitPaise: input.amountPaise,
        creditPaise: 0,
        lineMemo: debitMemo,
      },
      {
        accountCode: "2200",
        debitPaise: 0,
        creditPaise: input.amountPaise,
        lineMemo: `Inter-entity refund payable via Razorpay (${input.providerRefundId || input.refundReceipt})`,
      },
    ],
    source: {
      sourceTable: "payment_refunds",
      sourceId: input.refundId,
      postingEvent: "provider_refund_processed",
    },
    requestId: input.requestId,
  });

  const platformPrepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "platform",
    vendorId: null,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:rzp-ref:platform:${input.refundId}:${input.providerRefundId || input.refundReceipt}`.slice(0, 128),
    narration: `Online refund ${input.refundReceipt} for ${input.orderNumber} (platform clearing)`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: "2200",
        debitPaise: input.amountPaise,
        creditPaise: 0,
        lineMemo: `Inter-entity refund recovery from vendor #${input.vendorId} (${input.refundReceipt})`,
      },
      {
        accountCode: "1110",
        debitPaise: 0,
        creditPaise: input.amountPaise,
        lineMemo: `Razorpay refund ${input.providerRefundId || input.refundReceipt}`,
      },
    ],
    source: {
      sourceTable: "payment_refunds",
      sourceId: input.refundId,
      postingEvent: "provider_refund_processed_platform",
    },
    requestId: input.requestId,
  });

  if (vendorPrepared.replayed && platformPrepared.replayed) {
    return {
      journalEntryId: vendorPrepared.detail.journalEntry.id,
      journalNumber: vendorPrepared.detail.journalEntry.journalNumber,
      statements: [],
    };
  }
  if (vendorPrepared.replayed || platformPrepared.replayed) {
    throw new GlDomainError(
      "Partial dual-entity online refund journal state detected; manual inspection required",
      409,
      "online_dual_journal_mismatch",
    );
  }
  return {
    journalEntryId: vendorPrepared.journalId,
    journalNumber: vendorPrepared.journalNumber,
    statements: [...vendorPrepared.statements, ...platformPrepared.statements],
  };
}
