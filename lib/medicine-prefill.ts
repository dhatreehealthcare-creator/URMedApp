import type { CatalogMedicineSuggestion } from "./medicine-catalog-search";

const DRUG_SCHEDULES = ["UNCLASSIFIED", "OTC", "G", "H", "H1", "X", "NDPS"];
const GST_PERCENTS = [0, 5, 12, 18, 28];
/** Schedules that may only be sold against a prescription. */
const PRESCRIPTION_SCHEDULES = ["H", "H1", "X", "NDPS"];

/** "Strip of 15 Tablet" -> 15 tablet; "Bottle of 30ml Syrup" -> 30 ml, dispensed by the bottle. */
function parsePackaging(packaging: string, packType: string) {
  const match = packaging.match(/\bof\s+(\d+(?:\.\d+)?)\s*(ml|gm|mg|g|l)?\b\s*([a-zA-Z]*)/i);
  if (!match) return { packSizeValue: "", packSizeUnit: "", dispensingUom: "" };
  const [, size, measure, form] = match;
  if (measure) return { packSizeValue: size, packSizeUnit: measure.toLowerCase(), dispensingUom: packType };
  const unit = form.toLowerCase().replace(/s$/, "");
  return { packSizeValue: size, packSizeUnit: unit, dispensingUom: unit };
}

/** The product category whose name appears in the medicine's packaging or name, if any. */
export function referenceDosageFormId(suggestion: CatalogMedicineSuggestion, forms: { id: number; name: string }[]) {
  const text = `${suggestion.packaging ?? ""} ${suggestion.name}`.toLowerCase();
  const found = forms.find((form) => new RegExp(`\\b${form.name.toLowerCase()}s?\\b`).test(text));
  return found ? String(found.id) : "";
}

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
  const schedule = DRUG_SCHEDULES.includes(suggestion.schedule) ? suggestion.schedule : "";
  const fields: Record<string, string> = {
    ...parsePackaging(suggestion.packaging ?? "", suggestion.packType),
    prescriptionRequired: PRESCRIPTION_SCHEDULES.includes(schedule) ? "true" : schedule === "OTC" ? "false" : "",
    tradeName: suggestion.name,
    genericName,
    strengthValue,
    strengthUnit,
    packType: suggestion.packType,
    hsnCode: suggestion.hsnCode,
    gstPercent: gst === null ? "" : String(GST_PERCENTS.reduce((closest, option) => (Math.abs(option - gst) < Math.abs(closest - gst) ? option : closest))),
    drugSchedule: schedule,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value)) as Partial<{
    tradeName: string; genericName: string; strengthValue: string; strengthUnit: string;
    packType: string; hsnCode: string; gstPercent: string; drugSchedule: string;
    packSizeValue: string; packSizeUnit: string; dispensingUom: string; prescriptionRequired: string;
  }>;
}

export function referenceWarning(suggestion: CatalogMedicineSuggestion) {
  return suggestion.isAvailable
    ? ""
    : `Reference catalogue flags this product as "${suggestion.indiaStatus}"${suggestion.statusDetail ? ` — ${suggestion.statusDetail}` : ""}. Review before submitting.`;
}
