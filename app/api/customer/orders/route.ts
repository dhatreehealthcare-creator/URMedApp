import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { errorResponse, requireLocalProfile } from "../../../../lib/auth-server";
import {
  canCustomerCancelOrder,
  customerOrderSortExpression,
  customerOrderStatusPredicate,
  escapeCustomerOrderSearch,
  parseCustomerOrderHistoryQuery,
} from "../../../../lib/customer-order-history";

type CustomerOrderListRow = {
  id: number; orderNumber: string; businessName: string; totalPaise: number; paymentMethod: string;
  paymentStatus: string; deliveryMethod: string; orderStatus: string; deliveryStatus: string;
  prescriptionStatus: string; inventoryStatus: string; invoiceId: number | null; createdAt: string;
  itemCount: number; unitCount: number; itemPreview: string;
};

function isPgClient(value: D1Database | DbClient): value is DbClient {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const filters = parseCustomerOrderHistoryQuery(new URL(request.url));
    const result = await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          const pgPredicates = ["o.customer_profile_id = $1", "o.order_type = 'online'"];
          const pgParams: Array<string | number> = [profile.id];
          const push = (val: string | number) => {
            pgParams.push(val);
            return `$${pgParams.length}`;
          };
          if (filters.query) {
            const pPattern = push(`%${escapeCustomerOrderSearch(filters.query)}%`);
            pgPredicates.push(`(o.order_number ILIKE ${pPattern} ESCAPE '\\' OR v.business_name ILIKE ${pPattern} ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM order_items search_item WHERE search_item.order_id = o.id
                AND search_item.product_name ILIKE ${pPattern} ESCAPE '\\'))`);
          }
          if (filters.payment !== "all") {
            pgPredicates.push(`o.payment_status = ${push(filters.payment)}`);
          }
          if (filters.delivery !== "all") {
            pgPredicates.push(`o.delivery_method = ${push(filters.delivery)}`);
          }
          pgPredicates.push(customerOrderStatusPredicate(filters.status));
          const pgWhere = pgPredicates.join(" AND ");
          const pgSort = filters.sort === "oldest" ? "o.created_at ASC, o.id ASC" : "o.created_at DESC, o.id DESC";
          const limitIdx = pgParams.length + 1;
          const offsetIdx = pgParams.length + 2;

          const [countRow, rowsRes, summaryRow] = await Promise.all([
            tx.queryOne<{ count: number }>(
              `SELECT COUNT(*)::bigint AS count FROM orders o JOIN vendors v ON v.id = o.vendor_id WHERE ${pgWhere}`,
              pgParams,
            ),
            tx.query<CustomerOrderListRow>(
              `
                SELECT o.id, o.order_number AS "orderNumber", v.business_name AS "businessName",
                  o.total_paise AS "totalPaise", o.payment_method AS "paymentMethod",
                  o.payment_status AS "paymentStatus", o.delivery_method AS "deliveryMethod",
                  o.order_status AS "orderStatus", o.delivery_status AS "deliveryStatus",
                  o.prescription_status AS "prescriptionStatus", o.inventory_status AS "inventoryStatus",
                  o.invoice_id AS "invoiceId", o.created_at AS "createdAt",
                  (SELECT COUNT(*)::bigint FROM order_items item WHERE item.order_id = o.id) AS "itemCount",
                  (SELECT COALESCE(SUM(item.quantity), 0)::bigint FROM order_items item WHERE item.order_id = o.id) AS "unitCount",
                  COALESCE((
                    SELECT string_agg(item.product_name || ' × ' || item.quantity, ', ' ORDER BY item.id)
                    FROM order_items item WHERE item.order_id = o.id
                  ), '') AS "itemPreview"
                FROM orders o
                JOIN vendors v ON v.id = o.vendor_id
                WHERE ${pgWhere}
                ORDER BY ${pgSort}
                LIMIT $${limitIdx} OFFSET $${offsetIdx}
              `,
              [...pgParams, filters.pageSize, (filters.page - 1) * filters.pageSize],
            ),
            tx.queryOne<{ total: number; active: number; completed: number; cancelled: number }>(
              `
                SELECT COUNT(*)::bigint AS total,
                  COALESCE(SUM(CASE WHEN o.order_status NOT IN ('completed', 'cancelled') THEN 1 ELSE 0 END), 0)::bigint AS active,
                  COALESCE(SUM(CASE WHEN o.order_status = 'completed' THEN 1 ELSE 0 END), 0)::bigint AS completed,
                  COALESCE(SUM(CASE WHEN o.order_status = 'cancelled' THEN 1 ELSE 0 END), 0)::bigint AS cancelled
                FROM orders o
                WHERE o.customer_profile_id = $1 AND o.order_type = 'online'
              `,
              [profile.id],
            ),
          ]);
          return {
            count: countRow,
            rows: rowsRes.rows,
            summary: summaryRow,
          };
        }, { isolationLevel: "repeatable_read", readOnly: true });
      }

      const db = conn as D1Database;
      const predicates = ["o.customer_profile_id=?", "o.order_type='online'"];
      const bindings: Array<string | number> = [profile.id];
      if (filters.query) {
        const pattern = `%${escapeCustomerOrderSearch(filters.query)}%`;
        predicates.push(`(o.order_number LIKE ? ESCAPE '\\' OR v.business_name LIKE ? ESCAPE '\\'
          OR EXISTS (SELECT 1 FROM order_items search_item WHERE search_item.order_id=o.id
            AND search_item.product_name LIKE ? ESCAPE '\\'))`);
        bindings.push(pattern, pattern, pattern);
      }
      if (filters.payment !== "all") { predicates.push("o.payment_status=?"); bindings.push(filters.payment); }
      if (filters.delivery !== "all") { predicates.push("o.delivery_method=?"); bindings.push(filters.delivery); }
      predicates.push(customerOrderStatusPredicate(filters.status));
      const where = predicates.join(" AND ");
      const [count, rows, summary] = await Promise.all([
        db.prepare(`SELECT COUNT(*) AS count FROM orders o JOIN vendors v ON v.id=o.vendor_id WHERE ${where}`)
          .bind(...bindings).first<{ count: number }>(),
        db.prepare(`SELECT o.id,o.order_number AS orderNumber,v.business_name AS businessName,
          o.total_paise AS totalPaise,o.payment_method AS paymentMethod,o.payment_status AS paymentStatus,
          o.delivery_method AS deliveryMethod,o.order_status AS orderStatus,o.delivery_status AS deliveryStatus,
          o.prescription_status AS prescriptionStatus,o.inventory_status AS inventoryStatus,o.invoice_id AS invoiceId,
          o.created_at AS createdAt,
          (SELECT COUNT(*) FROM order_items item WHERE item.order_id=o.id) AS itemCount,
          (SELECT COALESCE(SUM(item.quantity),0) FROM order_items item WHERE item.order_id=o.id) AS unitCount,
          (SELECT group_concat(item.product_name || ' × ' || item.quantity, ', ')
            FROM order_items item WHERE item.order_id=o.id) AS itemPreview
          FROM orders o JOIN vendors v ON v.id=o.vendor_id WHERE ${where}
          ORDER BY ${customerOrderSortExpression(filters.sort)} LIMIT ? OFFSET ?`)
          .bind(...bindings, filters.pageSize, (filters.page - 1) * filters.pageSize).all<CustomerOrderListRow>(),
        db.prepare(`SELECT COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN o.order_status NOT IN ('completed','cancelled') THEN 1 ELSE 0 END),0) AS active,
          COALESCE(SUM(CASE WHEN o.order_status='completed' THEN 1 ELSE 0 END),0) AS completed,
          COALESCE(SUM(CASE WHEN o.order_status='cancelled' THEN 1 ELSE 0 END),0) AS cancelled
          FROM orders o WHERE o.customer_profile_id=? AND o.order_type='online'`).bind(profile.id)
          .first<{ total: number; active: number; completed: number; cancelled: number }>(),
      ]);
      return { count, rows: rows.results, summary };
    });

    const total = Number(result.count?.count ?? 0);
    return Response.json({
      orders: result.rows.map((order) => ({
        ...order,
        invoiceAvailable: Boolean(order.invoiceId),
        canCancel: canCustomerCancelOrder(order),
      })),
      summary: result.summary ?? { total: 0, active: 0, completed: 0, cancelled: 0 },
      pagination: { page: filters.page, pageSize: filters.pageSize, total, totalPages: Math.max(1, Math.ceil(total / filters.pageSize)) },
      filters,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
