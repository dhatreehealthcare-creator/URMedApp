import type { DbClient, DbTransaction } from "../db/client.ts";
import { nearExpiryEnd } from "./expiry-window.ts";
import { currentOperationalVendorPredicate } from "./operational-vendor.ts";

export type VendorInventoryAlertsDb = D1Database | DbClient | DbTransaction;

export const VENDOR_ALERT_PROCESSING_LIMIT = 500;
// One notification represents one continuing condition. Read, acknowledged and
// snoozed records remain active and dedupe generator retries. Resolution closes
// that occurrence; if the condition still exists at a later scheduled
// evaluation, exactly one new active occurrence may be created.
export const VENDOR_ALERT_RENOTIFICATION_POLICY = "after_resolution_if_condition_persists" as const;
export const VENDOR_ALERT_REFERENCE_TYPES = {
  nearExpiryBatch: "inventory_batch",
  reorderProduct: "inventory_reorder_product",
} as const;

const VENDOR_ALERT_LOCK_NAMESPACE = 1447644492; // 'VIAL'

export type VendorInventoryAlertResult = {
  processingDate: string;
  generated: {
    nearExpiry: number;
    stock: number;
    total: number;
  };
  /** Stock alerts closed because their condition ended. */
  resolved: number;
};

export type GenerateVendorInventoryAlertsInput = {
  db: VendorInventoryAlertsDb;
  processingDate: string;
  limit?: number;
  /** Limits the run to one pharmacy (used by "Check now" on the Stock Alerts screen). */
  vendorId?: number;
};

// A pharmacy can switch a reminder off; the choice is stored against its owner's profile.
function reminderOn(category: "inventory_near_expiry" | "inventory_zero_stock", off: "FALSE" | "0") {
  return `NOT EXISTS (SELECT 1 FROM notification_preferences preference
    WHERE preference.profile_id = vendor.profile_id AND preference.category = '${category}' AND preference.in_app_enabled = ${off})`;
}

const RESTORED_REASON = "Stock is available again";
const EMPTIED_REASON = "Stock has now reached zero";

function isPgAlertsDb(db: VendorInventoryAlertsDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if ("isTransaction" in db && db.isTransaction === true) {
    return fn(db);
  }
  return (db as DbClient).transaction(fn);
}

