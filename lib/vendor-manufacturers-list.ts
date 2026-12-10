import { escapeProductSqlLike, normalizeName } from "./product-master.ts";

export type ManufacturerListQuery = { query: string; page: number; pageSize: number };

const bounded = (value: string | null, fallback: number, min: number, max: number) => {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export function parseManufacturerListQuery(input: URL | URLSearchParams): ManufacturerListQuery {
  const p = input instanceof URL ? input.searchParams : input;
  return {
    query: (p.get("q") ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
    page: bounded(p.get("page"), 1, 1, 100_000),
    pageSize: bounded(p.get("pageSize"), 20, 5, 50),
  };
}

/** Only active canonical manufacturers, matching the existing governance rule. */
export const manufacturerFrom = `FROM manufacturers m
  JOIN manufacturer_canonical_state state ON state.manufacturer_id = m.id AND state.status = 'active'`;

/** Search matches the business name or a recorded alias, using the same normalisation as the catalogue. */
export function buildManufacturerWhere(pg: boolean, q: ManufacturerListQuery) {
  const params: Array<string | number> = [];
  const ph = (value: string | number) => { params.push(value); return pg ? `$${params.length}` : "?"; };
  let where = "1 = 1";
  if (q.query) {
    const normalized = normalizeName(q.query);
    if (!normalized) return { where: "1 = 0", params, ph };
    const pattern = `%${escapeProductSqlLike(normalized)}%`;
    where = `(m.normalized_name LIKE ${ph(pattern)} ESCAPE '\\' OR EXISTS (SELECT 1 FROM manufacturer_aliases a WHERE a.manufacturer_id = m.id AND a.normalized_alias LIKE ${ph(pattern)} ESCAPE '\\'))`;
  }
  return { where, params, ph };
}
