import type { DbClient, DbTransaction } from "../db/client.ts";
import { appendAuditEvent, appendAuditEventInTransaction } from "./audit.ts";
import { istDateString } from "./date-controls.ts";
import { assertNoLegacyDualPosting, resolveVendorAccountingMode } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import { GlDomainError, hasTableColumn } from "./gl-shared.ts";
import { prepareInventoryAdjustmentGlStatements } from "./inventory-gl.ts";
import { allocateEntityId } from "./sequence.ts";
import {
  detectStockLedgerCapabilities,
  insertStockLedgerFromInventoryPg,
} from "./stock-ledger.ts";

export type InventoryAdjustmentDb = D1Database | DbClient | DbTransaction;

const INVENTORY_IDEMPOTENCY_LOCK_NAMESPACE = 1229866827; // 'INVK'

function isPgAdjustmentDb(db: InventoryAdjustmentDb): db is DbClient | DbTransaction {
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

export class InventoryAdjustmentError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "InventoryAdjustmentError";
    this.status = status;
  }
}

type AdjustmentReason = {
  code: string;
  label: string;
  direction: "increase" | "decrease" | "both";
  requiresNotes: number | boolean;
};

type InventorySnapshot = {
  id: number;
  productId?: number;
  branchId?: number | null;
  productName: string;
  batchNumber: string;
  quantity: number;
  freeQuantity: number;
  reservedFreeQuantity: number;
  purchasePricePaise: number;
  reservedQuantity: number;
};

type ManualAdjustmentInput = {
  db: InventoryAdjustmentDb;
  vendorId: number;
  actorProfileId: number;
  branchId?: number | null;
  inventoryId: number;
  expectedQuantity: number;
  quantityDelta: number;
  reasonCode: string;
  notes: string;
  idempotencyKey: string;
  requestId?: string;
};

type CountLineInput = {
  inventoryId: number;
  expectedQuantity: number;
  countedQuantity: number;
};

type CompleteCountInput = {
  db: InventoryAdjustmentDb;
  vendorId: number;
  actorProfileId: number;
  branchId?: number | null;
  scopeLabel: string;
  notes?: string;
  idempotencyKey: string;
  lines: CountLineInput[];
  requestId?: string;
};

function integer(value: unknown, label: string, minimum: number, maximum = 1_000_000) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new InventoryAdjustmentError(`${label} is invalid`, 400);
  }
  return parsed;
}

function idempotencyKey(value: string) {
  const normalized = value.trim();
  if (normalized.length < 8 || normalized.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(normalized)) {
    throw new InventoryAdjustmentError("A valid idempotency key is required", 400);
  }
  return normalized;
}

function referenceNumber(prefix: string) {
  return `${prefix}-${istDateString().replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`;
}

function adjustmentCostImpact(input: {
  expectedQuantity: number;
  freeQuantity: number;
  reservedQuantity?: number;
  reservedFreeQuantity?: number;
  purchasePricePaise: number;
  quantityDelta: number;
}) {
  const unitCostPaise = Math.max(0, Number(input.purchasePricePaise ?? 0));
  if (input.quantityDelta > 0) {
    return {
      unitCostPaise,
      freeQuantityDelta: 0,
      costPaise: input.quantityDelta * unitCostPaise,
    };
  }
  const decrease = Math.abs(input.quantityDelta);
  const unreservedFree = Math.max(0, Number(input.freeQuantity ?? 0) - Number(input.reservedFreeQuantity ?? 0));
  const unreservedTotal = Math.max(0, Number(input.expectedQuantity) - Number(input.reservedQuantity ?? 0));
  const paidAvailable = Math.max(0, unreservedTotal - unreservedFree);
  const paidRemoved = Math.min(decrease, paidAvailable);
  const freeRemoved = Math.min(unreservedFree, decrease - paidRemoved);
  return {
    unitCostPaise,
    freeQuantityDelta: -freeRemoved,
    costPaise: -(paidRemoved * unitCostPaise),
  };
}

async function inventoryForVendor(db: D1Database, vendorId: number, inventoryId: number, branchId?: number | null) {
  const [hasReservedFree, hasInvBranch] = await Promise.all([
    hasTableColumn(db, "pharmacy_inventory", "reserved_free_quantity"),
    hasTableColumn(db, "pharmacy_inventory", "branch_id"),
  ]);
  const branchSelect = hasInvBranch ? "inventory.branch_id AS branchId," : "NULL AS branchId,";
  const inventory = await db.prepare(`
    SELECT inventory.id, inventory.product_id AS productId, ${branchSelect}
      product.name AS productName, inventory.batch_number AS batchNumber,
      inventory.quantity, COALESCE(inventory.free_quantity, 0) AS freeQuantity,
      ${hasReservedFree ? "COALESCE(inventory.reserved_free_quantity, 0)" : "0"} AS reservedFreeQuantity,
      COALESCE(inventory.purchase_price_paise, 0) AS purchasePricePaise,
      inventory.reserved_quantity AS reservedQuantity
    FROM pharmacy_inventory inventory JOIN products product ON product.id = inventory.product_id
    WHERE inventory.id = ? AND inventory.vendor_id = ? LIMIT 1
  `).bind(inventoryId, vendorId).first<InventorySnapshot>();
  if (!inventory) throw new InventoryAdjustmentError("Inventory batch not found", 404);
  if (hasInvBranch && branchId && inventory.branchId && Number(inventory.branchId) !== Number(branchId)) {
    throw new InventoryAdjustmentError("Inventory batch belongs to a different branch", 403);
  }
  return inventory;
}

async function adjustmentByKey(db: InventoryAdjustmentDb, vendorId: number, key: string) {
  if (isPgAdjustmentDb(db)) {
    return db.queryOne<{
      id: number; adjustmentNumber: string; inventoryId: number;
      expectedQuantity: number; quantityDelta: number; balanceAfter: number;
      sourceType: string; reasonCode: string; notes: string;
    }>(
      `
        SELECT id, adjustment_number AS "adjustmentNumber", inventory_id AS "inventoryId",
          expected_quantity AS "expectedQuantity", quantity_delta AS "quantityDelta",
          balance_after AS "balanceAfter", source_type AS "sourceType", reason_code AS "reasonCode", notes
        FROM inventory_adjustments
        WHERE vendor_id = $1 AND idempotency_key = $2
        LIMIT 1
      `,
      [vendorId, key],
    );
  }
  return (db as D1Database).prepare(`SELECT id, adjustment_number AS adjustmentNumber, inventory_id AS inventoryId,
      expected_quantity AS expectedQuantity, quantity_delta AS quantityDelta,
      balance_after AS balanceAfter, source_type AS sourceType, reason_code AS reasonCode, notes
    FROM inventory_adjustments WHERE vendor_id = ? AND idempotency_key = ? LIMIT 1`)
    .bind(vendorId, key).first<{ id: number; adjustmentNumber: string; inventoryId: number; expectedQuantity: number; quantityDelta: number; balanceAfter: number; sourceType: string; reasonCode: string; notes: string }>();
}

function assertSameAdjustment(existing: NonNullable<Awaited<ReturnType<typeof adjustmentByKey>>>, input: ManualAdjustmentInput) {
  if (existing.sourceType !== "manual"
    || existing.inventoryId !== Number(input.inventoryId)
    || existing.expectedQuantity !== Number(input.expectedQuantity)
    || existing.quantityDelta !== Number(input.quantityDelta)
    || existing.reasonCode !== input.reasonCode.trim().toLowerCase()
    || existing.notes !== input.notes.trim().slice(0, 300)) {
    throw new InventoryAdjustmentError("This idempotency key was already used for a different inventory adjustment");
  }
}

function mapGuardError(error: unknown): never {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
  const message = error instanceof Error ? error.message : String(error);
  if (code === "23514" || /inventory_(?:adjustment|count)_(?:stale|reserved|scope|invalid)|inventory_allocation_bounds_invalid/i.test(message)) {
    throw new InventoryAdjustmentError("Inventory changed or the resulting physical stock would be below reserved stock. Refresh and recount before retrying.");
  }
  throw error;
}

