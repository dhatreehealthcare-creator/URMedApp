# PG-IMPL-04 — PostgreSQL Runtime Adapter Foundation

**Stage:** `PG-IMPL-04` (local implementation & PostgreSQL 16 verification; existing `getD1()` runtime and `765` SQL queries preserved untouched).  
**Aligned Decisions:** `PG-OD-01`, `PG-OD-02`, `PG-OD-04`, `PG-OD-05`, `PG-OD-06`, `PG-OD-08`, `PG-OD-09`.

---

## 1. Adapter Architecture

| Module | Purpose |
| :--- | :--- |
| [`db/pg-types.ts`](../../db/pg-types.ts) | Isolated `pg.TypeOverrides` (`createPgTypeOverrides()`), safe-integer `int8` parser (`parsePgSafeInt8`), exact `DATE` string parser (`parsePgDateString`), precision-preserving UTC ISO `TIMESTAMPTZ` parser (`formatPgTimestamptzUtc`), flat PG array parser, `pgJsonb()` helper, and `normalizePgParams()`. |
| [`db/pg-errors.ts`](../../db/pg-errors.ts) | SQLSTATE error extraction (`extractPgErrorInfo`), constraint/conflict predicates (`isPgUniqueViolation`, `isPgForeignKeyViolation`, `isPgCheckViolation`, `isPgExclusionViolation`, `isPgNotNullViolation`, `isPgUndefinedTable`, `isPgDomainTriggerError`, `isPgRetryableConflict`), and explicit boundary error classes (`UnsupportedD1TransactionError`, `UnsupportedD1SqlCompatibilityError`, `DbTransactionClosedError`). |
| [`db/client.ts`](../../db/client.ts) | Typed `DbClient`, `DbTransaction`, and `DbQueryable` interfaces with `createPgPoolDbClient` (Node.js/pool), `createPgClientDbClient` / `withPgClient` (request-scoped `pg.Client` suitable for Cloudflare Workers + `pg-cloudflare` / Hyperdrive), explicit `BEGIN`/`COMMIT`/`ROLLBACK`, `SET LOCAL statement_timeout`/`lock_timeout`, `acquireAuditChainLock`, and opt-in bounded `40P01`/`40001` retries (`idempotentDbOnly: true`). |
| [`db/d1-compat.ts`](../../db/d1-compat.ts) | Progressive `D1Database` compatibility adapters: `createD1DbClient(d1)` (allows `DbClient`-style reads/writes over D1 during incremental rollout while failing loudly on interactive `transaction()`) and `createPgD1CompatDatabase(db)` (`.prepare()`, immutable `.bind()`, `.first()`, `.all()`, `.run()`, `.batch()` over `DbClient`/`DbTransaction`). |
| [`db/index.ts`](../../db/index.ts) | Re-exports adapter modules alongside existing `createDrizzleDb`, `getDb`, `getPgClient`, and `schema`. [`db/d1.ts`](../../db/d1.ts) remains untouched. |

---

## 2. PostgreSQL Type & Parameter Rules

1. **`BIGINT` (`int8`, OIDs `20` & `1016`):** Parsed via `Number.isSafeInteger()` bounds check (`±9007199254740991`), throwing `RangeError` if a value overflows JavaScript safe integers. `NUMERIC` (OID `1700`) is intentionally left unparsed as an exact string so `SUM(BIGINT)` returns `NUMERIC` strings unless explicitly cast in SQL (`PG-OD-05` Condition 1).
2. **`DATE` (OIDs `1082` & `1182`):** Returned verbatim as `YYYY-MM-DD` strings (`parsePgDateString`) without JS `Date` conversion or timezone shifts.
3. **`TIMESTAMPTZ` (OIDs `1184` & `1185`):** Normalized to UTC ISO-8601 strings (`YYYY-MM-DDTHH:mm:ss(.ffffff)Z`) via integer second offset adjustment while preserving exact sub-millisecond fractional digits (avoiding JS `Date` millisecond truncation). Bound `Date` parameters convert to `.toISOString()` instead of using process-local timezone.
4. **`BOOLEAN` (`16`) & `JSON`/`JSONB` (`114`, `3802`):** Native `pg` boolean and JSON parsing apply. Plain JS objects serialize as JSON strings; JS arrays meant for JSONB columns must be wrapped with `pgJsonb(arr)` so `pg` does not format them as PostgreSQL `ARRAY[...]` literals (`= ANY($1)`).
5. **`undefined` Parameters:** Rejected explicitly with `TypeError` instead of silently becoming SQL `NULL`.

