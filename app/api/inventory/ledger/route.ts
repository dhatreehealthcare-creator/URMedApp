import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../lib/vendor-branches";

const privateHeaders = { "Cache-Control": "private, no-store" };

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "inventory.read");
    const url = new URL(request.url);
    const requestedBranchId = url.searchParams.get("branchId") ? Number(url.searchParams.get("branchId")) : null;
    const inventoryId = url.searchParams.get("inventoryId") ? Number(url.searchParams.get("inventoryId")) : null;
    const movementType = (url.searchParams.get("movementType") ?? "").trim().slice(0, 64);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 100) || 100, 1), 250);

    const payload = await withDomainDb(async (conn) => {
      const branchCtx = await resolveVendorBranchContext(conn, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId,
      });
      const filterBranchId = branchCtx.staffBranchId ?? requestedBranchId;

      if (isPgClient(conn)) {
        const params: unknown[] = [vendorId];
        let where = `sl.vendor_id = $1`;
        if (filterBranchId) {
          params.push(filterBranchId);
          where += ` AND COALESCE(sl.branch_id, inv.branch_id) = $${params.length}`;
        }
        if (inventoryId && Number.isInteger(inventoryId) && inventoryId > 0) {
          params.push(inventoryId);
          where += ` AND sl.inventory_id = $${params.length}`;
        }
        if (movementType) {
          params.push(movementType);
          where += ` AND sl.movement_type = $${params.length}`;
        }
        params.push(limit);

        const res = await conn.query<Record<string, unknown>>(
          `
            SELECT sl.id,
              COALESCE(sl.branch_id, inv.branch_id) AS "branchId",
              COALESCE(vb.name, 'Main Branch') AS "branchName",
              sl.inventory_id AS "inventoryId",
              inv.product_id AS "productId",
              prod.name AS "medicineName",
              COALESCE(NULLIF(sl.batch_number, ''), inv.batch_number) AS "batchNumber",
              COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS "quantityBefore",
              sl.quantity_delta AS "quantityDelta",
              sl.balance_after AS "balanceAfter",
              sl.movement_type AS "movementType",
              sl.reference_type AS "referenceType",
              sl.reference_id AS "referenceId",
              sl.reason,
              sl.actor_profile_id AS "actorProfileId",
              COALESCE(actor.name, 'System') AS "actorName",
              sl.created_at::text AS "createdAt"
            FROM stock_ledger sl
            JOIN pharmacy_inventory inv ON inv.id = sl.inventory_id
            JOIN products prod ON prod.id = inv.product_id
            LEFT JOIN vendor_branches vb ON vb.id = COALESCE(sl.branch_id, inv.branch_id)
            LEFT JOIN account_profiles actor ON actor.id = sl.actor_profile_id
            WHERE ${where}
            ORDER BY sl.id DESC
            LIMIT $${params.length}
          `,
          params,
        );
        return { activeBranchId: branchCtx.activeBranchId, ledger: res.rows };
      }

      const db = conn as D1Database;
      const params: unknown[] = [vendorId];
      let where = `sl.vendor_id = ?`;
      if (filterBranchId) {
        params.push(filterBranchId);
        where += ` AND COALESCE(sl.branch_id, inv.branch_id) = ?`;
      }
      if (inventoryId && Number.isInteger(inventoryId) && inventoryId > 0) {
        params.push(inventoryId);
        where += ` AND sl.inventory_id = ?`;
      }
      if (movementType) {
        params.push(movementType);
        where += ` AND sl.movement_type = ?`;
      }
      params.push(limit);

      const res = await db
        .prepare(
          `
            SELECT sl.id,
              COALESCE(sl.branch_id, inv.branch_id) AS branchId,
              COALESCE(vb.name, 'Main Branch') AS branchName,
              sl.inventory_id AS inventoryId,
              inv.product_id AS productId,
              prod.name AS medicineName,
              COALESCE(NULLIF(sl.batch_number, ''), inv.batch_number) AS batchNumber,
              COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS quantityBefore,
              sl.quantity_delta AS quantityDelta,
              sl.balance_after AS balanceAfter,
              sl.movement_type AS movementType,
              sl.reference_type AS referenceType,
              sl.reference_id AS referenceId,
              sl.reason,
              sl.actor_profile_id AS actorProfileId,
              COALESCE(actor.name, 'System') AS actorName,
              sl.created_at AS createdAt
            FROM stock_ledger sl
            JOIN pharmacy_inventory inv ON inv.id = sl.inventory_id
            JOIN products prod ON prod.id = inv.product_id
            LEFT JOIN vendor_branches vb ON vb.id = COALESCE(sl.branch_id, inv.branch_id)
            LEFT JOIN account_profiles actor ON actor.id = sl.actor_profile_id
            WHERE ${where}
            ORDER BY sl.id DESC
            LIMIT ?
          `,
        )
        .bind(...params)
        .all<Record<string, unknown>>();

      return { activeBranchId: branchCtx.activeBranchId, ledger: res.results };
    });

    return Response.json(payload, { headers: privateHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
