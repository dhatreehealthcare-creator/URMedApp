import type { DbClient, DbTransaction } from "../db/client.ts";
import { istDateString } from "./date-controls.ts";
import { assertNoLegacyDualPosting, resolveVendorAccountingMode } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import { GlDomainError, hasTableColumn } from "./gl-shared.ts";
import { prepareOnlinePaymentCaptureGlStatements } from "./sales-gl.ts";
import { detectStockLedgerCapabilities, insertStockLedgerFromInventoryPg } from "./stock-ledger.ts";

export type InventoryReservationDb = D1Database | DbClient | DbTransaction;

function isPgReservationDb(db: InventoryReservationDb): db is DbClient | DbTransaction {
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

export const INVENTORY_RESERVATION_TTL_MINUTES = 15;

type ReservationStatus = "active" | "committed" | "released" | "expired";
type InventoryStatus = "reserved" | "committed" | "released";

type ReservationOrderState = {
  id: number;
  orderNumber: string;
  vendorId: number;
  customerProfileId: number | null;
  totalPaise: number;
  paymentMethod: string;
  paymentStatus: string;
  paymentId: string;
  orderStatus: string;
  inventoryStatus: InventoryStatus;
  reservationExpiresAt: string | null;
  itemCount: number;
  reservationCount: number;
  activeReservationCount: number;
  validActiveReservationCount: number;
};

type ActiveReservation = {
  id: number;
  inventoryId: number;
  quantity: number;
  status: ReservationStatus;
};

type ReleaseStatus = "released" | "expired";

export class InventoryReservationError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "InventoryReservationError";
    this.status = status;
  }
}

export function reservationExpiresAt(now = new Date()): string {
  return new Date(now.valueOf() + INVENTORY_RESERVATION_TTL_MINUTES * 60_000).toISOString();
}

export async function createOnlineOrderReservationInTransaction(
  tx: DbTransaction,
  input: {
    orderId: number;
    orderItemId: number;
    inventoryId: number;
    expiresAt: string;
    trackPaidFree?: boolean;
  },
): Promise<{ id: number }> {
  const row = input.trackPaidFree
    ? await tx.queryOne<{ id: number }>(
        `
          INSERT INTO inventory_reservations (
            order_id, order_item_id, vendor_id, inventory_id,
            quantity, paid_quantity, free_quantity, status, expires_at
          )
          SELECT o.id, item.id, o.vendor_id, item.inventory_id,
                 item.quantity, item.paid_quantity, item.free_quantity, 'active', $1::timestamptz
          FROM orders o
          JOIN order_items item ON item.order_id = o.id
          WHERE o.id = $2 AND item.id = $3 AND item.inventory_id = $4
          RETURNING id
        `,
        [input.expiresAt, input.orderId, input.orderItemId, input.inventoryId],
      )
    : await tx.queryOne<{ id: number }>(
        `
          INSERT INTO inventory_reservations (
            order_id, order_item_id, vendor_id, inventory_id,
            quantity, status, expires_at
          )
          SELECT o.id, item.id, o.vendor_id, item.inventory_id,
                 item.quantity, 'active', $1::timestamptz
          FROM orders o
          JOIN order_items item ON item.order_id = o.id
          WHERE o.id = $2 AND item.id = $3 AND item.inventory_id = $4
          RETURNING id
        `,
        [input.expiresAt, input.orderId, input.orderItemId, input.inventoryId],
      );
  if (!row || !Number.isSafeInteger(row.id) || row.id < 1) {
    throw new InventoryReservationError("Stock reservation could not be created for this order item");
  }
  return row;
}

export function prepareOnlineOrderReservation(db: D1Database, input: {
  orderNumber: string;
  inventoryId: number;
  expiresAt: string;
  trackPaidFree?: boolean;
}) {
  if (input.trackPaidFree) {
    return db.prepare(`INSERT INTO inventory_reservations
      (order_id,order_item_id,vendor_id,inventory_id,quantity,paid_quantity,free_quantity,status,expires_at)
      SELECT o.id,item.id,o.vendor_id,item.inventory_id,item.quantity,item.paid_quantity,item.free_quantity,'active',?
      FROM orders o JOIN order_items item ON item.order_id=o.id
      WHERE o.order_number=? AND item.inventory_id=?`)
      .bind(input.expiresAt, input.orderNumber, input.inventoryId);
  }
  return db.prepare(`INSERT INTO inventory_reservations
    (order_id,order_item_id,vendor_id,inventory_id,quantity,status,expires_at)
    SELECT o.id,item.id,o.vendor_id,item.inventory_id,item.quantity,'active',?
    FROM orders o JOIN order_items item ON item.order_id=o.id
    WHERE o.order_number=? AND item.inventory_id=?`)
    .bind(input.expiresAt, input.orderNumber, input.inventoryId);
}

export function prepareOrderReservationReleaseStatements(db: D1Database, input: {
  orderId: number;
  status: ReleaseStatus;
  reason: string;
}) {
  const reason = input.reason.trim().slice(0, 200) || (input.status === "expired" ? "Reservation expired" : "Reservation released");
  return [
    db.prepare(`UPDATE inventory_reservations SET status=?,released_at=COALESCE(released_at,CURRENT_TIMESTAMP),
      status_reason=CASE WHEN status_reason='' THEN ? ELSE status_reason END,updated_at=CURRENT_TIMESTAMP
      WHERE order_id=? AND status='active'
        AND (?<>'expired' OR datetime(expires_at)<=datetime('now'))
        AND EXISTS (SELECT 1 FROM orders current_order WHERE current_order.id=inventory_reservations.order_id
          AND current_order.inventory_status='reserved' AND current_order.payment_status<>'paid')`)
      .bind(input.status, reason, input.orderId, input.status),
    db.prepare(`UPDATE orders SET inventory_status='released',updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND inventory_status='reserved' AND payment_status<>'paid'
        AND NOT EXISTS (SELECT 1 FROM inventory_reservations reservation
          WHERE reservation.order_id=orders.id AND reservation.status='active')`)
      .bind(input.orderId),
  ];
}