function normalizedProcessingDate(value: string) {
  const normalized = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) throw new Error("Vendor alert processing date must use YYYY-MM-DD");
  const parsed = new Date(`${normalized}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized) {
    throw new Error("Vendor alert processing date is invalid");
  }
  return normalized;
}

function boundedLimit(value: number | undefined) {
  return Math.min(VENDOR_ALERT_PROCESSING_LIMIT, Math.max(1, Math.trunc(value ?? 100)));
}

export async function generateVendorInventoryAlerts(
  input: GenerateVendorInventoryAlertsInput,
): Promise<VendorInventoryAlertResult> {
  const processingDate = normalizedProcessingDate(input.processingDate);
  const createdAt = `${processingDate}T00:00:00.000Z`;
  const limit = boundedLimit(input.limit);
  const windowEnd = nearExpiryEnd(processingDate);
  // An integer checked here, so it is safe inside the SQL text.
  const onlyVendor = input.vendorId === undefined ? "" : `AND vendor.id = ${Math.trunc(Number(input.vendorId)) || 0}`;

  if (isPgAlertsDb(input.db)) {
    const operationalVendor = currentOperationalVendorPredicate("vendor", {
      asOfDate: processingDate,
      dialect: "postgres",
    });
    return runInOptionalPgTransaction(input.db, async (tx) => {
      await tx.execute("SELECT pg_advisory_xact_lock($1, 0)", [VENDOR_ALERT_LOCK_NAMESPACE]);

      // Close stock alerts whose condition has ended, so the next occurrence can alert again.
      const resolvedRes = await tx.execute(
        `
          UPDATE notifications SET lifecycle_status = 'resolved', resolved_at = CURRENT_TIMESTAMP,
            resolution_reason = CASE WHEN notifications.notification_type = 'inventory_zero_stock' THEN '${RESTORED_REASON}' ELSE '${EMPTIED_REASON}' END,
            snoozed_until = NULL, lifecycle_version = lifecycle_version + 1, updated_at = CURRENT_TIMESTAMP
          FROM (
            SELECT inventory.vendor_id, inventory.product_id,
              SUM(CASE WHEN inventory.active = TRUE AND inventory.quarantine_status = 'available'
                AND inventory.cold_chain_status IN ('not_applicable', 'within_range')
                AND inventory.expiry_date IS NOT NULL AND inventory.expiry_date >= $1::date
                THEN GREATEST(0, inventory.quantity - inventory.reserved_quantity) ELSE 0 END) AS available
            FROM pharmacy_inventory inventory JOIN vendors vendor ON vendor.id = inventory.vendor_id
            WHERE TRUE ${onlyVendor}
            GROUP BY inventory.vendor_id, inventory.product_id
          ) stock
          WHERE notifications.vendor_id = stock.vendor_id AND notifications.reference_id = stock.product_id
            AND notifications.reference_type = '${VENDOR_ALERT_REFERENCE_TYPES.reorderProduct}'
            AND notifications.lifecycle_status <> 'resolved'
            AND ((notifications.notification_type = 'inventory_zero_stock' AND stock.available > 0)
              OR (notifications.notification_type = 'inventory_low_stock' AND stock.available = 0))
        `,
        [processingDate],
      );

      const nearExpiryRes = await tx.execute(
        `
          INSERT INTO notifications
            (profile_id, vendor_id, notification_type, severity, title, message, reference_type, reference_id, created_at)
          SELECT NULL, candidate.vendor_id, 'inventory_near_expiry', 'warning',
            'Batch expires within 3 months',
            candidate.product_name || ' batch ' || candidate.batch_number || ' expires on ' || candidate.expiry_date::text ||
              '. Review sell-through, transfer, or supplier return options.',
            '${VENDOR_ALERT_REFERENCE_TYPES.nearExpiryBatch}', candidate.inventory_id, $1::timestamptz
          FROM (
            SELECT inventory.id AS inventory_id, inventory.vendor_id, product.name AS product_name,
              inventory.batch_number, inventory.expiry_date
            FROM pharmacy_inventory inventory
            JOIN products product ON product.id = inventory.product_id
            JOIN vendors vendor ON vendor.id = inventory.vendor_id
            WHERE inventory.active = TRUE AND product.active = TRUE AND ${operationalVendor} ${onlyVendor}
              AND ${reminderOn("inventory_near_expiry", "FALSE")}
              AND inventory.quantity > 0
              AND inventory.expiry_date IS NOT NULL
              AND inventory.expiry_date >= $2::date
              AND inventory.expiry_date <= $4::date
              AND NOT EXISTS (
                SELECT 1 FROM notifications existing
                WHERE existing.vendor_id = inventory.vendor_id
                  AND existing.notification_type = 'inventory_near_expiry'
                  AND existing.reference_type = '${VENDOR_ALERT_REFERENCE_TYPES.nearExpiryBatch}'
                  AND existing.reference_id = inventory.id
                  AND existing.lifecycle_status <> 'resolved'
              )
            ORDER BY inventory.expiry_date, inventory.vendor_id, inventory.id
            LIMIT $3
          ) candidate
          ON CONFLICT DO NOTHING
        `,
        [createdAt, processingDate, limit, windowEnd],
      );

      const stockRes = await tx.execute(
        `
          INSERT INTO notifications
            (profile_id, vendor_id, notification_type, severity, title, message, reference_type, reference_id, created_at)
          SELECT NULL, candidate.vendor_id,
            CASE WHEN candidate.available_quantity = 0 THEN 'inventory_zero_stock' ELSE 'inventory_low_stock' END,
            CASE WHEN candidate.available_quantity = 0 THEN 'critical' ELSE 'warning' END,
            CASE WHEN candidate.available_quantity = 0 THEN 'Product is out of available stock' ELSE 'Product stock is below reorder level' END,
            candidate.product_name || ' has ' || candidate.available_quantity ||
              ' available unit(s) across eligible batches. Reorder level: ' || candidate.reorder_level ||
              '. Open purchasing to create a purchase order.',
            '${VENDOR_ALERT_REFERENCE_TYPES.reorderProduct}', candidate.product_id, $1::timestamptz
          FROM (
            SELECT agg.vendor_id, agg.product_id, agg.product_name, agg.available_quantity, agg.reorder_level
            FROM (
              SELECT inventory.vendor_id, inventory.product_id, product.name AS product_name,
                SUM(CASE
                  WHEN inventory.active = TRUE
                    AND inventory.quarantine_status = 'available'
                    AND inventory.cold_chain_status IN ('not_applicable', 'within_range')
                    AND inventory.expiry_date IS NOT NULL
                    AND inventory.expiry_date >= $2::date
                  THEN GREATEST(0, inventory.quantity - inventory.reserved_quantity)
                  ELSE 0 END)::bigint AS available_quantity,
                MAX(CASE WHEN inventory.active = TRUE AND inventory.reorder_level > 0
                  THEN inventory.reorder_level ELSE 0 END) AS reorder_level
              FROM pharmacy_inventory inventory
              JOIN products product ON product.id = inventory.product_id
              JOIN vendors vendor ON vendor.id = inventory.vendor_id
              WHERE product.active = TRUE AND ${operationalVendor} ${onlyVendor}
              GROUP BY inventory.vendor_id, inventory.product_id, product.name
            ) agg
            JOIN vendors vendor ON vendor.id = agg.vendor_id
            WHERE agg.available_quantity <= agg.reorder_level
              AND (agg.available_quantity > 0 OR ${reminderOn("inventory_zero_stock", "FALSE")})
              AND NOT EXISTS (
                SELECT 1 FROM notifications existing
                WHERE existing.vendor_id = agg.vendor_id
                  AND existing.notification_type IN ('inventory_zero_stock', 'inventory_low_stock')
                  AND existing.reference_type = '${VENDOR_ALERT_REFERENCE_TYPES.reorderProduct}'
                  AND existing.reference_id = agg.product_id
                  AND existing.lifecycle_status <> 'resolved'
              )
            ORDER BY CASE WHEN agg.available_quantity = 0 THEN 0 ELSE 1 END,
              agg.available_quantity, agg.vendor_id, agg.product_id
            LIMIT $3
          ) candidate
          ON CONFLICT DO NOTHING
        `,
        [createdAt, processingDate, limit],
      );

      const nearExpiry = nearExpiryRes.rowCount;
      const stock = stockRes.rowCount;
      return {
        processingDate,
        generated: { nearExpiry, stock, total: nearExpiry + stock },
        resolved: resolvedRes.rowCount,
      };
    });
  }

  const operationalVendor = currentOperationalVendorPredicate("vendor", processingDate);
  const d1 = input.db as D1Database;
  const available = `COALESCE((SELECT SUM(CASE WHEN i.active=1 AND i.quarantine_status='available'
      AND i.cold_chain_status IN ('not_applicable','within_range') AND i.expiry_date IS NOT NULL AND date(i.expiry_date)>=date(?)
      AND i.quantity>i.reserved_quantity THEN i.quantity-i.reserved_quantity ELSE 0 END)
    FROM pharmacy_inventory i WHERE i.vendor_id=notifications.vendor_id AND i.product_id=notifications.reference_id),0)`;
  const results = await d1.batch([
    d1.prepare(`UPDATE notifications SET lifecycle_status='resolved',resolved_at=CURRENT_TIMESTAMP,
        resolution_reason=CASE WHEN notification_type='inventory_zero_stock' THEN '${RESTORED_REASON}' ELSE '${EMPTIED_REASON}' END,
        snoozed_until=NULL,lifecycle_version=lifecycle_version+1,updated_at=CURRENT_TIMESTAMP
      WHERE reference_type='${VENDOR_ALERT_REFERENCE_TYPES.reorderProduct}' AND lifecycle_status<>'resolved'
        ${input.vendorId === undefined ? "" : `AND vendor_id=${Math.trunc(Number(input.vendorId)) || 0}`}
        AND ((notification_type='inventory_zero_stock' AND ${available}>0)
          OR (notification_type='inventory_low_stock' AND ${available}=0))`)
      .bind(processingDate, processingDate),
    d1.prepare(`INSERT OR IGNORE INTO notifications
      (profile_id,vendor_id,notification_type,severity,title,message,reference_type,reference_id,created_at)
      SELECT NULL,candidate.vendor_id,'inventory_near_expiry','warning','Batch expires within 3 months',
        candidate.product_name||' batch '||candidate.batch_number||' expires on '||candidate.expiry_date||
          '. Review sell-through, transfer, or supplier return options.',
        '${VENDOR_ALERT_REFERENCE_TYPES.nearExpiryBatch}',candidate.inventory_id,?
      FROM (
        SELECT inventory.id AS inventory_id,inventory.vendor_id,product.name AS product_name,
          inventory.batch_number,inventory.expiry_date
        FROM pharmacy_inventory inventory
        JOIN products product ON product.id=inventory.product_id
        JOIN vendors vendor ON vendor.id=inventory.vendor_id
        WHERE inventory.active=1 AND product.active=1 AND ${operationalVendor} ${onlyVendor}
          AND ${reminderOn("inventory_near_expiry", "0")}
          AND inventory.quantity>0
          AND inventory.expiry_date IS NOT NULL
          AND date(inventory.expiry_date)>=date(?)
          AND date(inventory.expiry_date)<=date(?)
          AND NOT EXISTS (
            SELECT 1 FROM notifications existing
            WHERE existing.vendor_id=inventory.vendor_id
              AND existing.notification_type='inventory_near_expiry'
              AND existing.reference_type='${VENDOR_ALERT_REFERENCE_TYPES.nearExpiryBatch}'
              AND existing.reference_id=inventory.id
              AND existing.lifecycle_status<>'resolved'
          )
        ORDER BY date(inventory.expiry_date),inventory.vendor_id,inventory.id
        LIMIT ?
      ) candidate`)
      .bind(createdAt, processingDate, windowEnd, limit),
    d1.prepare(`INSERT OR IGNORE INTO notifications
      (profile_id,vendor_id,notification_type,severity,title,message,reference_type,reference_id,created_at)
      SELECT NULL,candidate.vendor_id,
        CASE WHEN candidate.available_quantity=0 THEN 'inventory_zero_stock' ELSE 'inventory_low_stock' END,
        CASE WHEN candidate.available_quantity=0 THEN 'critical' ELSE 'warning' END,
        CASE WHEN candidate.available_quantity=0 THEN 'Product is out of available stock' ELSE 'Product stock is below reorder level' END,
        candidate.product_name||' has '||candidate.available_quantity||
          ' available unit(s) across eligible batches. Reorder level: '||candidate.reorder_level||
          '. Open purchasing to create a purchase order.',
        '${VENDOR_ALERT_REFERENCE_TYPES.reorderProduct}',candidate.product_id,?
      FROM (
        SELECT inventory.vendor_id,inventory.product_id,product.name AS product_name,
          SUM(CASE
            WHEN inventory.active=1
              AND inventory.quarantine_status='available'
              AND inventory.cold_chain_status IN ('not_applicable','within_range')
              AND inventory.expiry_date IS NOT NULL
              AND date(inventory.expiry_date)>=date(?)
            THEN CASE WHEN inventory.quantity>inventory.reserved_quantity
              THEN inventory.quantity-inventory.reserved_quantity ELSE 0 END
            ELSE 0 END) AS available_quantity,
          MAX(CASE WHEN inventory.active=1 AND inventory.reorder_level>0
            THEN inventory.reorder_level ELSE 0 END) AS reorder_level
        FROM pharmacy_inventory inventory
        JOIN products product ON product.id=inventory.product_id
        JOIN vendors vendor ON vendor.id=inventory.vendor_id
        WHERE product.active=1 AND ${operationalVendor} ${onlyVendor}
        GROUP BY inventory.vendor_id,inventory.product_id,product.name
        HAVING available_quantity<=reorder_level
          AND (available_quantity>0 OR ${reminderOn("inventory_zero_stock", "0")})
          AND NOT EXISTS (
            SELECT 1 FROM notifications existing
            WHERE existing.vendor_id=inventory.vendor_id
              AND existing.notification_type IN ('inventory_zero_stock','inventory_low_stock')
              AND existing.reference_type='${VENDOR_ALERT_REFERENCE_TYPES.reorderProduct}'
              AND existing.reference_id=inventory.product_id
              AND existing.lifecycle_status<>'resolved'
          )
        ORDER BY CASE WHEN available_quantity=0 THEN 0 ELSE 1 END,
          available_quantity,inventory.vendor_id,inventory.product_id
        LIMIT ?
      ) candidate`)
      .bind(createdAt, processingDate, limit),
  ]);

  const nearExpiry = Number(results[1]?.meta.changes ?? 0);
  const stock = Number(results[2]?.meta.changes ?? 0);
  return {
    processingDate,
    generated: { nearExpiry, stock, total: nearExpiry + stock },
    resolved: Number(results[0]?.meta.changes ?? 0),
  };
}
