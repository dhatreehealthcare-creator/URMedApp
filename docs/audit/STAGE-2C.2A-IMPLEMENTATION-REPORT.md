# URMedApp — Stage 2C.2A Implementation Report: GL Foundation Hardening

> **Date:** 27 November 2026  
> **Stage:** 2C.2A — General Ledger Foundation Hardening *(only)*  
> **Architecture Baseline:** [STAGE-2C-OPEN-DECISIONS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-OPEN-DECISIONS.md), [STAGE-2C-DECISION-IMPACT-ANALYSIS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-DECISION-IMPACT-ANALYSIS.md), [STAGE-2C.2-IMPLEMENTATION-PLAN.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C.2-IMPLEMENTATION-PLAN.md), [STAGE-2C.1-GL-FOUNDATION-IMPLEMENTATION-REPORT.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C.1-GL-FOUNDATION-IMPLEMENTATION-REPORT.md), [STAGE-2C-DATABASE-DESIGN.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-DATABASE-DESIGN.md)

---

## 1. Executive Summary

Stage 2C.2A hardened the Stage 2C.1 General Ledger foundation at three control layers (API routes, domain services, and SQLite/D1 triggers) without expanding into Stage 2C.2 transaction workflows:

1. **Closed Accounting Period Protection (`OD-05`):** Blocked **all** vendor users (both Vendor Owner and Vendor Admin/Staff) from reopening closed accounting periods on `/api/vendor/gl/periods` (`403`) AND enforced active Company Owner/Admin (`account_profiles.role = 'admin' AND status = 'active'`) authority inside both `transitionAccountingPeriodStatus` (`lib/accounting-periods.ts`, `403 period_reopen_forbidden`) and SQLite trigger `accounting_periods_update_guard` (`0052`). Mandatory meaningful reason (`>= 5` chars), actor identity, timestamp, and immutable `accounting_audit_log` recording are preserved, along with `409 period_status_unchanged` when attempting to reopen an already-open period.
2. **Opening Balance & GST Tax Ledger Immutability (`OD-04` / `OD-06`):** Added database-level triggers in `drizzle/0052_stage2c2a_gl_hardening.sql` protecting committed `opening_balances` (`status = 'posted'`) and committed `gst_tax_ledger` rows (`journal_entries.status <> 'draft'`) from any `UPDATE` or `DELETE` (`opening_balances_immutable`, `gst_tax_ledger_immutable`), while preserving legitimate pre-commit `draft` workflows.
3. **COD Rider Account Controls (`OD-02`, Account `1120`):** Enforced mandatory `party_type = 'rider'` and positive `party_id` on `control_subledger = 'cod_rider'` lines in both `resolveAndValidateLines` (`lib/gl-posting.ts`) and SQLite trigger `journal_entry_lines_insert_guard` (`0052`), while preserving existing `customer_ar` (`1210`) and `supplier_ap` (`2011`) validation.

---

## 2. Initial Git Branch & Working-Tree Status

- **Branch:** `main`
- **Staged changes:** None (`git diff --cached --stat` empty).
- **Pre-existing modified / untracked working tree preserved untouched:** All Stage 0, 1A, 1B, 1C, 2B, 2C, and 2C.1 modified files (`app/*`, `lib/*`, `db/schema.ts`, `drizzle/meta/_journal.json`, `worker/index.ts`, `scripts/*`, `tests/*`) and untracked files (`drizzle/0049`–`0051`, `docs/audit/`, `app/api/*/gl/`, `lib/gl-*`, etc.) were preserved without reverts, resets, or discards.

---

## 3. Files Changed in Stage 2C.2A

