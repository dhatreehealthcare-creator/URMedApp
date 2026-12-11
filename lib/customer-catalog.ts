import type { DbQueryable } from "../db/client.ts";
import {
  buildIngredientSignature,
  evaluateMedicineEquivalence,
  normalizeMedicineToken,
  normalizeReleaseClassification,
  normalizeRouteOfAdministration,
  parseStructuredIngredients,
  type AlternateLinkState,
  type EquivalenceMismatchReason,
  type MedicineMatchProfile,
} from "./medicine-matching.ts";
import { currentOperationalVendorPredicate } from "./operational-vendor.ts";
import { attachPublishedVendorLocation } from "./vendor-public-location.ts";
import { findReferenceMedicineInfo, type ReferenceMedicineInfo } from "./medicine-info.ts";
import { searchCatalogMedicines, type CatalogMedicineSuggestion } from "./medicine-catalog-search.ts";

export type CatalogSearchMode = "all" | "brand" | "generic" | "composition";

export type CatalogIngredient = {
  id?: number;
  name: string;
  normalizedName: string;
  strengthValue: string;
  strengthUnit: string;
  sortOrder?: number;
};

export type CatalogClinicalFaq = {
  question: string;
  answer: string;
};

export type CatalogClinicalInfo = {
  plainDescription: string;
  approvedUses: string;
  howItWorks: string;
  directionsForUse: string;
  commonSideEffects: string;
  importantWarnings: string;
  storageInstructions: string;
  faqs: CatalogClinicalFaq[];
  clinicalReviewer: string;
  reviewerCredentials: string;
  lastReviewedAt: string | null;
  reviewStatus: "reviewed" | "needs_review";
  needsClinicalReview: boolean;
};

export type CatalogBranchAvailability = {
  branchId: number;
  branchName: string;
  branchPincode: string;
  serviceable: boolean;
  deliveryAvailable: boolean;
  pickupAvailable: boolean;
  estimatedEtaMinutes: number | null;
};

export type CatalogItemDto = {
  id: number;
  legacyId: number;
  categoryId: number | null;
  name: string;
  tradeName: string;
  genericName: string;
  composition: string;
  ingredients: CatalogIngredient[];
  dosageFormId: number | null;
  dosageForm: string;
  routeOfAdministration: string;
  releaseType: string;
  isExtendedRelease: boolean;
  manufacturer: string;
  marketer: string;
  prescriptionRequired: boolean;
  drugSchedule: string;
  coldChainRequired: boolean;
  gstPercent: number;
  hsnCode: string;
  packaging: string;
  packDescription: string;
  packType: string;
  packSizeValue: string;
  packSizeUnit: string;
  unitsPerPack: number;
  imageUrl: string;
  referenceMrpPaise: number | null;
  referenceSalePricePaise: number | null;
  referenceUnitPricePaise: number | null;
  governanceStatus: string;
  active: boolean;
  inventoryId: number | null;
  vendorId: number | null;
  branchId: number | null;
  branchName: string | null;
  pharmacyName: string | null;
  mrpPaise: number | null;
  salePricePaise: number | null;
  unitPricePaise: number | null;
  availableQuantity: number | null;
  pincodeAvailability: CatalogBranchAvailability | null;
  publicLocation: ReturnType<typeof attachPublishedVendorLocation>["publicLocation"];
};

export type CatalogAlternativeEntry = CatalogItemDto & {
  governanceVerified: boolean;
  verificationStatus: "clinical_verified" | "pharmacist_verified" | "unverified";
  alternateGovernanceStatus: string;
  alternateSource: string | null;
  reviewedByProfileId: number | null;
  reviewedAt: string | null;
  reviewReason: string | null;
  requiresClinicalVerification: boolean;
  matchingEvidence: Record<string, unknown>;
  percentVsBaseline: number | null;
  savingsBadge: string | null;
};

export type CatalogSimilarNonEquivalentEntry = CatalogItemDto & {
  classification: "similar_non_equivalent";
  mismatchReasons: EquivalenceMismatchReason[];
  matchedIngredientCount: number;
  totalBaselineIngredients: number;
};

