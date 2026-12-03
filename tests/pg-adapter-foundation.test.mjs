import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  DbTransactionClosedError,
  UnsupportedD1SqlCompatibilityError,
  UnsupportedD1TransactionError,
  convertQuestionMarksToPg,
  createD1DbClient,
  createPgD1CompatDatabase,
  createPgTypeOverrides,
  detectNonAbstractableD1Sql,
  extractPgErrorInfo,
  formatPgTimestamptzUtc,
  isPgCheckViolation,
  isPgDomainTriggerError,
  isPgExclusionViolation,
  isPgForeignKeyViolation,
  isPgNotNullViolation,
  isPgRetryableConflict,
  isPgUndefinedTable,
  isPgUniqueViolation,
  normalizePgParams,
  parsePgDateString,
  parsePgFlatArray,
  parsePgSafeInt8,
  pgJsonb,
} from "../db/index.ts";

class SqliteTestStatement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql;
    this.values = [];
  }

  bind(...values) {
    const stmt = new SqliteTestStatement(this.database, this.sql);
    stmt.values = values;
    return stmt;
  }

  async first() {
    return this.database.prepare(this.sql).get(...this.values) ?? null;
  }

  async all() {
    return {
      results: this.database.prepare(this.sql).all(...this.values),
      success: true,
      meta: {},
    };
  }

  async run() {
    const res = this.database.prepare(this.sql).run(...this.values);
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(res.changes),
        last_row_id: Number(res.lastInsertRowid),
      },
    };
  }
}

class SqliteTestD1Database {
  constructor(database) {
    this.database = database;
  }

  prepare(sql) {
    return new SqliteTestStatement(this.database, sql);
  }

