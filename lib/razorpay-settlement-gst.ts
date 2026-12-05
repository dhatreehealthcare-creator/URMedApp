import { GlDomainError } from "./gl-shared.ts";
import { extractGstinStateCode, normalizeGstin, normalizeStateCode } from "./procurement-gst.ts";

export type FeeGstSupplyType = "" | "intrastate" | "interstate";
export type FeeGstTaxMode =
  | "none"
  | "unknown"
  | "provisional_igst_1523"
  | "provisional_cgst_sgst_1521_1522";

export type FeeGstClassificationResult = {
  supplierGstin: string;
  supplierStateCode: string;
  supplyType: FeeGstSupplyType;
  gstTaxMode: FeeGstTaxMode;
  cgstFeePaise: number;
  sgstFeePaise: number;
  igstFeePaise: number;
  gstr2bStatus: "not_applicable" | "pending_gstr2b";
  gstException: null | {
    exceptionType: "missing_gst_evidence" | "tax_classification_unavailable";
    reason: string;
  };
};

/**
 * Classifies Razorpay MDR processing fee GST against platform registration (`36` Telangana)
 * using authoritative supplier GSTIN and tax evidence only.
 * Never fabricates supplier GSTIN or CGST/SGST splits when evidence is unavailable.
 */
export function resolveSettlementFeeGstClassification(input: {
  platformStateCode?: string | null;
  supplierGstin?: string | null;
  feeTaxPaise: number;
  cgstFeePaise?: number | null;
  sgstFeePaise?: number | null;
  igstFeePaise?: number | null;
}): FeeGstClassificationResult {
  const platformState = normalizeStateCode(input.platformStateCode) || "36";
  if (!Number.isInteger(input.feeTaxPaise) || input.feeTaxPaise < 0) {
    throw new GlDomainError("Settlement fee tax must be a non-negative integer", 400, "invalid_fee_tax_paise");
  }

  const normalizedGstin = normalizeGstin(input.supplierGstin);
  const supplierState = extractGstinStateCode(normalizedGstin);

  if (input.feeTaxPaise === 0) {
    const providedAny = Number(input.cgstFeePaise ?? 0) + Number(input.sgstFeePaise ?? 0) + Number(input.igstFeePaise ?? 0);
    if (providedAny !== 0) {
      throw new GlDomainError("GST tax component split must be zero when fee tax is 0", 400, "gst_split_mismatch");
    }
    return {
      supplierGstin: normalizedGstin,
      supplierStateCode: supplierState,
      supplyType: supplierState ? (supplierState === platformState ? "intrastate" : "interstate") : "",
      gstTaxMode: "none",
      cgstFeePaise: 0,
      sgstFeePaise: 0,
      igstFeePaise: 0,
      gstr2bStatus: "not_applicable",
      gstException: null,
    };
  }

  if (!normalizedGstin || !supplierState) {
    return {
      supplierGstin: "",
      supplierStateCode: "",
      supplyType: "",
      gstTaxMode: "unknown",
      cgstFeePaise: 0,
      sgstFeePaise: 0,
      igstFeePaise: 0,
      gstr2bStatus: "pending_gstr2b",
      gstException: {
        exceptionType: "missing_gst_evidence",
        reason: "Authoritative Razorpay supplier GSTIN is required before classifying MDR fee GST",
      },
    };
  }

  const hasExplicitCgst = input.cgstFeePaise !== undefined && input.cgstFeePaise !== null;
  const hasExplicitSgst = input.sgstFeePaise !== undefined && input.sgstFeePaise !== null;
  const hasExplicitIgst = input.igstFeePaise !== undefined && input.igstFeePaise !== null;
  const cgst = Number(input.cgstFeePaise ?? 0);
  const sgst = Number(input.sgstFeePaise ?? 0);
  const igst = Number(input.igstFeePaise ?? 0);
  for (const [label, amt] of [
    ["cgstFeePaise", cgst],
    ["sgstFeePaise", sgst],
    ["igstFeePaise", igst],
  ] as const) {
    if (!Number.isInteger(amt) || amt < 0) {
      throw new GlDomainError(`${label} must be a non-negative integer`, 400, "invalid_fee_gst_split");
    }
  }

  if (supplierState !== platformState) {
    // Inter-state (e.g., Razorpay Karnataka '29' -> Platform Telangana '36'): IGST 1523.
    if (cgst > 0 || sgst > 0) {
      return {
        supplierGstin: normalizedGstin,
        supplierStateCode: supplierState,
        supplyType: "interstate",
        gstTaxMode: "unknown",
        cgstFeePaise: 0,
        sgstFeePaise: 0,
        igstFeePaise: 0,
        gstr2bStatus: "pending_gstr2b",
        gstException: {
          exceptionType: "tax_classification_unavailable",
          reason: `Supplier GSTIN state ${supplierState} differs from platform state ${platformState}; CGST/SGST cannot apply to interstate supply`,
        },
      };
    }
    if (hasExplicitIgst && igst !== input.feeTaxPaise) {
      return {
        supplierGstin: normalizedGstin,
        supplierStateCode: supplierState,
        supplyType: "interstate",
        gstTaxMode: "unknown",
        cgstFeePaise: 0,
        sgstFeePaise: 0,
        igstFeePaise: 0,
        gstr2bStatus: "pending_gstr2b",
        gstException: {
          exceptionType: "tax_classification_unavailable",
          reason: `Explicit IGST (${igst} paise) does not match settlement fee tax (${input.feeTaxPaise} paise)`,
        },
      };
    }
    return {
      supplierGstin: normalizedGstin,
      supplierStateCode: supplierState,
      supplyType: "interstate",
      gstTaxMode: "provisional_igst_1523",
      cgstFeePaise: 0,
      sgstFeePaise: 0,
      igstFeePaise: input.feeTaxPaise,
      gstr2bStatus: "pending_gstr2b",
      gstException: null,
    };
  }

  // Intra-state (Supplier state === Platform state '36' Telangana): requires verified CGST/SGST split.
  if (igst > 0) {
    return {
      supplierGstin: normalizedGstin,
      supplierStateCode: supplierState,
      supplyType: "intrastate",
      gstTaxMode: "unknown",
      cgstFeePaise: 0,
      sgstFeePaise: 0,
      igstFeePaise: 0,
      gstr2bStatus: "pending_gstr2b",
      gstException: {
        exceptionType: "tax_classification_unavailable",
        reason: `Supplier GSTIN state ${supplierState} matches platform state ${platformState}; IGST is invalid for intrastate supply`,
      },
    };
  }

  if (!hasExplicitCgst || !hasExplicitSgst || cgst <= 0 || sgst <= 0 || cgst + sgst !== input.feeTaxPaise) {
    return {
      supplierGstin: normalizedGstin,
      supplierStateCode: supplierState,
      supplyType: "intrastate",
      gstTaxMode: "unknown",
      cgstFeePaise: 0,
      sgstFeePaise: 0,
      igstFeePaise: 0,
      gstr2bStatus: "pending_gstr2b",
      gstException: {
        exceptionType: "tax_classification_unavailable",
        reason: `Intrastate supplier (${supplierState}) requires explicit verified CGST and SGST breakdown totaling ${input.feeTaxPaise} paise`,
      },
    };
  }

  return {
    supplierGstin: normalizedGstin,
    supplierStateCode: supplierState,
    supplyType: "intrastate",
    gstTaxMode: "provisional_cgst_sgst_1521_1522",
    cgstFeePaise: cgst,
    sgstFeePaise: sgst,
    igstFeePaise: 0,
    gstr2bStatus: "pending_gstr2b",
    gstException: null,
  };
}
