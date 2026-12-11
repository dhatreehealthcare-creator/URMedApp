import type { DbClient, DbQueryable } from "../../../db/client";
import { isPgUniqueViolation } from "../../../db/pg-errors";
import { withDomainDb } from "../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../lib/audit";
import { errorResponse } from "../../../lib/auth-server";
import { istDateString, isStrictIsoDate } from "../../../lib/date-controls";
import { resolveVendorAccountingMode } from "../../../lib/gl-cutover";
import { GlDomainError } from "../../../lib/gl-shared";
import { hasTableColumn } from "../../../lib/gl-shared";
import { redactPrivateVendorLocation } from "../../../lib/location-privacy";
import { asPositiveInteger, rupeesToPaise } from "../../../lib/money";
import { currentOperationalVendorPredicate } from "../../../lib/operational-vendor";
import { detectStockLedgerCapabilities, insertStockLedgerFromInventoryPg } from "../../../lib/stock-ledger";
import { requireVendorPermission } from "../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../lib/vendor-branches";
import { attachPublishedVendorLocation } from "../../../lib/vendor-public-location";

type InventoryRow = {
  id: number;
  vendorId: number;
  branchId?: number | null;
  branchName?: string | null;
  branchPincode?: string;
  productId: number;
  legacyId: number;
  productName: string;
  composition?: string;
  dosageForm?: string;
  packLabel?: string;
  unitsPerPack?: number;
  mrpPaise?: number | null;
  manufacturer: string;
  prescriptionRequired: number | boolean;
  businessName: string;
  homeDelivery: number | boolean;
  batchNumber: string;
  expiryDate: string | null;
  purchasePricePaise?: number;
  salePricePaise: number;
  quantity: number;
  reservedQuantity: number;
  availableQuantity?: number;
  damagedQuantity?: number;
  expiredQuantity?: number;
  gstPercent: number;
  reorderLevel: number;
  quarantineStatus: string;
  expiryStatus: string;
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

const PHARMACY_ONLY_FIELDS = ["reservedQuantity", "reorderLevel", "damagedQuantity", "expiredQuantity", "quarantineStatus"];

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const mine = url.searchParams.get("scope") === "mine";
    const rawPin = (url.searchParams.get("pincode") ?? "").trim();
    const pincode = /^\d{6}$/.test(rawPin) ? rawPin : "";
    const pinParam = pincode || "__NONE__";
    const serviceableOnly = !mine && Boolean(pincode) && (url.searchParams.get("serviceableOnly") === "1" || url.searchParams.get("serviceableOnly") === "true");
    const requestedBranchId = url.searchParams.get("branchId") ? Number(url.searchParams.get("branchId")) : null;
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const batchFilter = (url.searchParams.get("batchNumber") ?? "").trim().slice(0, 80);
    const expiryFilter = (url.searchParams.get("expiryFilter") ?? "").trim().toLowerCase();
    const stockFilter = (url.searchParams.get("stockFilter") ?? "").trim().toLowerCase();
    const vendorAccess = mine ? await requireVendorPermission(request, "inventory.read") : null;

    const rows = await withDomainDb(async (conn) => {
      const branchCtx = vendorAccess
        ? await resolveVendorBranchContext(conn, {
            vendorId: vendorAccess.vendorId,
            actorProfileId: vendorAccess.profile.id,
            requestedBranchId,
          })
        : null;
      const branchFilterId = branchCtx?.activeBranchId ?? null;
      const allowNullLegacyBranch = Boolean(branchCtx?.branch.isDefault);
      const hasGroup2Columns = mine ? await hasTableColumn(conn, "pharmacy_inventory", "damaged_quantity") : false;
      if (isPgQueryable(conn)) {
        const params: unknown[] = [];
        const push = (value: unknown) => {
          params.push(value);
          return `$${params.length + 1}`;
        };

        let where = `i.active = TRUE AND i.quarantine_status = 'available' AND i.expiry_date IS NOT NULL
          AND i.cold_chain_status IN ('not_applicable', 'within_range') AND p.active = TRUE
          AND ${currentOperationalVendorPredicate("v", { dialect: "postgres" })}
          AND i.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          AND (i.quantity - i.reserved_quantity) > 0
          AND i.id = (SELECT offer.id FROM pharmacy_inventory offer
            WHERE offer.vendor_id = i.vendor_id AND offer.product_id = i.product_id AND offer.active = TRUE
              AND offer.cold_chain_status IN ('not_applicable', 'within_range')
              AND offer.quarantine_status = 'available' AND offer.expiry_date IS NOT NULL
              AND offer.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
              AND (offer.quantity - offer.reserved_quantity) > 0
            ORDER BY offer.expiry_date, offer.id LIMIT 1)`;
        let purchaseColumn = "";
        let damagedExpiredColumns = `, 0 AS "damagedQuantity", 0 AS "expiredQuantity"`;
        let quantityColumn = `(SELECT SUM(stock.quantity - stock.reserved_quantity)::bigint FROM pharmacy_inventory stock
          WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id AND stock.active = TRUE
            AND stock.cold_chain_status IN ('not_applicable', 'within_range')
            AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
            AND stock.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
            AND (stock.quantity - stock.reserved_quantity) > 0)`;

        if (vendorAccess) {
          where = `i.vendor_id = ${push(vendorAccess.vendorId)}`;
          if (branchFilterId) {
            where += hasGroup2Columns && !allowNullLegacyBranch
              ? ` AND i.branch_id = ${push(branchFilterId)}`
              : ` AND COALESCE(i.branch_id, ${branchFilterId}) = ${push(branchFilterId)}`;
          }
          purchaseColumn = `, i.purchase_price_paise AS "purchasePricePaise"`;
          if (hasGroup2Columns) {
            damagedExpiredColumns = `, COALESCE(i.damaged_quantity, 0) AS "damagedQuantity", COALESCE(i.expired_quantity, 0) AS "expiredQuantity"`;
          }
          quantityColumn = "i.quantity";
        }
        if (query) {
          const pPat = push(`%${query}%`);
          where += ` AND (p.normalized_name LIKE ${pPat} OR LOWER(COALESCE(p.composition, '')) LIKE ${pPat} OR LOWER(i.batch_number) LIKE ${pPat} OR (manufacturer_state.manufacturer_id IS NOT NULL AND (
            canonical_manufacturer.normalized_name LIKE ${pPat} OR EXISTS (SELECT 1 FROM manufacturer_aliases alias
              WHERE alias.manufacturer_id = canonical_manufacturer.id AND alias.normalized_alias LIKE ${pPat}))))`;
        }
        if (vendorAccess && batchFilter) {
          const pBatch = push(`%${batchFilter.toLowerCase()}%`);
          where += ` AND LOWER(i.batch_number) LIKE ${pBatch}`;
        }
        if (vendorAccess && expiryFilter === "expired") {
          where += ` AND i.expiry_date IS NOT NULL AND i.expiry_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date`;
        } else if (vendorAccess && expiryFilter === "near_expiry") {
          where += ` AND i.expiry_date IS NOT NULL AND i.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date AND i.expiry_date <= (((NOW() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '3 months')::date`;
        } else if (vendorAccess && expiryFilter === "valid") {
          where += ` AND i.expiry_date IS NOT NULL AND i.expiry_date > (((NOW() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '3 months')::date`;
        }
        if (vendorAccess && stockFilter === "low_stock") {
          where += ` AND GREATEST(0, i.quantity - i.reserved_quantity) <= i.reorder_level`;
        } else if (vendorAccess && stockFilter === "zero_stock") {
          where += ` AND GREATEST(0, i.quantity - i.reserved_quantity) = 0`;
        } else if (vendorAccess && stockFilter === "quarantined") {
          where += hasGroup2Columns
            ? ` AND (i.quarantine_status <> 'available' OR COALESCE(i.damaged_quantity, 0) > 0 OR COALESCE(i.expired_quantity, 0) > 0)`
            : ` AND i.quarantine_status <> 'available'`;
        }
        const pLimit = push(mine ? 200 : 60);

        const res = await conn.query<InventoryRow>(
          `
            SELECT i.id, i.vendor_id AS "vendorId", i.branch_id AS "branchId",
              COALESCE(vb.name, 'Main Branch') AS "branchName",
              COALESCE(vb.pincode, '') AS "branchPincode",
              i.product_id AS "productId", p.legacy_id AS "legacyId",
              p.name AS "productName", p.composition, COALESCE(df.name, '') AS "dosageForm",
              COALESCE(NULLIF(p.pack_description, ''), NULLIF(p.packaging, ''), '') AS "packLabel",
              GREATEST(COALESCE(p.units_per_pack, 1), 1) AS "unitsPerPack",
              COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise) AS "mrpPaise",
              COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
              p.prescription_required AS "prescriptionRequired",
              v.business_name AS "businessName", v.home_delivery AS "homeDelivery",
              CASE WHEN $1 <> '__NONE__' AND vb.id IS NOT NULL AND vb.status = 'active'
                AND (vb.pincode = $1 OR pin_map.id IS NOT NULL) THEN 1 ELSE 0 END AS "pincodeServiceable",
              CASE WHEN $1 <> '__NONE__' AND vb.id IS NOT NULL AND vb.status = 'active'
                AND vb.service_enabled = TRUE
                AND ((pin_map.id IS NOT NULL AND pin_map.delivery_enabled = TRUE) OR (pin_map.id IS NULL AND vb.pincode = $1))
                THEN 1 ELSE 0 END AS "pincodeDeliveryEnabled",
              CASE WHEN vb.id IS NOT NULL AND vb.status = 'active' AND vb.pickup_enabled = TRUE
                AND ($1 = '__NONE__' OR (pin_map.id IS NOT NULL AND pin_map.pickup_enabled = TRUE) OR vb.pincode = $1)
                THEN 1 ELSE 0 END AS "pincodePickupEnabled",
              pin_map.estimated_eta_minutes AS "estimatedEtaMinutes",
              public_location.label AS "publicLocationLabel",
              public_location.address AS "publicLocationAddress",
              public_location.latitude AS "publicLocationLatitude",
              public_location.longitude AS "publicLocationLongitude",
              public_location.pickup_enabled AS "publicPickupEnabled",
              public_location.service_enabled AS "publicServiceEnabled",
              public_location.service_radius_km AS "publicServiceRadiusKm",
              i.batch_number AS "batchNumber", i.expiry_date AS "expiryDate",
              i.sale_price_paise AS "salePricePaise", ${quantityColumn} AS quantity,
              i.reserved_quantity AS "reservedQuantity",
              GREATEST(0, ${quantityColumn} - i.reserved_quantity) AS "availableQuantity",
              i.gst_percent AS "gstPercent",
              i.reorder_level AS "reorderLevel", i.quarantine_status AS "quarantineStatus",
              CASE WHEN i.expiry_date IS NULL THEN 'missing_expiry'
                WHEN i.expiry_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date THEN 'expired'
                WHEN i.expiry_date <= (((NOW() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '3 months')::date THEN 'near_expiry'
                ELSE 'valid' END AS "expiryStatus" ${purchaseColumn} ${damagedExpiredColumns}
            FROM pharmacy_inventory i
            JOIN products p ON p.id = i.product_id
            LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
            LEFT JOIN vendor_branches vb ON vb.id = COALESCE(
              i.branch_id,
              (SELECT vb0.id FROM vendor_branches vb0 WHERE vb0.vendor_id = i.vendor_id AND vb0.is_default = TRUE AND vb0.status = 'active' LIMIT 1)
            )
            LEFT JOIN vendor_branch_pincodes pin_map ON pin_map.branch_id = vb.id AND pin_map.pincode = $1 AND pin_map.active = TRUE
            LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
            LEFT JOIN manufacturer_canonical_state manufacturer_state
              ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
            JOIN vendors v ON v.id = i.vendor_id
            LEFT JOIN vendor_public_locations public_location
              ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
            WHERE ${where}
            ORDER BY
              CASE WHEN $1 <> '__NONE__' AND vb.id IS NOT NULL AND vb.status = 'active' AND (vb.pincode = $1 OR pin_map.id IS NOT NULL) THEN 0 ELSE 1 END,
              CASE WHEN i.expiry_date IS NULL OR i.expiry_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date THEN 0
                WHEN i.expiry_date <= (((NOW() AT TIME ZONE 'Asia/Kolkata')::date) + INTERVAL '3 months')::date THEN 1 ELSE 2 END,
              i.expiry_date, i.updated_at DESC
            LIMIT ${pLimit}
          `,
          [pinParam, ...params],
        );
        return res.rows;
      }

      const db = conn as D1Database;
      let where = `i.active = 1 AND i.quarantine_status = 'available' AND i.expiry_date IS NOT NULL
        AND i.cold_chain_status IN ('not_applicable','within_range') AND p.active = 1
        AND ${currentOperationalVendorPredicate("v")}
        AND date(i.expiry_date) >= date('now') AND (i.quantity - i.reserved_quantity) > 0
        AND i.id = (SELECT offer.id FROM pharmacy_inventory offer
          WHERE offer.vendor_id = i.vendor_id AND offer.product_id = i.product_id AND offer.active = 1
            AND offer.cold_chain_status IN ('not_applicable','within_range')
            AND offer.quarantine_status = 'available' AND offer.expiry_date IS NOT NULL
            AND date(offer.expiry_date) >= date('now') AND (offer.quantity - offer.reserved_quantity) > 0
          ORDER BY date(offer.expiry_date), offer.id LIMIT 1)`;
      const bindings: unknown[] = [];
      let purchaseColumn = "";
      let damagedExpiredColumns = ", 0 AS damagedQuantity, 0 AS expiredQuantity";
      let quantityColumn = `(SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
        WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id AND stock.active = 1
          AND stock.cold_chain_status IN ('not_applicable','within_range')
          AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
          AND date(stock.expiry_date) >= date('now') AND (stock.quantity - stock.reserved_quantity) > 0)`;
      if (vendorAccess) {
        where = "i.vendor_id = ?";
        bindings.push(vendorAccess.vendorId);
        if (branchFilterId) {
          if (hasGroup2Columns && !allowNullLegacyBranch) {
            where += " AND i.branch_id = ?";
            bindings.push(branchFilterId);
          } else {
            where += " AND COALESCE(i.branch_id, ?) = ?";
            bindings.push(branchFilterId, branchFilterId);
          }
        }
        purchaseColumn = ", i.purchase_price_paise AS purchasePricePaise";
        if (hasGroup2Columns) {
          damagedExpiredColumns = ", COALESCE(i.damaged_quantity, 0) AS damagedQuantity, COALESCE(i.expired_quantity, 0) AS expiredQuantity";
        }
        quantityColumn = "i.quantity";
      }
      if (query) {
        where += ` AND (p.normalized_name LIKE ? OR LOWER(COALESCE(p.composition, '')) LIKE ? OR LOWER(i.batch_number) LIKE ? OR (manufacturer_state.manufacturer_id IS NOT NULL AND (
          canonical_manufacturer.normalized_name LIKE ? OR EXISTS (SELECT 1 FROM manufacturer_aliases alias
            WHERE alias.manufacturer_id = canonical_manufacturer.id AND alias.normalized_alias LIKE ?))))`;
        bindings.push(`%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`, `%${query}%`);
      }
      if (vendorAccess && batchFilter) {
        where += ` AND LOWER(i.batch_number) LIKE ?`;
        bindings.push(`%${batchFilter.toLowerCase()}%`);
      }
      if (vendorAccess && expiryFilter === "expired") {
        where += ` AND i.expiry_date IS NOT NULL AND date(i.expiry_date) < date('now')`;
      } else if (vendorAccess && expiryFilter === "near_expiry") {
        where += ` AND i.expiry_date IS NOT NULL AND date(i.expiry_date) >= date('now') AND date(i.expiry_date) <= date('now', '+3 months')`;
      } else if (vendorAccess && expiryFilter === "valid") {
        where += ` AND i.expiry_date IS NOT NULL AND date(i.expiry_date) > date('now', '+3 months')`;
      }
      if (vendorAccess && stockFilter === "low_stock") {
        where += ` AND MAX(0, i.quantity - i.reserved_quantity) <= i.reorder_level`;
      } else if (vendorAccess && stockFilter === "zero_stock") {
        where += ` AND MAX(0, i.quantity - i.reserved_quantity) = 0`;
      } else if (vendorAccess && stockFilter === "quarantined") {
        where += hasGroup2Columns
          ? ` AND (i.quarantine_status <> 'available' OR COALESCE(i.damaged_quantity, 0) > 0 OR COALESCE(i.expired_quantity, 0) > 0)`
          : ` AND i.quarantine_status <> 'available'`;
      }
      bindings.push(mine ? 200 : 60);
      const result = await db.prepare(`
        SELECT i.id, i.vendor_id AS vendorId, i.branch_id AS branchId,
          COALESCE(vb.name, 'Main Branch') AS branchName,
          COALESCE(vb.pincode, '') AS branchPincode,
          i.product_id AS productId, p.legacy_id AS legacyId,
          p.name AS productName, p.composition, COALESCE(df.name, '') AS dosageForm,
          COALESCE(NULLIF(p.pack_description, ''), NULLIF(p.packaging, ''), '') AS packLabel,
          CASE WHEN COALESCE(p.units_per_pack, 1) > 1 THEN p.units_per_pack ELSE 1 END AS unitsPerPack,
          COALESCE(NULLIF(i.mrp_paise, 0), i.sale_price_paise) AS mrpPaise,
          COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
          p.prescription_required AS prescriptionRequired,
          v.business_name AS businessName, v.home_delivery AS homeDelivery,
          CASE WHEN ? <> '__NONE__' AND vb.id IS NOT NULL AND vb.status = 'active'
            AND (vb.pincode = ? OR pin_map.id IS NOT NULL) THEN 1 ELSE 0 END AS pincodeServiceable,
          CASE WHEN ? <> '__NONE__' AND vb.id IS NOT NULL AND vb.status = 'active'
            AND vb.service_enabled = 1
            AND ((pin_map.id IS NOT NULL AND pin_map.delivery_enabled = 1) OR (pin_map.id IS NULL AND vb.pincode = ?))
            THEN 1 ELSE 0 END AS pincodeDeliveryEnabled,
          CASE WHEN vb.id IS NOT NULL AND vb.status = 'active' AND vb.pickup_enabled = 1
            AND (? = '__NONE__' OR (pin_map.id IS NOT NULL AND pin_map.pickup_enabled = 1) OR vb.pincode = ?)
            THEN 1 ELSE 0 END AS pincodePickupEnabled,
          pin_map.estimated_eta_minutes AS estimatedEtaMinutes,
          public_location.label AS publicLocationLabel,
          public_location.address AS publicLocationAddress,
          public_location.latitude AS publicLocationLatitude,
          public_location.longitude AS publicLocationLongitude,
          public_location.pickup_enabled AS publicPickupEnabled,
          public_location.service_enabled AS publicServiceEnabled,
          public_location.service_radius_km AS publicServiceRadiusKm,
          i.batch_number AS batchNumber, i.expiry_date AS expiryDate,
          i.sale_price_paise AS salePricePaise, ${quantityColumn} AS quantity,
          i.reserved_quantity AS reservedQuantity,
          MAX(0, ${quantityColumn} - i.reserved_quantity) AS availableQuantity,
          i.gst_percent AS gstPercent,
          i.reorder_level AS reorderLevel, i.quarantine_status AS quarantineStatus,
          CASE WHEN i.expiry_date IS NULL THEN 'missing_expiry'
            WHEN date(i.expiry_date) < date('now') THEN 'expired'
            WHEN date(i.expiry_date) <= date('now', '+3 months') THEN 'near_expiry'
            ELSE 'valid' END AS expiryStatus ${purchaseColumn} ${damagedExpiredColumns}
        FROM pharmacy_inventory i
        JOIN products p ON p.id = i.product_id
        LEFT JOIN dosage_forms df ON df.id = p.dosage_form_id
        LEFT JOIN vendor_branches vb ON vb.id = COALESCE(
          i.branch_id,
          (SELECT vb0.id FROM vendor_branches vb0 WHERE vb0.vendor_id = i.vendor_id AND vb0.is_default = 1 AND vb0.status = 'active' LIMIT 1)
        )
        LEFT JOIN vendor_branch_pincodes pin_map ON pin_map.branch_id = vb.id AND pin_map.pincode = ? AND pin_map.active = 1
        LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
        LEFT JOIN manufacturer_canonical_state manufacturer_state
          ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
        JOIN vendors v ON v.id = i.vendor_id
        LEFT JOIN vendor_public_locations public_location
          ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
        WHERE ${where}
        ORDER BY
          CASE WHEN ? <> '__NONE__' AND vb.id IS NOT NULL AND vb.status = 'active' AND (vb.pincode = ? OR pin_map.id IS NOT NULL) THEN 0 ELSE 1 END,
          CASE WHEN i.expiry_date IS NULL OR date(i.expiry_date) < date('now') THEN 0
            WHEN date(i.expiry_date) <= date('now', '+3 months') THEN 1 ELSE 2 END,
          date(i.expiry_date), i.updated_at DESC LIMIT ?
      `).bind(pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, pinParam, ...bindings.slice(0, -1), pinParam, pinParam, bindings[bindings.length - 1]).all<InventoryRow>();
      return result.results;
    });

    const filteredRows = serviceableOnly
      ? rows.filter((row) => Boolean((row as unknown as { pincodeServiceable?: number | boolean }).pincodeServiceable))
      : rows;

    const inventory = filteredRows.map((row) => {
      const record = attachPublishedVendorLocation(
        mine ? row as unknown as Record<string, unknown> : redactPrivateVendorLocation(row),
      ) as Record<string, unknown>;
      if (!mine && pincode && record.branchId) {
        record.pincodeAvailability = {
          branchId: Number(record.branchId),
          branchName: String(record.branchName ?? "Main Branch"),
          branchPincode: String(record.branchPincode ?? ""),
          serviceable: Boolean(record.pincodeServiceable),
          deliveryAvailable: Boolean(record.pincodeDeliveryEnabled),
          pickupAvailable: Boolean(record.pincodePickupEnabled),
          estimatedEtaMinutes: record.estimatedEtaMinutes !== null && record.estimatedEtaMinutes !== undefined
            ? Number(record.estimatedEtaMinutes)
            : null,
        };
      } else if (!mine) {
        record.pincodeAvailability = null;
      }
      // A pharmacy's own stock management figures are not for the public.
      if (!mine) for (const field of PHARMACY_ONLY_FIELDS) delete record[field];
      return record;
    });
    return Response.json({ inventory }, { headers: { "Cache-Control": mine ? "private, no-store" : "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "inventory.write");
    const body = await request.json() as Record<string, unknown>;
    const legacyId = asPositiveInteger(body.legacyId, "Recovered product ID", 1000000000);
    const batchNumber = String(body.batchNumber ?? "").trim().slice(0, 80);
    if (!batchNumber) return Response.json({ error: "Batch number is required" }, { status: 400 });
    const salePricePaise = rupeesToPaise(body.salePrice, "Sale price");
    if (salePricePaise < 1) return Response.json({ error: "Sale price must be more than zero" }, { status: 400 });
    const purchasePricePaise = rupeesToPaise(body.purchasePrice ?? 0, "Purchase price");
    const quantity = Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 1000000) return Response.json({ error: "Quantity is invalid" }, { status: 400 });
    const gstPercent = Number(body.gstPercent ?? 0);
    if (![0, 5, 12, 18, 28].includes(gstPercent)) return Response.json({ error: "GST must be 0, 5, 12, 18 or 28 percent" }, { status: 400 });
    const expiryDate = String(body.expiryDate ?? "").trim();
    const today = new Date().toISOString().slice(0, 10);
    if (!isStrictIsoDate(expiryDate) || expiryDate <= today) {
      return Response.json({ error: "A valid future expiry date is required before stock can be activated" }, { status: 400 });
    }
    const manufacturingDate = String(body.manufacturingDate ?? "").trim();
    if (manufacturingDate && (!isStrictIsoDate(manufacturingDate) || manufacturingDate > today || manufacturingDate >= expiryDate)) {
      return Response.json({ error: "Manufacturing date must be valid, not future and earlier than expiry" }, { status: 400 });
    }
    const dosage = String(body.dosage ?? "").trim().slice(0, 80);
    const reorderLevel = Math.max(0, Math.min(Number(body.reorderLevel ?? 5) || 5, 100000));
    const requestedBranchId = body.branchId ? Number(body.branchId) : null;
    const requestId = request.headers.get("cf-ray") ?? "";

    const outcome = await withDomainDb(async (conn) => {
      const branchCtx = await resolveVendorBranchContext(conn, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId,
      });
      const branchId = branchCtx.activeBranchId;
      const ledgerCaps = await detectStockLedgerCapabilities(conn);
      if (isPgQueryable(conn)) {
        try {
          return await (conn as DbClient).transaction(async (tx) => {
            const product = await tx.queryOne<{ id: number }>(
              "SELECT id FROM products WHERE legacy_id = $1 LIMIT 1",
              [legacyId],
            );
            if (!product) {
              return { status: 404 as const, error: "Recovered product ID was not found" };
            }
            let accountingMode;
            try {
              accountingMode = await resolveVendorAccountingMode(tx, vendorId, istDateString());
            } catch (error) {
              if (error instanceof GlDomainError) {
                return { status: error.status as 409 | 400 | 500, error: error.message };
              }
              throw error;
            }
            if (accountingMode.mode === "gl" && quantity > 0) {
              return {
                status: 409 as const,
                error: "Post-cutover stock additions cannot bypass General Ledger accounting; receive stock through a Purchase Order GRN or an administrator-approved opening balance",
              };
            }
            const existing = await tx.queryOne(
              `SELECT id FROM pharmacy_inventory
               WHERE vendor_id = $1 AND COALESCE(branch_id, $2) = $2 AND product_id = $3 AND batch_number = $4
               LIMIT 1`,
              [vendorId, branchId, product.id, batchNumber],
            );
            if (existing) {
              return {
                status: 409 as const,
                error: "This batch already exists. Use purchase receiving or an audited stock adjustment instead of replacing its quantity.",
              };
            }
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO pharmacy_inventory (
                  vendor_id, branch_id, product_id, batch_number, expiry_date, manufacturing_date,
                  dosage, purchase_price_paise, sale_price_paise, quantity, gst_percent,
                  reorder_level, quarantine_status, active
                )
                VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8, $9, $10, $11, $12, 'available', TRUE)
                RETURNING id
              `,
              [
                vendorId,
                branchId,
                product.id,
                batchNumber,
                expiryDate,
                manufacturingDate || null,
                dosage,
                purchasePricePaise,
                salePricePaise,
                quantity,
                gstPercent,
                reorderLevel,
              ],
            );
            if (!inserted || !Number.isSafeInteger(inserted.id) || inserted.id < 1) {
              throw new Error("Opening stock batch could not be created");
            }
            if (ledgerCaps.hasGroup2Snapshots) {
              await insertStockLedgerFromInventoryPg(tx, {
                vendorId,
                inventoryId: inserted.id,
                branchId,
                productId: product.id,
                batchNumber,
                movementType: "opening_stock",
                physicalDelta: quantity,
                reservedDelta: 0,
                referenceType: "inventory",
                referenceId: inserted.id,
                reason: "Audited opening stock entry",
                actorProfileId: profile.id,
                physicalAfter: quantity,
                reservedAfter: 0,
              });
            } else {
              await tx.execute(
                `
                  INSERT INTO stock_ledger
                    (vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
                      batch_number, reference_type, reference_id, reason, actor_profile_id)
                  VALUES ($1, $2, $3, 'opening_stock', 0, $4, $4, $5, 'inventory', $3, 'Audited opening stock entry', $6)
                `,
                [vendorId, branchId, inserted.id, quantity, batchNumber, profile.id],
              );
            }
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "inventory.opening_stock",
              entityType: "inventory",
              entityId: inserted.id,
              after: {
                legacyId,
                batchNumber,
                expiryDate,
                manufacturingDate,
                quantity,
                purchasePricePaise,
                salePricePaise,
                gstPercent,
              },
              requestId,
            });
            return { status: 201 as const };
          });
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            return {
              status: 409 as const,
              error: "This batch already exists. Use purchase receiving or an audited stock adjustment instead of replacing its quantity.",
            };
          }
          throw error;
        }
      }

      const db = conn as D1Database;
      const product = await db.prepare("SELECT id FROM products WHERE legacy_id = ? LIMIT 1").bind(legacyId).first<{ id: number }>();
      if (!product) return { status: 404 as const, error: "Recovered product ID was not found" };
      try {
        const accountingMode = await resolveVendorAccountingMode(db, vendorId, istDateString());
        if (accountingMode.mode === "gl" && quantity > 0) {
          return {
            status: 409 as const,
            error: "Post-cutover stock additions cannot bypass General Ledger accounting; receive stock through a Purchase Order GRN or an administrator-approved opening balance",
          };
        }
      } catch (error) {
        if (error instanceof GlDomainError) {
          return { status: error.status, error: error.message };
        }
        throw error;
      }
      const existing = await db.prepare(
        `SELECT id FROM pharmacy_inventory WHERE vendor_id=? AND COALESCE(branch_id, ?)=? AND product_id=? AND batch_number=? LIMIT 1`,
      ).bind(vendorId, branchId, branchId, product.id, batchNumber).first();
      if (existing) {
        return {
          status: 409 as const,
          error: "This batch already exists. Use purchase receiving or an audited stock adjustment instead of replacing its quantity.",
        };
      }
      const ledgerInsert = ledgerCaps.hasGroup2Snapshots
        ? db.prepare(`INSERT INTO stock_ledger (vendor_id,branch_id,inventory_id,product_id,movement_type,quantity_before,quantity_delta,balance_after,
            physical_before,physical_after,reserved_before,reserved_after,available_before,available_after,
            batch_number,reference_type,reference_id,reason,actor_profile_id)
          SELECT vendor_id,branch_id,id,product_id,'opening_stock',0,quantity,quantity,
            0,quantity,0,0,0,quantity,
            batch_number,'inventory',id,'Audited opening stock entry',? FROM pharmacy_inventory
          WHERE vendor_id=? AND COALESCE(branch_id, ?)=? AND product_id=? AND batch_number=?`)
            .bind(profile.id, vendorId, branchId, branchId, product.id, batchNumber)
        : db.prepare(`INSERT INTO stock_ledger (vendor_id,branch_id,inventory_id,movement_type,quantity_before,quantity_delta,balance_after,batch_number,reference_type,reference_id,reason,actor_profile_id)
          SELECT vendor_id,branch_id,id,'opening_stock',0,quantity,quantity,batch_number,'inventory',id,'Audited opening stock entry',? FROM pharmacy_inventory
          WHERE vendor_id=? AND COALESCE(branch_id, ?)=? AND product_id=? AND batch_number=?`)
            .bind(profile.id, vendorId, branchId, branchId, product.id, batchNumber);
      const results = await db.batch([
        db.prepare(`
          INSERT INTO pharmacy_inventory (vendor_id, branch_id, product_id, batch_number, expiry_date, manufacturing_date,
            dosage, purchase_price_paise, sale_price_paise, quantity, gst_percent, reorder_level, quarantine_status, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', 1)
        `).bind(
          vendorId, branchId, product.id, batchNumber, expiryDate, manufacturingDate || null,
          dosage, purchasePricePaise, salePricePaise, quantity, gstPercent, reorderLevel,
        ),
        ledgerInsert,
      ]);
      const inventoryId = Number(results[0]?.meta.last_row_id);
      await appendAuditEvent({
        vendorId,
        actorProfileId: profile.id,
        action: "inventory.opening_stock",
        entityType: "inventory",
        entityId: inventoryId,
        after: { legacyId, batchNumber, expiryDate, manufacturingDate, quantity, purchasePricePaise, salePricePaise, gstPercent },
        requestId,
      }, db);
      return { status: 201 as const };
    });

    if (outcome.status !== 201) {
      return Response.json({ error: outcome.error }, { status: outcome.status });
    }
    return Response.json({ saved: true }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
