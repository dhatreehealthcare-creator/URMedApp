import type { DbQueryable } from "../db/client.ts";

export type ReleaseClassification =
  | "immediate_release"
  | "extended_release"
  | "delayed_release"
  | "modified_release"
  | "unspecified";

export type MatchClassification =
  | "exact_brand"
  | "exact_composition"
  | "verified_alternative"
  | "similar_non_equivalent"
  | "non_match";

export type EquivalenceMismatchReason =
  | "inactive_product"
  | "unapproved_product"
  | "missing_ingredients"
  | "extra_ingredients"
  | "different_ingredients"
  | "strength_mismatch"
  | "dosage_form_mismatch"
  | "route_mismatch"
  | "release_type_mismatch";

export type MedicineIngredientEntry = {
  id?: number;
  name: string;
  normalizedName: string;
  strengthValue: string;
  strengthUnit: string;
  sortOrder: number;
};

export type AlternateLinkState = {
  governanceStatus: string;
  verificationStatus?: string | null;
  active?: boolean | number | null;
  reviewReason?: string | null;
  reviewedByProfileId?: number | null;
  reviewedAt?: string | null;
  alternateSource?: string | null;
};

export type MedicineMatchProfile = {
  id: number;
  name: string;
  tradeName: string;
  genericName: string;
  composition: string;
  dosageFormId: number | null;
  dosageForm: string;
  routeOfAdministration: string;
  releaseType: string;
  isExtendedRelease?: boolean;
  governanceStatus?: string;
  active?: boolean;
  ingredients: MedicineIngredientEntry[];
};

export type EquivalenceEvaluation = {
  classification: MatchClassification;
  equivalent: boolean;
  verified: boolean;
  mismatchReasons: EquivalenceMismatchReason[];
  ingredientSignatureBaseline: string;
  ingredientSignatureCandidate: string;
  matchedIngredientCount: number;
  totalBaselineIngredients: number;
  releaseBaseline: ReleaseClassification;
  releaseCandidate: ReleaseClassification;
  routeBaseline: string;
  routeCandidate: string;
  matchingEvidence: {
    ingredientSignature: string;
    ingredientCount: number;
    dosageForm: string;
    dosageFormId: number | null;
    routeOfAdministration: string;
    releaseClassification: ReleaseClassification;
    evaluatedAt: string;
  };
};

export type VendorMatchRequest = {
  query?: string;
  brandName?: string;
  genericName?: string;
  composition?: string;
  strength?: string;
  packSize?: string;
  unitsPerPack?: number;
  dosageForm?: string;
  limit?: number;
};

