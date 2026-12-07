// Local-only: apply the missing idempotent Postgres migrations (0006-0011) to the loopback
// dev database so the vendor module's API routes (which assume the full current schema)
// work against it. Safe to re-run; every statement in these files uses IF NOT EXISTS guards.
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import pg from "pg";

const variables = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/)
  .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
  .filter(Boolean)
  .map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, "")]));
const connectionString = variables.URMED_PG_DATABASE_URL || variables.DATABASE_URL;
const target = new URL(connectionString);
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(target.hostname)) {
  throw new Error("Refusing a non-loopback PostgreSQL target");
}

const files = [
  "db/pg/0006_medby_phase2_phase3_staging.sql",
  "db/pg/0007_medby_group1_catalogue_matching.sql",
  "db/pg/0008_medby_group2_inventory_stock.sql",
  "db/pg/0009_medby_group3_vendor_portal.sql",
  "db/pg/0010_medby_group4_customer_checkout_idempotency.sql",
  "db/pg/0011_medby_group5_prescription_management.sql",
];

const client = new pg.Client({ connectionString });
await client.connect();
try {
  for (const file of files) {
    const sql = await readFile(file, "utf8");
    // 0006's branch_id backfill UPDATEs legacy offline_sales rows; that table's
    // no-update immutability trigger only matters for application writes, not this
    // one-time structural backfill, so it is disabled for the duration of this file.
    const touchesOfflineSales = file.includes("0006_medby_phase2_phase3_staging");
    const touchesInventoryAdjustments = file.includes("0008_medby_group2_inventory_stock");
    const touchesStockLedger = file.includes("0008_medby_group2_inventory_stock");
    await client.query("BEGIN");
    try {
      if (touchesOfflineSales) await client.query("ALTER TABLE offline_sales DISABLE TRIGGER offline_sales_no_update");
      if (touchesInventoryAdjustments) await client.query("ALTER TABLE inventory_adjustments DISABLE TRIGGER inventory_adjustments_no_update");
      if (touchesStockLedger) await client.query("ALTER TABLE stock_ledger DISABLE TRIGGER stock_ledger_no_update");
      await client.query(sql);
      if (touchesOfflineSales) await client.query("ALTER TABLE offline_sales ENABLE TRIGGER offline_sales_no_update");
      if (touchesInventoryAdjustments) await client.query("ALTER TABLE inventory_adjustments ENABLE TRIGGER inventory_adjustments_no_update");
      if (touchesStockLedger) await client.query("ALTER TABLE stock_ledger ENABLE TRIGGER stock_ledger_no_update");
      await client.query("COMMIT");
      console.log(`applied ${file}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Migration failed: ${file}`, { cause: error });
    }
  }
} finally {
  await client.end();
}
