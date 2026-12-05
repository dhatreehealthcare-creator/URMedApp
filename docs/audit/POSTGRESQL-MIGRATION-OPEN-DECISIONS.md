# URMedApp — PostgreSQL Migration Decisions Register

**Audit Date:** 2026-11-30 IST  
**Purpose:** Track Owner/Architecture decisions governing the D1-to-PostgreSQL migration (`PG-OD-01` through `PG-OD-12` **APPROVED**; `0` pending decisions remain).

---

## 1. Approved Decisions

### `PG-OD-01` — Timing Relative to Stage 2C.2F Accounting Cutover (`T0`)

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-11-30` (30 November 2026)
- **Approved Option:** **Option A — PostgreSQL First, Accounting Cutover Second**
- **Rejected / Not Selected:** **Option B — Accounting cutover first** *(Not Selected)*
- **Decision Question:** Should D1 -> PostgreSQL migration run **before** Stage 2C.2F Phase 1/2 (`gl_enabled = 0`) or **after** GL cutover (`gl_enabled = 1`)?
- **Evaluated Options:**
  - **Option A (Selected & Approved):** Migrate D1 -> PostgreSQL *before* `T0` while `gl_enabled = 0` and zero GL journals exist; reconcile all migrated data, then prepare and execute Stage 2C.2F accounting cutover on PostgreSQL.
  - **Option B (Not Selected):** Complete Stage 2C.2F `T0` and opening balances on D1 first, migrate the active accounting database and journals to PostgreSQL later, and perform additional financial reconciliation afterward.
- **Technical Rationale & Implications:**
  - Migrating while `gl_enabled = 0` eliminates live `journal_entries`, `gst_tax_ledger`, and `opening_balances` data-copy risk and avoids migrating active General Ledger history, accounting periods, and cutover locks.
  - Avoids building Stage 2C.2F Phase 1–6 SQL (`0058+`, `lib/opening-balances.ts`, `lib/gl-reports.ts`), triggers, and tests twice (first for D1/SQLite and again for PostgreSQL), and prevents dual-engine post-`T0` rollback complexity.
  - Allows Stage 2C.2F opening balances and Phase 1 Financial Statements to run natively on PostgreSQL ACID/MVCC transactions (`BIGINT` paise, `DATE`/`TIMESTAMPTZ`, enforced FKs, `SELECT ... FOR UPDATE`).
  - Resolves project roadmap sequencing (`PG-0`); accounting cutover (`Stage 2C.2F Phase 1/2`) will proceed only after PostgreSQL migration and reconciliation complete, while `PG-OD-02`–`PG-OD-12` remain pending before starting `PG-1`.
- **Mandatory Approval Conditions:**
  1. Keep `gl_enabled = 0` for the platform and all vendors throughout PostgreSQL migration.
  2. Keep `T0` unconfigured throughout PostgreSQL migration.
  3. Do not post production opening balances or activate production GL journals.
  4. Complete PostgreSQL migration and required data reconciliation before resuming accounting cutover implementation.
  5. Accounting cutover must follow the separately approved accounting decisions and required CA approvals.

---

### `PG-OD-02` — PostgreSQL Connectivity and Driver Strategy

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-11-30` (30 November 2026)
- **Selected Option:** **Option A — Cloudflare Hyperdrive with transaction pooling and PostgreSQL TCP using `pg` (`node-postgres`), minimum version `8.16.3`** *(`postgres.js` alternative, Option B `@neondatabase/serverless`, and Option C stateless HTTP SQL driver not selected)*
- **Decision Question:** Which PostgreSQL connectivity architecture & driver should Cloudflare Workers (`worker/index.ts`) use?
- **Evaluated Options:**
  - **Option A (Selected & Approved):** Cloudflare Hyperdrive (transaction pooling) + `pg` (`node-postgres >= 8.16.3`) over PostgreSQL TCP.
  - **Option B (Not Selected):** Managed serverless WebSocket driver (`@neondatabase/serverless`).
  - **Option C (Not Selected):** Stateless HTTP SQL driver.
- **Technical Rationale & Implications:**
  - Supports multi-step interactive ACID transactions (`BEGIN ... COMMIT`, `SELECT ... FOR UPDATE`, `SKIP LOCKED`) required by URMedApp's accounting, inventory, COD custody, Razorpay settlement, and outbox flows while preserving provider portability (`PG-OD-03` Amazon RDS `ap-south-1`).
- **Mandatory Conditions:**
  1. Hyperdrive transaction pooling; query caching disabled initially.
  2. Use explicit `BEGIN` / `COMMIT` transactions.
  3. Support `SELECT ... FOR UPDATE` and `SKIP LOCKED`.
  4. No session-scoped state, session advisory locks, or temporary tables across transactions.
  5. Correct connection lifecycle and cleanup for request and scheduled Worker execution.
  6. No mutable global transaction state; never share a checked-out client or transaction across concurrent Workers.
  7. Test the driver, statement behaviour and Worker integration before production.
  8. Provider compatibility, connectivity and limits remain subject to the approved `PG-OD-03` and subsequent validation.

