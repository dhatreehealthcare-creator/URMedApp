import { escapeLike } from "./vendor-orders-list.ts";

export const inventoryTabs = ["current", "low", "expiry", "zero"] as const;
export type InventoryTab = typeof inventoryTabs[number];

export type InventoryListQuery = {
  tab: InventoryTab;
  query: string;
  batch: string;
  manufacturerId: number | null;
  categoryId: number | null;
  page: number;
  pageSize: number;
  format: "json" | "csv";
  facets: boolean;
};

const positiveInt = (value: string | null) => {
  const parsed = Number(value);
  return value && Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};
const bounded = (value: string | null, fallback: number, min: number, max: number) => {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export function parseInventoryListQuery(input: URL | URLSearchParams): InventoryListQuery {
  const p = input instanceof URL ? input.searchParams : input;
  const tab = p.get("tab");
  return {
    tab: (inventoryTabs as readonly string[]).includes(tab ?? "") ? tab as InventoryTab : "current",
    query: (p.get("q") ?? "").trim().replace(/\s+/g, " ").slice(0, 100),
    batch: (p.get("batch") ?? "").trim().slice(0, 80),
    manufacturerId: positiveInt(p.get("manufacturerId")),
    categoryId: positiveInt(p.get("categoryId")),
    page: bounded(p.get("page"), 1, 1, 100_000),
    pageSize: bounded(p.get("pageSize"), 20, 5, 50),
    format: p.get("format") === "csv" ? "csv" : "json",
    facets: p.get("facets") === "1",
  };
}

/**
 * Stock classification (same arithmetic as the existing inventory API / summary):
 *   available = GREATEST(0, quantity - reserved_quantity)
 *   zero      : available = 0
 *   low       : 0 < available <= reorder_level
 *   in stock  : available > reorder_level
 *   near expiry: quantity > 0, expiry today..today+3 months (IST date)
 */
export function inventoryExpressions(pg: boolean) {
  const available = pg ? "GREATEST(0, i.quantity - i.reserved_quantity)" : "MAX(0, i.quantity - i.reserved_quantity)";
  const today = pg ? "(NOW() AT TIME ZONE 'Asia/Kolkata')::date" : "date('now', '+330 minutes')";
  const limit = pg ? "((NOW() AT TIME ZONE 'Asia/Kolkata')::date + INTERVAL '3 months')::date" : "date('now', '+330 minutes', '+3 months')";
  const expiry = pg ? "i.expiry_date" : "date(i.expiry_date)";
  return { available, today, limit, expiry };
}

export function buildInventoryWhere(pg: boolean, vendorId: number, branchId: number | null, q: InventoryListQuery, scope: "base" | "filtered" | "all") {
  const params: Array<string | number> = [];
  const ph = (value: string | number) => { params.push(value); return pg ? `$${params.length}` : "?"; };
  const like = pg ? "ILIKE" : "LIKE";
  const x = inventoryExpressions(pg);
  const where = [`i.vendor_id = ${ph(vendorId)}`, pg ? "i.active = TRUE" : "i.active = 1"];
  if (branchId !== null) where.push(`i.branch_id = ${ph(branchId)}`);
  if (scope !== "all") {
    if (q.query) {
      const pattern = `%${escapeLike(q.query)}%`;
      const idClause = /^\d+$/.test(q.query) ? ` OR p.legacy_id = ${ph(Number(q.query))}` : "";
      where.push(`(p.name ${like} ${ph(pattern)} ESCAPE '\\' OR p.trade_name ${like} ${ph(pattern)} ESCAPE '\\' OR p.generic_name ${like} ${ph(pattern)} ESCAPE '\\' OR i.batch_number ${like} ${ph(pattern)} ESCAPE '\\'${idClause})`);
    }
    if (q.batch) where.push(`i.batch_number ${like} ${ph(`%${escapeLike(q.batch)}%`)} ESCAPE '\\'`);
    if (q.manufacturerId) where.push(`p.manufacturer_id = ${ph(q.manufacturerId)}`);
    if (q.categoryId) where.push(`p.category_id = ${ph(q.categoryId)}`);
  }
  if (scope === "filtered") {
    if (q.tab === "current") where.push(`${x.available} > 0`);
    else if (q.tab === "low") where.push(`${x.available} > 0 AND ${x.available} <= i.reorder_level`);
    else if (q.tab === "zero") where.push(`${x.available} = 0`);
    else where.push(`i.quantity > 0 AND i.expiry_date IS NOT NULL AND ${x.expiry} >= ${x.today} AND ${x.expiry} <= ${x.limit}`);
  }
  return { where: where.join(" AND "), params, ph };
}

export const inventoryFrom = `FROM pharmacy_inventory i
  JOIN products p ON p.id = i.product_id
  LEFT JOIN manufacturers mf ON mf.id = p.manufacturer_id
  LEFT JOIN categories cat ON cat.id = p.category_id`;

export function inventoryCountsSql(pg: boolean, where: string) {
  const x = inventoryExpressions(pg);
  const near = `i.quantity > 0 AND i.expiry_date IS NOT NULL AND ${x.expiry} >= ${x.today} AND ${x.expiry} <= ${x.limit}`;
  return `SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN ${x.available} > i.reorder_level THEN 1 ELSE 0 END), 0) AS in_stock,
      COALESCE(SUM(CASE WHEN ${x.available} > 0 AND ${x.available} <= i.reorder_level THEN 1 ELSE 0 END), 0) AS low,
      COALESCE(SUM(CASE WHEN ${x.available} = 0 THEN 1 ELSE 0 END), 0) AS zero,
      COALESCE(SUM(CASE WHEN ${x.available} > 0 THEN 1 ELSE 0 END), 0) AS current,
      COALESCE(SUM(CASE WHEN ${near} THEN 1 ELSE 0 END), 0) AS near_expiry
    ${inventoryFrom} WHERE ${where}`;
}

/** Fixed-point GST maths in integer paise (shared by the Stock Entry preview and tests). */
export function stockEntryTotals(purchasePricePaise: number, quantity: number, gstPercent: number) {
  const amount = Math.round(purchasePricePaise * quantity);
  const tax = Math.round((amount * gstPercent) / 100);
  return { amountPaise: amount, taxPaise: tax, totalPaise: amount + tax };
}
