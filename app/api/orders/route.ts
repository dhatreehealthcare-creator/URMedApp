import type { DbClient, DbTransaction } from "../../../db/client";
import { deliveryFeePaiseFor } from "../../../lib/delivery-fees";
import { withDomainDb } from "../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../lib/auth-server";
import { asPositiveInteger, orderNumber } from "../../../lib/money";
import { hasTableColumn } from "../../../lib/gl-shared";
import { allocateFefo, calculateGst } from "../../../lib/order-controls";
import { riderSafeOrder } from "../../../lib/rider-privacy";
import { nextDeliveryStatuses, type DeliveryMethod, type WorkflowRole } from "../../../lib/order-workflow";
import { detectStockLedgerCapabilities, insertStockLedgerFromInventoryPg } from "../../../lib/stock-ledger";
import {
  enqueueTransactionalEmailInTransaction,
  prepareTransactionalEmailEnqueueStatement,
} from "../../../lib/transactional-email-outbox";
import { haversineKm, isValidGeoPoint } from "../../../lib/geo";
import {
  createOnlineOrderReservationInTransaction,
  prepareOnlineOrderReservation,
  releaseExpiredReservations,
  reservationExpiresAt,
} from "../../../lib/inventory-reservations";
import { normalizeIndianMobile } from "../../../lib/identity-verification";
import { currentOperationalVendorPredicate } from "../../../lib/operational-vendor";
import { requireVendorPermission } from "../../../lib/vendor-access";

const privateResponseHeaders = { "Cache-Control": "private, no-store" };

async function sha256Hex(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function normalizeCheckoutIdempotencyKey(raw: unknown): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  if (trimmed.length < 8 || trimmed.length > 128) {
    throw new OrderCheckoutRouteError("Idempotency key must be between 8 and 128 characters", 400);
  }
  return trimmed;
}

type ExistingIdempotentOrderRow = {
  id: number;
  orderNumber: string;
  subtotalPaise: number;
  taxPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
  paymentMethod: string;
  prescriptionStatus: string;
  reservationExpiresAt: string | null;
  requestFingerprint: string;
};

function serializeExistingOrderResponse(row: ExistingIdempotentOrderRow) {
  return {
    duplicate: true,
    order: {
      id: Number(row.id),
      orderNumber: row.orderNumber,
      subtotalPaise: Number(row.subtotalPaise),
      taxPaise: Number(row.taxPaise),
      deliveryFeePaise: Number(row.deliveryFeePaise),
      totalPaise: Number(row.totalPaise),
      paymentMethod: row.paymentMethod,
      prescriptionStatus: row.prescriptionStatus,
      reservationExpiresAt: row.reservationExpiresAt,
      requiresPrescriptionReview: row.prescriptionStatus === "pending_review",
    },
  };
}