export type VendorMedicineCandidate = {
  productId: number;
  legacyId: number;
  name: string;
  tradeName: string;
  genericName: string;
  composition: string;
  manufacturer: string;
  marketer: string;
  dosageForm: string;
  routeOfAdministration: string;
  releaseType: string;
  isExtendedRelease: boolean;
  packDescription: string;
  packaging: string;
  packSizeValue: string;
  packSizeUnit: string;
  unitsPerPack: number;
  referenceMrpPaise: number | null;
  referenceSalePricePaise: number | null;
  prescriptionRequired: boolean;
  drugSchedule: string;
  ingredients: MedicineIngredientEntry[];
  matchScore: number;
  matchConfidence: "exact" | "high" | "candidate" | "uncertain";
  matchReasons: string[];
  requiresExplicitConfirmation: boolean;
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

/** Normalize free text into lowercase space-separated alphanumeric medicine tokens. */
export function normalizeMedicineToken(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Canonicalize numeric strength values such that "10.00" and "10" match identically. */
export function normalizeStrengthDecimal(value: unknown): string {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return "";
    return String(num);
  }
  return raw;
}

/** Canonicalize dosage units across Unicode and ASCII aliases. */
export function normalizeStrengthUnit(unit: unknown): string {
  const cleaned = String(unit ?? "").trim().toLowerCase().replace(/\s+/g, "");
  if (cleaned === "ug" || cleaned === "μg" || cleaned === "mcg") return "mcg";
  if (cleaned === "gm" || cleaned === "gms" || cleaned === "grams" || cleaned === "gram") return "g";
  if (cleaned === "mgs") return "mg";
  if (cleaned === "iu" || cleaned === "i.u.") return "iu";
  return cleaned;
}

/** Convert mass equivalents (g/mg/mcg) to canonical milligram quantities for strict comparison. */
export function canonicalStrengthPair(value: unknown, unit: unknown): { value: string; unit: string } {
  const normVal = normalizeStrengthDecimal(value);
  const normUnit = normalizeStrengthUnit(unit);
  if (!normVal) return { value: "", unit: normUnit };
  const numeric = Number(normVal);
  if (!Number.isFinite(numeric)) return { value: normVal, unit: normUnit };
  if (normUnit === "g") {
    return { value: normalizeStrengthDecimal(String(Number((numeric * 1000).toFixed(6)))), unit: "mg" };
  }
  if (normUnit === "mcg") {
    return { value: normalizeStrengthDecimal(String(Number((numeric / 1000).toFixed(6)))), unit: "mg" };
  }
  return { value: normVal, unit: normUnit };
}

/** Normalize release-profile classification while preserving IR vs XR safety distinctions. */
export function normalizeReleaseClassification(
  releaseType: unknown,
  isExtendedRelease?: boolean | number,
  nameHint?: string,
): ReleaseClassification {
  const cleaned = normalizeMedicineToken(releaseType).replace(/\s+/g, "_");
  if (
    cleaned === "extended_release"
    || cleaned === "sustained_release"
    || cleaned === "controlled_release"
    || cleaned === "prolonged_release"
    || cleaned === "xr"
    || cleaned === "er"
    || cleaned === "sr"
    || cleaned === "cr"
    || cleaned === "xl"
    || cleaned === "pr"
  ) {
    return "extended_release";
  }
  if (cleaned === "delayed_release" || cleaned === "enteric_coated" || cleaned === "dr" || cleaned === "ec") {
    return "delayed_release";
  }
  if (cleaned === "modified_release" || cleaned === "mr") {
    return "modified_release";
  }
  if (cleaned === "immediate_release" || cleaned === "ir" || cleaned === "plain") {
    return "immediate_release";
  }
  if (isExtendedRelease === true || isExtendedRelease === 1) {
    return "extended_release";
  }
  const hint = ` ${normalizeMedicineToken(nameHint)} `;
  if (/\b(?:xr|er|sr|cr|xl|pr)\b/.test(hint) || /\bextended release\b/.test(hint) || /\bsustained release\b/.test(hint)) {
    return "extended_release";
  }
  return "unspecified";
}

/** Normalize administration route string cleanly. */
export function normalizeRouteOfAdministration(route: unknown): string {
  const cleaned = normalizeMedicineToken(route).replace(/\s+/g, "_");
  if (!cleaned) return "";
  if (cleaned === "po" || cleaned === "by_mouth") return "oral";
  if (cleaned === "iv") return "intravenous";
  if (cleaned === "im") return "intramuscular";
  if (cleaned === "sc" || cleaned === "subq") return "subcutaneous";
  return cleaned;
}

/** Parse multi-ingredient compositions deterministically without dropping strengths or units. */
export function parseStructuredIngredients(
  composition: string,
  fallbackGenericName = "",
  fallbackStrengthValue = "",
  fallbackStrengthUnit = "",
): MedicineIngredientEntry[] {
  const cleaned = String(composition ?? "").trim();
  const parsed: MedicineIngredientEntry[] = [];
  if (cleaned) {
    const parts = cleaned.split(/\s*(?:\+|,|\/(?=\s*[A-Za-z]))\s*/).filter(Boolean);
    for (const part of parts) {
      const parenMatch = part.match(/^(.+?)\(([^)]+)\)\s*$/);
      if (parenMatch) {
        const name = parenMatch[1].trim();
        const spec = parenMatch[2].trim();
        const strengthMatch = spec.match(/^(\d+(?:\.\d+)?)\s*([a-zA-Z/%μ]+)$/);
        parsed.push({
          name,
          normalizedName: normalizeMedicineToken(name),
          strengthValue: strengthMatch ? normalizeStrengthDecimal(strengthMatch[1]) : spec,
          strengthUnit: strengthMatch ? normalizeStrengthUnit(strengthMatch[2]) : "",
          sortOrder: parsed.length,
        });
      } else {
        const inlineMatch = part.match(/^([A-Za-z][A-Za-z0-9\s-]{1,80}?)\s+(\d+(?:\.\d+)?)\s*(mg|mcg|ug|μg|gm|gms|g|ml|iu|l|%)(?:\b|$)/i);
        if (inlineMatch) {
          parsed.push({
            name: inlineMatch[1].trim(),
            normalizedName: normalizeMedicineToken(inlineMatch[1]),
            strengthValue: normalizeStrengthDecimal(inlineMatch[2]),
            strengthUnit: normalizeStrengthUnit(inlineMatch[3]),
            sortOrder: parsed.length,
          });
        }
      }
    }
  }
  if (!parsed.length && fallbackGenericName.trim()) {
    parsed.push({
      name: fallbackGenericName.trim(),
      normalizedName: normalizeMedicineToken(fallbackGenericName),
      strengthValue: normalizeStrengthDecimal(fallbackStrengthValue),
      strengthUnit: normalizeStrengthUnit(fallbackStrengthUnit),
      sortOrder: 0,
    });
  }
  return parsed;
}

