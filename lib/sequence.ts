const SEQUENCE_TABLES = {
  expenses: "expenses",
  categories: "categories",
  dosage_forms: "dosage_forms",
  offline_sales: "offline_sales",
  sales_returns: "sales_returns",
  refund_payouts: "refund_payouts",
  supplier_payments: "supplier_payments",
  customer_credit_collections: "customer_credit_collections",
  inventory_adjustments: "inventory_adjustments",
  journal_entries: "journal_entries",
  purchase_receipts: "purchase_receipts",
  supplier_returns: "supplier_returns",
  cod_collections: "cod_collections",
  cod_remittances: "cod_remittances",
  cod_deposit_verifications: "cod_deposit_verifications",
  cod_discrepancies: "cod_discrepancies",
  razorpay_settlements: "razorpay_settlements",
  razorpay_settlement_exceptions: "razorpay_settlement_exceptions",
} as const;

export type SequenceEntity = keyof typeof SEQUENCE_TABLES;

async function incrementExistingSequence(db: D1Database, entity: SequenceEntity): Promise<number> {
  const table = SEQUENCE_TABLES[entity];
  const updated = await db.prepare(
    `UPDATE entity_sequences
     SET last_value = MAX(last_value, COALESCE((SELECT MAX(id) FROM ${table}), 0)) + 1
     WHERE entity_name = ?
     RETURNING last_value AS id`,
  ).bind(entity).first<{ id: number }>();
  if (updated && Number.isInteger(updated.id) && updated.id >= 1) {
    return updated.id;
  }

  await db.prepare(
    `INSERT OR IGNORE INTO entity_sequences (entity_name, last_value)
     VALUES (?, COALESCE((SELECT MAX(id) FROM ${table}), 0))`,
  ).bind(entity).run();

  const retried = await db.prepare(
    `UPDATE entity_sequences
     SET last_value = MAX(last_value, COALESCE((SELECT MAX(id) FROM ${table}), 0)) + 1
     WHERE entity_name = ?
     RETURNING last_value AS id`,
  ).bind(entity).first<{ id: number }>();
  if (!retried || !Number.isInteger(retried.id) || retried.id < 1) {
    throw new Error(`Identifier sequence for ${entity} could not be allocated`);
  }
  return retried.id;
}

/**
 * Atomically allocates a monotonic primary-key identifier using a write-locked sequence row,
 * avoiding concurrent COALESCE(MAX(id), 0) + 1 race collisions in SQLite / D1.
 */
export async function allocateEntityId(db: D1Database, entity: SequenceEntity): Promise<number> {
  try {
    return await incrementExistingSequence(db, entity);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/no such table:\s*entity_sequences/i.test(message)) {
      throw error;
    }
    await db.prepare(
      "CREATE TABLE IF NOT EXISTS entity_sequences (entity_name TEXT PRIMARY KEY NOT NULL, last_value INTEGER NOT NULL DEFAULT 0)",
    ).run();
    return incrementExistingSequence(db, entity);
  }
}
