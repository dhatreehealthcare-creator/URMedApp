import type { DbClient } from "../../../db/client";
import { withDomainDb } from "../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../lib/auth-server";
import {
  DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS,
  DeliveryLocationProofError,
  deliveryTimestampMs,
  validateDeliveryLocationProof,
} from "../../../lib/delivery-location";

type DeliveryAgentState = {
  id: number;
  vehicleType: string;
  vehicleNumber: string;
  licenceNumber: string;
  availabilityStatus: string;
  currentLatitude: string;
  currentLongitude: string;
  updatedAt: string;
};

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

function privateJson(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

const NOT_YOURS = "This delivery is no longer available";

/** Medicine names and quantities, and the step times, for one delivery the rider already owns. */
type DeliveryExtra = { pharmacyPhone: string; items: Array<{ name: string; quantity: number }>; events: Array<{ status: string; at: string }> };

/**
 * The rider's deliveries. With `?orderId=` it returns that one delivery with its details; the same ownership and
 * cancellation rules apply, so another rider's, a cancelled or an unknown order answers 404.
 */
export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["delivery"]);
    const requested = new URL(request.url).searchParams.get("orderId");
    const orderId = requested === null ? null : Number(requested);
    if (orderId !== null && (!Number.isInteger(orderId) || orderId < 1)) return privateJson({ error: NOT_YOURS }, { status: 404 });
    return await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          const agent = await tx.queryOne<DeliveryAgentState>(
            `
              SELECT id, vehicle_type AS "vehicleType", vehicle_number AS "vehicleNumber",
                licence_number AS "licenceNumber", availability_status AS "availabilityStatus",
                current_latitude AS "currentLatitude", current_longitude AS "currentLongitude",
                updated_at::text AS "updatedAt"
              FROM delivery_agents WHERE profile_id = $1
            `,
            [profile.id],
          );
          if (!agent) return privateJson({ error: "Delivery-agent profile not found" }, { status: 404 });
          const assignmentsRes = await tx.query<Record<string, unknown>>(
            `
              SELECT a.id AS "assignmentId", o.id AS "orderId", o.order_number AS "orderNumber",
                CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.customer_name END AS "customerName",
                CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.customer_phone END AS "customerPhone",
                CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.delivery_address END AS "deliveryAddress",
                CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.latitude END AS "latitude",
                CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.longitude END AS "longitude",
                o.delivery_status AS "deliveryStatus", o.payment_method AS "paymentMethod",
                o.payment_status AS "paymentStatus", o.total_paise AS "totalPaise", v.business_name AS "businessName",
                COALESCE(public_location.label,'') AS "pickupLabel",
                COALESCE(public_location.address,'') AS "pickupAddress",
                COALESCE(public_location.latitude,'') AS "pickupLatitude",
                COALESCE(public_location.longitude,'') AS "pickupLongitude",
                a.status AS "assignmentStatus", a.assigned_at::text AS "assignedAt",
                a.picked_up_at::text AS "pickedUpAt", a.delivered_at::text AS "deliveredAt",
                a.proof_document_id AS "proofDocumentId"
              FROM delivery_assignments a
              JOIN orders o ON o.id = a.order_id
              JOIN vendors v ON v.id = o.vendor_id
              JOIN delivery_agents agent ON agent.id = a.agent_id
              LEFT JOIN vendor_public_locations public_location ON public_location.vendor_id = v.id
                AND public_location.publication_status = 'published' AND public_location.pickup_enabled = TRUE
              WHERE agent.profile_id = $1 AND a.status <> 'cancelled'
                AND o.order_status <> 'cancelled' AND o.delivery_status <> 'cancelled'
                AND ($2::bigint IS NULL OR o.id = $2::bigint)
              ORDER BY CASE a.status WHEN 'delivered' THEN 2 ELSE 1 END, a.id DESC
              LIMIT 100
            `,
            [profile.id, orderId],
          );
          if (orderId !== null) {
            const found = assignmentsRes.rows[0];
            if (!found) return privateJson({ error: NOT_YOURS }, { status: 404 });
            const [store, items, events] = await Promise.all([
              tx.queryOne<{ phone: string }>(
                `SELECT COALESCE(NULLIF(branch.phone, ''), v.phone, '') AS phone FROM orders o JOIN vendors v ON v.id = o.vendor_id
                  LEFT JOIN vendor_branches branch ON branch.id = o.branch_id AND branch.vendor_id = o.vendor_id WHERE o.id = $1`,
                [orderId],
              ),
              tx.query<{ name: string; quantity: number }>("SELECT product_name AS name, quantity FROM order_items WHERE order_id = $1 ORDER BY id", [orderId]),
              tx.query<{ status: string; at: string }>("SELECT status, created_at AS at FROM delivery_events WHERE order_id = $1 ORDER BY created_at, id", [orderId]),
            ]);
            const done = ["delivered", "delivery_failed"].includes(String(found.deliveryStatus));
            const extra: DeliveryExtra = {
              pharmacyPhone: store?.phone ?? "",
              // What was ordered is the customer's business; it goes with their other details once delivered.
              items: done ? [] : items.rows.map((item) => ({ name: item.name, quantity: Number(item.quantity) })),
              events: events.rows.map((event) => ({ status: event.status, at: event.at })),
            };
            return privateJson({
              delivery: {
                ...found,
                assignmentId: Number(found.assignmentId),
                orderId: Number(found.orderId),
                totalPaise: Number(found.totalPaise),
                proofDocumentId: found.proofDocumentId === null ? null : Number(found.proofDocumentId),
                ...extra,
              },
            });
          }
          return privateJson({
            profile: { name: profile.name, email: profile.email },
            agent: {
              vehicleType: agent.vehicleType,
              vehicleNumber: agent.vehicleNumber,
              availabilityStatus: agent.availabilityStatus,
            },
            assignments: assignmentsRes.rows.map((row) => ({
              ...row,
              assignmentId: Number(row.assignmentId),
              orderId: Number(row.orderId),
              totalPaise: Number(row.totalPaise),
              proofDocumentId: row.proofDocumentId === null ? null : Number(row.proofDocumentId),
            })),
          });
        }, { isolationLevel: "repeatable_read", readOnly: true });
      }

      const db = conn as D1Database;
      const agent = await db.prepare(`SELECT id,vehicle_type AS vehicleType,vehicle_number AS vehicleNumber,
        licence_number AS licenceNumber,availability_status AS availabilityStatus,current_latitude AS currentLatitude,
        current_longitude AS currentLongitude,updated_at AS updatedAt
        FROM delivery_agents WHERE profile_id=?`).bind(profile.id).first<DeliveryAgentState>();
      if (!agent) return privateJson({ error: "Delivery-agent profile not found" }, { status: 404 });
      const assignments = await db.prepare(`SELECT a.id AS assignmentId,o.id AS orderId,o.order_number AS orderNumber,
        CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.customer_name END AS customerName,
        CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.customer_phone END AS customerPhone,
        CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.delivery_address END AS deliveryAddress,
        CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.latitude END AS latitude,
        CASE WHEN a.status='delivered' OR o.delivery_status IN ('delivered','cancelled','delivery_failed') OR o.order_status='cancelled' THEN '' ELSE o.longitude END AS longitude,
        o.delivery_status AS deliveryStatus,o.payment_method AS paymentMethod,
        o.payment_status AS paymentStatus,o.total_paise AS totalPaise,v.business_name AS businessName,
        COALESCE(public_location.label,'') AS pickupLabel,
        COALESCE(public_location.address,'') AS pickupAddress,
        COALESCE(public_location.latitude,'') AS pickupLatitude,
        COALESCE(public_location.longitude,'') AS pickupLongitude,
        a.status AS assignmentStatus,a.assigned_at AS assignedAt,a.picked_up_at AS pickedUpAt,a.delivered_at AS deliveredAt,
        a.proof_document_id AS proofDocumentId
        FROM delivery_assignments a JOIN orders o ON o.id=a.order_id JOIN vendors v ON v.id=o.vendor_id
        JOIN delivery_agents agent ON agent.id=a.agent_id
        LEFT JOIN vendor_public_locations public_location ON public_location.vendor_id=v.id
          AND public_location.publication_status='published' AND public_location.pickup_enabled=1
        WHERE agent.profile_id=? AND a.status<>'cancelled'
          AND o.order_status<>'cancelled' AND o.delivery_status<>'cancelled'
          AND (? IS NULL OR o.id=?)
        ORDER BY CASE a.status WHEN 'delivered' THEN 2 ELSE 1 END,a.id DESC LIMIT 100`).bind(profile.id, orderId, orderId).all<Record<string, unknown>>();
      if (orderId !== null) {
        const found = assignments.results[0];
        if (!found) return privateJson({ error: NOT_YOURS }, { status: 404 });
        const [store, items, events] = await Promise.all([
          db.prepare(`SELECT COALESCE(NULLIF(branch.phone,''),v.phone,'') AS phone FROM orders o JOIN vendors v ON v.id=o.vendor_id
            LEFT JOIN vendor_branches branch ON branch.id=o.branch_id AND branch.vendor_id=o.vendor_id WHERE o.id=?`).bind(orderId).first<{ phone: string }>(),
          db.prepare("SELECT product_name AS name,quantity FROM order_items WHERE order_id=? ORDER BY id").bind(orderId).all<{ name: string; quantity: number }>(),
          db.prepare("SELECT status,created_at AS at FROM delivery_events WHERE order_id=? ORDER BY created_at,id").bind(orderId).all<{ status: string; at: string }>(),
        ]);
        const extra: DeliveryExtra = {
          pharmacyPhone: store?.phone ?? "",
          items: ["delivered", "delivery_failed"].includes(String(found.deliveryStatus)) ? [] : items.results.map((item) => ({ name: item.name, quantity: Number(item.quantity) })),
          events: events.results,
        };
        return privateJson({ delivery: { ...found, ...extra } });
      }
      return privateJson({
        profile: { name: profile.name, email: profile.email },
        agent: {
          vehicleType: agent.vehicleType,
          vehicleNumber: agent.vehicleNumber,
          availabilityStatus: agent.availabilityStatus,
        },
        assignments: assignments.results,
      });
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["delivery"]);
    const body = await request.json() as Record<string, unknown>;
    const availability = String(body.availabilityStatus ?? "");
    if (!["available", "online", "offline"].includes(availability)) {
      return privateJson({ error: "A valid availability state is required" }, { status: 400 });
    }
    return await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        const requestId = request.headers.get("cf-ray") ?? "";
        return conn.transaction(async (tx) => {
          const agent = await tx.queryOne<DeliveryAgentState>(
            `
              SELECT id, availability_status AS "availabilityStatus",
                current_latitude AS "currentLatitude", current_longitude AS "currentLongitude",
                updated_at::text AS "updatedAt"
              FROM delivery_agents WHERE profile_id = $1
              FOR UPDATE
            `,
            [profile.id],
          );
          if (!agent) return privateJson({ error: "Delivery-agent profile not found" }, { status: 404 });
          const agentId = Number(agent.id);
          const availabilityChanged = agent.availabilityStatus !== availability;

          if (availability === "offline") {
            if (!availabilityChanged) return privateJson({ updated: false, unchanged: true });
            const updated = await tx.execute(
              `
                UPDATE delivery_agents
                SET availability_status = 'offline',
                    updated_at = GREATEST(updated_at, CURRENT_TIMESTAMP)
                WHERE profile_id = $1 AND availability_status <> 'offline'
              `,
              [profile.id],
            );
            if (!updated.rowCount) {
              return privateJson({ error: "Delivery-agent state changed. Refresh and retry" }, { status: 409 });
            }
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: "delivery_agent.availability",
              entityType: "delivery_agent",
              entityId: agentId,
              before: { availability: agent.availabilityStatus },
              after: { availability: "offline" },
              requestId,
            });
            return privateJson({ updated: true, availabilityStatus: "offline" });
          }

          let proof;
          try {
            proof = validateDeliveryLocationProof(body);
          } catch (error) {
            if (error instanceof DeliveryLocationProofError) return privateJson({ error: error.message }, { status: 400 });
            throw error;
          }
          const previousTimestamp = deliveryTimestampMs(agent.updatedAt);
          if (previousTimestamp && proof.capturedAtMs <= previousTimestamp) {
            return privateJson({ error: "This browser geolocation was already used. Capture a fresh position" }, { status: 409 });
          }
          const elapsedMs = previousTimestamp ? proof.capturedAtMs - previousTimestamp : DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS;
          if (elapsedMs < DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS) {
            const retryAfter = Math.max(1, Math.ceil((DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS - elapsedMs) / 1_000));
            return privateJson({ error: "Location updates are limited to one every 15 seconds" }, {
              status: 429,
              headers: { "Retry-After": String(retryAfter) },
            });
          }

          const updated = await tx.execute(
            `
              UPDATE delivery_agents
              SET availability_status = $1,
                  current_latitude = $2,
                  current_longitude = $3,
                  updated_at = $4::timestamptz
              WHERE profile_id = $5
                AND updated_at < $4::timestamptz
                AND updated_at <= ($4::timestamptz - ($6::bigint * INTERVAL '1 millisecond'))
            `,
            [availability, proof.latitude, proof.longitude, proof.capturedAt, profile.id, DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS],
          );
          if (!updated.rowCount) {
            return privateJson({ error: "Location update was replayed or sent too quickly. Capture a fresh position" }, { status: 409 });
          }
          if (availabilityChanged) {
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: "delivery_agent.availability",
              entityType: "delivery_agent",
              entityId: agentId,
              before: { availability: agent.availabilityStatus },
              after: { availability, source: body.source === "gps_watch" ? "gps_watch" : "browser_geolocation" },
              requestId,
            });
          }
          return privateJson({ updated: true, availabilityStatus: availability });
        });
      }

      const db = conn as D1Database;
      const agent = await db.prepare(`SELECT id,availability_status AS availabilityStatus,
        current_latitude AS currentLatitude,current_longitude AS currentLongitude,updated_at AS updatedAt
        FROM delivery_agents WHERE profile_id=?`).bind(profile.id).first<DeliveryAgentState>();
      if (!agent) return privateJson({ error: "Delivery-agent profile not found" }, { status: 404 });
      const availabilityChanged = agent.availabilityStatus !== availability;

      if (availability === "offline") {
        if (!availabilityChanged) return privateJson({ updated: false, unchanged: true });
        const updated = await db.prepare(`UPDATE delivery_agents SET availability_status='offline',
          updated_at=CASE WHEN julianday(updated_at)>julianday(CURRENT_TIMESTAMP) THEN updated_at ELSE CURRENT_TIMESTAMP END
          WHERE profile_id=? AND availability_status<>'offline'`).bind(profile.id).run();
        if (!updated.meta.changes) return privateJson({ error: "Delivery-agent state changed. Refresh and retry" }, { status: 409 });
        await appendAuditEvent({
          actorProfileId: profile.id,
          action: "delivery_agent.availability",
          entityType: "delivery_agent",
          entityId: agent.id,
          before: { availability: agent.availabilityStatus },
          after: { availability: "offline" },
          requestId: request.headers.get("cf-ray") ?? "",
        });
        return privateJson({ updated: true, availabilityStatus: "offline" });
      }

      let proof;
      try {
        proof = validateDeliveryLocationProof(body);
      } catch (error) {
        if (error instanceof DeliveryLocationProofError) return privateJson({ error: error.message }, { status: 400 });
        throw error;
      }
      const previousTimestamp = deliveryTimestampMs(agent.updatedAt);
      if (previousTimestamp && proof.capturedAtMs <= previousTimestamp) {
        return privateJson({ error: "This browser geolocation was already used. Capture a fresh position" }, { status: 409 });
      }
      const elapsedMs = previousTimestamp ? proof.capturedAtMs - previousTimestamp : DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS;
      if (elapsedMs < DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS) {
        const retryAfter = Math.max(1, Math.ceil((DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS - elapsedMs) / 1_000));
        return privateJson({ error: "Location updates are limited to one every 15 seconds" }, {
          status: 429,
          headers: { "Retry-After": String(retryAfter) },
        });
      }
      const updated = await db.prepare(`UPDATE delivery_agents
        SET availability_status=?,current_latitude=?,current_longitude=?,updated_at=?
        WHERE profile_id=? AND julianday(updated_at)<julianday(?)
          AND julianday(updated_at)<=julianday(?)-(?/86400000.0)`)
        .bind(
          availability, proof.latitude, proof.longitude, proof.capturedAt, profile.id, proof.capturedAt,
          proof.capturedAt, DELIVERY_LOCATION_MIN_UPDATE_INTERVAL_MS,
        ).run();
      if (!updated.meta.changes) {
        return privateJson({ error: "Location update was replayed or sent too quickly. Capture a fresh position" }, { status: 409 });
      }
      if (availabilityChanged) {
        await appendAuditEvent({
          actorProfileId: profile.id,
          action: "delivery_agent.availability",
          entityType: "delivery_agent",
          entityId: agent.id,
          before: { availability: agent.availabilityStatus },
          after: { availability, source: body.source === "gps_watch" ? "gps_watch" : "browser_geolocation" },
          requestId: request.headers.get("cf-ray") ?? "",
        });
      }
      return privateJson({ updated: true, availabilityStatus: availability });
    });
  } catch (error) {
    return errorResponse(error);
  }
}
