import type { DbClient, DbTransaction } from "../db/client.ts";
import { hasTableColumn } from "./gl-shared.ts";
import { prepareOrderReservationReleaseStatements } from "./inventory-reservations.ts";
import type { StockLedgerCapabilities } from "./stock-ledger.ts";

export type PrescriptionDb = D1Database | DbClient | DbTransaction;

function isPgRxDb(db: PrescriptionDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export const PRESCRIPTION_STATUS_VALUES = [
  "uploaded",
  "under_review",
  "clarification_required",
  "approved",
  "rejected",
] as const;

export type PrescriptionStatus = (typeof PRESCRIPTION_STATUS_VALUES)[number];

export const PRESCRIPTION_STATUS_LABELS: Record<string, string> = {
  uploaded: "Pending review",
  under_review: "Under Review",
  clarification_required: "Clearer Copy Required",
  approved: "Reviewed & Approved",
  rejected: "Rejected",
};

export function prescriptionFriendlyStatus(status: string): string {
  return PRESCRIPTION_STATUS_LABELS[status] ?? status.replaceAll("_", " ");
}

export const PRESCRIPTION_DASHBOARD_FILTER_STATUSES = [
  "all",
  "actionable",
  "uploaded",
  "under_review",
  "clarification_required",
  "approved",
  "rejected",
] as const;

export type PrescriptionDashboardFilterStatus = (typeof PRESCRIPTION_DASHBOARD_FILTER_STATUSES)[number];

export type PrescriptionDashboardFilters = {
  query: string;
  status: PrescriptionDashboardFilterStatus;
  branchId: number | null;
  orderNumber: string;
  fromDate: string;
  toDate: string;
};

function isValidIsoDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * Parses and normalizes filter parameters for the Group 5 pharmacist review dashboard
 * and customer prescription workspace without trusting unbounded query inputs.
 */
export function parsePrescriptionDashboardFilters(input: URL | URLSearchParams): PrescriptionDashboardFilters {
  const params = input instanceof URL ? input.searchParams : input;
  const rawStatus = (params.get("status") ?? "all").trim();
  const status = (PRESCRIPTION_DASHBOARD_FILTER_STATUSES as readonly string[]).includes(rawStatus)
    ? (rawStatus as PrescriptionDashboardFilterStatus)
    : "all";
  const rawBranch = (params.get("branchId") ?? "").trim();
  const parsedBranch = Number(rawBranch);
  const branchId = rawBranch && Number.isInteger(parsedBranch) && parsedBranch > 0 ? parsedBranch : null;
  const rawFrom = (params.get("from") ?? "").trim();
  const rawTo = (params.get("to") ?? "").trim();
  return {
    query: (params.get("q") ?? "").trim().replace(/\s+/g, " ").slice(0, 100),
    status,
    branchId,
    orderNumber: (params.get("orderNumber") ?? "").trim().replace(/\s+/g, "").slice(0, 60),
    fromDate: isValidIsoDateOnly(rawFrom) ? rawFrom : "",
    toDate: isValidIsoDateOnly(rawTo) ? rawTo : "",
  };
}

/**
 * Computes deterministic elapsed wait indicators for pending prescriptions using recorded timestamps.
 * Does not invent clinical urgency — only reflects elapsed time awaiting review or resubmission.
 */
export function computePrescriptionAgeMetrics(input: {
  createdAt: string;
  lastReplacedAt?: string | null;
  status: string;
  nowMs?: number;
}): {
  ageHours: number;
  ageLabel: string;
  ageingTier: "none" | "recent" | "ageing" | "overdue";
} {
  if (!["uploaded", "under_review", "clarification_required"].includes(input.status)) {
    return { ageHours: 0, ageLabel: "", ageingTier: "none" };
  }
  const referenceIso = input.lastReplacedAt || input.createdAt;
  const parsed = Date.parse(referenceIso.includes("T") ? referenceIso : `${referenceIso.replace(" ", "T")}Z`);
  if (!Number.isFinite(parsed)) {
    return { ageHours: 0, ageLabel: "", ageingTier: "none" };
  }
  const nowMs = input.nowMs ?? Date.now();
  const diffMs = Math.max(0, nowMs - parsed);
  const minutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(hours / 24);
  const ageLabel = days >= 1
    ? `Waiting ${days}d ${hours % 24}h`
    : hours >= 1
      ? `Waiting ${hours}h`
      : `Waiting ${Math.max(1, minutes)}m`;
  const ageingTier = hours >= 24 ? "overdue" : hours >= 12 ? "ageing" : "recent";
  return { ageHours: hours, ageLabel, ageingTier };
}

export function parsePreviousDocumentIds(raw: unknown): number[] {
  if (Array.isArray(raw)) {
    return raw.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  }
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  } catch {
    return [];
  }
}