| File | Change Type | Purpose |
| :--- | --- | --- |
| `drizzle/0052_stage2c2a_gl_hardening.sql` | **Created** | Sequential hardening migration adding 9 triggers (recreating `accounting_periods_update_guard` & `journal_entry_lines_insert_guard`, adding `opening_balances` & `gst_tax_ledger` draft/post/immutability guards) |
| `drizzle/meta/_journal.json` | Modified | Registered `idx: 52`, `tag: "0052_stage2c2a_gl_hardening"` (`53` migrations `0000`–`0052`) |
| `lib/accounting-periods.ts` | Modified | Service-layer check requiring active `account_profiles.role = 'admin'` (`403 period_reopen_forbidden`) before reopening any `closed` period |
| `app/api/vendor/gl/periods/route.ts` | Modified | Blocked `action === "reopen"` whenever target period `status === "closed"` (`HTTP 403`) for all vendor callers (both Vendor Owner and Vendor Staff/Admin) |
| `lib/gl-posting.ts` | Modified | Extended `resolveAndValidateLines` to require `partyType === "rider"` and positive `partyId` for `controlSubledger === "cod_rider"` (`1120`) |
| `tests/stage2c1-gl-foundation.test.mjs` | Modified | Applied `0052` after `0051` in `setupGlDatabase` so all Stage 2C.1 foundation tests validate against the hardened schema |
| `tests/stage2c2a-gl-hardening.test.mjs` | **Created** | Dedicated Stage 2C.2A regression unit + SQLite trigger test suite (`3` comprehensive test suites) |
| `tests/integration/phase0-api.integration.test.mjs` | Modified | Added live Miniflare Worker/D1 checks for vendor owner/staff `403` closed-period reopen rejection, company admin `200`/`400`/`409` reopen flow, `1120` rider control validation, and D1 trigger checks |
| `scripts/test-integration.mjs` | Modified | Added D1 trigger checks proving `opening_balances` direct `'posted'` insert rejection and `gst_tax_ledger` late insert rejection on posted journals |
| `docs/audit/STAGE-2C.2A-IMPLEMENTATION-REPORT.md` | **Created** | Stage 2C.2A implementation report |
| `docs/audit/TEST-COVERAGE-REPORT.md` | Modified | Updated test counts (`331/331` unit across `73` files, `25/25` integration, `53` migrations `0000`–`0052`) |
| `docs/audit/STAGE-2C-DECISION-IMPACT-ANALYSIS.md` | Modified | Noted completion status of deferred Stage 2C.2A hardening corrections |

---

## 4. Migration `0052` Justification & Schema Synchronization

- **Why `0052` was necessary:** Stage 2C.1 (`0051`) left `opening_balances` and `gst_tax_ledger` without `no_update`/`no_delete` immutability triggers, omitted `cod_rider` from `journal_entry_lines_insert_guard`, and checked only `reopened_by_profile_id IS NOT NULL` (without verifying `account_profiles.role = 'admin' AND status = 'active'`) in `accounting_periods_update_guard`.
- **Previous migrations untouched:** `0000`–`0051` were left completely untouched.
- **Schema synchronization:** `0052` alters triggers only (`opening_balances`, `gst_tax_ledger`, `accounting_periods`, `journal_entry_lines` tables and columns remain unchanged), so `db/schema.ts` remains 100% synchronized (`84` tables).
- **Safe for existing databases:** Every `INSERT`/`UPDATE`/`DELETE` guard is a `BEFORE` trigger that preserves existing rows and permits `draft` opening-balance preparation and `draft` journal tax rows cleanly.

---

## 5. Technical Control Changes

### A. Closed Accounting Period Protection
- **API layer (`app/api/vendor/gl/periods/route.ts`):** When `action === "reopen"` and the scoped period has `status === "closed"`, **every** vendor user (`owner` or staff granted `accounts.periods.manage`) is rejected with `HTTP 403`. `action === "reopen"` on an `open` period still delegates to `transitionAccountingPeriodStatus` -> `409 period_status_unchanged`; `soft_closed -> open` remains preserved.
- **Admin API (`app/api/admin/gl/periods/route.ts`):** Continues enforcing `requireAdminProfile(request)` (`401`/`403` for non-admin or inactive admins).
- **Service layer (`lib/accounting-periods.ts`):** When `existing.status === "closed"` and `targetStatus !== "closed"`, verifies `account_profiles` row has `role === "admin" && status === "active"` (`403 period_reopen_forbidden`), verifies `reason.length >= 5` (`400 period_reopen_reason_required`), records `reopened_at`, `reopened_by_profile_id`, `reopen_reason`, and writes `period.reopened` with `before`/`after` state to `accounting_audit_log`.
- **Database trigger (`0052`):** `accounting_periods_update_guard` blocks SQLite updates transitioning `OLD.status = 'closed'` unless `reopened_at IS NOT NULL`, `reopened_by_profile_id IS NOT NULL`, `length(trim(reopen_reason)) >= 5`, and actor exists with `role = 'admin' AND status = 'active'`.

### B. Opening Balance & GST Ledger Protection
- **`opening_balances`:**
  - `opening_balances_insert_guard` enforces initial `status = 'draft'`, `journal_entry_id IS NULL`, valid active leaf CoA matching scope, and required control party (`customer_ar`, `supplier_ap`, `cod_rider`).
  - `opening_balances_post_guard` permits `draft -> posted` ONLY without tampering amounts/accounts/parties and ONLY when referencing an existing `posted` `'opening_balance'` journal entry for the same scope/vendor.
  - `opening_balances_no_update` & `opening_balances_no_delete` block all `UPDATE`/`DELETE` once `OLD.status = 'posted'`.
- **`gst_tax_ledger`:**
  - `gst_tax_ledger_insert_guard` requires parent `journal_entries.status = 'draft'`, `vendor_id IS je.vendor_id`, and valid ISO `document_date`.
  - `gst_tax_ledger_no_update` & `gst_tax_ledger_no_delete` block `UPDATE`/`DELETE` once parent `journal_entries.status <> 'draft'` (i.e. `'posted'` or `'reversed'`).

