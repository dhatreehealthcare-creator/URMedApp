import type { CatalogMedicineSuggestion } from "./medicine-catalog-search";

const DRUG_SCHEDULES = ["UNCLASSIFIED", "OTC", "G", "H", "H1", "X", "NDPS"];
const GST_PERCENTS = [0, 5, 12, 18, 28];

function parseComposition(composition: string) {
  const firstIngredient = composition.split(",")[0]?.trim() ?? "";
  const match = firstIngredient.match(/^(.*?)\(([\d.]+)\s*([a-zA-Z/%][a-zA-Z/% ]*?)\s*\)\s*$/);
  if (match) {
    return { genericName: match[1].trim(), strengthValue: match[2], strengthUnit: match[3] };
  }
  return { genericName: firstIngredient || composition.trim(), strengthValue: "", strengthUnit: "" };
}

/**
 * The product-form fields a reference-catalogue medicine can fill in. Only
 * fields the reference row actually has are returned, so spreading the result
 * over a form never blanks something the user already typed.
 */
export function medicinePrefill(suggestion: CatalogMedicineSuggestion) {
  const { genericName, strengthValue, strengthUnit } = parseComposition(suggestion.composition ?? "");
  const gst = suggestion.gstPercent;
  const fields: Record<string, string> = {
    tradeName: suggestion.name,
    genericName,
    strengthValue,
    strengthUnit,
    packType: suggestion.packType,
    hsnCode: suggestion.hsnCode,
    gstPercent: gst === null ? "" : String(GST_PERCENTS.reduce((closest, option) => (Math.abs(option - gst) < Math.abs(closest - gst) ? option : closest))),
    drugSchedule: DRUG_SCHEDULES.includes(suggestion.schedule) ? suggestion.schedule : "",
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value)) as Partial<{
    tradeName: string; genericName: string; strengthValue: string; strengthUnit: string;
    packType: string; hsnCode: string; gstPercent: string; drugSchedule: string;
  }>;
}

export function referenceWarning(suggestion: CatalogMedicineSuggestion) {
  return suggestion.isAvailable
    ? ""
    : `Reference catalogue flags this product as "${suggestion.indiaStatus}"${suggestion.statusDetail ? ` — ${suggestion.statusDetail}` : ""}. Review before submitting.`;
}
