import type { DbClient, DbTransaction } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../../../lib/auth-server";
import { istDateString } from "../../../../../lib/date-controls";
import { assertNoLegacyDualPosting, resolveVendorAccountingMode } from "../../../../../lib/gl-cutover";
import { mapPostingDbError } from "../../../../../lib/gl-posting";
import { GlDomainError, hasTableColumn, insertPgAccountingAudit, isUniqueConstraintError, prepareAccountingAuditStatement } from "../../../../../lib/gl-shared";
import {
  prepareOrderReservationReleaseStatements,
  releaseOrderReservations,
} from "../../../../../lib/inventory-reservations";
import { nextDeliveryStatuses, orderStatusForDeliveryStatus, workflowStatusLabels, type DeliveryMethod, type WorkflowRole } from "../../../../../lib/order-workflow";
import { prepareCodSelfDeliveryGlStatements, prepareCodUrmedDeliveryGlStatements } from "../../../../../lib/cod-gl";
import { prepareOnlineOrderDeliveryGlStatements } from "../../../../../lib/sales-gl";
import { riderSafeEvent } from "../../../../../lib/rider-privacy";
import { allocateEntityId } from "../../../../../lib/sequence";
import {
  enqueueTransactionalEmail,
  enqueueTransactionalEmailInTransaction,
} from "../../../../../lib/transactional-email-outbox";
import { canCustomerCancelOrder } from "../../../../../lib/customer-order-history";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { detectStockLedgerCapabilities, insertStockLedgerFromInventoryPg } from "../../../../../lib/stock-ledger";
import { issueOnlineTaxInvoice, prepareOnlineTaxInvoiceStatement, TaxInvoiceError } from "../../../../../lib/tax-invoice";
import {
  DeliveryLocationProofError,
  validateDeliveryLocationProof,
  type DeliveryLocationProof,
} from "../../../../../lib/delivery-location";

const allowedStatuses = new Set(["confirmed", "packed", "ready_for_pickup", "picked_up", "out_for_delivery", "delivery_failed", "delivered", "cancelled"]);