---

### `PG-OD-03` — Managed PostgreSQL Hosting Provider and Region

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-11-30` (30 November 2026)
- **Selected Option:** **Option B — AWS RDS PostgreSQL in Mumbai** *(Option A — Neon / Supabase PostgreSQL, and Aurora / GCP Cloud SQL alternatives, not selected)*
- **Selected Provider:** **Amazon RDS for PostgreSQL** (standard RDS, not Aurora initially)
- **Primary Region:** **AWS Mumbai — `ap-south-1`**
- **Decision Question:** Which PostgreSQL host will serve production & staging (`Neon`, `Supabase PostgreSQL`, `AWS RDS/Aurora`, `GCP Cloud SQL`)?
- **Conditions Attached to Approval:**
  - **Hosting and environment:**
    1. Use standard Amazon RDS PostgreSQL initially; do not select Aurora.
    2. Use Single-AZ for initial staging and PostgreSQL migration rehearsals.
    3. Do not finalize production instance class or capacity until staging benchmarks provide evidence.
    4. Production Multi-AZ deployment requires separate validation of availability requirements and budget approval.
  - **Disaster recovery:**
    5. Evaluate AWS Hyderabad `ap-south-2` as a secondary Indian disaster-recovery region.
    6. Document whether the chosen DR design uses a cross-region read replica or replicated backups. Do not treat these as interchangeable.
    7. Document asynchronous replication lag, recovery objectives, failover procedure and restore validation.
    8. Do not claim that Hyderabad DR is implemented or approved for provisioning by this decision.
  - **Connectivity and security:**
    9. The intended private connectivity architecture is Cloudflare Workers VPC and Cloudflare Tunnel, subject to account availability, compatibility and successful connectivity testing.
    10. Validate the complete connection path from Cloudflare Workers through Hyperdrive to AWS RDS before production use.
    11. Preserve PG-OD-02: Hyperdrive transaction pooling with `pg` (`node-postgres`) version `>= 8.16.3`, query caching disabled initially.
    12. Do not expose the production database publicly merely to simplify connectivity.
  - **Pricing and capacity:**
    13. Recalculate total monthly costs using the AWS Pricing Calculator before production budget approval.
    14. Include compute, storage, automated backups/PITR, cross-region DR, KMS, monitoring, networking and applicable Cloudflare plan costs.
    15. Treat all previous cost figures as estimates, not approved expenditure.
    16. Confirm connection-pool sizing and database capacity using measured workload benchmarks. Do not assume repository job schedules establish production concurrency.
  - **Data protection and compliance:**
    17. Obtain appropriate legal/compliance review of data flows and applicable Indian data-protection requirements.
    18. Review the data locations and processing arrangements of AWS RDS, Cloudflare/Hyperdrive and Supabase Auth.
    19. Do not state that the DPDP Act automatically requires all data to remain in India. Record the need to assess applicable legal requirements and any specific transfer restrictions.
- **Explicitly Unresolved Items *(NOT Completed by `PG-OD-03` Approval)*:**
  - Final production instance class and capacity.
  - Production Multi-AZ deployment and budget.
  - Hyderabad DR architecture and provisioning.
  - Exact AWS and Cloudflare account/plan availability.
  - Private connectivity implementation and validation.
  - Final cost approval.
  - Legal/compliance review of all relevant data flows.
  - Staging latency, concurrency, connection saturation and recovery benchmarks.

---

### `PG-OD-04` — Database Abstraction Strategy (PostgreSQL Data-Access Refactoring Approach)

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-11-30` (30 November 2026)
- **Selected Option:** **Option A — Introduce a typed `DbClient` / `DbTransaction` adapter (`query`, `execute`, `transaction(tx => ...)`) keeping proven parameterized SQL**
- **Rejected / Not Selected:** **Option B — Rewrite all `88` files to Drizzle ORM `pgTable` query builder immediately** *(Not Selected)*
- **Decision Question:** Should we refactor all `765` raw queries to Drizzle ORM immediately, or introduce a PostgreSQL Transaction Adapter first?
- **Evaluated Options:**
  - **Option A (Selected & Approved):** Build a typed `DbClient` / `DbTransaction` adapter (`query`, `execute`, `transaction(tx => ...)`) keeping proven parameterized SQL.
  - **Option B (Not Selected):** Rewrite all `88` files to Drizzle ORM `pgTable` query builder immediately.
