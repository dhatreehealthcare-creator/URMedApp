import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { detectStockLedgerCapabilities } from "../../../../lib/stock-ledger";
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
    const branchParam = url.searchParams.get("branchId");
    const includeAllBranches = branchParam === "all";
    const requestedBranchId = branchParam && !includeAllBranches ? Number(branchParam) : null;
    const inventoryId = url.searchParams.get("inventoryId") ? Number(url.searchParams.get("inventoryId")) : null;
    const productId = url.searchParams.get("productId") ? Number(url.searchParams.get("productId")) : null;
    const batchNumber = (url.searchParams.get("batchNumber") ?? "").trim().slice(0, 80);
    const searchQuery = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 80);
    const movementType = (url.searchParams.get("movementType") ?? "").trim().slice(0, 64);
    const page = Math.max(Number(url.searchParams.get("page") ?? 1) || 1, 1);
    const pageSize = Math.min(
      Math.max(Number(url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? 100) || 100, 1),
      250,
    );
    const offset = (page - 1) * pageSize;

    const payload = await withDomainDb(async (conn) => {
      const [branchCtx, ledgerCaps] = await Promise.all([
        resolveVendorBranchContext(conn, {
          vendorId,
          actorProfileId: profile.id,
          requestedBranchId,
        }),
        detectStockLedgerCapabilities(conn),
      ]);
      const filterBranchId = branchCtx.staffBranchId ?? (includeAllBranches ? null : branchCtx.activeBranchId);
      const snapshotSelectPg = ledgerCaps.hasGroup2Snapshots
        ? `COALESCE(sl.physical_before, sl.quantity_before, sl.balance_after - sl.quantity_delta) AS "physicalBefore",
           COALESCE(sl.physical_after, sl.balance_after) AS "physicalAfter",
           COALESCE(sl.reserved_before, 0) AS "reservedBefore",
           COALESCE(sl.reserved_after, 0) AS "reservedAfter",
           COALESCE(sl.available_before, sl.quantity_before, sl.balance_after - sl.quantity_delta) AS "availableBefore",
           COALESCE(sl.available_after, sl.balance_after) AS "availableAfter",`
        : `COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS "physicalBefore",
           sl.balance_after AS "physicalAfter",
           0 AS "reservedBefore",
           0 AS "reservedAfter",
           COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS "availableBefore",
           sl.balance_after AS "availableAfter",`;
      const snapshotSelectD1 = ledgerCaps.hasGroup2Snapshots
        ? `COALESCE(sl.physical_before, sl.quantity_before, sl.balance_after - sl.quantity_delta) AS physicalBefore,
           COALESCE(sl.physical_after, sl.balance_after) AS physicalAfter,
           COALESCE(sl.reserved_before, 0) AS reservedBefore,
           COALESCE(sl.reserved_after, 0) AS reservedAfter,
           COALESCE(sl.available_before, sl.quantity_before, sl.balance_after - sl.quantity_delta) AS availableBefore,
           COALESCE(sl.available_after, sl.balance_after) AS availableAfter,`
        : `COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS physicalBefore,
           sl.balance_after AS physicalAfter,
           0 AS reservedBefore,
           0 AS reservedAfter,
           COALESCE(sl.quantity_before, sl.balance_after - sl.quantity_delta) AS availableBefore,
           sl.balance_after AS availableAfter,`;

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
        if (productId && Number.isInteger(productId) && productId > 0) {
          params.push(productId);
          where += ` AND inv.product_id = $${params.length}`;
        }
        if (batchNumber) {
          params.push(`%${batchNumber.toLowerCase()}%`);
          where += ` AND LOWER(COALESCE(NULLIF(sl.batch_number, ''), inv.batch_number)) LIKE $${params.length}`;
        }
        if (searchQuery) {
          params.push(`%${searchQuery}%`);
          where += ` AND (LOWER(prod.name) LIKE $${params.length} OR LOWER(COALESCE(prod.generic_name, '')) LIKE $${params.length} OR LOWER(COALESCE(NULLIF(sl.batch_number, ''), inv.batch_number)) LIKE $${params.length})`;
        }
        if (movementType) {
          params.push(movementType);
          where += ` AND sl.movement_type = $${params.length}`;
        }
        const countParams = [...params];
        params.push(pageSize, offset);

        const [countRow, res] = await Promise.all([
          conn.queryOne<{ totalCount: string | number }>(
            `
              SELECT COUNT(*) AS "totalCount"
              FROM stock_ledger sl
              JOIN pharmacy_inventory inv ON inv.id = sl.inventory_id
              JOIN products prod ON prod.id = inv.product_id
              WHERE ${where}
            `,
            countParams,
          ),
          conn.query<Record<string, unknown>>(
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
                ${snapshotSelectPg}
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
              LIMIT $${params.length - 1} OFFSET $${params.length}
            `,
            params,
          ),
        ]);
        return {
          activeBranchId: branchCtx.activeBranchId,
          page,
          pageSize,
          totalCount: Number(countRow?.totalCount ?? res.rows.length),
          ledger: res.rows,
        };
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
      if (productId && Number.isInteger(productId) && productId > 0) {
        params.push(productId);
        where += ` AND inv.product_id = ?`;
      }
      if (batchNumber) {
        params.push(`%${batchNumber.toLowerCase()}%`);
        where += ` AND LOWER(COALESCE(NULLIF(sl.batch_number, ''), inv.batch_number)) LIKE ?`;
      }
      if (searchQuery) {
        const qLike = `%${searchQuery}%`;
        params.push(qLike, qLike, qLike);
        where += ` AND (LOWER(prod.name) LIKE ? OR LOWER(COALESCE(prod.generic_name, '')) LIKE ? OR LOWER(COALESCE(NULLIF(sl.batch_number, ''), inv.batch_number)) LIKE ?)`;
      }
      if (movementType) {
        params.push(movementType);
        where += ` AND sl.movement_type = ?`;
      }
      const countParams = [...params];
      params.push(pageSize, offset);

      const [countRow, res] = await Promise.all([
        db
          .prepare(
            `
              SELECT COUNT(*) AS totalCount
              FROM stock_ledger sl
              JOIN pharmacy_inventory inv ON inv.id = sl.inventory_id
              JOIN products prod ON prod.id = inv.product_id
              WHERE ${where}
            `,
          )
          .bind(...countParams)
          .first<{ totalCount: number }>(),
        db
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
                ${snapshotSelectD1}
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
              LIMIT ? OFFSET ?
            `,
          )
          .bind(...params)
          .all<Record<string, unknown>>(),
      ]);

      return {
        activeBranchId: branchCtx.activeBranchId,
        page,
        pageSize,
        totalCount: Number(countRow?.totalCount ?? res.results.length),
        ledger: res.results,
      };
    });

    return Response.json(payload, { headers: privateHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}
