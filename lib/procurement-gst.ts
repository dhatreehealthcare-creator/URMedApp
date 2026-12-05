import { GlDomainError } from "./gl-shared.ts";

export type ProcurementSupplyType = "" | "intrastate" | "interstate";

export type ResolvedProcurementTaxContext = {
  supplierGstin: string;
  vendorGstin: string;
  placeOfSupplyStateCode: string;
  supplyType: ProcurementSupplyType;
};

export type GstSplitAmounts = {
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
};

const VALID_STATE_CODE_RE = /^(0[1-9]|[12][0-9]|3[0-8]|9[679])$/;
const VALID_GSTIN_RE = /^(0[1-9]|[12][0-9]|3[0-8]|9[679])[A-Z0-9]{13}$/;

export function normalizeGstin(value: string | null | undefined): string {
  return String(value ?? "").trim().toUpperCase();
}

export function normalizeStateCode(value: string | null | undefined): string {
  const clean = String(value ?? "").trim();
  return VALID_STATE_CODE_RE.test(clean) ? clean : "";
}

export function extractGstinStateCode(gstin: string | null | undefined): string {
  const clean = normalizeGstin(gstin);
  if (!VALID_GSTIN_RE.test(clean)) return "";
  return clean.slice(0, 2);
}

/**
 * Resolves supplier GSTIN, place-of-supply state code, and GST supply type without ever
 * fabricating missing tax metadata. When `requireForGl` is true and `taxPaise > 0`, throws 409
 * if counterparty GSTIN, state code, or supply type cannot be reliably established.
 */
export function resolveProcurementTaxContext(input: {
  supplierGstin?: string | null;
  vendorGstin?: string | null;
  placeOfSupplyStateCode?: string | null;
  supplyType?: string | null;
  taxPaise?: number;
  requireForGl?: boolean;
}): ResolvedProcurementTaxContext {
  const supplierGstin = normalizeGstin(input.supplierGstin);
  const vendorGstin = normalizeGstin(input.vendorGstin);
  const explicitSupplyType = String(input.supplyType ?? "").trim().toLowerCase();
  if (explicitSupplyType !== "" && explicitSupplyType !== "intrastate" && explicitSupplyType !== "interstate") {
    throw new GlDomainError("Supply type must be intrastate or interstate", 400, "invalid_supply_type");
  }

  const rawPos = String(input.placeOfSupplyStateCode ?? "").trim();
  if (rawPos !== "" && !normalizeStateCode(rawPos)) {
    throw new GlDomainError("Place-of-supply state code must be a valid 2-digit GST state code", 400, "invalid_place_of_supply");
  }

  if (supplierGstin !== "" && !extractGstinStateCode(supplierGstin)) {
    if (input.requireForGl && (input.taxPaise ?? 0) > 0) {
      throw new GlDomainError("Supplier GSTIN format is invalid for GST ledger posting", 409, "invalid_supplier_gstin");
    }
  }

  const supplierState = extractGstinStateCode(supplierGstin);
  const vendorState = extractGstinStateCode(vendorGstin);
  const placeOfSupplyStateCode = normalizeStateCode(rawPos) || vendorState;

  let supplyType: ProcurementSupplyType = "";
  if (explicitSupplyType === "intrastate" || explicitSupplyType === "interstate") {
    if (supplierState && placeOfSupplyStateCode) {
      const expected = supplierState === placeOfSupplyStateCode ? "intrastate" : "interstate";
      if (expected !== explicitSupplyType) {
        throw new GlDomainError(
          `Explicit supplyType (${explicitSupplyType}) conflicts with supplier state (${supplierState}) and place of supply (${placeOfSupplyStateCode})`,
          409,
          "gst_supply_type_mismatch",
        );
      }
    }
    supplyType = explicitSupplyType;
  } else if (supplierState && placeOfSupplyStateCode) {
    supplyType = supplierState === placeOfSupplyStateCode ? "intrastate" : "interstate";
  }

  if (input.requireForGl && (input.taxPaise ?? 0) > 0) {
    if (!supplierState || !placeOfSupplyStateCode || !supplyType) {
      throw new GlDomainError(
        "Valid supplier GSTIN, vendor/place-of-supply state code, and GST supply type are required before posting GST to the General Ledger",
        409,
        "missing_procurement_gst_classification",
      );
    }
  }

  return {
    supplierGstin,
    vendorGstin,
    placeOfSupplyStateCode,
    supplyType,
  };
}

/**
 * Splits total GST tax paise into CGST/SGST (`intrastate`) or IGST (`interstate`).
 * Never invents a split when `supplyType` is unknown/empty.
 */
export function splitTaxPaiseBySupplyType(taxPaise: number, supplyType: ProcurementSupplyType): GstSplitAmounts {
  if (!Number.isInteger(taxPaise) || taxPaise < 0) {
    throw new GlDomainError("Tax amount in paise must be a non-negative integer", 400, "invalid_tax_paise");
  }
  if (taxPaise === 0 || supplyType === "") {
    return { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  }
  if (supplyType === "intrastate") {
    const cgstPaise = Math.floor(taxPaise / 2);
    const sgstPaise = taxPaise - cgstPaise;
    return { cgstPaise, sgstPaise, igstPaise: 0 };
  }
  return { cgstPaise: 0, sgstPaise: 0, igstPaise: taxPaise };
}

/**
 * Resolves exact CGST/SGST/IGST amounts for a document line or proportional delta from either
 * pre-computed order-line splits or `taxPaise` + `supplyType`, ensuring `cgst + sgst + igst === taxPaise`
 * whenever tax > 0 in GL mode.
 */
export function resolveLineGstSplit(input: {
  taxPaise: number;
  supplyType: ProcurementSupplyType;
  sourceTotalTaxPaise?: number;
  sourceCgstPaise?: number;
  sourceSgstPaise?: number;
  sourceIgstPaise?: number;
}): GstSplitAmounts {
  if (input.taxPaise <= 0 || input.supplyType === "") {
    return { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  }
  const sourceTotal = input.sourceTotalTaxPaise ?? 0;
  const sourceSplitSum = (input.sourceCgstPaise ?? 0) + (input.sourceSgstPaise ?? 0) + (input.sourceIgstPaise ?? 0);
  if (sourceTotal > 0 && sourceSplitSum === sourceTotal && input.taxPaise === sourceTotal) {
    return {
      cgstPaise: input.sourceCgstPaise ?? 0,
      sgstPaise: input.sourceSgstPaise ?? 0,
      igstPaise: input.sourceIgstPaise ?? 0,
    };
  }
  return splitTaxPaiseBySupplyType(input.taxPaise, input.supplyType);
}