async function releasePgOrderReservationsInTx(
  tx: DbTransaction,
  input: { orderId: number; status: ReleaseStatus; reason: string; actorProfileId?: number | null },
) {
  const reason =
    input.reason.trim().slice(0, 200)
    || (input.status === "expired" ? "Reservation expired" : "Reservation released");

  // Tier A canonical lock order: orders FOR UPDATE -> pharmacy_inventory (ORDER BY id FOR UPDATE) -> inventory_reservations
  const ledgerCaps = await detectStockLedgerCapabilities(tx);
  const lockedOrder = await tx.queryOne<{ id: number; customerProfileId: number | null }>(
    `
      SELECT id, customer_profile_id AS "customerProfileId" FROM orders
      WHERE id = $1 AND inventory_status = 'reserved' AND payment_status <> 'paid'
      FOR UPDATE
    `,
    [input.orderId],
  );
  if (!lockedOrder) {
    return { releasedReservations: 0, orderReleased: false };
  }

  await tx.query(
    `
      SELECT id FROM pharmacy_inventory
      WHERE id IN (
        SELECT inventory_id FROM inventory_reservations
        WHERE order_id = $1 AND status = 'active'
      )
      ORDER BY id
      FOR UPDATE
    `,
    [input.orderId],
  );

  const impactedRows = ledgerCaps.hasGroup2Snapshots
    ? (
        await tx.query<{ vendorId: number; inventoryId: number; qty: number }>(
          `
            SELECT vendor_id AS "vendorId", inventory_id AS "inventoryId", COALESCE(SUM(quantity), 0)::bigint AS qty
            FROM inventory_reservations
            WHERE order_id = $2 AND status = 'active'
              AND ($1 <> 'expired' OR expires_at <= NOW())
            GROUP BY vendor_id, inventory_id
            ORDER BY inventory_id
          `,
          [input.status, input.orderId],
        )
      ).rows
    : [];

  const resUpdated = await tx.execute(
    `
      UPDATE inventory_reservations
      SET status = $1,
          released_at = COALESCE(released_at, CURRENT_TIMESTAMP),
          status_reason = CASE WHEN status_reason = '' THEN $2 ELSE status_reason END,
          updated_at = CURRENT_TIMESTAMP
      WHERE order_id = $3 AND status = 'active'
        AND ($1 <> 'expired' OR expires_at <= NOW())
        AND EXISTS (
          SELECT 1 FROM orders current_order
          WHERE current_order.id = inventory_reservations.order_id
            AND current_order.inventory_status = 'reserved'
            AND current_order.payment_status <> 'paid'
        )
    `,
    [input.status, reason, input.orderId],
  );

  if (ledgerCaps.hasGroup2Snapshots && resUpdated.rowCount > 0 && impactedRows.length > 0) {
    const movementType = input.status === "expired" ? "order_expire" : "order_release";
    for (const row of impactedRows) {
      await insertStockLedgerFromInventoryPg(tx, {
        vendorId: Number(row.vendorId),
        inventoryId: Number(row.inventoryId),
        movementType,
        physicalDelta: 0,
        reservedDelta: -Number(row.qty),
        referenceType: "order",
        referenceId: input.orderId,
        reason,
        actorProfileId: input.actorProfileId ?? lockedOrder.customerProfileId ?? null,
        dedupeByMovementAndRef: true,
      });
    }
  }

  const orderUpdated = await tx.execute(
    `
      UPDATE orders
      SET inventory_status = 'released', updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND inventory_status = 'reserved' AND payment_status <> 'paid'
        AND NOT EXISTS (
          SELECT 1 FROM inventory_reservations reservation
          WHERE reservation.order_id = orders.id AND reservation.status = 'active'
        )
    `,
    [input.orderId],
  );

  return {
    releasedReservations: resUpdated.rowCount,
    orderReleased: orderUpdated.rowCount > 0,
  };
}

