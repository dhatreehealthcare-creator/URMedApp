// Local-only PostgreSQL bootstrap. Never point this at the shared development DB.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrations = [
  "drizzle-pg/0000_little_susan_delgado.sql",
  "db/pg/0001_extensions_and_constraints.sql",
  "db/pg/0002_triggers.sql",
  "db/pg/0003_views.sql",
  "db/pg/0004_search_indexes.sql",
  "db/pg/0005_adjustment_reasons.sql",
  "db/pg/0006_medby_phase2_phase3_staging.sql",
  "db/pg/0007_medby_group1_catalogue_matching.sql",
  "db/pg/0008_medby_group2_inventory_stock.sql",
  "db/pg/0009_medby_group3_vendor_portal.sql",
  "db/pg/0010_medby_group4_customer_checkout_idempotency.sql",
  "db/pg/0011_medby_group5_prescription_management.sql",
];

async function manifest() {
  return Promise.all(migrations.map(async (name) => {
    const sql = await readFile(path.join(root, name), "utf8");
    return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  }));
}

async function history(client) {
  const exists = await client.query("SELECT to_regclass('public.urmed_schema_migrations') AS name");
  if (!exists.rows[0].name) return null;
  const result = await client.query("SELECT ordinal, name, checksum FROM public.urmed_schema_migrations ORDER BY ordinal");
  return result.rows;
}

function verifyHistory(applied, files) {
  if (applied.length > files.length) throw new Error("Migration history has unexpected extra entries");
  for (let index = 0; index < applied.length; index += 1) {
    const row = applied[index];
    if (row.ordinal !== index + 1 || row.name !== files[index].name) {
      throw new Error(`Migration history is missing, reordered, or unexpected at position ${index + 1}`);
    }
    if (row.checksum !== files[index].checksum) throw new Error(`Migration checksum changed: ${row.name}`);
  }
}

async function run() {
  const mode = process.argv[2] ?? "--status";
  if (!["--status", "--apply"].includes(mode) || process.argv.length > 3) {
    throw new Error("Usage: node scripts/pg-bootstrap.mjs [--status|--apply]");
  }
  const rawUrl = process.env.URMED_PG_BOOTSTRAP_URL;
  if (!rawUrl) throw new Error("URMED_PG_BOOTSTRAP_URL is required");
  const url = new URL(rawUrl);
  const dbName = decodeURIComponent(url.pathname.slice(1));
  if (!(["postgres:", "postgresql:"].includes(url.protocol)
      && ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname)
      && /^urmed_bootstrap_[a-z0-9_]+$/.test(dbName))) {
    throw new Error("Bootstrap runner requires an isolated loopback urmed_bootstrap_* database");
  }
  const files = await manifest();
  const client = new pg.Client({ connectionString: rawUrl });
  await client.connect();
  try {
    await client.query("SET search_path TO public");
    const identity = await client.query("SELECT current_database() AS name");
    if (identity.rows[0].name !== dbName) throw new Error("Database identity does not match the connection URL");
    if (mode === "--apply") await client.query("SELECT pg_advisory_lock(8675309, 1)");
    try {
      const applied = (await history(client)) ?? [];
      verifyHistory(applied, files);
      if (applied.length === 0) {
        const objects = await client.query(`SELECT count(*)::int AS n FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m','S','f')
            AND c.relname <> 'urmed_schema_migrations'`);
        if (objects.rows[0].n !== 0) throw new Error("Untracked objects exist in the target database");
      }
      if (mode === "--status") {
        console.log(`Database ${dbName}: ${applied.length}/${files.length} migrations applied`);
        for (const file of files) console.log(`${applied.some((row) => row.name === file.name) ? "applied" : "pending"} ${file.name}`);
        return;
      }
      for (let index = applied.length; index < files.length; index += 1) {
        const file = files[index];
        try {
          await client.query("BEGIN");
          await client.query(`CREATE TABLE IF NOT EXISTS public.urmed_schema_migrations (
            ordinal integer PRIMARY KEY, name text NOT NULL UNIQUE, checksum text NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now())`);
          await client.query(file.sql);
          await client.query("INSERT INTO public.urmed_schema_migrations (ordinal, name, checksum) VALUES ($1, $2, $3)",
            [index + 1, file.name, file.checksum]);
          await client.query("COMMIT");
          console.log(`applied ${file.name}`);
        } catch (error) {
          await client.query("ROLLBACK");
          throw new Error(`Migration failed: ${file.name} (PostgreSQL code ${error.code ?? "unknown"})`, { cause: error });
        }
      }
      console.log(`Database ${dbName}: ${files.length}/${files.length} migrations applied`);
    } finally {
      if (mode === "--apply") await client.query("SELECT pg_advisory_unlock(8675309, 1)");
    }
  } finally {
    await client.end();
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