export function appendPreviousDocumentId(existingRaw: unknown, oldDocumentId: number): number[] {
  const previous = parsePreviousDocumentIds(existingRaw);
  if (Number.isInteger(oldDocumentId) && oldDocumentId > 0 && !previous.includes(oldDocumentId)) {
    previous.push(oldDocumentId);
  }
  return previous.slice(-20);
}

export type PrescriptionCapabilities = {
  hasBranchId: boolean;
  hasAssignedPharmacistId: boolean;
  hasReviewStartedAt: boolean;
  hasReplacementHistory: boolean;
  hasOrderBranchId: boolean;
};

export async function detectPrescriptionCapabilities(db: PrescriptionDb): Promise<PrescriptionCapabilities> {
  const [hasBranchId, hasAssignedPharmacistId, hasReviewStartedAt, hasReplacementHistory, hasOrderBranchId] = await Promise.all([
    hasTableColumn(db, "prescriptions", "branch_id"),
    hasTableColumn(db, "prescriptions", "assigned_pharmacist_id"),
    hasTableColumn(db, "prescriptions", "review_started_at"),
    hasTableColumn(db, "prescriptions", "replaced_count"),
    hasTableColumn(db, "orders", "branch_id"),
  ]);
  return {
    hasBranchId,
    hasAssignedPharmacistId,
    hasReviewStartedAt,
    hasReplacementHistory,
    hasOrderBranchId,
  };
}

export type D1RejectedOrderReleaseRow = {
  orderId: number;
  orderNumber: string;
  inventoryStatus: string;
  reservedRows: Array<{ vendorId: number; inventoryId: number; qty: number }>;
};

/**
 * Prepares D1 statements to release reserved stock OR restore committed COD stock when
 * a pharmacist rejects a linked prescription and cancels the holding order(s).
 * Keeps `inventory_status = 'released'` and writes full Group 2 3-axis `stock_ledger` entries.
 */
