import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { releaseExpiredReservations } from "../../../../../lib/inventory-reservations";
import { posProductRequiresPrescription } from "../../../../../lib/offline-pos";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../../lib/vendor-branches";

function isPgClient(value: D1Database | DbClient): value is DbClient {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

type BatchRow = {
  productId: number;
  inventoryId: number;
  batchNumber: string;
  expiryDate: string;
  availableQuantity: number;
  unitPricePaise: number;
  gstPercent: number;
};

type CatalogRow = {
  productId: number;
  productName: string;
  genericName: string;
  tradeName: string;
  manufacturer: string;
  strengthValue: string | null;
  strengthUnit: string | null;
  packType: string | null;
  packSizeValue: string | null;
  packSizeUnit: string | null;
  dispensingUom: string | null;
  prescriptionRequired: number | boolean;
  drugSchedule: string;
  hsnCode: string;
  availableQuantity: number;
  minimumPricePaise: number;
  maximumPricePaise: number;
  nextExpiryDate: string;
  batchCount: number;
  gstRates: string;
  totalCount: number;
};

async function eligibleBatches(conn: D1Database | DbClient, vendorId: number, branchId: number | null, productIds: number[]): Promise<BatchRow[]> {
  if (!productIds.length) return [];
  if (isPgClient(conn)) {
    return (await conn.query<BatchRow>(
      `
        SELECT i.product_id AS "productId", i.id AS "inventoryId", i.batch_number AS "batchNumber",
          i.expiry_date::text AS "expiryDate", (i.quantity - i.reserved_quantity)::int AS "availableQuantity",
          i.sale_price_paise AS "unitPricePaise", i.gst_percent::int AS "gstPercent"
        FROM pharmacy_inventory i
        WHERE i.vendor_id = $1 AND COALESCE(i.branch_id, $2) = $2 AND i.product_id = ANY($3::bigint[])
          AND i.active = TRUE AND i.quarantine_status = 'available'
          AND i.cold_chain_status IN ('not_applicable', 'within_range')
          AND i.expiry_date IS NOT NULL AND i.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          AND (i.quantity - i.reserved_quantity) > 0
        ORDER BY i.product_id, i.expiry_date, i.id
      `,
      [vendorId, branchId, productIds],
    )).rows;
  }
  return (await conn.prepare(`
    SELECT i.product_id AS productId, i.id AS inventoryId, i.batch_number AS batchNumber,
      i.expiry_date AS expiryDate, (i.quantity - i.reserved_quantity) AS availableQuantity,
      i.sale_price_paise AS unitPricePaise, i.gst_percent AS gstPercent
    FROM pharmacy_inventory i
    WHERE i.vendor_id = ? AND COALESCE(i.branch_id, ?) = ?
      AND i.product_id IN (${productIds.map(() => "?").join(",")})
      AND i.active = 1 AND i.quarantine_status = 'available'
      AND i.cold_chain_status IN ('not_applicable','within_range')
      AND i.expiry_date IS NOT NULL AND date(i.expiry_date) >= date('now')
      AND (i.quantity - i.reserved_quantity) > 0
    ORDER BY i.product_id, i.expiry_date, i.id
  `).bind(vendorId, branchId, branchId, ...productIds).all<BatchRow>()).results;
}

function boundedInteger(value: string | null, fallback: number, minimum: number, maximum: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "sale.write");
    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId") ? Number(url.searchParams.get("branchId")) : null;
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase().replace(/[%_]/g, "").slice(0, 100);
    const page = boundedInteger(url.searchParams.get("page"), 1, 1, 100_000);
    const pageSize = boundedInteger(url.searchParams.get("pageSize"), 20, 5, 50);
    const offset = (page - 1) * pageSize;
    const search = `%${query}%`;

    const { rows, batches } = await withDomainDb(async (conn) => {
      const withBatches = async (found: CatalogRow[]) => ({
        rows: found,
        batches: await eligibleBatches(conn, vendorId, activeBranchId, found.map((row) => Number(row.productId))),
      });
      await releaseExpiredReservations(conn);
      const branchCtx = await resolveVendorBranchContext(conn, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId,
      });
      const activeBranchId = branchCtx.activeBranchId;
      if (isPgClient(conn)) {
        const res = await conn.query<CatalogRow>(
          `
            WITH product_stock AS (
              SELECT
                p.id AS "productId",
                p.name AS "productName",
                p.generic_name AS "genericName",
                p.trade_name AS "tradeName",
                p.manufacturer,
                p.strength_value AS "strengthValue",
                p.strength_unit AS "strengthUnit",
                p.pack_type AS "packType",
                p.pack_size_value AS "packSizeValue",
                p.pack_size_unit AS "packSizeUnit",
                p.dispensing_uom AS "dispensingUom",
                p.prescription_required AS "prescriptionRequired",
                p.drug_schedule AS "drugSchedule",
                p.hsn_code AS "hsnCode",
                SUM(i.quantity - i.reserved_quantity)::int AS "availableQuantity",
                MIN(i.sale_price_paise) AS "minimumPricePaise",
                MAX(i.sale_price_paise) AS "maximumPricePaise",
                MIN(i.expiry_date)::text AS "nextExpiryDate",
                COUNT(*)::int AS "batchCount",
                string_agg(DISTINCT i.gst_percent::text, ',') AS "gstRates"
              FROM products p
              JOIN pharmacy_inventory i ON i.product_id = p.id
              WHERE i.vendor_id = $1
                AND COALESCE(i.branch_id, $6) = $6
                AND p.active = TRUE
                AND p.governance_status = 'approved'
                AND i.active = TRUE
                AND i.quarantine_status = 'available'
                AND i.cold_chain_status IN ('not_applicable', 'within_range')
                AND i.expiry_date IS NOT NULL
                AND i.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                AND (i.quantity - i.reserved_quantity) > 0
                AND (
                  $2 = ''
                  OR LOWER(p.name) LIKE $3
                  OR LOWER(p.generic_name) LIKE $3
                  OR LOWER(p.trade_name) LIKE $3
                  OR LOWER(p.manufacturer) LIKE $3
                )
              GROUP BY
                p.id, p.name, p.generic_name, p.trade_name, p.manufacturer,
                p.strength_value, p.strength_unit, p.pack_type, p.pack_size_value,
                p.pack_size_unit, p.dispensing_uom, p.prescription_required,
                p.drug_schedule, p.hsn_code
            ), counted AS (
              SELECT product_stock.*, COUNT(*) OVER()::int AS "totalCount" FROM product_stock
            )
            SELECT * FROM counted
            ORDER BY LOWER("productName"), "productId"
            LIMIT $4 OFFSET $5
          `,
          [vendorId, query, search, pageSize, offset, activeBranchId],
        );
        return withBatches(res.rows);
      }

      const db = conn;
      const result = await db.prepare(`
        WITH product_stock AS (
          SELECT p.id AS productId, p.name AS productName, p.generic_name AS genericName,
            p.trade_name AS tradeName, p.manufacturer, p.strength_value AS strengthValue,
            p.strength_unit AS strengthUnit, p.pack_type AS packType,
            p.pack_size_value AS packSizeValue, p.pack_size_unit AS packSizeUnit,
            p.dispensing_uom AS dispensingUom, p.prescription_required AS prescriptionRequired,
            p.drug_schedule AS drugSchedule, p.hsn_code AS hsnCode,
            SUM(i.quantity - i.reserved_quantity) AS availableQuantity,
            MIN(i.sale_price_paise) AS minimumPricePaise,
            MAX(i.sale_price_paise) AS maximumPricePaise,
            MIN(i.expiry_date) AS nextExpiryDate, COUNT(*) AS batchCount,
            group_concat(DISTINCT i.gst_percent) AS gstRates
          FROM products p JOIN pharmacy_inventory i ON i.product_id = p.id
          WHERE i.vendor_id = ? AND COALESCE(i.branch_id, ?) = ? AND p.active = 1 AND p.governance_status = 'approved'
            AND i.active = 1 AND i.quarantine_status = 'available'
            AND i.cold_chain_status IN ('not_applicable','within_range')
            AND i.expiry_date IS NOT NULL AND date(i.expiry_date) >= date('now')
            AND (i.quantity - i.reserved_quantity) > 0
            AND (? = '' OR lower(p.name) LIKE ? OR lower(p.generic_name) LIKE ?
              OR lower(p.trade_name) LIKE ? OR lower(p.manufacturer) LIKE ?)
          GROUP BY p.id, p.name, p.generic_name, p.trade_name, p.manufacturer,
            p.strength_value, p.strength_unit, p.pack_type, p.pack_size_value,
            p.pack_size_unit, p.dispensing_uom, p.prescription_required,
            p.drug_schedule, p.hsn_code
        ), counted AS (
          SELECT product_stock.*, COUNT(*) OVER() AS totalCount FROM product_stock
        )
        SELECT * FROM counted
        ORDER BY lower(productName), productId LIMIT ? OFFSET ?
      `).bind(vendorId, activeBranchId, activeBranchId, query, search, search, search, search, pageSize, offset).all<CatalogRow>();
      return withBatches(result.results);
    });

    const total = Number(rows[0]?.totalCount ?? 0);
    return Response.json({
      products: rows.map((resultRow) => {
        const { totalCount, ...row } = resultRow;
        void totalCount;
        return {
          ...row,
          prescriptionRequired: Number(Boolean(row.prescriptionRequired)),
          gstRates: String(row.gstRates ?? "").split(",").filter(Boolean).map(Number).filter(Number.isFinite).toSorted((a, b) => a - b),
          requiresPrescription: posProductRequiresPrescription(row),
          classificationRequired: row.drugSchedule === "UNCLASSIFIED",
          batches: batches.filter((batch) => Number(batch.productId) === Number(row.productId)).map((batch) => ({
            inventoryId: Number(batch.inventoryId),
            batchNumber: batch.batchNumber,
            expiryDate: String(batch.expiryDate).slice(0, 10),
            availableQuantity: Number(batch.availableQuantity),
            unitPricePaise: Number(batch.unitPricePaise),
            gstPercent: Number(batch.gstPercent),
          })),
        };
      }),
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