---

## 3. Transaction & Connection Rules

- Transactions are passed explicitly as `tx: DbTransaction` into domain functions (`PG-OD-04` Condition 3); there is zero `globalThis` or AsyncLocalStorage transaction state.
- Every `transaction()` runs explicit `BEGIN` (with optional `ISOLATION LEVEL` and `READ ONLY`), optional `SET LOCAL` timeouts (transaction-scoped for Hyperdrive pooling), and `COMMIT` / `ROLLBACK`.
- Using a `DbTransaction` after commit/rollback throws `DbTransactionClosedError`.
- Bounded `40P01`/`40001` conflict retries require `retryOnConflict.idempotentDbOnly === true` (`PG-OD-09` Condition 11).

---

## 4. Non-Abstractable D1 Semantics & Limitations

The D1 compatibility wrapper (`createPgD1CompatDatabase` / `createD1DbClient`) intentionally **does not** attempt magic translation of incompatible SQLite/D1 constructs (`PG-OD-04` Condition 6, `PG-OD-06`, `PG-OD-07`, `PG-OD-08`):

1. **`.meta.last_row_id`:** Always `undefined` on PostgreSQL (`lastval()`/`currval()` are unsafe across Hyperdrive pooled connections and trigger side inserts). The `10` call sites across `9` files must be migrated in `PG-IMPL-05`/`06` to `INSERT ... RETURNING id`.
2. **Cross-statement `changes()` SQL guards:** `WHERE changes() = 1` inside D1 batch statements cannot map cleanly to multi-statement PostgreSQL execution and is rejected by `detectNonAbstractableD1Sql` (`strictSqlGuard: true`). Refactor to explicit `tx.execute(...)` `rowCount` checks inside `DbTransaction`.
3. **Interactive D1 `.transaction()`:** `createD1DbClient.transaction()` throws `UnsupportedD1TransactionError` because Cloudflare D1 prohibits interactive multi-step `BEGIN`/`COMMIT` transactions across `await` boundaries (`D1Database.batch()` is single-roundtrip only).
4. **SQLite-specific SQL dialects (`strictSqlGuard: true` rejects by default):**
   - `INSERT OR IGNORE` / `INSERT OR REPLACE` -> migrate to PostgreSQL `ON CONFLICT ... DO NOTHING` / `DO UPDATE`.
   - `sqlite_master` / `PRAGMA` -> migrate to `information_schema.columns` or explicit PG DDL contracts.
   - `julianday(...)`, `strftime(...)`, `group_concat(...)`, `json_group_array(...)`, `GLOB` -> migrate to native `TIMESTAMPTZ`, `DATE`, `string_agg`, `json_agg`, POSIX regex `~`.
   - Null-safe `col IS ?` / `col IS NOT ?` -> migrate to `IS NOT DISTINCT FROM` / `IS DISTINCT FROM`.
   - Multi-arg scalar `MIN(a, b)` / `MAX(a, b)` -> must be explicitly rewritten to PostgreSQL `LEAST(...)` / `GREATEST(...)` during query migration (`detectNonAbstractableD1Sql` leaves `MIN`/`MAX` unchecked only because single-arg `MIN(col)`/`MAX(col)` aggregates are valid SQL in both dialects).
5. **Prepared Statement Reuse Across Requests:** `DbClient`/`createPgD1CompatDatabase` stores immutable SQL+params descriptors in JS rather than server-side PG `PREPARE` state, keeping it compatible with Hyperdrive transaction pooling without cross-request socket affinity.
6. **JSONB `?` Operator Collision:** Because `convertQuestionMarksToPg` treats unquoted `?` as D1 positional placeholders, any native PostgreSQL JSONB key-exists checks inside D1-compat queries should use `jsonb_exists(...)` or native `$1` queries via `DbClient`.
7. **Accounting Boundary Preserved:** `gl_enabled = FALSE` and `cutover_date = NULL` remain unchanged.
