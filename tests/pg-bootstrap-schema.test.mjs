import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import pg from "pg";

test("fresh PostgreSQL bootstrap matches the generated table/column inventory and GL boundary", {
  skip: !process.env.URMED_PG_BOOTSTRAP_URL && "Requires isolated URMED_PG_BOOTSTRAP_URL",
}, async () => {
  const url = new URL(process.env.URMED_PG_BOOTSTRAP_URL);
  assert.match(decodeURIComponent(url.pathname), /^\/urmed_bootstrap_[a-z0-9_]+$/);
  assert.ok(["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname));
  const snapshot = JSON.parse(await readFile("drizzle-pg/meta/0000_snapshot.json", "utf8"));
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  try {
    const tables = await db.query(`SELECT table_name FROM information_schema.tables
      WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> 'urmed_schema_migrations'`);
    assert.deepEqual(tables.rows.map((row) => row.table_name).sort(),
      Object.values(snapshot.tables).map((table) => table.name).sort());
    const columns = await db.query(`SELECT c.table_name, c.column_name FROM information_schema.columns c
      JOIN pg_class r ON r.relname=c.table_name AND r.relkind IN ('r','p')
      JOIN pg_namespace n ON n.oid=r.relnamespace AND n.nspname=c.table_schema
      WHERE c.table_schema='public' AND c.table_name <> 'urmed_schema_migrations'`);
    const actual = columns.rows.map((row) => `${row.table_name}.${row.column_name}`).sort();
    const expected = Object.values(snapshot.tables).flatMap((table) =>
      Object.keys(table.columns).map((name) => `${table.name}.${name}`)).sort();
    assert.equal(actual.length, expected.length, "base column count");
    assert.deepEqual(actual.filter((name) => !expected.includes(name)), [], "unexpected columns");
    assert.deepEqual(expected.filter((name) => !actual.includes(name)), [], "missing columns");
    const counts = (await db.query(`SELECT
      (SELECT count(*)::int FROM public.urmed_schema_migrations) AS migrations,
      (SELECT count(*)::int FROM pg_views WHERE schemaname='public') AS views,
      (SELECT count(*)::int FROM pg_indexes WHERE schemaname='public') AS indexes,
      (SELECT count(*)::int FROM pg_sequences WHERE schemaname='public') AS sequences,
      (SELECT count(*)::int FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
        WHERE n.nspname='public' AND c.contype='f') AS foreign_keys,
      (SELECT count(*)::int FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
        WHERE n.nspname='public' AND c.contype='c') AS checks,
      (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) AS triggers,
      (SELECT count(*)::int FROM public.inventory_adjustment_reason_codes) AS reasons,
      (SELECT count(*)::int FROM public.accounting_cutover_configs) AS cutovers,
      (SELECT count(*)::int FROM public.journal_entries) AS journals`)).rows[0];
    assert.deepEqual(counts, { migrations: 6, views: 5, indexes: 339, sequences: 95,
      foreign_keys: 240, checks: 111, triggers: 150, reasons: 8, cutovers: 0, journals: 0 });
  } finally {
    await db.end();
  }
});