export async function prepareD1RejectedPrescriptionOrderStatements(
  db: D1Database,
  input: {
    prescriptionId: number;
    pharmacistProfileId: number;
    reason: string;
    ledgerCaps: StockLedgerCapabilities;
  },
): Promise<{
  statements: D1PreparedStatement[];
  affectedOrderIds: number[];
}> {
  const orders = (
    await db
      .prepare(
        `SELECT id AS orderId, order_number AS orderNumber, inventory_status AS inventoryStatus
         FROM orders
         WHERE prescription_id = ? AND order_status <> 'cancelled'`,
      )
      .bind(input.prescriptionId)
      .all<{ orderId: number; orderNumber: string; inventoryStatus: string }>()
  ).results;

  if (!orders.length) {
    return { statements: [], affectedOrderIds: [] };
  }

  const [hasFreeQuantity, hasOrderItemFree] = await Promise.all([
    hasTableColumn(db, "pharmacy_inventory", "free_quantity"),
    hasTableColumn(db, "order_items", "free_quantity"),
  ]);

  const reason = `Prescription rejected: ${input.reason}`.slice(0, 200);
  const statements: D1PreparedStatement[] = [];
  const affectedOrderIds: number[] = [];

  for (const order of orders) {
    affectedOrderIds.push(order.orderId);
    if (order.inventoryStatus === "reserved") {
      const reservedRows = input.ledgerCaps.hasGroup2Snapshots
        ? (
            await db
              .prepare(
                `SELECT vendor_id AS vendorId, inventory_id AS inventoryId, SUM(quantity) AS qty
                 FROM inventory_reservations
                 WHERE order_id = ? AND status = 'active'
                 GROUP BY vendor_id, inventory_id
                 ORDER BY inventory_id`,
              )
              .bind(order.orderId)
              .all<{ vendorId: number; inventoryId: number; qty: number }>()
          ).results
        : [];
      statements.push(
        ...prepareOrderReservationReleaseStatements(db, {
          orderId: order.orderId,
          status: "released",
          reason,
        }),
      );
      for (const row of reservedRows) {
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
            .bind(
              row.qty,
              row.qty,
              order.orderId,
              reason,
              input.pharmacistProfileId,
              row.inventoryId,
              row.vendorId,
              order.orderId,
              order.orderId,
            ),
        );
      }
    } else if (order.inventoryStatus === "committed") {
      const freeSet = hasFreeQuantity && hasOrderItemFree
        ? `free_quantity = free_quantity + COALESCE((SELECT SUM(item.free_quantity) FROM order_items item WHERE item.order_id = ? AND item.inventory_id = pharmacy_inventory.id), 0),`
        : "";
      const updateStmt = hasFreeQuantity && hasOrderItemFree
        ? db
            .prepare(
              `UPDATE pharmacy_inventory
               SET quantity = quantity + COALESCE((SELECT SUM(item.quantity) FROM order_items item WHERE item.order_id = ? AND item.inventory_id = pharmacy_inventory.id), 0),
                   ${freeSet}
                   updated_at = CURRENT_TIMESTAMP
               WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id = ?)
                 AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND inventory_status = 'committed' AND order_status <> 'cancelled')`,
            )
            .bind(order.orderId, order.orderId, order.orderId, order.orderId)
        : db
            .prepare(
              `UPDATE pharmacy_inventory
               SET quantity = quantity + COALESCE((SELECT SUM(item.quantity) FROM order_items item WHERE item.order_id = ? AND item.inventory_id = pharmacy_inventory.id), 0),
                   updated_at = CURRENT_TIMESTAMP
               WHERE id IN (SELECT inventory_id FROM order_items WHERE order_id = ?)
                 AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND inventory_status = 'committed' AND order_status <> 'cancelled')`,
            )
            .bind(order.orderId, order.orderId, order.orderId);
      statements.push(
        updateStmt,
        input.ledgerCaps.hasGroup2Snapshots
          ? db
              .prepare(
                `INSERT INTO stock_ledger (
                   vendor_id, branch_id, inventory_id, product_id, movement_type,
                   quantity_before, quantity_delta, balance_after,
                   physical_before, physical_after, reserved_before, reserved_after,
                   available_before, available_after, batch_number,
                   reference_type, reference_id, reason, actor_profile_id
                 )
                 SELECT i.vendor_id, i.branch_id, i.id, i.product_id, 'order_cancel_restore',
                   i.quantity - SUM(item.quantity), SUM(item.quantity), i.quantity,
                   i.quantity - SUM(item.quantity), i.quantity,
                   i.reserved_quantity, i.reserved_quantity,
                   (i.quantity - SUM(item.quantity)) - i.reserved_quantity, i.quantity - i.reserved_quantity,
                   i.batch_number, 'order', o.id, ?, ?
                 FROM orders o
                 JOIN order_items item ON item.order_id = o.id
                 JOIN pharmacy_inventory i ON i.id = item.inventory_id
                 WHERE o.id = ? AND o.inventory_status = 'committed' AND o.order_status <> 'cancelled'
                 GROUP BY i.vendor_id, i.branch_id, i.id, i.product_id, i.quantity, i.reserved_quantity, i.batch_number, o.id`,
              )
              .bind(reason, input.pharmacistProfileId, order.orderId)
          : db
              .prepare(
                `INSERT INTO stock_ledger (
                   vendor_id, inventory_id, movement_type, quantity_delta, balance_after,
                   reference_type, reference_id, reason, actor_profile_id
                 )
                 SELECT i.vendor_id, i.id, 'order_cancel_restore', SUM(item.quantity), i.quantity,
                   'order', o.id, ?, ?
                 FROM orders o
                 JOIN order_items item ON item.order_id = o.id
                 JOIN pharmacy_inventory i ON i.id = item.inventory_id
                 WHERE o.id = ? AND o.inventory_status = 'committed' AND o.order_status <> 'cancelled'
                 GROUP BY i.vendor_id, i.id, i.quantity, o.id`,
              )
              .bind(reason, input.pharmacistProfileId, order.orderId),
      );
    }

    statements.push(
      db
        .prepare(
          `INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
           VALUES (?, 'prescription_rejected', ?, ?)`,
        )
        .bind(order.orderId, input.pharmacistProfileId, input.reason.slice(0, 300)),
      db
        .prepare(
          `UPDATE orders
           SET prescription_status = 'rejected',
               order_status = 'cancelled',
               delivery_status = 'cancelled',
               inventory_status = CASE WHEN inventory_status = 'committed' THEN 'released' ELSE inventory_status END,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND order_status <> 'cancelled'`,
        )
        .bind(order.orderId),
    );
  }

  return { statements, affectedOrderIds };
}