export async function releaseOrderReservations(input: {
  db: InventoryReservationDb;
  orderId: number;
  status?: ReleaseStatus;
  reason: string;
  actorProfileId?: number | null;
}) {
  if (isPgReservationDb(input.db)) {
    return runInOptionalPgTransaction(input.db, (tx) =>
      releasePgOrderReservationsInTx(tx, {
        orderId: input.orderId,
        status: input.status ?? "released",
        reason: input.reason,
        actorProfileId: input.actorProfileId,
      }),
    );
  }

  const d1 = input.db as D1Database;
  const status = input.status ?? "released";
  const reason = input.reason.trim().slice(0, 200) || (status === "expired" ? "Reservation expired" : "Reservation released");
  const ledgerCaps = await detectStockLedgerCapabilities(d1);
  const impactedRows = ledgerCaps.hasGroup2Snapshots
    ? (
        await d1
          .prepare(
            `SELECT r.vendor_id AS vendorId, r.inventory_id AS inventoryId, SUM(r.quantity) AS qty, o.customer_profile_id AS customerProfileId
             FROM inventory_reservations r
             JOIN orders o ON o.id = r.order_id
             WHERE r.order_id = ? AND r.status = 'active'
               AND (? <> 'expired' OR datetime(r.expires_at) <= datetime('now'))
               AND o.inventory_status = 'reserved' AND o.payment_status <> 'paid'
             GROUP BY r.vendor_id, r.inventory_id, o.customer_profile_id
             ORDER BY r.inventory_id`,
          )
          .bind(input.orderId, status)
          .all<{ vendorId: number; inventoryId: number; qty: number; customerProfileId: number | null }>()
      ).results
    : [];

  const statements = prepareOrderReservationReleaseStatements(d1, {
    orderId: input.orderId,
    status,
    reason,
  });
  if (ledgerCaps.hasGroup2Snapshots && impactedRows.length > 0) {
    const movementType = status === "expired" ? "order_expire" : "order_release";
    for (const row of impactedRows) {
      statements.push(
        d1
          .prepare(
            `INSERT INTO stock_ledger (
               vendor_id, branch_id, inventory_id, product_id, movement_type,
               quantity_before, quantity_delta, balance_after,
               physical_before, physical_after, reserved_before, reserved_after,
               available_before, available_after, batch_number,
               reference_type, reference_id, reason, actor_profile_id
             )
             SELECT i.vendor_id, i.branch_id, i.id, i.product_id, ?,
               i.quantity, 0, i.quantity,
               i.quantity, i.quantity,
               i.reserved_quantity + ?, i.reserved_quantity,
               i.quantity - (i.reserved_quantity + ?), i.quantity - i.reserved_quantity,
               i.batch_number, 'order', ?, ?, ?
             FROM pharmacy_inventory i
             WHERE i.id = ? AND i.vendor_id = ?
               AND EXISTS (SELECT 1 FROM inventory_reservations ir WHERE ir.order_id = ? AND ir.inventory_id = i.id AND ir.status = ?)
               AND NOT EXISTS (
                 SELECT 1 FROM stock_ledger existing
                 WHERE existing.movement_type = ? AND existing.reference_type = 'order'
                   AND existing.reference_id = ? AND existing.inventory_id = i.id
               )`,
          )
          .bind(
            movementType,
            row.qty,
            row.qty,
            input.orderId,
            reason,
            input.actorProfileId ?? row.customerProfileId ?? null,
            row.inventoryId,
            row.vendorId,
            input.orderId,
            status,
            movementType,
            input.orderId,
          ),
      );
    }
  }
  const results = await d1.batch(statements);
  return {
    releasedReservations: Number(results[0]?.meta.changes ?? 0),
    orderReleased: Boolean(results[1]?.meta.changes),
  };
}

