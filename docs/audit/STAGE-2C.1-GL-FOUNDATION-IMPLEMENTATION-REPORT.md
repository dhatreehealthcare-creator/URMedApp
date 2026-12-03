# URMedApp — Stage 2C.1: General Ledger Foundation Implementation Report

> **Date:** 2026-11-27  
> **Stage:** 2C.1 — General Ledger Foundation  
> **Architecture Baseline:** `docs/audit/STAGE-2C-GENERAL-LEDGER-ARCHITECTURE-REPORT.md`, `STAGE-2C-CHART-OF-ACCOUNTS.md`, `STAGE-2C-DATABASE-DESIGN.md`, `STAGE-2C-TRANSACTION-POSTING-MATRIX.md`, `STAGE-2C-OPEN-DECISIONS.md`  
> **Strict Scope Confirmation:** Stage 2C.1 implements ONLY the foundational General Ledger infrastructure (schema, CoA, accounting periods, central posting & reversal engine, DB immutability/validation triggers, RBAC, minimal foundation APIs, unit tests, and Miniflare D1 integration tests). **Zero** legacy `ledger_entries` transaction callers were modified, **zero** opening balances were fabricated, **zero** financial statement UI screens were built, **zero** unapproved policy decisions (`OD-01`–`OD-06`) were hardcoded, and **zero** Stage 2C.2 or PostgreSQL migration changes were performed.

---

## 1. Pre-Implementation Safety Check & Baseline Record

Before modifying code for Stage 2C.1:
- **Active Git Branch:** `main`
- **Working Tree Preservation:** All existing uncommitted Stage 0, Stage 1A, Stage 1B, Stage 1C, Stage 2B, and Stage 2C design/audit files were preserved intact without resets or reverts.
- **Pre-Stage-2C.1 Baseline Counts:**
  - Migrations: `51` files (`0000`–`0050`, `_journal.json` last `idx: 50`)
  - Drizzle schema tables (`db/schema.ts`): `76`
  - Unit tests (`npm run test:unit`): `321 / 321` passing
  - Integration scenarios (`npm run test:integration`): `24 / 24` passing
  - `npx tsc --noEmit` & `npm run lint`: passing

---

## 2. Summary of Stage 2C.1 Changes

| Area | Files Created / Updated |
| --- | --- |
| **Migration & Journal** | `drizzle/0051_stage2c_gl_foundation.sql`, `drizzle/meta/_journal.json` (`idx: 51`) |
| **Schema & Sequence** | `db/schema.ts` (+8 GL tables -> `84` total), `lib/sequence.ts` (`journal_entries`) |
| **GL Domain Services** | `lib/gl-shared.ts`, `lib/chart-of-accounts.ts`, `lib/accounting-periods.ts`, `lib/gl-posting.ts` |
| **RBAC & Route Helpers** | `lib/vendor-access.ts` (+4 fine-grained GL permissions on `owner`), `lib/gl-route.ts` |
| **Minimal Admin GL APIs** | `app/api/admin/gl/accounts/route.ts`, `periods/route.ts`, `journals/route.ts`, `journals/[id]/route.ts`, `journals/[id]/reverse/route.ts`, `audit/route.ts` |
| **Minimal Vendor GL APIs** | `app/api/vendor/gl/accounts/route.ts`, `periods/route.ts`, `journals/route.ts`, `journals/[id]/route.ts`, `journals/[id]/reverse/route.ts`, `audit/route.ts` |
| **Tests & Verification** | `tests/stage2c1-gl-foundation.test.mjs`, `tests/admin-authorization.test.mjs`, `tests/integration/phase0-api.integration.test.mjs`, `scripts/test-integration.mjs` |
| **Documentation** | `docs/audit/STAGE-2C.1-GL-FOUNDATION-IMPLEMENTATION-REPORT.md`, `TECHNICAL-FINDINGS.md`, `REQUIREMENTS-TRACEABILITY.md`, `TEST-COVERAGE-REPORT.md` |

---

## 3. Database Schema & Sequential Migration (`0051_stage2c_gl_foundation.sql`)

Migration `0051` creates **8 new General Ledger foundation tables** (registered in `drizzle/meta/_journal.json` at `idx: 51` and mirrored in `db/schema.ts`):

