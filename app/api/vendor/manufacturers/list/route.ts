import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { buildManufacturerWhere, manufacturerFrom, parseManufacturerListQuery } from "../../../../../lib/vendor-manufacturers-list";

/**
 * Read-only, paginated list of the shared manufacturer master. Adding and renaming stay in the
 * governed request flow of `/api/vendor/manufacturers`.
 */

const isPg = (value: D1Database | DbClient): value is DbClient => Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
type Raw = Record<string, unknown>;

export async function GET(request: Request) {
  try {
    await requireVendorPermission(request, "product.submit");
    const q = parseManufacturerListQuery(new URL(request.url));
    const result = await withDomainDb(async (conn) => {
      const pg = isPg(conn);
      const run = async (sql: string, params: Array<string | number>) => (pg
        ? (await (conn as DbClient).query<Raw>(sql, params)).rows
        : (await (conn as D1Database).prepare(sql).bind(...params).all<Raw>()).results);
      const list = buildManufacturerWhere(pg, q);
      const count = buildManufacturerWhere(pg, q);
      const [rows, total] = await Promise.all([
        run(`SELECT m.id AS id, m.name AS name,
            (SELECT COUNT(*) FROM products p WHERE p.manufacturer_id = m.id) AS linked_products
          ${manufacturerFrom} WHERE ${list.where} ORDER BY m.name ASC, m.id ASC LIMIT ${list.ph(q.pageSize)} OFFSET ${list.ph((q.page - 1) * q.pageSize)}`, list.params),
        run(`SELECT COUNT(*) AS total ${manufacturerFrom} WHERE ${count.where}`, count.params),
      ]);
      return { rows, total: Number(total[0]?.total ?? 0) };
    });
    return Response.json({
      manufacturers: result.rows.map((r) => ({ id: Number(r.id), name: String(r.name), linkedProducts: Number(r.linked_products) })),
      pagination: { page: q.page, pageSize: q.pageSize, total: result.total, totalPages: Math.max(1, Math.ceil(result.total / q.pageSize)) },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