/** Build order-independent deterministic signature over all ingredients and individual strengths. */
export function buildIngredientSignature(
  ingredients: Array<{
    name?: string;
    normalizedName?: string;
    strengthValue?: string;
    strengthUnit?: string;
  }>,
): string {
  if (!ingredients.length) return "";
  const keys: string[] = [];
  for (const item of ingredients) {
    const name = normalizeMedicineToken(item.normalizedName || item.name);
    const canonical = canonicalStrengthPair(item.strengthValue, item.strengthUnit);
    if (!name || !canonical.value) return "";
    keys.push(`${name}::${canonical.value}::${canonical.unit}`);
  }
  return keys.sort().join("|");
}

function sameDosageForm(a: MedicineMatchProfile, b: MedicineMatchProfile): boolean {
  if (a.dosageFormId && b.dosageFormId) return a.dosageFormId === b.dosageFormId;
  const normA = normalizeMedicineToken(a.dosageForm);
  const normB = normalizeMedicineToken(b.dosageForm);
  return Boolean(normA && normB && normA === normB);
}

/** Deterministically evaluate equivalence and classify verified/unverified/similar/non-match outcomes. */
export function evaluateMedicineEquivalence(
  reference: MedicineMatchProfile,
  candidate: MedicineMatchProfile,
  linkMeta?: AlternateLinkState | null,
): EquivalenceEvaluation {
  const mismatchReasons: EquivalenceMismatchReason[] = [];
  if (candidate.active === false) mismatchReasons.push("inactive_product");
  if (candidate.governanceStatus && candidate.governanceStatus !== "approved") {
    mismatchReasons.push("unapproved_product");
  }

  const refIngredients = reference.ingredients.length
    ? reference.ingredients
    : parseStructuredIngredients(reference.composition, reference.genericName);
  const candIngredients = candidate.ingredients.length
    ? candidate.ingredients
    : parseStructuredIngredients(candidate.composition, candidate.genericName);

  const baselineSig = buildIngredientSignature(refIngredients);
  const candSig = buildIngredientSignature(candIngredients);

  const refByName = new Map<string, string>();
  for (const item of refIngredients) {
    const canon = canonicalStrengthPair(item.strengthValue, item.strengthUnit);
    refByName.set(normalizeMedicineToken(item.normalizedName || item.name), `${canon.value}::${canon.unit}`);
  }
  const candByName = new Map<string, string>();
  for (const item of candIngredients) {
    const canon = canonicalStrengthPair(item.strengthValue, item.strengthUnit);
    candByName.set(normalizeMedicineToken(item.normalizedName || item.name), `${canon.value}::${canon.unit}`);
  }

  let matchedIngredientCount = 0;
  let strengthMismatchFound = false;
  let extraIngredientsFound = false;
  let missingIngredientsFound = false;

  for (const [name, strengthKey] of refByName) {
    if (!candByName.has(name)) {
      missingIngredientsFound = true;
    } else if (candByName.get(name) !== strengthKey) {
      strengthMismatchFound = true;
    } else {
      matchedIngredientCount += 1;
    }
  }
  for (const name of candByName.keys()) {
    if (!refByName.has(name)) extraIngredientsFound = true;
  }

  if (missingIngredientsFound && extraIngredientsFound && matchedIngredientCount === 0) {
    mismatchReasons.push("different_ingredients");
  } else {
    if (missingIngredientsFound) mismatchReasons.push("missing_ingredients");
    if (extraIngredientsFound) mismatchReasons.push("extra_ingredients");
  }
  if (strengthMismatchFound) mismatchReasons.push("strength_mismatch");

  if (!sameDosageForm(reference, candidate)) {
    mismatchReasons.push("dosage_form_mismatch");
  }

  const routeBaseline = normalizeRouteOfAdministration(reference.routeOfAdministration);
  const routeCandidate = normalizeRouteOfAdministration(candidate.routeOfAdministration);
  if (routeBaseline !== routeCandidate) {
    mismatchReasons.push("route_mismatch");
  }

  const releaseBaseline = normalizeReleaseClassification(
    reference.releaseType,
    reference.isExtendedRelease,
    reference.tradeName || reference.name,
  );
  const releaseCandidate = normalizeReleaseClassification(
    candidate.releaseType,
    candidate.isExtendedRelease,
    candidate.tradeName || candidate.name,
  );
  if (releaseBaseline !== releaseCandidate) {
    mismatchReasons.push("release_type_mismatch");
  }

  const equivalent = Boolean(baselineSig && candSig && baselineSig === candSig && mismatchReasons.length === 0);
  const linkApproved = Boolean(
    linkMeta
      && linkMeta.governanceStatus === "approved"
      && linkMeta.active !== false
      && linkMeta.active !== 0
      && linkMeta.verificationStatus !== "rejected",
  );
  const verified = equivalent && linkApproved;

  const refBrand = normalizeMedicineToken(reference.tradeName || reference.name);
  const candBrand = normalizeMedicineToken(candidate.tradeName || candidate.name);
  const brandOverlap = Boolean(
    refBrand && candBrand && (
      refBrand === candBrand
      || refBrand.split(" ")[0] === candBrand.split(" ")[0]
      || candBrand.includes(refBrand)
      || refBrand.includes(candBrand)
    ),
  );

  let classification: MatchClassification;
  if (reference.id === candidate.id && refBrand === candBrand) {
    classification = "exact_brand";
  } else if (equivalent && verified) {
    classification = "verified_alternative";
  } else if (equivalent) {
    classification = "exact_composition";
  } else if (matchedIngredientCount > 0 || strengthMismatchFound || brandOverlap) {
    classification = "similar_non_equivalent";
  } else {
    classification = "non_match";
  }

  return {
    classification,
    equivalent,
    verified,
    mismatchReasons,
    ingredientSignatureBaseline: baselineSig,
    ingredientSignatureCandidate: candSig,
    matchedIngredientCount,
    totalBaselineIngredients: refIngredients.length,
    releaseBaseline,
    releaseCandidate,
    routeBaseline,
    routeCandidate,
    matchingEvidence: {
      ingredientSignature: baselineSig,
      ingredientCount: refIngredients.length,
      dosageForm: candidate.dosageForm || reference.dosageForm,
      dosageFormId: candidate.dosageFormId ?? reference.dosageFormId,
      routeOfAdministration: routeCandidate,
      releaseClassification: releaseCandidate,
      evaluatedAt: new Date().toISOString(),
    },
  };
}

