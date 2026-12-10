import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../../lib/vendor-branches";
import { buildPurchaseWhere, parsePurchaseListQuery, purchaseFrom, purchaseStatusSql } from "../../../../../lib/vendor-purchases-list";

/**
 * Read-only, paginated purchase listing. Creating, approving and receiving purchases (and therefore
 * every stock change) stays in the existing `/api/purchases` services.
 */

const isPg = (value: D1Database | DbClient): value is DbClient => Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
type Raw = Record<string, unknown>;

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const q = parsePurchaseListQuery(new URL(request.url));
    const result = await withDomainDb(async (conn) => {
      const branch = await resolveVendorBranchContext(conn, { vendorId, actorProfileId: profile.id, requestedBranchId: null });
      const branchId = branch.staffBranchId ?? null;
      const pg = isPg(conn);
      const run = async (sql: string, params: Array<string | number>) => (pg
        ? (await (conn as DbClient).query<Raw>(sql, params)).rows
        : (await (conn as D1Database).prepare(sql).bind(...params).all<Raw>()).results);

      const list = buildPurchaseWhere(pg, vendorId, branchId, q, true);
      const counts = buildPurchaseWhere(pg, vendorId, branchId, q, false);
      const listSql = `SELECT po.id AS id, po.purchase_number AS purchase_number, po.invoice_number AS invoice_number,
          po.invoice_date AS invoice_date, po.total_paise AS total_paise, ${purchaseStatusSql} AS status,
          s.business_name AS supplier_name, COALESCE(vb.name, 'Main Branch') AS branch_name,
          (SELECT COALESCE(SUM(i.quantity + i.free_quantity), 0) FROM purchase_order_items i WHERE i.purchase_order_id = po.id) AS ordered_units,
          (SELECT COALESCE(SUM(i.received_quantity + i.received_free_quantity), 0) FROM purchase_order_items i WHERE i.purchase_order_id = po.id) AS received_units
        ${purchaseFrom} WHERE ${list.where} ORDER BY po.invoice_date DESC, po.id DESC LIMIT ${list.ph(q.pageSize)} OFFSET ${list.ph((q.page - 1) * q.pageSize)}`;
      const [rows, grouped] = await Promise.all([
        run(listSql, list.params),
        run(`SELECT ${purchaseStatusSql} AS status, COUNT(*) AS count ${purchaseFrom} WHERE ${counts.where} GROUP BY ${purchaseStatusSql}`, counts.params),
      ]);
      return { rows, grouped };
    });

    const counts: Record<string, number> = { all: 0, draft: 0, submitted: 0, approved: 0, partially_received: 0, received: 0, cancelled: 0 };
    for (const row of result.grouped) {
      counts[String(row.status)] = Number(row.count);
      counts.all += Number(row.count);
    }
    const total = counts[q.status] ?? 0;
    return Response.json({
      purchases: result.rows.map((r) => ({
        id: Number(r.id), purchaseNumber: String(r.purchase_number ?? ""), invoiceNumber: String(r.invoice_number ?? ""),
        invoiceDate: String(r.invoice_date ?? "").slice(0, 10), totalPaise: Number(r.total_paise), status: String(r.status),
        supplierName: String(r.supplier_name ?? ""), branchName: String(r.branch_name ?? ""),
        orderedUnits: Number(r.ordered_units), receivedUnits: Number(r.received_units),
      })),
      counts,
      pagination: { page: q.page, pageSize: q.pageSize, total, totalPages: Math.max(1, Math.ceil(total / q.pageSize)) },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