export async function releaseExpiredReservations(db: InventoryReservationDb, limit = 100) {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 100);
  if (isPgReservationDb(db)) {
    return runInOptionalPgTransaction(db, async (tx) => {
      // Tier A canonical lock order: claim expired orders with FOR UPDATE SKIP LOCKED first
      const expired = await tx.query<{ orderId: number }>(
        `
          SELECT current_order.id AS "orderId"
          FROM orders current_order
          WHERE current_order.inventory_status = 'reserved'
            AND current_order.payment_status <> 'paid'
            AND EXISTS (
              SELECT 1 FROM inventory_reservations reservation
              WHERE reservation.order_id = current_order.id
                AND reservation.status = 'active'
                AND reservation.expires_at <= NOW()
            )
          ORDER BY current_order.id
          LIMIT $1
          FOR UPDATE OF current_order SKIP LOCKED
        `,
        [safeLimit],
      );
      if (!expired.rows.length) {
        return { ordersReleased: 0, reservationsReleased: 0 };
      }

      const orderIds = expired.rows.map(({ orderId }) => orderId);
      const ledgerCaps = await detectStockLedgerCapabilities(tx);

      // Lock impacted pharmacy_inventory rows in ascending id order before AFTER UPDATE trigger runs
      await tx.query(
        `
          SELECT id FROM pharmacy_inventory
          WHERE id IN (
            SELECT inventory_id FROM inventory_reservations
            WHERE order_id = ANY($1::bigint[]) AND status = 'active' AND expires_at <= NOW()
          )
          ORDER BY id
          FOR UPDATE
        `,
        [orderIds],
      );

      const impactedRows = ledgerCaps.hasGroup2Snapshots
        ? (
            await tx.query<{ orderId: number; vendorId: number; inventoryId: number; qty: number; customerProfileId: number | null }>(
              `
                SELECT r.order_id AS "orderId", r.vendor_id AS "vendorId", r.inventory_id AS "inventoryId",
                  COALESCE(SUM(r.quantity), 0)::bigint AS qty, MAX(o.customer_profile_id) AS "customerProfileId"
                FROM inventory_reservations r
                JOIN orders o ON o.id = r.order_id
                WHERE r.order_id = ANY($1::bigint[]) AND r.status = 'active' AND r.expires_at <= NOW()
                GROUP BY r.order_id, r.vendor_id, r.inventory_id
                ORDER BY r.order_id, r.inventory_id
              `,
              [orderIds],
            )
          ).rows
        : [];

      const resUpdated = await tx.execute(
        `
          UPDATE inventory_reservations
          SET status = 'expired',
              released_at = COALESCE(released_at, CURRENT_TIMESTAMP),
              status_reason = CASE WHEN status_reason = '' THEN 'Reservation expired before payment' ELSE status_reason END,
              updated_at = CURRENT_TIMESTAMP
          WHERE order_id = ANY($1::bigint[]) AND status = 'active'
            AND expires_at <= NOW()
            AND EXISTS (
              SELECT 1 FROM orders current_order
              WHERE current_order.id = inventory_reservations.order_id
                AND current_order.inventory_status = 'reserved'
                AND current_order.payment_status <> 'paid'
            )
        `,
        [orderIds],
      );

      if (ledgerCaps.hasGroup2Snapshots && resUpdated.rowCount > 0 && impactedRows.length > 0) {
        for (const row of impactedRows) {
          await insertStockLedgerFromInventoryPg(tx, {
            vendorId: Number(row.vendorId),
            inventoryId: Number(row.inventoryId),
            movementType: "order_expire",
            physicalDelta: 0,
            reservedDelta: -Number(row.qty),
            referenceType: "order",
            referenceId: Number(row.orderId),
            reason: "Reservation expired before payment",
            actorProfileId: row.customerProfileId ?? null,
            dedupeByMovementAndRef: true,
          });
        }
      }

      const ordersUpdated = await tx.execute(
        `
          UPDATE orders
          SET inventory_status = 'released', updated_at = CURRENT_TIMESTAMP
          WHERE id = ANY($1::bigint[]) AND inventory_status = 'reserved' AND payment_status <> 'paid'
            AND NOT EXISTS (
              SELECT 1 FROM inventory_reservations reservation
              WHERE reservation.order_id = orders.id AND reservation.status = 'active'
            )
        `,
        [orderIds],
      );

      return {
        ordersReleased: ordersUpdated.rowCount,
        reservationsReleased: resUpdated.rowCount,
      };
    });
  }

  const d1 = db as D1Database;
  const expired = await d1.prepare(`SELECT DISTINCT reservation.order_id AS orderId
    FROM inventory_reservations reservation JOIN orders current_order ON current_order.id=reservation.order_id
    WHERE reservation.status='active' AND reservation.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND current_order.inventory_status='reserved' AND current_order.payment_status<>'paid'
    ORDER BY reservation.order_id LIMIT ?`).bind(safeLimit).all<{orderId:number}>();
  if (!expired.results.length) return { ordersReleased: 0, reservationsReleased: 0 };

  const orderIds = expired.results.map(({ orderId }) => orderId);
  const placeholders = orderIds.map(() => "?").join(",");
  const ledgerCaps = await detectStockLedgerCapabilities(d1);
  const impactedRows = ledgerCaps.hasGroup2Snapshots
    ? (
        await d1
          .prepare(
            `SELECT r.order_id AS orderId, r.vendor_id AS vendorId, r.inventory_id AS inventoryId,
               SUM(r.quantity) AS qty, MAX(o.customer_profile_id) AS customerProfileId
             FROM inventory_reservations r
             JOIN orders o ON o.id = r.order_id
             WHERE r.order_id IN (${placeholders}) AND r.status = 'active'
               AND datetime(r.expires_at) <= datetime('now')
               AND o.inventory_status = 'reserved' AND o.payment_status <> 'paid'
             GROUP BY r.order_id, r.vendor_id, r.inventory_id
             ORDER BY r.order_id, r.inventory_id`,
          )
          .bind(...orderIds)
          .all<{ orderId: number; vendorId: number; inventoryId: number; qty: number; customerProfileId: number | null }>()
      ).results
    : [];

  const batchStmts: D1PreparedStatement[] = [
    d1.prepare(`UPDATE inventory_reservations SET status='expired',released_at=COALESCE(released_at,CURRENT_TIMESTAMP),
      status_reason=CASE WHEN status_reason='' THEN 'Reservation expired before payment' ELSE status_reason END,
      updated_at=CURRENT_TIMESTAMP WHERE order_id IN (${placeholders}) AND status='active'
        AND expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND EXISTS (SELECT 1 FROM orders current_order WHERE current_order.id=inventory_reservations.order_id
          AND current_order.inventory_status='reserved' AND current_order.payment_status<>'paid')`).bind(...orderIds),
    d1.prepare(`UPDATE orders SET inventory_status='released',updated_at=CURRENT_TIMESTAMP
      WHERE id IN (${placeholders}) AND inventory_status='reserved' AND payment_status<>'paid'
        AND NOT EXISTS (SELECT 1 FROM inventory_reservations reservation
          WHERE reservation.order_id=orders.id AND reservation.status='active')`).bind(...orderIds),
  ];
  if (ledgerCaps.hasGroup2Snapshots && impactedRows.length > 0) {
    for (const row of impactedRows) {
      batchStmts.push(
        d1
          .prepare(
            `INSERT INTO stock_ledger (
               vendor_id, branch_id, inventory_id, product_id, movement_type,
               quantity_before, quantity_delta, balance_after,
               physical_before, physical_after, reserved_before, reserved_after,
               available_before, available_after, batch_number,
               reference_type, reference_id, reason, actor_profile_id
             )
             SELECT i.vendor_id, i.branch_id, i.id, i.product_id, 'order_expire',
               i.quantity, 0, i.quantity,
               i.quantity, i.quantity,
               i.reserved_quantity + ?, i.reserved_quantity,
               i.quantity - (i.reserved_quantity + ?), i.quantity - i.reserved_quantity,
               i.batch_number, 'order', ?, 'Reservation expired before payment', ?
             FROM pharmacy_inventory i
             WHERE i.id = ? AND i.vendor_id = ?
               AND EXISTS (SELECT 1 FROM inventory_reservations ir WHERE ir.order_id = ? AND ir.inventory_id = i.id AND ir.status = 'expired')
               AND NOT EXISTS (
                 SELECT 1 FROM stock_ledger existing
                 WHERE existing.movement_type = 'order_expire' AND existing.reference_type = 'order'
                   AND existing.reference_id = ? AND existing.inventory_id = i.id
               )`,
          )
          .bind(
            row.qty,
            row.qty,
            row.orderId,
            row.customerProfileId ?? null,
            row.inventoryId,
            row.vendorId,
            row.orderId,
            row.orderId,
          ),
      );
    }
  }
  const results = await d1.batch(batchStmts);
  return {
    ordersReleased: Number(results[1]?.meta.changes ?? 0),
    reservationsReleased: Number(results[0]?.meta.changes ?? 0),
  };
}

