// Local-only: apply db/pg/0012_medicine_catalog_reference.sql to the loopback dev
// database. Safe to re-run; every statement in that file uses IF NOT EXISTS guards.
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

const file = "db/pg/0012_medicine_catalog_reference.sql";
const client = new pg.Client({ connectionString });
await client.connect();
try {
  const sql = await readFile(file, "utf8");
  await client.query("BEGIN");
  try {
    await client.query(sql);
    await client.query("COMMIT");
    console.log(`applied ${file}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw new Error(`Migration failed: ${file}`, { cause: error });
  }
} finally {
  await client.end();
}