function isPgClient(value: D1Database | DbClient | DbTransaction): value is DbClient | DbTransaction {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

class OrderCheckoutRouteError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

type OrderItemInput = { inventoryId?: unknown; quantity?: unknown };
type SelectedOffer = {
  inventoryId: number; vendorId: number; branchId?: number | null; productId: number; productName: string; prescriptionRequired: number | boolean;
};
type AllocationBatch = {
  inventoryId: number; productId: number; productName: string; batchNumber: string; expiryDate: string;
  salePricePaise: number; purchasePricePaise: number; gstPercent: number; hsnCode: string;
  availableQuantity: number; quantity: number; freeQuantity: number; reservedFreeQuantity: number;
};
type AllocatedLine = AllocationBatch & {
  allocatedQuantity: number; paidQuantity: number; freeQuantityAllocated: number;
  taxablePaise: number; taxPaise: number; cgstPaise: number; sgstPaise: number;
  igstPaise: number; lineTotalPaise: number; unitCostPaise: number; costPaise: number;
};
type OrderListRow = {
  id: number; orderNumber: string; subtotalPaise: number; taxPaise: number; deliveryFeePaise: number; totalPaise: number;
  paymentMethod: string; paymentStatus: string; deliveryMethod: DeliveryMethod; orderStatus: string; deliveryStatus: string;
  prescriptionId: number | null; prescriptionStatus: string; customerName: string; deliveryAddress: string;
  placeOfSupplyStateCode: string; inventoryStatus: string; reservationExpiresAt: string | null;
  createdAt: string; businessName: string; items: string;
};
type TrackingEventRow = { orderId: number; status: string; note: string; createdAt: string; actorName: string; actorRole: string };

export async function GET(request: Request) {
  try {
    const authenticated = await requireLocalProfile(request, ["customer", "vendor", "admin", "delivery"]);
    const { profile } = authenticated;
    const vendorAccess = profile.role === "vendor"
      ? await requireVendorPermission(request, "sale.write", authenticated)
      : null;
    const orders = await withDomainDb(async (conn) => {
      await releaseExpiredReservations(conn);
      if (isPgClient(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          let clause = "o.customer_profile_id = $1";
          let ownerId: number | null = profile.id;
          if (profile.role === "vendor") {
            clause = "o.vendor_id = $1";
            ownerId = vendorAccess!.vendorId;
          } else if (profile.role === "admin") {
            clause = "1 = $1";
            ownerId = 1;
          } else if (profile.role === "delivery") {
            clause = `o.delivery_method = 'urmed' AND o.order_status <> 'cancelled' AND o.delivery_status <> 'cancelled' AND EXISTS (
              SELECT 1 FROM delivery_assignments assignment
              JOIN delivery_agents agent ON agent.id = assignment.agent_id
              WHERE assignment.order_id = o.id AND agent.profile_id = $1 AND assignment.status <> 'cancelled'
            )`;
            ownerId = profile.id;
          }
          if (!ownerId) return [];

          const [orderResult, eventResult] = await Promise.all([
            tx.query<OrderListRow>(
              `
                SELECT o.id, o.order_number AS "orderNumber", o.subtotal_paise AS "subtotalPaise",
                  o.tax_paise AS "taxPaise", o.delivery_fee_paise AS "deliveryFeePaise", o.total_paise AS "totalPaise",
                  o.payment_method AS "paymentMethod", o.payment_status AS "paymentStatus",
                  o.delivery_method AS "deliveryMethod", o.order_status AS "orderStatus",
                  o.delivery_status AS "deliveryStatus", o.prescription_id AS "prescriptionId",
                  o.prescription_status AS "prescriptionStatus", o.customer_name AS "customerName",
                  o.delivery_address AS "deliveryAddress", o.place_of_supply_state_code AS "placeOfSupplyStateCode",
                  o.inventory_status AS "inventoryStatus", o.reservation_expires_at AS "reservationExpiresAt",
                  o.created_at AS "createdAt", v.business_name AS "businessName",
                  COALESCE((
                    SELECT string_agg(oi.product_name || ' × ' || oi.quantity || ' [' || oi.batch_number || ']', ', ' ORDER BY oi.id)
                    FROM order_items oi WHERE oi.order_id = o.id
                  ), '') AS items
                FROM orders o
                JOIN vendors v ON v.id = o.vendor_id
                WHERE ${clause}
                ORDER BY o.created_at DESC
                LIMIT 100
              `,
              [ownerId],
            ),
            tx.query<TrackingEventRow>(
              `
                SELECT e.order_id AS "orderId", e.status, e.note, e.created_at AS "createdAt",
                  COALESCE(actor.name, 'Medby system') AS "actorName",
                  COALESCE(actor.role, 'system') AS "actorRole"
                FROM delivery_events e
                JOIN orders o ON o.id = e.order_id
                LEFT JOIN account_profiles actor ON actor.id = e.actor_profile_id
                WHERE ${clause}
                ORDER BY e.order_id, e.created_at, e.id
              `,
              [ownerId],
            ),
          ]);
          const eventsByOrder = new Map<number, TrackingEventRow[]>();
          for (const event of eventResult.rows) {
            eventsByOrder.set(event.orderId, [...(eventsByOrder.get(event.orderId) ?? []), event]);
          }
          return orderResult.rows.map((order) => ({
            ...order,
            trackingEvents: eventsByOrder.get(order.id) ?? [],
            nextStatuses: nextDeliveryStatuses({
              role: profile.role as WorkflowRole,
              deliveryMethod: order.deliveryMethod,
              deliveryStatus: order.deliveryStatus,
              orderStatus: order.orderStatus,
              prescriptionStatus: order.prescriptionStatus,
              paymentMethod: order.paymentMethod,
              paymentStatus: order.paymentStatus,
            }),
          }));
        }, { isolationLevel: "repeatable_read", readOnly: true });
      }

      const db = conn as D1Database;
      let clause = "o.customer_profile_id = ?";
      let ownerId: number | string | null = profile.id;
      if (profile.role === "vendor") {
        clause = "o.vendor_id = ?";
        ownerId = vendorAccess!.vendorId;
      } else if (profile.role === "admin") {
        clause = "1 = ?";
        ownerId = 1;
      } else if (profile.role === "delivery") {
        clause = `o.delivery_method = 'urmed' AND o.order_status <> 'cancelled' AND o.delivery_status <> 'cancelled' AND EXISTS (
          SELECT 1 FROM delivery_assignments assignment
          JOIN delivery_agents agent ON agent.id = assignment.agent_id
          WHERE assignment.order_id = o.id AND agent.profile_id = ? AND assignment.status <> 'cancelled'
        )`;
        ownerId = profile.id;
      }
      if (!ownerId) return [];
      const orderResult = await db.prepare(`
        SELECT o.id, o.order_number AS orderNumber, o.subtotal_paise AS subtotalPaise,
          o.tax_paise AS taxPaise, o.delivery_fee_paise AS deliveryFeePaise, o.total_paise AS totalPaise,
          o.payment_method AS paymentMethod, o.payment_status AS paymentStatus,
          o.delivery_method AS deliveryMethod, o.order_status AS orderStatus,
          o.delivery_status AS deliveryStatus, o.prescription_id AS prescriptionId,
          o.prescription_status AS prescriptionStatus, o.customer_name AS customerName,
          o.delivery_address AS deliveryAddress, o.place_of_supply_state_code AS placeOfSupplyStateCode,
          o.inventory_status AS inventoryStatus, o.reservation_expires_at AS reservationExpiresAt,
          o.created_at AS createdAt, v.business_name AS businessName,
          (SELECT group_concat(oi.product_name || ' × ' || oi.quantity || ' [' || oi.batch_number || ']', ', ')
            FROM order_items oi WHERE oi.order_id = o.id) AS items
        FROM orders o JOIN vendors v ON v.id = o.vendor_id
        WHERE ${clause} ORDER BY o.created_at DESC LIMIT 100
      `).bind(ownerId).all<OrderListRow>();
      const eventResult = await db.prepare(`
        SELECT e.order_id AS orderId, e.status, e.note, e.created_at AS createdAt,
          COALESCE(actor.name, 'Medby system') AS actorName, COALESCE(actor.role, 'system') AS actorRole
        FROM delivery_events e JOIN orders o ON o.id = e.order_id
        LEFT JOIN account_profiles actor ON actor.id = e.actor_profile_id
        WHERE ${clause} ORDER BY e.order_id, e.created_at, e.id
      `).bind(ownerId).all<TrackingEventRow>();
      const eventsByOrder = new Map<number, TrackingEventRow[]>();
      for (const event of eventResult.results) eventsByOrder.set(event.orderId, [...(eventsByOrder.get(event.orderId) ?? []), event]);
      return orderResult.results.map((order) => ({
        ...order,
        trackingEvents: eventsByOrder.get(order.id) ?? [],
        nextStatuses: nextDeliveryStatuses({
          role: profile.role as WorkflowRole, deliveryMethod: order.deliveryMethod, deliveryStatus: order.deliveryStatus,
          orderStatus: order.orderStatus, prescriptionStatus: order.prescriptionStatus,
          paymentMethod: order.paymentMethod, paymentStatus: order.paymentStatus,
        }),
      }));
    });
    return Response.json({ orders: profile.role === "delivery" ? orders.map(riderSafeOrder) : orders }, { headers: privateResponseHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const body = await request.json() as Record<string, unknown>;
    const items = Array.isArray(body.items) ? body.items as OrderItemInput[] : [];
    if (!items.length || items.length > 30) return Response.json({ error: "Add at least one stocked medicine" }, { status: 400 });
    const paymentMethod = body.paymentMethod === "cod" ? "cod" : "online";
    const deliveryMethod = ["pickup", "pharmacy", "urmed"].includes(String(body.deliveryMethod)) ? String(body.deliveryMethod) : "urmed";
    const placeOfSupplyStateCode = String(body.placeOfSupplyStateCode ?? "").trim();
    if (!/^\d{2}$/.test(placeOfSupplyStateCode)) return Response.json({ error: "Enter the 2-digit GST state code for the delivery place" }, { status: 400 });
    const customerName = profile.name.trim().slice(0, 120);
    const customerPhone = normalizeIndianMobile(profile.phone);
    if (!customerName || !customerPhone) return Response.json({ error: "A verified customer name and mobile number are required before checkout" }, { status: 409 });
    if (body.customerPhone !== undefined && normalizeIndianMobile(body.customerPhone) !== customerPhone) {
      return Response.json({ error: "Change and re-verify the mobile number in your customer account before checkout" }, { status: 409 });
    }
    const customerAddressId = Number(body.customerAddressId);
    if (!Number.isInteger(customerAddressId) || customerAddressId < 1) return Response.json({ error: "Select a saved delivery address" }, { status: 400 });
    // Optional checkout consent (new review step). When supplied it must be an explicit acceptance; it is recorded in the order.placed audit event.
    let consentRecord: { accepted: true; statement: string; recordedAt: string } | null = null;
    if (body.consent !== undefined && body.consent !== null) {
      const consent = body.consent as { accepted?: unknown; statement?: unknown };
      if (consent.accepted !== true) return Response.json({ error: "Accept the terms to place the order" }, { status: 400 });
      consentRecord = { accepted: true, statement: String(consent.statement ?? "checkout-consent").slice(0, 80), recordedAt: new Date().toISOString() };
    }

    const requestedByInventory = new Map<number, number>();
    try {
      for (const item of items) {
        const inventoryId = asPositiveInteger(item.inventoryId, "Inventory item", 1000000000);
        const quantity = asPositiveInteger(item.quantity, "Quantity", 100);
        requestedByInventory.set(inventoryId, (requestedByInventory.get(inventoryId) ?? 0) + quantity);
      }
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : "Invalid order item payload" },
        { status: 400 },
      );
    }
    if ([...requestedByInventory.values()].some((quantity) => quantity > 100)) return Response.json({ error: "A medicine quantity cannot exceed 100 units" }, { status: 400 });

    let idempotencyKey = "";
    try {
      idempotencyKey = normalizeCheckoutIdempotencyKey(
        body.idempotencyKey ?? request.headers.get("idempotency-key") ?? "",
      );
    } catch (error) {
      if (error instanceof OrderCheckoutRouteError) {
        return Response.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }
    const requestFingerprint = idempotencyKey
      ? await sha256Hex(JSON.stringify({
          customerProfileId: profile.id,
          customerAddressId,
          deliveryMethod,
          paymentMethod,
          placeOfSupplyStateCode,
          prescriptionId: body.prescriptionId ?? null,
          refillReminderId: body.refillReminderId ?? null,
          branchId: body.branchId ?? null,
          items: [...requestedByInventory.entries()].sort((a, b) => a[0] - b[0]),
        }))
      : "";

    const outcome = await withDomainDb(async (conn) => {
      await releaseExpiredReservations(conn);

      if (isPgClient(conn)) {
        const pgOperationalVendor = currentOperationalVendorPredicate("v", { dialect: "postgres" });
        const requestedBranchId = body.branchId !== undefined && body.branchId !== null && String(body.branchId).trim() !== ""
          ? Number(body.branchId)
          : null;
        if (requestedBranchId !== null && (!Number.isInteger(requestedBranchId) || requestedBranchId < 1)) {
          return Response.json({ error: "Selected branchId is invalid" }, { status: 400 });
        }
        const [hasReservedFree, hasOrderItemAlloc, hasReservationAlloc, hasOrderBranch, hasOrderIdempotency, hasPrescriptionBranch, ledgerCaps] = await Promise.all([
          hasTableColumn(conn, "pharmacy_inventory", "reserved_free_quantity"),
          hasTableColumn(conn, "order_items", "paid_quantity"),
          hasTableColumn(conn, "inventory_reservations", "paid_quantity"),
          hasTableColumn(conn, "orders", "branch_id"),
          hasTableColumn(conn, "orders", "idempotency_key"),
          hasTableColumn(conn, "prescriptions", "branch_id"),
          detectStockLedgerCapabilities(conn),
        ]);

        const lookupPgDuplicate = async (tx: DbClient | DbTransaction) => {
          if (!idempotencyKey || !hasOrderIdempotency) return null;
          const existing = await tx.queryOne<ExistingIdempotentOrderRow>(
            `
              SELECT id, order_number AS "orderNumber", subtotal_paise AS "subtotalPaise",
                tax_paise AS "taxPaise", delivery_fee_paise AS "deliveryFeePaise", total_paise AS "totalPaise",
                payment_method AS "paymentMethod", prescription_status AS "prescriptionStatus",
                reservation_expires_at::text AS "reservationExpiresAt",
                COALESCE(request_fingerprint, '') AS "requestFingerprint"
              FROM orders
              WHERE customer_profile_id = $1 AND idempotency_key = $2
              LIMIT 1
            `,
            [profile.id, idempotencyKey],
          );
          if (!existing) return null;
          if (existing.requestFingerprint !== requestFingerprint) {
            throw new OrderCheckoutRouteError("Idempotency-Key was already used for a different order request", 409);
          }
          return serializeExistingOrderResponse(existing);
        };

        try {
          return await (conn as DbClient).transaction(async (tx) => {
            const duplicateResponse = await lookupPgDuplicate(tx);
            if (duplicateResponse) return duplicateResponse;
            const customerAddress = await tx.queryOne<{
              id: number; address: string; latitude: string; longitude: string;
            }>(
              `SELECT id, address, latitude, longitude FROM customer_addresses WHERE id = $1 AND profile_id = $2 LIMIT 1`,
              [customerAddressId, profile.id],
            );
            if (!customerAddress) {
              throw new OrderCheckoutRouteError("The selected delivery address does not belong to this customer", 404);
            }

            const selectedRes = await tx.query<SelectedOffer>(
              `
                SELECT i.id AS "inventoryId", i.vendor_id AS "vendorId", i.branch_id AS "branchId", i.product_id AS "productId",
                  p.name AS "productName", p.prescription_required AS "prescriptionRequired"
                FROM pharmacy_inventory i
                JOIN products p ON p.id = i.product_id
                JOIN vendors v ON v.id = i.vendor_id
                WHERE i.id = ANY($1::bigint[]) AND p.active = TRUE AND ${pgOperationalVendor}
              `,
              [[...requestedByInventory.keys()]],
            );
            const selectedById = new Map(selectedRes.rows.map((row) => [row.inventoryId, row]));
            const selected: Array<SelectedOffer & { requestedQuantity: number }> = [];
            for (const [inventoryId, requestedQuantity] of requestedByInventory) {
              const row = selectedById.get(inventoryId);
              if (!row) {
                throw new OrderCheckoutRouteError("A selected medicine is no longer available", 409);
              }
              selected.push({ ...row, requestedQuantity });
            }
            const vendorId = selected[0].vendorId;
            if (selected.some((row) => row.vendorId !== vendorId)) {
              throw new OrderCheckoutRouteError("Place separate orders for different pharmacies", 400);
            }
            const itemBranchIds = [
              ...new Set(
                selected
                  .map((row) => (row.branchId !== null && row.branchId !== undefined ? Number(row.branchId) : null))
                  .filter((id): id is number => id !== null),
              ),
            ];
            if (itemBranchIds.length > 1) {
              throw new OrderCheckoutRouteError("Place separate orders for items from different pharmacy branches", 400);
            }
            if (requestedBranchId !== null) {
              const validBranch = await tx.queryOne<{ id: number }>(
                `SELECT id FROM vendor_branches WHERE id = $1 AND vendor_id = $2 AND status = 'active' LIMIT 1`,
                [requestedBranchId, vendorId],
              );
              if (!validBranch) {
                throw new OrderCheckoutRouteError("The selected pharmacy branch was not found or is inactive", 404);
              }
              if (itemBranchIds.length === 1 && itemBranchIds[0] !== requestedBranchId) {
                throw new OrderCheckoutRouteError("Selected medicines belong to another pharmacy branch", 400);
              }
            }
            const defaultBranch = hasOrderBranch
              ? await tx.queryOne<{ id: number }>(
                  `SELECT id FROM vendor_branches WHERE vendor_id = $1 AND status = 'active' ORDER BY is_default DESC, id ASC LIMIT 1`,
                  [vendorId],
                )
              : null;
            const resolvedBranchId: number | null = requestedBranchId ?? itemBranchIds[0] ?? (defaultBranch ? Number(defaultBranch.id) : null);
            const isResolvedDefaultBranch = Boolean(defaultBranch && resolvedBranchId !== null && Number(defaultBranch.id) === resolvedBranchId);
            const hasAnyNullSelectedItem = selected.some((row) => row.branchId === null || row.branchId === undefined);
            const allowNullBranchFallback = isResolvedDefaultBranch || (hasAnyNullSelectedItem && requestedBranchId === null);

            const productRequests = new Map<number, { productName: string; quantity: number; prescriptionRequired: boolean }>();
            for (const item of selected) {
              const current = productRequests.get(item.productId);
              productRequests.set(item.productId, {
                productName: item.productName,
                quantity: (current?.quantity ?? 0) + item.requestedQuantity,
                prescriptionRequired: Boolean(item.prescriptionRequired || current?.prescriptionRequired),
              });
            }
            if ([...productRequests.values()].some((item) => item.quantity > 100)) {
              throw new OrderCheckoutRouteError("A medicine quantity cannot exceed 100 units", 400);
            }

            let refillReminderId: number | null = null;
            if (body.refillReminderId !== undefined) {
              refillReminderId = Number(body.refillReminderId);
              if (!Number.isInteger(refillReminderId) || refillReminderId < 1) {
                throw new OrderCheckoutRouteError("Refill reminder is invalid", 400);
              }
              const reminder = await tx.queryOne<{ id: number; vendorId: number; productId: number; status: string }>(
                `
                  SELECT id, vendor_id AS "vendorId", product_id AS "productId", status
                  FROM refill_reminders
                  WHERE id = $1 AND customer_profile_id = $2
                  LIMIT 1
                  FOR UPDATE
                `,
                [refillReminderId, profile.id],
              );
              if (
                !reminder || reminder.vendorId !== vendorId || !productRequests.has(reminder.productId)
                || ["completed", "cancelled"].includes(reminder.status)
              ) {
                throw new OrderCheckoutRouteError("This refill reminder cannot be used for the selected medicine", 409);
              }
            }

            const vendor = await tx.queryOne<{
              gstNumber: string; homeDelivery: boolean | number;
              publicLatitude: string | null; publicLongitude: string | null; publicPickupEnabled: boolean | number | null;
              publicServiceEnabled: boolean | number | null; publicServiceRadiusKm: number | null;
            }>(
              `
                SELECT v.gst_number AS "gstNumber", v.home_delivery AS "homeDelivery",
                  public_location.latitude AS "publicLatitude", public_location.longitude AS "publicLongitude",
                  public_location.pickup_enabled AS "publicPickupEnabled",
                  public_location.service_enabled AS "publicServiceEnabled",
                  public_location.service_radius_km AS "publicServiceRadiusKm"
                FROM vendors v
                LEFT JOIN vendor_public_locations public_location
                  ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
                WHERE v.id = $1 AND ${pgOperationalVendor}
                LIMIT 1
              `,
              [vendorId],
            );
            if (!vendor) {
              throw new OrderCheckoutRouteError("The selected pharmacy is unavailable", 409);
            }
            const sellerStateCode = /^\d{2}/.test(vendor.gstNumber) ? vendor.gstNumber.slice(0, 2) : "";

            const deliveryAddress = customerAddress.address;
            const latitude = customerAddress.latitude;
            const longitude = customerAddress.longitude;
            const lat = Number(latitude);
            const lon = Number(longitude);
            if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
              throw new OrderCheckoutRouteError("Valid delivery latitude and longitude are required", 400);
            }
            const publicServicePoint = {
              latitude: Number(vendor.publicLatitude),
              longitude: Number(vendor.publicLongitude),
            };
            const hasPublishedServicePoint = isValidGeoPoint(publicServicePoint);
            if (deliveryMethod === "pickup" && (!vendor.publicPickupEnabled || !hasPublishedServicePoint)) {
              throw new OrderCheckoutRouteError("Pickup is unavailable until this pharmacy publishes a customer pickup point", 409);
            }
            if (deliveryMethod !== "pickup" && (!vendor.publicServiceEnabled || !hasPublishedServicePoint)) {
              throw new OrderCheckoutRouteError("Delivery is unavailable until this pharmacy publishes a customer service point", 409);
            }
            const serviceRadiusKm = Number(vendor.publicServiceRadiusKm);
            let deliveryDistanceKm = 0;
            if (deliveryMethod !== "pickup") {
              if (deliveryMethod === "pharmacy" && !vendor.homeDelivery) {
                throw new OrderCheckoutRouteError("This pharmacy does not currently offer self-delivery", 409);
              }
              deliveryDistanceKm = haversineKm(publicServicePoint, { latitude: lat, longitude: lon });
              if (deliveryDistanceKm > serviceRadiusKm) {
                throw new OrderCheckoutRouteError("This delivery address is outside the pharmacy service area. Choose pickup or another pharmacy.", 409);
              }
            }

            const requiresPrescription = [...productRequests.values()].some((item) => item.prescriptionRequired);
            let prescriptionId: number | null = null;
            let prescriptionStatus = "not_required";
            if (requiresPrescription) {
              prescriptionId = Number(body.prescriptionId);
              if (!Number.isInteger(prescriptionId) || prescriptionId < 1) {
                throw new OrderCheckoutRouteError("Upload and select a prescription for this medicine", 400);
              }
              const prescription = await tx.queryOne<{ id: number; vendorId: number; status: string }>(
                `
                  SELECT id, vendor_id AS "vendorId", status
                  FROM prescriptions
                  WHERE id = $1 AND customer_profile_id = $2 AND vendor_id = $3 AND status IN ('uploaded', 'approved')
                  LIMIT 1
                  FOR UPDATE
                `,
                [prescriptionId, profile.id, vendorId],
              );
              if (!prescription) {
                throw new OrderCheckoutRouteError("Choose an unused prescription submitted to this pharmacy", 409);
              }
              const usedOrder = await tx.queryOne<{ id: number }>(
                `SELECT id FROM orders WHERE prescription_id = $1 LIMIT 1`,
                [prescriptionId],
              );
              if (usedOrder) {
                throw new OrderCheckoutRouteError("This prescription was already used by another order. Refresh and select another prescription.", 409);
              }
              prescriptionStatus = prescription.status === "approved" ? "approved" : "pending_review";
            }

            // Tier A canonical lock order: lock candidate pharmacy_inventory rows in ascending id order before FEFO allocation
            const lockedBatchesRes = await tx.query<AllocationBatch>(
              `
                SELECT i.id AS "inventoryId", i.product_id AS "productId", p.name AS "productName",
                  i.batch_number AS "batchNumber", i.expiry_date::text AS "expiryDate",
                  i.sale_price_paise AS "salePricePaise",
                  COALESCE(i.purchase_price_paise, 0) AS "purchasePricePaise",
                  i.gst_percent AS "gstPercent", p.hsn_code AS "hsnCode",
                  (i.quantity - i.reserved_quantity) AS "availableQuantity",
                  i.quantity, COALESCE(i.free_quantity, 0) AS "freeQuantity",
                  ${hasReservedFree ? "COALESCE(i.reserved_free_quantity, 0)" : "0"} AS "reservedFreeQuantity"
                FROM pharmacy_inventory i
                JOIN products p ON p.id = i.product_id
                WHERE i.vendor_id = $1 AND i.product_id = ANY($2::bigint[])
                  AND ($3::bigint IS NULL OR ${allowNullBranchFallback ? "COALESCE(i.branch_id, $3) = $3" : "i.branch_id = $3"})
                  AND i.active = TRUE AND p.active = TRUE
                  AND i.quarantine_status = 'available' AND i.expiry_date IS NOT NULL
                  AND i.cold_chain_status IN ('not_applicable', 'within_range')
                  AND i.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                  AND (i.quantity - i.reserved_quantity) > 0
                ORDER BY i.id ASC
                FOR UPDATE OF i
              `,
              [vendorId, [...productRequests.keys()], resolvedBranchId],
            );

            const batchesByProduct = new Map<number, AllocationBatch[]>();
            for (const batch of lockedBatchesRes.rows) {
              const list = batchesByProduct.get(batch.productId) ?? [];
              list.push(batch);
              batchesByProduct.set(batch.productId, list);
            }

            const allocationBatches: Array<AllocationBatch & { allocatedQuantity: number }> = [];
            for (const [productId, productRequest] of productRequests) {
              try {
                allocationBatches.push(...allocateFefo(productRequest.quantity, batchesByProduct.get(productId) ?? []));
              } catch {
                throw new OrderCheckoutRouteError(`${productRequest.productName} does not have enough non-expired FEFO stock`, 409);
              }
            }

            if (!sellerStateCode && allocationBatches.some((line) => line.gstPercent > 0)) {
              throw new OrderCheckoutRouteError("The pharmacy must add a valid GSTIN before selling GST-rated stock", 409);
            }

            const allocatedLines: AllocatedLine[] = allocationBatches.map((line) => {
              const taxablePaise = line.salePricePaise * line.allocatedQuantity;
              const gst = calculateGst(taxablePaise, line.gstPercent, sellerStateCode, placeOfSupplyStateCode);
              const unreservedFree = Math.max(0, Number(line.freeQuantity ?? 0) - Number(line.reservedFreeQuantity ?? 0));
              const unreservedPaid = Math.max(0, Number(line.availableQuantity) - unreservedFree);
              const paidQuantity = Math.min(line.allocatedQuantity, unreservedPaid);
              const freeQuantityAllocated = line.allocatedQuantity - paidQuantity;
              const costPaise = paidQuantity * Number(line.purchasePricePaise ?? 0);
              const unitCostPaise = line.allocatedQuantity > 0
                ? Math.round(costPaise / line.allocatedQuantity)
                : Number(line.purchasePricePaise ?? 0);
              return {
                ...line,
                paidQuantity,
                freeQuantityAllocated,
                taxablePaise,
                ...gst,
                lineTotalPaise: taxablePaise + gst.taxPaise,
                unitCostPaise,
                costPaise,
              };
            });

            const subtotalPaise = allocatedLines.reduce((sum, line) => sum + line.taxablePaise, 0);
            const taxPaise = allocatedLines.reduce((sum, line) => sum + line.taxPaise, 0);
            const deliveryFeePaise = deliveryFeePaiseFor(deliveryMethod as DeliveryMethod);
            const totalPaise = subtotalPaise + taxPaise + deliveryFeePaise;
            const number = orderNumber();
            const reservationExpiry = paymentMethod === "online" ? reservationExpiresAt() : null;
            const pgCheckoutVendor = currentOperationalVendorPredicate("checkout_vendor", { dialect: "postgres" });

            const savedOrder = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO orders (
                  order_number, customer_profile_id, vendor_id, ${hasOrderBranch ? "branch_id, " : ""}${hasOrderIdempotency ? "idempotency_key, request_fingerprint, " : ""}prescription_id,
                  subtotal_paise, tax_paise, delivery_fee_paise, total_paise,
                  payment_method, payment_status, delivery_method, order_status,
                  delivery_status, prescription_status, place_of_supply_state_code,
                  customer_name, customer_phone, delivery_address, latitude, longitude,
                  inventory_status, reservation_expires_at
                )
                SELECT $1, $2, $3, ${hasOrderBranch ? `$${23}::bigint, ` : ""}${hasOrderIdempotency ? `$${hasOrderBranch ? 24 : 23}, $${hasOrderBranch ? 25 : 24}, ` : ""}$4,
                  $5, $6, $7, $8,
                  $9, $10, $11, $12,
                  $13, $14, $15,
                  $16, $17, $18, $19, $20,
                  $21, $22::timestamptz
                FROM vendors checkout_vendor
                WHERE checkout_vendor.id = $3 AND ${pgCheckoutVendor}
                  AND ($4::bigint IS NULL OR EXISTS (
                    SELECT 1 FROM prescriptions eligible_prescription
                    WHERE eligible_prescription.id = $4::bigint
                      AND eligible_prescription.customer_profile_id = $2
                      AND eligible_prescription.vendor_id = $3
                      AND eligible_prescription.status IN ('uploaded', 'approved')
                      AND NOT EXISTS (
                        SELECT 1 FROM orders used_order WHERE used_order.prescription_id = eligible_prescription.id
                      )
                  ))
                RETURNING id
              `,
              [
                number,
                profile.id,
                vendorId,
                prescriptionId,
                subtotalPaise,
                taxPaise,
                deliveryFeePaise,
                totalPaise,
                paymentMethod,
                paymentMethod === "cod" ? "cod_due" : "pending",
                deliveryMethod,
                prescriptionStatus === "pending_review"
                  ? "awaiting_prescription_review"
                  : paymentMethod === "online"
                    ? "awaiting_payment"
                    : "placed",
                prescriptionStatus === "pending_review" ? "pharmacist_review" : "awaiting_confirmation",
                prescriptionStatus,
                placeOfSupplyStateCode,
                customerName,
                customerPhone,
                deliveryAddress,
                latitude,
                longitude,
                paymentMethod === "online" ? "reserved" : "committed",
                reservationExpiry,
                ...(hasOrderBranch ? [resolvedBranchId] : []),
                ...(hasOrderIdempotency ? [idempotencyKey, requestFingerprint] : []),
              ],
            );
            if (!savedOrder) {
              throw new OrderCheckoutRouteError("This prescription was already used by another order. Refresh and select another prescription.", 409);
            }

            for (const line of allocatedLines) {
              const insertedItem = hasOrderItemAlloc
                ? await tx.queryOne<{ id: number }>(
                    `
                      INSERT INTO order_items (
                        order_id, inventory_id, product_id, product_name,
                        batch_number, quantity, paid_quantity, free_quantity,
                        unit_price_paise, gst_percent, hsn_code, expiry_date,
                        taxable_paise, cgst_paise, sgst_paise, igst_paise,
                        discount_paise, line_total_paise, unit_cost_paise, cost_paise
                      )
                      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::date, $13, $14, $15, $16, 0, $17, $18, $19)
                      RETURNING id
                    `,
                    [
                      savedOrder.id,
                      line.inventoryId,
                      line.productId,
                      line.productName,
                      line.batchNumber,
                      line.allocatedQuantity,
                      line.paidQuantity,
                      line.freeQuantityAllocated,
                      line.salePricePaise,
                      line.gstPercent,
                      line.hsnCode,
                      line.expiryDate,
                      line.taxablePaise,
                      line.cgstPaise,
                      line.sgstPaise,
                      line.igstPaise,
                      line.lineTotalPaise,
                      line.unitCostPaise,
                      line.costPaise,
                    ],
                  )
                : await tx.queryOne<{ id: number }>(
                    `
                      INSERT INTO order_items (
                        order_id, inventory_id, product_id, product_name,
                        batch_number, quantity, unit_price_paise, gst_percent, hsn_code, expiry_date,
                        taxable_paise, cgst_paise, sgst_paise, igst_paise,
                        discount_paise, line_total_paise, unit_cost_paise, cost_paise
                      )
                      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12, $13, $14, 0, $15, $16, $17)
                      RETURNING id
                    `,
                    [
                      savedOrder.id,
                      line.inventoryId,
                      line.productId,
                      line.productName,
                      line.batchNumber,
                      line.allocatedQuantity,
                      line.salePricePaise,
                      line.gstPercent,
                      line.hsnCode,
                      line.expiryDate,
                      line.taxablePaise,
                      line.cgstPaise,
                      line.sgstPaise,
                      line.igstPaise,
                      line.lineTotalPaise,
                      line.unitCostPaise,
                      line.costPaise,
                    ],
                  );
              if (!insertedItem) {
                throw new Error("Order item could not be created");
              }

              if (paymentMethod === "online") {
                await createOnlineOrderReservationInTransaction(tx, {
                  orderId: savedOrder.id,
                  orderItemId: insertedItem.id,
                  inventoryId: line.inventoryId,
                  expiresAt: reservationExpiry!,
                  trackPaidFree: hasReservationAlloc && hasOrderItemAlloc,
                });
                if (ledgerCaps.hasGroup2Snapshots) {
                  await insertStockLedgerFromInventoryPg(tx, {
                    vendorId,
                    inventoryId: line.inventoryId,
                    branchId: resolvedBranchId,
                    productId: line.productId,
                    batchNumber: line.batchNumber,
                    movementType: "order_reserve",
                    physicalDelta: 0,
                    reservedDelta: line.allocatedQuantity,
                    referenceType: "order",
                    referenceId: savedOrder.id,
                    reason: "Online order stock reservation",
                    actorProfileId: profile.id,
                  });
                }
              } else {
                const updatedBatch = hasReservedFree
                  ? await tx.queryOne<{ quantity: number; reservedQuantity: number; branchId: number | null; batchNumber: string }>(
                      `
                        UPDATE pharmacy_inventory
                        SET free_quantity = GREATEST(0, free_quantity - $1),
                            quantity = quantity - $2,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = $3 AND active = TRUE AND quarantine_status = 'available'
                          AND expiry_date IS NOT NULL AND expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                          AND (quantity - reserved_quantity) >= $2
                          AND (free_quantity - reserved_free_quantity) >= $1
                          AND ((quantity - free_quantity) - (reserved_quantity - reserved_free_quantity)) >= $4
                        RETURNING quantity, reserved_quantity AS "reservedQuantity", branch_id AS "branchId", batch_number AS "batchNumber"
                      `,
                      [line.freeQuantityAllocated, line.allocatedQuantity, line.inventoryId, line.paidQuantity],
                    )
                  : await tx.queryOne<{ quantity: number; reservedQuantity: number; branchId: number | null; batchNumber: string }>(
                      `
                        UPDATE pharmacy_inventory
                        SET free_quantity = GREATEST(0, free_quantity - GREATEST(0, $1 - GREATEST(quantity - free_quantity, 0))),
                            quantity = quantity - $1,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = $2 AND active = TRUE AND quarantine_status = 'available'
                          AND expiry_date IS NOT NULL AND expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                          AND (quantity - reserved_quantity) >= $1
                        RETURNING quantity, reserved_quantity AS "reservedQuantity", branch_id AS "branchId", batch_number AS "batchNumber"
                      `,
                      [line.allocatedQuantity, line.inventoryId],
                    );
                if (!updatedBatch) {
                  throw new OrderCheckoutRouteError("Stock changed while the order was being placed. Refresh and try again.", 409);
                }
                if (ledgerCaps.hasGroup2Snapshots) {
                  await insertStockLedgerFromInventoryPg(tx, {
                    vendorId,
                    inventoryId: line.inventoryId,
                    branchId: updatedBatch.branchId,
                    productId: line.productId,
                    batchNumber: updatedBatch.batchNumber,
                    movementType: "online_sale",
                    physicalDelta: -line.allocatedQuantity,
                    reservedDelta: 0,
                    referenceType: "order",
                    referenceId: savedOrder.id,
                    reason: "Atomic FEFO allocation",
                    actorProfileId: profile.id,
                    physicalAfter: updatedBatch.quantity,
                    reservedAfter: updatedBatch.reservedQuantity,
                  });
                } else {
                  await tx.execute(
                    `
                      INSERT INTO stock_ledger (
                        vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
                        batch_number, reference_type, reference_id, reason, actor_profile_id
                      )
                      VALUES ($1, $2, $3, 'online_sale', $4, $5, $6, $7, 'order', $8, 'Atomic FEFO allocation', $9)
                    `,
                    [vendorId, updatedBatch.branchId, line.inventoryId, updatedBatch.quantity + line.allocatedQuantity, -line.allocatedQuantity, updatedBatch.quantity, updatedBatch.batchNumber, savedOrder.id, profile.id],
                  );
                }
              }
            }

            await tx.execute(
              `INSERT INTO delivery_events (order_id, status, actor_profile_id, note) VALUES ($1, $2, $3, $4)`,
              [
                savedOrder.id,
                prescriptionStatus === "pending_review" ? "pharmacist_review" : "placed",
                profile.id,
                prescriptionStatus === "pending_review"
                  ? "Prescription received and awaiting pharmacist review"
                  : "Order received by Medby",
              ],
            );

            await enqueueTransactionalEmailInTransaction(tx, {
              profileId: profile.id,
              eventType: "order_placed",
              payload: { orderNumber: number, totalPaise, taxPaise },
              dedupeKey: `order_placed:${number}`,
            });

            if (prescriptionId !== null && resolvedBranchId !== null && hasPrescriptionBranch) {
              await tx.execute(
                `UPDATE prescriptions SET branch_id = COALESCE(branch_id, $1) WHERE id = $2`,
                [resolvedBranchId, prescriptionId],
              );
            }

            if (refillReminderId) {
              const refillUpdated = await tx.queryOne<{ id: number }>(
                `
                  UPDATE refill_reminders
                  SET status = 'completed', repeat_order_id = $1, snoozed_until = NULL, updated_at = CURRENT_TIMESTAMP
                  WHERE id = $2 AND customer_profile_id = $3 AND status NOT IN ('completed', 'cancelled')
                  RETURNING id
                `,
                [savedOrder.id, refillReminderId, profile.id],
              );
              if (!refillUpdated) {
                throw new OrderCheckoutRouteError("This refill reminder cannot be used for the selected medicine", 409);
              }
            }

            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "order.placed",
              entityType: "order",
              entityId: savedOrder.id,
              after: {
                number,
                consent: consentRecord,
                customerAddressId,
                prescriptionId,
                prescriptionStatus,
                refillReminderId,
                subtotalPaise,
                taxPaise,
                totalPaise,
                placeOfSupplyStateCode,
                paymentMethod,
                deliveryMethod,
                deliveryDistanceKm: Number(deliveryDistanceKm.toFixed(3)),
                latitude,
                longitude,
                reservationExpiresAt: reservationExpiry,
                allocations: allocatedLines.map(({ inventoryId, batchNumber, allocatedQuantity }) => ({
                  inventoryId,
                  batchNumber,
                  allocatedQuantity,
                })),
              },
              requestId: request.headers.get("cf-ray") ?? "",
            });

            return {
              order: {
                id: savedOrder.id,
                orderNumber: number,
                subtotalPaise,
                taxPaise,
                deliveryFeePaise,
                totalPaise,
                paymentMethod,
                prescriptionStatus,
                reservationExpiresAt: reservationExpiry,
                requiresPrescriptionReview: prescriptionStatus === "pending_review",
              },
            };
          });
        } catch (error) {
          if (error instanceof OrderCheckoutRouteError) {
            return Response.json({ error: error.message }, { status: error.status });
          }
          if (idempotencyKey && hasOrderIdempotency) {
            try {
              const dup = await lookupPgDuplicate(conn);
              if (dup) return dup;
            } catch (dupError) {
              if (dupError instanceof OrderCheckoutRouteError) {
                return Response.json({ error: dupError.message }, { status: dupError.status });
              }
            }
          }
          const message = error instanceof Error ? error.message : "";
          if (/stock_unavailable|fefo_violation|expired_stock|quarantined_stock|reservation_stock_unavailable|inventory_allocation_bounds_invalid/i.test(message)) {
            return Response.json({ error: "Stock changed while the order was being placed. Refresh and try again." }, { status: 409 });
          }
          throw error;
        }
      }

      const db = conn as D1Database;
      const requestedBranchId = body.branchId !== undefined && body.branchId !== null && String(body.branchId).trim() !== ""
        ? Number(body.branchId)
        : null;
      if (requestedBranchId !== null && (!Number.isInteger(requestedBranchId) || requestedBranchId < 1)) {
        return Response.json({ error: "Selected branchId is invalid" }, { status: 400 });
      }
      const [hasOrderBranch, hasInventoryBranch, hasOrderIdempotency, hasPrescriptionBranch, ledgerCaps] = await Promise.all([
        hasTableColumn(db, "orders", "branch_id"),
        hasTableColumn(db, "pharmacy_inventory", "branch_id"),
        hasTableColumn(db, "orders", "idempotency_key"),
        hasTableColumn(db, "prescriptions", "branch_id"),
        detectStockLedgerCapabilities(db),
      ]);
      const lookupD1Duplicate = async () => {
        if (!idempotencyKey || !hasOrderIdempotency) return null;
        const existing = await db.prepare(`
          SELECT id, order_number AS orderNumber, subtotal_paise AS subtotalPaise,
            tax_paise AS taxPaise, delivery_fee_paise AS deliveryFeePaise, total_paise AS totalPaise,
            payment_method AS paymentMethod, prescription_status AS prescriptionStatus,
            reservation_expires_at AS reservationExpiresAt,
            COALESCE(request_fingerprint, '') AS requestFingerprint
          FROM orders WHERE customer_profile_id = ? AND idempotency_key = ? LIMIT 1
        `).bind(profile.id, idempotencyKey).first<ExistingIdempotentOrderRow>();
        if (!existing) return null;
        if (existing.requestFingerprint !== requestFingerprint) {
          return Response.json({ error: "Idempotency-Key was already used for a different order request" }, { status: 409 });
        }
        return serializeExistingOrderResponse(existing);
      };
      const initialDuplicate = await lookupD1Duplicate();
      if (initialDuplicate) return initialDuplicate;
      const operationalVendor = currentOperationalVendorPredicate("v");
      const customerAddress = await db.prepare(`SELECT id,address,latitude,longitude FROM customer_addresses
        WHERE id=? AND profile_id=? LIMIT 1`).bind(customerAddressId, profile.id).first<{
        id: number; address: string; latitude: string; longitude: string;
      }>();
      if (!customerAddress) return Response.json({ error: "The selected delivery address does not belong to this customer" }, { status: 404 });
      const selected: Array<SelectedOffer & { requestedQuantity: number }> = [];
      for (const [inventoryId, requestedQuantity] of requestedByInventory) {
        const row = await db.prepare(`
          SELECT i.id AS inventoryId, i.vendor_id AS vendorId, ${hasInventoryBranch ? "i.branch_id" : "NULL"} AS branchId,
            i.product_id AS productId, p.name AS productName, p.prescription_required AS prescriptionRequired
          FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
          JOIN vendors v ON v.id = i.vendor_id
          WHERE i.id = ? AND p.active = 1 AND ${operationalVendor} LIMIT 1
        `).bind(inventoryId).first<SelectedOffer>();
        if (!row) return Response.json({ error: "A selected medicine is no longer available" }, { status: 409 });
        selected.push({ ...row, requestedQuantity });
      }
      const vendorId = selected[0].vendorId;
      if (selected.some((row) => row.vendorId !== vendorId)) return Response.json({ error: "Place separate orders for different pharmacies" }, { status: 400 });
      const itemBranchIds = [
        ...new Set(
          selected
            .map((row) => (row.branchId !== null && row.branchId !== undefined ? Number(row.branchId) : null))
            .filter((id): id is number => id !== null),
        ),
      ];
      if (itemBranchIds.length > 1) {
        return Response.json({ error: "Place separate orders for items from different pharmacy branches" }, { status: 400 });
      }
      if (requestedBranchId !== null) {
        const validBranch = await db
          .prepare(`SELECT id FROM vendor_branches WHERE id = ? AND vendor_id = ? AND status = 'active' LIMIT 1`)
          .bind(requestedBranchId, vendorId)
          .first<{ id: number }>();
        if (!validBranch) {
          return Response.json({ error: "The selected pharmacy branch was not found or is inactive" }, { status: 404 });
        }
        if (itemBranchIds.length === 1 && itemBranchIds[0] !== requestedBranchId) {
          return Response.json({ error: "Selected medicines belong to another pharmacy branch" }, { status: 400 });
        }
      }
      const defaultBranch = hasOrderBranch
        ? await db
            .prepare(`SELECT id FROM vendor_branches WHERE vendor_id = ? AND status = 'active' ORDER BY is_default DESC, id ASC LIMIT 1`)
            .bind(vendorId)
            .first<{ id: number }>()
        : null;
      const resolvedBranchId: number | null = requestedBranchId ?? itemBranchIds[0] ?? (defaultBranch ? Number(defaultBranch.id) : null);
      const isResolvedDefaultBranch = Boolean(defaultBranch && resolvedBranchId !== null && Number(defaultBranch.id) === resolvedBranchId);
      const hasAnyNullSelectedItem = selected.some((row) => row.branchId === null || row.branchId === undefined);
      const allowNullBranchFallback = isResolvedDefaultBranch || (hasAnyNullSelectedItem && requestedBranchId === null);

      const productRequests = new Map<number, { productName: string; quantity: number; prescriptionRequired: boolean }>();
      for (const item of selected) {
        const current = productRequests.get(item.productId);
        productRequests.set(item.productId, {
          productName: item.productName,
          quantity: (current?.quantity ?? 0) + item.requestedQuantity,
          prescriptionRequired: Boolean(item.prescriptionRequired || current?.prescriptionRequired),
        });
      }
      if ([...productRequests.values()].some((item) => item.quantity > 100)) return Response.json({ error: "A medicine quantity cannot exceed 100 units" }, { status: 400 });

      let refillReminderId: number | null = null;
      if (body.refillReminderId !== undefined) {
        refillReminderId = Number(body.refillReminderId);
        if (!Number.isInteger(refillReminderId) || refillReminderId < 1) return Response.json({ error: "Refill reminder is invalid" }, { status: 400 });
        const reminder = await db.prepare(`SELECT id, vendor_id AS vendorId, product_id AS productId, status
          FROM refill_reminders WHERE id = ? AND customer_profile_id = ? LIMIT 1`)
          .bind(refillReminderId, profile.id).first<{ id: number; vendorId: number; productId: number; status: string }>();
        if (!reminder || reminder.vendorId !== vendorId || !productRequests.has(reminder.productId)
          || ["completed", "cancelled"].includes(reminder.status)) {
          return Response.json({ error: "This refill reminder cannot be used for the selected medicine" }, { status: 409 });
        }
      }

      const vendor = await db.prepare(`SELECT v.gst_number AS gstNumber, v.home_delivery AS homeDelivery,
        public_location.latitude AS publicLatitude, public_location.longitude AS publicLongitude,
        public_location.pickup_enabled AS publicPickupEnabled,
        public_location.service_enabled AS publicServiceEnabled,
        public_location.service_radius_km AS publicServiceRadiusKm
        FROM vendors v LEFT JOIN vendor_public_locations public_location
          ON public_location.vendor_id = v.id AND public_location.publication_status = 'published'
        WHERE v.id = ? AND ${operationalVendor} LIMIT 1`)
        .bind(vendorId).first<{
          gstNumber: string; homeDelivery: number;
          publicLatitude: string | null; publicLongitude: string | null; publicPickupEnabled: number | null;
          publicServiceEnabled: number | null; publicServiceRadiusKm: number | null;
        }>();
      if (!vendor) return Response.json({ error: "The selected pharmacy is unavailable" }, { status: 409 });
      const sellerStateCode = /^\d{2}/.test(vendor.gstNumber) ? vendor.gstNumber.slice(0, 2) : "";

      const [hasReservedFree, hasOrderItemAlloc, hasReservationAlloc] = await Promise.all([
        hasTableColumn(db, "pharmacy_inventory", "reserved_free_quantity"),
        hasTableColumn(db, "order_items", "paid_quantity"),
        hasTableColumn(db, "inventory_reservations", "paid_quantity"),
      ]);

      const allocationBatches: Array<AllocationBatch & { allocatedQuantity: number }> = [];
      for (const [productId, productRequest] of productRequests) {
        const branchClause = resolvedBranchId !== null
          ? (allowNullBranchFallback ? " AND COALESCE(i.branch_id, ?) = ?" : " AND i.branch_id = ?")
          : "";
        const branchBinds = resolvedBranchId !== null
          ? (allowNullBranchFallback ? [resolvedBranchId, resolvedBranchId] : [resolvedBranchId])
          : [];
        const batches = await db.prepare(`
          SELECT i.id AS inventoryId, i.product_id AS productId, p.name AS productName,
            i.batch_number AS batchNumber, i.expiry_date AS expiryDate, i.sale_price_paise AS salePricePaise,
            COALESCE(i.purchase_price_paise, 0) AS purchasePricePaise,
            i.gst_percent AS gstPercent, p.hsn_code AS hsnCode,
            (i.quantity - i.reserved_quantity) AS availableQuantity,
            i.quantity, COALESCE(i.free_quantity, 0) AS freeQuantity,
            ${hasReservedFree ? "COALESCE(i.reserved_free_quantity, 0)" : "0"} AS reservedFreeQuantity
          FROM pharmacy_inventory i JOIN products p ON p.id = i.product_id
          WHERE i.vendor_id = ? AND i.product_id = ?${branchClause} AND i.active = 1 AND p.active = 1
            AND i.quarantine_status = 'available' AND i.expiry_date IS NOT NULL
            AND i.cold_chain_status IN ('not_applicable','within_range')
            AND date(i.expiry_date) >= date('now') AND (i.quantity - i.reserved_quantity) > 0
          ORDER BY date(i.expiry_date), i.id
        `).bind(vendorId, productId, ...branchBinds).all<AllocationBatch>();
        try {
          allocationBatches.push(...allocateFefo(productRequest.quantity, batches.results));
        } catch {
          return Response.json({ error: `${productRequest.productName} does not have enough non-expired FEFO stock` }, { status: 409 });
        }
      }

      if (!sellerStateCode && allocationBatches.some((line) => line.gstPercent > 0)) {
        return Response.json({ error: "The pharmacy must add a valid GSTIN before selling GST-rated stock" }, { status: 409 });
      }
      const allocatedLines: AllocatedLine[] = allocationBatches.map((line) => {
        const taxablePaise = line.salePricePaise * line.allocatedQuantity;
        const gst = calculateGst(taxablePaise, line.gstPercent, sellerStateCode, placeOfSupplyStateCode);
        const unreservedFree = Math.max(0, Number(line.freeQuantity ?? 0) - Number(line.reservedFreeQuantity ?? 0));
        const unreservedPaid = Math.max(0, Number(line.availableQuantity) - unreservedFree);
        const paidQuantity = Math.min(line.allocatedQuantity, unreservedPaid);
        const freeQuantityAllocated = line.allocatedQuantity - paidQuantity;
        const costPaise = paidQuantity * Number(line.purchasePricePaise ?? 0);
        const unitCostPaise = line.allocatedQuantity > 0
          ? Math.round(costPaise / line.allocatedQuantity)
          : Number(line.purchasePricePaise ?? 0);
        return {
          ...line,
          paidQuantity,
          freeQuantityAllocated,
          taxablePaise,
          ...gst,
          lineTotalPaise: taxablePaise + gst.taxPaise,
          unitCostPaise,
          costPaise,
        };
      });

      const requiresPrescription = [...productRequests.values()].some((item) => item.prescriptionRequired);
      let prescriptionId: number | null = null;
      let prescriptionStatus = "not_required";
      if (requiresPrescription) {
        prescriptionId = Number(body.prescriptionId);
        if (!Number.isInteger(prescriptionId) || prescriptionId < 1) return Response.json({ error: "Upload and select a prescription for this medicine" }, { status: 400 });
        const prescription = await db.prepare(`SELECT id, vendor_id AS vendorId, status FROM prescriptions
          WHERE id = ? AND customer_profile_id = ? AND vendor_id = ? AND status IN ('uploaded', 'approved')
            AND NOT EXISTS (SELECT 1 FROM orders WHERE prescription_id = prescriptions.id) LIMIT 1`)
          .bind(prescriptionId, profile.id, vendorId).first<{ id: number; vendorId: number; status: string }>();
        if (!prescription) return Response.json({ error: "Choose an unused prescription submitted to this pharmacy" }, { status: 409 });
        prescriptionStatus = prescription.status === "approved" ? "approved" : "pending_review";
      }

      const subtotalPaise = allocatedLines.reduce((sum, line) => sum + line.taxablePaise, 0);
      const taxPaise = allocatedLines.reduce((sum, line) => sum + line.taxPaise, 0);
      const deliveryFeePaise = deliveryFeePaiseFor(deliveryMethod as DeliveryMethod);
      const totalPaise = subtotalPaise + taxPaise + deliveryFeePaise;
      const deliveryAddress = customerAddress.address;
      const latitude = customerAddress.latitude;
      const longitude = customerAddress.longitude;
      const lat = Number(latitude); const lon = Number(longitude);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) return Response.json({ error: "Valid delivery latitude and longitude are required" }, { status: 400 });
      const publicServicePoint = {
        latitude: Number(vendor.publicLatitude),
        longitude: Number(vendor.publicLongitude),
      };
      const hasPublishedServicePoint = isValidGeoPoint(publicServicePoint);
      if (deliveryMethod === "pickup" && (!vendor.publicPickupEnabled || !hasPublishedServicePoint)) {
        return Response.json({ error: "Pickup is unavailable until this pharmacy publishes a customer pickup point" }, { status: 409 });
      }
      if (deliveryMethod !== "pickup" && (!vendor.publicServiceEnabled || !hasPublishedServicePoint)) {
        return Response.json({ error: "Delivery is unavailable until this pharmacy publishes a customer service point" }, { status: 409 });
      }
      const serviceRadiusKm = Number(vendor.publicServiceRadiusKm);
      let deliveryDistanceKm = 0;
      if (deliveryMethod !== "pickup") {
        if (deliveryMethod === "pharmacy" && !vendor.homeDelivery) return Response.json({ error: "This pharmacy does not currently offer self-delivery" }, { status: 409 });
        deliveryDistanceKm = haversineKm(publicServicePoint, { latitude: lat, longitude: lon });
        if (deliveryDistanceKm > serviceRadiusKm) {
          return Response.json({ error: "This delivery address is outside the pharmacy service area. Choose pickup or another pharmacy." }, { status: 409 });
        }
      }

      const number = orderNumber();
      const reservationExpiry = paymentMethod === "online" ? reservationExpiresAt() : null;
      const orderInsertCols = [
        "order_number", "customer_profile_id", "vendor_id",
        ...(hasOrderBranch ? ["branch_id"] : []),
        ...(hasOrderIdempotency ? ["idempotency_key", "request_fingerprint"] : []),
        "prescription_id", "subtotal_paise", "tax_paise",
        "delivery_fee_paise", "total_paise", "payment_method", "payment_status", "delivery_method", "order_status",
        "delivery_status", "prescription_status", "place_of_supply_state_code", "customer_name", "customer_phone",
        "delivery_address", "latitude", "longitude", "inventory_status", "reservation_expires_at",
      ];
      const orderInsertBinds = [
        number, profile.id, vendorId,
        ...(hasOrderBranch ? [resolvedBranchId] : []),
        ...(hasOrderIdempotency ? [idempotencyKey, requestFingerprint] : []),
        prescriptionId, subtotalPaise, taxPaise, deliveryFeePaise, totalPaise,
        paymentMethod, paymentMethod === "cod" ? "cod_due" : "pending", deliveryMethod,
        prescriptionStatus === "pending_review" ? "awaiting_prescription_review" : paymentMethod === "online" ? "awaiting_payment" : "placed",
        prescriptionStatus === "pending_review" ? "pharmacist_review" : "awaiting_confirmation", prescriptionStatus,
        placeOfSupplyStateCode, customerName, customerPhone, deliveryAddress, latitude, longitude,
        paymentMethod === "online" ? "reserved" : "committed", reservationExpiry,
        vendorId, prescriptionId, prescriptionId, profile.id, vendorId,
      ];
      const statements = [
        db.prepare(`INSERT INTO orders (${orderInsertCols.join(", ")})
            SELECT ${orderInsertCols.map(() => "?").join(", ")}
            FROM vendors checkout_vendor
            WHERE checkout_vendor.id = ? AND ${currentOperationalVendorPredicate("checkout_vendor")}
              AND (? IS NULL OR EXISTS (SELECT 1 FROM prescriptions eligible_prescription
              WHERE eligible_prescription.id=? AND eligible_prescription.customer_profile_id=?
                AND eligible_prescription.vendor_id=? AND eligible_prescription.status IN ('uploaded','approved')
                AND NOT EXISTS (SELECT 1 FROM orders used_order
                  WHERE used_order.prescription_id=eligible_prescription.id)))`)
          .bind(...orderInsertBinds),
        ...allocatedLines.flatMap((line) => {
          const lineStatements = [
            hasOrderItemAlloc
              ? db.prepare(`INSERT INTO order_items (order_id, inventory_id, product_id, product_name,
                batch_number, quantity, paid_quantity, free_quantity, unit_price_paise, gst_percent, hsn_code, expiry_date, taxable_paise, cgst_paise,
                sgst_paise, igst_paise, discount_paise, line_total_paise, unit_cost_paise, cost_paise)
                SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ? FROM orders WHERE order_number = ?`)
                .bind(line.inventoryId, line.productId, line.productName, line.batchNumber, line.allocatedQuantity,
                  line.paidQuantity, line.freeQuantityAllocated, line.salePricePaise, line.gstPercent, line.hsnCode, line.expiryDate, line.taxablePaise,
                  line.cgstPaise, line.sgstPaise, line.igstPaise, line.lineTotalPaise, line.unitCostPaise, line.costPaise, number)
              : db.prepare(`INSERT INTO order_items (order_id, inventory_id, product_id, product_name,
                batch_number, quantity, unit_price_paise, gst_percent, hsn_code, expiry_date, taxable_paise, cgst_paise,
                sgst_paise, igst_paise, discount_paise, line_total_paise, unit_cost_paise, cost_paise)
                SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ? FROM orders WHERE order_number = ?`)
                .bind(line.inventoryId, line.productId, line.productName, line.batchNumber, line.allocatedQuantity,
                  line.salePricePaise, line.gstPercent, line.hsnCode, line.expiryDate, line.taxablePaise,
                  line.cgstPaise, line.sgstPaise, line.igstPaise, line.lineTotalPaise, line.unitCostPaise, line.costPaise, number),
          ];
          if (paymentMethod === "online") {
            lineStatements.push(prepareOnlineOrderReservation(db, {
              orderNumber: number,
              inventoryId: line.inventoryId,
              expiresAt: reservationExpiry!,
              trackPaidFree: hasReservationAlloc && hasOrderItemAlloc,
            }));
            if (ledgerCaps.hasGroup2Snapshots) {
              lineStatements.push(
                db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, product_id, movement_type,
                  quantity_before, quantity_delta, balance_after,
                  physical_before, physical_after, reserved_before, reserved_after, available_before, available_after,
                  batch_number, reference_type, reference_id, reason, actor_profile_id)
                  SELECT i.vendor_id, COALESCE(i.branch_id, o.branch_id), i.id, i.product_id, 'order_reserve',
                    i.quantity, 0, i.quantity,
                    i.quantity, i.quantity,
                    i.reserved_quantity - ?, i.reserved_quantity,
                    i.quantity - (i.reserved_quantity - ?), i.quantity - i.reserved_quantity,
                    i.batch_number, 'order', o.id, 'Online order stock reservation', o.customer_profile_id
                  FROM pharmacy_inventory i JOIN orders o ON o.order_number = ? WHERE i.id = ?`)
                  .bind(line.allocatedQuantity, line.allocatedQuantity, number, line.inventoryId),
              );
            }
          } else {
            lineStatements.push(
              hasReservedFree
                ? db.prepare(`UPDATE pharmacy_inventory
                SET free_quantity = MAX(0, free_quantity - ?),
                    quantity = quantity - ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND active = 1 AND quarantine_status = 'available'
                  AND expiry_date IS NOT NULL AND date(expiry_date) >= date('now')
                  AND (quantity - reserved_quantity) >= ?
                  AND (free_quantity - reserved_free_quantity) >= ?
                  AND ((quantity - free_quantity) - (reserved_quantity - reserved_free_quantity)) >= ?
                  AND EXISTS (SELECT 1 FROM orders placed_order WHERE placed_order.order_number=?)`)
                    .bind(line.freeQuantityAllocated, line.allocatedQuantity, line.inventoryId,
                      line.allocatedQuantity, line.freeQuantityAllocated, line.paidQuantity, number)
                : db.prepare(`UPDATE pharmacy_inventory
                SET free_quantity = MAX(0, free_quantity - MAX(0, ? - MAX(quantity - free_quantity, 0))),
                    quantity = quantity - ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND active = 1 AND quarantine_status = 'available'
                  AND expiry_date IS NOT NULL AND date(expiry_date) >= date('now')
                  AND (quantity - reserved_quantity) >= ?
                  AND EXISTS (SELECT 1 FROM orders placed_order WHERE placed_order.order_number=?)`)
                    .bind(line.allocatedQuantity, line.allocatedQuantity, line.inventoryId, line.allocatedQuantity, number),
              ledgerCaps.hasGroup2Snapshots
                ? db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, product_id, movement_type,
                    quantity_before, quantity_delta, balance_after,
                    physical_before, physical_after, reserved_before, reserved_after, available_before, available_after,
                    batch_number, reference_type, reference_id, reason, actor_profile_id)
                    SELECT i.vendor_id, i.branch_id, i.id, i.product_id, 'online_sale',
                      i.quantity + ?, ?, i.quantity,
                      i.quantity + ?, i.quantity,
                      i.reserved_quantity, i.reserved_quantity,
                      (i.quantity + ?) - i.reserved_quantity, i.quantity - i.reserved_quantity,
                      i.batch_number, 'order', o.id, 'Atomic FEFO allocation', o.customer_profile_id
                    FROM pharmacy_inventory i JOIN orders o ON o.order_number = ? WHERE i.id = ?`)
                    .bind(line.allocatedQuantity, -line.allocatedQuantity, line.allocatedQuantity, line.allocatedQuantity, number, line.inventoryId)
                : db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
                    batch_number, reference_type, reference_id, reason, actor_profile_id)
                    SELECT i.vendor_id, i.branch_id, i.id, 'online_sale', i.quantity - ?, ?, i.quantity, i.batch_number, 'order', o.id, 'Atomic FEFO allocation', o.customer_profile_id
                    FROM pharmacy_inventory i JOIN orders o ON o.order_number = ? WHERE i.id = ?`)
                    .bind(-line.allocatedQuantity, -line.allocatedQuantity, number, line.inventoryId),
            );
          }
          return lineStatements;
        }),
        db.prepare(`INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
          SELECT id, ?, ?, ? FROM orders WHERE order_number = ?`)
          .bind(prescriptionStatus === "pending_review" ? "pharmacist_review" : "placed", profile.id,
            prescriptionStatus === "pending_review" ? "Prescription received and awaiting pharmacist review" : "Order received by Medby", number),
      ];
      statements.push(prepareTransactionalEmailEnqueueStatement(db, {
        profileId: profile.id,
        eventType: "order_placed",
        payload: { orderNumber: number, totalPaise, taxPaise },
        dedupeKey: `order_placed:${number}`,
        whenPreviousStatementChanged: true,
      }));
      if (prescriptionId !== null && resolvedBranchId !== null && hasPrescriptionBranch) {
        statements.push(
          db.prepare(`UPDATE prescriptions SET branch_id = COALESCE(branch_id, ?) WHERE id = ?
            AND EXISTS (SELECT 1 FROM orders placed_order WHERE placed_order.order_number = ?)`)
            .bind(resolvedBranchId, prescriptionId, number),
        );
      }
      if (refillReminderId) {
        statements.push(db.prepare(`UPDATE refill_reminders SET status = 'completed', repeat_order_id =
          (SELECT id FROM orders WHERE order_number = ?), snoozed_until = NULL, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND customer_profile_id = ? AND status NOT IN ('completed', 'cancelled')
            AND EXISTS (SELECT 1 FROM orders placed_order WHERE placed_order.order_number=?)`)
          .bind(number, refillReminderId, profile.id, number));
      }
      try {
        await db.batch(statements);
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/orders_customer_idempotency_uidx|UNIQUE constraint failed: orders\.customer_profile_id, orders\.idempotency_key/i.test(message)) {
          const dup = await lookupD1Duplicate();
          if (dup) return dup;
        }
        if (/stock_unavailable|fefo_violation|expired_stock|quarantined_stock|reservation_stock_unavailable|inventory_allocation_bounds_invalid/i.test(message)) {
          return Response.json({ error: "Stock changed while the order was being placed. Refresh and try again." }, { status: 409 });
        }
        throw error;
      }
      const savedOrder = await db.prepare("SELECT id FROM orders WHERE order_number = ? LIMIT 1").bind(number).first<{ id: number }>();
      if (!savedOrder) return Response.json({ error: "This prescription was already used by another order. Refresh and select another prescription." }, { status: 409 });

      await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "order.placed", entityType: "order", entityId: savedOrder.id, after: { number, consent: consentRecord, customerAddressId, prescriptionId, prescriptionStatus, refillReminderId, subtotalPaise, taxPaise, totalPaise, placeOfSupplyStateCode, paymentMethod, deliveryMethod, deliveryDistanceKm: Number(deliveryDistanceKm.toFixed(3)), latitude, longitude, reservationExpiresAt: reservationExpiry, allocations: allocatedLines.map(({ inventoryId, batchNumber, allocatedQuantity }) => ({ inventoryId, batchNumber, allocatedQuantity })) }, requestId: request.headers.get("cf-ray") ?? "" });
      return { order: { id: savedOrder.id, orderNumber: number, subtotalPaise, taxPaise, deliveryFeePaise, totalPaise, paymentMethod, prescriptionStatus, reservationExpiresAt: reservationExpiry, requiresPrescriptionReview: prescriptionStatus === "pending_review" } };
    });

    if (outcome instanceof Response) return outcome;
    return Response.json(outcome, { status: "duplicate" in outcome && outcome.duplicate ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