- **Technical Rationale & Implications:**
  - Protects audited accounting, FEFO inventory reservation, COD custody, Razorpay settlement, and procurement SQL predicates without introducing `765` simultaneous ORM rewrites during engine migration.
  - Converts `78` D1 `.batch()` workflows (and SQLite connection-state dependencies such as `AND changes()=1`) deliberately into explicit `BEGIN ... COMMIT` PostgreSQL transactions compatible with Hyperdrive + `pg >= 8.16.3` (`PG-OD-02`), while resolving `PG-2` access-layer design boundaries.
- **Conditions Attached to Approval:**
  1. Retain proven, parameterized SQL initially. Do not rewrite all 765 raw SQL queries across 88 files to Drizzle ORM as part of the initial PostgreSQL migration.
  2. Introduce a typed database abstraction supporting query, execute and explicit transaction operations.
  3. Domain operations must receive transactions explicitly. Do not use global or hidden transaction state.
  4. Never share a checked-out PostgreSQL client or transaction across concurrent Cloudflare Worker requests.
  5. Preserve existing business logic, SQL predicates, ordering, idempotency, constraints and business outcomes.
  6. Redesign D1-specific prepared-statement composition and `db.batch()` workflows deliberately for PostgreSQL transactions. Do not assume D1 prepared statements can be reused by the PostgreSQL adapter.
  7. Preserve the option to adopt Drizzle ORM incrementally after migration, where it provides a clear benefit.

---

### `PG-OD-05` — Monetary Integer Type (`*_paise`)

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-11-30` (30 November 2026)
- **Selected Option:** **Option A — PostgreSQL `BIGINT` (`int8`) with a custom safe-integer JavaScript `number` parser**
- **Rejected / Not Selected:** **Option B (`INT4` 2.147B cap = `₹2.14 Cr`)** and **Option C (`PG BIGINT` mapped to JS `bigint`)** *(Not Selected)*
- **Decision Question:** How should `*_paise` integer columns (`INTEGER` in SQLite) be typed in PostgreSQL and JS?
- **Evaluated Options:**
  - **Option A (Selected & Approved):** PG `BIGINT` (`int8`) + custom driver parser mapping `int8` safely to JS `number` (throwing if outside JS safe-integer range, `~₹90.07L Cr`).
  - **Option B (Not Selected):** PG `INT4` (`2.147B` cap = `₹2.14 Cr`).
  - **Option C (Not Selected):** PG `BIGINT` mapped to JS `bigint`.
- **Technical Rationale & Implications:**
  - Eliminates the `₹2.147 Cr` (`INT4`) overflow ceiling on cumulative GL ledgers, clearing accounts (`1110`/`1120`/`2200`), procurement liabilities, settlement totals, and inventory valuations while remaining 100% compatible with existing JS numeric arithmetic and JSON serialization (`PG-OD-04`).
- **Mandatory Conditions:**
  1. **PostgreSQL aggregates:** `SUM(BIGINT)` returns `NUMERIC`. Explicitly cast monetary aggregate results to `BIGINT` only where range validation guarantees safety. Do not globally parse all PostgreSQL `NUMERIC` values as integers.
  2. **Signed safe-integer validation:** The parser must use `Number.isSafeInteger()` and reject values outside both positive and negative JavaScript safe-integer limits.
  3. **Parser isolation:** Configure the `int8` parser safely for the relevant PostgreSQL client/pool. Avoid uncontrolled global parser mutation.
  4. **Input validation:** Audit monetary input validation. Replace inadequate `Number.isInteger()` checks with `Number.isSafeInteger()` and appropriate business limits where required.
  5. **Other integer columns:** Determine types separately for IDs, foreign keys, quantities, counters and sequence values. Do not automatically convert every integer column to `BIGINT`.
- **Additional Safeguards:**
  - Preserve monetary values in paise as exact integers.
  - Never silently round, truncate or lose precision.
  - Reject values outside JavaScript's safe-integer range.
  - Ensure API responses and JSON serialization retain existing numeric behaviour.
  - Coordinate `BIGINT` identity and foreign-key decisions with `PG-OD-08`.
  - Coordinate trigger variable and aggregate types with `PG-OD-07`.
  - Ensure the test engine uses the same parser and validation behaviour as production.

---

### `PG-OD-06` — Booleans, Dates and Timestamps

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-11-30` (30 November 2026)
- **Selected Option:** **Option A — Convert directly to native PostgreSQL `BOOLEAN`, `DATE`, `TIMESTAMPTZ` and `JSONB` during `PG-1`/`PG-2`**
- **Rejected / Not Selected:** **Option B (`Retain SMALLINT (0/1) & TEXT temporarily`)** *(Not Selected)*
- **Decision Question:** Convert SQLite `INTEGER (0/1)` flags and ISO `TEXT` dates/timestamps to native PG types (`BOOLEAN`, `DATE`, `TIMESTAMPTZ`, `JSONB`) now or in two steps?
- **Evaluated Options:**
  - **Option A (Selected & Approved):** Convert directly to native `BOOLEAN`, `DATE`, `TIMESTAMPTZ`, `JSONB` during `PG-1`/`PG-2`.
  - **Option B (Not Selected):** Retain `SMALLINT (0/1)` & `TEXT` temporarily to minimize query changes.