1. `chart_of_accounts` — hierarchical CoA with `parent_id` self-FK, `account_type`, `sub_type`, `normal_balance`, `entity_scope` (`vendor | platform | both`), `is_group`, `control_subledger`, `active`, `system_locked`.
2. `accounting_periods` — scoped fiscal calendar (`entity_scope`, `vendor_id`), `fiscal_year` (`FY20xx-yy`), `period_code` (`YYYY-MM`), `start_date`, `end_date`, `status` (`open | soft_closed | closed`), soft-close/close/reopen timestamps & actors, `reopen_reason`.
3. `journal_entries` — pre-allocated primary key via `entity_sequences('journal_entries')`, `journal_number` (`JE-YYYYMM-NNNNNN`), `entity_scope`, `vendor_id`, `period_id`, `entry_date` (IST `YYYY-MM-DD`), `entry_type`, `idempotency_key`, `request_fingerprint`, `narration`, `status` (`draft | posted | reversed`), `total_debit_paise`, `total_credit_paise`, bidirectional reversal links (`reverses_journal_id`, `reversed_by_journal_id`), actor & timestamp audit columns.
4. `journal_entry_lines` — numbered positive single-sided minor-unit (`paise`) debit/credit lines, denormalized `(vendor_id, entry_date)` aligned by trigger to header, optional subledger `party_type`/`party_id`, `tax_component`, `line_memo`.
5. `journal_entry_sources` — enforces `UNIQUE(source_table, source_id, posting_event)` so business events cannot silently double-post.
6. `accounting_audit_log` — append-only accounting governance & journal lifecycle trail with `before_json`, `after_json`, `reason`, `request_id`.
7. `opening_balances` — foundation table ready for audited cutover balances (kept empty; zero opening balances fabricated in Stage 2C.1).
8. `gst_tax_ledger` — GST document register linked to `journal_entry_id` tracking output/input GST splits (`cgst_paise`, `sgst_paise`, `igst_paise`) and statutory `itc_eligibility`.

---

## 4. Chart of Accounts Seeding & Management (`lib/chart-of-accounts.ts`)

- `drizzle/0051_stage2c_gl_foundation.sql` seeds all **76 canonical accounts** (`23` group headers + `53` posting leaf accounts) in strict top-down parent-before-child passes using `INSERT OR IGNORE`, covering Cash/Bank (`1011–1013`), Payment & COD Clearing (`1110–1120`), Customer AR & Supplier Debit (`1210–1220`), Perpetual Inventory & Quarantine (`1310–1390`), Eligible & Provisional Input GST + Electronic Cash Ledger (`1511–1590`), Trade & Accrued Payables (`2011–2012`), Customer Advances & Refunds Payable (`2110–2120`), Settlement Clearing (`2200`), GST Output Liability & GSTR-3B Offset (`2310–2390`), Statutory Deductions (`2400`), Equity & Drawings (`3010–3090`), Revenue & Contra-Revenue (`4110–4330`), and COGS, Shrinkage, Expiry, Sec 17(5)(h) Reversed ITC, OPEX, Gateway Fees, COD Variance, Blocked Sec 17(5) Tax & Rounding (`5011–5990`).
- `seedDefaultChartOfAccounts(db)` provides an idempotent programmatic verification/seeding routine that preserves existing rows without duplicates.
- `createChartOfAccount` enforces unique codes (case-insensitive), valid active `is_group = 1` parent, matching `account_type`, compatible `entity_scope`, and writes `coa.created` to `accounting_audit_log`.
- `setChartOfAccountStatus` protects `system_locked = 1` accounts from deactivation (`409 coa_system_locked`), prevents deactivating groups with active children or leaves referenced by open draft journals, and records `coa.activated` / `coa.deactivated` in `accounting_audit_log`.

---

## 5. Accounting Period Implementation (`lib/accounting-periods.ts`)

- Implements canonical Indian Fiscal Year derivation (`April 1 – March 31`, `fiscalYearForPeriodCode`: e.g. `2026-11` -> `FY2026-27`, `2026-03` -> `FY2025-26`) and leap-year-exact month ranges (`defaultMonthDateRange`).
- Zero cutover or historical periods are fabricated automatically.
- `createAccountingPeriod` validates non-overlapping ranges within `(entity_scope, vendor_id)` (backed by partial unique indexes + `accounting_periods_no_overlap_insert` trigger).
- `transitionAccountingPeriodStatus` enforces:
  - `open`: permits all valid `entryType` postings.
  - `soft_closed`: blocks routine `system_posting` entries while allowing `manual_adjustment`, `reversal`, and `period_close`.
  - `closed`: rejects closing when unposted `draft` journals exist (`period_has_draft_journals`), and blocks **all** postings.
  - Reopening a `closed` period requires high-privilege authorization (Admin or pharmacy `owner`), a mandatory explicit `reason` (`>= 5` chars, enforced in both service and DB trigger `accounting_periods_update_guard`), and writes `period.reopened` before/after state to `accounting_audit_log`.

