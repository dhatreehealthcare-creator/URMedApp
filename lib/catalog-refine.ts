import type { CatalogItemDto } from "./customer-catalog";

/**
 * Post-ranking refinement for the customer Search & Results screen.
 * The relevance search itself (lib/customer-catalog.ts) is untouched; these helpers only
 * filter / sort / count the already-ranked, bounded candidate set it returned.
 */
export type CatalogSort = "relevance" | "price_asc" | "price_desc" | "name_asc" | "discount_desc";

export const CATALOG_SORTS: ReadonlyArray<{ value: CatalogSort; label: string }> = [
  { value: "relevance", label: "Relevance" },
  { value: "price_asc", label: "Price: Low to High" },
  { value: "price_desc", label: "Price: High to Low" },
  { value: "discount_desc", label: "Discount: High to Low" },
  { value: "name_asc", label: "Name: A to Z" },
];

export type CatalogRefineOptions = {
  dosageForms: string[];
  manufacturers: string[];
  minPricePaise: number | null;
  maxPricePaise: number | null;
  availability: Array<"in_stock" | "out_of_stock">;
  prescription: Array<"rx" | "otc">;
  sort: CatalogSort;
};

export type FacetEntry = { value: string; count: number };
export type CatalogFacets = {
  dosageForms: FacetEntry[];
  manufacturers: FacetEntry[];
  priceMinPaise: number | null;
  priceMaxPaise: number | null;
  inStock: number;
  outOfStock: number;
  rx: number;
  otc: number;
};

export function parseCatalogSort(raw: string | null | undefined): CatalogSort {
  return CATALOG_SORTS.some((s) => s.value === raw) ? (raw as CatalogSort) : "relevance";
}

function list(raw: string | null | undefined): string[] {
  return (raw ?? "").split("|").map((v) => v.trim()).filter(Boolean).slice(0, 25);
}

function paise(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export function parseRefineOptions(params: URLSearchParams): CatalogRefineOptions {
  return {
    dosageForms: list(params.get("dosageForm")),
    manufacturers: list(params.get("manufacturer")),
    minPricePaise: paise(params.get("minPricePaise")),
    maxPricePaise: paise(params.get("maxPricePaise")),
    availability: list(params.get("availability")).filter((v): v is "in_stock" | "out_of_stock" => v === "in_stock" || v === "out_of_stock"),
    prescription: list(params.get("prescription")).filter((v): v is "rx" | "otc" => v === "rx" || v === "otc"),
    sort: parseCatalogSort(params.get("sort")),
  };
}

export function hasActiveRefinement(o: CatalogRefineOptions): boolean {
  return Boolean(
    o.dosageForms.length || o.manufacturers.length || o.minPricePaise !== null || o.maxPricePaise !== null ||
    o.availability.length || o.prescription.length,
  );
}

const displayPrice = (item: CatalogItemDto): number | null => item.salePricePaise ?? item.referenceSalePricePaise;
const brandOf = (item: CatalogItemDto): string => (item.manufacturer || item.marketer || "").trim();
const discountOf = (item: CatalogItemDto): number =>
  item.mrpPaise && item.salePricePaise && item.mrpPaise > item.salePricePaise
    ? (item.mrpPaise - item.salePricePaise) / item.mrpPaise
    : 0;

export function matchesRefinement(item: CatalogItemDto, o: CatalogRefineOptions): boolean {
  if (o.dosageForms.length && !o.dosageForms.includes(item.dosageForm)) return false;
  if (o.manufacturers.length && !o.manufacturers.includes(brandOf(item))) return false;
  const price = displayPrice(item);
  if (o.minPricePaise !== null && (price === null || price < o.minPricePaise)) return false;
  if (o.maxPricePaise !== null && (price === null || price > o.maxPricePaise)) return false;
  if (o.availability.length) {
    const status = item.inventoryId ? "in_stock" : "out_of_stock";
    if (!o.availability.includes(status)) return false;
  }
  if (o.prescription.length) {
    const status = item.prescriptionRequired ? "rx" : "otc";
    if (!o.prescription.includes(status)) return false;
  }
  return true;
}

export function sortCatalogItems(items: CatalogItemDto[], sort: CatalogSort): CatalogItemDto[] {
  if (sort === "relevance") return items;
  const copy = items.map((item, index) => ({ item, index }));
  const priceKey = (i: CatalogItemDto, missing: number) => displayPrice(i) ?? missing;
  copy.sort((a, b) => {
    let diff = 0;
    if (sort === "price_asc") diff = priceKey(a.item, Infinity) - priceKey(b.item, Infinity);
    else if (sort === "price_desc") diff = priceKey(b.item, -1) - priceKey(a.item, -1);
    else if (sort === "discount_desc") diff = discountOf(b.item) - discountOf(a.item);
    else if (sort === "name_asc") diff = a.item.name.localeCompare(b.item.name, "en", { sensitivity: "base" });
    return Number.isNaN(diff) || diff === 0 ? a.index - b.index : diff;
  });
  return copy.map((c) => c.item);
}

function tally(values: string[]): FacetEntry[] {
  const map = new Map<string, number>();
  for (const v of values) if (v) map.set(v, (map.get(v) ?? 0) + 1);
  return [...map.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Facet counts over the candidate set (before refinement, so counts stay stable while filtering). */
export function buildFacets(items: CatalogItemDto[]): CatalogFacets {
  const prices = items.map(displayPrice).filter((p): p is number => p !== null);
  return {
    dosageForms: tally(items.map((i) => i.dosageForm)),
    manufacturers: tally(items.map(brandOf)),
    priceMinPaise: prices.length ? Math.min(...prices) : null,
    priceMaxPaise: prices.length ? Math.max(...prices) : null,
    inStock: items.filter((i) => i.inventoryId).length,
    outOfStock: items.filter((i) => !i.inventoryId).length,
    rx: items.filter((i) => i.prescriptionRequired).length,
    otc: items.filter((i) => !i.prescriptionRequired).length,
  };
}