export type VerifiedPharmacistRow = {
  id: number;
  fullName: string;
  registrationNumber: string;
};

/**
 * Resolves the active, verified, unexpired pharmacist registration for a vendor staff/owner user.
 * Only verified pharmacists may claim clinical review or issue approval/clarification/rejection decisions.
 */
export async function getVerifiedPharmacistForProfile(
  db: PrescriptionDb,
  vendorId: number,
  profileId: number,
): Promise<VerifiedPharmacistRow | null> {
  if (isPgRxDb(db)) {
    const row = await db.queryOne<{ id: number; fullName: string; registrationNumber: string }>(
      `
        SELECT id, full_name AS "fullName", registration_number AS "registrationNumber"
        FROM pharmacists
        WHERE vendor_id = $1
          AND profile_id = $2
          AND active = TRUE
          AND verification_status = 'verified'
          AND (valid_until IS NULL OR valid_until >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date)
        LIMIT 1
      `,
      [vendorId, profileId],
    );
    return row ? { id: Number(row.id), fullName: row.fullName, registrationNumber: row.registrationNumber ?? "" } : null;
  }
  const row = await db
    .prepare(
      `SELECT id, full_name AS fullName, registration_number AS registrationNumber
       FROM pharmacists
       WHERE vendor_id = ? AND profile_id = ? AND active = 1 AND verification_status = 'verified'
         AND (valid_until IS NULL OR date(valid_until) >= date('now'))
       LIMIT 1`,
    )
    .bind(vendorId, profileId)
    .first<{ id: number; fullName: string; registrationNumber: string }>();
  return row ? { id: Number(row.id), fullName: row.fullName, registrationNumber: row.registrationNumber ?? "" } : null;
}

export type PrescriptionReviewHistoryEntry = {
  id: number;
  decision: string;
  decisionLabel: string;
  notes: string;
  pharmacistId: number;
  pharmacistName: string;
  pharmacistRegNumber: string;
  reviewedAt: string;
};

export type PrescriptionLinkedOrderSummary = {
  id: number;
  orderNumber: string;
  orderStatus: string;
  deliveryStatus: string;
  prescriptionStatus: string;
  paymentMethod: string;
  paymentStatus: string;
  totalPaise: number;
  branchId: number | null;
  branchName: string | null;
  createdAt: string;
};

export type PrescriptionAuditEntry = {
  id: string;
  action: string;
  actionLabel: string;
  actorName: string;
  detail: string;
  createdAt: string;
};

function auditActionLabel(action: string): string {
  switch (action) {
    case "prescription.submitted":
    case "prescription.uploaded":
      return "Uploaded by customer";
    case "prescription.replaced":
    case "prescription.resubmitted":
      return "Replacement document uploaded";
    case "prescription.withdrawn":
      return "Withdrawn before review";
    case "prescription.review_started":
      return "Pharmacist review started";
    case "prescription.approved":
      return "Approved by pharmacist";
    case "prescription.clarification_required":
      return "Clarification requested";
    case "prescription.rejected":
      return "Rejected by pharmacist";
    default:
      return action.replaceAll(".", " ");
  }
}