---

## 6. Central GL Posting & Reversal Service (`lib/gl-posting.ts`)

Provides one centralized domain API for accounting writes:
- `createDraftJournalEntry` / `validateDraftJournalEntry` / `commitDraftJournalEntry` for explicit two-phase draft validation & commit.
- `postBalancedJournalEntry` executing two-phase `draft -> lines -> source -> gst_tax_ledger -> posted -> accounting_audit_log` atomically inside a single D1 `db.batch()`.
- `reverseJournalEntry` creating an opposite-sided (`debit <-> credit` swapped) balanced reversal journal inside an `open` or `soft_closed` period, linking `reverses_journal_id` <-> `reversed_by_journal_id`, marking the original `status = 'reversed'`, blocking double reversals (`409 je_already_reversed`), blocking reversal of a reversal, and recording `journal.reversed` in `accounting_audit_log`.
- `getJournalEntryDetail`, `listJournalEntries`, and `listAccountingAuditLog` scoped cleanly to `(entityScope, vendorId)`.

---

## 7. SQLite / D1 Trigger Guards & Integrity Enforcement (`18` Triggers)

Migration `0051` enforces structural invariants directly in D1 SQLite:
- `chart_of_accounts_insert_guard`, `chart_of_accounts_update_guard`, `chart_of_accounts_no_delete`
- `accounting_periods_no_overlap_insert`, `accounting_periods_update_guard`, `accounting_periods_no_delete`
- `journal_entries_insert_guard` (requires new rows start `draft` with zero pre-set totals, valid matching non-closed period, valid reversal target when `entry_type = 'reversal'`)
- `journal_entry_lines_insert_guard` (requires parent `draft`, header `(vendor_id, entry_date)` match, `active = 1` & `is_group = 0` CoA leaf, scope match, mandatory `(party_type, party_id)` for `customer_ar` and `supplier_ap`)
- `journal_entry_lines_no_update`, `journal_entry_lines_no_delete`
- `journal_entry_sources_insert_guard`, `journal_entry_sources_no_update`, `journal_entry_sources_no_delete`
- `journal_entries_post_guard` (validates `draft -> posted`: period non-closed/soft-closed rules, `>= 2` lines, active leaf CoA, source link present, `SUM(debit_paise) = SUM(credit_paise) > 0`, actor & timestamp present)
- `journal_entries_no_update`, `journal_entries_no_delete` (blocks edits/deletes on `posted`/`reversed`, allowing only exact transition `posted -> reversed` with `reversed_by_journal_id` linked to a valid `posted` reversal entry)
- `accounting_audit_log_no_update`, `accounting_audit_log_no_delete`

Because D1 executes `db.batch()` inside a single transaction, any trigger abort rolls back header, lines, sources, GST rows, and audit log atomically with zero partial state.

---

## 8. Idempotency & Concurrency Protections

- Primary keys for `journal_entries` allocate monotonically via `allocateEntityId(db, "journal_entries")` (`entity_sequences`), eliminating `MAX(id)+1` race collisions.
- `idempotency_key` is uniquely indexed per scope (`journal_entries_vendor_idemp_uidx`, `journal_entries_platform_idemp_uidx`) and verified against SHA-256 `request_fingerprint`: exact retries return `replayed: true`; conflicting payloads return `409 idempotency_conflict`.
- `journal_entry_sources_event_uidx` blocks duplicate postings of the same `(source_table, source_id, posting_event)`.
- `journal_entries_reverses_uidx` blocks concurrent or repeat reversals of any posted journal.

---

## 9. RBAC & Minimal GL APIs

Added dedicated GL permissions to `lib/vendor-access.ts` (`accounts.read`, `accounts.write`, `accounts.periods.manage`, `accounts.reverse`, `accounts.audit.read`) granted to `owner` (not to counter, delivery, inventory, or pharmacist roles unless explicitly assigned in `vendor_staff.permissions_json`).

