import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import pg from "pg";
import { allocateFefo } from "../../lib/order-controls.ts";

test("isolated PostgreSQL and D1 prepaid candidate selection agrees on FEFO splits and insufficiency", {
  skip: process.env.PG_FEFO_TEST !== "1" && "Set PG_FEFO_TEST=1 for explicit loopback PostgreSQL test",
}, async (t) => {
  const vars = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/)
    .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
    .filter(Boolean).map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, "")]));
  const connectionString = vars.URMED_PG_DATABASE_URL || vars.DATABASE_URL;
  assert.match(vars.URMED_USE_POSTGRES ?? "", /^(1|true)$/i);
  assert.ok(connectionString && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(connectionString).hostname));
  const client = new pg.Client({ connectionString });
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  await client.connect();
  try {
    await client.query("BEGIN");
    // Transaction-local tables shadow the shared business tables. ROLLBACK removes every row.
    await client.query(`CREATE TEMP TABLE pharmacy_inventory (
      id integer PRIMARY KEY, product_id integer, vendor_id integer, expiry_date date,
      quantity integer, reserved_quantity integer, active boolean, quarantine_status text,
      cold_chain_status text) ON COMMIT DROP`);
    await client.query("CREATE TEMP TABLE products (id integer PRIMARY KEY, active boolean) ON COMMIT DROP");
    await client.query("INSERT INTO products VALUES (1, true)");
    sqlite.exec(`CREATE TABLE products (id INTEGER PRIMARY KEY, active INTEGER);
      CREATE TABLE pharmacy_inventory (id INTEGER PRIMARY KEY, product_id INTEGER, vendor_id INTEGER,
        expiry_date TEXT, quantity INTEGER, reserved_quantity INTEGER, active INTEGER,
        quarantine_status TEXT, cold_chain_status TEXT);
      INSERT INTO products VALUES (1,1)`);
    const fixtures = [
      { id: 900, expiry: "2029-12-31", quantity: 8, reserved: 0 },
      { id: 11, expiry: "2028-01-31", quantity: 3, reserved: 1 },
      { id: 78, expiry: "2028-06-30", quantity: 4, reserved: 0 },
      { id: 3, expiry: "2025-01-01", quantity: 50, reserved: 0 },
      { id: 2, expiry: "2028-02-01", quantity: 1, reserved: 1 },
    ];
    for (const row of fixtures) {
      await client.query(`INSERT INTO pharmacy_inventory VALUES ($1,1,1,$2,$3,$4,true,'available','not_applicable')`,
        [row.id, row.expiry, row.quantity, row.reserved]);
      sqlite.prepare(`INSERT INTO pharmacy_inventory VALUES (?,1,1,?,?,?,1,'available','not_applicable')`)
        .run(row.id, row.expiry, row.quantity, row.reserved);
    }
    const pgRows = (await client.query(`SELECT i.id AS "inventoryId", i.expiry_date::text AS "expiryDate",
      i.quantity-i.reserved_quantity AS "availableQuantity"
      FROM pharmacy_inventory i JOIN products p ON p.id=i.product_id
      WHERE i.vendor_id=$1 AND i.product_id=$2 AND i.active=TRUE AND p.active=TRUE
        AND i.quarantine_status='available' AND i.expiry_date IS NOT NULL
        AND i.cold_chain_status IN ('not_applicable','within_range')
        AND i.expiry_date >= $3::date AND i.quantity-i.reserved_quantity>0
      ORDER BY i.id FOR UPDATE OF i`, [1, 1, "2026-12-03"])).rows;
    const d1Rows = sqlite.prepare(`SELECT i.id AS inventoryId, i.expiry_date AS expiryDate,
      i.quantity-i.reserved_quantity AS availableQuantity
      FROM pharmacy_inventory i JOIN products p ON p.id=i.product_id
      WHERE i.vendor_id=? AND i.product_id=? AND i.active=1 AND p.active=1
        AND i.quarantine_status='available' AND i.expiry_date IS NOT NULL
        AND i.cold_chain_status IN ('not_applicable','within_range')
        AND date(i.expiry_date)>=date(?) AND i.quantity-i.reserved_quantity>0
      ORDER BY date(i.expiry_date),i.id`).all(1, 1, "2026-12-03");
    const shape = (rows) => rows.map(({ inventoryId, expiryDate, allocatedQuantity }) => ({
      inventoryId, expiryDate, allocatedQuantity,
    }));
    const expected = [
      { inventoryId: 11, expiryDate: "2028-01-31", allocatedQuantity: 2 },
      { inventoryId: 78, expiryDate: "2028-06-30", allocatedQuantity: 3 },
    ];
    assert.deepEqual(shape(allocateFefo(5, pgRows)), expected);
    assert.deepEqual(shape(allocateFefo(5, d1Rows)), expected);
    assert.throws(() => allocateFefo(15, pgRows), /Insufficient eligible stock/);
    assert.throws(() => allocateFefo(15, d1Rows), /Insufficient eligible stock/);
    assert.deepEqual(pgRows.map((row) => row.inventoryId), [11, 78, 900]);
    assert.deepEqual(d1Rows.map((row) => row.inventoryId), [11, 78, 900]);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
});
