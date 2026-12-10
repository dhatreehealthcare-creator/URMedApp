import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../../lib/vendor-branches";
import { buildUnifiedOrdersSql as buildUnified, parseOrdersListQuery } from "../../../../../lib/vendor-orders-list";

/**
 * Read-only listing for the vendor Orders screen: online orders (`orders`) and counter sales
 * (`offline_sales`) presented side by side. The two tables keep their own identity (`kind`); rows
 * are never merged or rewritten. Vendor id always comes from the authenticated session.
 */

type ListRow = {
  kind: "online" | "offline";
  id: number;
  number: string;
  customerName: string;
  customerPhone: string;
  createdAt: string;
  totalPaise: number;
  orderStatus: string;
  deliveryStatus: string;
  prescriptionStatus: string;
  prescriptionDocs: number;
  paymentStatus: string;
  paymentMode: string;
};

function isPgClient(value: D1Database | DbClient): value is DbClient {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

const camelRow = (row: Record<string, unknown>): ListRow => ({
  kind: row.kind as ListRow["kind"],
  id: Number(row.id),
  number: String(row.number),
  customerName: String(row.customer_name ?? ""),
  customerPhone: String(row.customer_phone ?? ""),
  createdAt: String(row.created_at),
  totalPaise: Number(row.total_paise),
  orderStatus: String(row.order_status),
  deliveryStatus: String(row.delivery_status),
  prescriptionStatus: String(row.prescription_status),
  prescriptionDocs: Number(row.prescription_docs),
  paymentStatus: String(row.payment_status),
  paymentMode: String(row.payment_mode ?? ""),
});

const csvCell = (value: unknown) => {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // neutralise spreadsheet formulas
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "sale.write");
    const q = parseOrdersListQuery(new URL(request.url));

    const result = await withDomainDb(async (conn) => {
      const branch = await resolveVendorBranchContext(conn, { vendorId, actorProfileId: profile.id, requestedBranchId: null });
      const branchId = branch.staffBranchId ?? null;
      const pg = isPgClient(conn);

      const run = async <T extends Record<string, unknown>>(sql: string, params: Array<string | number>) => {
        if (pg) return (await (conn as DbClient).query<T>(sql, params)).rows;
        return (await (conn as D1Database).prepare(sql).bind(...params).all<T>()).results;
      };

      const filtered = buildUnified(pg, vendorId, branchId, q, true);
      const base = buildUnified(pg, vendorId, branchId, q, false);
      const kindFilter = q.type === "all" ? "" : `WHERE u.kind = ${filtered.ph(q.type)}`;
      const order = pg ? "u.created_at DESC, u.id DESC" : "datetime(u.created_at) DESC, u.id DESC";
      const exporting = q.format === "csv";
      const limit = exporting ? 5000 : q.pageSize;
      const offset = exporting ? 0 : (q.page - 1) * q.pageSize;
      const limitSql = `LIMIT ${filtered.ph(limit)} OFFSET ${filtered.ph(offset)}`;

      const [rows, tabs, chips] = await Promise.all([
        run<Record<string, unknown>>(`SELECT u.* FROM (${filtered.sql}) u ${kindFilter} ORDER BY ${order} ${limitSql}`, filtered.params),
        // Tab counts follow the active search, dates and chip filters (not the tab itself).
        run<{ kind: string; count: number }>(`SELECT u.kind AS kind, COUNT(*) AS count FROM (${buildUnified(pg, vendorId, branchId, q, true).sql}) u GROUP BY u.kind`, buildUnified(pg, vendorId, branchId, q, true).params),
        run<Record<string, number>>(`SELECT
            COUNT(*) AS "all",
            COALESCE(SUM(CASE WHEN u.prescription_status = 'pending_review' THEN 1 ELSE 0 END), 0) AS "rxPending",
            COALESCE(SUM(CASE WHEN u.prescription_status = 'clarification_required' THEN 1 ELSE 0 END), 0) AS "rxClarification",
            COALESCE(SUM(CASE WHEN u.prescription_status = 'approved' THEN 1 ELSE 0 END), 0) AS "rxApproved",
            COALESCE(SUM(CASE WHEN u.prescription_status = 'rejected' THEN 1 ELSE 0 END), 0) AS "rxRejected",
            COALESCE(SUM(CASE WHEN u.delivery_status = 'packed' THEN 1 ELSE 0 END), 0) AS "packed",
            COALESCE(SUM(CASE WHEN u.delivery_status = 'out_for_delivery' THEN 1 ELSE 0 END), 0) AS "outForDelivery",
            COALESCE(SUM(CASE WHEN u.delivery_status = 'delivered' THEN 1 ELSE 0 END), 0) AS "delivered"
          FROM (${base.sql}) u WHERE u.kind = 'online'`, base.params),
      ]);
      return { rows, tabs, chips: chips[0] ?? {} };
    });

    const online = Number(result.tabs.find((tab) => tab.kind === "online")?.count ?? 0);
    const offline = Number(result.tabs.find((tab) => tab.kind === "offline")?.count ?? 0);
    const rows = result.rows.map(camelRow);

    if (q.format === "csv") {
      const header = ["Type", "Number", "Customer", "Phone", "Date (UTC)", "Amount (INR)", "Order status", "Delivery status", "Prescription status", "Payment"];
      const lines = [header.join(",")].concat(rows.map((row) => [
        row.kind === "online" ? "Online" : "Offline", row.number, row.customerName, row.customerPhone, row.createdAt,
        (row.totalPaise / 100).toFixed(2), row.orderStatus, row.deliveryStatus, row.prescriptionStatus, row.kind === "online" ? row.paymentStatus : row.paymentMode,
      ].map(csvCell).join(",")));
      return new Response(`﻿${lines.join("\r\n")}\r\n`, {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="medby-orders.csv"', "Cache-Control": "private, no-store" },
      });
    }

    const total = q.type === "online" ? online : q.type === "offline" ? offline : online + offline;
    return Response.json({
      rows,
      counts: { all: online + offline, online, offline },
      chips: Object.fromEntries(Object.entries(result.chips).map(([key, value]) => [key, Number(value)])),
      pagination: { page: q.page, pageSize: q.pageSize, total, totalPages: Math.max(1, Math.ceil(total / q.pageSize)) },
      filters: q,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