export type CatalogSuggestion = {
  id: number;
  legacyId: number;
  name: string;
  genericName: string;
  composition: string;
  dosageForm: string;
  manufacturer: string;
  packDescription: string;
  unitsPerPack: number;
  prescriptionRequired: boolean;
  salePricePaise: number | null;
  unitPricePaise: number | null;
  matchType: "exact_brand" | "brand" | "generic" | "composition";
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export function normalizeCatalogQuery(value: string | null | undefined): string {
  return normalizeMedicineToken(value);
}

export function normalizePincode(value: string | null | undefined): string {
  const digits = String(value ?? "").trim();
  return /^\d{6}$/.test(digits) ? digits : "";
}

export function parseIngredientsFromComposition(
  composition: string,
  fallbackGenericName = "",
  fallbackStrengthValue = "",
  fallbackStrengthUnit = "",
): CatalogIngredient[] {
  return parseStructuredIngredients(composition, fallbackGenericName, fallbackStrengthValue, fallbackStrengthUnit);
}

export function buildExactIngredientSignature(ingredients: CatalogIngredient[]): string {
  return buildIngredientSignature(ingredients);
}

export function normalizePackUnits(
  unitsPerPack: unknown,
  packSizeValue: unknown,
  packaging: unknown,
): number {
  const explicit = Number(unitsPerPack ?? 0);
  if (Number.isInteger(explicit) && explicit > 1) return explicit;
  const sizeNum = Number(String(packSizeValue ?? "").trim());
  if (Number.isFinite(sizeNum) && sizeNum > 1) return Math.round(sizeNum);
  const packagingMatch = String(packaging ?? "").match(/\b(?:of|pack of|strip of|box of)\s+(\d+(?:\.\d+)?)\b/i);
  if (packagingMatch) {
    const num = Number(packagingMatch[1]);
    if (Number.isFinite(num) && num > 1) return Math.round(num);
  }
  if (explicit === 1) return 1;
  return 1;
}

export function computeUnitPricePaise(salePricePaise: number | null, unitsPerPack: number): number | null {
  if (salePricePaise === null || !Number.isFinite(salePricePaise) || salePricePaise < 0) return null;
  const units = Math.max(1, Number.isFinite(unitsPerPack) ? unitsPerPack : 1);
  return Math.round(salePricePaise / units);
}

export function computePercentVsBaseline(baselineUnitPricePaise: number | null, candidateUnitPricePaise: number | null): {
  percentVsBaseline: number | null;
  savingsBadge: string | null;
} {
  if (!baselineUnitPricePaise || baselineUnitPricePaise <= 0 || candidateUnitPricePaise === null) {
    return { percentVsBaseline: null, savingsBadge: null };
  }
  const delta = ((candidateUnitPricePaise - baselineUnitPricePaise) / baselineUnitPricePaise) * 100;
  const rounded = Math.round(delta * 10) / 10;
  if (Math.abs(rounded) < 0.1) return { percentVsBaseline: 0, savingsBadge: "Same unit price" };
  if (rounded < 0) return { percentVsBaseline: rounded, savingsBadge: `${Math.abs(rounded)}% cheaper` };
  return { percentVsBaseline: rounded, savingsBadge: `${rounded}% costlier` };
}

export function normalizeClinicalInfo(
  row: Record<string, unknown> | null | undefined,
  fallbackProductInfo = "",
): CatalogClinicalInfo {
  let faqs: CatalogClinicalFaq[] = [];
  if (row?.faqsJson) {
    try {
      const parsed = JSON.parse(String(row.faqsJson));
      if (Array.isArray(parsed)) {
        faqs = parsed
          .filter((item): item is { question: unknown; answer: unknown } => Boolean(item && typeof item === "object"))
          .map((item) => ({
            question: String(item.question ?? "").trim(),
            answer: String(item.answer ?? "").trim(),
          }))
          .filter((item) => item.question && item.answer)
          .slice(0, 12);
      }
    } catch {
      faqs = [];
    }
  }
  const reviewStatus = String(row?.reviewStatus ?? "") === "reviewed" ? "reviewed" : "needs_review";
  return {
    plainDescription: String(row?.plainDescription ?? "").trim() || String(fallbackProductInfo ?? "").trim(),
    approvedUses: String(row?.approvedUses ?? "").trim(),
    howItWorks: String(row?.howItWorks ?? "").trim(),
    directionsForUse: String(row?.directionsForUse ?? "").trim(),
    commonSideEffects: String(row?.commonSideEffects ?? "").trim(),
    importantWarnings: String(row?.importantWarnings ?? "").trim(),
    storageInstructions: String(row?.storageInstructions ?? "").trim(),
    faqs,
    clinicalReviewer: String(row?.clinicalReviewer ?? "").trim(),
    reviewerCredentials: String(row?.reviewerCredentials ?? "").trim(),
    lastReviewedAt: row?.lastReviewedAt ? String(row.lastReviewedAt) : null,
    reviewStatus,
    needsClinicalReview: reviewStatus !== "reviewed",
  };
}

type RawCatalogRow = Record<string, unknown>;

async function loadIngredientsMap(
  conn: D1Database | DbQueryable,
  productIds: number[],
): Promise<Map<number, CatalogIngredient[]>> {
  const map = new Map<number, CatalogIngredient[]>();
  if (!productIds.length) return map;
  const uniqueIds = [...new Set(productIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (!uniqueIds.length) return map;

  if (isPgQueryable(conn)) {
    const res = await conn.query<{
      id: number;
      productId: number;
      ingredientName: string;
      normalizedIngredientName: string;
      strengthValue: string;
      strengthUnit: string;
      sortOrder: number;
    }>(
      `
        SELECT id, product_id AS "productId", ingredient_name AS "ingredientName",
          normalized_ingredient_name AS "normalizedIngredientName",
          strength_value AS "strengthValue", strength_unit AS "strengthUnit",
          sort_order AS "sortOrder"
        FROM product_ingredients
        WHERE product_id = ANY($1::bigint[])
        ORDER BY product_id ASC, sort_order ASC, id ASC
      `,
      [uniqueIds],
    );
    for (const row of res.rows) {
      const pid = Number(row.productId);
      const list = map.get(pid) ?? [];
      list.push({
        id: Number(row.id),
        name: row.ingredientName,
        normalizedName: row.normalizedIngredientName,
        strengthValue: row.strengthValue,
        strengthUnit: row.strengthUnit,
        sortOrder: Number(row.sortOrder ?? list.length),
      });
      map.set(pid, list);
    }
    return map;
  }

  const db = conn as D1Database;
  const placeholders = uniqueIds.map(() => "?").join(",");
  const res = await db
    .prepare(
      `
        SELECT id, product_id AS productId, ingredient_name AS ingredientName,
          normalized_ingredient_name AS normalizedIngredientName,
          strength_value AS strengthValue, strength_unit AS strengthUnit,
          sort_order AS sortOrder
        FROM product_ingredients
        WHERE product_id IN (${placeholders})
        ORDER BY product_id ASC, sort_order ASC, id ASC
      `,
    )
    .bind(...uniqueIds)
    .all<{
      id: number;
      productId: number;
      ingredientName: string;
      normalizedIngredientName: string;
      strengthValue: string;
      strengthUnit: string;
      sortOrder: number;
    }>();
  for (const row of res.results) {
    const pid = Number(row.productId);
    const list = map.get(pid) ?? [];
    list.push({
      id: Number(row.id),
      name: row.ingredientName,
      normalizedName: row.normalizedIngredientName,
      strengthValue: row.strengthValue,
      strengthUnit: row.strengthUnit,
      sortOrder: Number(row.sortOrder ?? list.length),
    });
    map.set(pid, list);
  }
  return map;
}

export function mapRawCatalogRow(
  raw: RawCatalogRow,
  ingredientsByProduct: Map<number, CatalogIngredient[]>,
  pincode: string,
): CatalogItemDto {
  const id = Number(raw.id);
  const unitsPerPack = normalizePackUnits(raw.unitsPerPack, raw.packSizeValue, raw.packaging);
  const salePricePaise = raw.salePricePaise === null || raw.salePricePaise === undefined ? null : Number(raw.salePricePaise);
  const mrpPaiseRaw = raw.mrpPaise === null || raw.mrpPaise === undefined ? null : Number(raw.mrpPaise);
  const mrpPaise = mrpPaiseRaw && mrpPaiseRaw > 0 ? mrpPaiseRaw : salePricePaise;
  const imageDocId = raw.imageDocumentId ? Number(raw.imageDocumentId) : null;
  const explicitImageUrl = String(raw.imageUrl ?? "").trim();
  const imageUrl = explicitImageUrl || (imageDocId ? `/api/documents/${imageDocId}` : "");
  const attached = attachPublishedVendorLocation(raw);

  const storedIngredients = ingredientsByProduct.get(id);
  const ingredients = storedIngredients?.length
    ? storedIngredients
    : parseIngredientsFromComposition(
        String(raw.composition ?? ""),
        String(raw.genericName ?? ""),
        String(raw.strengthValue ?? ""),
        String(raw.strengthUnit ?? ""),
      );

  const branchId = raw.branchId ? Number(raw.branchId) : null;
  const branchName = raw.branchName ? String(raw.branchName) : null;
  const branchPincode = String(raw.branchPincode ?? "");
  const serviceable = Boolean(raw.pincodeServiceable);
  // `raw.branchId` is the inventory row's OWN branch_id column, which is often left
  // null (meaning "any branch of this vendor"); the SQL still resolves a concrete
  // serving branch (falling back to the vendor's default branch) to compute
  // pincodeServiceable/deliveryAvailable/pickupAvailable. Gating on raw.branchId here
  // used to hide real availability for every branch-agnostic offer. Gate on the
  // resolved offer (raw.inventoryId) instead; the numeric id below is never read by
  // callers (only serviceable/deliveryAvailable/pickupAvailable/estimatedEtaMinutes are).
  const resolvedInventoryId = raw.inventoryId ? Number(raw.inventoryId) : null;
  const pincodeAvailability: CatalogBranchAvailability | null = pincode && resolvedInventoryId
    ? {
        branchId: branchId ?? resolvedInventoryId,
        branchName: branchName || String(raw.pharmacyName ?? "Pharmacy Branch"),
        branchPincode,
        serviceable,
        deliveryAvailable: Boolean(raw.pincodeDeliveryEnabled),
        pickupAvailable: Boolean(raw.pincodePickupEnabled),
        estimatedEtaMinutes: raw.estimatedEtaMinutes != null ? Number(raw.estimatedEtaMinutes) : null,
      }
    : null;

  const referenceMrpPaiseRaw =
    raw.referenceMrpPaise === null || raw.referenceMrpPaise === undefined ? null : Number(raw.referenceMrpPaise);
  const referenceSalePricePaiseRaw =
    raw.referenceSalePricePaise === null || raw.referenceSalePricePaise === undefined ? null : Number(raw.referenceSalePricePaise);
  const referenceMrpPaise = referenceMrpPaiseRaw && referenceMrpPaiseRaw > 0 ? referenceMrpPaiseRaw : null;
  const referenceSalePricePaise = referenceSalePricePaiseRaw && referenceSalePricePaiseRaw > 0 ? referenceSalePricePaiseRaw : null;
  const isExtendedRelease =
    Boolean(raw.isExtendedRelease)
    || normalizeReleaseClassification(raw.releaseType, Boolean(raw.isExtendedRelease), String(raw.tradeName ?? raw.name ?? "")) === "extended_release";

  return {
    id,
    legacyId: Number(raw.legacyId),
    categoryId: raw.categoryId === null || raw.categoryId === undefined ? null : Number(raw.categoryId),
    name: String(raw.name ?? ""),
    tradeName: String(raw.tradeName ?? raw.name ?? ""),
    genericName: String(raw.genericName ?? ""),
    composition: String(raw.composition ?? ""),
    ingredients,
    dosageFormId: raw.dosageFormId ? Number(raw.dosageFormId) : null,
    dosageForm: String(raw.dosageForm ?? ""),
    routeOfAdministration: normalizeRouteOfAdministration(raw.routeOfAdministration) || String(raw.routeOfAdministration ?? ""),
    releaseType: String(raw.releaseType ?? ""),
    isExtendedRelease,
    manufacturer: String(raw.manufacturer ?? ""),
    marketer: String(raw.marketer ?? "").trim() || String(raw.manufacturer ?? "").trim(),
    prescriptionRequired: Boolean(raw.prescriptionRequired),
    drugSchedule: String(raw.drugSchedule ?? "UNCLASSIFIED"),
    coldChainRequired: Boolean(raw.coldChainRequired),
    gstPercent: Number(raw.gstPercent ?? 0),
    hsnCode: String(raw.hsnCode ?? ""),
    packaging: String(raw.packaging ?? ""),
    packDescription: String(raw.packDescription ?? "").trim() || String(raw.packaging ?? "").trim(),
    packType: String(raw.packType ?? ""),
    packSizeValue: String(raw.packSizeValue ?? ""),
    packSizeUnit: String(raw.packSizeUnit ?? ""),
    unitsPerPack,
    imageUrl,
    referenceMrpPaise,
    referenceSalePricePaise,
    referenceUnitPricePaise: computeUnitPricePaise(referenceSalePricePaise ?? referenceMrpPaise, unitsPerPack),
    governanceStatus: String(raw.governanceStatus ?? "approved"),
    active: raw.active === undefined ? true : Boolean(raw.active),
    inventoryId: raw.inventoryId ? Number(raw.inventoryId) : null,
    vendorId: raw.vendorId ? Number(raw.vendorId) : null,
    branchId,
    branchName,
    pharmacyName: raw.pharmacyName ? String(raw.pharmacyName) : null,
    mrpPaise,
    salePricePaise,
    unitPricePaise: computeUnitPricePaise(salePricePaise, unitsPerPack),
    availableQuantity: raw.availableQuantity !== null && raw.availableQuantity !== undefined ? Number(raw.availableQuantity) : null,
    pincodeAvailability,
    publicLocation: attached.publicLocation,
  };
}

export async function searchCatalogPaginated(
  conn: D1Database | DbQueryable,
  options: {
    query: string;
    pincode: string;
    searchMode?: CatalogSearchMode;
    page?: number;
    pageSize?: number;
    limit?: number;
  },
): Promise<{
  items: CatalogItemDto[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> {
  const query = normalizeCatalogQuery(options.query);
  const pincode = normalizePincode(options.pincode);
  const searchMode: CatalogSearchMode =
    options.searchMode === "brand" || options.searchMode === "generic" || options.searchMode === "composition"
      ? options.searchMode
      : "all";
  const pageSize = Math.min(Math.max(Number(options.pageSize ?? options.limit ?? 20) || 20, 1), 50);
  const page = Math.min(Math.max(Number(options.page ?? 1) || 1, 1), 100_000);
  const offset = (page - 1) * pageSize;

  if (isPgQueryable(conn)) {
    const operationalOffer = currentOperationalVendorPredicate("offer_vendor", { dialect: "postgres" });
    const pinParam = pincode || "__NONE__";
    const whereQuery = query
      ? searchMode === "brand"
        ? `(
            p.normalized_name = $1 OR p.normalized_trade_name = $1
            OR p.normalized_name LIKE $3 OR p.normalized_trade_name LIKE $3
          )`
        : searchMode === "generic"
          ? `(
              p.normalized_generic_name = $1
              OR p.normalized_generic_name LIKE $3
            )`
          : searchMode === "composition"
            ? `(
                lower(p.composition) LIKE $3 OR p.normalized_generic_name LIKE $3
                OR EXISTS (
                  SELECT 1 FROM product_ingredients pi
                  WHERE pi.product_id = p.id AND pi.normalized_ingredient_name LIKE $3
                )
              )`
            : `(
                p.normalized_name LIKE $3 OR p.normalized_trade_name LIKE $3
                OR lower(p.composition) LIKE $3 OR p.normalized_generic_name LIKE $3
                OR EXISTS (
                  SELECT 1 FROM product_ingredients pi
                  WHERE pi.product_id = p.id AND pi.normalized_ingredient_name LIKE $3
                )
                OR (manufacturer_state.manufacturer_id IS NOT NULL AND (
                  canonical_manufacturer.normalized_name LIKE $3
                  OR EXISTS (SELECT 1 FROM manufacturer_aliases alias
                    WHERE alias.manufacturer_id = canonical_manufacturer.id AND alias.normalized_alias LIKE $3)
                ))
              )`
      : "TRUE";

    const rankSql = query
      ? searchMode === "composition"
        ? `
          CASE WHEN $4 <> '__NONE__' AND EXISTS (
            SELECT 1 FROM vendor_branches vb
            LEFT JOIN vendor_branch_pincodes vbp ON vbp.branch_id = vb.id AND vbp.pincode = $4 AND vbp.active = TRUE
            WHERE vb.vendor_id = v.id AND vb.status = 'active'
              AND (vb.id = i.branch_id OR i.branch_id IS NULL)
              AND (vb.pincode = $4 OR vbp.id IS NOT NULL)
          ) THEN 0 ELSE 1 END,
          CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END,
          CASE WHEN p.normalized_generic_name = $1 THEN 0
               WHEN EXISTS (SELECT 1 FROM product_ingredients pi WHERE pi.product_id = p.id AND pi.normalized_ingredient_name = $1) THEN 1
               ELSE 2 END,
          p.name ASC
        `
        : `
          CASE WHEN p.normalized_name = $1 OR p.normalized_trade_name = $1 THEN 0
               WHEN p.normalized_name LIKE $2 OR p.normalized_trade_name LIKE $2 THEN 1
               WHEN p.normalized_name LIKE $3 OR p.normalized_trade_name LIKE $3 THEN 2
               WHEN p.normalized_generic_name = $1 OR p.normalized_generic_name LIKE $2 THEN 3
               WHEN p.normalized_generic_name LIKE $3 THEN 4
               ELSE 5 END,
          CASE WHEN $4 <> '__NONE__' AND EXISTS (
            SELECT 1 FROM vendor_branches vb
            LEFT JOIN vendor_branch_pincodes vbp ON vbp.branch_id = vb.id AND vbp.pincode = $4 AND vbp.active = TRUE
            WHERE vb.vendor_id = v.id AND vb.status = 'active'
              AND (vb.id = i.branch_id OR i.branch_id IS NULL)
              AND (vb.pincode = $4 OR vbp.id IS NOT NULL)
          ) THEN 0 ELSE 1 END,
          CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END,
          p.name ASC
        `
      : `
        CASE WHEN $1 <> '__NONE__' AND EXISTS (
          SELECT 1 FROM vendor_branches vb
          LEFT JOIN vendor_branch_pincodes vbp ON vbp.branch_id = vb.id AND vbp.pincode = $1 AND vbp.active = TRUE
          WHERE vb.vendor_id = v.id AND vb.status = 'active'
            AND (vb.id = i.branch_id OR i.branch_id IS NULL)
            AND (vb.pincode = $1 OR vbp.id IS NOT NULL)
        ) THEN 0 ELSE 1 END,
        CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END,
        p.legacy_id ASC
      `;

    // Not every search mode refers to all three values, and PostgreSQL cannot
    // type a bound value that is never used, so the count query names $1 and $2.
    const countParams = query ? [query, `${query}%`, `%${query}%`] : [];
    const params = query
      ? [query, `${query}%`, `%${query}%`, pinParam, pageSize, offset]
      : [pinParam, pageSize, offset];

    const countSql = `
      SELECT COUNT(*) AS count
      FROM products p
      LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
      LEFT JOIN manufacturer_canonical_state manufacturer_state
        ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
      WHERE p.active = TRUE AND ${whereQuery}
        ${query ? "AND $1::text IS NOT NULL AND $2::text IS NOT NULL" : ""}
    `;

    const sqlText = `
      SELECT p.id, p.legacy_id AS "legacyId", p.category_id AS "categoryId",
        p.name, p.trade_name AS "tradeName", p.generic_name AS "genericName", p.composition,
        p.dosage_form_id AS "dosageFormId", COALESCE(df.name, '') AS "dosageForm",
        p.route_of_administration AS "routeOfAdministration", p.release_type AS "releaseType",
        p.is_extended_release AS "isExtendedRelease",
        COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
        p.marketer, p.prescription_required AS "prescriptionRequired", p.drug_schedule AS "drugSchedule",
        p.cold_chain_required AS "coldChainRequired", p.gst_percent AS "gstPercent",
        p.hsn_code AS "hsnCode", p.packaging, p.pack_description AS "packDescription", p.pack_type AS "packType",
        p.pack_size_value AS "packSizeValue", p.pack_size_unit AS "packSizeUnit",
        p.units_per_pack AS "unitsPerPack", p.image_url AS "imageUrl", p.image_document_id AS "imageDocumentId",
        p.reference_mrp_paise AS "referenceMrpPaise", p.reference_sale_price_paise AS "referenceSalePricePaise",
        p.governance_status AS "governanceStatus", p.active,
        p.strength_value AS "strengthValue", p.strength_unit AS "strengthUnit",
        i.id AS "inventoryId", i.vendor_id AS "vendorId", i.branch_id AS "branchId",
        COALESCE(offer_branch.name, v.business_name) AS "branchName",
        COALESCE(offer_branch.pincode, '') AS "branchPincode",
        i.sale_price_paise AS "salePricePaise",
        COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise) AS "mrpPaise",
        (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
          WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id
            AND (stock.branch_id = i.branch_id OR (stock.branch_id IS NULL AND i.branch_id IS NULL))
            AND stock.active = TRUE AND stock.cold_chain_status IN ('not_applicable','within_range')
            AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
            AND stock.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            AND (stock.quantity - stock.reserved_quantity) > 0
        ) AS "availableQuantity",
        v.business_name AS "pharmacyName",
        CASE WHEN $${query ? 4 : 1} <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
          AND (offer_branch.pincode = $${query ? 4 : 1} OR pin_map.id IS NOT NULL)
          THEN 1 ELSE 0 END AS "pincodeServiceable",
        CASE WHEN $${query ? 4 : 1} <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
          AND offer_branch.service_enabled = TRUE
          AND ((pin_map.id IS NOT NULL AND pin_map.delivery_enabled = TRUE) OR (pin_map.id IS NULL AND offer_branch.pincode = $${query ? 4 : 1}))
          THEN 1 ELSE 0 END AS "pincodeDeliveryEnabled",
        CASE WHEN offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
          AND offer_branch.pickup_enabled = TRUE
          AND ($${query ? 4 : 1} = '__NONE__' OR (pin_map.id IS NOT NULL AND pin_map.pickup_enabled = TRUE) OR offer_branch.pincode = $${query ? 4 : 1})
          THEN 1 ELSE 0 END AS "pincodePickupEnabled",
        pin_map.estimated_eta_minutes AS "estimatedEtaMinutes",
        public_location.label AS "publicLocationLabel",
        public_location.address AS "publicLocationAddress",
        public_location.latitude AS "publicLocationLatitude",
        public_location.longitude AS "publicLocationLongitude",
        public_location.pickup_enabled AS "publicPickupEnabled",
        public_location.service_enabled AS "publicServiceEnabled",
        public_location.service_radius_km AS "publicServiceRadiusKm"
      FROM products p
      LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
      LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
      LEFT JOIN manufacturer_canonical_state manufacturer_state
        ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
      LEFT JOIN pharmacy_inventory i ON i.id = (
        SELECT offer.id
        FROM pharmacy_inventory offer
        JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
        LEFT JOIN vendor_branches ob ON ob.id = offer.branch_id
        WHERE offer.product_id = p.id AND offer.active = TRUE AND offer.quarantine_status = 'available'
          AND offer.cold_chain_status IN ('not_applicable','within_range')
          AND ${operationalOffer}
          AND offer.expiry_date IS NOT NULL
          AND offer.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          AND (offer.quantity - offer.reserved_quantity) > 0
        ORDER BY
          CASE WHEN $${query ? 4 : 1} <> '__NONE__' AND ob.id IS NOT NULL AND ob.status = 'active' AND (
            ob.pincode = $${query ? 4 : 1} OR EXISTS (
              SELECT 1 FROM vendor_branch_pincodes vbp2
              WHERE vbp2.branch_id = ob.id AND vbp2.pincode = $${query ? 4 : 1} AND vbp2.active = TRUE
            )
          ) THEN 0 ELSE 1 END,
          offer.sale_price_paise ASC,
          offer.expiry_date ASC,
          offer.id ASC
        LIMIT 1
      )
      LEFT JOIN vendors v ON v.id = i.vendor_id
      LEFT JOIN vendor_branches offer_branch ON offer_branch.id = COALESCE(
        i.branch_id,
        (SELECT vb0.id FROM vendor_branches vb0 WHERE vb0.vendor_id = v.id AND vb0.is_default = TRUE AND vb0.status = 'active' LIMIT 1)
      )
      LEFT JOIN vendor_branch_pincodes pin_map
        ON pin_map.branch_id = offer_branch.id AND pin_map.pincode = $${query ? 4 : 1} AND pin_map.active = TRUE
      LEFT JOIN vendor_public_locations public_location
        ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
      WHERE p.active = TRUE AND ${whereQuery}
      ORDER BY ${rankSql}
      LIMIT $${query ? 5 : 2} OFFSET $${query ? 6 : 3}
    `;

    const [countRes, res] = await Promise.all([
      conn.queryOne<{ count: number }>(countSql, countParams),
      conn.query<RawCatalogRow>(sqlText, params),
    ]);
    const total = Number(countRes?.count ?? 0);
    const ingredientsMap = await loadIngredientsMap(conn, res.rows.map((row) => Number(row.id)));
    return {
      items: res.rows.map((row) => mapRawCatalogRow(row, ingredientsMap, pincode)),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  const db = conn as D1Database;
  const operationalOffer = currentOperationalVendorPredicate("offer_vendor");
  const pinParam = pincode || "__NONE__";
  const whereQuery = query
    ? searchMode === "brand"
      ? `(
          p.normalized_name = ? OR p.normalized_trade_name = ?
          OR p.normalized_name LIKE ? OR p.normalized_trade_name LIKE ?
        )`
      : searchMode === "generic"
        ? `(
            p.normalized_generic_name = ?
            OR p.normalized_generic_name LIKE ?
          )`
        : searchMode === "composition"
          ? `(
              lower(p.composition) LIKE ? OR p.normalized_generic_name LIKE ?
              OR EXISTS (
                SELECT 1 FROM product_ingredients pi
                WHERE pi.product_id = p.id AND pi.normalized_ingredient_name LIKE ?
              )
            )`
          : `(
              p.normalized_name LIKE ? OR p.normalized_trade_name LIKE ?
              OR lower(p.composition) LIKE ? OR p.normalized_generic_name LIKE ?
              OR EXISTS (
                SELECT 1 FROM product_ingredients pi
                WHERE pi.product_id = p.id AND pi.normalized_ingredient_name LIKE ?
              )
              OR (manufacturer_state.manufacturer_id IS NOT NULL AND (
                canonical_manufacturer.normalized_name LIKE ?
                OR EXISTS (SELECT 1 FROM manufacturer_aliases alias
                  WHERE alias.manufacturer_id = canonical_manufacturer.id AND alias.normalized_alias LIKE ?)
              ))
            )`
    : "1 = 1";

  const countSql = `
    SELECT COUNT(*) AS count
    FROM products p
    LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
    LEFT JOIN manufacturer_canonical_state manufacturer_state
      ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
    WHERE p.active = 1 AND ${whereQuery}
  `;

  const sqlText = `
    SELECT p.id, p.legacy_id AS legacyId, p.category_id AS categoryId,
      p.name, p.trade_name AS tradeName, p.generic_name AS genericName, p.composition,
      p.dosage_form_id AS dosageFormId, COALESCE(df.name, '') AS dosageForm,
      p.route_of_administration AS routeOfAdministration, p.release_type AS releaseType,
      p.is_extended_release AS isExtendedRelease,
      COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
      p.marketer, p.prescription_required AS prescriptionRequired, p.drug_schedule AS drugSchedule,
      p.cold_chain_required AS coldChainRequired, p.gst_percent AS gstPercent,
      p.hsn_code AS hsnCode, p.packaging, p.pack_description AS packDescription, p.pack_type AS packType,
      p.pack_size_value AS packSizeValue, p.pack_size_unit AS packSizeUnit,
      p.units_per_pack AS unitsPerPack, p.image_url AS imageUrl, p.image_document_id AS imageDocumentId,
      p.reference_mrp_paise AS referenceMrpPaise, p.reference_sale_price_paise AS referenceSalePricePaise,
      p.governance_status AS governanceStatus, p.active,
      p.strength_value AS strengthValue, p.strength_unit AS strengthUnit,
      i.id AS inventoryId, i.vendor_id AS vendorId, i.branch_id AS branchId,
      COALESCE(offer_branch.name, v.business_name) AS branchName,
      COALESCE(offer_branch.pincode, '') AS branchPincode,
      i.sale_price_paise AS salePricePaise,
      COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise) AS mrpPaise,
      (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
        WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id
          AND (stock.branch_id = i.branch_id OR (stock.branch_id IS NULL AND i.branch_id IS NULL))
          AND stock.active = 1 AND stock.cold_chain_status IN ('not_applicable','within_range')
          AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
          AND date(stock.expiry_date) >= date('now') AND (stock.quantity - stock.reserved_quantity) > 0
      ) AS availableQuantity,
      v.business_name AS pharmacyName,
      CASE WHEN ? <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
        AND (offer_branch.pincode = ? OR pin_map.id IS NOT NULL)
        THEN 1 ELSE 0 END AS pincodeServiceable,
      CASE WHEN ? <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
        AND offer_branch.service_enabled = 1
        AND ((pin_map.id IS NOT NULL AND pin_map.delivery_enabled = 1) OR (pin_map.id IS NULL AND offer_branch.pincode = ?))
        THEN 1 ELSE 0 END AS pincodeDeliveryEnabled,
      CASE WHEN offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
        AND offer_branch.pickup_enabled = 1
        AND (? = '__NONE__' OR (pin_map.id IS NOT NULL AND pin_map.pickup_enabled = 1) OR offer_branch.pincode = ?)
        THEN 1 ELSE 0 END AS pincodePickupEnabled,
      pin_map.estimated_eta_minutes AS estimatedEtaMinutes,
      public_location.label AS publicLocationLabel,
      public_location.address AS publicLocationAddress,
      public_location.latitude AS publicLocationLatitude,
      public_location.longitude AS publicLocationLongitude,
      public_location.pickup_enabled AS publicPickupEnabled,
      public_location.service_enabled AS publicServiceEnabled,
      public_location.service_radius_km AS publicServiceRadiusKm
    FROM products p
    LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
    LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
    LEFT JOIN manufacturer_canonical_state manufacturer_state
      ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
    LEFT JOIN pharmacy_inventory i ON i.id = (
      SELECT offer.id
      FROM pharmacy_inventory offer
      JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
      LEFT JOIN vendor_branches ob ON ob.id = offer.branch_id
      WHERE offer.product_id = p.id AND offer.active = 1 AND offer.quarantine_status = 'available'
        AND offer.cold_chain_status IN ('not_applicable','within_range')
        AND ${operationalOffer}
        AND offer.expiry_date IS NOT NULL AND date(offer.expiry_date) >= date('now')
        AND (offer.quantity - offer.reserved_quantity) > 0
      ORDER BY
        CASE WHEN ? <> '__NONE__' AND ob.id IS NOT NULL AND ob.status = 'active' AND (
          ob.pincode = ? OR EXISTS (
            SELECT 1 FROM vendor_branch_pincodes vbp2
            WHERE vbp2.branch_id = ob.id AND vbp2.pincode = ? AND vbp2.active = 1
          )
        ) THEN 0 ELSE 1 END,
        offer.sale_price_paise ASC,
        date(offer.expiry_date) ASC,
        offer.id ASC
      LIMIT 1
    )
    LEFT JOIN vendors v ON v.id = i.vendor_id
    LEFT JOIN vendor_branches offer_branch ON offer_branch.id = COALESCE(
      i.branch_id,
      (SELECT vb0.id FROM vendor_branches vb0 WHERE vb0.vendor_id = v.id AND vb0.is_default = 1 AND vb0.status = 'active' LIMIT 1)
    )
    LEFT JOIN vendor_branch_pincodes pin_map
      ON pin_map.branch_id = offer_branch.id AND pin_map.pincode = ? AND pin_map.active = 1
    LEFT JOIN vendor_public_locations public_location
      ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
    WHERE p.active = 1 AND ${whereQuery}
    ORDER BY
      ${query && searchMode !== "composition" ? `CASE WHEN p.normalized_name = ? OR p.normalized_trade_name = ? THEN 0 WHEN p.normalized_name LIKE ? OR p.normalized_trade_name LIKE ? THEN 1 WHEN p.normalized_name LIKE ? OR p.normalized_trade_name LIKE ? THEN 2 WHEN p.normalized_generic_name = ? OR p.normalized_generic_name LIKE ? THEN 3 WHEN p.normalized_generic_name LIKE ? THEN 4 ELSE 5 END,` : ""}
      CASE WHEN pincodeServiceable = 1 THEN 0 ELSE 1 END,
      CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END,
      ${query && searchMode === "composition" ? `CASE WHEN p.normalized_generic_name = ? THEN 0 WHEN EXISTS (SELECT 1 FROM product_ingredients pi WHERE pi.product_id = p.id AND pi.normalized_ingredient_name = ?) THEN 1 ELSE 2 END,` : ""}
      ${query ? "p.name ASC" : "p.legacy_id ASC"}
    LIMIT ? OFFSET ?
  `;

  const queryWhereBindings: unknown[] = [];
  if (query) {
    if (searchMode === "brand") {
      queryWhereBindings.push(query, query, `%${query}%`, `%${query}%`);
    } else if (searchMode === "generic") {
      queryWhereBindings.push(query, `%${query}%`);
    } else if (searchMode === "composition") {
      queryWhereBindings.push(`%${query}%`, `%${query}%`, `%${query}%`);
    } else {
      queryWhereBindings.push(`%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`);
    }
  }

  const bindArgs: unknown[] = [
    pinParam, pinParam,
    pinParam, pinParam,
    pinParam, pinParam,
    pinParam, pinParam, pinParam,
    pinParam,
    ...queryWhereBindings,
  ];
  if (query) {
    if (searchMode === "composition") {
      bindArgs.push(query, query);
    } else {
      bindArgs.push(query, query, `${query}%`, `${query}%`, `%${query}%`, `%${query}%`, query, `${query}%`, `%${query}%`);
    }
  }
  bindArgs.push(pageSize, offset);

  const [countRes, res] = await Promise.all([
    db.prepare(countSql).bind(...queryWhereBindings).first<{ count: number }>(),
    db.prepare(sqlText).bind(...bindArgs).all<RawCatalogRow>(),
  ]);
  const total = Number(countRes?.count ?? 0);
  const ingredientsMap = await loadIngredientsMap(db, res.results.map((row) => Number(row.id)));
  return {
    items: res.results.map((row) => mapRawCatalogRow(row, ingredientsMap, pincode)),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function searchCatalogOffers(
  conn: D1Database | DbQueryable,
  options: {
    query: string;
    pincode: string;
    searchMode?: CatalogSearchMode;
    limit: number;
  },
): Promise<CatalogItemDto[]> {
  const result = await searchCatalogPaginated(conn, {
    query: options.query,
    pincode: options.pincode,
    searchMode: options.searchMode,
    page: 1,
    pageSize: options.limit,
  });
  return result.items;
}

export async function suggestCatalogMedicines(
  conn: D1Database | DbQueryable,
  queryRaw: string,
  pincodeRaw = "",
  limitRaw = 8,
  searchMode: CatalogSearchMode = "all",
): Promise<{ query: string; pincode: string; suggestions: CatalogSuggestion[]; referenceSuggestions: CatalogMedicineSuggestion[] }> {
  const query = normalizeCatalogQuery(queryRaw);
  const pincode = normalizePincode(pincodeRaw);
  const limit = Math.min(Math.max(limitRaw || 8, 1), 12);
  if (!query) return { query: "", pincode, suggestions: [], referenceSuggestions: [] };

  const items = await searchCatalogOffers(conn, { query, pincode, searchMode, limit });
  const suggestions: CatalogSuggestion[] = items.map((item) => {
    const normName = normalizeCatalogQuery(item.name);
    const normTrade = normalizeCatalogQuery(item.tradeName);
    const normGen = normalizeCatalogQuery(item.genericName);
    const matchType: CatalogSuggestion["matchType"] =
      normName === query || normTrade === query
        ? "exact_brand"
        : normName.includes(query) || normTrade.includes(query)
          ? "brand"
          : normGen.includes(query)
            ? "generic"
            : "composition";
    return {
      id: item.id,
      legacyId: item.legacyId,
      name: item.name,
      genericName: item.genericName,
      composition: item.composition,
      dosageForm: item.dosageForm,
      manufacturer: item.manufacturer,
      packDescription: item.packDescription,
      unitsPerPack: item.unitsPerPack,
      prescriptionRequired: item.prescriptionRequired,
      salePricePaise: item.salePricePaise,
      unitPricePaise: item.unitPricePaise,
      matchType,
    };
  });

  let referenceSuggestions: CatalogMedicineSuggestion[] = [];
  if (suggestions.length < 3) {
    const knownNames = new Set(suggestions.map((item) => normalizeCatalogQuery(item.name)));
    const referenceMatches = await searchCatalogMedicines(conn, query, 6);
    referenceSuggestions = referenceMatches
      .filter((match) => !knownNames.has(normalizeCatalogQuery(match.name)))
      .slice(0, 5);
  }

  return { query, pincode, suggestions, referenceSuggestions };
}

function toMatchProfile(item: CatalogItemDto): MedicineMatchProfile {
  return {
    id: item.id,
    name: item.name,
    tradeName: item.tradeName,
    genericName: item.genericName,
    composition: item.composition,
    dosageFormId: item.dosageFormId,
    dosageForm: item.dosageForm,
    routeOfAdministration: item.routeOfAdministration,
    releaseType: item.releaseType,
    isExtendedRelease: item.isExtendedRelease,
    governanceStatus: item.governanceStatus,
    active: item.active,
    ingredients: item.ingredients.map((ing, index) => ({
      id: ing.id,
      name: ing.name,
      normalizedName: ing.normalizedName,
      strengthValue: ing.strengthValue,
      strengthUnit: ing.strengthUnit,
      sortOrder: ing.sortOrder ?? index,
    })),
  };
}

/** Read-only lookup of the (flat) product category name for display/breadcrumbs. */
export async function getCatalogCategoryName(conn: D1Database | DbQueryable, categoryId: number | null): Promise<string> {
  if (!categoryId) return "";
  try {
    if (isPgQueryable(conn)) {
      const row = await conn.queryOne<{ name: string }>("SELECT name FROM categories WHERE id = $1 AND status = 'active' LIMIT 1", [categoryId]);
      return String(row?.name ?? "");
    }
    const row = await conn.prepare("SELECT name FROM categories WHERE id = ? AND status = 'active' LIMIT 1").bind(categoryId).first<{ name: string }>();
    return String(row?.name ?? "");
  } catch {
    return "";
  }
}

export async function getProductCatalogDetail(
  conn: D1Database | DbQueryable,
  productLookupId: number,
  pincodeRaw = "",
): Promise<{
  product: CatalogItemDto;
  clinicalInfo: CatalogClinicalInfo;
  /** Unreviewed third-party uses and side effects, for the parts a pharmacist has not written. */
  referenceInfo: ReferenceMedicineInfo | null;
  composition: {
    genericName: string;
    composition: string;
    ingredients: CatalogIngredient[];
    ingredientSignature: string;
    formulation: {
      dosageFormId: number | null;
      dosageForm: string;
      routeOfAdministration: string;
      releaseType: string;
      isExtendedRelease: boolean;
    };
  };
  packInfo: {
    packaging: string;
    packDescription: string;
    packType: string;
    packSizeValue: string;
    packSizeUnit: string;
    unitsPerPack: number;
    referenceMrpPaise: number | null;
    referenceSalePricePaise: number | null;
    referenceUnitPricePaise: number | null;
    mrpPaise: number | null;
    salePricePaise: number | null;
    unitPricePaise: number | null;
  };
  alternatives: CatalogAlternativeEntry[];
  verifiedAlternatives: CatalogAlternativeEntry[];
  unverifiedAlternatives: CatalogAlternativeEntry[];
  similarNonEquivalent: CatalogSimilarNonEquivalentEntry[];
  emptyMessage: string | null;
  verifiedEmptyMessage: string | null;
  policy: { automaticSubstitution: false; clinicalNotice: string };
  pincodeBranches: CatalogBranchAvailability[];
} | null> {
  if (!Number.isInteger(productLookupId) || productLookupId < 1) return null;
  const pincode = normalizePincode(pincodeRaw);
  const pinParam = pincode || "__NONE__";

  let rawProduct: RawCatalogRow | null = null;
  let rawClinical: RawCatalogRow | null = null;

  if (isPgQueryable(conn)) {
    const operationalOffer = currentOperationalVendorPredicate("offer_vendor", { dialect: "postgres" });
    rawProduct = await conn.queryOne<RawCatalogRow>(
      `
        SELECT p.id, p.legacy_id AS "legacyId", p.category_id AS "categoryId",
          p.name, p.trade_name AS "tradeName", p.generic_name AS "genericName", p.composition,
          p.dosage_form_id AS "dosageFormId", COALESCE(df.name, '') AS "dosageForm",
          p.route_of_administration AS "routeOfAdministration", p.release_type AS "releaseType",
          p.is_extended_release AS "isExtendedRelease",
          COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
          p.marketer, p.prescription_required AS "prescriptionRequired", p.drug_schedule AS "drugSchedule",
          p.cold_chain_required AS "coldChainRequired", p.gst_percent AS "gstPercent",
          p.hsn_code AS "hsnCode", p.packaging, p.pack_description AS "packDescription", p.pack_type AS "packType",
          p.pack_size_value AS "packSizeValue", p.pack_size_unit AS "packSizeUnit",
          p.units_per_pack AS "unitsPerPack", p.image_url AS "imageUrl", p.image_document_id AS "imageDocumentId",
          p.reference_mrp_paise AS "referenceMrpPaise", p.reference_sale_price_paise AS "referenceSalePricePaise",
          p.strength_value AS "strengthValue", p.strength_unit AS "strengthUnit",
          p.product_information AS "productInformation", p.governance_status AS "governanceStatus", p.active,
          i.id AS "inventoryId", i.vendor_id AS "vendorId", i.branch_id AS "branchId",
          COALESCE(offer_branch.name, v.business_name) AS "branchName",
          COALESCE(offer_branch.pincode, '') AS "branchPincode",
          i.sale_price_paise AS "salePricePaise",
          COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise) AS "mrpPaise",
          (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
            WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id
              AND (stock.branch_id = i.branch_id OR (stock.branch_id IS NULL AND i.branch_id IS NULL))
              AND stock.active = TRUE AND stock.cold_chain_status IN ('not_applicable','within_range')
              AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
              AND stock.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
              AND (stock.quantity - stock.reserved_quantity) > 0
          ) AS "availableQuantity",
          v.business_name AS "pharmacyName",
          CASE WHEN $2 <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
            AND (offer_branch.pincode = $2 OR pin_map.id IS NOT NULL) THEN 1 ELSE 0 END AS "pincodeServiceable",
          CASE WHEN $2 <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
            AND offer_branch.service_enabled = TRUE
            AND ((pin_map.id IS NOT NULL AND pin_map.delivery_enabled = TRUE) OR (pin_map.id IS NULL AND offer_branch.pincode = $2))
            THEN 1 ELSE 0 END AS "pincodeDeliveryEnabled",
          CASE WHEN offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
            AND offer_branch.pickup_enabled = TRUE
            AND ($2 = '__NONE__' OR (pin_map.id IS NOT NULL AND pin_map.pickup_enabled = TRUE) OR offer_branch.pincode = $2)
            THEN 1 ELSE 0 END AS "pincodePickupEnabled",
          pin_map.estimated_eta_minutes AS "estimatedEtaMinutes",
          public_location.label AS "publicLocationLabel",
          public_location.address AS "publicLocationAddress",
          public_location.latitude AS "publicLocationLatitude",
          public_location.longitude AS "publicLocationLongitude",
          public_location.pickup_enabled AS "publicPickupEnabled",
          public_location.service_enabled AS "publicServiceEnabled",
          public_location.service_radius_km AS "publicServiceRadiusKm"
        FROM products p
        LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
        LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
        LEFT JOIN pharmacy_inventory i ON i.id = (
          SELECT offer.id
          FROM pharmacy_inventory offer
          JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
          LEFT JOIN vendor_branches ob ON ob.id = offer.branch_id
          WHERE offer.product_id = p.id AND offer.active = TRUE AND offer.quarantine_status = 'available'
            AND offer.cold_chain_status IN ('not_applicable','within_range')
            AND ${operationalOffer}
            AND offer.expiry_date IS NOT NULL AND offer.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            AND (offer.quantity - offer.reserved_quantity) > 0
          ORDER BY
            CASE WHEN $2 <> '__NONE__' AND ob.id IS NOT NULL AND ob.status = 'active' AND (
              ob.pincode = $2 OR EXISTS (
                SELECT 1 FROM vendor_branch_pincodes vbp2
                WHERE vbp2.branch_id = ob.id AND vbp2.pincode = $2 AND vbp2.active = TRUE
              )
            ) THEN 0 ELSE 1 END,
            offer.sale_price_paise ASC, offer.expiry_date ASC, offer.id ASC
          LIMIT 1
        )
        LEFT JOIN vendors v ON v.id = i.vendor_id
        LEFT JOIN vendor_branches offer_branch ON offer_branch.id = COALESCE(
          i.branch_id,
          (SELECT vb0.id FROM vendor_branches vb0 WHERE vb0.vendor_id = v.id AND vb0.is_default = TRUE AND vb0.status = 'active' LIMIT 1)
        )
        LEFT JOIN vendor_branch_pincodes pin_map
          ON pin_map.branch_id = offer_branch.id AND pin_map.pincode = $2 AND pin_map.active = TRUE
        LEFT JOIN vendor_public_locations public_location
          ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
        WHERE p.active = TRUE AND (p.id = $1 OR p.legacy_id = $1)
        ORDER BY CASE WHEN p.id = $1 THEN 0 ELSE 1 END
        LIMIT 1
      `,
      [productLookupId, pinParam],
    );
    if (!rawProduct) return null;
    rawClinical = await conn.queryOne<RawCatalogRow>(
      `
        SELECT plain_description AS "plainDescription", approved_uses AS "approvedUses",
          how_it_works AS "howItWorks", directions_for_use AS "directionsForUse",
          common_side_effects AS "commonSideEffects", important_warnings AS "importantWarnings",
          storage_instructions AS "storageInstructions", faqs_json AS "faqsJson",
          clinical_reviewer AS "clinicalReviewer", reviewer_credentials AS "reviewerCredentials",
          last_reviewed_at::text AS "lastReviewedAt", review_status AS "reviewStatus"
        FROM product_clinical_info
        WHERE product_id = $1
        LIMIT 1
      `,
      [Number(rawProduct.id)],
    );
  } else {
    const db = conn as D1Database;
    const operationalOffer = currentOperationalVendorPredicate("offer_vendor");
    rawProduct = await db
      .prepare(
        `
          SELECT p.id, p.legacy_id AS legacyId, p.category_id AS categoryId,
            p.name, p.trade_name AS tradeName, p.generic_name AS genericName, p.composition,
            p.dosage_form_id AS dosageFormId, COALESCE(df.name, '') AS dosageForm,
            p.route_of_administration AS routeOfAdministration, p.release_type AS releaseType,
            p.is_extended_release AS isExtendedRelease,
            COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
            p.marketer, p.prescription_required AS prescriptionRequired, p.drug_schedule AS drugSchedule,
            p.cold_chain_required AS coldChainRequired, p.gst_percent AS gstPercent,
            p.hsn_code AS hsnCode, p.packaging, p.pack_description AS packDescription, p.pack_type AS packType,
            p.pack_size_value AS packSizeValue, p.pack_size_unit AS packSizeUnit,
            p.units_per_pack AS unitsPerPack, p.image_url AS imageUrl, p.image_document_id AS imageDocumentId,
            p.reference_mrp_paise AS referenceMrpPaise, p.reference_sale_price_paise AS referenceSalePricePaise,
            p.strength_value AS strengthValue, p.strength_unit AS strengthUnit,
            p.product_information AS productInformation, p.governance_status AS governanceStatus, p.active,
            i.id AS inventoryId, i.vendor_id AS vendorId, i.branch_id AS branchId,
            COALESCE(offer_branch.name, v.business_name) AS branchName,
            COALESCE(offer_branch.pincode, '') AS branchPincode,
            i.sale_price_paise AS salePricePaise,
            COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise) AS mrpPaise,
            (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
              WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id
                AND (stock.branch_id = i.branch_id OR (stock.branch_id IS NULL AND i.branch_id IS NULL))
                AND stock.active = 1 AND stock.cold_chain_status IN ('not_applicable','within_range')
                AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
                AND date(stock.expiry_date) >= date('now') AND (stock.quantity - stock.reserved_quantity) > 0
            ) AS availableQuantity,
            v.business_name AS pharmacyName,
            CASE WHEN ? <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
              AND (offer_branch.pincode = ? OR pin_map.id IS NOT NULL) THEN 1 ELSE 0 END AS pincodeServiceable,
            CASE WHEN ? <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
              AND offer_branch.service_enabled = 1
              AND ((pin_map.id IS NOT NULL AND pin_map.delivery_enabled = 1) OR (pin_map.id IS NULL AND offer_branch.pincode = ?))
              THEN 1 ELSE 0 END AS pincodeDeliveryEnabled,
            CASE WHEN offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
              AND offer_branch.pickup_enabled = 1
              AND (? = '__NONE__' OR (pin_map.id IS NOT NULL AND pin_map.pickup_enabled = 1) OR offer_branch.pincode = ?)
              THEN 1 ELSE 0 END AS pincodePickupEnabled,
            pin_map.estimated_eta_minutes AS estimatedEtaMinutes,
            public_location.label AS publicLocationLabel,
            public_location.address AS publicLocationAddress,
            public_location.latitude AS publicLocationLatitude,
            public_location.longitude AS publicLocationLongitude,
            public_location.pickup_enabled AS publicPickupEnabled,
            public_location.service_enabled AS publicServiceEnabled,
            public_location.service_radius_km AS publicServiceRadiusKm
          FROM products p
          LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
          LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
          LEFT JOIN pharmacy_inventory i ON i.id = (
            SELECT offer.id
            FROM pharmacy_inventory offer
            JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
            LEFT JOIN vendor_branches ob ON ob.id = offer.branch_id
            WHERE offer.product_id = p.id AND offer.active = 1 AND offer.quarantine_status = 'available'
              AND offer.cold_chain_status IN ('not_applicable','within_range')
              AND ${operationalOffer}
              AND offer.expiry_date IS NOT NULL AND date(offer.expiry_date) >= date('now')
              AND (offer.quantity - offer.reserved_quantity) > 0
            ORDER BY
              CASE WHEN ? <> '__NONE__' AND ob.id IS NOT NULL AND ob.status = 'active' AND (
                ob.pincode = ? OR EXISTS (
                  SELECT 1 FROM vendor_branch_pincodes vbp2
                  WHERE vbp2.branch_id = ob.id AND vbp2.pincode = ? AND vbp2.active = 1
                )
              ) THEN 0 ELSE 1 END,
              offer.sale_price_paise ASC, date(offer.expiry_date) ASC, offer.id ASC
            LIMIT 1
          )
          LEFT JOIN vendors v ON v.id = i.vendor_id
          LEFT JOIN vendor_branches offer_branch ON offer_branch.id = COALESCE(
            i.branch_id,
            (SELECT vb0.id FROM vendor_branches vb0 WHERE vb0.vendor_id = v.id AND vb0.is_default = 1 AND vb0.status = 'active' LIMIT 1)
          )
          LEFT JOIN vendor_branch_pincodes pin_map
            ON pin_map.branch_id = offer_branch.id AND pin_map.pincode = ? AND pin_map.active = 1
          LEFT JOIN vendor_public_locations public_location
            ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
          WHERE p.active = 1 AND (p.id = ? OR p.legacy_id = ?)
          ORDER BY CASE WHEN p.id = ? THEN 0 ELSE 1 END
          LIMIT 1
        `,
      )
      .bind(pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, productLookupId, productLookupId, productLookupId)
      .first<RawCatalogRow>();
    if (!rawProduct) return null;
    rawClinical = await db
      .prepare(
        `
          SELECT plain_description AS plainDescription, approved_uses AS approvedUses,
            how_it_works AS howItWorks, directions_for_use AS directionsForUse,
            common_side_effects AS commonSideEffects, important_warnings AS importantWarnings,
            storage_instructions AS storageInstructions, faqs_json AS faqsJson,
            clinical_reviewer AS clinicalReviewer, reviewer_credentials AS reviewerCredentials,
            last_reviewed_at AS lastReviewedAt, review_status AS reviewStatus
          FROM product_clinical_info
          WHERE product_id = ?
          LIMIT 1
        `,
      )
      .bind(Number(rawProduct.id))
      .first<RawCatalogRow>();
  }

  const productId = Number(rawProduct.id);
  const ingredientsMap = await loadIngredientsMap(conn, [productId]);
  const product = mapRawCatalogRow(rawProduct, ingredientsMap, pincode);
  const clinicalInfo = normalizeClinicalInfo(rawClinical, String(rawProduct.productInformation ?? ""));
  const referenceInfo = clinicalInfo.approvedUses && clinicalInfo.commonSideEffects
    ? null
    : await findReferenceMedicineInfo(conn, [product.name, product.tradeName, `${product.tradeName} ${product.dosageForm}`]);

  const baselineSig = buildExactIngredientSignature(product.ingredients);
  const baselineProfile = toMatchProfile(product);
  const ingredientTokens = [...new Set(product.ingredients.map((i) => i.normalizedName).filter(Boolean))];
  const primaryIngredient = ingredientTokens[0] ?? normalizeCatalogQuery(product.genericName);
  const brandFirstWord = normalizeCatalogQuery(product.tradeName || product.name).split(" ")[0] ?? "";
  const brandStem = brandFirstWord.length >= 3 ? `${brandFirstWord}%` : "__NO_BRAND_STEM__";
  const genericNorm = normalizeCatalogQuery(product.genericName);

  type AltLinkRow = AlternateLinkState & {
    productId: number;
    alternateProductId: number;
    matchingEvidenceJson?: string;
  };
  const linkByCandidate = new Map<number, AltLinkRow>();
  let candidateRows: RawCatalogRow[] = [];

  if (baselineSig || brandStem !== "__NO_BRAND_STEM__") {
    if (isPgQueryable(conn)) {
      const operationalOffer = currentOperationalVendorPredicate("offer_vendor", { dialect: "postgres" });
      const ingFilter = ingredientTokens.length ? ingredientTokens : ["__NO_ING__"];
      const [altLinks, candRes] = await Promise.all([
        conn.query<AltLinkRow>(
          `
            SELECT product_id AS "productId", alternate_product_id AS "alternateProductId",
              governance_status AS "governanceStatus", verification_status AS "verificationStatus",
              alternate_source AS "alternateSource", reviewed_by_profile_id AS "reviewedByProfileId",
              reviewed_at::text AS "reviewedAt", review_reason AS "reviewReason",
              matching_evidence_json AS "matchingEvidenceJson", active
            FROM product_alternates
            WHERE (product_id = $1 OR alternate_product_id = $1)
          `,
          [productId],
        ),
        conn.query<RawCatalogRow>(
          `
            SELECT p.id, p.legacy_id AS "legacyId", p.category_id AS "categoryId",
              p.name, p.trade_name AS "tradeName", p.generic_name AS "genericName", p.composition,
              p.dosage_form_id AS "dosageFormId", COALESCE(df.name, '') AS "dosageForm",
              p.route_of_administration AS "routeOfAdministration", p.release_type AS "releaseType",
              p.is_extended_release AS "isExtendedRelease",
              COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
              p.marketer, p.prescription_required AS "prescriptionRequired", p.drug_schedule AS "drugSchedule",
              p.cold_chain_required AS "coldChainRequired", p.gst_percent AS "gstPercent",
              p.hsn_code AS "hsnCode", p.packaging, p.pack_description AS "packDescription", p.pack_type AS "packType",
              p.pack_size_value AS "packSizeValue", p.pack_size_unit AS "packSizeUnit",
              p.units_per_pack AS "unitsPerPack", p.image_url AS "imageUrl", p.image_document_id AS "imageDocumentId",
              p.reference_mrp_paise AS "referenceMrpPaise", p.reference_sale_price_paise AS "referenceSalePricePaise",
              p.governance_status AS "governanceStatus", p.active,
              p.strength_value AS "strengthValue", p.strength_unit AS "strengthUnit",
              i.id AS "inventoryId", i.vendor_id AS "vendorId", i.branch_id AS "branchId",
              COALESCE(offer_branch.name, v.business_name) AS "branchName",
              COALESCE(offer_branch.pincode, '') AS "branchPincode",
              i.sale_price_paise AS "salePricePaise",
              COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise) AS "mrpPaise",
              (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
                WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id
                  AND stock.active = TRUE AND stock.cold_chain_status IN ('not_applicable','within_range')
                  AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
                  AND stock.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                  AND (stock.quantity - stock.reserved_quantity) > 0
              ) AS "availableQuantity",
              v.business_name AS "pharmacyName",
              CASE WHEN $2 <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
                AND (offer_branch.pincode = $2 OR pin_map.id IS NOT NULL) THEN 1 ELSE 0 END AS "pincodeServiceable",
              CASE WHEN $2 <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
                AND offer_branch.service_enabled = TRUE
                AND ((pin_map.id IS NOT NULL AND pin_map.delivery_enabled = TRUE) OR (pin_map.id IS NULL AND offer_branch.pincode = $2))
                THEN 1 ELSE 0 END AS "pincodeDeliveryEnabled",
              CASE WHEN offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
                AND offer_branch.pickup_enabled = TRUE THEN 1 ELSE 0 END AS "pincodePickupEnabled",
              pin_map.estimated_eta_minutes AS "estimatedEtaMinutes",
              public_location.label AS "publicLocationLabel",
              public_location.address AS "publicLocationAddress",
              public_location.latitude AS "publicLocationLatitude",
              public_location.longitude AS "publicLocationLongitude",
              public_location.pickup_enabled AS "publicPickupEnabled",
              public_location.service_enabled AS "publicServiceEnabled",
              public_location.service_radius_km AS "publicServiceRadiusKm"
            FROM products p
            LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
            LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
            LEFT JOIN pharmacy_inventory i ON i.id = (
              SELECT offer.id
              FROM pharmacy_inventory offer
              JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
              LEFT JOIN vendor_branches ob ON ob.id = offer.branch_id
              WHERE offer.product_id = p.id AND offer.active = TRUE AND offer.quarantine_status = 'available'
                AND offer.cold_chain_status IN ('not_applicable','within_range')
                AND ${operationalOffer}
                AND offer.expiry_date IS NOT NULL AND offer.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                AND (offer.quantity - offer.reserved_quantity) > 0
              ORDER BY
                CASE WHEN $2 <> '__NONE__' AND ob.id IS NOT NULL AND ob.status = 'active' AND (
                  ob.pincode = $2 OR EXISTS (
                    SELECT 1 FROM vendor_branch_pincodes vbp2
                    WHERE vbp2.branch_id = ob.id AND vbp2.pincode = $2 AND vbp2.active = TRUE
                  )
                ) THEN 0 ELSE 1 END,
                offer.sale_price_paise ASC, offer.id ASC
              LIMIT 1
            )
            LEFT JOIN vendors v ON v.id = i.vendor_id
            LEFT JOIN vendor_branches offer_branch ON offer_branch.id = COALESCE(
              i.branch_id,
              (SELECT vb0.id FROM vendor_branches vb0 WHERE vb0.vendor_id = v.id AND vb0.is_default = TRUE AND vb0.status = 'active' LIMIT 1)
            )
            LEFT JOIN vendor_branch_pincodes pin_map
              ON pin_map.branch_id = offer_branch.id AND pin_map.pincode = $2 AND pin_map.active = TRUE
            LEFT JOIN vendor_public_locations public_location
              ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
            WHERE p.id <> $1
              AND p.active = TRUE
              AND p.governance_status = 'approved'
              AND (
                p.normalized_generic_name = $3
                OR p.normalized_name LIKE $4
                OR p.normalized_trade_name LIKE $4
                OR EXISTS (
                  SELECT 1 FROM product_ingredients pi
                  WHERE pi.product_id = p.id AND pi.normalized_ingredient_name = ANY($5::text[])
                )
              )
            ORDER BY
              (SELECT COUNT(*) FROM product_ingredients pi WHERE pi.product_id = p.id AND pi.normalized_ingredient_name = ANY($5::text[])) DESC,
              CASE WHEN p.normalized_generic_name = $3 THEN 0 WHEN p.normalized_name LIKE $4 OR p.normalized_trade_name LIKE $4 THEN 1 ELSE 2 END,
              CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END,
              p.id ASC
            LIMIT 60
          `,
          [productId, pinParam, genericNorm, brandStem, ingFilter],
        ),
      ]);
      for (const link of altLinks.rows) {
        const otherId = Number(link.productId) === productId ? Number(link.alternateProductId) : Number(link.productId);
        linkByCandidate.set(otherId, link);
      }
      candidateRows = candRes.rows;
    } else {
      const db = conn as D1Database;
      const operationalOffer = currentOperationalVendorPredicate("offer_vendor");
      const ingTokens = ingredientTokens.length ? ingredientTokens : [primaryIngredient || "__NO_ING__"];
      const ingPlaceholders = ingTokens.map(() => "?").join(",");
      const [altLinksRes, candRes] = await Promise.all([
        db
          .prepare(
            `
              SELECT product_id AS productId, alternate_product_id AS alternateProductId,
                governance_status AS governanceStatus, verification_status AS verificationStatus,
                alternate_source AS alternateSource, reviewed_by_profile_id AS reviewedByProfileId,
                reviewed_at AS reviewedAt, review_reason AS reviewReason,
                matching_evidence_json AS matchingEvidenceJson, active
              FROM product_alternates
              WHERE product_id = ? OR alternate_product_id = ?
            `,
          )
          .bind(productId, productId)
          .all<AltLinkRow>(),
        db
          .prepare(
            `
              SELECT p.id, p.legacy_id AS legacyId, p.category_id AS categoryId,
                p.name, p.trade_name AS tradeName, p.generic_name AS genericName, p.composition,
                p.dosage_form_id AS dosageFormId, COALESCE(df.name, '') AS dosageForm,
                p.route_of_administration AS routeOfAdministration, p.release_type AS releaseType,
                p.is_extended_release AS isExtendedRelease,
                COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
                p.marketer, p.prescription_required AS prescriptionRequired, p.drug_schedule AS drugSchedule,
                p.cold_chain_required AS coldChainRequired, p.gst_percent AS gstPercent,
                p.hsn_code AS hsnCode, p.packaging, p.pack_description AS packDescription, p.pack_type AS packType,
                p.pack_size_value AS packSizeValue, p.pack_size_unit AS packSizeUnit,
                p.units_per_pack AS unitsPerPack, p.image_url AS imageUrl, p.image_document_id AS imageDocumentId,
                p.reference_mrp_paise AS referenceMrpPaise, p.reference_sale_price_paise AS referenceSalePricePaise,
                p.governance_status AS governanceStatus, p.active,
                p.strength_value AS strengthValue, p.strength_unit AS strengthUnit,
                i.id AS inventoryId, i.vendor_id AS vendorId, i.branch_id AS branchId,
                COALESCE(offer_branch.name, v.business_name) AS branchName,
                COALESCE(offer_branch.pincode, '') AS branchPincode,
                i.sale_price_paise AS salePricePaise,
                COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise) AS mrpPaise,
                (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
                  WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id
                    AND stock.active = 1 AND stock.cold_chain_status IN ('not_applicable','within_range')
                    AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
                    AND date(stock.expiry_date) >= date('now') AND (stock.quantity - stock.reserved_quantity) > 0
                ) AS availableQuantity,
                v.business_name AS pharmacyName,
                CASE WHEN ? <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
                  AND (offer_branch.pincode = ? OR pin_map.id IS NOT NULL) THEN 1 ELSE 0 END AS pincodeServiceable,
                CASE WHEN ? <> '__NONE__' AND offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
                  AND offer_branch.service_enabled = 1
                  AND ((pin_map.id IS NOT NULL AND pin_map.delivery_enabled = 1) OR (pin_map.id IS NULL AND offer_branch.pincode = ?))
                  THEN 1 ELSE 0 END AS pincodeDeliveryEnabled,
                CASE WHEN offer_branch.id IS NOT NULL AND offer_branch.status = 'active'
                  AND offer_branch.pickup_enabled = 1 THEN 1 ELSE 0 END AS pincodePickupEnabled,
                pin_map.estimated_eta_minutes AS estimatedEtaMinutes,
                public_location.label AS publicLocationLabel,
                public_location.address AS publicLocationAddress,
                public_location.latitude AS publicLocationLatitude,
                public_location.longitude AS publicLocationLongitude,
                public_location.pickup_enabled AS publicPickupEnabled,
                public_location.service_enabled AS publicServiceEnabled,
                public_location.service_radius_km AS publicServiceRadiusKm
              FROM products p
              LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
              LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
              LEFT JOIN pharmacy_inventory i ON i.id = (
                SELECT offer.id
                FROM pharmacy_inventory offer
                JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
                LEFT JOIN vendor_branches ob ON ob.id = offer.branch_id
                WHERE offer.product_id = p.id AND offer.active = 1 AND offer.quarantine_status = 'available'
                  AND offer.cold_chain_status IN ('not_applicable','within_range')
                  AND ${operationalOffer}
                  AND offer.expiry_date IS NOT NULL AND date(offer.expiry_date) >= date('now')
                  AND (offer.quantity - offer.reserved_quantity) > 0
                ORDER BY
                  CASE WHEN ? <> '__NONE__' AND ob.id IS NOT NULL AND ob.status = 'active' AND (
                    ob.pincode = ? OR EXISTS (
                      SELECT 1 FROM vendor_branch_pincodes vbp2
                      WHERE vbp2.branch_id = ob.id AND vbp2.pincode = ? AND vbp2.active = 1
                    )
                  ) THEN 0 ELSE 1 END,
                  offer.sale_price_paise ASC, offer.id ASC
                LIMIT 1
              )
              LEFT JOIN vendors v ON v.id = i.vendor_id
              LEFT JOIN vendor_branches offer_branch ON offer_branch.id = COALESCE(
                i.branch_id,
                (SELECT vb0.id FROM vendor_branches vb0 WHERE vb0.vendor_id = v.id AND vb0.is_default = 1 AND vb0.status = 'active' LIMIT 1)
              )
              LEFT JOIN vendor_branch_pincodes pin_map
                ON pin_map.branch_id = offer_branch.id AND pin_map.pincode = ? AND pin_map.active = 1
              LEFT JOIN vendor_public_locations public_location
                ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
              WHERE p.id <> ?
                AND p.active = 1
                AND p.governance_status = 'approved'
                AND (
                  p.normalized_generic_name = ?
                  OR p.normalized_name LIKE ?
                  OR p.normalized_trade_name LIKE ?
                  OR EXISTS (
                    SELECT 1 FROM product_ingredients pi
                    WHERE pi.product_id = p.id AND pi.normalized_ingredient_name IN (${ingPlaceholders})
                  )
                )
              ORDER BY
                (SELECT COUNT(*) FROM product_ingredients pi WHERE pi.product_id = p.id AND pi.normalized_ingredient_name IN (${ingPlaceholders})) DESC,
                CASE WHEN p.normalized_generic_name = ? THEN 0 WHEN p.normalized_name LIKE ? OR p.normalized_trade_name LIKE ? THEN 1 ELSE 2 END,
                CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END,
                p.id ASC
              LIMIT 60
            `,
          )
          .bind(
            pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, pinParam,
            productId, genericNorm, brandStem, brandStem, ...ingTokens,
            ...ingTokens, genericNorm, brandStem, brandStem,
          )
          .all<RawCatalogRow>(),
      ]);
      for (const link of altLinksRes.results) {
        const otherId = Number(link.productId) === productId ? Number(link.alternateProductId) : Number(link.productId);
        linkByCandidate.set(otherId, link);
      }
      candidateRows = candRes.results;
    }
  }

  const candIngredientsMap = await loadIngredientsMap(conn, candidateRows.map((r) => Number(r.id)));
  const alternatives: CatalogAlternativeEntry[] = [];
  const similarNonEquivalent: CatalogSimilarNonEquivalentEntry[] = [];

  for (const row of candidateRows) {
    const mapped = mapRawCatalogRow(row, candIngredientsMap, pincode);
    const link = linkByCandidate.get(mapped.id) ?? null;
    if (link?.governanceStatus === "rejected") continue;

    const evalResult = evaluateMedicineEquivalence(baselineProfile, toMatchProfile(mapped), link);

    if (evalResult.equivalent) {
      const { percentVsBaseline, savingsBadge } = computePercentVsBaseline(
        product.unitPricePaise,
        mapped.unitPricePaise,
      );
      let storedEvidence: Record<string, unknown> = evalResult.matchingEvidence;
      if (link?.matchingEvidenceJson) {
        try {
          const parsedEvidence = JSON.parse(link.matchingEvidenceJson);
          if (parsedEvidence && typeof parsedEvidence === "object" && Object.keys(parsedEvidence).length > 0) {
            storedEvidence = { ...evalResult.matchingEvidence, ...parsedEvidence };
          }
        } catch {
          // Keep freshly evaluated evidence when stored JSON is empty or non-object.
        }
      }
      const verificationStatus: CatalogAlternativeEntry["verificationStatus"] = evalResult.verified
        ? link?.verificationStatus === "pharmacist_verified"
          ? "pharmacist_verified"
          : "clinical_verified"
        : "unverified";
      alternatives.push({
        ...mapped,
        governanceVerified: evalResult.verified,
        verificationStatus,
        alternateGovernanceStatus: link?.governanceStatus ?? "unlinked",
        alternateSource: link?.alternateSource ?? null,
        reviewedByProfileId: link?.reviewedByProfileId ? Number(link.reviewedByProfileId) : null,
        reviewedAt: link?.reviewedAt ?? null,
        reviewReason: link?.reviewReason ?? null,
        requiresClinicalVerification: !evalResult.verified,
        matchingEvidence: storedEvidence,
        percentVsBaseline,
        savingsBadge,
      });
    } else if (evalResult.classification === "similar_non_equivalent") {
      similarNonEquivalent.push({
        ...mapped,
        classification: "similar_non_equivalent",
        mismatchReasons: evalResult.mismatchReasons,
        matchedIngredientCount: evalResult.matchedIngredientCount,
        totalBaselineIngredients: evalResult.totalBaselineIngredients,
      });
    }
  }

  alternatives.sort((a, b) => {
    const aUnit = a.unitPricePaise ?? Number.MAX_SAFE_INTEGER;
    const bUnit = b.unitPricePaise ?? Number.MAX_SAFE_INTEGER;
    if (aUnit !== bUnit) return aUnit - bUnit;
    return a.name.localeCompare(b.name);
  });

  similarNonEquivalent.sort((a, b) => {
    if (b.matchedIngredientCount !== a.matchedIngredientCount) {
      return b.matchedIngredientCount - a.matchedIngredientCount;
    }
    return a.name.localeCompare(b.name);
  });

  const verifiedAlternatives = alternatives.filter((entry) => entry.governanceVerified);
  const unverifiedAlternatives = alternatives.filter((entry) => !entry.governanceVerified);

  return {
    product,
    clinicalInfo,
    referenceInfo,
    composition: {
      genericName: product.genericName,
      composition: product.composition,
      ingredients: product.ingredients,
      ingredientSignature: baselineSig,
      formulation: {
        dosageFormId: product.dosageFormId,
        dosageForm: product.dosageForm,
        routeOfAdministration: normalizeRouteOfAdministration(product.routeOfAdministration) || product.routeOfAdministration,
        releaseType: product.releaseType,
        isExtendedRelease: product.isExtendedRelease,
      },
    },
    packInfo: {
      packaging: product.packaging,
      packDescription: product.packDescription,
      packType: product.packType,
      packSizeValue: product.packSizeValue,
      packSizeUnit: product.packSizeUnit,
      unitsPerPack: product.unitsPerPack,
      referenceMrpPaise: product.referenceMrpPaise,
      referenceSalePricePaise: product.referenceSalePricePaise,
      referenceUnitPricePaise: product.referenceUnitPricePaise,
      mrpPaise: product.mrpPaise,
      salePricePaise: product.salePricePaise,
      unitPricePaise: product.unitPricePaise,
    },
    alternatives,
    verifiedAlternatives,
    unverifiedAlternatives,
    similarNonEquivalent,
    emptyMessage: alternatives.length === 0 ? "No verified alternatives found." : null,
    verifiedEmptyMessage: verifiedAlternatives.length === 0 ? "No verified alternatives found." : null,
    policy: {
      automaticSubstitution: false,
      clinicalNotice: "Medby never automatically replaces your selected or prescribed brand. Identical salt, strength, dosage form, route, and release type matches only.",
    },
    pincodeBranches: product.pincodeAvailability ? [product.pincodeAvailability] : [],
  };
}
