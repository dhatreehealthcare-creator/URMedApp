import type { DbClient, DbTransaction } from "../db/client.ts";
import { hasTableColumn } from "./gl-shared.ts";

export type StockLedgerDb = D1Database | DbClient | DbTransaction;

export type StockLedgerCapabilities = {
  hasBranchColumns: boolean;
  hasGroup2Snapshots: boolean;
};

export type StockLedgerMovementInput = {
  vendorId: number;
  inventoryId: number;
  branchId?: number | null;
  productId?: number | null;
  batchNumber?: string;
  movementType: string;
  physicalDelta: number;
  reservedDelta?: number;
  referenceType: string;
  referenceId: number;
  reason: string;
  actorProfileId: number | null;
  /** Optional explicit post-mutation snapshots if known in PG/D1 */
  physicalAfter?: number;
  reservedAfter?: number;
  /** Optional dedupe guard preventing duplicate ledger insert for same ref+inventory */
  dedupeByMovementAndRef?: boolean;
};

/**
 * Computes sellable available stock under the Medby invariant:
 * `Available stock = Physical stock - Reserved stock`.
 */
export function computeAvailableQuantity(physicalQuantity: number, reservedQuantity: number): number {
  return Math.trunc(physicalQuantity) - Math.trunc(reservedQuantity);
}

/**
 * Enforces non-negative physical, reserved, and available stock bounds.
 */
export function assertNonNegativeInventoryInvariant(input: {
  physical: number;
  reserved: number;
  damaged?: number;
  expired?: number;
  label?: string;
}): void {
  const prefix = input.label ? `${input.label}: ` : "";
  if (!Number.isFinite(input.physical) || input.physical < 0) {
    throw new Error(`${prefix}Physical stock cannot be negative`);
  }
  if (!Number.isFinite(input.reserved) || input.reserved < 0) {
    throw new Error(`${prefix}Reserved stock cannot be negative`);
  }
  if (input.physical - input.reserved < 0) {
    throw new Error(`${prefix}Available stock cannot be negative (physical ${input.physical} < reserved ${input.reserved})`);
  }
  if (input.damaged !== undefined && input.damaged < 0) {
    throw new Error(`${prefix}Damaged quantity cannot be negative`);
  }
  if (input.expired !== undefined && input.expired < 0) {
    throw new Error(`${prefix}Expired quantity cannot be negative`);
  }
}

export async function detectStockLedgerCapabilities(db: StockLedgerDb): Promise<StockLedgerCapabilities> {
  const [hasBranchColumns, hasGroup2Snapshots] = await Promise.all([
    hasTableColumn(db, "stock_ledger", "branch_id"),
    hasTableColumn(db, "stock_ledger", "available_before"),
  ]);
  return { hasBranchColumns, hasGroup2Snapshots };
}

/**
 * Inserts a full 3-axis audit ledger entry (`physical`, `reserved`, `available` before/after)
 * inside a PostgreSQL transaction using the updated `pharmacy_inventory` row state.
 */
export async function insertStockLedgerFromInventoryPg(
  tx: DbTransaction,
  input: StockLedgerMovementInput,
): Promise<void> {
  const reservedDelta = Math.trunc(input.reservedDelta ?? 0);
  const physicalDelta = Math.trunc(input.physicalDelta);
  const reason = input.reason.trim().slice(0, 300);

  const dedupeSql = input.dedupeByMovementAndRef
    ? `AND NOT EXISTS (
        SELECT 1 FROM stock_ledger existing
        WHERE existing.movement_type = $4
          AND existing.reference_type = $5
          AND existing.reference_id = $6
          AND existing.inventory_id = $2
      )`
    : "";

  await tx.execute(
    `
      INSERT INTO stock_ledger (
        vendor_id, branch_id, inventory_id, product_id, movement_type,
        quantity_before, quantity_delta, balance_after,
        physical_before, physical_after,
        reserved_before, reserved_after,
        available_before, available_after,
        batch_number, reference_type, reference_id, reason, actor_profile_id
      )
      SELECT
        $1,
        COALESCE($7::bigint, i.branch_id),
        i.id,
        COALESCE($8::bigint, i.product_id),
        $4,
        COALESCE($9::integer, i.quantity) - $3,
        $3,
        COALESCE($9::integer, i.quantity),
        COALESCE($9::integer, i.quantity) - $3,
        COALESCE($9::integer, i.quantity),
        COALESCE($10::integer, i.reserved_quantity) - $11,
        COALESCE($10::integer, i.reserved_quantity),
        (COALESCE($9::integer, i.quantity) - $3) - (COALESCE($10::integer, i.reserved_quantity) - $11),
        COALESCE($9::integer, i.quantity) - COALESCE($10::integer, i.reserved_quantity),
        COALESCE(NULLIF($12, ''), i.batch_number),
        $5,
        $6,
        $13,
        $14
      FROM pharmacy_inventory i
      WHERE i.id = $2 AND i.vendor_id = $1
      ${dedupeSql}
    `,
    [
      input.vendorId,
      input.inventoryId,
      physicalDelta,
      input.movementType,
      input.referenceType,
      input.referenceId,
      input.branchId ?? null,
      input.productId ?? null,
      input.physicalAfter ?? null,
      input.reservedAfter ?? null,
      reservedDelta,
      input.batchNumber ?? "",
      reason,
      input.actorProfileId,
    ],
  );
}

