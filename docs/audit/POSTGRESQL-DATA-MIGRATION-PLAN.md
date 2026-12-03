# URMedApp — D1-to-PostgreSQL Data Migration & Financial Integrity Plan

**Audit Date:** 2026-11-30 IST  
**Reconciled Date:** 2026-12-01 IST *(Reconciled against Owner-approved decisions [`PG-OD-01`](file:///D:/Dhatree/URMedApp/docs/audit/POSTGRESQL-MIGRATION-OPEN-DECISIONS.md#L10) through [`PG-OD-12`](file:///D:/Dhatree/URMedApp/docs/audit/POSTGRESQL-MIGRATION-OPEN-DECISIONS.md#L352))*  
**Scope:** Full data migration of all `97` live D1 tables (`110,683` baseline seeded rows + all live operational/accounting records) to **standard Amazon RDS for PostgreSQL in AWS Mumbai (`ap-south-1`)** (`PG-OD-03`) accessed via **Cloudflare Hyperdrive (transaction pooling, query caching disabled initially) + `pg >= 8.16.3`** (`PG-OD-02`), primary-key/sequence preservation (`94` surrogate integer PKs + `products_legacy_id_seq`, retiring `entity_sequences`), FK validation, financial/row-checksum/audit-chain reconciliation, layered staging/rehearsal validation, PITR drills, and formally gated `PG-5` cutover.

---

## 1. Core Migration Principles & Accounting Isolation

1. **Strict Accounting Isolation (`PG-OD-01`):** Throughout the entire PostgreSQL migration (`PG-0`–`PG-5`), keep **`gl_enabled = 0`** for the platform and all vendors, keep **`T0` unconfigured (`NULL`)**, and create **zero** production opening balances or GL journals. Stage 2C.2F accounting cutover remains a separate post-migration Owner + CA approval after migration and reconciliation succeed.
2. **Zero Silent Coercion & Native Type Fidelity (`PG-OD-05`, `PG-OD-06`):** No row truncation, synthetic balancing journal entries, skipped orphan rows, or silent loss of audit history. Convert directly to PostgreSQL `BIGINT` (`*_paise` and FKs), `BOOLEAN`, `DATE` (`Asia/Kolkata` business-date semantics, OID `1082` parser), `TIMESTAMPTZ` (UTC ISO strings), and validated `JSONB`, while keeping `YYYY-MM` period codes as **`TEXT`** and transforming empty-string dates (`tax_invoice_lines.expiry_date`) via explicit nullability (`NULL`).
3. **Audit Hash-Chain Canonical Preservation (`PG-OD-06` #4, `PG-OD-09` #6/`#8`):** Direct inspection of [`lib/audit.ts`](file:///D:/Dhatree/URMedApp/lib/audit.ts#L16-L59) confirms `audit_events.before_json` and `after_json` store empty strings `""` (when undefined/null) and exact key-sorted JSON strings hashed into `event_hash`. **`audit_events.before_json` and `after_json` MUST remain `TEXT`** (preserved byte-for-byte; **not** coerced to `JSONB`) unless a separately verified hash-compatible approach is approved.
4. **Pre-Clean Before Load (`240` FKs & Diagnostics — `NOT VERIFIED`):** Because D1 SQLite does not enforce FKs globally unless enabled per connection whereas PostgreSQL enforces all **`240` foreign keys** unconditionally, every source D1 database must pass automated pre-export orphan, duplicate-index, invalid/empty-date, `audit_events` hash-chain, and `P0-AUD-03` diagnostics before rehearsal/cutover.
5. **Trigger-Safe Bulk Loading & Post-Load Search Indexing (`PG-OD-07`, `PG-OD-12`):** Load historical table data **before** attaching the PostgreSQL hybrid constraints/PL/pgSQL triggers (`quarantine_expired_inventory_*`, `inventory_reservation_after_*`, `tax_invoices_populate_lines`, immutability/balance guards) and **before** creating `pg_trgm` GIN / `text_pattern_ops` search indexes during `PG-4`.
6. **R2 Object Continuity:** `stored_documents.object_key` (`delivery_proof`, `cod_deposit_proof`, `refund_payout_proof`, `opening_balance_schedule`, prescriptions, compliance proofs) stays pinned to Cloudflare R2 (`BUCKET`); zero R2 keys change, and `stored_documents` PKs/hashes must match byte-for-byte.

---

## 2. Table-by-Table Topological Migration Strategy (`97` Live Tables)

Extract all `97` live schema tables from D1 (`wrangler d1 export` / deterministic paged snapshot; exclude local runner artifacts such as `local_migration_ledger` from [`scripts/validate-local-migrations.mjs`](file:///D:/Dhatree/URMedApp/scripts/validate-local-migrations.mjs#L6)) and load into PostgreSQL in **9 dependency tiers** (`SCHEMA -> DATA -> FK VALIDATION -> POST-LOAD INDEXES -> SEQUENCE SYNC -> HYBRID TRIGGERS & VIEWS`):

| Tier | Tables (`97` Live Total) | Key Ordering / Special Handling Notes |
| :---: | :--- | :--- |
| **Tier 0: Static Lookup & Config** | `categories`, `dosage_forms`, `inventory_adjustment_reason_codes` (`TEXT` PK), `retention_policies`, `migration_audit`, `razorpay_settlement_configs`, `cod_custody_policies` *(default `agent_id IS NULL` row)* | Exclude test/local script ledger (`local_migration_ledger`). Preserve explicit `categories.id` & `dosage_forms.id` (seeded integer PKs included in the `94` identity tables). Capture `entity_sequences` snapshot separately before retiring it. |
| **Tier 1: Identity & Auth** | `account_profiles`, `test_accounts`, `test_sessions`, `customers`, `data_consents`, `notification_preferences`, `breach_incidents` | Validate normalized `lower(trim(email))` and `phone` uniqueness before creating PG partial/expression unique indexes (`account_profiles_normalized_email_uidx`, `account_profiles_phone_uidx`). |
| **Tier 2: Manufacturers & Catalog (`100k+`)** | `manufacturers` (`3,500`), `manufacturer_aliases` (`3,500`), `manufacturer_canonical_state` (`3,500`, parent-referencing `BIGINT` PK — non-identity), `manufacturer_change_requests`, `manufacturer_governance_events`, `products` (`100,041`), `product_alternates`, `product_ceiling_prices` | **Self-referential FK:** `manufacturers` -> `manufacturer_canonical_state.merged_into_manufacturer_id`; load `manufacturers` first, then self-referencing FKs. Use PostgreSQL `COPY` / chunked binary load for `100,041` `products`. Build **`pg_trgm` GIN** & evaluated `text_pattern_ops` B-tree indexes **after bulk load** (`PG-OD-12`), and sync **`products_legacy_id_seq`** (`900000000`–`999999998`, `PG-OD-08`). |
| **Tier 3: Vendors, Staff & Agents** | `vendors`, `vendor_licences`, `pharmacists`, `vendor_bank_accounts`, `vendor_public_locations`, `vendor_staff`, `customer_addresses`, `delivery_agents` | Validate `vendors_email_uidx`, `vendors_phone_uidx`, `delivery_agents_profile_uidx`. |
| **Tier 4: Documents & Inventory** | `stored_documents`, `pharmacy_inventory`, `temperature_logs`, `inventory_adjustments`, `inventory_count_sessions`, `inventory_count_lines`, `stock_ledger`, `notifications` | Preserve exact `stored_documents.id` and `object_key`/`sha256` pointing to R2; verify `pharmacy_inventory` `(vendor_id, product_id, batch_number)` uniqueness, non-negative quantities, and valid `DATE` conversions **before** attaching redesigned `BEFORE` expired-stock assignment triggers (`PG-OD-07`). |
| **Tier 5: Procurement & Suppliers** | `suppliers`, `purchase_orders`, `purchase_order_items`, `purchase_receipts`, `purchase_receipt_items`, `supplier_returns`, `supplier_return_items`, `supplier_payments` | **`P0-AUD-03` (`PG-OD-11`):** Immediate read-only production D1 diagnostic must run first for pre-`0050` unpaid POs with `0` receipt totals (**no automatic backfill**; if affected rows exist, require independently validated calculation, Owner/audit approval, before/after evidence, and reconciliation before backfill; if none, record evidence and recheck during `PG-4`). Build any audited `suppliers` search indexes **post-load**. |
| **Tier 6: Online, Offline Sales, Prescriptions & Returns** | `prescriptions`, `prescription_items`, `prescription_reviews`, `offline_prescriptions`, `offline_prescription_items`, `offline_prescription_reviews`, `offline_prescription_review_items`, `orders`, `order_items`, `delivery_assignments`, `delivery_events`, `inventory_reservations`, `inventory_reservation_recovery_runs`, `offline_sales`, `offline_sale_items`, `offline_sale_events`, `customer_credit_collections`, `tax_invoices`, `tax_invoice_lines`, `statutory_register_entries`, `sales_returns`, `sales_return_items`, `refund_payouts`, `payment_events`, `payment_refunds`, `pill_reminders`, `refill_reminders` | Transform empty-string `tax_invoice_lines.expiry_date = ''` -> `NULL` (`PG-OD-06` #3). Load `tax_invoices` & `tax_invoice_lines` **before** attaching `tax_invoices_populate_lines` / `tax_invoice_lines_no_insert` triggers. Verify circular nullable FKs (`orders.invoice_id` <-> `tax_invoices.source_id`, `prescriptions` <-> `orders`). |
| **Tier 7: Accounting GL, COD & Razorpay** | `chart_of_accounts` (`76`), `accounting_cutover_configs`, `accounting_periods`, `journal_entries`, `journal_entry_lines`, `journal_entry_sources`, `opening_balances`, `gst_tax_ledger`, `expenses`, `ledger_entries`, `cod_collections`, `cod_remittances`, `cod_remittance_allocations`, `cod_deposit_verifications`, `cod_discrepancies`, `cod_discrepancy_resolutions`, `razorpay_settlements`, `razorpay_settlement_items`, `razorpay_settlement_exceptions` | Verify `accounting_cutover_configs.gl_enabled = 0` (`BOOLEAN FALSE`), `T0 = NULL`, `YYYY-MM` period codes preserved as `TEXT`, and zero production opening/GL postings (`PG-OD-01`). `journal_entries`, `cod_collections`, `cod_remittances`, `cod_deposit_verifications`, `cod_discrepancies`, `razorpay_settlements`, and `razorpay_settlement_exceptions` are all **`BIGINT GENERATED BY DEFAULT AS IDENTITY`** (`PG-OD-08`). Load rows before validating self-FKs and attaching `P0-AUD-02`-fixed `v_cod_rider_custody_summary` view. |
| **Tier 8: Immutable Audit, Outbox & Retired Sequence Snapshot** | `audit_events`, `accounting_audit_log`, `transactional_email_outbox`, `backup_runs`, `entity_sequences` *(snapshot only — retired)* | Preserve hash-chained `audit_events` (`before_json`/`after_json` as **`TEXT`**, `previous_event_hash`, `event_hash`) byte-for-byte before attaching immutability guards. **Do NOT retain `entity_sequences` as an active runtime table in PostgreSQL (`PG-OD-08`):** capture its `17` historical `last_value` high-water marks prior to retirement for sequence resynchronization verification. |

---

## 3. Primary-Key Preservation & Sequence Resynchronization (`PG-OD-08`)

1. **Identity Columns (`94` Surrogate Integer PK Tables):** Declare **`BIGINT GENERATED BY DEFAULT AS IDENTITY`** on all **`94` surrogate integer PK tables** (`85` `AUTOINCREMENT` + `9` integer PK tables: `categories`, `dosage_forms`, `journal_entries`, `cod_collections`, `cod_remittances`, `cod_deposit_verifications`, `cod_discrepancies`, `razorpay_settlements`, `razorpay_settlement_exceptions`) so historical IDs load explicitly without `OVERRIDING SYSTEM VALUE` friction.
   - Align all **`240` matching FK columns** to `BIGINT`. Keep non-ID counters and quantities at appropriate integer types unless technically justified (`PG-OD-05` #5).
   - Preserve `manufacturer_canonical_state.manufacturer_id` as a parent-referencing `BIGINT` PK (non-identity) and `inventory_adjustment_reason_codes.code` as `TEXT` PK.
2. **Retire `entity_sequences` & Preserve High-Water Marks:** Capture `entity_sequences.entity_name` and `last_value` from D1 for all `17` tracked entities (`lib/sequence.ts`) before retiring runtime `entity_sequences` allocation and runtime DDL creation (`CREATE TABLE IF NOT EXISTS entity_sequences`).
3. **Post-Load Sequence Resynchronization (Before Enabling Writes):**
   - For the `17` entities previously tracked by `entity_sequences`, synchronize each PostgreSQL identity sequence so the next allocated value strictly exceeds **both** `MAX(id)` and the captured `entity_sequences.last_value`:
     ```sql
     SELECT setval(
       pg_get_serial_sequence('T', 'id'),
       GREATEST(COALESCE((SELECT MAX(id) FROM T), 0), :old_entity_sequence_last_value) + 1,
       false
     );
     ```
   - For the remaining `77` identity PK tables (`94 - 17`), synchronize with `COALESCE((SELECT MAX(id) FROM T), 0) + 1, false` (empty tables start cleanly at `1`).
   - Synchronize dedicated **`products_legacy_id_seq`** (`MINVALUE 900000000`, `MAXVALUE 999999998`) above any migrated compatibility `legacy_id` in `[900000000, 999999998]` (starting at `900000000` when none exist):
     ```sql
     SELECT setval(
       'products_legacy_id_seq',
       GREATEST(900000000, COALESCE((SELECT MAX(legacy_id) + 1 FROM products WHERE legacy_id BETWEEN 900000000 AND 999999998), 900000000)),
       false
     );
     ```
4. **Sequence Verification Checks:** Verify empty tables, seeded IDs, rolled-back sequence behaviour, concurrent allocation safety, and repeatable idempotent resynchronization before application writes are enabled (`PG-OD-08` #8).

---

## 4. Automated Pre- & Post-Migration Reconciliation Suite (`PG-OD-05`, `06`, `08`, `10`, `11`)

A deterministic verification suite running financial/snapshot checks under `REPEATABLE READ READ ONLY` (`PG-OD-09` #2) **MUST pass `100%` (`0` unexplained variances)** before production traffic flip:

1. **Row-Count & Deterministic PK-Based Row Checksum Reconciliation (`97` Tables — `PG-OD-10` Safeguard 3):**
   - `COUNT(*)` in PostgreSQL equals `COUNT(*)` in the D1 snapshot for every live table (`97/97`).
   - Deterministic primary-key-ordered (or full canonical column-tuple) **row checksum comparison** between D1 export and PostgreSQL across all `97` tables to detect missing, duplicated, truncated, or mis-transformed non-monetary values (booleans, `Asia/Kolkata` dates, `TIMESTAMPTZ` UTC normalization, JSONB/TEXT fields).
   - Duplicate/uniqueness validation on partial & expression unique indexes (`account_profiles` `lower(trim(email))`/`phone`, `vendors`, `cod_remittances`, `razorpay_settlements`).
2. **Foreign-Key & Constraint Validation (`240` FKs):**
   - Zero orphaned references across all `240` FK edges; all constraints (`CHECK`, `UNIQUE`, `FK`, `EXCLUDE`) validated cleanly (`VALIDATED`, not `NOT VALID`).
3. **Sequence Synchronization Verification (`94 + 1` Sequences):**
   - `MAX(id)` parity between D1 and PG for all `94` identity PK tables + `manufacturer_canonical_state`, `nextval` strictly above both `MAX(id)` and captured `entity_sequences.last_value` for all `17` previously tracked entities, and `products_legacy_id_seq` validated (`900000000..999999998`).
4. **Financial Amount Reconciliation (`BIGINT` Exact Paise Parity, D1 vs PG):**
   - `orders`: `SUM(subtotal_paise)::bigint`, `SUM(tax_paise)::bigint`, `SUM(delivery_fee_paise)::bigint`, `SUM(total_paise)::bigint` (validated with `Number.isSafeInteger()`).
   - `offline_sales` & `customer_credit_collections`, `purchase_orders`, `purchase_receipts`, `supplier_payments`, `supplier_returns`, `sales_returns`, `refund_payouts`, `payment_refunds`, `expenses`, `ledger_entries`: exact `SUM(...)` parity per `vendor_id` and `account_code`.
5. **Inventory Quantity & Valuation Reconciliation:**
   - Per-vendor `SUM(quantity)`, `SUM(reserved_quantity)`, `SUM(free_quantity)`, `SUM(quantity * purchase_price_paise)` on `pharmacy_inventory` and `stock_ledger` net movements match D1 identically.
6. **COD Custody (`1120`) & Razorpay Clearing (`1110`) Views (`PG-1` `P0-AUD-02` Included):**
   - `v_cod_rider_custody_summary` (with `P0-AUD-02` fix verified) and `v_razorpay_clearing_reconciliation` match D1 state (`allRidersReconciled`, `gl_1120_*`, `gl_1110_*`, `open_exception_count`).
7. **Accounting Isolation & GL Integrity Gate (`PG-OD-01`):**
   - Verify **`accounting_cutover_configs.gl_enabled = FALSE`** for platform and all vendors, **`cutover_date IS NULL` (`T0` unconfigured)**, and zero production opening-balance/GL journals (`SUM(debit) == SUM(credit)` holds vacuously or on test-isolated verification rows).
8. **Cryptographic Audit Hash-Chain Verification (`audit_events`):**
   - Verify `previous_event_hash -> event_hash` chain continuity and canonical `before_json`/`after_json` byte-for-byte hash recomputation across migrated rows (`PG-OD-06` #4, `PG-OD-10`).

---

## 5. Validation Environments, Backup/PITR, Cutover & Post-Cutover Recovery (`PG-OD-03`, `10`, `11`, `12`)

### A. Layered Validation Environments (`PG-OD-10`)
1. **Local Development:** Docker PostgreSQL for real DB testing; PGlite allowed only for rapid, limited local tests (**never** final evidence for concurrency, locking, extensions, or Hyperdrive compatibility).
2. **CI (`PG-16` / `17`):** Real PostgreSQL mandatory with multi-connection integration, concurrency/deadlock (`40P01`/`40001`), trigger (`P0001`), and audit-chain suites.
3. **AWS Staging (`NOT VERIFIED` / Unprovisioned):** Real **Standard Amazon RDS PostgreSQL (Single-AZ) in `ap-south-1`** + Cloudflare Workers + Hyperdrive (tx pooling, query caching disabled initially) + **`pg >= 8.16.3`** + intended Workers VPC & Tunnel private connectivity (subject to feasibility verification). Synthetic data for routine staging tests; no identifiable customer/patient PII in ordinary staging.
4. **Isolated Migration Rehearsal (`NOT VERIFIED`):** Properly **anonymized production-scale data** (with access control, encrypted storage, and retention limits) for ETL timing, row-checksum reconciliation, `pg_trgm` `EXPLAIN (ANALYZE, BUFFERS)` query plans, RDS PITR/backup restoration drills, and rollback/fail-forward drills.

### B. Production Cutover Sequence (`PG-5` — Pending Formal Approvals)
*(No target P95 latency or maintenance window duration is approved yet; final targets require Owner approval after `PG-3`/`PG-4` AWS RDS/Hyperdrive benchmarks — `PG-OD-10` Q3.)*

1. **Mandatory Pre-Cutover Gates:** All `P0-AUD-01`–`04` closed (`PG-OD-11`); Owner budget, RDS sizing/Multi-AZ, Workers VPC connectivity & Legal/DPDP approvals (`PG-OD-03`); RDS PITR drill pass; Owner-approved maintenance window & P95 targets; formal Go/No-Go sign-off (`PG-OD-10`); `gl_enabled = 0` & `T0 = NULL` (`PG-OD-01`).
2. **Pre-Cutover Freeze:** Announce Owner-approved maintenance window; set Razorpay webhooks to `503 Maintenance`; pause all `4` Cloudflare Cron triggers; verify zero mid-flight `upload_pending` R2 documents or active `pending` settlements.
3. **Authoritative D1 Snapshot:** Export production D1 database (`SHA-256` checksum recorded; immutable pre-cutover snapshot archived for `>= 14` days).
4. **ETL, Validation, Post-Load Indexing & Sequence Sync:**
   - Load Tiers 0–8 (preserving `audit_events` `TEXT` and transforming `tax_invoice_lines.expiry_date` `'' -> NULL`); capture `entity_sequences` high-water marks (do not restore `entity_sequences` for runtime use).
   - Validate all `240` FKs (`VALIDATED`).
   - Enable `pg_trgm` and create measured GIN trigram / evaluated `text_pattern_ops` B-tree indexes **after bulk loading** (`PG-OD-12`), confirming query plans via `EXPLAIN (ANALYZE, BUFFERS)` (without promising index scans for every query).
   - Resynchronize all **`94` identity sequences** + **`products_legacy_id_seq`** (`PG-OD-08`).
   - Attach `5` views (`P0-AUD-02` fixed) and hybrid constraints / PL/pgSQL triggers (`PG-OD-07`).
5. **Verification Gate (Hard Go/No-Go):** Run the full Reconciliation Suite (`Section 4`, including `97`-table PK row checksums). **If ANY variance exists -> ABORT (`PG-5` cutover stops; D1 untouched).**
6. **Flip Traffic:** Deploy PostgreSQL-backed Worker + Hyperdrive binding (`pg >= 8.16.3`), run smoke checks (`/api/catalog`, `/api/admin/cod-custody`, `/api/admin/razorpay-settlements`, cron dry-check, audit-chain append test), verify `gl_enabled = 0` & `T0 = NULL`, and re-enable Cron triggers and Razorpay webhooks.

### C. Post-Cutover Recovery & Divergence Policy (`PG-OD-10` Safeguard 6)
- **Before Traffic Flip:** D1 remains completely untouched and authoritative; abort cutover cleanly with zero divergence.
- **After Traffic Flip (PostgreSQL Has Accepted Writes):** **Switching traffic back to stale D1 is NEVER safe** because live orders, Razorpay webhooks, inventory movements, R2 documents, and audit chains would diverge immediately.
  - **Primary Path — Fail-Forward:** Enter emergency maintenance / circuit-breaker mode and deploy targeted PostgreSQL/Worker hotfixes (or restore RDS PITR snapshot to pre-incident timestamp inside PostgreSQL if corruption is PG-local).
  - **Exceptional Emergency Recovery to D1:** Permitted **only** under explicit Owner financial reconciliation authority after placing the platform in maintenance mode, freezing external webhooks/crons, extracting every post-cutover PostgreSQL order/payment/webhook/document delta, and executing a documented reconciliation/replay plan.

---

## 6. Consolidated Phase Matrix (`PG-0` through `PG-5`)

| Phase | Prerequisites | Deliverables & Scope | Validation & Exit Criteria | Current Status |
| :---: | :--- | :--- | :--- | :---: |
| **`PG-0`** | `PG-OD-01`–`12` approved | Sync docs; immediate read-only `P0-AUD-03` D1 scan + D1 orphan/date/dupe/hash scan; Workers VPC/Tunnel + Hyperdrive + `sites-vite-plugin` feasibility; AWS budget & legal review kickoff | Docs consistent; `P0-AUD-03` diagnostic evidence logged; VPC/Hyperdrive feasibility verified; zero DB/app changes | **Partial (`PG-OD` done; Rest `NOT VERIFIED`)** |
| **`PG-1`** | `PG-0` complete; **`161`-trigger inspection** & **Lock-Order Matrix** | PG DDL (`94` identity PKs, `240` `BIGINT` FKs, `products_legacy_id_seq`, `BIGINT` paise, native types, `audit_events` `TEXT`, `expiry_date` fix); hybrid triggers/constraints (`BEFORE` expired inventory, `P0001`); `5` views incl. `P0-AUD-02` fix; split `pg_trgm` post-load DDL | Applies cleanly on Docker PG & CI PG `16`/`17`; `P0-AUD-02` posting + reversal passes | **`NOT VERIFIED`** |
| **`PG-2`** | `PG-1` DDL & Lock Matrix signed off | `pg >= 8.16.3` + `DbClient`/`DbTransaction` (no `globalThis.__URMED_D1__`, no D1 stmt reuse); `int8` safe parser + OID `1082`; SQL/error-map/concurrency/advisory-lock/`REPEATABLE READ READ ONLY`/`ILIKE` refactor; `P0-AUD-01` & `P0-AUD-04` fixes; retire `entity_sequences` | `tsc`, lint, build pass; `P0-AUD-01` & `P0-AUD-04` regression tests pass; `gl_enabled = 0` & `T0 = NULL` preserved | **`NOT VERIFIED`** |
| **`PG-3`** | `PG-1` + `PG-2` complete | Classify `365` tests; real PG `16`/`17` CI concurrency/deadlock/trigger/audit/search suites; AWS RDS Mumbai + Hyperdrive + VPC/Tunnel staging; `EXPLAIN (ANALYZE, BUFFERS)` benchmarks; RDS PITR drill | Real-PG CI & synthetic staging pass (`PGlite` not accepted for concurrency/Hyperdrive); PITR restore succeeds | **`NOT VERIFIED`** |
| **`PG-4`** | `PG-3` pass; anonymized data pipeline; `P0-AUD-03` resolved | Pre-clean D1; capture `entity_sequences` high-water marks; Tiers 0–8 ETL -> validate `240` FKs -> build `pg_trgm`/search indexes **post-load** -> sync `94+1` seqs -> attach triggers/views; PK row checksums + financial/audit reconciler | `100%` (`0` variance) rehearsal parity; `EXPLAIN (ANALYZE, BUFFERS)` verified; Owner approves P95 latency, window & AWS budget | **`NOT VERIFIED`** |
| **`PG-5`** | Owner Go/No-Go, Legal/Budget/DR gates, `P0-AUD-01..04` closed | Production cutover freeze, D1 archive, ETL, post-load indexing, sync, hard reconciliation gate, traffic flip, smoke checks, fail-forward recovery readiness | `0` reconciliation variances; post-flip smoke & audit chain pass; `gl_enabled = 0` & `T0 = NULL` intact | **`NOT VERIFIED`** |
