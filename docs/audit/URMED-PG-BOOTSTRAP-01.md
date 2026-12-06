# URMED-PG-BOOTSTRAP-01 — Fresh local PostgreSQL initialization

**Date:** 4 December 2026 (Asia/Kolkata)  
**Decision: FRESH POSTGRESQL INITIALIZATION VERIFIED** for an isolated, empty local PostgreSQL 16 database. This does not establish staging infrastructure, production migration, or live integration readiness.

## Starting point and authoritative source

The [staging preflight](URMED-STAGING-SETUP-02.md) found no base migration output or tracked runner. The authoritative PostgreSQL table/column/index/constraint/identity definition is [`db/schema.ts`](../../db/schema.ts), configured for Drizzle PostgreSQL generation by [`drizzle.config.ts`](../../drizzle.config.ts). It defines **96 PostgreSQL tables** and the dedicated `products_legacy_id_seq`. The approved [data migration plan](POSTGRESQL-DATA-MIGRATION-PLAN.md) maps **97 D1 source tables** to this target, retiring D1 `entity_sequences`; D1 migrations in `drizzle/` are SQLite SQL and are not a PostgreSQL base. The five existing `db/pg` files remain the authoritative PostgreSQL supplements. Their content was not changed.

Generated and checked in [`drizzle-pg/0000_little_susan_delgado.sql`](../../drizzle-pg/0000_little_susan_delgado.sql) plus Drizzle journal/snapshot from `db/schema.ts` using the installed Drizzle Kit. It creates the 96 tables, primary/foreign/unique/check constraints, base indexes, 94 identity sequences and `products_legacy_id_seq`. It does **not** duplicate the extension/check/exclusion additions, trigger functions and triggers, five views, eight post-load search indexes or eight adjustment reason rows in the existing supplements. A second `drizzle-kit generate --config drizzle.config.ts` reported **“No schema changes, nothing to migrate.”** PostgreSQL truncated some automatically generated long FK names to its identifier limit during a direct disposable-DB SQL test; the tracked runner's complete execution succeeded. Future migrations must be reviewed for name collisions and generated SQL drift.

## Migration inventory and runner

| Order | File | Purpose / prerequisite |
| --- | --- | --- |
| 0 | `drizzle-pg/0000_little_susan_delgado.sql` | Empty-database base schema, including tables, base indexes, FKs and sequences. |
| 1 | `db/pg/0001_extensions_and_constraints.sql` | `btree_gist`, `pg_trgm`, ten invariant CHECK rules and accounting-period exclusion; requires base tables and extension privilege. |
| 2 | `db/pg/0002_triggers.sql` | PL/pgSQL functions and 150 business/audit triggers; requires base tables. Plain `CREATE TRIGGER` is not intrinsically replayable, so the ledger prevents a second execution. |
| 3 | `db/pg/0003_views.sql` | Five active views; requires referenced tables and columns. |
| 4 | `db/pg/0004_search_indexes.sql` | Eight search indexes; requires `pg_trgm` and catalog tables. For an ETL rehearsal on a populated target, defer this post-load step according to the approved migration plan; the empty-DB bootstrap can apply it immediately. |
| 5 | `db/pg/0005_adjustment_reasons.sql` | Eight canonical reference rows; requires the reason-code table and unique key. Existing conflicting rows need separate governance review because `ON CONFLICT DO NOTHING` does not reconcile them. |

[`scripts/pg-bootstrap.mjs`](../../scripts/pg-bootstrap.mjs) is the **local bootstrap entry point**. It accepts `--status` (default) and `--apply`, with an explicit `URMED_PG_BOOTSTRAP_URL`. It restricts the target to a loopback `urmed_bootstrap_*` database, checks `current_database()`, sets `search_path=public`, takes an advisory lock during apply, and records ordered file names plus SHA-256 checksums in `public.urmed_schema_migrations`. Status is read-only. Apply refuses an already populated database without history, an unexpected/missing/reordered history entry, or a checksum mismatch. Each file and its ledger insert run in one PostgreSQL transaction; a failure rolls back that file, reports its name and SQLSTATE, and leaves previous successful migrations recorded. This does not turn the SQL files themselves into repeatable DDL; it makes their controlled application once-only. No unrelated schema or business code changed.

The runner intentionally has **no remote or staging target mode**. A later, separately authorized staging migration procedure must adapt the same reviewed manifest/checksum/ledger principles with an approved endpoint allowlist, backups, change window and security controls. Do not aim this local command at the shared `pocdb` or production.

## Isolated database evidence

Created new **local-only** databases on the existing loopback PostgreSQL 16.16 container: `urmed_bootstrap_20261204` for initial tests, `urmed_bootstrap_failure_20261204` for controlled failure, and `urmed_bootstrap_final_20261204` for final clean evidence. No shared database was reset or recreated. The final database began with **0/6 migrations** and no public application objects. `--apply` completed **6/6**; a second `--apply` reported **6/6** and executed no migration. `--status` listed all six as applied. No migration SQL or data were printed as secrets.