  async batch(statements) {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const stmt of statements) results.push(await stmt.run());
      this.database.exec("COMMIT");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

test("parsePgSafeInt8 parses safe 64-bit bounds and rejects unsafe positive/negative values", () => {
  assert.equal(parsePgSafeInt8("0"), 0);
  assert.equal(parsePgSafeInt8("9007199254740991"), Number.MAX_SAFE_INTEGER);
  assert.equal(parsePgSafeInt8("-9007199254740991"), Number.MIN_SAFE_INTEGER);
  assert.throws(() => parsePgSafeInt8("9007199254740992"), RangeError);
  assert.throws(() => parsePgSafeInt8("-9007199254740992"), RangeError);
  assert.throws(() => parsePgSafeInt8("9223372036854775807"), RangeError);
  assert.throws(() => parsePgSafeInt8("-9223372036854775808"), RangeError);
  assert.throws(() => parsePgSafeInt8("12.34"), RangeError);
});

test("parsePgDateString preserves exact YYYY-MM-DD strings without JS Date conversion", () => {
  assert.equal(parsePgDateString("2026-02-28"), "2026-02-28");
  assert.equal(parsePgDateString("2028-02-29"), "2028-02-29");
  assert.throws(() => parsePgDateString("infinity"), RangeError);
  assert.throws(() => parsePgDateString("2026-12-01T00:00:00Z"), RangeError);
});

test("formatPgTimestamptzUtc preserves exact microsecond precision and normalizes TZ offsets to UTC", () => {
  assert.equal(
    formatPgTimestamptzUtc("2026-12-01 19:50:31.123456+00"),
    "2026-12-01T19:50:31.123456Z",
  );
  assert.equal(
    formatPgTimestamptzUtc("2026-12-02 01:20:31.987654+05:30"),
    "2026-12-01T19:50:31.987654Z",
  );
  assert.equal(
    formatPgTimestamptzUtc("2026-12-01 23:30:00-04:00"),
    "2026-12-02T03:30:00.000Z",
  );
  assert.equal(
    formatPgTimestamptzUtc("2026-12-01 20:16:12.45+00"),
    "2026-12-01T20:16:12.450Z",
  );
  assert.throws(() => formatPgTimestamptzUtc("infinity"), RangeError);
  assert.throws(() => formatPgTimestamptzUtc("2026-12-01 00:00:00+00 BC"), RangeError);
});

test("parsePgFlatArray and createPgTypeOverrides handle int8, date, and timestamptz arrays safely", () => {
  const overrides = createPgTypeOverrides();
  assert.equal(overrides.getTypeParser(20, "text")("12345"), 12345);
  assert.equal(overrides.getTypeParser(1082, "text")("2026-12-02"), "2026-12-02");
  assert.equal(
    overrides.getTypeParser(1184, "text")("2026-12-01 19:50:31.000001+00"),
    "2026-12-01T19:50:31.000001Z",
  );
  assert.deepEqual(
    parsePgFlatArray("{10,NULL,-5}", parsePgSafeInt8),
    [10, null, -5],
  );
  assert.deepEqual(
    parsePgFlatArray('{"2026-12-01 19:50:31.123456+00",NULL}', formatPgTimestamptzUtc),
    ["2026-12-01T19:50:31.123456Z", null],
  );
});

test("normalizePgParams enforces explicit nulls, finite numbers, UTC Dates, and pgJsonb serialization", () => {
  const iso = "2026-12-01T19:50:31.456Z";
  const normalized = normalizePgParams([
    1,
    null,
    true,
    "text",
    new Date(iso),
    pgJsonb([1, "two", { nested: true }]),
    { a: 1 },
    [10, 20],
  ]);
  assert.deepEqual(normalized, [
    1,
    null,
    true,
    "text",
    iso,
    '[1,"two",{"nested":true}]',
    '{"a":1}',
    [10, 20],
  ]);

  assert.throws(() => normalizePgParams([undefined]), TypeError);
  assert.throws(() => normalizePgParams([Number.NaN]), RangeError);
  assert.throws(() => normalizePgParams([Number.POSITIVE_INFINITY]), RangeError);
  assert.throws(() => normalizePgParams([new Date("not-a-date")]), RangeError);
  assert.throws(() => normalizePgParams([BigInt(Number.MAX_SAFE_INTEGER) + 1n]), RangeError);
});

test("convertQuestionMarksToPg ignores literals, identifiers, comments, and dollar quotes", () => {
  const res = convertQuestionMarksToPg(`
    -- comment with ? inside
    /* block /* nested ? */ comment */
    SELECT 'literal ? value', "col?name", $$dollar ? body$$
    FROM orders
    WHERE id = ? AND status = ? AND note <> 'don''t ? touch'
  `);
  assert.equal(res.style, "question_mark");
  assert.equal(res.paramCount, 2);
  assert.match(res.sql, /WHERE id = \$1 AND status = \$2 AND note <> 'don''t \? touch'/);
  assert.match(res.sql, /'literal \? value'/);
  assert.match(res.sql, /"col\?name"/);
  assert.match(res.sql, /\$\$dollar \? body\$\$/);

  const alreadyDollar = convertQuestionMarksToPg("SELECT * FROM orders WHERE id = $1 AND vendor_id = $2");
  assert.equal(alreadyDollar.style, "dollar");
  assert.equal(alreadyDollar.paramCount, 2);

  assert.throws(
    () => convertQuestionMarksToPg("SELECT * FROM orders WHERE id = ? AND vendor_id = $2"),
    TypeError,
  );
});

test("detectNonAbstractableD1Sql flags unsafe SQLite idioms outside literals/comments", () => {
  assert.deepEqual(
    detectNonAbstractableD1Sql("SELECT 'changes() ignored', \"julianday()\" -- GLOB\nFROM orders WHERE id = ?"),
    [],
  );

  const bad = detectNonAbstractableD1Sql(`
    INSERT OR IGNORE INTO audit_events (id, vendor_id)
    SELECT ?, ? WHERE changes() = 1 AND vendor_id IS ?
  `);
  assert.ok(bad.includes("INSERT OR IGNORE/REPLACE"));
  assert.ok(bad.includes("changes()"));
  assert.ok(bad.includes("SQLite non-null IS/IS NOT comparison"));

  assert.ok(detectNonAbstractableD1Sql("SELECT name FROM sqlite_master WHERE name GLOB 'a*'").includes("sqlite_master"));
  assert.ok(detectNonAbstractableD1Sql("SELECT julianday(created_at) FROM orders").includes("SQLite date/aggregate function"));
});

test("extractPgErrorInfo and predicates classify SQLSTATE codes cleanly", () => {
  const uniqueErr = Object.assign(new Error("duplicate key"), {
    code: "23505",
    constraint: "orders_number_uidx",
    table: "orders",
  });
  assert.equal(isPgUniqueViolation(uniqueErr), true);
  assert.equal(extractPgErrorInfo(uniqueErr).constraint, "orders_number_uidx");

  assert.equal(isPgForeignKeyViolation({ code: "23503", message: "fk" }), true);
  assert.equal(isPgCheckViolation({ code: "23514", message: "chk" }), true);
  assert.equal(isPgExclusionViolation({ code: "23P01", message: "excl" }), true);
  assert.equal(isPgNotNullViolation({ code: "23502", message: "nn" }), true);
  assert.equal(isPgUndefinedTable({ code: "42P01", message: "missing" }), true);
  assert.equal(isPgRetryableConflict({ code: "40001", message: "ser" }), true);
  assert.equal(isPgRetryableConflict({ code: "40P01", message: "deadlock" }), true);
  assert.equal(isPgDomainTriggerError({ code: "P0001", message: "stock_unavailable" }, "stock_unavailable"), true);
  assert.equal(isPgDomainTriggerError({ code: "P0001", message: "other" }, "stock_unavailable"), false);
});

test("createD1DbClient preserves D1 query/execute semantics and rejects interactive transaction()", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)");
  const d1 = new SqliteTestD1Database(sqlite);
  const client = createD1DbClient(d1);

  assert.equal(client.engine, "d1");
  assert.equal(client.isTransaction, false);

  const inserted = await client.execute("INSERT INTO notes (body) VALUES (?)", ["hello"]);
  assert.equal(inserted.rowCount, 1);

  const row = await client.queryOne("SELECT id, body FROM notes WHERE body = ?", ["hello"]);
  assert.deepEqual({ ...row }, { id: 1, body: "hello" });

  await assert.rejects(
    () => client.transaction(async () => "never"),
    (err) => err instanceof UnsupportedD1TransactionError,
  );
  await client.close();
});

test("createPgD1CompatDatabase enforces strict guard, error classes, and engine validation", () => {
  const sqlite = new DatabaseSync(":memory:");
  const d1Client = createD1DbClient(new SqliteTestD1Database(sqlite));
  assert.throws(() => createPgD1CompatDatabase(d1Client), TypeError);
  assert.equal(new DbTransactionClosedError().code, "DB_TRANSACTION_CLOSED");
  assert.equal(new UnsupportedD1SqlCompatibilityError(["changes()"]).code, "UNSUPPORTED_D1_SQL_COMPATIBILITY");
});