- **Technical Rationale & Implications:**
  - Executes the native-type transition once while `gl_enabled = 0` (`PG-OD-01`), avoiding a second post-`T0` schema/data/app alteration over live GL ledgers.
  - Eliminates SQLite `TEXT` timestamp comparison flaws (`' '` vs `'T'` requiring `julianday()`), enforces valid calendar dates natively without `GLOB` checks, enables `JSONB` validation/indexing where appropriate, and aligns database enforcement with Drizzle logical boolean intent (`{ mode: "boolean" }`).
- **Mandatory Conditions:**
  1. **DATE parser:** Configure PostgreSQL OID `1082` to return exact `YYYY-MM-DD` strings, avoiding JavaScript timezone date shifts.
  2. **TIMESTAMPTZ:** Standardize timestamps as UTC ISO strings. Business dates must follow `Asia/Kolkata`, not the database server's UTC calendar date.
  3. **Empty dates:** Validate legacy data before converting empty strings to `NULL`. Explicitly redesign nullability and defaults, including `tax_invoice_lines.expiry_date`.
  4. **JSONB and audit integrity:** Inspect the actual audit hash generation and verification implementation before converting audit-related JSON fields. Preserve historical hash verification. Do not force `JSONB` where raw text preservation is required.
  5. **Boolean conversion:** Convert SQL `0`/`1` predicates to PostgreSQL Boolean expressions and audit TypeScript comparisons, API contracts and UI expectations.
  6. **Partial date strings:** Keep values such as `YYYY-MM` as `TEXT` where they represent accounting period codes.
- **Additional Safeguards:**
  - Validate every legacy date and timestamp before migration.
  - Preserve timestamp meaning; do not invent timezone information for source values that lack it.
  - Test JSON serialization/deserialization across API, audit and notification workflows.
  - Verify historical audit hash chains before and after migration.
  - Test IST midnight boundaries, nullable dates, Boolean predicates and JSON handling using PostgreSQL integration tests.
  - Coordinate trigger changes with `PG-OD-07`.
  - Document any audit-related JSON column that must retain canonical raw text instead of `JSONB`.

---