async function applyPgInventoryAdjustment(
  db: DbClient | DbTransaction,
  input: ManualAdjustmentInput,
) {
  const { vendorId, actorProfileId, requestId = "" } = input;
  const inventoryId = integer(input.inventoryId, "Inventory batch", 1, 1_000_000_000);
  const expectedQuantity = integer(input.expectedQuantity, "Expected quantity", 0);
  const quantityDelta = integer(Math.abs(input.quantityDelta), "Adjustment quantity", 1) * Math.sign(input.quantityDelta);
  const key = idempotencyKey(input.idempotencyKey);
  const reasonCode = input.reasonCode.trim().toLowerCase();
  const notes = input.notes.trim().slice(0, 300);

  return runInOptionalPgTransaction(db, async (tx) => {
    await tx.execute(
      "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
      [INVENTORY_IDEMPOTENCY_LOCK_NAMESPACE, `adj:${vendorId}:${key}`],
    );

    const existing = await adjustmentByKey(tx, vendorId, key);
    if (existing) {
      assertSameAdjustment(existing, input);
      return { ...existing, duplicate: true as const };
    }

    const [hasInvBranch, hasAdjBranch] = await Promise.all([
      hasTableColumn(tx, "pharmacy_inventory", "branch_id"),
      hasTableColumn(tx, "inventory_adjustments", "branch_id"),
    ]);

    // Tier B: lock pharmacy_inventory parent row FOR UPDATE before reading reason & inserting child adjustment
    const inventory = await tx.queryOne<InventorySnapshot>(
      `
        SELECT inventory.id, inventory.product_id AS "productId",
          ${hasInvBranch ? 'inventory.branch_id AS "branchId",' : 'NULL::bigint AS "branchId",'}
          product.name AS "productName", inventory.batch_number AS "batchNumber",
          inventory.quantity, COALESCE(inventory.free_quantity, 0) AS "freeQuantity",
          COALESCE(inventory.reserved_free_quantity, 0) AS "reservedFreeQuantity",
          COALESCE(inventory.purchase_price_paise, 0) AS "purchasePricePaise",
          inventory.reserved_quantity AS "reservedQuantity"
        FROM pharmacy_inventory inventory
        JOIN products product ON product.id = inventory.product_id
        WHERE inventory.id = $1 AND inventory.vendor_id = $2
        FOR UPDATE OF inventory
      `,
      [inventoryId, vendorId],
    );
    if (!inventory) throw new InventoryAdjustmentError("Inventory batch not found", 404);
    if (hasInvBranch && input.branchId && inventory.branchId && Number(inventory.branchId) !== Number(input.branchId)) {
      throw new InventoryAdjustmentError("Inventory batch belongs to a different branch", 403);
    }

    const reason = await tx.queryOne<AdjustmentReason>(
      `
        SELECT code, label, direction, requires_notes AS "requiresNotes"
        FROM inventory_adjustment_reason_codes
        WHERE code = $1 AND active = TRUE
        LIMIT 1
      `,
      [reasonCode],
    );
    if (!reason || reason.code === "cycle_count_variance") {
      throw new InventoryAdjustmentError("Choose an active manual adjustment reason", 400);
    }
    if ((quantityDelta > 0 && reason.direction === "decrease") || (quantityDelta < 0 && reason.direction === "increase")) {
      throw new InventoryAdjustmentError(`${reason.label} cannot be used for this adjustment direction`, 400);
    }
    if ((Boolean(reason.requiresNotes) || notes.length > 0) && notes.length < 5) {
      throw new InventoryAdjustmentError("Enter adjustment notes of at least 5 characters", 400);
    }
    if (inventory.quantity !== expectedQuantity) {
      throw new InventoryAdjustmentError("Inventory changed. Refresh before adjusting it.");
    }
    const balanceAfter = expectedQuantity + quantityDelta;
    if (balanceAfter < inventory.reservedQuantity) {
      throw new InventoryAdjustmentError(`Physical stock cannot be reduced below ${inventory.reservedQuantity} reserved units`);
    }

    const adjustmentNumber = referenceNumber("ADJ");
    const entryDate = istDateString();
    let accountingMode;
    try {
      accountingMode = await resolveVendorAccountingMode(tx, vendorId, entryDate);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new InventoryAdjustmentError(error.message, error.status);
      }
      throw error;
    }
    if (accountingMode.mode === "gl") {
      throw new InventoryAdjustmentError("PostgreSQL GL posting for inventory adjustments is deferred while gl_enabled=0", 409);
    }
    assertNoLegacyDualPosting(accountingMode.mode, "legacy", "manual inventory adjustment");

    const costImpact = adjustmentCostImpact({
      expectedQuantity,
      freeQuantity: inventory.freeQuantity,
      reservedQuantity: inventory.reservedQuantity,
      reservedFreeQuantity: inventory.reservedFreeQuantity,
      purchasePricePaise: inventory.purchasePricePaise,
      quantityDelta,
    });

    let insertedAdj: NonNullable<Awaited<ReturnType<typeof adjustmentByKey>>> | null = null;
    try {
      insertedAdj = await tx.queryOne<NonNullable<Awaited<ReturnType<typeof adjustmentByKey>>>>(
        hasAdjBranch
          ? `
              INSERT INTO inventory_adjustments
                (adjustment_number, idempotency_key, vendor_id, branch_id, inventory_id, source_type, source_id,
                  reason_code, reason_label, expected_quantity, quantity_before, quantity_delta, balance_after,
                  reserved_quantity_snapshot, unit_cost_paise, cost_paise, free_quantity_delta, notes, created_by_profile_id)
              VALUES ($1, $2, $3, $17, $4, 'manual', NULL, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
              RETURNING id, adjustment_number AS "adjustmentNumber", inventory_id AS "inventoryId",
                expected_quantity AS "expectedQuantity", quantity_delta AS "quantityDelta",
                balance_after AS "balanceAfter", source_type AS "sourceType", reason_code AS "reasonCode", notes
            `
          : `
              INSERT INTO inventory_adjustments
                (adjustment_number, idempotency_key, vendor_id, inventory_id, source_type, source_id,
                  reason_code, reason_label, expected_quantity, quantity_before, quantity_delta, balance_after,
                  reserved_quantity_snapshot, unit_cost_paise, cost_paise, free_quantity_delta, notes, created_by_profile_id)
              VALUES ($1, $2, $3, $4, 'manual', NULL, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
              RETURNING id, adjustment_number AS "adjustmentNumber", inventory_id AS "inventoryId",
                expected_quantity AS "expectedQuantity", quantity_delta AS "quantityDelta",
                balance_after AS "balanceAfter", source_type AS "sourceType", reason_code AS "reasonCode", notes
            `,
        hasAdjBranch
          ? [
              adjustmentNumber,
              key,
              vendorId,
              inventoryId,
              reason.code,
              reason.label,
              expectedQuantity,
              expectedQuantity,
              quantityDelta,
              balanceAfter,
              inventory.reservedQuantity,
              costImpact.unitCostPaise,
              costImpact.costPaise,
              costImpact.freeQuantityDelta,
              notes,
              actorProfileId,
              inventory.branchId ?? input.branchId ?? null,
            ]
          : [
              adjustmentNumber,
              key,
              vendorId,
              inventoryId,
              reason.code,
              reason.label,
              expectedQuantity,
              expectedQuantity,
              quantityDelta,
              balanceAfter,
              inventory.reservedQuantity,
              costImpact.unitCostPaise,
              costImpact.costPaise,
              costImpact.freeQuantityDelta,
              notes,
              actorProfileId,
            ],
      );
      if (!insertedAdj) {
        throw new Error("Inventory adjustment could not be created");
      }

      const updatedInv = await tx.execute(
        `
          UPDATE pharmacy_inventory
          SET quantity = quantity + $1,
              free_quantity = GREATEST(0, COALESCE(free_quantity, 0) + $2),
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $3 AND vendor_id = $4 AND quantity = $5
            AND quantity + $1 >= reserved_quantity AND quantity + $1 >= 0
        `,
        [quantityDelta, costImpact.freeQuantityDelta, inventoryId, vendorId, expectedQuantity],
      );
      if (updatedInv.rowCount !== 1) {
        throw new InventoryAdjustmentError("Inventory adjustment could not be reconciled. Refresh before retrying.");
      }

      await insertStockLedgerFromInventoryPg(tx, {
        vendorId,
        inventoryId,
        branchId: inventory.branchId ?? input.branchId ?? null,
        productId: inventory.productId ?? null,
        batchNumber: inventory.batchNumber,
        movementType: "inventory_adjustment",
        physicalDelta: quantityDelta,
        reservedDelta: 0,
        physicalAfter: balanceAfter,
        reservedAfter: inventory.reservedQuantity,
        referenceType: "inventory_adjustment",
        referenceId: insertedAdj.id,
        reason: `${reason.label}${notes === "" ? "" : ` · ${notes}`}`,
        actorProfileId,
      });

      if (costImpact.costPaise !== 0) {
        const absCost = Math.abs(costImpact.costPaise);
        const debitAccount = costImpact.costPaise < 0 ? "INVENTORY_SHRINKAGE" : "INVENTORY";
        const creditAccount = costImpact.costPaise < 0 ? "INVENTORY" : "INVENTORY_ADJUSTMENT_GAIN";
        const description = `${reason.label} (${adjustmentNumber})`;
        await tx.execute(
          `
            INSERT INTO ledger_entries
              (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
                reference_type, reference_id, created_by_profile_id)
            VALUES
              ($1, $2, $3::date, $4, $5, 0, 'inventory_adjustment', $6, $7),
              ($1, $8, $3::date, $4, 0, $5, 'inventory_adjustment', $6, $7)
          `,
          [vendorId, debitAccount, entryDate, description, absCost, insertedAdj.id, actorProfileId, creditAccount],
        );
      }

      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: "inventory.adjustment.completed",
        entityType: "inventory_adjustment",
        entityId: insertedAdj.id,
        before: { inventoryId, quantity: expectedQuantity, reservedQuantity: inventory.reservedQuantity },
        after: { inventoryId, quantityDelta, balanceAfter, reasonCode, notes },
        requestId,
      });

      return { ...insertedAdj, duplicate: false as const };
    } catch (error) {
      if (error instanceof InventoryAdjustmentError) throw error;
      mapGuardError(error);
    }
  });
}