function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Shared indexed vendor catalogue candidate matcher (never auto-selects uncertain matches). */
export async function matchCatalogMedicinesForVendor(
  conn: D1Database | DbQueryable,
  input: VendorMatchRequest,
): Promise<{
  query: VendorMatchRequest;
  requiresExplicitConfirmation: true;
  autoPostAllowed: false;
  confirmedProductId: number | null;
  candidates: VendorMedicineCandidate[];
}> {
  const brandNorm = normalizeMedicineToken(input.brandName || input.query);
  const genericNorm = normalizeMedicineToken(input.genericName);
  const compNorm = normalizeMedicineToken(input.composition);
  const strengthNorm = normalizeMedicineToken(input.strength);
  const formNorm = normalizeMedicineToken(input.dosageForm);
  const limit = Math.min(Math.max(Number(input.limit ?? 8) || 8, 1), 25);

  const searchTerms = [...new Set(
    [brandNorm, genericNorm, compNorm]
      .flatMap((text) => text.split(" "))
      .filter((tok) => tok.length >= 3),
  )].slice(0, 4);

  if (!searchTerms.length && !brandNorm && !genericNorm && !compNorm) {
    return {
      query: input,
      requiresExplicitConfirmation: true,
      autoPostAllowed: false,
      confirmedProductId: null,
      candidates: [],
    };
  }

  const primaryToken = searchTerms[0] ?? (brandNorm || genericNorm || compNorm);
  const likePattern = `%${escapeSqlLike(primaryToken)}%`;

  type RawProd = Record<string, unknown>;
  let rows: RawProd[] = [];
  const ingredientsMap = new Map<number, MedicineIngredientEntry[]>();

  if (isPgQueryable(conn)) {
    const res = await conn.query<RawProd>(
      `
        SELECT p.id, p.legacy_id AS "legacyId", p.name, p.normalized_name AS "normalizedName",
          p.trade_name AS "tradeName", p.normalized_trade_name AS "normalizedTradeName",
          p.generic_name AS "genericName", p.normalized_generic_name AS "normalizedGenericName",
          p.composition, COALESCE(cm.name, p.manufacturer) AS manufacturer, p.marketer,
          COALESCE(df.name, '') AS "dosageForm", p.route_of_administration AS "routeOfAdministration",
          p.release_type AS "releaseType", p.is_extended_release AS "isExtendedRelease",
          p.pack_description AS "packDescription", p.packaging, p.pack_size_value AS "packSizeValue",
          p.pack_size_unit AS "packSizeUnit", GREATEST(COALESCE(p.units_per_pack, 1), 1) AS "unitsPerPack",
          p.reference_mrp_paise AS "referenceMrpPaise", p.reference_sale_price_paise AS "referenceSalePricePaise",
          p.prescription_required AS "prescriptionRequired", p.drug_schedule AS "drugSchedule",
          p.strength_value AS "strengthValue", p.strength_unit AS "strengthUnit"
        FROM products p
        LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
        LEFT JOIN manufacturers cm ON cm.id = p.manufacturer_id
        WHERE p.active = TRUE AND p.governance_status = 'approved'
          AND (
            p.normalized_name LIKE $1 ESCAPE '\\'
            OR p.normalized_trade_name LIKE $1 ESCAPE '\\'
            OR p.normalized_generic_name LIKE $1 ESCAPE '\\'
            OR lower(p.composition) LIKE $1 ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM product_ingredients pi
              WHERE pi.product_id = p.id AND pi.normalized_ingredient_name LIKE $1 ESCAPE '\\'
            )
          )
        LIMIT 40
      `,
      [likePattern],
    );
    rows = res.rows;
    const ids = rows.map((r) => Number(r.id)).filter((id) => id > 0);
    if (ids.length) {
      const ingRes = await conn.query<{
        id: number; productId: number; ingredientName: string; normalizedIngredientName: string;
        strengthValue: string; strengthUnit: string; sortOrder: number;
      }>(
        `SELECT id, product_id AS "productId", ingredient_name AS "ingredientName",
            normalized_ingredient_name AS "normalizedIngredientName",
            strength_value AS "strengthValue", strength_unit AS "strengthUnit", sort_order AS "sortOrder"
         FROM product_ingredients WHERE product_id = ANY($1::bigint[])
         ORDER BY product_id ASC, sort_order ASC, id ASC`,
        [ids],
      );
      for (const ing of ingRes.rows) {
        const list = ingredientsMap.get(Number(ing.productId)) ?? [];
        list.push({
          id: Number(ing.id),
          name: ing.ingredientName,
          normalizedName: ing.normalizedIngredientName,
          strengthValue: ing.strengthValue,
          strengthUnit: ing.strengthUnit,
          sortOrder: Number(ing.sortOrder ?? 0),
        });
        ingredientsMap.set(Number(ing.productId), list);
      }
    }
  } else {
    const db = conn as D1Database;
    const res = await db
      .prepare(
        `
          SELECT p.id, p.legacy_id AS legacyId, p.name, p.normalized_name AS normalizedName,
            p.trade_name AS tradeName, p.normalized_trade_name AS normalizedTradeName,
            p.generic_name AS genericName, p.normalized_generic_name AS normalizedGenericName,
            p.composition, COALESCE(cm.name, p.manufacturer) AS manufacturer, p.marketer,
            COALESCE(df.name, '') AS dosageForm, p.route_of_administration AS routeOfAdministration,
            p.release_type AS releaseType, p.is_extended_release AS isExtendedRelease,
            p.pack_description AS packDescription, p.packaging, p.pack_size_value AS packSizeValue,
            p.pack_size_unit AS packSizeUnit, CASE WHEN COALESCE(p.units_per_pack, 1) > 1 THEN p.units_per_pack ELSE 1 END AS unitsPerPack,
            p.reference_mrp_paise AS referenceMrpPaise, p.reference_sale_price_paise AS referenceSalePricePaise,
            p.prescription_required AS prescriptionRequired, p.drug_schedule AS drugSchedule,
            p.strength_value AS strengthValue, p.strength_unit AS strengthUnit
          FROM products p
          LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
          LEFT JOIN manufacturers cm ON cm.id = p.manufacturer_id
          WHERE p.active = 1 AND p.governance_status = 'approved'
            AND (
              p.normalized_name LIKE ? ESCAPE '\\'
              OR p.normalized_trade_name LIKE ? ESCAPE '\\'
              OR p.normalized_generic_name LIKE ? ESCAPE '\\'
              OR lower(p.composition) LIKE ? ESCAPE '\\'
              OR EXISTS (
                SELECT 1 FROM product_ingredients pi
                WHERE pi.product_id = p.id AND pi.normalized_ingredient_name LIKE ? ESCAPE '\\'
              )
            )
          LIMIT 40
        `,
      )
      .bind(likePattern, likePattern, likePattern, likePattern, likePattern)
      .all<RawProd>();
    rows = res.results;
    const ids = rows.map((r) => Number(r.id)).filter((id) => id > 0);
    if (ids.length) {
      const ph = ids.map(() => "?").join(",");
      const ingRes = await db
        .prepare(
          `SELECT id, product_id AS productId, ingredient_name AS ingredientName,
              normalized_ingredient_name AS normalizedIngredientName,
              strength_value AS strengthValue, strength_unit AS strengthUnit, sort_order AS sortOrder
           FROM product_ingredients WHERE product_id IN (${ph})
           ORDER BY product_id ASC, sort_order ASC, id ASC`,
        )
        .bind(...ids)
        .all<{
          id: number; productId: number; ingredientName: string; normalizedIngredientName: string;
          strengthValue: string; strengthUnit: string; sortOrder: number;
        }>();
      for (const ing of ingRes.results) {
        const list = ingredientsMap.get(Number(ing.productId)) ?? [];
        list.push({
          id: Number(ing.id),
          name: ing.ingredientName,
          normalizedName: ing.normalizedIngredientName,
          strengthValue: ing.strengthValue,
          strengthUnit: ing.strengthUnit,
          sortOrder: Number(ing.sortOrder ?? 0),
        });
        ingredientsMap.set(Number(ing.productId), list);
      }
    }
  }

  const scored: VendorMedicineCandidate[] = rows.map((row) => {
    const id = Number(row.id);
    const name = String(row.name ?? "");
    const tradeName = String(row.tradeName ?? name);
    const normName = normalizeMedicineToken(row.normalizedName ?? name);
    const normTrade = normalizeMedicineToken(row.normalizedTradeName ?? tradeName);
    const normGen = normalizeMedicineToken(row.normalizedGenericName ?? row.genericName);
    const normComp = normalizeMedicineToken(row.composition);
    const rowForm = normalizeMedicineToken(row.dosageForm);
    const unitsPerPack = Math.max(1, Number(row.unitsPerPack ?? 1));
    const packDesc = String(row.packDescription ?? row.packaging ?? "");
    const ingredients = ingredientsMap.get(id)?.length
      ? ingredientsMap.get(id)!
      : parseStructuredIngredients(String(row.composition ?? ""), String(row.genericName ?? ""), String(row.strengthValue ?? ""), String(row.strengthUnit ?? ""));

    let score = 0;
    const reasons: string[] = [];

    if (brandNorm && (normName === brandNorm || normTrade === brandNorm)) {
      score += 70;
      reasons.push("exact_brand");
    } else if (brandNorm && (normName.startsWith(brandNorm) || normTrade.startsWith(brandNorm) || brandNorm.includes(normTrade))) {
      score += 45;
      reasons.push("brand_prefix");
    }

    if (genericNorm && (normGen === genericNorm || normGen.includes(genericNorm))) {
      score += 25;
      reasons.push("generic_match");
    }

    if (compNorm && (normComp.includes(compNorm) || ingredients.some((ing) => compNorm.includes(ing.normalizedName)))) {
      score += 20;
      reasons.push("composition_match");
    }

    if (strengthNorm) {
      const compactStrength = strengthNorm.replace(/\s+/g, "");
      const hasStrength = ingredients.some((ing) => `${ing.strengthValue}${ing.strengthUnit}`.toLowerCase() === compactStrength)
        || normComp.replace(/\s+/g, "").includes(compactStrength)
        || normName.replace(/\s+/g, "").includes(compactStrength);
      if (hasStrength) {
        score += 15;
        reasons.push("strength_match");
      }
    }

    if (formNorm && rowForm === formNorm) {
      score += 10;
      reasons.push("dosage_form_match");
    }

    if (input.unitsPerPack && Number(input.unitsPerPack) === unitsPerPack) {
      score += 10;
      reasons.push("pack_size_match");
    } else if (input.packSize && normalizeMedicineToken(packDesc).includes(normalizeMedicineToken(input.packSize))) {
      score += 5;
      reasons.push("pack_description_match");
    }

    const finalScore = Math.min(100, Math.max(score, 25));
    const matchConfidence: VendorMedicineCandidate["matchConfidence"] =
      finalScore >= 70 && reasons.includes("exact_brand")
        ? "exact"
        : finalScore >= 65
          ? "high"
          : finalScore >= 45
            ? "candidate"
            : "uncertain";

    return {
      productId: id,
      legacyId: Number(row.legacyId),
      name,
      tradeName,
      genericName: String(row.genericName ?? ""),
      composition: String(row.composition ?? ""),
      manufacturer: String(row.manufacturer ?? ""),
      marketer: String(row.marketer ?? "").trim() || String(row.manufacturer ?? ""),
      dosageForm: String(row.dosageForm ?? ""),
      routeOfAdministration: String(row.routeOfAdministration ?? ""),
      releaseType: String(row.releaseType ?? ""),
      isExtendedRelease: Boolean(row.isExtendedRelease),
      packDescription: packDesc,
      packaging: String(row.packaging ?? ""),
      packSizeValue: String(row.packSizeValue ?? ""),
      packSizeUnit: String(row.packSizeUnit ?? ""),
      unitsPerPack,
      referenceMrpPaise: row.referenceMrpPaise !== null && row.referenceMrpPaise !== undefined ? Number(row.referenceMrpPaise) : null,
      referenceSalePricePaise: row.referenceSalePricePaise !== null && row.referenceSalePricePaise !== undefined ? Number(row.referenceSalePricePaise) : null,
      prescriptionRequired: Boolean(row.prescriptionRequired),
      drugSchedule: String(row.drugSchedule ?? "UNCLASSIFIED"),
      ingredients,
      matchScore: finalScore,
      matchConfidence,
      matchReasons: reasons,
      requiresExplicitConfirmation: true,
    };
  });

  scored.sort((a, b) => b.matchScore - a.matchScore || a.name.localeCompare(b.name));
  const candidates = scored.slice(0, limit);

  return {
    query: input,
    requiresExplicitConfirmation: true,
    autoPostAllowed: false,
    confirmedProductId: null,
    candidates,
  };
}
