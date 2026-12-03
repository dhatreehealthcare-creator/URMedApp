import { prepareBalancedJournalPosting } from "./gl-posting.ts";
import type { PreparedSalesGlResult } from "./sales-gl.ts";

/**
 * Prepares balanced GL statements for a physical inventory adjustment or cycle-count variance:
 * - Decrease in paid cost (`costPaise < 0`): Dr `5120` (expiry write-off) or `5110` (damage/shrinkage) / Cr `1310` Inventory
 * - Increase in paid cost (`costPaise > 0`): Dr `1310` Inventory / Cr `4330` Inventory Cycle-Count Gain
 * - Zero-cost free bonus quantity adjustments (`costPaise === 0`) emit zero GL lines (`OD-01`).
 * - Section 17(5)(h) ITC reversal (`5130` / `151x`) remains deferred pending CA sign-off (`OD-06`).
 */
export async function prepareInventoryAdjustmentGlStatements(input: {
  db: D1Database;
  vendorId: number;
  actorProfileId: number;
  adjustmentId: number;
  adjustmentNumber: string;
  entryDate: string;
  sourceType: "manual" | "cycle_count";
  reasonCode: string;
  reasonLabel: string;
  costPaise: number;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<PreparedSalesGlResult> {
  if (input.costPaise === 0) {
    return { journalEntryId: null, journalNumber: null, statements: [] };
  }

  const absCost = Math.abs(input.costPaise);
  const decrease = input.costPaise < 0;
  const debitCode = decrease
    ? (input.reasonCode === "expiry_write_off" ? "5120" : "5110")
    : "1310";
  const creditCode = decrease ? "1310" : "4330";
  const keySuffix = input.idempotencyKey ? input.idempotencyKey : `adj:${input.adjustmentId}`;

  const prepared = await prepareBalancedJournalPosting({
    db: input.db,
    entityScope: "vendor",
    vendorId: input.vendorId,
    entryDate: input.entryDate,
    entryType: "system_posting",
    idempotencyKey: `gl:inv-adj:${input.adjustmentId}:${keySuffix}`.slice(0, 128),
    narration: `${input.reasonLabel} (${input.adjustmentNumber})`.slice(0, 400),
    actorProfileId: input.actorProfileId,
    lines: [
      {
        accountCode: debitCode,
        debitPaise: absCost,
        creditPaise: 0,
        lineMemo: `${input.reasonLabel} ${input.adjustmentNumber}`,
      },
      {
        accountCode: creditCode,
        debitPaise: 0,
        creditPaise: absCost,
        lineMemo: `${input.reasonLabel} ${input.adjustmentNumber}`,
      },
    ],
    source: {
      sourceTable: "inventory_adjustments",
      sourceId: input.adjustmentId,
      postingEvent: input.sourceType === "cycle_count" ? "cycle_count_adjusted" : "manual_inventory_adjusted",
    },
    requestId: input.requestId,
  });

  if (prepared.replayed) {
    return {
      journalEntryId: prepared.detail.journalEntry.id,
      journalNumber: prepared.detail.journalEntry.journalNumber,
      statements: [],
    };
  }
  return {
    journalEntryId: prepared.journalId,
    journalNumber: prepared.journalNumber,
    statements: prepared.statements,
  };
}
