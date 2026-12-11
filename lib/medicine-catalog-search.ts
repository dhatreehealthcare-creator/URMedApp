import type { DbQueryable } from "../db/client.ts";
import { cleanText, normalizeName } from "./product-master.ts";

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && (db as DbQueryable).engine === "postgres");
}

export type CatalogMedicineSuggestion = {
  id: number;
  name: string;
  brand: string;
  brandFamily: string;
  manufacturerName: string;
  composition: string;
  category: string;
  packType: string;
  packaging: string;
  schedule: string;
  mrpPaise: number | null;
  gstPercent: number | null;
  hsnCode: string;
  indiaStatus: string;
  statusDetail: string;
  isAvailable: boolean;
};

export type CatalogManufacturerSuggestion = {
  id: number;
  name: string;
  productCount: number;
  mainCategory: string;
};

function isAvailableStatus(indiaStatus: string): boolean {
  return indiaStatus === "" || indiaStatus.startsWith("Available");
}

type RawMedicineRow = {
  id: number | string;
  name: string;
  brand: string;
  brand_family: string;
  manufacturer_name: string;
  composition: string;
  category: string;
  pack_type: string;
  packaging: string;
  schedule: string;
  mrp_paise: number | string | null;
  gst_percent: number | string | null;
  hsn_code: string;
  india_status: string;
  status_detail: string;
};

function mapMedicineRow(row: RawMedicineRow): CatalogMedicineSuggestion {
  return {
    id: Number(row.id),
    name: row.name,
    brand: row.brand,
    brandFamily: row.brand_family,
    manufacturerName: row.manufacturer_name,
    composition: row.composition,
    category: row.category,
    packType: row.pack_type,
    packaging: row.packaging,
    schedule: row.schedule,
    mrpPaise: row.mrp_paise === null ? null : Number(row.mrp_paise),
    gstPercent: row.gst_percent === null ? null : Number(row.gst_percent),
    hsnCode: row.hsn_code,
    indiaStatus: row.india_status,
    statusDetail: row.status_detail,
    isAvailable: isAvailableStatus(row.india_status),
  };
}

/**
 * The source list repeats some products (same name, maker, composition and pack),
 * so only the first of each is shown. The rows themselves are left in place.
 */
export function uniqueMedicines<T extends Pick<CatalogMedicineSuggestion, "name" | "manufacturerName" | "composition" | "packaging">>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = [row.name, row.manufacturerName, row.composition, row.packaging].map(normalizeName).join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Typeahead search over the ungoverned catalog_medicines reference table imported
 * from a third-party Indian medicine database (see db/pg/0012_medicine_catalog_reference.sql).
 * Purely a fill-helper for the product-master "Submit a medicine" form — results are
 * NOT governed products and carry no approval state.
 */
export async function searchCatalogMedicines(
  conn: D1Database | DbQueryable,
  queryRaw: string,
  limitRaw = 12,
): Promise<CatalogMedicineSuggestion[]> {
  const query = normalizeName(cleanText(queryRaw, 260));
  const limit = Math.min(Math.max(limitRaw || 12, 1), 25);
  if (!query) return [];
  const likeParam = `%${query}%`;
  const prefixParam = `${query}%`;

  if (isPgQueryable(conn)) {
    const sql = `
      SELECT id, name, brand, brand_family, manufacturer_name, composition, category,
             pack_type, packaging, schedule, mrp_paise, gst_percent, hsn_code,
             india_status, status_detail
      FROM catalog_medicines
      WHERE normalized_name LIKE $1 OR normalized_brand LIKE $1 OR lower(composition) LIKE $1
      ORDER BY
        (normalized_name LIKE $2 OR normalized_brand LIKE $2) DESC,
        (lower(composition) LIKE $2) DESC,
        length(name) ASC,
        name ASC
      LIMIT $3
    `;
    const result = await conn.query<RawMedicineRow>(sql, [likeParam, prefixParam, limit * 3]);
    return uniqueMedicines(result.rows.map(mapMedicineRow)).slice(0, limit);
  }

  const db = conn as D1Database;
  const sql = `
    SELECT id, name, brand, brand_family, manufacturer_name, composition, category,
           pack_type, packaging, schedule, mrp_paise, gst_percent, hsn_code,
           india_status, status_detail
    FROM catalog_medicines
    WHERE normalized_name LIKE ?1 OR normalized_brand LIKE ?1 OR lower(composition) LIKE ?1
    ORDER BY
      (normalized_name LIKE ?2 OR normalized_brand LIKE ?2) DESC,
      (lower(composition) LIKE ?2) DESC,
      length(name) ASC,
      name ASC
    LIMIT ?3
  `;
  const result = await db.prepare(sql).bind(likeParam, prefixParam, limit * 3).all<RawMedicineRow>();
  return uniqueMedicines((result.results ?? []).map(mapMedicineRow)).slice(0, limit);
}

type RawManufacturerRow = {
  id: number | string;
  name: string;
  product_count: number | string;
  main_category: string;
};

function mapManufacturerRow(row: RawManufacturerRow): CatalogManufacturerSuggestion {
  return {
    id: Number(row.id),
    name: row.name,
    productCount: Number(row.product_count ?? 0),
    mainCategory: row.main_category,
  };
}

/**
 * Typeahead search over the ungoverned catalog_manufacturers reference table — a
 * fill-helper for manufacturer-name fields, separate from the governed `manufacturers`
 * table and its canonical-state/alias/change-request workflow.
 */
export async function searchCatalogManufacturers(
  conn: D1Database | DbQueryable,
  queryRaw: string,
  limitRaw = 12,
): Promise<CatalogManufacturerSuggestion[]> {
  const query = normalizeName(cleanText(queryRaw, 260));
  const limit = Math.min(Math.max(limitRaw || 12, 1), 25);
  if (!query) return [];
  const likeParam = `%${query}%`;
  const prefixParam = `${query}%`;

  if (isPgQueryable(conn)) {
    const sql = `
      SELECT id, name, product_count, main_category
      FROM catalog_manufacturers
      WHERE normalized_name LIKE $1
      ORDER BY (normalized_name LIKE $2) DESC, product_count DESC, name ASC
      LIMIT $3
    `;
    const result = await conn.query<RawManufacturerRow>(sql, [likeParam, prefixParam, limit]);
    return result.rows.map(mapManufacturerRow);
  }

  const db = conn as D1Database;
  const sql = `
    SELECT id, name, product_count, main_category
    FROM catalog_manufacturers
    WHERE normalized_name LIKE ?1
    ORDER BY (normalized_name LIKE ?2) DESC, product_count DESC, name ASC
    LIMIT ?3
  `;
  const result = await db.prepare(sql).bind(likeParam, prefixParam, limit).all<RawManufacturerRow>();
  return (result.results ?? []).map(mapManufacturerRow);
}