export async function applyInventoryAdjustment(input: ManualAdjustmentInput) {
  if (isPgAdjustmentDb(input.db)) {
    return applyPgInventoryAdjustment(input.db, input);
  }

  const db = input.db as D1Database;
  const { vendorId, actorProfileId, requestId = "" } = input;
  const inventoryId = integer(input.inventoryId, "Inventory batch", 1, 1_000_000_000);
  const expectedQuantity = integer(input.expectedQuantity, "Expected quantity", 0);
  const quantityDelta = integer(Math.abs(input.quantityDelta), "Adjustment quantity", 1) * Math.sign(input.quantityDelta);
  const key = idempotencyKey(input.idempotencyKey);
  const existing = await adjustmentByKey(db, vendorId, key);
  if (existing) {
    assertSameAdjustment(existing, input);
    return { ...existing, duplicate: true as const };
  }
  const reasonCode = input.reasonCode.trim().toLowerCase();
  const notes = input.notes.trim().slice(0, 300);
  const [inventory, reason, ledgerCaps, hasAdjBranch] = await Promise.all([
    inventoryForVendor(db, vendorId, inventoryId, input.branchId),
    db.prepare(`SELECT code, label, direction, requires_notes AS requiresNotes
      FROM inventory_adjustment_reason_codes WHERE code = ? AND active = 1 LIMIT 1`)
      .bind(reasonCode).first<AdjustmentReason>(),
    detectStockLedgerCapabilities(db),
    hasTableColumn(db, "inventory_adjustments", "branch_id"),
  ]);
  if (!reason || reason.code === "cycle_count_variance") throw new InventoryAdjustmentError("Choose an active manual adjustment reason", 400);
  if ((quantityDelta > 0 && reason.direction === "decrease") || (quantityDelta < 0 && reason.direction === "increase")) {
    throw new InventoryAdjustmentError(`${reason.label} cannot be used for this adjustment direction`, 400);
  }
  if ((reason.requiresNotes || notes.length > 0) && notes.length < 5) throw new InventoryAdjustmentError("Enter adjustment notes of at least 5 characters", 400);
  if (inventory.quantity !== expectedQuantity) throw new InventoryAdjustmentError("Inventory changed. Refresh before adjusting it.");
  const balanceAfter = expectedQuantity + quantityDelta;
  if (balanceAfter < inventory.reservedQuantity) {
    throw new InventoryAdjustmentError(`Physical stock cannot be reduced below ${inventory.reservedQuantity} reserved units`);
  }
  const adjustmentNumber = referenceNumber("ADJ");
  const entryDate = istDateString();
  let accountingMode;
  try {
    accountingMode = await resolveVendorAccountingMode(db, vendorId, entryDate);
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new InventoryAdjustmentError(error.message, error.status);
    }
    throw error;
  }

  const costImpact = adjustmentCostImpact({
    expectedQuantity,
    freeQuantity: inventory.freeQuantity,
    reservedQuantity: inventory.reservedQuantity,
    reservedFreeQuantity: inventory.reservedFreeQuantity,
    purchasePricePaise: inventory.purchasePricePaise,
    quantityDelta,
  });
  const adjustmentId = accountingMode.mode === "gl"
    ? await allocateEntityId(db, "inventory_adjustments")
    : null;
  const statements: D1PreparedStatement[] = [
    adjustmentId !== null
      ? db.prepare(`INSERT INTO inventory_adjustments
        (id, adjustment_number, idempotency_key, vendor_id, ${hasAdjBranch ? "branch_id, " : ""}inventory_id, source_type, source_id,
          reason_code, reason_label, expected_quantity, quantity_before, quantity_delta, balance_after,
          reserved_quantity_snapshot, unit_cost_paise, cost_paise, free_quantity_delta, notes, created_by_profile_id)
        VALUES (?, ?, ?, ?, ${hasAdjBranch ? "?, " : ""}?, 'manual', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(adjustmentId, adjustmentNumber, key, vendorId,
          ...(hasAdjBranch ? [inventory.branchId ?? input.branchId ?? null] : []),
          inventoryId, reason.code, reason.label, expectedQuantity,
          expectedQuantity, quantityDelta, balanceAfter, inventory.reservedQuantity,
          costImpact.unitCostPaise, costImpact.costPaise, costImpact.freeQuantityDelta, notes, actorProfileId)
      : db.prepare(`INSERT INTO inventory_adjustments
        (adjustment_number, idempotency_key, vendor_id, ${hasAdjBranch ? "branch_id, " : ""}inventory_id, source_type, source_id,
          reason_code, reason_label, expected_quantity, quantity_before, quantity_delta, balance_after,
          reserved_quantity_snapshot, unit_cost_paise, cost_paise, free_quantity_delta, notes, created_by_profile_id)
        VALUES (?, ?, ?, ${hasAdjBranch ? "?, " : ""}?, 'manual', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(adjustmentNumber, key, vendorId,
          ...(hasAdjBranch ? [inventory.branchId ?? input.branchId ?? null] : []),
          inventoryId, reason.code, reason.label, expectedQuantity,
          expectedQuantity, quantityDelta, balanceAfter, inventory.reservedQuantity,
          costImpact.unitCostPaise, costImpact.costPaise, costImpact.freeQuantityDelta, notes, actorProfileId),
    db.prepare(`UPDATE pharmacy_inventory
      SET quantity = quantity + ?,
          free_quantity = MAX(0, COALESCE(free_quantity, 0) + ?),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND vendor_id = ? AND quantity = ?
        AND quantity + ? >= reserved_quantity AND quantity + ? >= 0`)
      .bind(quantityDelta, costImpact.freeQuantityDelta, inventoryId, vendorId, expectedQuantity, quantityDelta, quantityDelta),
    ledgerCaps.hasGroup2Snapshots
      ? db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, product_id, movement_type,
          quantity_before, quantity_delta, balance_after,
          physical_before, physical_after, reserved_before, reserved_after, available_before, available_after,
          batch_number, reference_type, reference_id, reason, actor_profile_id)
        SELECT adjustment.vendor_id, inventory.branch_id, adjustment.inventory_id, inventory.product_id, 'inventory_adjustment',
          adjustment.expected_quantity, adjustment.quantity_delta, inventory.quantity,
          adjustment.expected_quantity, inventory.quantity, inventory.reserved_quantity, inventory.reserved_quantity,
          adjustment.expected_quantity - inventory.reserved_quantity, inventory.quantity - inventory.reserved_quantity,
          inventory.batch_number, 'inventory_adjustment', adjustment.id,
          adjustment.reason_label || CASE WHEN adjustment.notes = '' THEN '' ELSE ' · ' || adjustment.notes END,
          adjustment.created_by_profile_id
        FROM inventory_adjustments adjustment
        JOIN pharmacy_inventory inventory ON inventory.id = adjustment.inventory_id
        WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
        .bind(adjustmentNumber, vendorId)
      : ledgerCaps.hasBranchColumns
        ? db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta,
            balance_after, batch_number, reference_type, reference_id, reason, actor_profile_id)
          SELECT adjustment.vendor_id, inventory.branch_id, adjustment.inventory_id, 'inventory_adjustment',
            adjustment.expected_quantity, adjustment.quantity_delta, inventory.quantity, inventory.batch_number, 'inventory_adjustment', adjustment.id,
            adjustment.reason_label || CASE WHEN adjustment.notes = '' THEN '' ELSE ' · ' || adjustment.notes END,
            adjustment.created_by_profile_id
          FROM inventory_adjustments adjustment
          JOIN pharmacy_inventory inventory ON inventory.id = adjustment.inventory_id
          WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
          .bind(adjustmentNumber, vendorId)
        : db.prepare(`INSERT INTO stock_ledger (vendor_id, inventory_id, movement_type, quantity_delta,
            balance_after, reference_type, reference_id, reason, actor_profile_id)
          SELECT adjustment.vendor_id, adjustment.inventory_id, 'inventory_adjustment',
            adjustment.quantity_delta, inventory.quantity, 'inventory_adjustment', adjustment.id,
            adjustment.reason_label || CASE WHEN adjustment.notes = '' THEN '' ELSE ' · ' || adjustment.notes END,
            adjustment.created_by_profile_id
          FROM inventory_adjustments adjustment
          JOIN pharmacy_inventory inventory ON inventory.id = adjustment.inventory_id
          WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
          .bind(adjustmentNumber, vendorId),
  ];
  if (accountingMode.mode === "gl") {
    assertNoLegacyDualPosting(accountingMode.mode, "gl", "manual inventory adjustment");
    try {
      const glPrepared = await prepareInventoryAdjustmentGlStatements({
        db,
        vendorId,
        actorProfileId,
        adjustmentId: adjustmentId!,
        adjustmentNumber,
        entryDate,
        sourceType: "manual",
        reasonCode: reason.code,
        reasonLabel: reason.label,
        costPaise: costImpact.costPaise,
        idempotencyKey: key,
        requestId,
      });
      statements.push(...glPrepared.statements);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new InventoryAdjustmentError(error.message, error.status);
      }
      throw error;
    }
  } else {
    assertNoLegacyDualPosting(accountingMode.mode, "legacy", "manual inventory adjustment");
    if (costImpact.costPaise !== 0) {
      const absCost = Math.abs(costImpact.costPaise);
      const debitAccount = costImpact.costPaise < 0 ? "INVENTORY_SHRINKAGE" : "INVENTORY";
      const creditAccount = costImpact.costPaise < 0 ? "INVENTORY" : "INVENTORY_ADJUSTMENT_GAIN";
      statements.push(
        db.prepare(`INSERT INTO ledger_entries
          (vendor_id, account_code, entry_date, description, debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id)
          SELECT adjustment.vendor_id, ?, ?, adjustment.reason_label || ' (' || adjustment.adjustment_number || ')',
            ?, 0, 'inventory_adjustment', adjustment.id, adjustment.created_by_profile_id
          FROM inventory_adjustments adjustment WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
          .bind(debitAccount, entryDate, absCost, adjustmentNumber, vendorId),
        db.prepare(`INSERT INTO ledger_entries
          (vendor_id, account_code, entry_date, description, debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id)
          SELECT adjustment.vendor_id, ?, ?, adjustment.reason_label || ' (' || adjustment.adjustment_number || ')',
            0, ?, 'inventory_adjustment', adjustment.id, adjustment.created_by_profile_id
          FROM inventory_adjustments adjustment WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
          .bind(creditAccount, entryDate, absCost, adjustmentNumber, vendorId),
      );
    }
  }
  let results: D1Result<unknown>[];
  try {
    results = await db.batch(statements);
  } catch (error) {
    const duplicate = await adjustmentByKey(db, vendorId, key);
    if (duplicate) {
      assertSameAdjustment(duplicate, input);
      return { ...duplicate, duplicate: true as const };
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new InventoryAdjustmentError(mapped.message, mapped.status);
      }
    }
    mapGuardError(error);
  }
  if (Number(results[1]?.meta.changes ?? 0) !== 1 || Number(results[2]?.meta.changes ?? 0) !== 1) {
    throw new InventoryAdjustmentError("Inventory adjustment could not be reconciled. Refresh before retrying.");
  }
  const saved = await adjustmentByKey(db, vendorId, key);
  if (!saved) throw new Error("Inventory adjustment could not be loaded");
  await appendAuditEvent({
    vendorId, actorProfileId, action: "inventory.adjustment.completed", entityType: "inventory_adjustment",
    entityId: saved.id, before: { inventoryId, quantity: expectedQuantity, reservedQuantity: inventory.reservedQuantity },
    after: { inventoryId, quantityDelta, balanceAfter, reasonCode, notes }, requestId,
  }, db);
  return { ...saved, duplicate: false as const };
}

async function countSessionByKey(db: InventoryAdjustmentDb, vendorId: number, key: string) {
  if (isPgAdjustmentDb(db)) {
    return db.queryOne<{
      id: number; sessionNumber: string; lineCount: number;
      varianceLineCount: number; netVarianceQuantity: number; scopeLabel: string; notes: string;
    }>(
      `
        SELECT id, session_number AS "sessionNumber", line_count AS "lineCount",
          variance_line_count AS "varianceLineCount", net_variance_quantity AS "netVarianceQuantity",
          scope_label AS "scopeLabel", notes
        FROM inventory_count_sessions
        WHERE vendor_id = $1 AND idempotency_key = $2
        LIMIT 1
      `,
      [vendorId, key],
    );
  }
  return (db as D1Database).prepare(`SELECT id, session_number AS sessionNumber, line_count AS lineCount,
      variance_line_count AS varianceLineCount, net_variance_quantity AS netVarianceQuantity,
      scope_label AS scopeLabel, notes
    FROM inventory_count_sessions WHERE vendor_id = ? AND idempotency_key = ? LIMIT 1`)
    .bind(vendorId, key).first<{ id: number; sessionNumber: string; lineCount: number; varianceLineCount: number; netVarianceQuantity: number; scopeLabel: string; notes: string }>();
}

async function assertSameCount(db: InventoryAdjustmentDb, existing: NonNullable<Awaited<ReturnType<typeof countSessionByKey>>>, input: CompleteCountInput) {
  const requested = (Array.isArray(input.lines) ? input.lines : []).map((line) => ({
    inventoryId: Number(line.inventoryId), expectedQuantity: Number(line.expectedQuantity), countedQuantity: Number(line.countedQuantity),
  })).sort((left, right) => left.inventoryId - right.inventoryId);
  const storedRows = isPgAdjustmentDb(db)
    ? (
        await db.query<{ inventoryId: number; expectedQuantity: number; countedQuantity: number }>(
          `
            SELECT inventory_id AS "inventoryId", expected_quantity AS "expectedQuantity",
              counted_quantity AS "countedQuantity"
            FROM inventory_count_lines
            WHERE count_session_id = $1
            ORDER BY inventory_id
          `,
          [existing.id],
        )
      ).rows
    : (
        await (db as D1Database).prepare(`SELECT inventory_id AS inventoryId, expected_quantity AS expectedQuantity,
            counted_quantity AS countedQuantity FROM inventory_count_lines WHERE count_session_id = ? ORDER BY inventory_id`)
          .bind(existing.id).all<{ inventoryId: number; expectedQuantity: number; countedQuantity: number }>()
      ).results;
  if (existing.scopeLabel !== input.scopeLabel.trim().slice(0, 120)
    || existing.notes !== (input.notes ?? "").trim().slice(0, 300)
    || JSON.stringify(storedRows) !== JSON.stringify(requested)) {
    throw new InventoryAdjustmentError("This idempotency key was already used for a different inventory count");
  }
}

async function completePgInventoryCount(db: DbClient | DbTransaction, input: CompleteCountInput) {
  const { vendorId, actorProfileId, requestId = "" } = input;
  const key = idempotencyKey(input.idempotencyKey);
  const scopeLabel = input.scopeLabel.trim().slice(0, 120);
  const notes = (input.notes ?? "").trim().slice(0, 300);

  return runInOptionalPgTransaction(db, async (tx) => {
    await tx.execute(
      "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
      [INVENTORY_IDEMPOTENCY_LOCK_NAMESPACE, `cnt:${vendorId}:${key}`],
    );

    const existing = await countSessionByKey(tx, vendorId, key);
    if (existing) {
      await assertSameCount(tx, existing, input);
      return { ...existing, duplicate: true as const };
    }

    if (scopeLabel.length < 3) throw new InventoryAdjustmentError("Enter a count scope of at least 3 characters", 400);
    if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 100) {
      throw new InventoryAdjustmentError("Choose between 1 and 100 inventory batches to count", 400);
    }
    const normalized = new Map<number, { expectedQuantity: number; countedQuantity: number }>();
    for (const raw of input.lines) {
      const inventoryId = integer(raw.inventoryId, "Inventory batch", 1, 1_000_000_000);
      if (normalized.has(inventoryId)) throw new InventoryAdjustmentError("An inventory batch appears twice in this count", 400);
      normalized.set(inventoryId, {
        expectedQuantity: integer(raw.expectedQuantity, "Expected quantity", 0),
        countedQuantity: integer(raw.countedQuantity, "Counted quantity", 0),
      });
    }

    const [hasInvBranch, hasAdjBranch, hasSessionBranch] = await Promise.all([
      hasTableColumn(tx, "pharmacy_inventory", "branch_id"),
      hasTableColumn(tx, "inventory_adjustments", "branch_id"),
      hasTableColumn(tx, "inventory_count_sessions", "branch_id"),
    ]);
    const batchIds = [...normalized.keys()].sort((a, b) => a - b);
    // Tier B: lock all pharmacy_inventory rows strictly in ascending id order BEFORE creating count/adjustments
    const inventoryRes = await tx.query<InventorySnapshot>(
      `
        SELECT inventory.id, inventory.product_id AS "productId",
          ${hasInvBranch ? 'inventory.branch_id AS "branchId",' : 'NULL::bigint AS "branchId",'}
          product.name AS "productName",
          inventory.batch_number AS "batchNumber", inventory.quantity,
          COALESCE(inventory.free_quantity, 0) AS "freeQuantity",
          COALESCE(inventory.reserved_free_quantity, 0) AS "reservedFreeQuantity",
          COALESCE(inventory.purchase_price_paise, 0) AS "purchasePricePaise",
          inventory.reserved_quantity AS "reservedQuantity"
        FROM pharmacy_inventory inventory
        JOIN products product ON product.id = inventory.product_id
        WHERE inventory.vendor_id = $1 AND inventory.id = ANY($2::bigint[])
        ORDER BY inventory.id
        FOR UPDATE OF inventory
      `,
      [vendorId, batchIds],
    );
    if (inventoryRes.rows.length !== normalized.size) {
      throw new InventoryAdjustmentError("A selected inventory batch was not found", 404);
    }
    for (const inventory of inventoryRes.rows) {
      if (hasInvBranch && input.branchId && inventory.branchId && Number(inventory.branchId) !== Number(input.branchId)) {
        throw new InventoryAdjustmentError(`${inventory.productName}: batch belongs to a different branch`, 403);
      }
      const line = normalized.get(inventory.id)!;
      if (inventory.quantity !== line.expectedQuantity) {
        throw new InventoryAdjustmentError(`${inventory.productName}: inventory changed before the count was submitted`);
      }
      if (line.countedQuantity < inventory.reservedQuantity) {
        throw new InventoryAdjustmentError(`${inventory.productName}: counted stock cannot be below ${inventory.reservedQuantity} reserved units`);
      }
    }

    const sessionNumber = referenceNumber("COUNT");
    const countEntryDate = istDateString();
    let accountingMode;
    try {
      accountingMode = await resolveVendorAccountingMode(tx, vendorId, countEntryDate);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new InventoryAdjustmentError(error.message, error.status);
      }
      throw error;
    }
    if (accountingMode.mode === "gl") {
      throw new InventoryAdjustmentError("PostgreSQL GL posting for cycle-count adjustments is deferred while gl_enabled=0", 409);
    }
    assertNoLegacyDualPosting(accountingMode.mode, "legacy", "cycle count inventory adjustment");

    const variances = inventoryRes.rows.map((inventory) => ({
      inventory,
      ...normalized.get(inventory.id)!,
      quantityDelta: normalized.get(inventory.id)!.countedQuantity - normalized.get(inventory.id)!.expectedQuantity,
    }));
    const varianceLineCount = variances.filter((line) => line.quantityDelta !== 0).length;
    const netVarianceQuantity = variances.reduce((sum, line) => sum + line.quantityDelta, 0);

    try {
      const saved = await tx.queryOne<NonNullable<Awaited<ReturnType<typeof countSessionByKey>>>>(
        hasSessionBranch
          ? `
              INSERT INTO inventory_count_sessions
                (session_number, idempotency_key, vendor_id, branch_id, scope_label, notes, status,
                  line_count, variance_line_count, net_variance_quantity, completed_by_profile_id)
              VALUES ($1, $2, $3, $10, $4, $5, 'completed', $6, $7, $8, $9)
              RETURNING id, session_number AS "sessionNumber", line_count AS "lineCount",
                variance_line_count AS "varianceLineCount", net_variance_quantity AS "netVarianceQuantity",
                scope_label AS "scopeLabel", notes
            `
          : `
              INSERT INTO inventory_count_sessions
                (session_number, idempotency_key, vendor_id, scope_label, notes, status,
                  line_count, variance_line_count, net_variance_quantity, completed_by_profile_id)
              VALUES ($1, $2, $3, $4, $5, 'completed', $6, $7, $8, $9)
              RETURNING id, session_number AS "sessionNumber", line_count AS "lineCount",
                variance_line_count AS "varianceLineCount", net_variance_quantity AS "netVarianceQuantity",
                scope_label AS "scopeLabel", notes
            `,
        hasSessionBranch
          ? [sessionNumber, key, vendorId, scopeLabel, notes, variances.length, varianceLineCount, netVarianceQuantity, actorProfileId, input.branchId ?? inventoryRes.rows[0]?.branchId ?? null]
          : [sessionNumber, key, vendorId, scopeLabel, notes, variances.length, varianceLineCount, netVarianceQuantity, actorProfileId],
      );
      if (!saved) throw new Error("Inventory count session could not be created");

      for (const line of variances) {
        await tx.execute(
          `
            INSERT INTO inventory_count_lines
              (count_session_id, inventory_id, expected_quantity, counted_quantity,
                variance_quantity, reserved_quantity_snapshot)
            VALUES ($1, $2, $3, $4, $5, $6)
          `,
          [saved.id, line.inventory.id, line.expectedQuantity, line.countedQuantity, line.quantityDelta, line.inventory.reservedQuantity],
        );

        if (line.quantityDelta !== 0) {
          const adjustmentNumber = referenceNumber("ADJ");
          const lineKey = `${key}:${line.inventory.id}`;
          const costImpact = adjustmentCostImpact({
            expectedQuantity: line.expectedQuantity,
            freeQuantity: line.inventory.freeQuantity,
            reservedQuantity: line.inventory.reservedQuantity,
            reservedFreeQuantity: line.inventory.reservedFreeQuantity,
            purchasePricePaise: line.inventory.purchasePricePaise,
            quantityDelta: line.quantityDelta,
          });
          const adjRow = await tx.queryOne<{ id: number }>(
            hasAdjBranch
              ? `
                  INSERT INTO inventory_adjustments
                    (adjustment_number, idempotency_key, vendor_id, branch_id, inventory_id, source_type, source_id,
                      reason_code, reason_label, expected_quantity, quantity_before, quantity_delta, balance_after,
                      reserved_quantity_snapshot, unit_cost_paise, cost_paise, free_quantity_delta, notes, created_by_profile_id)
                  VALUES ($1, $2, $3, $16, $4, 'cycle_count', $5, 'cycle_count_variance', 'Cycle-count variance',
                    $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                  RETURNING id
                `
              : `
                  INSERT INTO inventory_adjustments
                    (adjustment_number, idempotency_key, vendor_id, inventory_id, source_type, source_id,
                      reason_code, reason_label, expected_quantity, quantity_before, quantity_delta, balance_after,
                      reserved_quantity_snapshot, unit_cost_paise, cost_paise, free_quantity_delta, notes, created_by_profile_id)
                  VALUES ($1, $2, $3, $4, 'cycle_count', $5, 'cycle_count_variance', 'Cycle-count variance',
                    $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                  RETURNING id
                `,
            hasAdjBranch
              ? [
                  adjustmentNumber,
                  lineKey,
                  vendorId,
                  line.inventory.id,
                  saved.id,
                  line.expectedQuantity,
                  line.expectedQuantity,
                  line.quantityDelta,
                  line.countedQuantity,
                  line.inventory.reservedQuantity,
                  costImpact.unitCostPaise,
                  costImpact.costPaise,
                  costImpact.freeQuantityDelta,
                  `Cycle count ${sessionNumber}`,
                  actorProfileId,
                  line.inventory.branchId ?? input.branchId ?? null,
                ]
              : [
                  adjustmentNumber,
                  lineKey,
                  vendorId,
                  line.inventory.id,
                  saved.id,
                  line.expectedQuantity,
                  line.expectedQuantity,
                  line.quantityDelta,
                  line.countedQuantity,
                  line.inventory.reservedQuantity,
                  costImpact.unitCostPaise,
                  costImpact.costPaise,
                  costImpact.freeQuantityDelta,
                  `Cycle count ${sessionNumber}`,
                  actorProfileId,
                ],
          );
          if (!adjRow) throw new Error("Cycle-count adjustment could not be created");

          const invUpd = await tx.execute(
            `
              UPDATE pharmacy_inventory
              SET quantity = $1,
                  free_quantity = GREATEST(0, COALESCE(free_quantity, 0) + $2),
                  last_counted_at = CURRENT_TIMESTAMP,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $3 AND vendor_id = $4 AND quantity = $5 AND $1 >= reserved_quantity
            `,
            [line.countedQuantity, costImpact.freeQuantityDelta, line.inventory.id, vendorId, line.expectedQuantity],
          );
          if (invUpd.rowCount !== 1) {
            throw new InventoryAdjustmentError("Inventory changed while the count was being completed. Refresh and recount.");
          }

          await insertStockLedgerFromInventoryPg(tx, {
            vendorId,
            inventoryId: line.inventory.id,
            branchId: line.inventory.branchId ?? input.branchId ?? null,
            productId: line.inventory.productId ?? null,
            batchNumber: line.inventory.batchNumber,
            movementType: "cycle_count_adjustment",
            physicalDelta: line.quantityDelta,
            reservedDelta: 0,
            physicalAfter: line.countedQuantity,
            reservedAfter: line.inventory.reservedQuantity,
            referenceType: "inventory_adjustment",
            referenceId: adjRow.id,
            reason: `Cycle count ${sessionNumber}`,
            actorProfileId,
          });

          if (costImpact.costPaise !== 0) {
            const absCost = Math.abs(costImpact.costPaise);
            const debitAccount = costImpact.costPaise < 0 ? "INVENTORY_SHRINKAGE" : "INVENTORY";
            const creditAccount = costImpact.costPaise < 0 ? "INVENTORY" : "INVENTORY_ADJUSTMENT_GAIN";
            const desc = `Cycle count ${sessionNumber}`;
            await tx.execute(
              `
                INSERT INTO ledger_entries
                  (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
                    reference_type, reference_id, created_by_profile_id)
                VALUES
                  ($1, $2, $3::date, $4, $5, 0, 'inventory_adjustment', $6, $7),
                  ($1, $8, $3::date, $4, 0, $5, 'inventory_adjustment', $6, $7)
              `,
              [vendorId, debitAccount, countEntryDate, desc, absCost, adjRow.id, actorProfileId, creditAccount],
            );
          }
        } else {
          const invUpd = await tx.execute(
            `
              UPDATE pharmacy_inventory
              SET last_counted_at = CURRENT_TIMESTAMP,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = $1 AND vendor_id = $2 AND quantity = $3 AND $4 >= reserved_quantity
            `,
            [line.inventory.id, vendorId, line.expectedQuantity, line.countedQuantity],
          );
          if (invUpd.rowCount !== 1) {
            throw new InventoryAdjustmentError("Inventory changed while the count was being completed. Refresh and recount.");
          }
        }
      }

      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: "inventory.count.completed",
        entityType: "inventory_count_session",
        entityId: saved.id,
        before: { scopeLabel },
        after: {
          sessionNumber,
          lineCount: variances.length,
          varianceLineCount,
          netVarianceQuantity,
          lines: variances.map((line) => ({
            inventoryId: line.inventory.id,
            expectedQuantity: line.expectedQuantity,
            countedQuantity: line.countedQuantity,
            quantityDelta: line.quantityDelta,
          })),
        },
        requestId,
      });

      return { ...saved, duplicate: false as const };
    } catch (error) {
      if (error instanceof InventoryAdjustmentError) throw error;
      mapGuardError(error);
    }
  });
}

export async function completeInventoryCount(input: CompleteCountInput) {
  if (isPgAdjustmentDb(input.db)) {
    return completePgInventoryCount(input.db, input);
  }

  const db = input.db as D1Database;
  const { vendorId, actorProfileId, requestId = "" } = input;
  const key = idempotencyKey(input.idempotencyKey);
  const existing = await countSessionByKey(db, vendorId, key);
  if (existing) {
    await assertSameCount(db, existing, input);
    return { ...existing, duplicate: true as const };
  }
  const scopeLabel = input.scopeLabel.trim().slice(0, 120);
  const notes = (input.notes ?? "").trim().slice(0, 300);
  if (scopeLabel.length < 3) throw new InventoryAdjustmentError("Enter a count scope of at least 3 characters", 400);
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 100) {
    throw new InventoryAdjustmentError("Choose between 1 and 100 inventory batches to count", 400);
  }
  const normalized = new Map<number, { expectedQuantity: number; countedQuantity: number }>();
  for (const raw of input.lines) {
    const inventoryId = integer(raw.inventoryId, "Inventory batch", 1, 1_000_000_000);
    if (normalized.has(inventoryId)) throw new InventoryAdjustmentError("An inventory batch appears twice in this count", 400);
    normalized.set(inventoryId, {
      expectedQuantity: integer(raw.expectedQuantity, "Expected quantity", 0),
      countedQuantity: integer(raw.countedQuantity, "Counted quantity", 0),
    });
  }
  const placeholders = [...normalized].map(() => "?").join(",");
  const [hasReservedFree, hasInvBranch, hasSessionBranch, hasAdjBranch, ledgerCaps] = await Promise.all([
    hasTableColumn(db, "pharmacy_inventory", "reserved_free_quantity"),
    hasTableColumn(db, "pharmacy_inventory", "branch_id"),
    hasTableColumn(db, "inventory_count_sessions", "branch_id"),
    hasTableColumn(db, "inventory_adjustments", "branch_id"),
    detectStockLedgerCapabilities(db),
  ]);
  const inventoryResult = await db.prepare(`SELECT inventory.id, inventory.product_id AS productId,
      ${hasInvBranch ? "inventory.branch_id AS branchId," : "NULL AS branchId,"}
      product.name AS productName,
      inventory.batch_number AS batchNumber, inventory.quantity,
      COALESCE(inventory.free_quantity, 0) AS freeQuantity,
      ${hasReservedFree ? "COALESCE(inventory.reserved_free_quantity, 0)" : "0"} AS reservedFreeQuantity,
      COALESCE(inventory.purchase_price_paise, 0) AS purchasePricePaise,
      inventory.reserved_quantity AS reservedQuantity
    FROM pharmacy_inventory inventory JOIN products product ON product.id = inventory.product_id
    WHERE inventory.vendor_id = ? AND inventory.id IN (${placeholders}) ORDER BY inventory.id`)
    .bind(vendorId, ...normalized.keys()).all<InventorySnapshot>();
  if (inventoryResult.results.length !== normalized.size) throw new InventoryAdjustmentError("A selected inventory batch was not found", 404);
  for (const inventory of inventoryResult.results) {
    if (hasInvBranch && input.branchId && inventory.branchId && Number(inventory.branchId) !== Number(input.branchId)) {
      throw new InventoryAdjustmentError(`${inventory.productName}: batch belongs to a different branch`, 403);
    }
    const line = normalized.get(inventory.id)!;
    if (inventory.quantity !== line.expectedQuantity) throw new InventoryAdjustmentError(`${inventory.productName}: inventory changed before the count was submitted`);
    if (line.countedQuantity < inventory.reservedQuantity) {
      throw new InventoryAdjustmentError(`${inventory.productName}: counted stock cannot be below ${inventory.reservedQuantity} reserved units`);
    }
  }
  const sessionNumber = referenceNumber("COUNT");
  const countEntryDate = istDateString();
  let accountingMode;
  try {
    accountingMode = await resolveVendorAccountingMode(db, vendorId, countEntryDate);
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new InventoryAdjustmentError(error.message, error.status);
    }
    throw error;
  }
  const variances = inventoryResult.results.map((inventory) => ({
    inventory,
    ...normalized.get(inventory.id)!,
    quantityDelta: normalized.get(inventory.id)!.countedQuantity - normalized.get(inventory.id)!.expectedQuantity,
  }));
  const varianceLineCount = variances.filter((line) => line.quantityDelta !== 0).length;
  const netVarianceQuantity = variances.reduce((sum, line) => sum + line.quantityDelta, 0);
  const statements: D1PreparedStatement[] = [
    db.prepare(`INSERT INTO inventory_count_sessions
      (session_number, idempotency_key, vendor_id, ${hasSessionBranch ? "branch_id, " : ""}scope_label, notes, status,
        line_count, variance_line_count, net_variance_quantity, completed_by_profile_id)
      VALUES (?, ?, ?, ${hasSessionBranch ? "?, " : ""}?, ?, 'completed', ?, ?, ?, ?)`)
      .bind(sessionNumber, key, vendorId, ...(hasSessionBranch ? [input.branchId ?? inventoryResult.results[0]?.branchId ?? null] : []), scopeLabel, notes, variances.length,
        varianceLineCount, netVarianceQuantity, actorProfileId),
  ];
  const inventoryUpdateResultIndexes: number[] = [];
  for (const line of variances) {
    statements.push(db.prepare(`INSERT INTO inventory_count_lines
      (count_session_id, inventory_id, expected_quantity, counted_quantity, variance_quantity,
        reserved_quantity_snapshot)
      SELECT session.id, ?, ?, ?, ?, ? FROM inventory_count_sessions session
      WHERE session.session_number = ? AND session.vendor_id = ?`)
      .bind(line.inventory.id, line.expectedQuantity, line.countedQuantity, line.quantityDelta,
        line.inventory.reservedQuantity, sessionNumber, vendorId));
    if (line.quantityDelta !== 0) {
      const adjustmentNumber = referenceNumber("ADJ");
      const lineKey = `${key}:${line.inventory.id}`;
      const entryDate = countEntryDate;
      const costImpact = adjustmentCostImpact({
        expectedQuantity: line.expectedQuantity,
        freeQuantity: line.inventory.freeQuantity,
        reservedQuantity: line.inventory.reservedQuantity,
        reservedFreeQuantity: line.inventory.reservedFreeQuantity,
        purchasePricePaise: line.inventory.purchasePricePaise,
        quantityDelta: line.quantityDelta,
      });
      const lineAdjustmentId = accountingMode.mode === "gl"
        ? await allocateEntityId(db, "inventory_adjustments")
        : null;
      statements.push(
        lineAdjustmentId !== null
          ? db.prepare(`INSERT INTO inventory_adjustments
            (id, adjustment_number, idempotency_key, vendor_id, ${hasAdjBranch ? "branch_id, " : ""}inventory_id, source_type, source_id,
              reason_code, reason_label, expected_quantity, quantity_before, quantity_delta, balance_after,
              reserved_quantity_snapshot, unit_cost_paise, cost_paise, free_quantity_delta, notes, created_by_profile_id)
            SELECT ?, ?, ?, ?, ${hasAdjBranch ? "?, " : ""}?, 'cycle_count', session.id, 'cycle_count_variance', 'Cycle-count variance', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM inventory_count_sessions session WHERE session.session_number = ? AND session.vendor_id = ?`)
            .bind(lineAdjustmentId, adjustmentNumber, lineKey, vendorId, ...(hasAdjBranch ? [line.inventory.branchId ?? input.branchId ?? null] : []), line.inventory.id, line.expectedQuantity,
              line.expectedQuantity, line.quantityDelta, line.countedQuantity, line.inventory.reservedQuantity,
              costImpact.unitCostPaise, costImpact.costPaise, costImpact.freeQuantityDelta,
              `Cycle count ${sessionNumber}`, actorProfileId, sessionNumber, vendorId)
          : db.prepare(`INSERT INTO inventory_adjustments
            (adjustment_number, idempotency_key, vendor_id, ${hasAdjBranch ? "branch_id, " : ""}inventory_id, source_type, source_id,
              reason_code, reason_label, expected_quantity, quantity_before, quantity_delta, balance_after,
              reserved_quantity_snapshot, unit_cost_paise, cost_paise, free_quantity_delta, notes, created_by_profile_id)
            SELECT ?, ?, ?, ${hasAdjBranch ? "?, " : ""}?, 'cycle_count', session.id, 'cycle_count_variance', 'Cycle-count variance', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM inventory_count_sessions session WHERE session.session_number = ? AND session.vendor_id = ?`)
            .bind(adjustmentNumber, lineKey, vendorId, ...(hasAdjBranch ? [line.inventory.branchId ?? input.branchId ?? null] : []), line.inventory.id, line.expectedQuantity,
              line.expectedQuantity, line.quantityDelta, line.countedQuantity, line.inventory.reservedQuantity,
              costImpact.unitCostPaise, costImpact.costPaise, costImpact.freeQuantityDelta,
              `Cycle count ${sessionNumber}`, actorProfileId, sessionNumber, vendorId),
      );
      inventoryUpdateResultIndexes.push(statements.length);
      statements.push(db.prepare(`UPDATE pharmacy_inventory
          SET quantity = ?,
              free_quantity = MAX(0, COALESCE(free_quantity, 0) + ?),
              last_counted_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND vendor_id = ? AND quantity = ? AND ? >= reserved_quantity`)
        .bind(line.countedQuantity, costImpact.freeQuantityDelta, line.inventory.id, vendorId, line.expectedQuantity, line.countedQuantity));
      statements.push(
        ledgerCaps.hasGroup2Snapshots
          ? db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, product_id, movement_type,
              quantity_before, quantity_delta, balance_after,
              physical_before, physical_after, reserved_before, reserved_after, available_before, available_after,
              batch_number, reference_type, reference_id, reason, actor_profile_id)
            SELECT adjustment.vendor_id, inventory.branch_id, adjustment.inventory_id, inventory.product_id, 'cycle_count_adjustment',
              adjustment.expected_quantity, adjustment.quantity_delta, inventory.quantity,
              adjustment.expected_quantity, inventory.quantity, inventory.reserved_quantity, inventory.reserved_quantity,
              adjustment.expected_quantity - inventory.reserved_quantity, inventory.quantity - inventory.reserved_quantity,
              inventory.batch_number, 'inventory_adjustment', adjustment.id,
              'Cycle count ' || ?, adjustment.created_by_profile_id
            FROM inventory_adjustments adjustment JOIN pharmacy_inventory inventory ON inventory.id = adjustment.inventory_id
            WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
            .bind(sessionNumber, adjustmentNumber, vendorId)
          : ledgerCaps.hasBranchColumns
            ? db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, movement_type,
                quantity_before, quantity_delta, balance_after, batch_number, reference_type, reference_id, reason, actor_profile_id)
              SELECT adjustment.vendor_id, inventory.branch_id, adjustment.inventory_id, 'cycle_count_adjustment',
                adjustment.expected_quantity, adjustment.quantity_delta, inventory.quantity, inventory.batch_number, 'inventory_adjustment', adjustment.id,
                'Cycle count ' || ?, adjustment.created_by_profile_id
              FROM inventory_adjustments adjustment JOIN pharmacy_inventory inventory ON inventory.id = adjustment.inventory_id
              WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
              .bind(sessionNumber, adjustmentNumber, vendorId)
            : db.prepare(`INSERT INTO stock_ledger (vendor_id, inventory_id, movement_type,
                quantity_delta, balance_after, reference_type, reference_id, reason, actor_profile_id)
              SELECT adjustment.vendor_id, adjustment.inventory_id, 'cycle_count_adjustment',
                adjustment.quantity_delta, inventory.quantity, 'inventory_adjustment', adjustment.id,
                'Cycle count ' || ?, adjustment.created_by_profile_id
              FROM inventory_adjustments adjustment JOIN pharmacy_inventory inventory ON inventory.id = adjustment.inventory_id
              WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
              .bind(sessionNumber, adjustmentNumber, vendorId),
      );
      if (accountingMode.mode === "gl") {
        assertNoLegacyDualPosting(accountingMode.mode, "gl", "cycle count inventory adjustment");
        try {
          const glPrepared = await prepareInventoryAdjustmentGlStatements({
            db,
            vendorId,
            actorProfileId,
            adjustmentId: lineAdjustmentId!,
            adjustmentNumber,
            entryDate,
            sourceType: "cycle_count",
            reasonCode: "cycle_count_variance",
            reasonLabel: "Cycle-count variance",
            costPaise: costImpact.costPaise,
            idempotencyKey: lineKey,
            requestId,
          });
          statements.push(...glPrepared.statements);
        } catch (error) {
          if (error instanceof GlDomainError) {
            throw new InventoryAdjustmentError(error.message, error.status);
          }
          throw error;
        }
      } else {
        assertNoLegacyDualPosting(accountingMode.mode, "legacy", "cycle count inventory adjustment");
        if (costImpact.costPaise !== 0) {
          const absCost = Math.abs(costImpact.costPaise);
          const debitAccount = costImpact.costPaise < 0 ? "INVENTORY_SHRINKAGE" : "INVENTORY";
          const creditAccount = costImpact.costPaise < 0 ? "INVENTORY" : "INVENTORY_ADJUSTMENT_GAIN";
          statements.push(
            db.prepare(`INSERT INTO ledger_entries
              (vendor_id, account_code, entry_date, description, debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id)
              SELECT adjustment.vendor_id, ?, ?, 'Cycle count ' || ?, ?, 0, 'inventory_adjustment', adjustment.id, adjustment.created_by_profile_id
              FROM inventory_adjustments adjustment WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
              .bind(debitAccount, entryDate, sessionNumber, absCost, adjustmentNumber, vendorId),
            db.prepare(`INSERT INTO ledger_entries
              (vendor_id, account_code, entry_date, description, debit_paise, credit_paise, reference_type, reference_id, created_by_profile_id)
              SELECT adjustment.vendor_id, ?, ?, 'Cycle count ' || ?, 0, ?, 'inventory_adjustment', adjustment.id, adjustment.created_by_profile_id
              FROM inventory_adjustments adjustment WHERE adjustment.adjustment_number = ? AND adjustment.vendor_id = ?`)
              .bind(creditAccount, entryDate, sessionNumber, absCost, adjustmentNumber, vendorId),
          );
        }
      }
    } else {
      inventoryUpdateResultIndexes.push(statements.length);
      statements.push(db.prepare(`UPDATE pharmacy_inventory SET last_counted_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP WHERE id = ? AND vendor_id = ? AND quantity = ? AND ? >= reserved_quantity`)
        .bind(line.inventory.id, vendorId, line.expectedQuantity, line.countedQuantity));
    }
  }
  let results: D1Result<unknown>[];
  try {
    results = await db.batch(statements);
  } catch (error) {
    const duplicate = await countSessionByKey(db, vendorId, key);
    if (duplicate) {
      await assertSameCount(db, duplicate, input);
      return { ...duplicate, duplicate: true as const };
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new InventoryAdjustmentError(mapped.message, mapped.status);
      }
    }
    mapGuardError(error);
  }
  if (inventoryUpdateResultIndexes.some((index) => Number(results[index]?.meta.changes ?? 0) !== 1)) {
    throw new InventoryAdjustmentError("Inventory changed while the count was being completed. Refresh and recount.");
  }
  const saved = await countSessionByKey(db, vendorId, key);
  if (!saved) throw new Error("Inventory count could not be loaded");
  await appendAuditEvent({
    vendorId, actorProfileId, action: "inventory.count.completed", entityType: "inventory_count_session",
    entityId: saved.id, before: { scopeLabel }, after: {
      sessionNumber, lineCount: variances.length, varianceLineCount, netVarianceQuantity,
      lines: variances.map((line) => ({ inventoryId: line.inventory.id, expectedQuantity: line.expectedQuantity,
        countedQuantity: line.countedQuantity, quantityDelta: line.quantityDelta })),
    }, requestId,
  }, db);
  return { ...saved, duplicate: false as const };
}
