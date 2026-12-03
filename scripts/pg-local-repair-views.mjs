// Repairs only missing local PostgreSQL views after validating every definition.
// Dry run by default. This never resets schema objects or changes business rows.
import { readFileSync } from "node:fs";
import pg from "pg";

const expectedNames = [
  "inventory_alerts",
  "sellable_inventory",
  "vendor_compliance_summary",
  "v_cod_rider_custody_summary",
  "v_razorpay_clearing_reconciliation",
];

function localDatabaseUrl() {
  const entries = readFileSync(".dev.vars", "utf8").split(/\r?\n/)
    .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
    .filter(Boolean)
    .map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, "")]);
  const config = Object.fromEntries(entries);
  if (!/^(1|true)$/i.test(config.URMED_USE_POSTGRES ?? "")) {
    throw new Error("Local PostgreSQL is not explicitly enabled in .dev.vars");
  }
  const value = config.URMED_PG_DATABASE_URL || config.DATABASE_URL;
  if (!value) throw new Error("Local PostgreSQL URL is missing");
  const url = new URL(value);
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname)) {
    throw new Error("Refusing a non-loopback PostgreSQL target");
  }
  return { value, database: decodeURIComponent(url.pathname.slice(1)) };
}

function definitions() {
  const sql = readFileSync("db/pg/0003_views.sql", "utf8");
  const matches = [...sql.matchAll(/CREATE OR REPLACE VIEW\s+([a-z_][a-z_0-9]*)\s+AS\s+([\s\S]*?);\s*(?=--|CREATE OR REPLACE VIEW|$)/gi)];
  const found = new Map(matches.map((match) => [match[1], match[2].trim()]));
  if (found.size !== expectedNames.length || expectedNames.some((name) => !found.has(name))) {
    throw new Error("Repository view file does not contain exactly the five expected definitions");
  }
  return found;
}

const apply = process.argv.includes("--apply");
if (process.argv.some((arg) => arg.startsWith("--") && arg !== "--apply")) {
  throw new Error("Usage: node scripts/pg-local-repair-views.mjs [--apply]");
}
const target = localDatabaseUrl();
const views = definitions();
const client = new pg.Client({ connectionString: target.value });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SET LOCAL search_path = public, pg_temp");
  await client.query("SELECT pg_advisory_xact_lock(895121, 3)");
  const identity = (await client.query("SELECT current_database() AS database, current_schema() AS schema")).rows[0];
  if (identity.database !== target.database || identity.schema !== "public") {
    throw new Error("PostgreSQL database or schema differs from the local URL");
  }

  const missing = [];
  for (const name of expectedNames) {
    const expectedTemp = `_urmed_expected_${name}`;
    await client.query(`CREATE TEMP VIEW ${expectedTemp} AS ${views.get(name)}`);
    const expected = (await client.query("SELECT pg_get_viewdef(to_regclass($1), true) AS definition", [`pg_temp.${expectedTemp}`])).rows[0].definition;
    const existing = (await client.query("SELECT to_regclass($1) AS relation", [`public.${name}`])).rows[0].relation;
    if (!existing) {
      missing.push(name);
      continue;
    }
    const actual = (await client.query("SELECT pg_get_viewdef(to_regclass($1), true) AS definition", [`public.${name}`])).rows[0].definition;
    if (actual !== expected) throw new Error(`Existing view ${name} differs from the repository definition; no repair applied`);
  }

  if (apply) {
    for (const name of missing) {
      await client.query(`CREATE VIEW public.${name} AS ${views.get(name)}`);
    }
    for (const name of expectedNames) {
      const rows = (await client.query(`SELECT * FROM public.${name} LIMIT 1`)).rowCount;
      console.log(`${name}: present, representative query succeeded (${rows} row${rows === 1 ? "" : "s"})`);
    }
    await client.query("COMMIT");
    console.log(`Applied ${missing.length} missing view(s) to local database ${identity.database}.`);
  } else {
    await client.query("ROLLBACK");
    console.log(`Dry run on local database ${identity.database}: ${missing.length} missing view(s): ${missing.join(", ") || "none"}.`);
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
