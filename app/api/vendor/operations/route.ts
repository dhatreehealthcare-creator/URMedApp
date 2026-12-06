import { withPgClient } from "../../../../db/client";
import { getD1 } from "../../../../db/d1";
import { resolveDomainPgConnectionString } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import { requireVendorPermission, type VendorPermission } from "../../../../lib/vendor-access";
import { releaseExpiredReservations } from "../../../../lib/inventory-reservations";
import { RETURNABLE_PURCHASE_STATUSES } from "../../../../lib/purchase-status";
import { completeSupplierReturn, listReturnablePurchases, PurchaseLifecycleError } from "../../../../lib/supplier-returns";
import { processVendorSalesReturn, recordOfflineRefundPayout, SalesReturnError } from "../../../../lib/sales-returns";
import { resolveVendorBranchContext } from "../../../../lib/vendor-branches";

const privateResponseHeaders = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "inventory.read");
    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId") ? Number(url.searchParams.get("branchId")) : null;
    const pgUrl = resolveDomainPgConnectionString();
    if (pgUrl) {
      const payload = await withPgClient(pgUrl, async (pgDb) => {
        const branchCtx = await resolveVendorBranchContext(pgDb, {
          vendorId,
          actorProfileId: profile.id,
          requestedBranchId,
        });
        const branchId = branchCtx.activeBranchId;
        const [summary, alerts, sales, inventory, returns, supplierReturns, returnablePurchases, temperatures] = await Promise.all([
          pgDb.queryOne(
            `SELECT
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND COALESCE(branch_id, $2) = $2 AND active = TRUE AND quantity <= reorder_level) AS "lowStock",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND COALESCE(branch_id, $2) = $2 AND active = TRUE
                AND expiry_date BETWEEN (NOW() AT TIME ZONE 'UTC')::date AND ((NOW() AT TIME ZONE 'UTC')::date + 90)) AS "nearExpiry",
              (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = $1 AND COALESCE(branch_id, $2) = $2 AND quarantine_status <> 'available') AS "quarantined",
              (SELECT COALESCE(SUM(total_paise), 0) FROM orders WHERE vendor_id = $1 AND COALESCE(branch_id, $2) = $2 AND order_status = 'completed') AS "onlineSalesPaise",
              (SELECT COALESCE(SUM(total_paise), 0) FROM offline_sales WHERE vendor_id = $1 AND COALESCE(branch_id, $2) = $2) AS "offlineSalesPaise"`,
            [vendorId, branchId],
          ),
          pgDb.query(
            `SELECT i.id, p.name AS "productName", i.batch_number AS "batchNumber", i.expiry_date AS "expiryDate",
              i.quantity, i.reorder_level AS "reorderLevel", i.quarantine_status AS "quarantineStatus",
              CASE
                WHEN i.expiry_date < (NOW() AT TIME ZONE 'UTC')::date THEN 'expired'
                WHEN i.expiry_date <= ((NOW() AT TIME ZONE 'UTC')::date + 90) THEN 'near_expiry'
                WHEN i.quantity = 0 THEN 'zero_stock'
                WHEN i.quantity <= i.reorder_level THEN 'low_stock'
                ELSE 'ok'
              END AS "alertType"
            FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
            WHERE i.vendor_id = $1 AND COALESCE(i.branch_id, $2) = $2 AND i.active = TRUE
              AND (i.quantity <= i.reorder_level OR i.expiry_date <= ((NOW() AT TIME ZONE 'UTC')::date + 90) OR i.quarantine_status <> 'available')
            ORDER BY i.expiry_date ASC NULLS LAST, i.quantity ASC LIMIT 100`,
            [vendorId, branchId],
          ),
          pgDb.query(
            `SELECT (created_at AT TIME ZONE 'UTC')::date AS "saleDate", 'online' AS channel, COUNT(*) AS transactions, SUM(total_paise) AS "totalPaise"
            FROM orders WHERE vendor_id = $1 AND COALESCE(branch_id, $2) = $2 GROUP BY (created_at AT TIME ZONE 'UTC')::date
            UNION ALL
            SELECT (created_at AT TIME ZONE 'UTC')::date AS "saleDate", 'offline' AS channel, COUNT(*) AS transactions, SUM(total_paise) AS "totalPaise"
            FROM offline_sales WHERE vendor_id = $1 AND COALESCE(branch_id, $2) = $2 GROUP BY (created_at AT TIME ZONE 'UTC')::date
            ORDER BY "saleDate" DESC LIMIT 60`,
            [vendorId, branchId],
          ),
          pgDb.query(
            `SELECT i.id, i.branch_id AS "branchId", p.name AS "productName", i.batch_number AS "batchNumber", i.expiry_date AS "expiryDate",
              i.quantity, i.reserved_quantity AS "reservedQuantity", GREATEST(0, i.quantity - i.reserved_quantity) AS "availableQuantity",
              i.sale_price_paise AS "salePricePaise", i.storage_location AS "storageLocation",
              p.cold_chain_required AS "coldChainRequired", i.quarantine_status AS "quarantineStatus"
            FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
            WHERE i.vendor_id = $1 AND COALESCE(i.branch_id, $2) = $2 ORDER BY p.name ASC, i.expiry_date ASC NULLS LAST LIMIT 250`,
            [vendorId, branchId],
          ),
          pgDb.query(
            `SELECT sr.id, sr.return_number AS "returnNumber", sr.credit_note_number AS "creditNoteNumber",
              sr.source_type AS "sourceType", sr.source_id AS "sourceId", sr.return_category AS "returnCategory",
              sr.reason, sr.refund_paise AS "refundPaise", sr.receivable_offset_paise AS "receivableOffsetPaise",
              COALESCE(o.payment_method, CASE WHEN sr.source_type = 'offline' THEN 'offline' ELSE '' END) AS "paymentMethod",
              COALESCE((SELECT SUM(rp.amount_paise) FROM refund_payouts rp WHERE rp.sales_return_id = sr.id AND rp.vendor_id = sr.vendor_id AND rp.status = 'completed'), 0) AS "paidOutPaise",
              GREATEST(0, sr.refund_paise - sr.receivable_offset_paise - COALESCE((SELECT SUM(rp.amount_paise) FROM refund_payouts rp WHERE rp.sales_return_id = sr.id AND rp.vendor_id = sr.vendor_id AND rp.status = 'completed'), 0)) AS "remainingPayablePaise",
              sr.status, sr.created_at AS "createdAt"
            FROM sales_returns sr
            LEFT JOIN orders o ON sr.source_type = 'online' AND o.id = sr.source_id AND o.vendor_id = sr.vendor_id
            WHERE sr.vendor_id = $1 AND COALESCE(sr.branch_id, $2) = $2 ORDER BY sr.id DESC LIMIT 50`,
            [vendorId, branchId],
          ),
          pgDb.query(
            `SELECT r.return_number AS "returnNumber", r.debit_note_number AS "debitNoteNumber", r.reason,
              r.total_paise AS "totalPaise", r.status, r.created_at AS "createdAt", s.business_name AS "supplierName",
              po.purchase_number AS "purchaseNumber"
            FROM supplier_returns r JOIN suppliers s ON s.id = r.supplier_id
            JOIN purchase_orders po ON po.id = r.purchase_order_id
            WHERE r.vendor_id = $1 AND COALESCE(r.branch_id, $2) = $2 ORDER BY r.id DESC LIMIT 50`,
            [vendorId, branchId],
          ),
          pgDb.query(
            `SELECT item.id AS "purchaseOrderItemId", item.purchase_order_id AS "purchaseOrderId",
              item.inventory_id AS "inventoryId", item.product_id AS "productId", p.name AS "productName",
              item.batch_number AS "batchNumber",
              item.received_quantity + item.received_free_quantity AS "purchasedQuantity",
              item.received_quantity AS "paidQuantity",
              item.received_free_quantity AS "freeQuantity",
              COALESCE(item.gst_percent, 0) AS "gstPercent",
              item.purchase_price_paise AS "purchasePricePaise", po.purchase_number AS "purchaseNumber",
              po.supplier_id AS "supplierId", s.business_name AS "supplierName", i.quantity AS "currentQuantity",
              COALESCE((SELECT SUM(ri.quantity) FROM supplier_return_items ri JOIN supplier_returns r ON r.id = ri.supplier_return_id
                WHERE ri.purchase_order_item_id = item.id AND r.status <> 'cancelled'), 0) AS "returnedQuantity",
              COALESCE((SELECT SUM(ri.free_quantity) FROM supplier_return_items ri JOIN supplier_returns r ON r.id = ri.supplier_return_id
                WHERE ri.purchase_order_item_id = item.id AND r.status <> 'cancelled'), 0) AS "returnedFreeQuantity"
            FROM purchase_order_items item JOIN purchase_orders po ON po.id = item.purchase_order_id
            JOIN suppliers s ON s.id = po.supplier_id JOIN products p ON p.id = item.product_id
            JOIN pharmacy_inventory i ON i.id = item.inventory_id
            WHERE po.vendor_id = $1 AND COALESCE(i.branch_id, $5) = $5 AND po.status IN ($2, $3, $4) AND i.quantity > 0
              AND item.received_quantity + item.received_free_quantity > 0
            ORDER BY po.invoice_date DESC, item.id DESC LIMIT 250`,
            [vendorId, ...RETURNABLE_PURCHASE_STATUSES, branchId],
          ),
          pgDb.query(
            `SELECT t.id, t.storage_location AS "storageLocation", t.temperature_celsius_x10 AS "temperatureCelsiusX10",
              t.within_range AS "withinRange", t.excursion_action AS "excursionAction", t.recorded_at AS "recordedAt",
              p.name AS "productName", i.batch_number AS "batchNumber"
            FROM temperature_logs t
            LEFT JOIN pharmacy_inventory i ON i.id = t.inventory_id LEFT JOIN products p ON p.id = i.product_id
            WHERE t.vendor_id = $1 AND (i.id IS NULL OR COALESCE(i.branch_id, $2) = $2) ORDER BY t.id DESC LIMIT 50`,
            [vendorId, branchId],
          ),
        ]);
        return {
          activeBranchId: branchId,
          summary,
          alerts: alerts.rows,
          sales: sales.rows,
          inventory: inventory.rows,
          returns: returns.rows,
          supplierReturns: supplierReturns.rows,
          returnablePurchases: returnablePurchases.rows,
          temperatures: temperatures.rows,
        };
      });
      return Response.json(payload, { headers: privateResponseHeaders });
    }

    const db = getD1();
    const branchCtx = await resolveVendorBranchContext(db, {
      vendorId,
      actorProfileId: profile.id,
      requestedBranchId,
    });
    const branchId = branchCtx.activeBranchId;
    const [summary, alerts, sales, inventory, returns, supplierReturns, returnablePurchases, temperatures] = await Promise.all([
      db.prepare(`SELECT
        (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND COALESCE(branch_id, ?) = ? AND active = 1 AND quantity <= reorder_level) AS lowStock,
        (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND COALESCE(branch_id, ?) = ? AND active = 1 AND date(expiry_date) BETWEEN date('now') AND date('now','+90 day')) AS nearExpiry,
        (SELECT COUNT(*) FROM pharmacy_inventory WHERE vendor_id = ? AND COALESCE(branch_id, ?) = ? AND quarantine_status <> 'available') AS quarantined,
        (SELECT COALESCE(SUM(total_paise),0) FROM orders WHERE vendor_id = ? AND COALESCE(branch_id, ?) = ? AND order_status = 'completed') AS onlineSalesPaise,
        (SELECT COALESCE(SUM(total_paise),0) FROM offline_sales WHERE vendor_id = ? AND COALESCE(branch_id, ?) = ?) AS offlineSalesPaise`)
        .bind(
          vendorId, branchId, branchId,
          vendorId, branchId, branchId,
          vendorId, branchId, branchId,
          vendorId, branchId, branchId,
          vendorId, branchId, branchId,
        ).first(),
      db.prepare(`SELECT i.id, p.name AS productName, i.batch_number AS batchNumber, i.expiry_date AS expiryDate,
        i.quantity, i.reorder_level AS reorderLevel, i.quarantine_status AS quarantineStatus,
        CASE WHEN date(i.expiry_date) < date('now') THEN 'expired' WHEN date(i.expiry_date) <= date('now','+90 day') THEN 'near_expiry'
          WHEN i.quantity = 0 THEN 'zero_stock' WHEN i.quantity <= i.reorder_level THEN 'low_stock' ELSE 'ok' END AS alertType
        FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
        WHERE i.vendor_id = ? AND COALESCE(i.branch_id, ?) = ? AND i.active = 1
          AND (i.quantity <= i.reorder_level OR date(i.expiry_date) <= date('now','+90 day') OR i.quarantine_status <> 'available')
        ORDER BY date(i.expiry_date), i.quantity LIMIT 100`).bind(vendorId, branchId, branchId).all(),
      db.prepare(`SELECT date(created_at) AS saleDate, 'online' AS channel, COUNT(*) AS transactions, SUM(total_paise) AS totalPaise
        FROM orders WHERE vendor_id = ? AND COALESCE(branch_id, ?) = ? GROUP BY date(created_at)
        UNION ALL SELECT date(created_at), 'offline', COUNT(*), SUM(total_paise) FROM offline_sales WHERE vendor_id = ? AND COALESCE(branch_id, ?) = ? GROUP BY date(created_at)
        ORDER BY saleDate DESC LIMIT 60`).bind(vendorId, branchId, branchId, vendorId, branchId, branchId).all(),
      db.prepare(`SELECT i.id, i.branch_id AS branchId, p.name AS productName, i.batch_number AS batchNumber, i.expiry_date AS expiryDate,
        i.quantity, i.reserved_quantity AS reservedQuantity, MAX(0, i.quantity - i.reserved_quantity) AS availableQuantity,
        i.sale_price_paise AS salePricePaise, i.storage_location AS storageLocation,
        p.cold_chain_required AS coldChainRequired, i.quarantine_status AS quarantineStatus
        FROM pharmacy_inventory i JOIN products p ON p.id=i.product_id
        WHERE i.vendor_id=? AND COALESCE(i.branch_id, ?) = ? ORDER BY p.name, date(i.expiry_date) LIMIT 250`)
        .bind(vendorId, branchId, branchId).all(),
      db.prepare(`SELECT sr.id, sr.return_number AS returnNumber, sr.credit_note_number AS creditNoteNumber,
        sr.source_type AS sourceType, sr.source_id AS sourceId, sr.return_category AS returnCategory,
        sr.reason, sr.refund_paise AS refundPaise, sr.receivable_offset_paise AS receivableOffsetPaise,
        COALESCE(o.payment_method, CASE WHEN sr.source_type = 'offline' THEN 'offline' ELSE '' END) AS paymentMethod,
        COALESCE((SELECT SUM(rp.amount_paise) FROM refund_payouts rp WHERE rp.sales_return_id = sr.id AND rp.vendor_id = sr.vendor_id AND rp.status = 'completed'), 0) AS paidOutPaise,
        MAX(0, sr.refund_paise - sr.receivable_offset_paise - COALESCE((SELECT SUM(rp.amount_paise) FROM refund_payouts rp WHERE rp.sales_return_id = sr.id AND rp.vendor_id = sr.vendor_id AND rp.status = 'completed'), 0)) AS remainingPayablePaise,
        sr.status, sr.created_at AS createdAt
        FROM sales_returns sr
        LEFT JOIN orders o ON sr.source_type = 'online' AND o.id = sr.source_id AND o.vendor_id = sr.vendor_id
        WHERE sr.vendor_id=? AND COALESCE(sr.branch_id, ?) = ? ORDER BY sr.id DESC LIMIT 50`).bind(vendorId, branchId, branchId).all(),
      db.prepare(`SELECT r.return_number AS returnNumber,r.debit_note_number AS debitNoteNumber,r.reason,
        r.total_paise AS totalPaise,r.status,r.created_at AS createdAt,s.business_name AS supplierName,
        po.purchase_number AS purchaseNumber FROM supplier_returns r JOIN suppliers s ON s.id=r.supplier_id
        JOIN purchase_orders po ON po.id=r.purchase_order_id WHERE r.vendor_id=? AND COALESCE(r.branch_id, ?) = ? ORDER BY r.id DESC LIMIT 50`)
        .bind(vendorId, branchId, branchId).all(),
      listReturnablePurchases(db, vendorId, branchId),
      db.prepare(`SELECT t.id, t.storage_location AS storageLocation, t.temperature_celsius_x10 AS temperatureCelsiusX10,
        t.within_range AS withinRange, t.excursion_action AS excursionAction, t.recorded_at AS recordedAt,
        p.name AS productName, i.batch_number AS batchNumber FROM temperature_logs t
        LEFT JOIN pharmacy_inventory i ON i.id=t.inventory_id LEFT JOIN products p ON p.id=i.product_id
        WHERE t.vendor_id=? AND (i.id IS NULL OR COALESCE(i.branch_id, ?) = ?) ORDER BY t.id DESC LIMIT 50`)
        .bind(vendorId, branchId, branchId).all(),
    ]);
    return Response.json({ activeBranchId: branchId, summary, alerts: alerts.results, sales: sales.results, inventory: inventory.results,
      returns: returns.results, supplierReturns: supplierReturns.results, returnablePurchases,
      temperatures: temperatures.results }, { headers: privateResponseHeaders });
  } catch (error) { return errorResponse(error); }
}