### C. COD Rider (`1120`) Control Validation
- `resolveAndValidateLines` (`lib/gl-posting.ts`) and `journal_entry_lines_insert_guard` (`0052`) enforce `party_type = 'rider'` and positive integer `party_id` whenever posting to any account with `control_subledger = 'cod_rider'` (`1120`), while leaving `customer_ar` (`1210`) and `supplier_ap` (`2011`) validation intact.

---

## 6. Tests Added & Exact Validation Results (`27 November 2026`, `Node v22.23.5`)

- **New unit tests (`tests/stage2c2a-gl-hardening.test.mjs`, `3` suites):**
  1. `Stage 2C.2A Period Reopen`: Vendor owner, vendor staff admin, customer, inactive admin -> `403` service & raw SQLite trigger rejection; admin missing/blank reason -> `400`; already-open reopen -> `409`; admin valid reason -> `200` + `accounting_audit_log` verification; API route guard contract checks.
  2. `Stage 2C.2A Opening Balances & GST Tax Ledger`: `draft` edit/delete preserved; invalid direct `'posted'` / group / missing-party inserts rejected; `opening_balances` post integrity check; `posted` `opening_balances` `UPDATE`/`DELETE` -> `opening_balances_immutable`; `gst_tax_ledger` committed `UPDATE`/`DELETE` -> `gst_tax_ledger_immutable` and late `INSERT` -> `gst_tax_ledger_not_draft`.
  3. `Stage 2C.2A COD Rider (1120)`: Rejects missing `partyId` (`400`), rejects wrong `partyType` (`400`), accepts `partyType='rider', partyId=55` (`201`), preserves `rider` party on reversal, and verifies `2011` supplier AP validation remains intact.
- **Integration suite additions (`tests/integration/phase0-api.integration.test.mjs` & `scripts/test-integration.mjs`):**
  - Verifies HTTP `403` for Vendor Owner (`context.tokens.vendor`) and Vendor Staff (`context.tokens.vendorInventoryStaff`) reopening closed period on `/api/vendor/gl/periods`, `403` for Vendor on `/api/admin/gl/periods`, `400` on invalid reason, `200` for Company Admin (`context.tokens.admin`) reopen, `409` on already-open reopen, `400`/`201` on `1120` COD rider journals, and direct SQLite trigger checks against D1.

### Observed Validation Results

| Verification Check | Command | Result | Delta vs Stage 2C.1 Baseline (`328` unit / `25` integration) |
| :--- | :--- | :--- | :--- |
| TypeScript | `npx tsc --noEmit` | **PASS (`exit 0`, `0` errors)** | Same (`PASS`) |
| ESLint | `npm run lint` | **PASS (`exit 0`, `0` errors, `0` warnings)** | Same (`PASS`) |
| Unit Tests | `npm run test:unit` | **PASS (`331 / 331` across `73` files; `0` fail, `0` skipped, `0` cancelled)** | `+3` new Stage 2C.2A tests (`72 -> 73` files, `328 -> 331` tests) |
| Production Build | `npm run build` | **PASS (`exit 0`)** | Same (`PASS`) |
| Artifact Validation | `npm run validate:artifact` | **PASS (`exit 0`, `53` migrations `0000`–`0052`)** | `+1` migration (`52 -> 53`) |
| Integration Tests | `npm run test:integration` | **PASS (`25 / 25` scenarios, `exit 0`)** | Same `25` top-level scenarios with expanded Stage 2C.2A & D1 trigger assertions |

---

## 7. Known Limitations, Deferred Decisions & Scope Exclusion Confirmation

- **Known Limitations:** Soft-close role authority, FY period naming rules, and Retained Earnings (`3030`) close frequency remain open per `OD-05`; `/api/vendor/gl/periods` still allows `accounts.periods.manage` owners to soft-close/un-soft-close (`soft_closed <-> open`) until owner/CA confirms otherwise.
- **Deferred Decisions:** Pending subdecisions in [STAGE-2C-OPEN-DECISIONS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-OPEN-DECISIONS.md) (`OD-01` multi-batch FEFO confirmation, `OD-02` COD deposit frequency & shortage policy, `OD-03` Razorpay vendor payout cadence, `OD-04` exact cutover `T0` & balances, `OD-05` soft-close/close governance, `OD-06` detailed GST ITC rules) were NOT invented or implemented.
- **Excluded Workstreams Confirmed Untouched:** **Zero** changes were made to sales/purchase/COGS/inventory GL integration, COD operational remittance workflows, Razorpay settlement ingestion/MDR posting, vendor disbursements, customer AR/AP flows, detailed GST ITC automation, opening balance cutover import, historical backfill, Financial Statements UI/APIs (`Trial Balance`, `P&L`, `Balance Sheet`, `Cash Flow`), Stage 2B `ledger_entries` transaction flows, or dual-posting.