function isPgClient(value: D1Database | DbClient | DbTransaction): value is DbClient | DbTransaction {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

class TrackingRouteError extends Error {
  readonly status: number;
  readonly body?: Record<string, unknown>;

  constructor(message: string, status: number, body?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

type WorkflowOrder = {
  id: number; orderNumber: string; vendorId: number; customerProfileId: number;
  prescriptionStatus: string; paymentMethod: string; paymentStatus: string; deliveryMethod: DeliveryMethod;
  orderStatus: string; deliveryStatus: string; inventoryStatus?: string; totalPaise?: number;
};

function privateJson(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const authenticated = await requireLocalProfile(request, ["customer", "vendor", "admin", "delivery"]);
    const { profile } = authenticated;
    const vendorAccess = profile.role === "vendor"
      ? await requireVendorPermission(request, "sale.write", authenticated)
      : null;
    const orderId = Number((await context.params).id);
    if (!Number.isInteger(orderId)) return privateJson({ error: "Order is invalid" }, { status: 400 });

    const events = await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          const order = await tx.queryOne<{
            id: number; customerProfileId: number; vendorId: number; deliveryMethod: string;
          }>(
            `
              SELECT id, customer_profile_id AS "customerProfileId",
                vendor_id AS "vendorId", delivery_method AS "deliveryMethod"
              FROM orders WHERE id = $1
            `,
            [orderId],
          );
          if (!order) throw new TrackingRouteError("Order not found", 404);
          const assigned = profile.role === "delivery"
            ? await tx.queryOne<{ id: number }>(
                `
                  SELECT a.id FROM delivery_assignments a
                  JOIN delivery_agents agent ON agent.id = a.agent_id
                  JOIN orders o ON o.id = a.order_id AND o.order_status <> 'cancelled' AND o.delivery_status <> 'cancelled'
                  WHERE a.order_id = $1 AND agent.profile_id = $2 AND a.status <> 'cancelled'
                  ORDER BY a.id DESC LIMIT 1
                `,
                [orderId, profile.id],
              )
            : null;
          const allowed = profile.role === "admin" || order.customerProfileId === profile.id
            || (profile.role === "vendor" && order.vendorId === vendorAccess?.vendorId)
            || (profile.role === "delivery" && order.deliveryMethod === "urmed" && Boolean(assigned));
          if (!allowed) throw new TrackingRouteError("Order not found", 404);
          const res = await tx.query(
            `
              SELECT e.status, e.note, e.latitude, e.longitude, e.created_at AS "createdAt",
                COALESCE(actor.name, 'Medby system') AS "actorName",
                COALESCE(actor.role, 'system') AS "actorRole"
              FROM delivery_events e
              LEFT JOIN account_profiles actor ON actor.id = e.actor_profile_id
              WHERE e.order_id = $1
              ORDER BY e.created_at, e.id
            `,
            [orderId],
          );
          return { results: res.rows };
        }, { isolationLevel: "repeatable_read", readOnly: true });
      }

      const db = conn as D1Database;
      const order = await db.prepare("SELECT id, customer_profile_id AS customerProfileId, vendor_id AS vendorId, delivery_method AS deliveryMethod FROM orders WHERE id = ?")
        .bind(orderId).first<{ id: number; customerProfileId: number; vendorId: number; deliveryMethod: string }>();
      if (!order) throw new TrackingRouteError("Order not found", 404);
      const assigned = profile.role === "delivery" ? await db.prepare(`SELECT a.id FROM delivery_assignments a
        JOIN delivery_agents agent ON agent.id=a.agent_id
        JOIN orders o ON o.id=a.order_id AND o.order_status<>'cancelled' AND o.delivery_status<>'cancelled'
        WHERE a.order_id=? AND agent.profile_id=?
          AND a.status NOT IN ('cancelled') ORDER BY a.id DESC LIMIT 1`).bind(orderId, profile.id).first<{ id: number }>() : null;
      const allowed = profile.role === "admin" || order.customerProfileId === profile.id
        || (profile.role === "vendor" && order.vendorId === vendorAccess?.vendorId)
        || (profile.role === "delivery" && order.deliveryMethod === "urmed" && Boolean(assigned));
      if (!allowed) throw new TrackingRouteError("Order not found", 404);
      return db.prepare(`SELECT e.status, e.note, e.latitude, e.longitude, e.created_at AS createdAt,
        COALESCE(actor.name, 'Medby system') AS actorName, COALESCE(actor.role, 'system') AS actorRole
        FROM delivery_events e LEFT JOIN account_profiles actor ON actor.id = e.actor_profile_id
        WHERE e.order_id = ? ORDER BY e.created_at, e.id`).bind(orderId).all();
    });
    const seen = events.results as object[];
    return privateJson({ events: profile.role === "delivery" ? seen.map(riderSafeEvent) : seen });
  } catch (error) {
    if (error instanceof TrackingRouteError) {
      return privateJson(error.body ?? { error: error.message }, { status: error.status });
    }
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const authenticated = await requireLocalProfile(request, ["customer", "vendor", "admin", "delivery"]);
    const { profile } = authenticated;
    const vendorAccess = profile.role === "vendor"
      ? await requireVendorPermission(request, "sale.write", authenticated)
      : null;
    const orderId = Number((await context.params).id);
    const body = await request.json() as Record<string, unknown>;
    const status = String(body.status ?? "").trim();
    if (!Number.isInteger(orderId) || !allowedStatuses.has(status)) return privateJson({ error: "Tracking update is invalid" }, { status: 400 });

    const outcome = await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        const requestId = request.headers.get("cf-ray") ?? "";
        const pgNote = String(body.note ?? "").trim().slice(0, 300);
        if (status === "cancelled" && pgNote.length < 5) {
          throw new TrackingRouteError("Enter a clear cancellation reason", 400);
        }
        if (status === "delivery_failed" && pgNote.length < 5) {
          throw new TrackingRouteError("Say why the delivery could not be made", 400);
        }
        let validatedProof: DeliveryLocationProof | null = null;
        if (profile.role === "delivery" && ["picked_up", "out_for_delivery", "delivery_failed", "delivered"].includes(status)) {
          try {
            validatedProof = validateDeliveryLocationProof(body);
          } catch (error) {
            if (error instanceof DeliveryLocationProofError) {
              throw new TrackingRouteError(error.message, 400);
            }
            throw error;
          }
        }

        return conn.transaction(async (tx) => {
          if (profile.role === "delivery" && validatedProof) {
            const claimed = await tx.queryOne<{ id: number }>(
              `
                UPDATE delivery_agents
                SET current_latitude = $1, current_longitude = $2, updated_at = $3::timestamptz
                WHERE profile_id = $4 AND updated_at < $3::timestamptz
                RETURNING id
              `,
              [validatedProof.latitude, validatedProof.longitude, validatedProof.capturedAt, profile.id],
            );
            if (!claimed) {
              throw new TrackingRouteError(
                "This delivery location proof was already used. Capture a fresh position",
                409,
              );
            }
          }

          // Tier A / D canonical order row lock before child delivery/inventory/invoice mutations
          const order = await tx.queryOne<WorkflowOrder>(
            `
              SELECT o.id, o.order_number AS "orderNumber", o.vendor_id AS "vendorId",
                o.customer_profile_id AS "customerProfileId",
                o.prescription_status AS "prescriptionStatus", o.payment_method AS "paymentMethod",
                o.payment_status AS "paymentStatus", o.delivery_method AS "deliveryMethod",
                o.order_status AS "orderStatus", o.delivery_status AS "deliveryStatus",
                o.inventory_status AS "inventoryStatus", o.total_paise AS "totalPaise"
              FROM orders o
              WHERE o.id = $1
              FOR UPDATE
            `,
            [orderId],
          );
          if (
            !order
            || (profile.role === "customer" && order.customerProfileId !== profile.id)
            || (profile.role === "vendor" && order.vendorId !== vendorAccess?.vendorId)
            || (profile.role === "delivery" && order.deliveryMethod !== "urmed")
          ) {
            throw new TrackingRouteError("Order not found", 404);
          }

          let activeAssignmentId: number | null = null;
          let activeAssignmentAgentId: number | null = null;
          let existingProofDocumentId: number | null = null;
          let suppliedProofDocumentId: number | null = null;
          if (profile.role === "delivery") {
            const assignment = await tx.queryOne<{ id: number; agentId: number; proofDocumentId: number | null }>(
              `
                SELECT a.id, a.agent_id AS "agentId", a.proof_document_id AS "proofDocumentId"
                FROM delivery_assignments a
                JOIN delivery_agents agent ON agent.id = a.agent_id
                WHERE a.order_id = $1 AND agent.profile_id = $2 AND a.status <> 'cancelled'
                ORDER BY a.id DESC LIMIT 1
                FOR UPDATE OF a
              `,
              [orderId, profile.id],
            );
            if (!assignment) {
              throw new TrackingRouteError("This delivery is not assigned to you", 403);
            }
            activeAssignmentId = Number(assignment.id);
            activeAssignmentAgentId = Number(assignment.agentId);
            existingProofDocumentId = assignment.proofDocumentId === null ? null : Number(assignment.proofDocumentId);
            if (status === "delivered" && body.proofDocumentId !== undefined && body.proofDocumentId !== null && body.proofDocumentId !== "") {
              const candidateId = Number(body.proofDocumentId);
              if (!Number.isInteger(candidateId) || candidateId < 1) {
                throw new TrackingRouteError("Delivery proof document is invalid", 400);
              }
              if (existingProofDocumentId !== null && existingProofDocumentId !== candidateId) {
                throw new TrackingRouteError("Delivery proof is already attached to this assignment", 409);
              }
              const proofDoc = await tx.queryOne<{ id: number }>(
                `
                  SELECT id FROM stored_documents
                  WHERE id = $1 AND owner_profile_id = $2 AND vendor_id = $3
                    AND purpose = 'delivery_proof' AND status = 'active' AND malware_status = 'content_validated'
                  LIMIT 1
                `,
                [candidateId, profile.id, order.vendorId],
              );
              if (!proofDoc) {
                throw new TrackingRouteError("Uploaded delivery proof document could not be verified", 403);
              }
              suppliedProofDocumentId = Number(proofDoc.id);
            }
          } else if (profile.role === "admin" && order.deliveryMethod === "urmed") {
            const assignment = await tx.queryOne<{ id: number; agentId: number; proofDocumentId: number | null }>(
              `
                SELECT a.id, a.agent_id AS "agentId", a.proof_document_id AS "proofDocumentId"
                FROM delivery_assignments a
                WHERE a.order_id = $1 AND a.status <> 'cancelled'
                ORDER BY a.id DESC LIMIT 1
                FOR UPDATE OF a
              `,
              [orderId],
            );
            activeAssignmentId = assignment ? Number(assignment.id) : null;
            activeAssignmentAgentId = assignment ? Number(assignment.agentId) : null;
            existingProofDocumentId = assignment?.proofDocumentId === undefined || assignment?.proofDocumentId === null
              ? null
              : Number(assignment.proofDocumentId);
          }

          if (order.orderStatus === "completed" || order.orderStatus === "cancelled") {
            if (order.deliveryStatus === status) {
              return privateJson({
                updated: false,
                unchanged: true,
                paymentStatus: order.paymentStatus,
              });
            }
            throw new TrackingRouteError("A completed or cancelled order cannot be changed", 409);
          }

          if (
            status === "cancelled"
            && order.paymentMethod === "online"
            && ["paid", "refund_pending"].includes(order.paymentStatus)
          ) {
            throw new TrackingRouteError("Use the verified refund action to cancel a paid online order", 409);
          }

          const permitted = profile.role === "customer"
            ? canCustomerCancelOrder(order) ? ["cancelled"] : []
            : nextDeliveryStatuses({
                role: profile.role as WorkflowRole,
                deliveryMethod: order.deliveryMethod,
                deliveryStatus: order.deliveryStatus,
                orderStatus: order.orderStatus,
                prescriptionStatus: order.prescriptionStatus,
                paymentMethod: order.paymentMethod,
                paymentStatus: order.paymentStatus,
              });
          if (!permitted.includes(status)) {
            throw new TrackingRouteError(
              permitted.length
                ? `The next allowed action is: ${permitted.map((item) => workflowStatusLabels[item]).join(" or ")}`
                : "This account cannot advance the order from its current stage",
              409,
            );
          }

          const entryDate = istDateString();
          let codCollectedAmountPaise: number | null = null;
          if (status === "delivered") {
            let accountingMode;
            try {
              accountingMode = await resolveVendorAccountingMode(tx, order.vendorId, entryDate);
            } catch (error) {
              if (error instanceof GlDomainError) {
                throw new TrackingRouteError(error.message, error.status);
              }
              throw error;
            }
            if (accountingMode.mode === "gl") {
              throw new TrackingRouteError(
                "PostgreSQL GL delivery accounting is deferred while gl_enabled=0",
                409,
              );
            }
            if (order.paymentMethod === "cod") {
              const codConf = (body.codConfirmation && typeof body.codConfirmation === "object")
                ? body.codConfirmation as Record<string, unknown>
                : null;
              if (!codConf || codConf.confirmedCollected !== true) {
                throw new TrackingRouteError(
                  "COD collection confirmation is required to complete COD delivery",
                  400,
                  { error: "COD collection confirmation is required to complete COD delivery", code: "cod_confirmation_required" },
                );
              }
              const totalPaise = Number(order.totalPaise ?? 0);
              const collectedPaise = Number(codConf.collectedAmountPaise);
              if (!Number.isInteger(collectedPaise) || collectedPaise !== totalPaise) {
                throw new TrackingRouteError(
                  `Doorstep COD collection must equal exact order total (${totalPaise} paise) (COD-OD-02 Option A)`,
                  409,
                  {
                    error: `Doorstep COD collection must equal exact order total (${totalPaise} paise) (COD-OD-02 Option A)`,
                    code: "cod_amount_mismatch",
                  },
                );
              }
              if (order.deliveryMethod === "urmed" && (activeAssignmentId === null || activeAssignmentAgentId === null)) {
                throw new TrackingRouteError("An active delivery assignment is required to complete Medby COD delivery", 409);
              }
              codCollectedAmountPaise = collectedPaise;
            }
          }

          const latitude = validatedProof?.latitude ?? "";
          const longitude = validatedProof?.longitude ?? "";
          const eventNote = validatedProof
            ? `${pgNote || `Order ${workflowStatusLabels[status].toLowerCase()}`} · Browser GPS ${validatedProof.capturedAt}, accuracy ${validatedProof.accuracy}m`
            : pgNote || `Order ${workflowStatusLabels[status].toLowerCase()}`;

          if (status === "delivered" && order.inventoryStatus === "reserved") {
            const pgLedgerCaps = await detectStockLedgerCapabilities(tx);
            await tx.query(
              `SELECT id FROM pharmacy_inventory
               WHERE id IN (SELECT inventory_id FROM inventory_reservations WHERE order_id = $1 AND status = 'active')
               ORDER BY id FOR UPDATE`,
              [orderId],
            );
            const activeReservations = (
              await tx.query<{ id: number; vendorId: number; inventoryId: number; quantity: number }>(
                `SELECT id, vendor_id AS "vendorId", inventory_id AS "inventoryId", quantity
                 FROM inventory_reservations
                 WHERE order_id = $1 AND status = 'active'
                 ORDER BY id FOR UPDATE`,
                [orderId],
              )
            ).rows;
            for (const reservation of activeReservations) {
              await tx.execute(
                `UPDATE inventory_reservations
                 SET status = 'committed', committed_at = CURRENT_TIMESTAMP,
                     committed_by_profile_id = $1, status_reason = 'Committed on fulfilment delivery',
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2 AND status = 'active'`,
                [profile.id, reservation.id],
              );
              if (pgLedgerCaps.hasGroup2Snapshots) {
                await insertStockLedgerFromInventoryPg(tx, {
                  vendorId: Number(reservation.vendorId),
                  inventoryId: Number(reservation.inventoryId),
                  movementType: "online_sale",
                  physicalDelta: -Number(reservation.quantity),
                  reservedDelta: -Number(reservation.quantity),
                  referenceType: "order",
                  referenceId: orderId,
                  reason: pgNote || "Fulfilment deduction on order delivery",
                  actorProfileId: profile.id,
                  dedupeByMovementAndRef: true,
                });
              }
            }
            await tx.execute(
              `UPDATE orders SET inventory_status = 'committed', updated_at = CURRENT_TIMESTAMP
               WHERE id = $1 AND inventory_status = 'reserved'`,
              [orderId],
            );
          }

          if (status === "cancelled") {
            if (order.inventoryStatus === "reserved") {
              await releaseOrderReservations({
                db: tx,
                orderId,
                status: "released",
                reason: pgNote,
                actorProfileId: profile.id,
              });
            } else if (order.inventoryStatus === "committed") {
              const pgLedgerCaps = await detectStockLedgerCapabilities(tx);
              // Tier A canonical ascending id lock on pharmacy_inventory before stock restoration
              await tx.query(
                `
                  SELECT id FROM pharmacy_inventory
                  WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id = $1)
                  ORDER BY id
                  FOR UPDATE
                `,
                [orderId],
              );
              const aggregates = await tx.query<{ inventoryId: number; restoreQty: number; restoreFreeQty: number }>(
                `
                  SELECT inventory_id AS "inventoryId",
                    COALESCE(SUM(quantity), 0)::bigint AS "restoreQty",
                    COALESCE(SUM(free_quantity), 0)::bigint AS "restoreFreeQty"
                  FROM order_items
                  WHERE order_id = $1
                  GROUP BY inventory_id
                  ORDER BY inventory_id
                `,
                [orderId],
              );
              for (const item of aggregates.rows) {
                const restored = await tx.queryOne<{ vendorId: number; branchId: number | null; productId: number; batchNumber: string; quantity: number; reservedQuantity: number }>(
                  `
                    UPDATE pharmacy_inventory
                    SET quantity = quantity + $1,
                        free_quantity = free_quantity + $2,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $3
                    RETURNING vendor_id AS "vendorId", branch_id AS "branchId", product_id AS "productId",
                              batch_number AS "batchNumber", quantity, reserved_quantity AS "reservedQuantity"
                  `,
                  [item.restoreQty, item.restoreFreeQty, item.inventoryId],
                );
                if (restored) {
                  if (pgLedgerCaps.hasGroup2Snapshots) {
                    await insertStockLedgerFromInventoryPg(tx, {
                      vendorId: restored.vendorId,
                      inventoryId: item.inventoryId,
                      branchId: restored.branchId,
                      productId: restored.productId,
                      batchNumber: restored.batchNumber,
                      movementType: "order_cancel_restore",
                      physicalDelta: Number(item.restoreQty),
                      reservedDelta: 0,
                      referenceType: "order",
                      referenceId: orderId,
                      reason: pgNote,
                      actorProfileId: profile.id,
                      physicalAfter: restored.quantity,
                      reservedAfter: restored.reservedQuantity,
                    });
                  } else {
                    await tx.execute(
                      `
                        INSERT INTO stock_ledger (
                          vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
                          batch_number, reference_type, reference_id, reason, actor_profile_id
                        )
                        VALUES ($1, $2, $3, 'order_cancel_restore', $4, $5, $6, $7, 'order', $8, $9, $10)
                      `,
                      [restored.vendorId, restored.branchId, item.inventoryId, restored.quantity - Number(item.restoreQty), item.restoreQty, restored.quantity, restored.batchNumber, orderId, pgNote, profile.id],
                    );
                  }
                }
              }
              await tx.execute(
                `UPDATE orders SET inventory_status = 'released', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [orderId],
              );
            }
          }

          await tx.execute(
            `
              INSERT INTO delivery_events (order_id, status, actor_profile_id, note, latitude, longitude)
              VALUES ($1, $2, $3, $4, $5, $6)
            `,
            [orderId, status, profile.id, eventNote, latitude, longitude],
          );

          const nextOrderStatus = orderStatusForDeliveryStatus(status);
          const orderUpdated = await tx.queryOne<{ id: number }>(
            `
              UPDATE orders
              SET delivery_status = $1,
                  order_status = $2,
                  payment_status = CASE WHEN $1 = 'delivered' AND payment_method = 'cod' THEN 'paid' ELSE payment_status END,
                  delivered_at = CASE WHEN $1 = 'delivered' THEN COALESCE(delivered_at, CURRENT_TIMESTAMP) ELSE delivered_at END,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $3 AND delivery_status = $4 AND order_status NOT IN ('completed', 'cancelled')
              RETURNING id
            `,
            [status, nextOrderStatus, orderId, order.deliveryStatus],
          );
          if (!orderUpdated) {
            throw new TrackingRouteError("The order changed. Refresh before taking the next action.", 409);
          }

          // Whoever cancels the order, the rider's job ends with it. So does sending a
          // returned parcel out again: a rider is assigned afresh.
          if (status === "cancelled" || (order.deliveryStatus === "delivery_failed" && status === "ready_for_pickup")) {
            await tx.execute(
              "UPDATE delivery_assignments SET status = 'cancelled' WHERE order_id = $1 AND status NOT IN ('delivered', 'cancelled')",
              [orderId],
            );
          }

          if (activeAssignmentId !== null && (profile.role === "delivery" || (profile.role === "admin" && ["delivered", "delivery_failed"].includes(status)))) {
            await tx.execute(
              `
                UPDATE delivery_assignments
                SET status = $1,
                    accepted_at = CASE WHEN $1 IN ('picked_up', 'out_for_delivery', 'delivered') THEN COALESCE(accepted_at, CURRENT_TIMESTAMP) ELSE accepted_at END,
                    picked_up_at = CASE WHEN $1 IN ('picked_up', 'out_for_delivery', 'delivered') THEN COALESCE(picked_up_at, CURRENT_TIMESTAMP) ELSE picked_up_at END,
                    delivered_at = CASE WHEN $1 = 'delivered' THEN CURRENT_TIMESTAMP ELSE delivered_at END,
                    proof_document_id = CASE WHEN $1 = 'delivered' THEN COALESCE(proof_document_id, $2) ELSE proof_document_id END
                WHERE id = $3 AND status <> 'cancelled'
              `,
              [status, suppliedProofDocumentId, activeAssignmentId],
            );
          }

          let pgCodCollectionMeta: {
            id: number;
            collectionNumber: string;
            expectedAmountPaise: number;
            collectedAmountPaise: number;
            status: string;
            vendorJournalEntryId: number | null;
            platformJournalEntryId: number | null;
          } | null = null;

          if (status === "delivered") {
            if (order.paymentMethod === "cod" && codCollectedAmountPaise !== null) {
              const seqRow = await tx.queryOne<{ id: number }>(
                `SELECT nextval(pg_get_serial_sequence('cod_collections', 'id'))::bigint AS id`,
              );
              const collectionId = Number(seqRow?.id ?? 0);
              if (!Number.isInteger(collectionId) || collectionId < 1) {
                throw new TrackingRouteError("COD collection identifier could not be allocated", 500);
              }
              const collectionNumber = `CODC-${entryDate.replaceAll("-", "")}-${collectionId}`;
              const collectionStatus = order.deliveryMethod === "urmed" ? "collected_by_rider" : "vendor_self_collected";
              const totalPaise = Number(order.totalPaise ?? 0);
              const finalProofDocId = suppliedProofDocumentId ?? existingProofDocumentId;
              await tx.execute(
                `
                  INSERT INTO cod_collections (
                    id, collection_number, order_id, vendor_id, delivery_method, assignment_id, agent_id,
                    collected_by_profile_id, accounting_mode, collection_date, expected_amount_paise,
                    collected_amount_paise, collection_shortage_paise, remitted_paise, verified_paise,
                    shortage_resolved_paise, status, proof_document_id, vendor_journal_entry_id,
                    platform_journal_entry_id, idempotency_key
                  )
                  VALUES (
                    $1, $2, $3, $4, $5, $6, $7,
                    $8, 'legacy', $9::date, $10,
                    $11, 0, 0, 0,
                    0, $12, $13, NULL,
                    NULL, $14
                  )
                `,
                [
                  collectionId,
                  collectionNumber,
                  orderId,
                  order.vendorId,
                  order.deliveryMethod,
                  order.deliveryMethod === "urmed" ? activeAssignmentId : null,
                  order.deliveryMethod === "urmed" ? activeAssignmentAgentId : null,
                  profile.id,
                  entryDate,
                  totalPaise,
                  codCollectedAmountPaise,
                  collectionStatus,
                  finalProofDocId,
                  `cod:collect:${orderId}`,
                ],
              );
              await insertPgAccountingAudit(tx, {
                entityScope: order.deliveryMethod === "urmed" ? "platform" : "vendor",
                vendorId: order.deliveryMethod === "urmed" ? null : order.vendorId,
                actorProfileId: profile.id,
                action: "cod.collection.recorded",
                targetTable: "cod_collections",
                targetId: collectionId,
                after: {
                  collectionNumber,
                  orderId,
                  deliveryMethod: order.deliveryMethod,
                  agentId: order.deliveryMethod === "urmed" ? activeAssignmentAgentId : null,
                  collectedAmountPaise: codCollectedAmountPaise,
                  status: collectionStatus,
                  accountingMode: "legacy",
                },
                reason: `COD cash collected on ${order.orderNumber} (${order.deliveryMethod})`,
                requestId,
              });
              pgCodCollectionMeta = {
                id: collectionId,
                collectionNumber,
                expectedAmountPaise: totalPaise,
                collectedAmountPaise: codCollectedAmountPaise,
                status: collectionStatus,
                vendorJournalEntryId: null,
                platformJournalEntryId: null,
              };
            }

            try {
              await issueOnlineTaxInvoice({
                db: tx,
                orderId,
                issuedByProfileId: profile.id,
                requestId,
              });
            } catch (error) {
              if (error instanceof TaxInvoiceError) {
                throw new TrackingRouteError(error.message, error.status);
              }
              throw error;
            }

            await tx.execute(
              `
                INSERT INTO ledger_entries (
                  vendor_id, account_code, entry_date, description,
                  debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
                )
                SELECT
                  o.vendor_id,
                  CASE
                    WHEN EXISTS (
                      SELECT 1 FROM ledger_entries cap
                      WHERE cap.reference_type = 'online_payment_capture' AND cap.reference_id = o.id
                    ) THEN 'CUSTOMER_ADVANCES'
                    ELSE 'CASH_BANK'
                  END,
                  $1::date,
                  'Receipt for ' || o.order_number,
                  o.total_paise,
                  0,
                  'online_order',
                  o.id,
                  $2
                FROM orders o
                WHERE o.id = $3
                  AND o.delivery_status = 'delivered'
                  AND NOT EXISTS (
                    SELECT 1 FROM ledger_entries l
                    WHERE l.reference_type = 'online_order' AND l.reference_id = o.id
                      AND l.account_code IN ('CASH_BANK', 'CUSTOMER_ADVANCES')
                  )
              `,
              [entryDate, profile.id, orderId],
            );
            await tx.execute(
              `
                INSERT INTO ledger_entries (
                  vendor_id, account_code, entry_date, description,
                  debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
                )
                SELECT
                  o.vendor_id, 'SALES', $1::date, 'Sale for ' || o.order_number,
                  0, o.subtotal_paise, 'online_order', o.id, $2
                FROM orders o
                WHERE o.id = $3
                  AND o.delivery_status = 'delivered'
                  AND NOT EXISTS (
                    SELECT 1 FROM ledger_entries l
                    WHERE l.reference_type = 'online_order' AND l.reference_id = o.id
                      AND l.account_code = 'SALES'
                  )
              `,
              [entryDate, profile.id, orderId],
            );
            await tx.execute(
              `
                INSERT INTO ledger_entries (
                  vendor_id, account_code, entry_date, description,
                  debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
                )
                SELECT
                  o.vendor_id, 'GST_PAYABLE', $1::date, 'GST for ' || o.order_number,
                  0, o.tax_paise, 'online_order', o.id, $2
                FROM orders o
                WHERE o.id = $3
                  AND o.delivery_status = 'delivered'
                  AND o.tax_paise > 0
                  AND NOT EXISTS (
                    SELECT 1 FROM ledger_entries l
                    WHERE l.reference_type = 'online_order' AND l.reference_id = o.id
                      AND l.account_code = 'GST_PAYABLE'
                  )
              `,
              [entryDate, profile.id, orderId],
            );
            await tx.execute(
              `
                INSERT INTO ledger_entries (
                  vendor_id, account_code, entry_date, description,
                  debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id
                )
                SELECT
                  o.vendor_id, 'DELIVERY_INCOME', $1::date, 'Delivery income for ' || o.order_number,
                  0, o.delivery_fee_paise, 'online_order', o.id, $2
                FROM orders o
                WHERE o.id = $3
                  AND o.delivery_status = 'delivered'
                  AND o.delivery_fee_paise > 0
                  AND NOT EXISTS (
                    SELECT 1 FROM ledger_entries l
                    WHERE l.reference_type = 'online_order' AND l.reference_id = o.id
                      AND l.account_code = 'DELIVERY_INCOME'
                  )
              `,
              [entryDate, profile.id, orderId],
            );

            await tx.execute(
              `
                INSERT INTO statutory_register_entries (
                  vendor_id, register_type, serial_number, transaction_date,
                  patient_name, patient_address, prescriber_name, prescriber_address,
                  product_id, batch_number, quantity_supplied,
                  source_type, source_id, pharmacist_id, retention_until
                )
                SELECT
                  o.vendor_id,
                  CASE WHEN p.drug_schedule = 'H1' THEN 'H1' ELSE 'PRESCRIPTION' END,
                  o.order_number || '-' || item.id::text,
                  (NOW() AT TIME ZONE 'Asia/Kolkata')::date,
                  rx.patient_name,
                  rx.patient_address,
                  rx.prescriber_name,
                  rx.prescriber_address,
                  item.product_id,
                  item.batch_number,
                  item.quantity,
                  'online_order',
                  o.id,
                  review.pharmacist_id,
                  CASE
                    WHEN p.drug_schedule = 'H1' THEN ((NOW() AT TIME ZONE 'Asia/Kolkata')::date + INTERVAL '36 months')::date
                    ELSE ((NOW() AT TIME ZONE 'Asia/Kolkata')::date + INTERVAL '24 months')::date
                  END
                FROM orders o
                JOIN order_items item ON item.order_id = o.id
                JOIN products p ON p.id = item.product_id
                JOIN prescriptions rx ON rx.id = o.prescription_id
                JOIN prescription_reviews review ON review.id = (
                  SELECT r.id FROM prescription_reviews r
                  WHERE r.prescription_id = rx.id AND r.decision = 'approved'
                  ORDER BY r.id DESC LIMIT 1
                )
                WHERE o.id = $1
                  AND o.delivery_status = 'delivered'
                  AND (p.drug_schedule = 'H1' OR p.prescription_required = TRUE)
                ON CONFLICT (vendor_id, register_type, serial_number) DO NOTHING
              `,
              [orderId],
            );

            await tx.execute(
              `
                INSERT INTO refill_reminders (
                  customer_profile_id, source_order_id, source_order_item_id,
                  vendor_id, product_id, medicine_name, original_quantity, days_supply,
                  due_date, reminder_lead_days, status, schedule_source
                )
                SELECT
                  o.customer_profile_id,
                  o.id,
                  MIN(item.id),
                  o.vendor_id,
                  item.product_id,
                  MIN(item.product_name),
                  SUM(item.quantity)::int,
                  30,
                  ((NOW() AT TIME ZONE 'Asia/Kolkata')::date + 30),
                  3,
                  'active',
                  'estimated'
                FROM orders o
                JOIN order_items item ON item.order_id = o.id
                WHERE o.id = $1 AND o.delivery_status = 'delivered'
                GROUP BY o.customer_profile_id, o.id, o.vendor_id, item.product_id
                ON CONFLICT (source_order_item_id) DO NOTHING
              `,
              [orderId],
            );

            await tx.execute(
              `
                INSERT INTO notifications (
                  profile_id, vendor_id, notification_type, severity, title, message,
                  reference_type, reference_id
                )
                SELECT
                  customer_profile_id, vendor_id, 'refill_created', 'info',
                  'Estimated refill reminder created',
                  'Review the estimated 30-day refill date before reordering.',
                  'order', id
                FROM orders
                WHERE id = $1 AND delivery_status = 'delivered'
              `,
              [orderId],
            );
          }

          await appendAuditEventInTransaction(tx, {
            vendorId: order.vendorId,
            actorProfileId: profile.id,
            action: `order.${status}`,
            entityType: "order",
            entityId: orderId,
            before: { orderStatus: order.orderStatus, deliveryStatus: order.deliveryStatus },
            after: {
              orderStatus: nextOrderStatus,
              deliveryStatus: status,
              note: pgNote,
              locationProof: validatedProof
                ? { capturedAt: validatedProof.capturedAt, accuracy: validatedProof.accuracy }
                : undefined,
            },
            requestId,
          });

          await enqueueTransactionalEmailInTransaction(tx, {
            profileId: order.customerProfileId,
            eventType: "order_status_changed",
            payload: {
              orderNumber: order.orderNumber,
              status: workflowStatusLabels[status],
              refillCreated: status === "delivered",
            },
            dedupeKey: `order_status:${orderId}:${status}`,
          });

          return privateJson({
            updated: true,
            status,
            label: workflowStatusLabels[status],
            ...(status === "delivered" && order.paymentMethod === "cod" ? { paymentStatus: "paid" } : {}),
            ...(pgCodCollectionMeta ? { codCollection: pgCodCollectionMeta } : {}),
          });
        });
      }

      const db = conn as D1Database;
    const order = await db.prepare(`SELECT o.id, o.order_number AS orderNumber, o.vendor_id AS vendorId,
      o.customer_profile_id AS customerProfileId,
      o.prescription_status AS prescriptionStatus, o.payment_method AS paymentMethod,
      o.payment_status AS paymentStatus, o.delivery_method AS deliveryMethod,
      o.order_status AS orderStatus, o.delivery_status AS deliveryStatus
      FROM orders o WHERE o.id = ?`)
      .bind(orderId).first<WorkflowOrder>();
    if (!order || (profile.role === "customer" && order.customerProfileId !== profile.id)
      || (profile.role === "vendor" && order.vendorId !== vendorAccess?.vendorId)
      || (profile.role === "delivery" && order.deliveryMethod !== "urmed")) {
      return privateJson({ error: "Order not found" }, { status: 404 });
    }
    let activeAssignmentId: number | null = null;
    let activeAssignmentAgentId: number | null = null;
    let existingProofDocumentId: number | null = null;
    let suppliedProofDocumentId: number | null = null;
    if (profile.role === "delivery") {
      const assignment = await db.prepare(`SELECT a.id, a.agent_id AS agentId, a.proof_document_id AS proofDocumentId
        FROM delivery_assignments a JOIN delivery_agents agent ON agent.id=a.agent_id
        WHERE a.order_id=? AND agent.profile_id=? AND a.status NOT IN ('cancelled') ORDER BY a.id DESC LIMIT 1`)
        .bind(orderId, profile.id).first<{ id: number; agentId: number; proofDocumentId: number | null }>();
      if (!assignment) return privateJson({ error: "This delivery is not assigned to you" }, { status: 403 });
      activeAssignmentId = assignment.id;
      activeAssignmentAgentId = assignment.agentId;
      existingProofDocumentId = assignment.proofDocumentId;
      if (status === "delivered" && body.proofDocumentId !== undefined && body.proofDocumentId !== null && body.proofDocumentId !== "") {
        const candidateId = Number(body.proofDocumentId);
        if (!Number.isInteger(candidateId) || candidateId < 1) {
          return privateJson({ error: "Delivery proof document is invalid" }, { status: 400 });
        }
        if (existingProofDocumentId !== null && existingProofDocumentId !== candidateId) {
          return privateJson({ error: "Delivery proof is already attached to this assignment" }, { status: 409 });
        }
        const proofDoc = await db.prepare(`SELECT id FROM stored_documents
          WHERE id=? AND owner_profile_id=? AND vendor_id=? AND purpose='delivery_proof' AND status='active' AND malware_status='content_validated'
          LIMIT 1`).bind(candidateId, profile.id, order.vendorId).first<{ id: number }>();
        if (!proofDoc) return privateJson({ error: "Uploaded delivery proof document could not be verified" }, { status: 403 });
        suppliedProofDocumentId = proofDoc.id;
      }
    } else if (profile.role === "admin" && order.deliveryMethod === "urmed") {
      const assignment = await db.prepare(`SELECT a.id, a.agent_id AS agentId, a.proof_document_id AS proofDocumentId
        FROM delivery_assignments a
        WHERE a.order_id=? AND a.status NOT IN ('cancelled') ORDER BY a.id DESC LIMIT 1`)
        .bind(orderId).first<{ id: number; agentId: number; proofDocumentId: number | null }>();
      if (assignment) {
        activeAssignmentId = assignment.id;
        activeAssignmentAgentId = assignment.agentId;
        existingProofDocumentId = assignment.proofDocumentId;
      }
    }
    if (order.orderStatus === "completed" || order.orderStatus === "cancelled") {
      if (order.deliveryStatus === status) {
        const existingCollection = order.paymentMethod === "cod" && status === "delivered"
          ? await db.prepare(`
              SELECT id, collection_number AS collectionNumber, expected_amount_paise AS expectedAmountPaise,
                collected_amount_paise AS collectedAmountPaise, status
              FROM cod_collections WHERE order_id = ? LIMIT 1
            `).bind(orderId).first()
          : null;
        return privateJson({
          updated: false,
          unchanged: true,
          paymentStatus: order.paymentStatus,
          ...(existingCollection ? { codCollection: existingCollection } : {}),
        });
      }
      return privateJson({ error: "A completed or cancelled order cannot be changed" }, { status: 409 });
    }
    if (status === "cancelled" && order.paymentMethod === "online"
      && ["paid", "refund_pending"].includes(order.paymentStatus)) {
      return privateJson({ error: "Use the verified refund action to cancel a paid online order" }, { status: 409 });
    }
    const permitted = profile.role === "customer"
      ? canCustomerCancelOrder(order) ? ["cancelled"] : []
      : nextDeliveryStatuses({
        role: profile.role as WorkflowRole, deliveryMethod: order.deliveryMethod, deliveryStatus: order.deliveryStatus,
        orderStatus: order.orderStatus, prescriptionStatus: order.prescriptionStatus,
        paymentMethod: order.paymentMethod, paymentStatus: order.paymentStatus,
      });
    if (!permitted.includes(status)) {
      return privateJson({ error: permitted.length
        ? `The next allowed action is: ${permitted.map((item) => workflowStatusLabels[item]).join(" or ")}`
        : "This account cannot advance the order from its current stage" }, { status: 409 });
    }

    const note = String(body.note ?? "").trim().slice(0, 300);
    if (status === "cancelled" && note.length < 5) return privateJson({ error: "Enter a clear cancellation reason" }, { status: 400 });
    if (status === "delivery_failed" && note.length < 5) return privateJson({ error: "Say why the delivery could not be made" }, { status: 400 });
    let locationProof: DeliveryLocationProof | null = null;
    if (profile.role === "delivery" && ["picked_up", "out_for_delivery", "delivery_failed", "delivered"].includes(status)) {
      try {
        locationProof = validateDeliveryLocationProof(body);
      } catch (error) {
        if (error instanceof DeliveryLocationProofError) return privateJson({ error: error.message }, { status: 400 });
        throw error;
      }
      const claimed = await db.prepare(`UPDATE delivery_agents
        SET current_latitude=?,current_longitude=?,updated_at=?
        WHERE profile_id=? AND julianday(updated_at)<julianday(?)`)
        .bind(locationProof.latitude, locationProof.longitude, locationProof.capturedAt, profile.id, locationProof.capturedAt).run();
      if (!claimed.meta.changes) {
        return privateJson({ error: "This delivery location proof was already used. Capture a fresh position" }, { status: 409 });
      }
    }
    const latitude = locationProof?.latitude ?? "";
    const longitude = locationProof?.longitude ?? "";
    const eventNote = locationProof
      ? `${note || `Order ${workflowStatusLabels[status].toLowerCase()}`} · Browser GPS ${locationProof.capturedAt}, accuracy ${locationProof.accuracy}m`
      : note || `Order ${workflowStatusLabels[status].toLowerCase()}`;

    const entryDate = istDateString();
    let accountingMode;
    try {
      accountingMode = await resolveVendorAccountingMode(db, order.vendorId, entryDate);
    } catch (error) {
      if (error instanceof GlDomainError) {
        return privateJson({ error: error.message }, { status: error.status });
      }
      throw error;
    }

    let deliveryGlStatements: D1PreparedStatement[] = [];
    let codCollectionMeta: {
      id: number;
      collectionNumber: string;
      expectedAmountPaise: number;
      collectedAmountPaise: number;
      status: string;
      vendorJournalEntryId: number;
      platformJournalEntryId: number | null;
      proofDocumentId: number | null;
    } | null = null;

    if (status === "delivered" && accountingMode.mode === "gl") {
      assertNoLegacyDualPosting(accountingMode.mode, "gl", "online order delivery");
      try {
        const [vendorRow, orderHeader, itemsAgg] = await Promise.all([
          db.prepare("SELECT gst_number AS gstNumber FROM vendors WHERE id = ? LIMIT 1")
            .bind(order.vendorId).first<{ gstNumber: string }>(),
          db.prepare(`SELECT subtotal_paise AS subtotalPaise, tax_paise AS taxPaise,
              delivery_fee_paise AS deliveryFeePaise, total_paise AS totalPaise,
              place_of_supply_state_code AS placeOfSupplyStateCode
            FROM orders WHERE id = ? LIMIT 1`)
            .bind(orderId).first<{
              subtotalPaise: number;
              taxPaise: number;
              deliveryFeePaise: number;
              totalPaise: number;
              placeOfSupplyStateCode: string;
            }>(),
          db.prepare(`SELECT
              COALESCE(SUM(cgst_paise), 0) AS cgstPaise,
              COALESCE(SUM(sgst_paise), 0) AS sgstPaise,
              COALESCE(SUM(igst_paise), 0) AS igstPaise,
              COALESCE(SUM(cost_paise), 0) AS costPaise
            FROM order_items WHERE order_id = ?`)
            .bind(orderId).first<{
              cgstPaise: number;
              sgstPaise: number;
              igstPaise: number;
              costPaise: number;
            }>(),
        ]);
        if (!orderHeader || !itemsAgg) {
          return privateJson({ error: "Order accounting totals could not be loaded" }, { status: 409 });
        }

        const totalPaise = Number(orderHeader.totalPaise ?? 0);
        if (order.paymentMethod === "cod") {
          const codConf = (body.codConfirmation && typeof body.codConfirmation === "object")
            ? body.codConfirmation as Record<string, unknown>
            : null;
          if (!codConf || codConf.confirmedCollected !== true) {
            return privateJson(
              { error: "COD collection confirmation is required to complete COD delivery", code: "cod_confirmation_required" },
              { status: 400 },
            );
          }
          const collectedAmountPaise = Number(codConf.collectedAmountPaise);
          if (!Number.isInteger(collectedAmountPaise) || collectedAmountPaise !== totalPaise) {
            return privateJson(
              {
                error: `Doorstep COD collection must equal exact order total (${totalPaise} paise) (COD-OD-02 Option A)`,
                code: "cod_amount_mismatch",
              },
              { status: 409 },
            );
          }
          if (order.deliveryMethod === "urmed" && (activeAssignmentId === null || activeAssignmentAgentId === null)) {
            return privateJson(
              { error: "An active delivery assignment is required to complete Medby COD delivery" },
              { status: 409 },
            );
          }

          const collectionId = await allocateEntityId(db, "cod_collections");
          const collectionNumber = `CODC-${entryDate.replaceAll("-", "")}-${collectionId}`;
          const finalProofDocId = suppliedProofDocumentId ?? existingProofDocumentId;

          if (order.deliveryMethod === "urmed") {
            const dualPrepared = await prepareCodUrmedDeliveryGlStatements({
              db,
              vendorId: order.vendorId,
              actorProfileId: profile.id,
              orderId,
              orderNumber: order.orderNumber,
              collectionId,
              agentId: activeAssignmentAgentId!,
              entryDate,
              sellerGstin: vendorRow?.gstNumber ?? "",
              placeOfSupplyStateCode: orderHeader.placeOfSupplyStateCode ?? "00",
              subtotalPaise: Number(orderHeader.subtotalPaise ?? 0),
              cgstPaise: Number(itemsAgg.cgstPaise ?? 0),
              sgstPaise: Number(itemsAgg.sgstPaise ?? 0),
              igstPaise: Number(itemsAgg.igstPaise ?? 0),
              taxPaise: Number(orderHeader.taxPaise ?? 0),
              deliveryFeePaise: Number(orderHeader.deliveryFeePaise ?? 0),
              totalPaise,
              costPaise: Number(itemsAgg.costPaise ?? 0),
              requestId: request.headers.get("cf-ray") ?? "",
            });
            deliveryGlStatements = dualPrepared.statements;
            codCollectionMeta = {
              id: collectionId,
              collectionNumber,
              expectedAmountPaise: totalPaise,
              collectedAmountPaise,
              status: "collected_by_rider",
              vendorJournalEntryId: dualPrepared.vendorJournalEntryId,
              platformJournalEntryId: dualPrepared.platformJournalEntryId,
              proofDocumentId: finalProofDocId,
            };
          } else {
            // COD-OD-01 Approved Option A: pharmacy self-delivery & pickup use vendor 1011 only.
            const selfPrepared = await prepareCodSelfDeliveryGlStatements({
              db,
              vendorId: order.vendorId,
              actorProfileId: profile.id,
              orderId,
              orderNumber: order.orderNumber,
              entryDate,
              sellerGstin: vendorRow?.gstNumber ?? "",
              placeOfSupplyStateCode: orderHeader.placeOfSupplyStateCode ?? "00",
              subtotalPaise: Number(orderHeader.subtotalPaise ?? 0),
              cgstPaise: Number(itemsAgg.cgstPaise ?? 0),
              sgstPaise: Number(itemsAgg.sgstPaise ?? 0),
              igstPaise: Number(itemsAgg.igstPaise ?? 0),
              taxPaise: Number(orderHeader.taxPaise ?? 0),
              deliveryFeePaise: Number(orderHeader.deliveryFeePaise ?? 0),
              totalPaise,
              costPaise: Number(itemsAgg.costPaise ?? 0),
              requestId: request.headers.get("cf-ray") ?? "",
            });
            if (!selfPrepared.journalEntryId) {
              return privateJson({ error: "Self-delivery COD journal could not be prepared" }, { status: 409 });
            }
            deliveryGlStatements = selfPrepared.statements;
            codCollectionMeta = {
              id: collectionId,
              collectionNumber,
              expectedAmountPaise: totalPaise,
              collectedAmountPaise,
              status: "vendor_self_collected",
              vendorJournalEntryId: selfPrepared.journalEntryId,
              platformJournalEntryId: null,
              proofDocumentId: finalProofDocId,
            };
          }
        } else {
          const glPrepared = await prepareOnlineOrderDeliveryGlStatements({
            db,
            vendorId: order.vendorId,
            actorProfileId: profile.id,
            orderId,
            orderNumber: order.orderNumber,
            entryDate,
            sellerGstin: vendorRow?.gstNumber ?? "",
            placeOfSupplyStateCode: orderHeader.placeOfSupplyStateCode ?? "00",
            subtotalPaise: Number(orderHeader.subtotalPaise ?? 0),
            cgstPaise: Number(itemsAgg.cgstPaise ?? 0),
            sgstPaise: Number(itemsAgg.sgstPaise ?? 0),
            igstPaise: Number(itemsAgg.igstPaise ?? 0),
            taxPaise: Number(orderHeader.taxPaise ?? 0),
            deliveryFeePaise: Number(orderHeader.deliveryFeePaise ?? 0),
            totalPaise,
            costPaise: Number(itemsAgg.costPaise ?? 0),
            requestId: request.headers.get("cf-ray") ?? "",
          });
          deliveryGlStatements = glPrepared.statements;
        }
      } catch (error) {
        if (error instanceof GlDomainError) {
          return privateJson({ error: error.message, code: error.code }, { status: error.status });
        }
        throw error;
      }
    } else if (status === "delivered" && order.paymentMethod === "cod" && body.codConfirmation && typeof body.codConfirmation === "object") {
      const codConf = body.codConfirmation as Record<string, unknown>;
      if (codConf.confirmedCollected === true && codConf.collectedAmountPaise !== undefined) {
        const header = await db.prepare("SELECT total_paise AS totalPaise FROM orders WHERE id = ? LIMIT 1")
          .bind(orderId).first<{ totalPaise: number }>();
        if (header && Number(codConf.collectedAmountPaise) !== Number(header.totalPaise)) {
          return privateJson(
            {
              error: `Doorstep COD collection must equal exact order total (${header.totalPaise} paise)`,
              code: "cod_amount_mismatch",
            },
            { status: 409 },
          );
        }
      }
    }

    const ledgerCaps = await detectStockLedgerCapabilities(db);
    const statements = [];
    if (status === "delivered" && order.inventoryStatus === "reserved") {
      const activeReservations = (
        await db
          .prepare(
            `SELECT id, vendor_id AS vendorId, inventory_id AS inventoryId, quantity
             FROM inventory_reservations
             WHERE order_id = ? AND status = 'active'
             ORDER BY id`,
          )
          .bind(orderId)
          .all<{ id: number; vendorId: number; inventoryId: number; quantity: number }>()
      ).results;
      for (const reservation of activeReservations) {
        statements.push(
          db
            .prepare(
              `UPDATE inventory_reservations
               SET status = 'committed', committed_at = CURRENT_TIMESTAMP,
                   committed_by_profile_id = ?, status_reason = 'Committed on fulfilment delivery',
                   updated_at = CURRENT_TIMESTAMP
               WHERE id = ? AND status = 'active'`,
            )
            .bind(profile.id, reservation.id),
        );
        if (ledgerCaps.hasGroup2Snapshots) {
          statements.push(
            db
              .prepare(
                `INSERT INTO stock_ledger (
                   vendor_id, branch_id, inventory_id, product_id, movement_type,
                   quantity_before, quantity_delta, balance_after,
                   physical_before, physical_after, reserved_before, reserved_after,
                   available_before, available_after, batch_number,
                   reference_type, reference_id, reason, actor_profile_id
                 )
                 SELECT r.vendor_id, i.branch_id, r.inventory_id, i.product_id, 'online_sale',
                   i.quantity + r.quantity, -r.quantity, i.quantity,
                   i.quantity + r.quantity, i.quantity,
                   i.reserved_quantity + r.quantity, i.reserved_quantity,
                   i.quantity - i.reserved_quantity, i.quantity - i.reserved_quantity,
                   i.batch_number, 'order', r.order_id, ?, ?
                 FROM inventory_reservations r
                 JOIN pharmacy_inventory i ON i.id = r.inventory_id
                 WHERE r.id = ? AND r.status = 'committed'
                   AND NOT EXISTS (
                     SELECT 1 FROM stock_ledger existing
                     WHERE existing.movement_type = 'online_sale' AND existing.reference_type = 'order'
                       AND existing.reference_id = r.order_id AND existing.inventory_id = r.inventory_id
                   )`,
              )
              .bind(note || "Fulfilment deduction on order delivery", profile.id, reservation.id),
          );
        }
      }
      statements.push(
        db
          .prepare(
            `UPDATE orders SET inventory_status = 'committed', updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND inventory_status = 'reserved'`,
          )
          .bind(orderId),
      );
    }
    if (status === "cancelled") {
      const [hasFreeQuantity, hasPurchasePrice, hasOrderItemFree] = await Promise.all([
        hasTableColumn(db, "pharmacy_inventory", "free_quantity"),
        hasTableColumn(db, "pharmacy_inventory", "purchase_price_paise"),
        hasTableColumn(db, "order_items", "free_quantity"),
      ]);
      const reservedRows = ledgerCaps.hasGroup2Snapshots && order.inventoryStatus === "reserved"
        ? (
            await db
              .prepare(
                `SELECT vendor_id AS vendorId, inventory_id AS inventoryId, SUM(quantity) AS qty
                 FROM inventory_reservations
                 WHERE order_id = ? AND status = 'active'
                 GROUP BY vendor_id, inventory_id
                 ORDER BY inventory_id`,
              )
              .bind(orderId)
              .all<{ vendorId: number; inventoryId: number; qty: number }>()
          ).results
        : [];
      const freeQuantitySet = hasFreeQuantity && hasOrderItemFree
        ? `free_quantity = free_quantity + COALESCE((
          SELECT SUM(item.free_quantity)
          FROM order_items item
          WHERE item.order_id = ? AND item.inventory_id = pharmacy_inventory.id
        ), 0),`
        : hasFreeQuantity && hasPurchasePrice
        ? `free_quantity = free_quantity + COALESCE((
          SELECT MAX(0, SUM(item.quantity) - CASE
            WHEN COALESCE(pharmacy_inventory.purchase_price_paise, 0) > 0
              THEN MIN(SUM(item.quantity), CAST(ROUND(SUM(item.cost_paise) * 1.0 / pharmacy_inventory.purchase_price_paise) AS INTEGER))
            ELSE 0
          END)
          FROM order_items item
          WHERE item.order_id = ? AND item.inventory_id = pharmacy_inventory.id
        ), 0),`
        : "";
      const cancelUpdateStmt = hasFreeQuantity && (hasOrderItemFree || hasPurchasePrice)
        ? db.prepare(`UPDATE pharmacy_inventory SET quantity = quantity + COALESCE((
          SELECT SUM(item.quantity) FROM order_items item WHERE item.order_id = ?
            AND item.inventory_id = pharmacy_inventory.id
        ), 0), ${freeQuantitySet} updated_at = CURRENT_TIMESTAMP
        WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id = ?)
          AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND delivery_status = ?
            AND inventory_status='committed' AND order_status NOT IN ('completed', 'cancelled'))`)
          .bind(orderId, orderId, orderId, orderId, order.deliveryStatus)
        : db.prepare(`UPDATE pharmacy_inventory SET quantity = quantity + COALESCE((
          SELECT SUM(item.quantity) FROM order_items item WHERE item.order_id = ?
            AND item.inventory_id = pharmacy_inventory.id
        ), 0), updated_at = CURRENT_TIMESTAMP
        WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id = ?)
          AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND delivery_status = ?
            AND inventory_status='committed' AND order_status NOT IN ('completed', 'cancelled'))`)
          .bind(orderId, orderId, orderId, order.deliveryStatus);

      statements.push(
        ...prepareOrderReservationReleaseStatements(db, { orderId, status: "released", reason: note }),
        ...reservedRows.map((row) =>
          db
            .prepare(
              `INSERT INTO stock_ledger (
                 vendor_id, branch_id, inventory_id, product_id, movement_type,
                 quantity_before, quantity_delta, balance_after,
                 physical_before, physical_after, reserved_before, reserved_after,
                 available_before, available_after, batch_number,
                 reference_type, reference_id, reason, actor_profile_id
               )
               SELECT i.vendor_id, i.branch_id, i.id, i.product_id, 'order_release',
                 i.quantity, 0, i.quantity,
                 i.quantity, i.quantity,
                 i.reserved_quantity + ?, i.reserved_quantity,
                 i.quantity - (i.reserved_quantity + ?), i.quantity - i.reserved_quantity,
                 i.batch_number, 'order', ?, ?, ?
               FROM pharmacy_inventory i
               WHERE i.id = ? AND i.vendor_id = ?
                 AND EXISTS (SELECT 1 FROM inventory_reservations ir WHERE ir.order_id = ? AND ir.inventory_id = i.id AND ir.status = 'released')
                 AND NOT EXISTS (
                   SELECT 1 FROM stock_ledger existing
                   WHERE existing.movement_type = 'order_release' AND existing.reference_type = 'order'
                     AND existing.reference_id = ? AND existing.inventory_id = i.id
                 )`,
            )
            .bind(row.qty, row.qty, orderId, note, profile.id, row.inventoryId, row.vendorId, orderId, orderId),
        ),
        cancelUpdateStmt,
        ledgerCaps.hasGroup2Snapshots
          ? db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, product_id, movement_type,
              quantity_before, quantity_delta, balance_after,
              physical_before, physical_after, reserved_before, reserved_after, available_before, available_after,
              batch_number, reference_type, reference_id, reason, actor_profile_id)
              SELECT i.vendor_id, i.branch_id, i.id, i.product_id, 'order_cancel_restore',
                i.quantity - SUM(item.quantity), SUM(item.quantity), i.quantity,
                i.quantity - SUM(item.quantity), i.quantity,
                i.reserved_quantity, i.reserved_quantity,
                (i.quantity - SUM(item.quantity)) - i.reserved_quantity, i.quantity - i.reserved_quantity,
                i.batch_number, 'order', o.id, ?, ?
              FROM orders o JOIN order_items item ON item.order_id = o.id
              JOIN pharmacy_inventory i ON i.id = item.inventory_id
              WHERE o.id = ? AND o.delivery_status = ? AND o.inventory_status='committed'
                AND o.order_status NOT IN ('completed', 'cancelled')
              GROUP BY i.vendor_id, i.branch_id, i.id, i.product_id, i.quantity, i.reserved_quantity, i.batch_number, o.id`)
              .bind(note, profile.id, orderId, order.deliveryStatus)
          : db.prepare(`INSERT INTO stock_ledger (vendor_id, inventory_id, movement_type, quantity_delta, balance_after,
              reference_type, reference_id, reason, actor_profile_id)
              SELECT i.vendor_id, i.id, 'order_cancel_restore', SUM(item.quantity), i.quantity, 'order', o.id, ?, ?
              FROM orders o JOIN order_items item ON item.order_id = o.id
              JOIN pharmacy_inventory i ON i.id = item.inventory_id
              WHERE o.id = ? AND o.delivery_status = ? AND o.inventory_status='committed'
                AND o.order_status NOT IN ('completed', 'cancelled')
              GROUP BY i.vendor_id, i.id, i.quantity, o.id`)
              .bind(note, profile.id, orderId, order.deliveryStatus),
        db.prepare(`UPDATE orders SET inventory_status='released', updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND delivery_status=? AND inventory_status='committed'
            AND order_status NOT IN ('completed','cancelled')`).bind(orderId, order.deliveryStatus),
      );
    }
    const eventIndex = statements.length;
    statements.push(
      db.prepare(`INSERT INTO delivery_events (order_id, status, actor_profile_id, note, latitude, longitude)
        SELECT id, ?, ?, ?, ?, ? FROM orders
        WHERE id = ? AND delivery_status = ? AND order_status NOT IN ('completed', 'cancelled')`)
        .bind(status, profile.id, eventNote, latitude, longitude, orderId, order.deliveryStatus),
      db.prepare(`UPDATE orders SET delivery_status = ?, order_status = ?,
        payment_status = CASE WHEN ? = 'delivered' AND payment_method = 'cod' THEN 'paid' ELSE payment_status END,
        delivered_at = CASE WHEN ? = 'delivered' THEN COALESCE(delivered_at, CURRENT_TIMESTAMP) ELSE delivered_at END,
        updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND delivery_status = ? AND order_status NOT IN ('completed', 'cancelled')`)
        .bind(status, orderStatusForDeliveryStatus(status), status, status, orderId, order.deliveryStatus),
    );
    // Whoever cancels the order, the rider's job ends with it (only if the cancellation above took effect).
    if (status === "cancelled") {
      statements.push(db.prepare(`UPDATE delivery_assignments SET status='cancelled'
        WHERE order_id=? AND status NOT IN ('delivered','cancelled')
          AND EXISTS (SELECT 1 FROM orders WHERE id=? AND order_status='cancelled')`).bind(orderId, orderId));
    }
    // A returned parcel sent out again is assigned to a rider afresh.
    if (order.deliveryStatus === "delivery_failed" && status === "ready_for_pickup") {
      statements.push(db.prepare(`UPDATE delivery_assignments SET status='cancelled'
        WHERE order_id=? AND status NOT IN ('delivered','cancelled')
          AND EXISTS (SELECT 1 FROM orders WHERE id=? AND delivery_status='ready_for_pickup')`).bind(orderId, orderId));
    }
    if (activeAssignmentId !== null && (profile.role === "delivery" || (profile.role === "admin" && ["delivered", "delivery_failed"].includes(status)))) {
      statements.push(db.prepare(`UPDATE delivery_assignments SET status=?,
        accepted_at=CASE WHEN ? IN ('picked_up','out_for_delivery','delivered') THEN COALESCE(accepted_at,CURRENT_TIMESTAMP) ELSE accepted_at END,
        picked_up_at=CASE WHEN ? IN ('picked_up','out_for_delivery','delivered') THEN COALESCE(picked_up_at,CURRENT_TIMESTAMP) ELSE picked_up_at END,
        delivered_at=CASE WHEN ?='delivered' THEN CURRENT_TIMESTAMP ELSE delivered_at END,
        proof_document_id=CASE WHEN ?='delivered' THEN COALESCE(proof_document_id,?) ELSE proof_document_id END
        WHERE id=? AND status NOT IN ('cancelled')`)
        .bind(status, status, status, status, status, suppliedProofDocumentId, activeAssignmentId));
    }
    if (status === "delivered") {
      statements.push(
        prepareOnlineTaxInvoiceStatement(db, orderId, profile.id),
        db.prepare(`UPDATE orders SET invoice_id=(SELECT id FROM tax_invoices WHERE source_type='online_order' AND source_id=orders.id ORDER BY id DESC LIMIT 1) WHERE id=? AND delivery_status='delivered'`).bind(orderId),
      );
      if (accountingMode.mode === "gl") {
        assertNoLegacyDualPosting(accountingMode.mode, "gl", "online order delivery");
        statements.push(...deliveryGlStatements);
        if (codCollectionMeta) {
          statements.push(
            db.prepare(`
              INSERT INTO cod_collections (
                id, collection_number, order_id, vendor_id, delivery_method, assignment_id, agent_id,
                collected_by_profile_id, accounting_mode, collection_date, expected_amount_paise,
                collected_amount_paise, collection_shortage_paise, remitted_paise, verified_paise,
                shortage_resolved_paise, status, proof_document_id, vendor_journal_entry_id,
                platform_journal_entry_id, idempotency_key
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'gl', ?, ?, ?, 0, 0, 0, 0, ?, ?, ?, ?, ?)
            `).bind(
              codCollectionMeta.id,
              codCollectionMeta.collectionNumber,
              orderId,
              order.vendorId,
              order.deliveryMethod,
              order.deliveryMethod === "urmed" ? activeAssignmentId : null,
              order.deliveryMethod === "urmed" ? activeAssignmentAgentId : null,
              profile.id,
              entryDate,
              codCollectionMeta.expectedAmountPaise,
              codCollectionMeta.collectedAmountPaise,
              codCollectionMeta.status,
              codCollectionMeta.proofDocumentId,
              codCollectionMeta.vendorJournalEntryId,
              codCollectionMeta.platformJournalEntryId,
              `cod:collect:${orderId}`,
            ),
            prepareAccountingAuditStatement(db, {
              entityScope: order.deliveryMethod === "urmed" ? "platform" : "vendor",
              vendorId: order.deliveryMethod === "urmed" ? null : order.vendorId,
              actorProfileId: profile.id,
              action: "cod.collection.recorded",
              targetTable: "cod_collections",
              targetId: codCollectionMeta.id,
              after: {
                collectionNumber: codCollectionMeta.collectionNumber,
                orderId,
                deliveryMethod: order.deliveryMethod,
                agentId: order.deliveryMethod === "urmed" ? activeAssignmentAgentId : null,
                collectedAmountPaise: codCollectionMeta.collectedAmountPaise,
                status: codCollectionMeta.status,
                vendorJournalEntryId: codCollectionMeta.vendorJournalEntryId,
                platformJournalEntryId: codCollectionMeta.platformJournalEntryId,
              },
              reason: `COD cash collected on ${order.orderNumber} (${order.deliveryMethod})`,
              requestId: request.headers.get("cf-ray") ?? "",
            }),
          );
        }
      } else {
        assertNoLegacyDualPosting(accountingMode.mode, "legacy", "online order delivery");
        statements.push(
          db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
            SELECT vendor_id,
              CASE WHEN EXISTS (SELECT 1 FROM ledger_entries cap WHERE cap.reference_type='online_payment_capture' AND cap.reference_id=o.id)
                THEN 'CUSTOMER_ADVANCES' ELSE 'CASH_BANK' END,
              ?, 'Receipt for '||order_number,total_paise,0,'online_order',id,? FROM orders o
            WHERE id=? AND delivery_status='delivered' AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.reference_type='online_order' AND l.reference_id=o.id AND l.account_code IN ('CASH_BANK','CUSTOMER_ADVANCES'))`).bind(entryDate, profile.id, orderId),
          db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
            SELECT vendor_id,'SALES',?,'Sale for '||order_number,0,subtotal_paise,'online_order',id,? FROM orders o
            WHERE id=? AND delivery_status='delivered' AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.reference_type='online_order' AND l.reference_id=o.id AND l.account_code='SALES')`).bind(entryDate, profile.id, orderId),
          db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
            SELECT vendor_id,'GST_PAYABLE',?,'GST for '||order_number,0,tax_paise,'online_order',id,? FROM orders o
            WHERE id=? AND delivery_status='delivered' AND tax_paise>0 AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.reference_type='online_order' AND l.reference_id=o.id AND l.account_code='GST_PAYABLE')`).bind(entryDate, profile.id, orderId),
          db.prepare(`INSERT INTO ledger_entries (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
            SELECT vendor_id,'DELIVERY_INCOME',?,'Delivery income for '||order_number,0,delivery_fee_paise,'online_order',id,? FROM orders o
            WHERE id=? AND delivery_status='delivered' AND delivery_fee_paise>0 AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.reference_type='online_order' AND l.reference_id=o.id AND l.account_code='DELIVERY_INCOME')`).bind(entryDate, profile.id, orderId),
        );
      }
      statements.push(
        db.prepare(`INSERT INTO statutory_register_entries (vendor_id,register_type,serial_number,transaction_date,
          patient_name,patient_address,prescriber_name,prescriber_address,product_id,batch_number,quantity_supplied,
          source_type,source_id,pharmacist_id,retention_until)
          SELECT o.vendor_id,CASE WHEN p.drug_schedule='H1' THEN 'H1' ELSE 'PRESCRIPTION' END,
            o.order_number||'-'||item.id,date('now'),rx.patient_name,rx.patient_address,rx.prescriber_name,
            rx.prescriber_address,item.product_id,item.batch_number,item.quantity,'online_order',o.id,review.pharmacist_id,
            CASE WHEN p.drug_schedule='H1' THEN date('now','+36 months') ELSE date('now','+24 months') END
          FROM orders o JOIN order_items item ON item.order_id=o.id JOIN products p ON p.id=item.product_id
          JOIN prescriptions rx ON rx.id=o.prescription_id
          JOIN prescription_reviews review ON review.id=(SELECT id FROM prescription_reviews r WHERE r.prescription_id=rx.id AND r.decision='approved' ORDER BY r.id DESC LIMIT 1)
          WHERE o.id=? AND o.delivery_status='delivered' AND (p.drug_schedule='H1' OR p.prescription_required=1)
          ON CONFLICT(vendor_id,register_type,serial_number) DO NOTHING`).bind(orderId),
        db.prepare(`INSERT OR IGNORE INTO refill_reminders (customer_profile_id, source_order_id, source_order_item_id,
          vendor_id, product_id, medicine_name, original_quantity, days_supply, due_date, reminder_lead_days,
          status, schedule_source)
          SELECT o.customer_profile_id, o.id, MIN(item.id), o.vendor_id, item.product_id, MIN(item.product_name),
            SUM(item.quantity), 30, date('now', '+30 day'), 3, 'active', 'estimated'
          FROM orders o JOIN order_items item ON item.order_id = o.id
          WHERE o.id = ? AND o.delivery_status = 'delivered'
          GROUP BY o.customer_profile_id, o.id, o.vendor_id, item.product_id`).bind(orderId),
        db.prepare(`INSERT INTO notifications (profile_id, vendor_id, notification_type, severity, title, message,
          reference_type, reference_id)
          SELECT customer_profile_id, vendor_id, 'refill_created', 'info', 'Estimated refill reminder created',
            'Review the estimated 30-day refill date before reordering.', 'order', id
          FROM orders WHERE id = ? AND delivery_status = 'delivered'`).bind(orderId),
      );
    }
    let results: D1Result<unknown>[];
    try {
      results = await db.batch(statements);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        return privateJson({ error: "Delivery state or COD journal already recorded. Refresh and retry.", code: "cod_concurrent_delivery_conflict" }, { status: 409 });
      }
      mapPostingDbError(error);
      throw error;
    }
    if (!results[eventIndex]?.meta.changes) return privateJson({ error: "The order changed. Refresh before taking the next action." }, { status: 409 });

    await appendAuditEvent({ vendorId: order.vendorId, actorProfileId: profile.id, action: `order.${status}`, entityType: "order", entityId: orderId, before: { orderStatus: order.orderStatus, deliveryStatus: order.deliveryStatus }, after: { orderStatus: orderStatusForDeliveryStatus(status), deliveryStatus: status, note, locationProof: locationProof ? { capturedAt: locationProof.capturedAt, accuracy: locationProof.accuracy } : undefined }, requestId: request.headers.get("cf-ray") ?? "" });
    await enqueueTransactionalEmail(db, {
      profileId: order.customerProfileId,
      eventType: "order_status_changed",
      payload: { orderNumber: order.orderNumber, status: workflowStatusLabels[status], refillCreated: status === "delivered" },
      dedupeKey: `order_status:${orderId}:${status}`,
    });
    return privateJson({
      updated: true,
      status,
      label: workflowStatusLabels[status],
      ...(status === "delivered" && order.paymentMethod === "cod" ? { paymentStatus: "paid" } : {}),
      ...(codCollectionMeta ? {
        codCollection: {
          id: codCollectionMeta.id,
          collectionNumber: codCollectionMeta.collectionNumber,
          expectedAmountPaise: codCollectionMeta.expectedAmountPaise,
          collectedAmountPaise: codCollectionMeta.collectedAmountPaise,
          status: codCollectionMeta.status,
          vendorJournalEntryId: codCollectionMeta.vendorJournalEntryId,
          platformJournalEntryId: codCollectionMeta.platformJournalEntryId,
        },
      } : {}),
    });
    });
    return outcome;
  } catch (error) {
    if (error instanceof TrackingRouteError) {
      return privateJson(error.body ?? { error: error.message }, { status: error.status });
    }
    if (error instanceof GlDomainError) {
      return privateJson({ error: error.message }, { status: error.status });
    }
    return errorResponse(error);
  }
}
