import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { appendAuditEvent } from "../../../../../lib/audit";
import { errorResponse } from "../../../../../lib/auth-server";
import { completeOfflineSale, OfflinePosError } from "../../../../../lib/offline-pos";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../../lib/vendor-branches";

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

function boundedInteger(value: string | null, fallback: number, minimum: number, maximum: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

function respondToPosError(error: unknown) {
  if (error instanceof OfflinePosError) {
    return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
  }
  return errorResponse(error);
}

type PosSaleListRow = {
  id: number;
  saleNumber: string;
  invoiceNumber: string;
  customerName: string;
  customerPhone: string;
  paymentMode: string;
  totalPaise: number;
  createdAt: string;
  totalCount: number;
};

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "sale.write");
    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId") ? Number(url.searchParams.get("branchId")) : null;
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase().replace(/[%_]/g, "").slice(0, 100);
    const page = boundedInteger(url.searchParams.get("page"), 1, 1, 100_000);
    const pageSize = boundedInteger(url.searchParams.get("pageSize"), 20, 5, 50);
    const search = `%${query}%`;
    const rows = await withDomainDb(async (db) => {
      const branchCtx = await resolveVendorBranchContext(db, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId,
      });
      const filterBranchId = branchCtx.staffBranchId ?? requestedBranchId;
      if (isPgClient(db)) {
        const pgResult = await db.query<PosSaleListRow>(`
          SELECT sale.id, sale.sale_number AS "saleNumber", invoice.invoice_number AS "invoiceNumber",
            sale.customer_name AS "customerName", sale.customer_phone AS "customerPhone",
            sale.payment_mode AS "paymentMode", sale.total_paise AS "totalPaise", sale.created_at AS "createdAt",
            COUNT(*) OVER()::int AS "totalCount"
          FROM offline_sales sale
          JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
          JOIN tax_invoices invoice ON invoice.source_type = 'offline_sale' AND invoice.source_id = sale.id
          WHERE sale.vendor_id = $1 AND ($6::bigint IS NULL OR sale.branch_id = $6)
            AND ($2 = '' OR lower(sale.sale_number) LIKE $3
            OR lower(sale.customer_name) LIKE $3 OR sale.customer_phone LIKE $3 OR lower(invoice.invoice_number) LIKE $3)
          ORDER BY sale.created_at DESC, sale.id DESC LIMIT $4 OFFSET $5
        `, [vendorId, query, search, pageSize, (page - 1) * pageSize, filterBranchId]);
        return pgResult.rows;
      }
      const d1Result = await db.prepare(`
        SELECT sale.id, sale.sale_number AS saleNumber, invoice.invoice_number AS invoiceNumber,
          sale.customer_name AS customerName, sale.customer_phone AS customerPhone,
          sale.payment_mode AS paymentMode, sale.total_paise AS totalPaise, sale.created_at AS createdAt,
          COUNT(*) OVER() AS totalCount
        FROM offline_sales sale
        JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
        JOIN tax_invoices invoice ON invoice.source_type = 'offline_sale' AND invoice.source_id = sale.id
        WHERE sale.vendor_id = ? AND (? IS NULL OR sale.branch_id = ?)
          AND (? = '' OR lower(sale.sale_number) LIKE ?
          OR lower(sale.customer_name) LIKE ? OR sale.customer_phone LIKE ? OR lower(invoice.invoice_number) LIKE ?)
        ORDER BY sale.created_at DESC, sale.id DESC LIMIT ? OFFSET ?
      `).bind(vendorId, filterBranchId, filterBranchId, query, search, search, search, search, pageSize, (page - 1) * pageSize).all<PosSaleListRow>();
      return d1Result.results;
    });
    const total = Number(rows[0]?.totalCount ?? 0);
    return Response.json({
      sales: rows.map((row) => {
        const { totalCount, ...sale } = row;
        void totalCount;
        return sale;
      }),
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return respondToPosError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "sale.write");
    const body = await request.json() as Record<string, unknown>;
    const requestedBranchId = body?.branchId ? Number(body.branchId) : null;
    const requestId = request.headers.get("cf-ray") ?? "";
    const result = await withDomainDb(async (database) => {
      const branchCtx = await resolveVendorBranchContext(database, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId,
      });
      const completed = await completeOfflineSale({
        database,
        vendorId,
        actorProfileId: profile.id,
        branchId: branchCtx.activeBranchId,
        body,
        requestId,
      });
      if (!completed.replayed && !isPgClient(database)) {
        await appendAuditEvent({
          vendorId,
          actorProfileId: profile.id,
          action: "offline_sale.completed",
          entityType: "offline_sale",
          entityId: completed.receipt.id,
          after: { saleNumber: completed.receipt.saleNumber, totalPaise: completed.receipt.totalPaise },
          requestId,
        }, database).catch(() => undefined);
      }
      return completed;
    });
    return Response.json(result, {
      status: result.replayed ? 200 : 201,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return respondToPosError(error);
  }
}
