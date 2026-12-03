import type { DbQueryable } from "../../../db/client";
import { withDomainDb } from "../../../db/runtime";
import { currentOperationalVendorPredicate } from "../../../lib/operational-vendor";
import { attachPublishedVendorLocation } from "../../../lib/vendor-public-location";

type CatalogRow = {
  legacyId: number;
  categoryId: number | null;
  name: string;
  composition: string;
  manufacturer: string;
  prescriptionRequired: number | boolean;
  gstPercent: number;
  hsnCode: string;
  packaging: string;
  inventoryId: number | null;
  salePricePaise: number | null;
  availableQuantity: number | null;
  pharmacyName: string | null;
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const query = url.searchParams.get("q")?.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() ?? "";
    const requestedLimit = Number(url.searchParams.get("limit") ?? 20);
    const limit = Math.min(Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 20, 1), 50);

    const rows = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        const operationalOffer = currentOperationalVendorPredicate("offer_vendor", { dialect: "postgres" });
        const result = query
          ? await conn.query<CatalogRow>(
              `
                SELECT p.legacy_id AS "legacyId", p.category_id AS "categoryId", p.name, p.composition,
                  COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
                  p.prescription_required AS "prescriptionRequired",
                  p.gst_percent AS "gstPercent", p.hsn_code AS "hsnCode", p.packaging,
                  i.id AS "inventoryId", i.sale_price_paise AS "salePricePaise",
                  (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
                    WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id AND stock.active = TRUE
                      AND stock.cold_chain_status IN ('not_applicable','within_range')
                      AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
                      AND stock.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                      AND (stock.quantity - stock.reserved_quantity) > 0
                  ) AS "availableQuantity", v.business_name AS "pharmacyName",
                  public_location.label AS "publicLocationLabel",
                  public_location.address AS "publicLocationAddress",
                  public_location.latitude AS "publicLocationLatitude",
                  public_location.longitude AS "publicLocationLongitude",
                  public_location.pickup_enabled AS "publicPickupEnabled",
                  public_location.service_enabled AS "publicServiceEnabled",
                  public_location.service_radius_km AS "publicServiceRadiusKm"
                FROM products p
                LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
                LEFT JOIN manufacturer_canonical_state manufacturer_state
                  ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
                LEFT JOIN pharmacy_inventory i ON i.id = (
                  SELECT offer.id FROM pharmacy_inventory offer JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
                  WHERE offer.product_id = p.id AND offer.active = TRUE AND offer.quarantine_status = 'available'
                    AND offer.cold_chain_status IN ('not_applicable','within_range')
                    AND ${operationalOffer}
                    AND offer.expiry_date IS NOT NULL
                    AND offer.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    AND (offer.quantity - offer.reserved_quantity) > 0
                  ORDER BY offer.expiry_date, offer.id LIMIT 1
                )
                LEFT JOIN vendors v ON v.id = i.vendor_id
                LEFT JOIN vendor_public_locations public_location
                  ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
                WHERE p.active = TRUE AND (p.normalized_name LIKE $1 OR p.composition ILIKE $2
                  OR (manufacturer_state.manufacturer_id IS NOT NULL AND (
                    canonical_manufacturer.normalized_name LIKE $2
                    OR EXISTS (SELECT 1 FROM manufacturer_aliases alias
                      WHERE alias.manufacturer_id = canonical_manufacturer.id AND alias.normalized_alias LIKE $2)
                  )))
                ORDER BY CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END,
                  CASE WHEN p.normalized_name LIKE $1 THEN 0 ELSE 1 END, p.name
                LIMIT $3
              `,
              [`${query}%`, `%${query}%`, limit],
            )
          : await conn.query<CatalogRow>(
              `
                SELECT p.legacy_id AS "legacyId", p.category_id AS "categoryId", p.name, p.composition,
                  COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer,
                  p.prescription_required AS "prescriptionRequired",
                  p.gst_percent AS "gstPercent", p.hsn_code AS "hsnCode", p.packaging,
                  i.id AS "inventoryId", i.sale_price_paise AS "salePricePaise",
                  (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
                    WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id AND stock.active = TRUE
                      AND stock.cold_chain_status IN ('not_applicable','within_range')
                      AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
                      AND stock.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                      AND (stock.quantity - stock.reserved_quantity) > 0
                  ) AS "availableQuantity", v.business_name AS "pharmacyName",
                  public_location.label AS "publicLocationLabel",
                  public_location.address AS "publicLocationAddress",
                  public_location.latitude AS "publicLocationLatitude",
                  public_location.longitude AS "publicLocationLongitude",
                  public_location.pickup_enabled AS "publicPickupEnabled",
                  public_location.service_enabled AS "publicServiceEnabled",
                  public_location.service_radius_km AS "publicServiceRadiusKm"
                FROM products p
                LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
                LEFT JOIN manufacturer_canonical_state manufacturer_state
                  ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
                LEFT JOIN pharmacy_inventory i ON i.id = (
                  SELECT offer.id FROM pharmacy_inventory offer JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
                  WHERE offer.product_id = p.id AND offer.active = TRUE AND offer.quarantine_status = 'available'
                    AND offer.cold_chain_status IN ('not_applicable','within_range')
                    AND ${operationalOffer}
                    AND offer.expiry_date IS NOT NULL
                    AND offer.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                    AND (offer.quantity - offer.reserved_quantity) > 0
                  ORDER BY offer.expiry_date, offer.id LIMIT 1
                )
                LEFT JOIN vendors v ON v.id = i.vendor_id
                LEFT JOIN vendor_public_locations public_location
                  ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
                WHERE p.active = TRUE
                ORDER BY CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END, p.legacy_id
                LIMIT $1
              `,
              [limit],
            );
        return result.rows;
      }

      const db = conn as D1Database;
      const operationalOffer = currentOperationalVendorPredicate("offer_vendor");
      if (query) {
        const result = await db.prepare(`
          SELECT p.legacy_id AS legacyId, p.category_id AS categoryId, p.name, p.composition,
            COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer, p.prescription_required AS prescriptionRequired,
            p.gst_percent AS gstPercent, p.hsn_code AS hsnCode, p.packaging,
            i.id AS inventoryId, i.sale_price_paise AS salePricePaise,
            (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
              WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id AND stock.active = 1
                AND stock.cold_chain_status IN ('not_applicable','within_range')
                AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
                AND date(stock.expiry_date) >= date('now') AND (stock.quantity - stock.reserved_quantity) > 0
            ) AS availableQuantity, v.business_name AS pharmacyName,
            public_location.label AS publicLocationLabel,
            public_location.address AS publicLocationAddress,
            public_location.latitude AS publicLocationLatitude,
            public_location.longitude AS publicLocationLongitude,
            public_location.pickup_enabled AS publicPickupEnabled,
            public_location.service_enabled AS publicServiceEnabled,
            public_location.service_radius_km AS publicServiceRadiusKm
          FROM products p
          LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
          LEFT JOIN manufacturer_canonical_state manufacturer_state
            ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
          LEFT JOIN pharmacy_inventory i ON i.id = (
            SELECT offer.id FROM pharmacy_inventory offer JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
            WHERE offer.product_id = p.id AND offer.active = 1 AND offer.quarantine_status = 'available'
              AND offer.cold_chain_status IN ('not_applicable','within_range')
              AND ${operationalOffer}
              AND offer.expiry_date IS NOT NULL AND date(offer.expiry_date) >= date('now')
              AND (offer.quantity - offer.reserved_quantity) > 0
            ORDER BY date(offer.expiry_date), offer.id LIMIT 1
          )
          LEFT JOIN vendors v ON v.id = i.vendor_id
          LEFT JOIN vendor_public_locations public_location
            ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
          WHERE p.active = 1 AND (p.normalized_name LIKE ? OR lower(p.composition) LIKE ?
            OR (manufacturer_state.manufacturer_id IS NOT NULL AND (
              canonical_manufacturer.normalized_name LIKE ?
              OR EXISTS (SELECT 1 FROM manufacturer_aliases alias
                WHERE alias.manufacturer_id = canonical_manufacturer.id AND alias.normalized_alias LIKE ?)
            )))
          ORDER BY CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END,
            CASE WHEN p.normalized_name LIKE ? THEN 0 ELSE 1 END, p.name
          LIMIT ?
        `).bind(`${query}%`, `%${query}%`, `%${query}%`, `%${query}%`, `${query}%`, limit).all<CatalogRow>();
        return result.results;
      }

      const result = await db.prepare(`
        SELECT p.legacy_id AS legacyId, p.category_id AS categoryId, p.name, p.composition,
          COALESCE(canonical_manufacturer.name, p.manufacturer) AS manufacturer, p.prescription_required AS prescriptionRequired,
          p.gst_percent AS gstPercent, p.hsn_code AS hsnCode, p.packaging,
          i.id AS inventoryId, i.sale_price_paise AS salePricePaise,
          (SELECT SUM(stock.quantity - stock.reserved_quantity) FROM pharmacy_inventory stock
            WHERE stock.vendor_id = i.vendor_id AND stock.product_id = i.product_id AND stock.active = 1
              AND stock.cold_chain_status IN ('not_applicable','within_range')
              AND stock.quarantine_status = 'available' AND stock.expiry_date IS NOT NULL
              AND date(stock.expiry_date) >= date('now') AND (stock.quantity - stock.reserved_quantity) > 0
          ) AS availableQuantity, v.business_name AS pharmacyName,
          public_location.label AS publicLocationLabel,
          public_location.address AS publicLocationAddress,
          public_location.latitude AS publicLocationLatitude,
          public_location.longitude AS publicLocationLongitude,
          public_location.pickup_enabled AS publicPickupEnabled,
          public_location.service_enabled AS publicServiceEnabled,
          public_location.service_radius_km AS publicServiceRadiusKm
        FROM products p
        LEFT JOIN manufacturers canonical_manufacturer ON canonical_manufacturer.id = p.manufacturer_id
        LEFT JOIN manufacturer_canonical_state manufacturer_state
          ON manufacturer_state.manufacturer_id = canonical_manufacturer.id AND manufacturer_state.status = 'active'
        LEFT JOIN pharmacy_inventory i ON i.id = (
          SELECT offer.id FROM pharmacy_inventory offer JOIN vendors offer_vendor ON offer_vendor.id = offer.vendor_id
          WHERE offer.product_id = p.id AND offer.active = 1 AND offer.quarantine_status = 'available'
            AND offer.cold_chain_status IN ('not_applicable','within_range')
            AND ${operationalOffer}
            AND offer.expiry_date IS NOT NULL AND date(offer.expiry_date) >= date('now')
            AND (offer.quantity - offer.reserved_quantity) > 0
          ORDER BY date(offer.expiry_date), offer.id LIMIT 1
        )
        LEFT JOIN vendors v ON v.id = i.vendor_id
        LEFT JOIN vendor_public_locations public_location
          ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
        WHERE p.active = 1
        ORDER BY CASE WHEN i.id IS NOT NULL THEN 0 ELSE 1 END, p.legacy_id LIMIT ?
      `).bind(limit).all<CatalogRow>();
      return result.results;
    });

    const products = rows.map((product) => attachPublishedVendorLocation(product as unknown as Record<string, unknown>));
    return Response.json({ query, products, returned: products.length }, {
      headers: { "Cache-Control": "public, max-age=60" },
    });
  } catch (error) {
    console.error("Public catalogue query failed", error);
    return Response.json({ error: "Catalogue is temporarily unavailable", products: [] }, {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