/**
 * Enriches base prescription rows with chronological pharmacist review history,
 * linked order summaries, audit trail entries, and deterministic ageing metadata.
 */
export async function enrichPrescriptionRecords(
  conn: PrescriptionDb,
  rows: Array<Record<string, unknown>>,
  caps?: PrescriptionCapabilities,
): Promise<Array<Record<string, unknown>>> {
  if (!rows.length) return [];
  const capabilities = caps ?? (await detectPrescriptionCapabilities(conn));
  const ids = rows.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return rows;
  const stringIds = ids.map((id) => String(id));

  const reviewsByRx = new Map<number, PrescriptionReviewHistoryEntry[]>();
  const ordersByRx = new Map<number, PrescriptionLinkedOrderSummary[]>();
  const auditsByRx = new Map<number, PrescriptionAuditEntry[]>();

  if (isPgRxDb(conn)) {
    const placeholders = ids.map((_, idx) => `$${idx + 1}`).join(", ");
    const [reviewRes, orderRes, auditRes] = await Promise.all([
      conn.query<{
        id: number;
        prescriptionId: number;
        decision: string;
        notes: string;
        pharmacistId: number;
        pharmacistName: string;
        pharmacistRegNumber: string;
        reviewedAt: string;
      }>(
        `
          SELECT r.id, r.prescription_id AS "prescriptionId", r.decision, r.notes,
                 r.pharmacist_id AS "pharmacistId", ph.full_name AS "pharmacistName",
                 ph.registration_number AS "pharmacistRegNumber",
                 r.reviewed_at::text AS "reviewedAt"
          FROM prescription_reviews r
          JOIN pharmacists ph ON ph.id = r.pharmacist_id
          WHERE r.prescription_id IN (${placeholders})
          ORDER BY r.reviewed_at ASC, r.id ASC
        `,
        ids,
      ),
      conn.query<{
        id: number;
        prescriptionId: number;
        orderNumber: string;
        orderStatus: string;
        deliveryStatus: string;
        prescriptionStatus: string;
        paymentMethod: string;
        paymentStatus: string;
        totalPaise: number;
        branchId: number | null;
        branchName: string | null;
        createdAt: string;
      }>(
        `
          SELECT o.id, o.prescription_id AS "prescriptionId", o.order_number AS "orderNumber",
                 o.order_status AS "orderStatus", o.delivery_status AS "deliveryStatus",
                 o.prescription_status AS "prescriptionStatus", o.payment_method AS "paymentMethod",
                 o.payment_status AS "paymentStatus", o.total_paise AS "totalPaise",
                 ${capabilities.hasOrderBranchId ? 'o.branch_id AS "branchId", b.name AS "branchName",' : 'NULL::bigint AS "branchId", NULL::text AS "branchName",'}
                 o.created_at::text AS "createdAt"
          FROM orders o
          ${capabilities.hasOrderBranchId ? "LEFT JOIN vendor_branches b ON b.id = o.branch_id" : ""}
          WHERE o.prescription_id IN (${placeholders})
          ORDER BY o.created_at DESC, o.id DESC
        `,
        ids,
      ),
      conn.query<{
        id: number;
        entityId: number;
        action: string;
        actorName: string;
        reason: string;
        createdAt: string;
      }>(
        `
          SELECT ae.id, ae.entity_id AS "entityId", ae.action,
                 COALESCE(ap.name, 'System') AS "actorName",
                 COALESCE(ae.reason, '') AS reason,
                 ae.created_at::text AS "createdAt"
          FROM audit_events ae
          LEFT JOIN account_profiles ap ON ap.id = ae.actor_profile_id
          WHERE ae.entity_type = 'prescription' AND ae.entity_id IN (${placeholders})
          ORDER BY ae.created_at ASC, ae.id ASC
        `,
        stringIds,
      ),
    ]);

    for (const r of reviewRes.rows) {
      const list = reviewsByRx.get(Number(r.prescriptionId)) ?? [];
      list.push({
        id: Number(r.id),
        decision: r.decision,
        decisionLabel: prescriptionFriendlyStatus(r.decision),
        notes: r.notes ?? "",
        pharmacistId: Number(r.pharmacistId),
        pharmacistName: r.pharmacistName,
        pharmacistRegNumber: r.pharmacistRegNumber ?? "",
        reviewedAt: r.reviewedAt,
      });
      reviewsByRx.set(Number(r.prescriptionId), list);
    }
    for (const o of orderRes.rows) {
      const list = ordersByRx.get(Number(o.prescriptionId)) ?? [];
      list.push({
        id: Number(o.id),
        orderNumber: o.orderNumber,
        orderStatus: o.orderStatus,
        deliveryStatus: o.deliveryStatus,
        prescriptionStatus: o.prescriptionStatus,
        paymentMethod: o.paymentMethod,
        paymentStatus: o.paymentStatus,
        totalPaise: Number(o.totalPaise ?? 0),
        branchId: o.branchId === null ? null : Number(o.branchId),
        branchName: o.branchName ?? null,
        createdAt: o.createdAt,
      });
      ordersByRx.set(Number(o.prescriptionId), list);
    }
    for (const ae of auditRes.rows) {
      const list = auditsByRx.get(Number(ae.entityId)) ?? [];
      list.push({
        id: `audit-${ae.id}`,
        action: ae.action,
        actionLabel: auditActionLabel(ae.action),
        actorName: ae.actorName,
        detail: ae.reason ?? "",
        createdAt: ae.createdAt,
      });
      auditsByRx.set(Number(ae.entityId), list);
    }
  } else {
    const placeholders = ids.map(() => "?").join(", ");
    const [reviewRes, orderRes, auditRes] = await Promise.all([
      conn
        .prepare(
          `SELECT r.id, r.prescription_id AS prescriptionId, r.decision, r.notes,
                  r.pharmacist_id AS pharmacistId, ph.full_name AS pharmacistName,
                  ph.registration_number AS pharmacistRegNumber, r.reviewed_at AS reviewedAt
           FROM prescription_reviews r
           JOIN pharmacists ph ON ph.id = r.pharmacist_id
           WHERE r.prescription_id IN (${placeholders})
           ORDER BY r.reviewed_at ASC, r.id ASC`,
        )
        .bind(...ids)
        .all<{
          id: number;
          prescriptionId: number;
          decision: string;
          notes: string;
          pharmacistId: number;
          pharmacistName: string;
          pharmacistRegNumber: string;
          reviewedAt: string;
        }>(),
      conn
        .prepare(
          `SELECT o.id, o.prescription_id AS prescriptionId, o.order_number AS orderNumber,
                  o.order_status AS orderStatus, o.delivery_status AS deliveryStatus,
                  o.prescription_status AS prescriptionStatus, o.payment_method AS paymentMethod,
                  o.payment_status AS paymentStatus, o.total_paise AS totalPaise,
                  ${capabilities.hasOrderBranchId ? "o.branch_id AS branchId, b.name AS branchName," : "NULL AS branchId, NULL AS branchName,"}
                  o.created_at AS createdAt
           FROM orders o
           ${capabilities.hasOrderBranchId ? "LEFT JOIN vendor_branches b ON b.id = o.branch_id" : ""}
           WHERE o.prescription_id IN (${placeholders})
           ORDER BY o.created_at DESC, o.id DESC`,
        )
        .bind(...ids)
        .all<{
          id: number;
          prescriptionId: number;
          orderNumber: string;
          orderStatus: string;
          deliveryStatus: string;
          prescriptionStatus: string;
          paymentMethod: string;
          paymentStatus: string;
          totalPaise: number;
          branchId: number | null;
          branchName: string | null;
          createdAt: string;
        }>(),
      conn
        .prepare(
          `SELECT ae.id, ae.entity_id AS entityId, ae.action,
                  COALESCE(ap.name, 'System') AS actorName,
                  COALESCE(ae.reason, '') AS reason,
                  ae.created_at AS createdAt
           FROM audit_events ae
           LEFT JOIN account_profiles ap ON ap.id = ae.actor_profile_id
           WHERE ae.entity_type = 'prescription' AND ae.entity_id IN (${placeholders})
           ORDER BY ae.created_at ASC, ae.id ASC`,
        )
        .bind(...stringIds)
        .all<{
          id: number;
          entityId: number;
          action: string;
          actorName: string;
          reason: string;
          createdAt: string;
        }>(),
    ]);

    for (const r of reviewRes.results) {
      const list = reviewsByRx.get(Number(r.prescriptionId)) ?? [];
      list.push({
        id: Number(r.id),
        decision: r.decision,
        decisionLabel: prescriptionFriendlyStatus(r.decision),
        notes: r.notes ?? "",
        pharmacistId: Number(r.pharmacistId),
        pharmacistName: r.pharmacistName,
        pharmacistRegNumber: r.pharmacistRegNumber ?? "",
        reviewedAt: r.reviewedAt,
      });
      reviewsByRx.set(Number(r.prescriptionId), list);
    }
    for (const o of orderRes.results) {
      const list = ordersByRx.get(Number(o.prescriptionId)) ?? [];
      list.push({
        id: Number(o.id),
        orderNumber: o.orderNumber,
        orderStatus: o.orderStatus,
        deliveryStatus: o.deliveryStatus,
        prescriptionStatus: o.prescriptionStatus,
        paymentMethod: o.paymentMethod,
        paymentStatus: o.paymentStatus,
        totalPaise: Number(o.totalPaise ?? 0),
        branchId: o.branchId === null ? null : Number(o.branchId),
        branchName: o.branchName ?? null,
        createdAt: o.createdAt,
      });
      ordersByRx.set(Number(o.prescriptionId), list);
    }
    for (const ae of auditRes.results) {
      const list = auditsByRx.get(Number(ae.entityId)) ?? [];
      list.push({
        id: `audit-${ae.id}`,
        action: ae.action,
        actionLabel: auditActionLabel(ae.action),
        actorName: ae.actorName,
        detail: ae.reason ?? "",
        createdAt: ae.createdAt,
      });
      auditsByRx.set(Number(ae.entityId), list);
    }
  }

  const nowMs = Date.now();
  return rows.map((row) => {
    const id = Number(row.id);
    const status = String(row.status ?? "uploaded");
    const createdAt = String(row.createdAt ?? "");
    const lastReplacedAt = row.lastReplacedAt ? String(row.lastReplacedAt) : null;
    const age = computePrescriptionAgeMetrics({ createdAt, lastReplacedAt, status, nowMs });
    const reviewHistory = reviewsByRx.get(id) ?? [];
    const linkedOrders = ordersByRx.get(id) ?? [];
    const auditEvents = auditsByRx.get(id) ?? [];
    const primaryOrder = linkedOrders[0] ?? null;
    const effectiveBranchId =
      row.branchId !== null && row.branchId !== undefined
        ? Number(row.branchId)
        : (primaryOrder?.branchId ?? null);
    const effectiveBranchName =
      (typeof row.branchName === "string" && row.branchName)
        ? row.branchName
        : (primaryOrder?.branchName ?? null);

    // Build chronological audit timeline uniting audit_events + review notes (no PII / document contents)
    const reviewNotesByActionTime = new Map<string, string>();
    for (const rev of reviewHistory) {
      reviewNotesByActionTime.set(`prescription.${rev.decision}:${rev.reviewedAt}`, rev.notes);
    }
    const auditTimeline: PrescriptionAuditEntry[] = auditEvents.length
      ? auditEvents.map((ae) => ({
          ...ae,
          detail: ae.detail || reviewNotesByActionTime.get(`${ae.action}:${ae.createdAt}`) || "",
        }))
      : [
          {
            id: `submitted-${id}`,
            action: "prescription.submitted",
            actionLabel: "Submitted by customer",
            actorName: String(row.customerName ?? row.patientName ?? "Customer"),
            detail: "",
            createdAt,
          },
          ...reviewHistory.map((rev) => ({
            id: `review-${rev.id}`,
            action: `prescription.${rev.decision}`,
            actionLabel: rev.decisionLabel,
            actorName: `${rev.pharmacistName}${rev.pharmacistRegNumber ? ` (${rev.pharmacistRegNumber})` : ""}`,
            detail: rev.notes,
            createdAt: rev.reviewedAt,
          })),
        ];

    return {
      ...row,
      branchId: effectiveBranchId,
      branchName: effectiveBranchName,
      assignedPharmacistId:
        row.assignedPharmacistId !== null && row.assignedPharmacistId !== undefined
          ? Number(row.assignedPharmacistId)
          : null,
      assignedPharmacistName: row.assignedPharmacistName ? String(row.assignedPharmacistName) : null,
      reviewStartedAt: row.reviewStartedAt ? String(row.reviewStartedAt) : null,
      replacedCount: Number(row.replacedCount ?? 0),
      lastReplacedAt,
      previousDocumentIds: parsePreviousDocumentIds(row.previousDocumentIdsJson),
      previousDocumentIdsJson: undefined,
      ageHours: age.ageHours,
      ageLabel: age.ageLabel,
      ageingTier: age.ageingTier,
      reviewHistory,
      linkedOrders,
      auditTimeline,
    };
  });
}