### `PG-OD-07` — Trigger Architecture and Database-Side Integrity Rules

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-11-30` (30 November 2026)
- **Selected Option:** **Option C — Hybrid Enforcement Architecture**
- **Rejected / Not Selected:** **Option A (`Blind 1:1 SQLite trigger port`)** and **Option B (`Moving critical database protections to application-only services`)** *(Not Selected)*
- **Decision Question:** Keep all `161` guard/side-effect triggers as PL/pgSQL triggers (`FOR UPDATE` enhanced), or move guards to application services?
- **Mandatory Conditions:**
  1. Retain database-layer enforcement for immutability, state machines, dual-control, GL balance, FEFO/stock, COD custody, Razorpay settlement, procurement caps, statutory registers and prescription integrity. Use PL/pgSQL triggers where appropriate, with `P0001` domain error tokens compatible with existing application error mappers. Reuse shared functions for repeated immutability checks.
  2. Prefer native PostgreSQL types and constraints over SQLite-specific workarounds. Evaluate `EXCLUDE USING gist` for accounting-period overlap. Replace recursive expired-inventory `AFTER` self-updates with appropriate `BEFORE` trigger assignments.
  3. Address PostgreSQL MVCC concurrency using parent-row `FOR UPDATE` locks for aggregate, balance and cap validations, coordinated with `PG-OD-09`.
  4. Apply `Asia/Kolkata` business-date semantics. Replace SQLite-specific `IS`, scalar `MIN/MAX` and `changes()` behavior with appropriate PostgreSQL equivalents, including `GET DIAGNOSTICS ... ROW_COUNT`.
  5. Preserve audit hash-chain integrity and canonical historical data. Keep audit immutability protections. Serialize audit-chain operations inside explicit `DbTransaction` handling. Replace cross-statement `changes()` checks with explicit transaction control flow.
  6. Audit trigger execution ordering, load historical data before attaching triggers during `PG-4`, and establish PostgreSQL integration and concurrency testing.
- **Additional Mandatory Safeguards:**
  1. **Complete trigger inspection:** Individually inspect all `161` live trigger definitions before implementation. The current analysis acknowledges that all `155` `BEFORE` trigger conditions have not yet been individually reviewed.
  2. **Constraint-first design:** Prefer native `CHECK`, `UNIQUE`, foreign-key and exclusion constraints when they reliably enforce the invariant. Avoid unnecessary triggers.
  3. **Accounting-period overlap:** Validate the proposed exclusion constraint against actual period boundaries, nullable vendor IDs and existing business semantics. Do not assume `COALESCE(vendor_id, 0)` is a safe sentinel.
  4. **Concurrency and deadlocks:** Define a consistent lock-acquisition order across application transactions and trigger functions. Test deadlocks, serialization failures and rollback behavior.
  5. **Audit-chain scope:** Verify whether the chain is per vendor or per entity. Advisory-lock keys must match the verified chain scope. Preserve historical hashes exactly.
  6. **Trigger ordering:** Do not rely on alphabetical trigger ordering as a substitute for explicit, tested dependencies.
  7. **ETL integrity:** Verify historical loading does not accidentally execute business side effects or bypass required integrity validation. Perform post-load constraint and reconciliation checks.
  8. **Real PostgreSQL testing:** Require tests against actual PostgreSQL for trigger error contracts, rollback, concurrency, audit-chain verification and critical business invariants.

---

### `PG-OD-08` — Primary Key, Identity and Sequence Strategy

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-12-01` (1 December 2026 IST)
- **Selected Option:** **Option A — PostgreSQL native `BIGINT GENERATED BY DEFAULT AS IDENTITY` for all `94` surrogate integer PK tables; use `nextval()` for pre-allocation and `INSERT ... RETURNING id` for generated IDs; retire runtime `entity_sequences`**
- **Rejected / Not Selected:** **Option B (`Retain application-managed entity_sequences`)** and **Option C (`Hybrid split keeping entity_sequences on selected tables`)** *(Not Selected)*
- **Decision Question:** Keep `entity_sequences` table (`lib/sequence.ts`) or replace with native PostgreSQL `GENERATED BY DEFAULT AS IDENTITY` / `nextval()`?
- **Structural Key Rules:**
  - Use `BIGINT GENERATED BY DEFAULT AS IDENTITY` for all `94` surrogate integer PK tables (`85` SQLite `AUTOINCREMENT` tables + `9` surrogate/seeded `INTEGER PRIMARY KEY` tables); use `nextval(pg_get_serial_sequence(...))` where pre-allocation is required and `INSERT ... RETURNING id` for generated IDs.
  - Keep `manufacturer_canonical_state.manufacturer_id` as a parent-referencing `BIGINT` PK (non-identity).
  - Keep `inventory_adjustment_reason_codes.code` as `TEXT` PK.
  - Replace `products.legacy_id` allocation using `MAX(legacy_id) + 1` with a dedicated PostgreSQL sequence (`MINVALUE 900000000`, `MAXVALUE 999999998`).
  - PostgreSQL sequences provide concurrency-safe `O(1)` allocation and avoid the shared application-level `entity_sequences` row-lock bottleneck across concurrent transactions.
- **Mandatory Conditions:**
  1. All `240` matching FK columns must use `BIGINT` consistently with their referenced PKs. Keep non-ID counters and quantities at appropriate integer types (`PG-OD-05` Condition 5).
  2. Replace all `10` D1 `.meta.last_row_id` dependencies (`9` files) with `INSERT ... RETURNING id`. Never depend on `lastval()` or `currval()` across pooled connections.
  3. Retire runtime `entity_sequences` allocation and its runtime DDL creation (`CREATE TABLE IF NOT EXISTS entity_sequences`).
  4. Use the approved `PG-OD-05` isolated `BIGINT` safe-integer JavaScript number parser. Reject values outside `Number.isSafeInteger()` limits.
  5. During `PG-4` migration, preserve historical IDs and capture the old `entity_sequences.last_value` high-water marks before retiring the table.
  6. Resynchronize all `94` identity sequences and `products_legacy_id_seq` before application writes are enabled.
  7. For the `17` entities previously tracked by `entity_sequences`, the next sequence value must exceed both the maximum imported ID and the old recorded high-water mark.
  8. Verify empty tables, seeded IDs, rolled-back allocations, concurrency, and repeatable sequence-resynchronization behaviour.
  9. Update integration tests that currently inspect `entity_sequences` to verify PostgreSQL native sequence behaviour.
  10. Describe PostgreSQL sequences accurately as concurrency-safe and avoiding the shared application-level row-lock bottleneck (do not describe them as completely lock-free).
- **Dependencies:** `PG-OD-02`, `PG-OD-04`, `PG-OD-05`, `PG-OD-07`, and `PG-OD-10`.

---

