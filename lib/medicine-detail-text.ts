// Cleaning for the long-text columns of the main medicine list.

/** Spreadsheet column -> the short key it is stored under. */
export const DETAIL_COLUMNS = {
  "About Salt": "about",
  "Mechanism of Action": "howItWorks",
  "Indications": "indications",
  "Typical Dosage": "dosage",
  "How to Use": "howToUse",
  "Effects of Missed Dosage": "missedDose",
  "Effects of Overdose": "overdose",
  "Side Effects": "sideEffects",
  "Contra-indications": "doNotUse",
  "Special Precautions while taking": "precautions",
  "Interactions": "interactions",
  "Pregnancy Related Information": "pregnancy",
  "Breast Feeding Related Information": "breastFeeding",
  "Children Related Information": "children",
  "Old Age Related Information": "elderly",
  "Product and Alcohol Interaction": "alcohol",
  "Storage Requirements": "storage",
  "Expert Advice": "advice",
  "FAQs": "faqs",
} as const;

export type DetailKey = (typeof DETAIL_COLUMNS)[keyof typeof DETAIL_COLUMNS];
export type MedicineDetails = Partial<Record<DetailKey, string>>;

const EMPTY = /^(?:n\/?a|-|none|nil|null|0)?$/i;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The text usually repeats the product's own name; "This medicine" says the same and lets rows share it. */
function withoutName(text: string, productName: string) {
  const words = productName.trim().split(/\s*\/\s*|\s+/).filter(Boolean).map(escape);
  if (!words.length) return text;
  const name = new RegExp(words.join("(?:\\s*/\\s*|\\s+)"), "gi");
  return text.replace(name, (_found, offset: number, whole: string) =>
    /(?:^|[.!?\n]\s*)$/.test(whole.slice(0, offset)) ? "This medicine" : "this medicine");
}

/** A note that says both "do not use" and "safe" cannot be trusted either way, so it is dropped. */
function contradicts(text: string) {
  return /\bcontraindicated\b/i.test(text) && /\b(?:considered safe|is safe|safe to use)\b/i.test(text);
}

export function cleanDetails(row: Record<string, unknown>, productName: string): MedicineDetails {
  const details: MedicineDetails = {};
  for (const [column, key] of Object.entries(DETAIL_COLUMNS)) {
    const text = String(row[column] ?? "").replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
    if (EMPTY.test(text)) continue;
    const cleaned = withoutName(text, productName);
    if ((key === "pregnancy" || key === "breastFeeding") && contradicts(cleaned)) continue;
    details[key] = cleaned;
  }
  return details;
}