function permissionForOperation(action: string): VendorPermission {
  if (action === "supplier_return") return "purchase.write";
  if (action === "return" || action === "refund_payout") return "sale.write";
  return "inventory.write";
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action ?? "");
    const { profile, vendorId } = await requireVendorPermission(request, permissionForOperation(action));
    const requestedBranchId = body.branchId ? Number(body.branchId) : null;
    const pgUrl = resolveDomainPgConnectionString();
    const requestId = request.headers.get("cf-ray") ?? "";

    if (pgUrl) {
      if (action === "temperature") {
        const inventoryId = Number(body.inventoryId); const temperature = Number(body.temperatureCelsius);
        const storageLocation = String(body.storageLocation ?? "").trim().slice(0, 120);
        if (!Number.isInteger(inventoryId) || !Number.isFinite(temperature) || temperature < -50 || temperature > 80 || !storageLocation) {
          return Response.json({ error: "Inventory, storage location and a valid temperature are required" }, { status: 400 });
        }
        const result = await withPgClient(pgUrl, async (pgDb) => {
          const branchCtx = await resolveVendorBranchContext(pgDb, { vendorId, actorProfileId: profile.id, requestedBranchId });
          return pgDb.transaction(async (tx) => {
            const item = await tx.queryOne<{ id: number; branchId: number | null; coldChainRequired: boolean }>(
              `SELECT i.id, i.branch_id AS "branchId", p.cold_chain_required AS "coldChainRequired"
               FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
               WHERE i.id = $1 AND i.vendor_id = $2
               FOR UPDATE OF i`,
              [inventoryId, vendorId],
            );
            if (!item) return { status: 404 as const };
            if (item.branchId !== null && Number(item.branchId) !== branchCtx.activeBranchId) {
              return { status: 403 as const };
            }
            const withinRange = !item.coldChainRequired || (temperature >= 2 && temperature <= 8);
            const actionText = withinRange ? "No excursion" : "Batch automatically quarantined; pharmacist assessment required";
            await tx.execute(
              `INSERT INTO temperature_logs
                (vendor_id, storage_location, inventory_id, temperature_celsius_x10, within_range, excursion_action, recorded_by_profile_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [vendorId, storageLocation, inventoryId, Math.round(temperature * 10), withinRange, actionText, profile.id],
            );
            await tx.execute(
              `UPDATE pharmacy_inventory
               SET quarantine_status = CASE WHEN $1 THEN quarantine_status ELSE 'temperature_excursion' END,
                   cold_chain_status = CASE WHEN $1 THEN 'within_range' ELSE 'excursion' END,
                   updated_at = NOW()
               WHERE id = $2 AND vendor_id = $3`,
              [withinRange, inventoryId, vendorId],
            );
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "cold_chain.recorded",
              entityType: "inventory",
              entityId: inventoryId,
              after: { temperature, withinRange, actionText, branchId: branchCtx.activeBranchId },
              requestId,
            });
            return { status: 200 as const, body: { recorded: true, withinRange, action: actionText } };
          });
        });
        if (result.status === 404) return Response.json({ error: "Inventory batch not found" }, { status: 404 });
        if (result.status === 403) return Response.json({ error: "This inventory batch belongs to another pharmacy branch" }, { status: 403 });
        return Response.json(result.body, { headers: privateResponseHeaders });
      }
      if (action === "supplier_return") {
        try {
          const result = await withPgClient(pgUrl, async (pgDb) => {
            await releaseExpiredReservations(pgDb);
            const branchCtx = await resolveVendorBranchContext(pgDb, { vendorId, actorProfileId: profile.id, requestedBranchId });
            return completeSupplierReturn({
              db: pgDb,
              vendorId,
              branchId: branchCtx.activeBranchId,
              actorProfileId: profile.id,
              purchaseOrderItemId: Number(body.purchaseOrderItemId),
              quantity: Number(body.quantity),
              freeQuantity: body.freeQuantity !== undefined ? Number(body.freeQuantity) : 0,
              reason: String(body.reason ?? ""),
              idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (request.headers.get("idempotency-key") ?? undefined),
              requestId,
            });
          });
          return Response.json(result, { status: 201, headers: privateResponseHeaders });
        } catch (error) {
          if (error instanceof PurchaseLifecycleError) {
            return Response.json({ error: error.message }, { status: error.status, headers: privateResponseHeaders });
          }
          throw error;
        }
      }
      if (action === "return") {
        try {
          const result = await withPgClient(pgUrl, async (pgDb) => {
            await releaseExpiredReservations(pgDb);
            const branchCtx = await resolveVendorBranchContext(pgDb, { vendorId, actorProfileId: profile.id, requestedBranchId });
            return processVendorSalesReturn({
              db: pgDb,
              vendorId,
              branchId: branchCtx.activeBranchId,
              actorProfileId: profile.id,
              sourceType: body.sourceType,
              sourceId: body.sourceId,
              inventoryId: body.inventoryId,
              quantity: body.quantity,
              condition: body.condition,
              reason: body.reason,
              idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (request.headers.get("idempotency-key") ?? undefined),
              requestId,
            });
          });
          return Response.json(result, { status: result.replayed ? 200 : 201, headers: privateResponseHeaders });
        } catch (error) {
          if (error instanceof SalesReturnError) {
            return Response.json({ error: error.message }, { status: error.status, headers: privateResponseHeaders });
          }
          throw error;
        }
      }
      if (action === "refund_payout") {
        try {
          const result = await withPgClient(pgUrl, async (pgDb) => {
            await releaseExpiredReservations(pgDb);
            return recordOfflineRefundPayout({
              db: pgDb,
              vendorId,
              actorProfileId: profile.id,
              salesReturnId: Number(body.salesReturnId),
              amountPaise: Number(body.amountPaise),
              paymentMode: body.paymentMode,
              referenceNumber: body.referenceNumber,
              payoutDate: body.payoutDate,
              proofDocumentId: body.proofDocumentId,
              notes: body.notes,
              idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (request.headers.get("idempotency-key") ?? ""),
              requestId,
            });
          });
          return Response.json(result, { status: result.replayed ? 200 : 201, headers: privateResponseHeaders });
        } catch (error) {
          if (error instanceof SalesReturnError) {
            return Response.json({ error: error.message }, { status: error.status, headers: privateResponseHeaders });
          }
          throw error;
        }
      }
      return Response.json({ error: "Vendor operation is invalid" }, { status: 400 });
    }

    const db = getD1();
    await releaseExpiredReservations(db);
    const branchCtx = await resolveVendorBranchContext(db, { vendorId, actorProfileId: profile.id, requestedBranchId });
    if (action === "temperature") {
      const inventoryId = Number(body.inventoryId); const temperature = Number(body.temperatureCelsius);
      const storageLocation = String(body.storageLocation ?? "").trim().slice(0, 120);
      if (!Number.isInteger(inventoryId) || !Number.isFinite(temperature) || temperature < -50 || temperature > 80 || !storageLocation) return Response.json({ error: "Inventory, storage location and a valid temperature are required" }, { status: 400 });
      const item = await db.prepare(`SELECT i.id, i.branch_id AS branchId, p.cold_chain_required AS coldChainRequired FROM pharmacy_inventory i JOIN products p ON p.id=i.product_id WHERE i.id=? AND i.vendor_id=?`).bind(inventoryId, vendorId).first<{id:number;branchId:number|null;coldChainRequired:number}>();
      if (!item) return Response.json({ error: "Inventory batch not found" }, { status: 404 });
      if (item.branchId !== null && Number(item.branchId) !== branchCtx.activeBranchId) {
        return Response.json({ error: "This inventory batch belongs to another pharmacy branch" }, { status: 403 });
      }
      const withinRange = !item.coldChainRequired || (temperature >= 2 && temperature <= 8);
      const actionText = withinRange ? "No excursion" : "Batch automatically quarantined; pharmacist assessment required";
      await db.batch([
        db.prepare(`INSERT INTO temperature_logs (vendor_id,storage_location,inventory_id,temperature_celsius_x10,within_range,excursion_action,recorded_by_profile_id) VALUES (?,?,?,?,?,?,?)`).bind(vendorId, storageLocation, inventoryId, Math.round(temperature*10), withinRange ? 1 : 0, actionText, profile.id),
        db.prepare(`UPDATE pharmacy_inventory SET quarantine_status=CASE WHEN ? THEN quarantine_status ELSE 'temperature_excursion' END, cold_chain_status=CASE WHEN ? THEN 'within_range' ELSE 'excursion' END, updated_at=CURRENT_TIMESTAMP WHERE id=? AND vendor_id=?`).bind(withinRange ? 1 : 0, withinRange ? 1 : 0, inventoryId, vendorId),
      ]);
      await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "cold_chain.recorded", entityType: "inventory", entityId: inventoryId, after: { temperature, withinRange, actionText, branchId: branchCtx.activeBranchId }, requestId });
      return Response.json({ recorded: true, withinRange, action: actionText }, { headers: privateResponseHeaders });
    }
    if (action === "return") {
      try {
        const result = await processVendorSalesReturn({
          db,
          vendorId,
          branchId: branchCtx.activeBranchId,
          actorProfileId: profile.id,
          sourceType: body.sourceType,
          sourceId: body.sourceId,
          inventoryId: body.inventoryId,
          quantity: body.quantity,
          condition: body.condition,
          reason: body.reason,
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (request.headers.get("idempotency-key") ?? undefined),
          requestId: request.headers.get("cf-ray") ?? "",
        });
        return Response.json(result, { status: 201, headers: privateResponseHeaders });
      } catch (error) {
        if (error instanceof SalesReturnError) {
          return Response.json({ error: error.message }, { status: error.status });
        }
        throw error;
      }
    }
    if (action === "refund_payout") {
      try {
        const result = await recordOfflineRefundPayout({
          db,
          vendorId,
          actorProfileId: profile.id,
          salesReturnId: Number(body.salesReturnId),
          amountPaise: Number(body.amountPaise),
          paymentMode: body.paymentMode,
          referenceNumber: body.referenceNumber,
          payoutDate: body.payoutDate,
          proofDocumentId: body.proofDocumentId,
          notes: body.notes,
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (request.headers.get("idempotency-key") ?? ""),
          requestId: request.headers.get("cf-ray") ?? "",
        });
        return Response.json(result, { status: result.replayed ? 200 : 201, headers: privateResponseHeaders });
      } catch (error) {
        if (error instanceof SalesReturnError) {
          return Response.json({ error: error.message }, { status: error.status });
        }
        throw error;
      }
    }
    if (action === "supplier_return") {
      try {
        const result = await completeSupplierReturn({
          db,
          vendorId,
          branchId: branchCtx.activeBranchId,
          actorProfileId: profile.id,
          purchaseOrderItemId: Number(body.purchaseOrderItemId),
          quantity: Number(body.quantity),
          freeQuantity: body.freeQuantity !== undefined ? Number(body.freeQuantity) : 0,
          reason: String(body.reason ?? ""),
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (request.headers.get("idempotency-key") ?? undefined),
          requestId: request.headers.get("cf-ray") ?? "",
        });
        return Response.json(result, { status: 201, headers: privateResponseHeaders });
      } catch (error) {
        if (error instanceof PurchaseLifecycleError) return Response.json({ error: error.message }, { status: error.status });
        throw error;
      }
    }
    return Response.json({ error: "Vendor operation is invalid" }, { status: 400 });
  } catch (error) { return errorResponse(error); }
}