### `PG-OD-09` — Concurrency, Transaction Isolation and Locking Strategy

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-12-01` (1 December 2026 IST)
- **Selected Option:** **Option C — Hybrid Operation-Specific Isolation and Locking Strategy**
- **Rejected / Not Selected:** **Option A (`READ COMMITTED everywhere without read-only snapshot protection`)** and **Option B (`REPEATABLE READ / SERIALIZABLE across write paths`)** *(Not Selected)*
- **Decision Question:** Under PostgreSQL `READ COMMITTED`, how should concurrent stock/custody/payable checks, period locks, outbox leases, audit chains, and multi-query financial reports be serialized?
- **Mandatory Conditions:**
  1. Operational and financial write workflows use `READ COMMITTED` with explicit row locking, atomic updates and appropriate lock modes (`FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, `SKIP LOCKED`).
  2. Multi-query financial statements, reconciliation reports and specified verification queries use `REPEATABLE READ READ ONLY`.
  3. Hyperdrive transaction-pooling compliance: transaction-scoped locks, `pg_advisory_xact_lock` and `SET LOCAL` only; prohibit session-scoped locks and persistent session state.
  4. Canonical lock ordering, parent-before-child locking and ascending ID ordering for multi-row locks. Bounded `40P01`/`40001` retries only for idempotent pure-database transactions.
  5. External I/O (Razorpay, Resend, Supabase and R2 operations) must remain outside open database transactions and automatic retry wrappers. Use durable pending/processing states and provider idempotency.
  6. Serialize audit hash-chain writes using transaction-scoped advisory locks based on the verified chain scope, before reading the chain tail and inserting.
  7. PostgreSQL concurrency verification under `PG-OD-10`, covering FEFO, deadlocks, reservation recovery, outbox, COD, Razorpay, supplier payments, accounting-period transitions and audit-chain integrity.
- **Additional Owner-Approved Safeguards:**
  8. **Audit advisory lock key safety:** Do not rely on `hashtext()` alone as a collision-free tenant lock key. Define a stable, documented 64-bit lock-key strategy and verify correct separation of vendor and platform (`NULL`) chain scopes.
  9. **Global lock-order verification:** The proposed lock order is not considered proven until a complete lock-order matrix covering application services and all relevant PL/pgSQL triggers is reviewed and validated. Resolve inconsistent acquisition orders before implementation.
  10. **Safe `SKIP LOCKED` usage:** Use `SKIP LOCKED` only for independent work claiming, such as outbox jobs and eligible reservation recovery batches. Never use it where skipping a locked row could produce incomplete financial or business results.
  11. **Strict retry safety:** Automatically retry only explicitly idempotent, database-only transactions. Never retry a transaction that may have performed an external side effect. Implement bounded retries, backoff and observability.
  12. **Read-only snapshot duration:** Use `REPEATABLE READ READ ONLY` for the specified financial reports with bounded transaction duration and timeout controls to prevent unnecessarily long-lived snapshots.
- **Accounting-Period Locking Safeguards:**
  - Every journal posting and reversal must acquire the accounting-period lock before checking whether the period is open.
  - Period close/reopen must acquire the conflicting lock before checking outstanding drafts or changing period status.
  - Application services and database triggers must follow the same locking protocol.
- **Dependencies:**
  - `PG-OD-02` — Hyperdrive transaction pooling.
  - `PG-OD-04` — `DbClient` / `DbTransaction`.
  - `PG-OD-07` — Hybrid database enforcement and trigger strategy.
  - `PG-OD-08` — Native PostgreSQL identity and sequences.
  - `PG-OD-10` — PostgreSQL concurrency testing.

---

