import type { DbClient, DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import {
  applyInventoryAdjustment,
  completeInventoryCount,
  InventoryAdjustmentError,
} from "../../../../lib/inventory-adjustments";
import { requireVendorPermission } from "../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../lib/vendor-branches";

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

async function loadReconciliation(conn: D1Database | DbQueryable, vendorId: number, branchId: number) {
  if (isPgQueryable(conn)) {
    const runRead = async (tx: DbClient | DbQueryable) => {
      const [summary, inventory, reasons, adjustments, counts] = await Promise.all([
        tx.queryOne(
          `
            SELECT
              COUNT(*) AS "totalBatches",
              COALESCE(SUM(CASE WHEN last_counted_at IS NULL THEN 1 ELSE 0 END), 0) AS "neverCounted",
              COALESCE(SUM(CASE WHEN last_counted_at >= (NOW() - INTERVAL '30 days') THEN 1 ELSE 0 END), 0) AS "countedLast30Days",
              COALESCE(SUM(CASE WHEN reserved_quantity > quantity THEN 1 ELSE 0 END), 0) AS "reservationConflicts",
              COALESCE(SUM(CASE WHEN latest.balance_after IS NOT NULL AND latest.balance_after <> inventory.quantity THEN 1 ELSE 0 END), 0) AS "ledgerMismatches"
            FROM pharmacy_inventory inventory
            LEFT JOIN stock_ledger latest ON latest.id = (
              SELECT ledger.id FROM stock_ledger ledger
              WHERE ledger.vendor_id = inventory.vendor_id AND ledger.inventory_id = inventory.id
              ORDER BY ledger.id DESC LIMIT 1
            )
            WHERE inventory.vendor_id = $1 AND inventory.active = TRUE
              AND COALESCE(inventory.branch_id, $2) = $2
          `,
          [vendorId, branchId],
        ),
        tx.query(
          `
            SELECT inventory.id, inventory.branch_id AS "branchId", product.name AS "productName", inventory.batch_number AS "batchNumber",
              inventory.expiry_date AS "expiryDate", inventory.quantity,
              inventory.reserved_quantity AS "reservedQuantity",
              inventory.quantity - inventory.reserved_quantity AS "availableQuantity",
              inventory.last_counted_at AS "lastCountedAt",
              (SELECT ledger.balance_after FROM stock_ledger ledger
                WHERE ledger.vendor_id = inventory.vendor_id AND ledger.inventory_id = inventory.id
                ORDER BY ledger.id DESC LIMIT 1) AS "ledgerBalance"
            FROM pharmacy_inventory inventory
            JOIN products product ON product.id = inventory.product_id
            WHERE inventory.vendor_id = $1 AND inventory.active = TRUE
              AND COALESCE(inventory.branch_id, $2) = $2
            ORDER BY CASE WHEN inventory.last_counted_at IS NULL THEN 0 ELSE 1 END,
              inventory.last_counted_at ASC NULLS FIRST, product.name, inventory.id
            LIMIT 300
          `,
          [vendorId, branchId],
        ),
        tx.query(
          `
            SELECT code, label, direction, requires_notes AS "requiresNotes"
            FROM inventory_adjustment_reason_codes
            WHERE active = TRUE AND code <> 'cycle_count_variance'
            ORDER BY sort_order, code
          `,
        ),
        tx.query(
          `
            SELECT adjustment.id, adjustment.adjustment_number AS "adjustmentNumber",
              adjustment.source_type AS "sourceType", adjustment.reason_code AS "reasonCode",
              adjustment.reason_label AS "reasonLabel", adjustment.quantity_before AS "quantityBefore",
              adjustment.quantity_delta AS "quantityDelta", adjustment.balance_after AS "balanceAfter",
              adjustment.reserved_quantity_snapshot AS "reservedQuantitySnapshot",
              adjustment.notes, adjustment.created_at AS "createdAt",
              inventory.batch_number AS "batchNumber", product.name AS "productName", actor.name AS "actorName"
            FROM inventory_adjustments adjustment
            JOIN pharmacy_inventory inventory ON inventory.id = adjustment.inventory_id
            JOIN products product ON product.id = inventory.product_id
            JOIN account_profiles actor ON actor.id = adjustment.created_by_profile_id
            WHERE adjustment.vendor_id = $1 AND inventory.vendor_id = $1
              AND COALESCE(inventory.branch_id, $2) = $2
            ORDER BY adjustment.id DESC
            LIMIT 100
          `,
          [vendorId, branchId],
        ),
        tx.query(
          `
            SELECT session.id, session.session_number AS "sessionNumber",
              session.scope_label AS "scopeLabel", session.notes, session.status,
              session.line_count AS "lineCount", session.variance_line_count AS "varianceLineCount",
              session.net_variance_quantity AS "netVarianceQuantity",
              session.completed_at AS "completedAt", actor.name AS "actorName"
            FROM inventory_count_sessions session
            JOIN account_profiles actor ON actor.id = session.completed_by_profile_id
            WHERE session.vendor_id = $1
            ORDER BY session.id DESC
            LIMIT 50
          `,
          [vendorId],
        ),
      ]);
      return {
        summary: summary ?? { totalBatches: 0, neverCounted: 0, countedLast30Days: 0, reservationConflicts: 0, ledgerMismatches: 0 },
        inventory: inventory.rows,
        reasons: reasons.rows,
        adjustments: adjustments.rows,
        counts: counts.rows,
      };
    };
    if ("isTransaction" in conn && conn.isTransaction === true) {
      return runRead(conn);
    }
    return (conn as DbClient).transaction(runRead, { isolationLevel: "repeatable_read", readOnly: true });
  }

  const db = conn as D1Database;
  const [summary, inventory, reasons, adjustments, counts] = await Promise.all([
    db.prepare(`SELECT
      COUNT(*) AS totalBatches,
      COALESCE(SUM(CASE WHEN last_counted_at IS NULL THEN 1 ELSE 0 END), 0) AS neverCounted,
      COALESCE(SUM(CASE WHEN datetime(last_counted_at) >= datetime('now','-30 day') THEN 1 ELSE 0 END), 0) AS countedLast30Days,
      COALESCE(SUM(CASE WHEN reserved_quantity > quantity THEN 1 ELSE 0 END), 0) AS reservationConflicts,
      COALESCE(SUM(CASE WHEN latest.balance_after IS NOT NULL AND latest.balance_after <> inventory.quantity THEN 1 ELSE 0 END), 0) AS ledgerMismatches
      FROM pharmacy_inventory inventory
      LEFT JOIN stock_ledger latest ON latest.id = (
        SELECT ledger.id FROM stock_ledger ledger WHERE ledger.vendor_id = inventory.vendor_id
          AND ledger.inventory_id = inventory.id ORDER BY ledger.id DESC LIMIT 1)
      WHERE inventory.vendor_id = ? AND inventory.active = 1 AND COALESCE(inventory.branch_id, ?) = ?`).bind(vendorId, branchId, branchId).first(),
    db.prepare(`SELECT inventory.id, inventory.branch_id AS branchId, product.name AS productName, inventory.batch_number AS batchNumber,
        inventory.expiry_date AS expiryDate, inventory.quantity,
        inventory.reserved_quantity AS reservedQuantity,
        inventory.quantity - inventory.reserved_quantity AS availableQuantity,
        inventory.last_counted_at AS lastCountedAt,
        (SELECT ledger.balance_after FROM stock_ledger ledger
          WHERE ledger.vendor_id = inventory.vendor_id AND ledger.inventory_id = inventory.id
          ORDER BY ledger.id DESC LIMIT 1) AS ledgerBalance
      FROM pharmacy_inventory inventory JOIN products product ON product.id = inventory.product_id
      WHERE inventory.vendor_id = ? AND inventory.active = 1 AND COALESCE(inventory.branch_id, ?) = ?
      ORDER BY CASE WHEN inventory.last_counted_at IS NULL THEN 0 ELSE 1 END,
        datetime(inventory.last_counted_at), product.name, inventory.id LIMIT 300`).bind(vendorId, branchId, branchId).all(),
    db.prepare(`SELECT code, label, direction, requires_notes AS requiresNotes
      FROM inventory_adjustment_reason_codes WHERE active = 1 AND code <> 'cycle_count_variance'
      ORDER BY sort_order, code`).all(),
    db.prepare(`SELECT adjustment.id, adjustment.adjustment_number AS adjustmentNumber,
        adjustment.source_type AS sourceType, adjustment.reason_code AS reasonCode,
        adjustment.reason_label AS reasonLabel, adjustment.quantity_before AS quantityBefore,
        adjustment.quantity_delta AS quantityDelta, adjustment.balance_after AS balanceAfter,
        adjustment.reserved_quantity_snapshot AS reservedQuantitySnapshot,
        adjustment.notes, adjustment.created_at AS createdAt,
        inventory.batch_number AS batchNumber, product.name AS productName, actor.name AS actorName
      FROM inventory_adjustments adjustment
      JOIN pharmacy_inventory inventory ON inventory.id = adjustment.inventory_id
      JOIN products product ON product.id = inventory.product_id
      JOIN account_profiles actor ON actor.id = adjustment.created_by_profile_id
      WHERE adjustment.vendor_id = ? AND inventory.vendor_id = ? AND COALESCE(inventory.branch_id, ?) = ?
      ORDER BY adjustment.id DESC LIMIT 100`).bind(vendorId, vendorId, branchId, branchId).all(),
    db.prepare(`SELECT session.id, session.session_number AS sessionNumber,
        session.scope_label AS scopeLabel, session.notes, session.status,
        session.line_count AS lineCount, session.variance_line_count AS varianceLineCount,
        session.net_variance_quantity AS netVarianceQuantity,
        session.completed_at AS completedAt, actor.name AS actorName
      FROM inventory_count_sessions session
      JOIN account_profiles actor ON actor.id = session.completed_by_profile_id
      WHERE session.vendor_id = ? ORDER BY session.id DESC LIMIT 50`).bind(vendorId).all(),
  ]);
  return {
    summary: summary ?? { totalBatches: 0, neverCounted: 0, countedLast30Days: 0, reservationConflicts: 0, ledgerMismatches: 0 },
    inventory: inventory.results,
    reasons: reasons.results,
    adjustments: adjustments.results,
    counts: counts.results,
  };
}

export async function GET(request: Request) {
  try {
    const { profile, vendorId, staffRole } = await requireVendorPermission(request, "inventory.read");
    const requestedBranchId = new URL(request.url).searchParams.get("branchId") ? Number(new URL(request.url).searchParams.get("branchId")) : null;
    const data = await withDomainDb(async (conn) => {
      const branchCtx = await resolveVendorBranchContext(conn, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId,
      });
      const rec = await loadReconciliation(conn, vendorId, branchCtx.activeBranchId);
      return { ...rec, activeBranchId: branchCtx.activeBranchId };
    });
    return Response.json({ ...data, canAdjust: ["owner", "inventory_manager"].includes(staffRole) }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "inventory.write");
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action ?? "");
    const requestedBranchId = body.branchId ? Number(body.branchId) : null;
    const requestId = request.headers.get("cf-ray") ?? "";
    const idempotencyKey = String(body.idempotencyKey ?? "");

    if (action === "adjust") {
      const payload = await withDomainDb(async (conn) => {
        const branchCtx = await resolveVendorBranchContext(conn, {
          vendorId,
          actorProfileId: profile.id,
          requestedBranchId,
        });
        const result = await applyInventoryAdjustment({
          db: conn,
          vendorId,
          actorProfileId: profile.id,
          branchId: branchCtx.activeBranchId,
          idempotencyKey,
          requestId,
          inventoryId: Number(body.inventoryId),
          expectedQuantity: Number(body.expectedQuantity),
          quantityDelta: Number(body.quantityDelta),
          reasonCode: String(body.reasonCode ?? ""),
          notes: String(body.notes ?? ""),
        });
        return {
          status: result.duplicate ? 200 : 201,
          body: { adjusted: true, ...result, reconciliation: await loadReconciliation(conn, vendorId, branchCtx.activeBranchId) },
        };
      });
      return Response.json(payload.body, { status: payload.status });
    }
    if (action === "count") {
      const lines = Array.isArray(body.lines) ? body.lines.map((line) => {
        const value = line as Record<string, unknown>;
        return {
          inventoryId: Number(value.inventoryId),
          expectedQuantity: Number(value.expectedQuantity),
          countedQuantity: Number(value.countedQuantity),
        };
      }) : [];
      const payload = await withDomainDb(async (conn) => {
        const branchCtx = await resolveVendorBranchContext(conn, {
          vendorId,
          actorProfileId: profile.id,
          requestedBranchId,
        });
        const result = await completeInventoryCount({
          db: conn,
          vendorId,
          actorProfileId: profile.id,
          branchId: branchCtx.activeBranchId,
          idempotencyKey,
          requestId,
          scopeLabel: String(body.scopeLabel ?? ""),
          notes: String(body.notes ?? ""),
          lines,
        });
        return {
          status: result.duplicate ? 200 : 201,
          body: { counted: true, ...result, reconciliation: await loadReconciliation(conn, vendorId, branchCtx.activeBranchId) },
        };
      });
      return Response.json(payload.body, { status: payload.status });
    }
    return Response.json({ error: "Inventory reconciliation action is invalid" }, { status: 400 });
  } catch (error) {
    if (error instanceof InventoryAdjustmentError) return Response.json({ error: error.message }, { status: error.status });
    return errorResponse(error);
  }
}
