import type { DbClient } from "../db/client.ts";

/**
 * Read-only helpers for the vendor Product Master list. Prices and batch numbers are stored per
 * stock batch (`pharmacy_inventory`), not on the product, so the list shows what this vendor
 * currently holds for each product.
 */

export type VendorStockSummary = { mrpPaise: number; salePricePaise: number; purchasePricePaise: number; batchNumber: string; batches: number; available: number };

const isPg = (value: D1Database | DbClient): value is DbClient => Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");

export async function loadVendorStockSummary(conn: D1Database | DbClient, vendorId: number, productIds: number[]) {
  const summary: Record<number, VendorStockSummary> = {};
  const ids = productIds.filter((id) => Number.isInteger(id) && id > 0).slice(0, 50);
  if (!ids.length) return summary;
  const columns = `product_id AS product_id, batch_number AS batch_number, mrp_paise AS mrp_paise, sale_price_paise AS sale_price_paise,
    purchase_price_paise AS purchase_price_paise, quantity AS quantity, reserved_quantity AS reserved_quantity`;
  const rows = isPg(conn)
    ? (await conn.query<Record<string, unknown>>(`SELECT ${columns} FROM pharmacy_inventory WHERE vendor_id = $1 AND active = TRUE AND product_id IN (${ids.map((_, i) => `$${i + 2}`).join(",")}) ORDER BY id DESC`, [vendorId, ...ids])).rows
    : (await conn.prepare(`SELECT ${columns} FROM pharmacy_inventory WHERE vendor_id = ? AND active = 1 AND product_id IN (${ids.map(() => "?").join(",")}) ORDER BY id DESC`).bind(vendorId, ...ids).all<Record<string, unknown>>()).results;
  for (const row of rows) {
    const id = Number(row.product_id);
    const available = Math.max(0, Number(row.quantity) - Number(row.reserved_quantity));
    if (!summary[id]) {
      // Newest batch first: its prices are the ones shown.
      summary[id] = { mrpPaise: Number(row.mrp_paise), salePricePaise: Number(row.sale_price_paise), purchasePricePaise: Number(row.purchase_price_paise), batchNumber: String(row.batch_number), batches: 0, available: 0 };
    }
    summary[id].batches += 1;
    summary[id].available += available;
  }
  return summary;
}

/** There is no dosage-unit master table: list the strength units used by approved products. */
export async function loadStrengthUnits(conn: D1Database | DbClient) {
  const sql = (active: string) => `SELECT strength_unit AS unit, COUNT(*) AS products FROM products
    WHERE governance_status = 'approved' AND active = ${active} AND strength_unit IS NOT NULL AND strength_unit <> ''
    GROUP BY strength_unit ORDER BY COUNT(*) DESC, strength_unit LIMIT 100`;
  const rows = isPg(conn) ? (await conn.query<Record<string, unknown>>(sql("TRUE"))).rows : (await conn.prepare(sql("1")).all<Record<string, unknown>>()).results;
  return rows.map((row) => ({ unit: String(row.unit), products: Number(row.products) }));
}