### `PG-OD-10` — PostgreSQL Testing and Migration Validation Strategy

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-12-01` (1 December 2026 IST)
- **Selected Option:** **Option C — Layered Validation Strategy**
- **Rejected / Not Selected:** **Option A (`Basic functional and migration tests`)** and **Option B (`Automated local/CI PostgreSQL integration, reconciliation and concurrency tests only, without AWS/Hyperdrive staging rehearsal and formal go/no-go gates`)** *(Not Selected)*
- **Decision Question:** How should `npm run test:unit` (`365` tests using `node:sqlite`) and `test:integration:built` run once SQL shifts to PostgreSQL, and how should migration, Hyperdrive connectivity, concurrency, and cutover be validated?
- **Approved Testing Architecture (Four Validation Environments):**
  1. **Local development:** Docker PostgreSQL for real database testing; PGlite may be used for rapid, limited local tests.
  2. **CI:** Real PostgreSQL (`16`/`17`), with multi-connection integration and concurrency tests mandatory.
  3. **AWS staging:** Real RDS PostgreSQL in Mumbai with Cloudflare Workers, Hyperdrive and private connectivity.
  4. **Production-like migration rehearsal:** Isolated environment for data migration, reconciliation, performance measurement, backup restoration and rollback drills.
  - **Mandatory Rule:** PGlite must never be treated as final evidence for PostgreSQL concurrency, locking, extensions or Hyperdrive compatibility.
- **Approved Answers to Open Questions:**
  - **Q1 — Local PostgreSQL vs. PGlite:**
    - Allow PGlite for fast local development tests.
    - Real PostgreSQL is mandatory in CI and pre-merge integration/concurrency gates.
    - Production-like validation must use the actual PostgreSQL deployment path.
  - **Q2 — Staging Migration Data:**
    - Synthetic data for routine testing.
    - Properly anonymized production-scale data for migration rehearsals where needed.
    - No identifiable patient/customer data in ordinary staging environments.
    - Apply access control, secure storage and appropriate retention restrictions.
  - **Q3 — Maintenance Window & Performance Targets:**
    - Do not set arbitrary P95 latency or maintenance-window targets now.
    - Establish targets after actual AWS RDS/Hyperdrive benchmarks.
    - Require explicit Owner approval of the final targets before production cutover.
- **Additional Mandatory Safeguards:**
  1. **Test-suite separation:** Do not blindly port all `365` unit tests. Classify domain tests, D1-specific adapter tests and PostgreSQL integration tests. Preserve useful D1 tests where they continue to validate relevant behavior.
  2. **Semantic enforcement coverage:** Do not require exactly `161` PostgreSQL triggers. Validate every critical business invariant, whether enforced through native constraints, triggers or application services.
  3. **Row-level reconciliation:** Include deterministic primary-key-based comparisons and checksums, in addition to table counts and aggregate financial reconciliation. Detect missing, duplicated or incorrectly transformed records.
  4. **Real Hyperdrive validation:** Miniflare or local PostgreSQL tests do not establish Hyperdrive compatibility. Actual Hyperdrive transaction pooling, Worker connectivity and private AWS RDS connectivity must be tested in staging.
  5. **Infrastructure sizing:** Do not prematurely approve a PostgreSQL major version, production RDS instance size or production Multi-AZ configuration. Validate supported extensions, driver compatibility, performance and cost first. `db.t4g.small` remains only a staging candidate.
  6. **Post-cutover recovery:** Define fail-forward versus emergency recovery after PostgreSQL has accepted writes. Document data divergence, reconciliation, recovery authority and decision criteria. Never assume that switching traffic back to stale D1 is safe.
- **Mandatory Acceptance & Go/No-Go Gates:**
  - All mandatory migration, security, accounting and concurrency tests pass.
  - Zero unexplained row-count, financial, monetary or audit-chain variances.
  - All required foreign keys and constraints validate.
  - Identity sequences are correctly synchronized (`PG-OD-08`).
  - Real AWS RDS Mumbai and Hyperdrive staging rehearsal succeeds.
  - Backup/PITR restoration drill succeeds.
  - Performance and maintenance-window targets receive explicit Owner approval.
  - `gl_enabled = 0` and `T0 = NULL` throughout the database migration (`PG-OD-01`).
  - Formal go/no-go approval before production cutover.
- **Dependencies:**
  - `PG-OD-01` through `PG-OD-09`.
  - `PG-OD-11` and `PG-OD-12`.
  - [POSTGRESQL-MIGRATION-READINESS-AUDIT.md](file:///D:/Dhatree/URMedApp/docs/audit/POSTGRESQL-MIGRATION-READINESS-AUDIT.md) (PostgreSQL migration readiness audit).
  - [POSTGRESQL-MIGRATION-COMPATIBILITY-MATRIX.md](file:///D:/Dhatree/URMedApp/docs/audit/POSTGRESQL-MIGRATION-COMPATIBILITY-MATRIX.md) (PostgreSQL compatibility matrix).
  - [POSTGRESQL-DATA-MIGRATION-PLAN.md](file:///D:/Dhatree/URMedApp/docs/audit/POSTGRESQL-DATA-MIGRATION-PLAN.md) (PostgreSQL data migration plan).

---

### `PG-OD-11` — P0 Audit Findings and Remediation Strategy

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-12-01` (1 December 2026 IST)
- **Selected Option:** **Option C — Risk-Based Sequence**
- **Rejected / Not Selected:** **Option A (`Remediate all four findings on D1 before starting PG-1`)** and **Option B (`Remediate inside PG stages without early P0-AUD-03 diagnostic`)** *(Not Selected)*
- **Decision Question:** Confirm fix timing for Phase 0 findings `P0-AUD-01`, `P0-AUD-02`, `P0-AUD-03`, and `P0-AUD-04` relative to PostgreSQL migration.
- **Finding-by-Finding Remediation Decisions:**
  1. **`P0-AUD-03`:** Run an immediate read-only production D1 diagnostic for legacy pre-`0050` unpaid purchase orders with zero receipt totals. Do not execute any backfill automatically. If affected records exist, require an independently validated calculation, owner/audit approval, before-and-after evidence, and reconciliation before backfill. If none exist, record the diagnostic evidence and recheck during `PG-4`.
  2. **`P0-AUD-02`:** Correct the `v_cod_rider_custody_summary` opening-balance calculation in `PG-1`. Verify posting and reversal produce correct zero balances and successful reconciliation.
  3. **`P0-AUD-01`:** Fix in `PG-2`. Ensure the platform GL gate is checked before GPS mutation or sequence allocation. Include the geolocation update in the appropriate atomic `DbTransaction` and follow the `PG-OD-09` lock order.
  4. **`P0-AUD-04`:** Fix in `PG-2`. Preserve the approved excess-verification audit behaviour: platform GL disabled must fail fast without an audit row; when GL is active, an excess-verification attempt must leave its audit record persisted even though verification is rejected, without changing remittance state.