export type PrescriptionQueueSummary = {
  total: number;
  uploaded: number;
  under_review: number;
  clarification_required: number;
  approved: number;
  rejected: number;
  actionable: number;
};

export function summarizePrescriptionQueue(
  rows: Array<Record<string, unknown>>,
): PrescriptionQueueSummary {
  const summary: PrescriptionQueueSummary = {
    total: 0,
    uploaded: 0,
    under_review: 0,
    clarification_required: 0,
    approved: 0,
    rejected: 0,
    actionable: 0,
  };
  for (const row of rows) {
    const status = String(row.status ?? "");
    if (status === "cancelled") continue;
    summary.total += 1;
    if (status === "uploaded") summary.uploaded += 1;
    else if (status === "under_review") summary.under_review += 1;
    else if (status === "clarification_required") summary.clarification_required += 1;
    else if (status === "approved") summary.approved += 1;
    else if (status === "rejected") summary.rejected += 1;
    if (status === "uploaded" || status === "under_review" || status === "clarification_required") {
      summary.actionable += 1;
    }
  }
  return summary;
}

export function applyPrescriptionDashboardFilters(
  rows: Array<Record<string, unknown>>,
  filters: PrescriptionDashboardFilters,
): Array<Record<string, unknown>> {
  const qLower = filters.query.toLowerCase();
  const orderLower = filters.orderNumber.toLowerCase();
  return rows.filter((row) => {
    const status = String(row.status ?? "");
    if (status === "cancelled") return false;
    if (filters.status === "actionable") {
      if (!["uploaded", "under_review", "clarification_required"].includes(status)) return false;
    } else if (filters.status !== "all" && status !== filters.status) {
      return false;
    }
    if (filters.branchId !== null && Number(row.branchId ?? 0) !== filters.branchId) {
      return false;
    }
    if (orderLower) {
      const orderNums = String(row.orderNumbers ?? "").toLowerCase();
      const linked = Array.isArray(row.linkedOrders)
        ? row.linkedOrders.some((o) => String((o as { orderNumber?: unknown }).orderNumber ?? "").toLowerCase().includes(orderLower))
        : false;
      if (!orderNums.includes(orderLower) && !linked) return false;
    }
    const createdDay = String(row.createdAt ?? "").slice(0, 10);
    if (filters.fromDate && createdDay && createdDay < filters.fromDate) return false;
    if (filters.toDate && createdDay && createdDay > filters.toDate) return false;
    if (qLower) {
      const haystack = [
        row.prescriptionNumber,
        row.patientName,
        row.prescriberName,
        row.customerName,
        row.orderNumbers,
        row.serialNumber,
        row.branchName,
        row.documentName,
      ]
        .filter(Boolean)
        .map((val) => String(val).toLowerCase())
        .join(" ");
      if (!haystack.includes(qLower)) return false;
    }
    return true;
  });
}
