import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { istDateString } from "../../../../../lib/date-controls";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../../lib/vendor-branches";
import { buildInventoryWhere, inventoryCountsSql, inventoryExpressions, inventoryFrom, parseInventoryListQuery } from "../../../../../lib/vendor-inventory-list";
import { loadStockSummary, loadZeroStock } from "../../../../../lib/vendor-stock-alerts";

/**
 * Read-only inventory listing for the vendor Inventory screen. One row per stock batch
 * (`pharmacy_inventory`), scoped to the authenticated vendor (and the staff member's branch),
 * with server-side tabs, search, filters, pagination, KPI counts and CSV export.
 * Zero Stock is the exception: it lists products with nothing sellable, by the same
 * rule as the Dashboard and Stock Alerts.
 * Stock changes continue to go through the existing `POST /api/inventory` service.
 */

const isPg = (value: D1Database | DbClient): value is DbClient => Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");

const csvCell = (value: unknown) => {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

type Raw = Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "inventory.read");
    const q = parseInventoryListQuery(new URL(request.url));

    const result = await withDomainDb(async (conn) => {
      const branch = await resolveVendorBranchContext(conn, { vendorId, actorProfileId: profile.id, requestedBranchId: null });
      const branchId = branch.staffBranchId ?? null;
      const pg = isPg(conn);
      const run = async (sql: string, params: Array<string | number>) => (pg
        ? (await (conn as DbClient).query<Raw>(sql, params)).rows
        : (await (conn as D1Database).prepare(sql).bind(...params).all<Raw>()).results);

      const x = inventoryExpressions(pg);
      const filtered = buildInventoryWhere(pg, vendorId, branchId, q, "filtered");
      const filteredCounts = buildInventoryWhere(pg, vendorId, branchId, q, "base");
      const everything = buildInventoryWhere(pg, vendorId, branchId, q, "all");
      const exporting = q.format === "csv";
      const limit = exporting ? 5000 : q.pageSize;
      const offset = exporting ? 0 : (q.page - 1) * q.pageSize;
      const orderBy = q.tab === "expiry" ? (pg ? "i.expiry_date ASC, i.id ASC" : "date(i.expiry_date) ASC, i.id ASC") : "p.name ASC, i.expiry_date ASC, i.id ASC";

      const rowsSql = `SELECT i.id AS id, p.name AS product_name, p.trade_name AS trade_name, i.batch_number AS batch_number,
          ${pg ? "i.expiry_date::text" : "i.expiry_date"} AS expiry_date, ${pg ? "i.manufacturing_date::text" : "i.manufacturing_date"} AS manufacturing_date,
          i.dosage AS dosage, i.quantity AS quantity, i.reserved_quantity AS reserved_quantity, ${x.available} AS available_quantity,
          i.reorder_level AS reorder_level, i.purchase_price_paise AS purchase_price_paise, i.sale_price_paise AS sale_price_paise, i.mrp_paise AS mrp_paise,
          COALESCE(mf.name, p.manufacturer) AS manufacturer, cat.name AS category, i.quarantine_status AS quarantine_status,
          CASE WHEN i.expiry_date IS NOT NULL AND ${x.expiry} < ${x.today} THEN 'expired'
               WHEN i.expiry_date IS NOT NULL AND ${x.expiry} <= ${x.limit} THEN 'near_expiry' ELSE 'valid' END AS expiry_status
        ${inventoryFrom} WHERE ${filtered.where} ORDER BY ${orderBy} LIMIT ${filtered.ph(limit)} OFFSET ${filtered.ph(offset)}`;

      const [rows, tabCounts, kpiCounts] = await Promise.all([
        run(rowsSql, filtered.params),
        run(inventoryCountsSql(pg, filteredCounts.where), filteredCounts.params),
        run(inventoryCountsSql(pg, everything.where), everything.params),
      ]);

      let facets: { manufacturers: Raw[]; categories: Raw[] } | null = null;
      if (q.facets) {
        const f = buildInventoryWhere(pg, vendorId, branchId, q, "all");
        const [manufacturers, categories] = await Promise.all([
          run(`SELECT DISTINCT p.manufacturer_id AS id, COALESCE(mf.name, p.manufacturer) AS name ${inventoryFrom} WHERE ${f.where} AND p.manufacturer_id IS NOT NULL ORDER BY name LIMIT 300`, f.params),
          run(`SELECT DISTINCT p.category_id AS id, cat.name AS name ${inventoryFrom} WHERE ${f.where} AND p.category_id IS NOT NULL ORDER BY name LIMIT 300`, f.params),
        ]);
        facets = { manufacturers, categories };
      }
      const fallback = branch.branches.find((item) => item.isDefault) ?? branch.branches[0];
      const scope = { vendorId, branchId, defaultBranchId: fallback?.id ?? branch.activeBranchId };
      const today = istDateString();
      const [zeroSummary, zeroList] = await Promise.all([
        loadStockSummary(conn, scope, today),
        loadZeroStock(conn, scope, today, { period: "3m", search: q.query, batch: "", page: exporting ? 1 : q.page, pageSize: limit }),
      ]);
      return { rows, tabCounts: tabCounts[0] ?? {}, kpiCounts: kpiCounts[0] ?? {}, facets, zeroTotal: zeroSummary.zeroStockProducts, zeroList };
    });

    const zeroTab = q.tab === "zero";
    const rows = (zeroTab ? [] : result.rows).map((r) => ({
      id: num(r.id), productName: String(r.product_name ?? ""), tradeName: String(r.trade_name ?? ""), batchNumber: String(r.batch_number ?? ""),
      expiryDate: r.expiry_date ? String(r.expiry_date).slice(0, 10) : null, manufacturingDate: r.manufacturing_date ? String(r.manufacturing_date).slice(0, 10) : null,
      dosage: String(r.dosage ?? ""), quantity: num(r.quantity), reservedQuantity: num(r.reserved_quantity), availableQuantity: num(r.available_quantity),
      reorderLevel: num(r.reorder_level), purchasePricePaise: num(r.purchase_price_paise), salePricePaise: num(r.sale_price_paise), mrpPaise: num(r.mrp_paise),
      stockValuePaise: num(r.quantity) * (num(r.mrp_paise) || num(r.sale_price_paise)),
      manufacturer: String(r.manufacturer ?? ""), category: String(r.category ?? ""), quarantineStatus: String(r.quarantine_status ?? ""), expiryStatus: String(r.expiry_status ?? "valid"),
      status: num(r.available_quantity) === 0 ? "zero_stock" : num(r.available_quantity) <= num(r.reorder_level) ? "low_stock" : "in_stock",
    }));

    if (q.format === "csv" && zeroTab) {
      const lines = ["Product,Trade Name,Manufacturer,Branch,Last Stock Movement"].concat(result.zeroList.rows.map((r) => [r.name, r.tradeName, r.manufacturer, r.branch, r.lastStockAt ?? ""].map(csvCell).join(",")));
      return new Response(`\uFEFF${lines.join("\r\n")}\r\n`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="medby-zero-stock.csv"', "Cache-Control": "private, no-store" } });
    }

    if (q.format === "csv") {
      const header = ["Product", "Manufacturer", "Category", "Batch No.", "Expiry Date", "Mfg. Date", "Dosage", "Available Qty", "Reserved Qty", "Purchase Price (INR)", "Sale Price (INR)", "Stock Value (INR)", "Status"];
      const lines = [header.join(",")].concat(rows.map((r) => [r.productName, r.manufacturer, r.category, r.batchNumber, r.expiryDate ?? "", r.manufacturingDate ?? "", r.dosage,
        r.availableQuantity, r.reservedQuantity, (r.purchasePricePaise / 100).toFixed(2), (r.salePricePaise / 100).toFixed(2), (r.stockValuePaise / 100).toFixed(2), r.status].map(csvCell).join(",")));
      return new Response(`﻿${lines.join("\r\n")}\r\n`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="medby-inventory.csv"', "Cache-Control": "private, no-store" } });
    }

    const counts = (c: Raw) => ({ total: num(c.total), inStock: num(c.in_stock), low: num(c.low), zero: num(c.zero), current: num(c.current), nearExpiry: num(c.near_expiry) });
    const tab = { ...counts(result.tabCounts), zero: result.zeroList.pagination.total };
    const total = q.tab === "current" ? tab.current : q.tab === "low" ? tab.low : zeroTab ? tab.zero : tab.nearExpiry;
    return Response.json({
      rows, zeroProducts: zeroTab ? result.zeroList.rows : [], tabCounts: tab, kpis: { ...counts(result.kpiCounts), zero: result.zeroTotal }, facets: result.facets,
      pagination: { page: q.page, pageSize: q.pageSize, total, totalPages: Math.max(1, Math.ceil(total / q.pageSize)) },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