- **Mandatory Safeguards:**
  - Add regression and real PostgreSQL integration/concurrency tests as applicable (`PG-OD-10`).
  - Verify GPS proof retry behaviour independently of proof expiry (`P0-AUD-01`).
  - Do not weaken authorization, validation, accounting controls, or audit immutability.
  - All four findings (`P0-AUD-01`, `P0-AUD-02`, `P0-AUD-03`, `P0-AUD-04`) require actual closure evidence before `PG-5` production cutover.
  - Keep `gl_enabled = 0` for platform and all vendors, and keep `T0` unconfigured throughout migration (`PG-OD-01`).
  - Do not mark any finding closed based on documentation alone.
- **Dependencies:** `PG-OD-01`, `PG-OD-04`, `PG-OD-05`, `PG-OD-06`, `PG-OD-07`, `PG-OD-08`, `PG-OD-09`, and `PG-OD-10`.

---

### `PG-OD-12` — Product Search and `LIKE` Indexing

- **Status:** **`APPROVED`**
- **Approval Date:** `2026-12-01` (1 December 2026 IST)
- **Selected Option:** **Option A — PostgreSQL `ILIKE` with `pg_trgm` and GIN trigram indexes, with corrected target-column scope and performance safeguards**
- **Rejected / Not Selected:** **Option B (`Rewrite all searches to lower(col) LIKE lower(?)`)** *(Not Selected)*
- **Decision Question:** How should `100,041` `products` and `3,500` `manufacturers` case-insensitive `LIKE` searches (`78` occurrences) migrate? *(Target column list corrected under Mandatory Condition 4 below.)*
- **Mandatory Conditions:**
  1. Convert user-facing case-insensitive search predicates from SQLite-dependent `LIKE` behaviour to PostgreSQL `ILIKE`, preserving parameterized SQL.
  2. Enable `pg_trgm` and use GIN trigram indexes for verified, frequently used substring-search columns.
  3. Evaluate `text_pattern_ops` B-tree indexes for prefix searches using actual query plans and benchmarks.
  4. Correct the original proposed index list. Audit actual searched columns, including:
     - `products.normalized_name`
     - `products.normalized_generic_name`
     - `products.normalized_trade_name`
     - `products.composition`
     - `products.name`
     - `products.generic_name`
     - `products.trade_name`
     - `manufacturers.normalized_name`
     - `manufacturer_aliases.normalized_alias`
     - `suppliers.business_name`
  5. Do not automatically index every listed column. Prioritize based on actual query frequency, selectivity, execution plans and measured performance.
  6. Audit supplier, customer-order and vendor-order searches separately. Do not assume catalog indexes cover them.
  7. Remove redundant `lower()` wrappers only after confirming equivalent search behaviour and index compatibility.
  8. Preserve intentional exact `LIKE` predicates used for system-prefix checks.
  9. Preserve parameterization and correctly escape literal `%`, `_` and `\` characters in user input.
  10. Define and test a deliberate strategy for one- and two-character searches. Do not silently remove valid search results.
  11. Do not require every query to use an index. Accept query plans based on measured performance and correct PostgreSQL planner behaviour.
  12. Validate with real PostgreSQL in CI and AWS RDS staging. Use representative data and `EXPLAIN (ANALYZE, BUFFERS)`.
- **Mandatory Acceptance Criteria:**
  - Mixed-case search parity.
  - Correct wildcard and escaping behaviour.
  - Regression tests for catalog, inventory, POS, suppliers, orders, manufacturer governance, product master and product alternates.
  - Query-plan and latency evidence for representative search patterns.
  - Index creation after bulk data loading during `PG-4`.
  - No unapproved search UX or result-behaviour changes.
- **Dependencies:** `PG-OD-01` through `PG-OD-11`.

---

## 2. Remaining Decisions (None)

All 12 PostgreSQL migration decisions (`PG-OD-01` through `PG-OD-12`) are now **`APPROVED`**. Zero pending decisions remain.