- **Admin APIs (`requireAdminProfile(request)`, `Cache-Control: private, no-store`):**
  - `GET`/`POST /api/admin/gl/accounts`
  - `GET`/`POST /api/admin/gl/periods`
  - `GET`/`POST /api/admin/gl/journals`
  - `GET /api/admin/gl/journals/[id]`
  - `POST /api/admin/gl/journals/[id]/reverse`
  - `GET /api/admin/gl/audit`
- **Vendor APIs (`requireVendorPermission`, tenant-locked `vendorId`, `Cache-Control: private, no-store`):**
  - `GET /api/vendor/gl/accounts` (`accounts.read`, scoped to `vendor`/`both`)
  - `GET`/`POST /api/vendor/gl/periods` (`accounts.read` / `accounts.periods.manage`; reopening a `closed` period also requires `staffRole === "owner"`)
  - `GET`/`POST /api/vendor/gl/journals` (`accounts.read` / `accounts.write`)
  - `GET /api/vendor/gl/journals/[id]` (`accounts.read`)
  - `POST /api/vendor/gl/journals/[id]/reverse` (`accounts.reverse`)
  - `GET /api/vendor/gl/audit` (`accounts.audit.read`)

---

## 10. Stage 2B Legacy Compatibility & Open Decisions Preserved

- All existing Stage 2B services (`lib/sales-returns.ts`, `lib/supplier-payments.ts`, `lib/customer-credit-collections.ts`, `lib/purchase-lifecycle.ts`, `lib/supplier-returns.ts`, `lib/offline-pos.ts`, `lib/inventory-reservations.ts`, `lib/payment-lifecycle.ts`, `lib/inventory-adjustments.ts`, `lib/admin-expense.ts`, `app/api/orders/[id]/tracking/route.ts`) continue operating identically on `ledger_entries` with zero regression or duplicate posting.
- Open decisions `OD-01`–`OD-06` in `docs/audit/STAGE-2C-OPEN-DECISIONS.md` remain intentionally unimplemented pending stakeholder/CA approval.

---

## 11. PostgreSQL Migration Readiness Notes

- All monetary columns use integer `paise` -> PostgreSQL `BIGINT`.
- Partial unique indexes (`WHERE entity_scope = 'vendor'` / `'platform'`, `WHERE reverses_journal_id IS NOT NULL`) map 1-to-1 to PostgreSQL partial unique indexes.
- `accounting_periods` overlapping-date trigger maps cleanly to PostgreSQL `EXCLUDE USING gist` / PL/pgSQL trigger.
- `draft -> posted` two-phase guards work identically alongside optional PostgreSQL `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`.

---

## 12. Verification Results

Verified cleanly after Stage 2C.1 implementation (`Node v22.23.5`):

| Verification Step | Command | Result |
| --- | --- | --- |
| TypeScript check | `npx tsc --noEmit` | **PASS** (`0` errors) |
| ESLint check | `npm run lint` | **PASS** (`0` errors, `0` warnings) |
| Unit tests | `npm run test:unit` | **PASS (`328 / 328` across `72` files)** |
| Production build | `npm run build` | **PASS** |
| Artifact validation | `npm run validate:artifact` | **PASS** (`52` migrations `0000`–`0051`, all Worker/D1/R2/cron bindings valid) |
| Miniflare D1/R2 integration | `npm run test:integration` | **PASS (`25 / 25` end-to-end scenarios)** |

---

## 13. Next Stage Readiness & Decision Audit Cross-Reference

Stage 2C.1 GL Foundation is complete, verified end-to-end, and audited against the **27 November 2026** business owner decisions (`OD-01`–`OD-06`):
- **Updated Decision Register:** [STAGE-2C-OPEN-DECISIONS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-OPEN-DECISIONS.md)
- **Stage 2C.1 Code Impact & Gap Audit:** [STAGE-2C-DECISION-IMPACT-ANALYSIS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-DECISION-IMPACT-ANALYSIS.md) *(identifies minor guard tightening scheduled in Stage 2C.2: restricting `closed` period reopening on `/api/vendor/gl/periods` to Admin-only `OD-05`, adding `cod_rider` `party_id` trigger enforcement `OD-02`, and adding `gst_tax_ledger` / `opening_balances` immutability triggers)*
- **Stage 2C.2 Implementation Plan:** [STAGE-2C.2-IMPLEMENTATION-PLAN.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C.2-IMPLEMENTATION-PLAN.md) *(6 workstreams `A`–`F` + dependency sequence — awaiting explicit owner approval before implementation).*