/**
 * Prepares an atomic D1 statement that derives pre/post `physical`, `reserved`, and `available`
 * quantities directly from the post-UPDATE `pharmacy_inventory` row inside `db.batch()`.
 */
export function prepareStockLedgerFromInventoryD1(
  db: D1Database,
  capabilities: StockLedgerCapabilities,
  input: StockLedgerMovementInput,
): D1PreparedStatement {
  const physicalDelta = Math.trunc(input.physicalDelta);
  const reservedDelta = Math.trunc(input.reservedDelta ?? 0);
  const reason = input.reason.trim().slice(0, 300);

  const dedupeSql = input.dedupeByMovementAndRef
    ? `AND NOT EXISTS (
        SELECT 1 FROM stock_ledger existing
        WHERE existing.movement_type = ?
          AND existing.reference_type = ?
          AND existing.reference_id = ?
          AND existing.inventory_id = i.id
      )`
    : "";
  const dedupeBinds = input.dedupeByMovementAndRef
    ? [input.movementType, input.referenceType, input.referenceId]
    : [];

  if (capabilities.hasGroup2Snapshots) {
    return db
      .prepare(
        `
          INSERT INTO stock_ledger (
            vendor_id, branch_id, inventory_id, product_id, movement_type,
            quantity_before, quantity_delta, balance_after,
            physical_before, physical_after,
            reserved_before, reserved_after,
            available_before, available_after,
            batch_number, reference_type, reference_id, reason, actor_profile_id
          )
          SELECT
            ?, COALESCE(?, i.branch_id), i.id, COALESCE(?, i.product_id), ?,
            COALESCE(?, i.quantity) - ?, ?, COALESCE(?, i.quantity),
            COALESCE(?, i.quantity) - ?, COALESCE(?, i.quantity),
            COALESCE(?, i.reserved_quantity) - ?, COALESCE(?, i.reserved_quantity),
            (COALESCE(?, i.quantity) - ?) - (COALESCE(?, i.reserved_quantity) - ?),
            COALESCE(?, i.quantity) - COALESCE(?, i.reserved_quantity),
            COALESCE(NULLIF(?, ''), i.batch_number), ?, ?, ?, ?
          FROM pharmacy_inventory i
          WHERE i.id = ? AND i.vendor_id = ?
          ${dedupeSql}
        `,
      )
      .bind(
        input.vendorId,
        input.branchId ?? null,
        input.productId ?? null,
        input.movementType,
        input.physicalAfter ?? null,
        physicalDelta,
        physicalDelta,
        input.physicalAfter ?? null,
        input.physicalAfter ?? null,
        physicalDelta,
        input.physicalAfter ?? null,
        input.reservedAfter ?? null,
        reservedDelta,
        input.reservedAfter ?? null,
        input.physicalAfter ?? null,
        physicalDelta,
        input.reservedAfter ?? null,
        reservedDelta,
        input.physicalAfter ?? null,
        input.reservedAfter ?? null,
        input.batchNumber ?? "",
        input.referenceType,
        input.referenceId,
        reason,
        input.actorProfileId,
        input.inventoryId,
        input.vendorId,
        ...dedupeBinds,
      );
  }

  if (capabilities.hasBranchColumns) {
    return db
      .prepare(
        `
          INSERT INTO stock_ledger (
            vendor_id, branch_id, inventory_id, movement_type,
            quantity_before, quantity_delta, balance_after,
            batch_number, reference_type, reference_id, reason, actor_profile_id
          )
          SELECT
            ?, COALESCE(?, i.branch_id), i.id, ?,
            COALESCE(?, i.quantity) - ?, ?, COALESCE(?, i.quantity),
            COALESCE(NULLIF(?, ''), i.batch_number), ?, ?, ?, ?
          FROM pharmacy_inventory i
          WHERE i.id = ? AND i.vendor_id = ?
          ${dedupeSql}
        `,
      )
      .bind(
        input.vendorId,
        input.branchId ?? null,
        input.movementType,
        input.physicalAfter ?? null,
        physicalDelta,
        physicalDelta,
        input.physicalAfter ?? null,
        input.batchNumber ?? "",
        input.referenceType,
        input.referenceId,
        reason,
        input.actorProfileId,
        input.inventoryId,
        input.vendorId,
        ...dedupeBinds,
      );
  }

  return db
    .prepare(
      `
        INSERT INTO stock_ledger (
          vendor_id, inventory_id, movement_type, quantity_delta, balance_after,
          reference_type, reference_id, reason, actor_profile_id
        )
        SELECT
          ?, i.id, ?, ?, COALESCE(?, i.quantity), ?, ?, ?, ?
        FROM pharmacy_inventory i
        WHERE i.id = ? AND i.vendor_id = ?
        ${dedupeSql}
      `,
    )
    .bind(
      input.vendorId,
      input.movementType,
      physicalDelta,
      input.physicalAfter ?? null,
      input.referenceType,
      input.referenceId,
      reason,
      input.actorProfileId,
      input.inventoryId,
      input.vendorId,
      ...dedupeBinds,
    );
}