async function loadReservationOrder(db: InventoryReservationDb, orderId: number, forUpdate = false): Promise<ReservationOrderState | null> {
  if (isPgReservationDb(db)) {
    const row = await db.queryOne<ReservationOrderState>(
      `
        SELECT o.id, o.order_number AS "orderNumber", o.vendor_id AS "vendorId",
          o.customer_profile_id AS "customerProfileId", o.total_paise AS "totalPaise",
          o.payment_method AS "paymentMethod", o.payment_status AS "paymentStatus",
          o.razorpay_payment_id AS "paymentId", o.order_status AS "orderStatus",
          o.inventory_status AS "inventoryStatus", o.reservation_expires_at AS "reservationExpiresAt",
          (SELECT COUNT(*)::bigint FROM order_items item WHERE item.order_id = o.id) AS "itemCount",
          (SELECT COUNT(*)::bigint FROM inventory_reservations reservation WHERE reservation.order_id = o.id) AS "reservationCount",
          (SELECT COUNT(*)::bigint FROM inventory_reservations reservation
            WHERE reservation.order_id = o.id AND reservation.status = 'active') AS "activeReservationCount",
          (SELECT COUNT(*)::bigint FROM inventory_reservations reservation
            WHERE reservation.order_id = o.id AND reservation.status = 'active'
              AND reservation.expires_at > NOW()) AS "validActiveReservationCount"
        FROM orders o
        WHERE o.id = $1
        LIMIT 1
        ${forUpdate ? "FOR UPDATE OF o" : ""}
      `,
      [orderId],
    );
    if (!row) return null;
    return {
      ...row,
      itemCount: Number(row.itemCount),
      reservationCount: Number(row.reservationCount),
      activeReservationCount: Number(row.activeReservationCount),
      validActiveReservationCount: Number(row.validActiveReservationCount),
    };
  }

  const d1 = db as D1Database;
  const hasCustomerProfile = await hasTableColumn(d1, "orders", "customer_profile_id");
  return d1.prepare(`SELECT o.id,o.order_number AS orderNumber,o.vendor_id AS vendorId,
    ${hasCustomerProfile ? "o.customer_profile_id" : "NULL"} AS customerProfileId,o.total_paise AS totalPaise,
    o.payment_method AS paymentMethod,o.payment_status AS paymentStatus,
    o.razorpay_payment_id AS paymentId,o.order_status AS orderStatus,
    o.inventory_status AS inventoryStatus,o.reservation_expires_at AS reservationExpiresAt,
    (SELECT COUNT(*) FROM order_items item WHERE item.order_id=o.id) AS itemCount,
    (SELECT COUNT(*) FROM inventory_reservations reservation WHERE reservation.order_id=o.id) AS reservationCount,
    (SELECT COUNT(*) FROM inventory_reservations reservation WHERE reservation.order_id=o.id AND reservation.status='active') AS activeReservationCount,
    (SELECT COUNT(*) FROM inventory_reservations reservation WHERE reservation.order_id=o.id AND reservation.status='active'
      AND datetime(reservation.expires_at)>datetime('now')) AS validActiveReservationCount
    FROM orders o WHERE o.id=? LIMIT 1`).bind(orderId).first<ReservationOrderState>();
}

export async function ensureOnlineReservationPayable(db: InventoryReservationDb, orderId: number) {
  const order = await loadReservationOrder(db, orderId);
  if (!order) throw new InventoryReservationError("Order not found", 404);
  if (order.paymentMethod !== "online") throw new InventoryReservationError("This is a cash-on-delivery order");
  if (order.orderStatus === "cancelled" || order.inventoryStatus === "released") {
    throw new InventoryReservationError("A cancelled or released order cannot be paid");
  }
  if (order.paymentStatus === "paid") return order;

  // Existing orders were already physically committed before reservation support was introduced.
  if (order.inventoryStatus === "committed" && order.reservationCount === 0) return order;
  if (order.inventoryStatus !== "reserved" || order.itemCount < 1 || order.reservationCount !== order.itemCount) {
    throw new InventoryReservationError("The order does not have a complete stock reservation");
  }
  if (order.activeReservationCount !== order.itemCount || order.validActiveReservationCount !== order.itemCount) {
    await releaseOrderReservations({ db, orderId, status: "expired", reason: "Reservation expired before payment" });
    throw new InventoryReservationError("The stock reservation has expired. Refresh the cart and place a new order.");
  }
  return order;
}

