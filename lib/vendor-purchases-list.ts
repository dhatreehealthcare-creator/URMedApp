import { escapeLike, validIsoDate } from "./vendor-orders-list.ts";

export const purchaseTabs = ["all", "draft", "submitted", "approved", "partially_received", "received", "cancelled"] as const;
export type PurchaseTab = typeof purchaseTabs[number];

export type PurchaseListQuery = { status: PurchaseTab; query: string; from: string; to: string; page: number; pageSize: number };

const bounded = (value: string | null, fallback: number, min: number, max: number) => {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

export function parsePurchaseListQuery(input: URL | URLSearchParams): PurchaseListQuery {
  const p = input instanceof URL ? input.searchParams : input;
  const status = p.get("status") ?? "";
  let from = validIsoDate(p.get("from"));
  let to = validIsoDate(p.get("to"));
  if (from && to && from > to) [from, to] = [to, from];
  return {
    status: (purchaseTabs as readonly string[]).includes(status) ? status as PurchaseTab : "all",
    query: (p.get("q") ?? "").trim().replace(/\s+/g, " ").slice(0, 100),
    from,
    to,
    page: bounded(p.get("page"), 1, 1, 100_000),
    pageSize: bounded(p.get("pageSize"), 20, 5, 50),
  };
}

/**
 * Stored legacy values map to the current lifecycle, matching the existing purchases API. A draft that
 * has been sent for approval (intake_stage = submitted) is reported as "submitted".
 */
export const purchaseStatusSql = "CASE WHEN po.status = 'posted' THEN 'received' WHEN po.status = 'draft' AND po.intake_stage = 'submitted' THEN 'submitted' WHEN po.status = 'posting' THEN 'draft' ELSE po.status END";

export const purchaseFrom = `FROM purchase_orders po
  JOIN suppliers s ON s.id = po.supplier_id
  LEFT JOIN vendor_branches vb ON vb.id = po.branch_id`;

export function buildPurchaseWhere(pg: boolean, vendorId: number, branchId: number | null, q: PurchaseListQuery, withStatus: boolean) {
  const params: Array<string | number> = [];
  const ph = (value: string | number) => { params.push(value); return pg ? `$${params.length}` : "?"; };
  const like = pg ? "ILIKE" : "LIKE";
  const where = [`po.vendor_id = ${ph(vendorId)}`];
  if (branchId !== null) where.push(`po.branch_id = ${ph(branchId)}`);
  if (q.query) {
    const pattern = `%${escapeLike(q.query)}%`;
    where.push(`(po.purchase_number ${like} ${ph(pattern)} ESCAPE '\\' OR po.invoice_number ${like} ${ph(pattern)} ESCAPE '\\' OR s.business_name ${like} ${ph(pattern)} ESCAPE '\\')`);
  }
  const day = pg ? "po.invoice_date::date" : "date(po.invoice_date)";
  if (q.from) where.push(`${day} >= ${ph(q.from)}${pg ? "::date" : ""}`);
  if (q.to) where.push(`${day} <= ${ph(q.to)}${pg ? "::date" : ""}`);
  if (withStatus && q.status !== "all") where.push(`${purchaseStatusSql} = ${ph(q.status)}`);
  return { where: where.join(" AND "), params, ph };
}