The final isolated database has **96 application tables plus one migration ledger table**, five views, 150 non-internal triggers, 95 sequences (94 identity plus legacy ID), 339 public indexes, 240 foreign keys, 111 CHECK constraints, eight adjustment reason rows and six ledger records. [`tests/pg-bootstrap-schema.test.mjs`](../../tests/pg-bootstrap-schema.test.mjs) compared every application table and column name against the generated Drizzle snapshot and asserted the object/ledger counts. It passed. `accounting_cutover_configs` and `journal_entries` both have **zero rows** in the final database; the schema defaults `gl_enabled` false and requires cutover date null while disabled. Thus no GL activation, T0 or journal was created in this bootstrap. These are final **isolated database** results, not a new query of the shared database.

Failure test: in the second isolated database, apply the generated base, record its checksum as migration 0, then rename a required table before the next file. `--apply` reported `Migration failed: db/pg/0001_extensions_and_constraints.sql (PostgreSQL code 42P01)`. The ledger stayed at **1/6** and an earlier constraint in the failed file was absent, proving rollback of that file. A deliberately unexpected ledger name was rejected at position 1; deleting the ledger while base objects remained was rejected as **“Untracked objects exist in the target database.”** No failure test touched the final or shared database.

## Compatibility and regressions

| Check | Result |
| --- | --- |
| Generated schema drift check | No new migration after the checked-in base |
| Fresh bootstrap schema test | 1/1 pass |
| PostgreSQL auth/RBAC, inventory, checkout, tax invoice and admin report suites | 27/27 pass on an isolated test DB. Several suites intentionally drop/rebuild `public` as fixtures, so this is **separate** from final bootstrap parity evidence. |
| PostgreSQL adapter and admin report suites on final initialized DB | 8/8 pass; ledger and schema remained intact |
| PG adapter foundation and local test-auth guards | 12/12 pass |
| TypeScript | `tsc --noEmit` exit 0 |
| ESLint | Exit 0, two existing navigation warnings, zero errors |
| Production build and artifact validation | Exit 0 with the available Node 24 and Git Bash |

The default Windows `node` is v20.20.2 and cannot run these TypeScript tests; Node 24.22.3 was selected explicitly. `npm run build` via WSL Bash failed because `/bin/bash` was unavailable in WSL, then the **same build script** passed under installed Git Bash with Node 24. No dependency or runtime configuration was changed. `db/runtime.ts` was untouched: D1 is still default and PostgreSQL requires `URMED_USE_POSTGRES=1`; transaction and bigint-money code were untouched. Existing D1 behavior was not re-migrated or modified.

## Simple deployment path and pending requirements

This is a **future plan**, not authorization or execution:

1. **Approve the staging design.** Confirm separate Cloudflare account/Worker/hostname, D1, R2, Images, logs, private PostgreSQL path, budget and owners. No staging resources were verified here.
2. **Complete migration governance.** Review generated base SQL and supplements, record the 97-source-to-96-target mapping and ETL/data-load order, decide how to package/adapt the local-only runner for staging, and rehearse clean initialization plus restore on a disposable staging database. Set version and checksum policy before applying any migration.
3. **Provision isolated staging resources under separate approval.** Create the staging Worker route, D1/R2/Images and optional private RDS/Hyperdrive/VPC path with staging-only roles, network rules, TLS and backups. Keep production identifiers and credentials out of staging.
4. **Configure staging secrets and providers under separate approval.** Set `APP_STAGE=staging`; keep D1 default until a separately approved `URMED_USE_POSTGRES=1` test. Configure separate Supabase tenant/test users, Razorpay test mode/webhook and Resend sink. Never enable local test-auth on staging or use real payments/messages.
5. **Migrate and validate isolated staging databases under separate approval.** Back up, apply the approved chain in a controlled window, verify tables/FKs/triggers/views/ledger, and prove connection identity and no D1 fallback. Keep GL disabled, T0 unset and journals zero.
6. **Build and deploy an immutable Worker under separate approval.** Verify artifact hash, bindings, route and rollback version; start crons only after isolated data/provider boundaries are established. The current generated local Wrangler config has placeholder D1 and no Images/Hyperdrive binding, so it is not deployment-ready.
7. **Run staged smoke and security tests under separate approval.** Follow [staging security plan](URMED-STAGING-SECURITY-01.md) for OG/RSC reachability, live Images, RBAC, payment/webhook boundaries, audit/logging, residual dependency findings and database isolation. Capture evidence and stop on cross-environment egress or GL changes.
8. **Review results and decide next gate.** Reconcile defects, cost, backup/restore and rollback drills before any production discussion. No production cutover or GL work is authorized by this report.

**Pending requirements:** staging account/resource inventory and pricing; private PG connectivity design and TLS/pooling proof; staging-ready migration runner and backup/restore procedure; clean D1→PG data rehearsal and sequence sync; provider sandbox identities and callback allowlists; live Worker Images/OG/RSC verification; disposition of the 30 full-audit findings; Linux CI; observability and rollback runbooks. Synthetic bootstrap creates the schema and canonical adjustment reasons, **not** business fixtures or migrated production records. The local runner is deliberately scoped to loopback disposable databases.

## Worktree and safety

Branch `codex/urmed-security-02`, HEAD `b5d9a06`; all pre-existing modified/untracked work was preserved. Added only `drizzle-pg/0000_little_susan_delgado.sql`, its Drizzle metadata, `scripts/pg-bootstrap.mjs`, `tests/pg-bootstrap-schema.test.mjs`, and this report. No commit, push, deployment, cloud provisioning, remote database access, production data access, shared database reset/write, payment, email/SMS or GL operation occurred.
