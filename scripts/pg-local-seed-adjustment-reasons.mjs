// Guarded local repair for canonical PostgreSQL adjustment reason reference rows.
// Dry run by default; never overwrites an existing reason or business record.
import { readFileSync } from "node:fs";
import pg from "pg";

const apply = process.argv.includes("--apply");
if (process.argv.some((arg) => arg.startsWith("--") && arg !== "--apply")) {
  throw new Error("Usage: node scripts/pg-local-seed-adjustment-reasons.mjs [--apply]");
}

function config() {
  const entries = readFileSync(".dev.vars", "utf8").split(/\r?\n/)
    .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
    .filter(Boolean)
    .map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, "")]);
  const vars = Object.fromEntries(entries);
  if (!/^(1|true)$/i.test(vars.URMED_USE_POSTGRES ?? "")
    || vars.APP_STAGE !== "integration" || vars.URMED_LOCAL_TEST_AUTH !== "1") {
    throw new Error("Explicit local PostgreSQL integration mode is required");
  }
  const connectionString = vars.URMED_PG_DATABASE_URL || vars.DATABASE_URL;
  if (!connectionString) throw new Error("Local PostgreSQL URL is missing");
  const target = new URL(connectionString);
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(target.hostname)) {
    throw new Error("Refusing a non-loopback PostgreSQL target");
  }
  return { connectionString, database: decodeURIComponent(target.pathname.slice(1)) };
}

function reasonRows(sql) {
  const rows = [...sql.matchAll(/\('([^']+)', '([^']+)', '(increase|decrease|both)', (TRUE|FALSE|1|0), (TRUE|FALSE|1|0), (\d+)\)/g)]
    .map((match) => ({
      code: match[1], label: match[2], direction: match[3],
      requiresNotes: ["TRUE", "1"].includes(match[4]),
      active: ["TRUE", "1"].includes(match[5]), sortOrder: Number(match[6]),
    }));
  if (rows.length !== 8 || new Set(rows.map((row) => row.code)).size !== 8) {
    throw new Error("Canonical adjustment reason definitions are incomplete");
  }
  return rows;
}

const sqlite = readFileSync("drizzle/0041_inventory_reconciliation.sql", "utf8");
const postgres = readFileSync("db/pg/0005_adjustment_reasons.sql", "utf8");
const canonical = reasonRows(sqlite.slice(sqlite.indexOf("INSERT INTO `inventory_adjustment_reason_codes`")));
if (JSON.stringify(canonical) !== JSON.stringify(reasonRows(postgres))) {
  throw new Error("PostgreSQL adjustment reasons differ from the canonical D1 migration");
}

const target = config();
const client = new pg.Client({ connectionString: target.connectionString });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SET LOCAL search_path = public");
  await client.query("SELECT pg_advisory_xact_lock(895121, 5)");
  const identity = (await client.query("SELECT current_database() AS database, current_schema() AS schema")).rows[0];
  if (identity.database !== target.database || identity.schema !== "public") {
    throw new Error("Local PostgreSQL database or schema identity mismatch");
  }
  const safety = (await client.query(`SELECT
    (SELECT COUNT(*)::int FROM accounting_cutover_configs WHERE gl_enabled OR cutover_date IS NOT NULL) AS cutover,
    (SELECT COUNT(*)::int FROM journal_entries) AS journals`)).rows[0];
  if (safety.cutover || safety.journals) throw new Error("GL/T0 guard failed; no reference rows inserted");

  const existing = (await client.query(
    `SELECT code, label, direction, requires_notes AS "requiresNotes", active, sort_order AS "sortOrder"
     FROM inventory_adjustment_reason_codes WHERE code = ANY($1::text[]) OR label = ANY($2::text[])`,
    [canonical.map((row) => row.code), canonical.map((row) => row.label)],
  )).rows;
  const byCode = new Map(existing.map((row) => [row.code, row]));
  for (const row of existing) {
    const expected = canonical.find((item) => item.code === row.code);
    if (!expected || JSON.stringify(row) !== JSON.stringify(expected)) {
      throw new Error(`Existing adjustment reason ${row.code} differs from canonical data; no overwrite`);
    }
  }
  const missing = canonical.filter((row) => !byCode.has(row.code));
  if (apply) {
    await client.query(postgres);
    const count = (await client.query("SELECT COUNT(*)::int AS n FROM inventory_adjustment_reason_codes WHERE code = ANY($1::text[])",
      [canonical.map((row) => row.code)])).rows[0].n;
    if (count !== canonical.length) throw new Error("Canonical reason verification failed");
    await client.query("COMMIT");
    console.log(`Applied ${missing.length} missing canonical adjustment reason(s) to local PostgreSQL.`);
  } else {
    await client.query("ROLLBACK");
    console.log(`Dry run: ${missing.length} canonical adjustment reason(s) missing.`);
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