export async function captureOnlineOrderPayment(input: {
  db: InventoryReservationDb;
  orderId: number;
  paymentId: string;
  actorProfileId?: number | null;
  note: string;
}) {
  const { orderId, paymentId, actorProfileId = null } = input;
  const reason = input.note.trim().slice(0, 200) || "Online payment confirmed";

  if (isPgReservationDb(input.db)) {
    const pgDb = input.db;
    const isAlreadyInTx = "isTransaction" in pgDb && pgDb.isTransaction === true;
    if (!isAlreadyInTx) {
      await ensureOnlineReservationPayable(pgDb, orderId);
    }

    try {
      return await runInOptionalPgTransaction(pgDb, async (tx) => {
        // Tier A canonical lock: lock orders FOR UPDATE before pharmacy_inventory / inventory_reservations
        const order = await loadReservationOrder(tx, orderId, true);
        if (!order) throw new InventoryReservationError("Order not found", 404);
        if (order.paymentMethod !== "online") throw new InventoryReservationError("This is a cash-on-delivery order");
        if (order.orderStatus === "cancelled" || order.inventoryStatus === "released") {
          throw new InventoryReservationError("A cancelled or released order cannot be paid");
        }
        if (order.paymentStatus === "paid") {
          if (order.paymentId && order.paymentId !== paymentId) {
            throw new InventoryReservationError("A different payment is already recorded for this order");
          }
          return { committed: false, duplicate: true };
        }

        const isLegacyCommittedOrder = order.inventoryStatus === "committed" && order.reservationCount === 0;
        if (!isLegacyCommittedOrder) {
          if (order.inventoryStatus !== "reserved" || order.itemCount < 1 || order.reservationCount !== order.itemCount) {
            throw new InventoryReservationError("The order does not have a complete stock reservation");
          }
          if (order.activeReservationCount !== order.itemCount || order.validActiveReservationCount !== order.itemCount) {
            throw new InventoryReservationError("The stock reservation has expired. Refresh the cart and place a new order.");
          }
        }

        const reservations = order.inventoryStatus === "reserved"
          ? (
              await tx.query(
                `SELECT id FROM pharmacy_inventory
                 WHERE id IN (
                   SELECT inventory_id FROM inventory_reservations WHERE order_id = $1 AND status = 'active'
                 )
                 ORDER BY id
                 FOR UPDATE`,
                [orderId],
              ),
              (
                await tx.query<ActiveReservation>(
                  `
                    SELECT id, inventory_id AS "inventoryId", quantity, status
                    FROM inventory_reservations
                    WHERE order_id = $1 AND status = 'active'
                    ORDER BY id
                    FOR UPDATE
                  `,
                  [orderId],
                )
              ).rows
            )
          : [];

        const pgLedgerCaps = await detectStockLedgerCapabilities(tx);
        for (const reservation of reservations) {
          const committedRow = await tx.queryOne<{ id: number }>(
            `
              UPDATE inventory_reservations
              SET status = 'committed',
                  committed_at = CURRENT_TIMESTAMP,
                  committed_by_profile_id = $1,
                  status_reason = $2,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $3 AND status = 'active' AND expires_at > NOW()
              RETURNING id
            `,
            [actorProfileId, reason, reservation.id],
          );
          if (!committedRow) {
            throw new InventoryReservationError("The stock reservation expired or changed before payment confirmation.");
          }
          // fn_inventory_reservation_after_commit has already deducted quantity/free_quantity/reserved_quantity
          if (pgLedgerCaps.hasGroup2Snapshots) {
            await insertStockLedgerFromInventoryPg(tx, {
              vendorId: order.vendorId,
              inventoryId: reservation.inventoryId,
              movementType: "online_sale",
              physicalDelta: -reservation.quantity,
              reservedDelta: -reservation.quantity,
              referenceType: "order",
              referenceId: orderId,
              reason,
              actorProfileId,
              dedupeByMovementAndRef: true,
            });
          } else {
            await tx.execute(
              `
                INSERT INTO stock_ledger (
                  vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
                  batch_number, reference_type, reference_id, reason, actor_profile_id
                )
                SELECT reservation.vendor_id, inventory.branch_id, reservation.inventory_id, 'online_sale',
                       inventory.quantity + reservation.quantity, -reservation.quantity, inventory.quantity,
                       inventory.batch_number, 'order', reservation.order_id, $1, $2
                FROM inventory_reservations reservation
                JOIN pharmacy_inventory inventory ON inventory.id = reservation.inventory_id
                WHERE reservation.id = $3 AND reservation.status = 'committed'
                  AND NOT EXISTS (
                    SELECT 1 FROM stock_ledger existing
                    WHERE existing.movement_type = 'online_sale'
                      AND existing.reference_type = 'order'
                      AND existing.reference_id = reservation.order_id
                      AND existing.inventory_id = reservation.inventory_id
                  )
              `,
              [reason, actorProfileId, reservation.id],
            );
          }
        }

        const entryDate = istDateString();
        let accountingMode;
        try {
          accountingMode = await resolveVendorAccountingMode(tx, order.vendorId, entryDate);
        } catch (error) {
          if (error instanceof GlDomainError) {
            throw new InventoryReservationError(error.message, error.status);
          }
          throw error;
        }
        if (accountingMode.mode === "gl") {
          throw new InventoryReservationError("PostgreSQL GL posting for online payment capture is deferred while gl_enabled=0", 409);
        }
        assertNoLegacyDualPosting(accountingMode.mode, "legacy", "online payment capture");

        const orderUpdated = await tx.queryOne<{ id: number }>(
          `
            UPDATE orders
            SET payment_status = 'paid',
                inventory_status = 'committed',
                captured_at = COALESCE(captured_at, CURRENT_TIMESTAMP),
                order_status = CASE WHEN order_status = 'awaiting_payment' THEN 'placed' ELSE order_status END,
                delivery_status = CASE WHEN order_status = 'awaiting_payment' THEN 'awaiting_confirmation' ELSE delivery_status END,
                razorpay_payment_id = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2 AND payment_status <> 'paid' AND order_status <> 'cancelled'
            RETURNING id
          `,
          [paymentId, orderId],
        );
        if (!orderUpdated) {
          const current = await loadReservationOrder(tx, orderId);
          if (current?.paymentStatus === "paid" && (!current.paymentId || current.paymentId === paymentId)) {
            return { committed: false, duplicate: true };
          }
          throw new InventoryReservationError("Payment could not commit the stock reservation. Refresh and retry.");
        }

        await tx.execute(
          `
            INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
            SELECT $1, 'payment_confirmed', $2, $3
            WHERE NOT EXISTS (
              SELECT 1 FROM delivery_events WHERE order_id = $1 AND status = 'payment_confirmed'
            )
          `,
          [orderId, actorProfileId, reason],
        );

        await tx.execute(
          `
            INSERT INTO ledger_entries (
              vendor_id, account_code, entry_date, description,
              debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
            )
            SELECT o.vendor_id, 'RAZORPAY_CLEARING', $1::date,
                   'Online payment captured for order ' || o.order_number,
                   o.total_paise, 0, 'online_payment_capture', o.id, $2
            FROM orders o
            WHERE o.id = $3 AND o.payment_method = 'online' AND o.payment_status = 'paid'
              AND NOT EXISTS (
                SELECT 1 FROM ledger_entries entry
                WHERE entry.reference_type = 'online_payment_capture'
                  AND entry.reference_id = o.id
                  AND entry.account_code = 'RAZORPAY_CLEARING'
              )
          `,
          [entryDate, actorProfileId, orderId],
        );

        await tx.execute(
          `
            INSERT INTO ledger_entries (
              vendor_id, account_code, entry_date, description,
              debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
            )
            SELECT o.vendor_id, 'CUSTOMER_ADVANCES', $1::date,
                   'Customer advance liability for order ' || o.order_number,
                   0, o.total_paise, 'online_payment_capture', o.id, $2
            FROM orders o
            WHERE o.id = $3 AND o.payment_method = 'online' AND o.payment_status = 'paid'
              AND NOT EXISTS (
                SELECT 1 FROM ledger_entries entry
                WHERE entry.reference_type = 'online_payment_capture'
                  AND entry.reference_id = o.id
                  AND entry.account_code = 'CUSTOMER_ADVANCES'
              )
          `,
          [entryDate, actorProfileId, orderId],
        );

        return { committed: reservations.length > 0, duplicate: false };
      });
    } catch (error) {
      if (error instanceof InventoryReservationError) throw error;
      if (/reservation_(expired|expired_or_stock_unavailable|stock_unavailable|commit_incomplete|invalid_transition)/i.test(error instanceof Error ? error.message : "")) {
        throw new InventoryReservationError("The stock reservation expired or changed before payment confirmation.");
      }
      try {
        mapPostingDbError(error);
      } catch (mapped) {
        if (mapped instanceof GlDomainError) {
          throw new InventoryReservationError(mapped.message, mapped.status);
        }
        throw mapped;
      }
    }
  }

  const db = input.db as D1Database;
  const order = await ensureOnlineReservationPayable(db, orderId);
  if (order.paymentStatus === "paid") {
    if (order.paymentId && order.paymentId !== paymentId) {
      throw new InventoryReservationError("A different payment is already recorded for this order");
    }
    return { committed: false, duplicate: true };
  }

  const reservations = order.inventoryStatus === "reserved"
    ? (await db.prepare(`SELECT id,inventory_id AS inventoryId,quantity,status FROM inventory_reservations
        WHERE order_id=? AND status='active' ORDER BY id`).bind(orderId).all<ActiveReservation>()).results
    : [];
  const [hasReservationFreeSplit, ledgerCaps] = await Promise.all([
    hasTableColumn(db, "inventory_reservations", "free_quantity"),
    detectStockLedgerCapabilities(db),
  ]);
  const hasLedgerBranch = ledgerCaps.hasBranchColumns;
  const statements: D1PreparedStatement[] = [];
  for (const reservation of reservations) {
    statements.push(
      db.prepare(`UPDATE inventory_reservations SET status='committed',committed_at=CURRENT_TIMESTAMP,
        committed_by_profile_id=?,status_reason=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='active' AND datetime(expires_at)>datetime('now')`)
        .bind(actorProfileId, reason, reservation.id),
      ...(hasReservationFreeSplit
        ? []
        : [
            db.prepare(`UPDATE pharmacy_inventory
              SET free_quantity = MAX(0, free_quantity - MAX(0, ? - MAX((quantity + ?) - free_quantity, 0))),
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = ? AND free_quantity > 0
                AND EXISTS (SELECT 1 FROM inventory_reservations WHERE id = ? AND status = 'committed')`)
              .bind(reservation.quantity, reservation.quantity, reservation.inventoryId, reservation.id),
          ]),
      ledgerCaps.hasGroup2Snapshots
        ? db.prepare(`INSERT INTO stock_ledger (vendor_id,branch_id,inventory_id,product_id,movement_type,
            quantity_before,quantity_delta,balance_after,
            physical_before,physical_after,reserved_before,reserved_after,available_before,available_after,
            batch_number,reference_type,reference_id,reason,actor_profile_id)
            SELECT reservation.vendor_id,inventory.branch_id,reservation.inventory_id,inventory.product_id,'online_sale',
              inventory.quantity+reservation.quantity,-reservation.quantity,inventory.quantity,
              inventory.quantity+reservation.quantity,inventory.quantity,
              inventory.reserved_quantity+reservation.quantity,inventory.reserved_quantity,
              inventory.quantity-inventory.reserved_quantity,inventory.quantity-inventory.reserved_quantity,
              inventory.batch_number,'order',reservation.order_id,?,?
            FROM inventory_reservations reservation JOIN pharmacy_inventory inventory ON inventory.id=reservation.inventory_id
            WHERE reservation.id=? AND reservation.status='committed'
              AND NOT EXISTS (SELECT 1 FROM stock_ledger existing WHERE existing.movement_type='online_sale'
                AND existing.reference_type='order' AND existing.reference_id=reservation.order_id
                AND existing.inventory_id=reservation.inventory_id)`)
            .bind(reason, actorProfileId, reservation.id)
        : hasLedgerBranch
        ? db.prepare(`INSERT INTO stock_ledger (vendor_id,branch_id,inventory_id,movement_type,quantity_before,quantity_delta,balance_after,
          batch_number,reference_type,reference_id,reason,actor_profile_id)
          SELECT reservation.vendor_id,inventory.branch_id,reservation.inventory_id,'online_sale',inventory.quantity+reservation.quantity,-reservation.quantity,inventory.quantity,
            inventory.batch_number,'order',reservation.order_id,?,?
          FROM inventory_reservations reservation JOIN pharmacy_inventory inventory ON inventory.id=reservation.inventory_id
          WHERE reservation.id=? AND reservation.status='committed'
            AND NOT EXISTS (SELECT 1 FROM stock_ledger existing WHERE existing.movement_type='online_sale'
              AND existing.reference_type='order' AND existing.reference_id=reservation.order_id
              AND existing.inventory_id=reservation.inventory_id)`)
          .bind(reason, actorProfileId, reservation.id)
        : db.prepare(`INSERT INTO stock_ledger (vendor_id,inventory_id,movement_type,quantity_delta,balance_after,
          reference_type,reference_id,reason,actor_profile_id)
          SELECT reservation.vendor_id,reservation.inventory_id,'online_sale',-reservation.quantity,inventory.quantity,
            'order',reservation.order_id,?,?
          FROM inventory_reservations reservation JOIN pharmacy_inventory inventory ON inventory.id=reservation.inventory_id
          WHERE reservation.id=? AND reservation.status='committed'
            AND NOT EXISTS (SELECT 1 FROM stock_ledger existing WHERE existing.movement_type='online_sale'
              AND existing.reference_type='order' AND existing.reference_id=reservation.order_id
              AND existing.inventory_id=reservation.inventory_id)`)
          .bind(reason, actorProfileId, reservation.id),
    );
  }

  const orderUpdateIndex = statements.length;
  const entryDate = istDateString();
  let accountingMode;
  try {
    accountingMode = await resolveVendorAccountingMode(db, order.vendorId, entryDate);
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new InventoryReservationError(error.message, error.status);
    }
    throw error;
  }

  statements.push(
    db.prepare(`UPDATE orders SET payment_status='paid',inventory_status='committed',
      captured_at=COALESCE(captured_at,CURRENT_TIMESTAMP),
      order_status=CASE WHEN order_status='awaiting_payment' THEN 'placed' ELSE order_status END,
      delivery_status=CASE WHEN order_status='awaiting_payment' THEN 'awaiting_confirmation' ELSE delivery_status END,
      razorpay_payment_id=?,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND payment_status<>'paid' AND order_status<>'cancelled'`)
      .bind(paymentId, orderId),
    db.prepare(`INSERT INTO delivery_events (order_id,status,actor_profile_id,note)
      SELECT ?,'payment_confirmed',?,? WHERE NOT EXISTS
        (SELECT 1 FROM delivery_events WHERE order_id=? AND status='payment_confirmed')`)
      .bind(orderId, actorProfileId, reason, orderId),
  );

  if (accountingMode.mode === "gl") {
    assertNoLegacyDualPosting(accountingMode.mode, "gl", "online payment capture");
    const glActorProfileId = actorProfileId ?? order.customerProfileId;
    if (!glActorProfileId) {
      throw new InventoryReservationError("Actor or customer profile is required for GL payment posting", 400);
    }
    try {
      const glPrepared = await prepareOnlinePaymentCaptureGlStatements({
        db,
        vendorId: order.vendorId,
        actorProfileId: glActorProfileId,
        orderId,
        orderNumber: order.orderNumber,
        entryDate,
        totalPaise: order.totalPaise,
        paymentId,
      });
      statements.push(...glPrepared.statements);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new InventoryReservationError(error.message, error.status);
      }
      throw error;
    }
  } else {
    assertNoLegacyDualPosting(accountingMode.mode, "legacy", "online payment capture");
    statements.push(
      db.prepare(`INSERT INTO ledger_entries
        (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
        SELECT o.vendor_id,'RAZORPAY_CLEARING',?,'Online payment captured for order '||o.order_number,
          o.total_paise,0,'online_payment_capture',o.id,?
        FROM orders o
        WHERE o.id=? AND o.payment_method='online' AND o.payment_status='paid'
          AND NOT EXISTS (SELECT 1 FROM ledger_entries entry
            WHERE entry.reference_type='online_payment_capture' AND entry.reference_id=o.id
              AND entry.account_code='RAZORPAY_CLEARING')`)
        .bind(entryDate, actorProfileId, orderId),
      db.prepare(`INSERT INTO ledger_entries
        (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
        SELECT o.vendor_id,'CUSTOMER_ADVANCES',?,'Customer advance liability for order '||o.order_number,
          0,o.total_paise,'online_payment_capture',o.id,?
        FROM orders o
        WHERE o.id=? AND o.payment_method='online' AND o.payment_status='paid'
          AND NOT EXISTS (SELECT 1 FROM ledger_entries entry
            WHERE entry.reference_type='online_payment_capture' AND entry.reference_id=o.id
              AND entry.account_code='CUSTOMER_ADVANCES')`)
        .bind(entryDate, actorProfileId, orderId),
    );
  }

  try {
    const results = await db.batch(statements);
    if (!results[orderUpdateIndex]?.meta.changes) {
      const current = await loadReservationOrder(db, orderId);
      if (current?.paymentStatus === "paid" && (!current.paymentId || current.paymentId === paymentId)) {
        return { committed: false, duplicate: true };
      }
      throw new InventoryReservationError("Payment could not commit the stock reservation. Refresh and retry.");
    }
  } catch (error) {
    if (error instanceof InventoryReservationError) throw error;
    if (/reservation_(expired|stock_unavailable|commit_incomplete|invalid_transition)/i.test(error instanceof Error ? error.message : "")) {
      throw new InventoryReservationError("The stock reservation expired or changed before payment confirmation.");
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new InventoryReservationError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }
  return { committed: reservations.length > 0, duplicate: false };
}
