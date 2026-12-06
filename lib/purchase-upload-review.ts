import type { CatalogMatchSuggestion, PurchaseDocumentType } from "./purchase-ocr.ts";

export type PurchaseReviewLineState = {
  key: string;
  itemName: string;
  composition: string;
  strength: string;
  dosageForm: string;
  packSize: string;
  legacyId: number | null;
  matchedProductId: number | null;
  matchedName: string;
  matchConfidence: "exact" | "fuzzy" | "manual";
  confirmedMatch: boolean;
  catalogMatches: CatalogMatchSuggestion[];
  batchNumber: string;
  expiryDate: string;
  manufacturingDate: string;
  orderedPackCount: number;
  unitsPerPack: number;
  packLabel: string;
  receivedPackCount: number;
  physicalReceivedUnits: number;
  freeQuantity: number;
  purchasePrice: string;
  salePrice: string;
  mrp: string;
  gstPercent: string;
  discountRupees: string;
  confidence: string;
};

export type ComputedLineAmounts = {
  orderedUnits: number;
  taxablePaise: number;
  taxPaise: number;
  lineTotalPaise: number;
};

export function toPaise(rupees: string | number): number {
  const numeric = Number(rupees);
  if (!Number.isFinite(numeric) || numeric < 0) return 0;
  return Math.round(numeric * 100);
}

export function computePurchaseReviewLineTotals(line: {
  orderedPackCount: number;
  unitsPerPack: number;
  purchasePrice: string;
  discountRupees: string;
  gstPercent: string;
}): ComputedLineAmounts {
  const orderedUnits = Math.max(1, Math.round(Number(line.orderedPackCount) || 0) * Math.max(1, Math.round(Number(line.unitsPerPack) || 1)));
  const unitRatePaise = toPaise(line.purchasePrice);
  const discountPaise = toPaise(line.discountRupees);
  const taxablePaise = Math.max(0, unitRatePaise * orderedUnits - discountPaise);
  const gst = Math.max(0, Number(line.gstPercent) || 0);
  const taxPaise = Math.round((taxablePaise * gst) / 100);
  return {
    orderedUnits,
    taxablePaise,
    taxPaise,
    lineTotalPaise: taxablePaise + taxPaise,
  };
}

export function computeReviewTotals(
  lines: PurchaseReviewLineState[],
  extracted?: { grandTotalRupees?: string },
) {
  let subtotalPaise = 0;
  let taxPaise = 0;
  let grandTotalPaise = 0;
  for (const line of lines) {
    const calc = computePurchaseReviewLineTotals(line);
    subtotalPaise += calc.taxablePaise;
    taxPaise += calc.taxPaise;
    grandTotalPaise += calc.lineTotalPaise;
  }
  const extractedGrandPaise = extracted?.grandTotalRupees ? toPaise(extracted.grandTotalRupees) : 0;
  const variancePaise = extractedGrandPaise > 0 ? Math.abs(grandTotalPaise - extractedGrandPaise) : 0;
  return {
    subtotalPaise,
    taxPaise,
    grandTotalPaise,
    extractedGrandPaise,
    variancePaise,
    hasTotalVariance: variancePaise > 100,
  };
}

export function detectReviewLineIssues(
  line: PurchaseReviewLineState,
  referenceDate = new Date().toISOString().slice(0, 10),
): string[] {
  const issues: string[] = [];
  if (!line.legacyId) {
    issues.push("Medicine match required");
  } else if (!line.confirmedMatch && line.matchConfidence !== "exact") {
    issues.push("Confirm uncertain medicine match");
  }
  if (!line.batchNumber.trim()) issues.push("Batch number missing");
  if (!line.expiryDate) {
    issues.push("Expiry date missing");
  } else if (line.expiryDate <= referenceDate) {
    issues.push("Expiry must be a future date");
  }
  const purchasePaise = toPaise(line.purchasePrice);
  const salePaise = toPaise(line.salePrice || line.mrp);
  const mrpPaise = toPaise(line.mrp || line.salePrice);
  if (purchasePaise <= 0) issues.push("Purchase rate missing");
  if (salePaise <= 0) issues.push("Sale/MRP price missing");
  if (mrpPaise > 0 && salePaise > mrpPaise) issues.push("Sale price exceeds MRP");
  const orderedUnits = Math.max(1, line.orderedPackCount * Math.max(1, line.unitsPerPack));
  if (line.physicalReceivedUnits > orderedUnits) {
    issues.push("Received exceeds ordered units");
  }
  return issues;
}

export function buildOcrCorrectionsSummary(input: {
  initialOcr: {
    documentType?: PurchaseDocumentType;
    invoiceNumber?: string;
    invoiceDate?: string;
    purchaseOrderNumber?: string;
    poDate?: string;
    supplierName?: string;
    linesCount?: number;
  } | null;
  reviewedHeader: {
    documentType: PurchaseDocumentType;
    invoiceNumber: string;
    invoiceDate: string;
    poReferenceNumber: string;
    poDate: string;
    supplierId: string;
    branchId: number;
  };
  reviewedLines: PurchaseReviewLineState[];
}) {
  const { initialOcr, reviewedHeader, reviewedLines } = input;
  const correctedHeaderFields: string[] = [];
  if (initialOcr) {
    if (initialOcr.documentType && initialOcr.documentType !== reviewedHeader.documentType) {
      correctedHeaderFields.push("documentType");
    }
    if ((initialOcr.invoiceNumber ?? "") !== reviewedHeader.invoiceNumber.trim().toUpperCase()) {
      correctedHeaderFields.push("invoiceNumber");
    }
    if ((initialOcr.invoiceDate ?? "") !== reviewedHeader.invoiceDate) {
      correctedHeaderFields.push("invoiceDate");
    }
    if ((initialOcr.purchaseOrderNumber ?? "") !== reviewedHeader.poReferenceNumber.trim().toUpperCase()) {
      correctedHeaderFields.push("poReferenceNumber");
    }
    if ((initialOcr.poDate ?? "") !== reviewedHeader.poDate) {
      correctedHeaderFields.push("poDate");
    }
  }
  return {
    initialDocumentType: initialOcr?.documentType ?? reviewedHeader.documentType,
    initialInvoiceNumber: initialOcr?.invoiceNumber ?? "",
    initialInvoiceDate: initialOcr?.invoiceDate ?? "",
    initialLineCount: initialOcr?.linesCount ?? 0,
    correctedHeaderFields,
    reviewedLineCount: reviewedLines.length,
    confirmedMatches: reviewedLines.filter((l) => Boolean(l.legacyId && l.confirmedMatch)).length,
    verifiedAt: new Date().toISOString(),
  };
}
