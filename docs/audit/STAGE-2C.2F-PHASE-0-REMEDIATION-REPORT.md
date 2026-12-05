# URMedApp — Stage 2C.2F Phase 0 Technical Remediation Report

**Stage:** Stage 2C.2F — Opening Balances & Accounting Cutover (Phase 0 Technical Remediation)  
**Date:** 2026-11-30 IST  
**Status:** Technical remediations #1–#5 implemented and Work Item #6 (`postAdminExpense`) protected by a safe GL-activation guard (`409 admin_expense_gl_blocked` when `gl_enabled = 1`, legacy `ledger_entries` preserved when `gl_enabled = 0`); expense GL posting remains **BLOCKED** pending CA CoA approvals (`CUT-OD-09`).  
**Constraints Verified:**
- `accounting_cutover_configs.gl_enabled = 0` preserved (`configureVendorGlCutover` / `configurePlatformGlCutover` never called in production routes; zero active cutover rows).
- Zero opening balances or opening journals created/posted.
- No `T0` date selected or hardcoded.
- Zero unapproved CoA accounts added.
- Zero unresolved GST `gst_tax_ledger` schema changes implemented (`TECH-DEP-04` untouched).
- Account `3020` not forced to zero (`CUT-OD-08`).
- Zero git commits or pushes executed.

---

## 1. Work Item #1 — Platform GL Activation Gate

- **Existing Behaviour:** [`lib/gl-cutover.ts`](file:///D:/Dhatree/URMedApp/lib/gl-cutover.ts) only implemented `vendor` cutover helpers (`getVendorCutoverConfig`, `resolveVendorAccountingMode`, `configureVendorGlCutover`) and lacked any `platform` cutover resolver. Meanwhile, [`verifyCodRemittanceBatch`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts) and [`resolveCodDiscrepancy`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts) posted Platform GL entries unconditionally whenever a platform period was open, even with `platform.gl_enabled = 0`. Additionally, [`lib/cod-gl.ts`](file:///D:/Dhatree/URMedApp/lib/cod-gl.ts), [`lib/sales-gl.ts`](file:///D:/Dhatree/URMedApp/lib/sales-gl.ts), and [`lib/razorpay-settlement-gl.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement-gl.ts) checked platform period openness without verifying `platform.gl_enabled = 1`, and [`lib/razorpay-settlement.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts) inferred GL mode from `detectAnyVendorGlEnabled` rather than `entity_scope = 'platform'`.
- **Root Cause:** Stage 2C.2B introduced `entity_scope = 'platform'` in `accounting_cutover_configs`, but the application layer never wired a Platform-scope cutover gate or `assertPlatformGlActive` check across platform-posting services.
- **Files Changed:**
  - [`lib/gl-cutover.ts`](file:///D:/Dhatree/URMedApp/lib/gl-cutover.ts): Added `getPlatformCutoverConfig`, `resolvePlatformAccountingMode`, `assertPlatformGlActive`, and `configurePlatformGlCutover` (sharing unified scope helpers; `gl_enabled = 0` default preserved).
  - [`lib/cod-custody.ts`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts): Enforced `await assertPlatformGlActive(input.db, ...)` inside both `verifyCodRemittanceBatch` and `resolveCodDiscrepancy` (`resolveCodDiscrepancy` checks `assertPlatformGlActive` right after idempotency replay validation and before touching `cod_discrepancies`, returning `HTTP 409 platform_gl_disabled` when `platform.gl_enabled = 0`).
  - [`lib/cod-gl.ts`](file:///D:/Dhatree/URMedApp/lib/cod-gl.ts): Added `assertPlatformGlActive` inside `prepareCodUrmedDeliveryGlStatements`, `prepareCodVerificationGlStatements`, and `prepareCodDiscrepancyResolutionGlStatements`.
  - [`lib/sales-gl.ts`](file:///D:/Dhatree/URMedApp/lib/sales-gl.ts): Added `assertPlatformGlActive` inside dual-scope `prepareOnlinePaymentCaptureGlStatements` and `prepareOnlineProviderRefundGlStatements`.
  - [`lib/razorpay-settlement-gl.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement-gl.ts): Added `assertPlatformGlActive` inside `prepareRazorpaySettlementGlStatements` and `prepareRazorpayExceptionAdjustmentGlStatements`.
  - [`lib/razorpay-settlement.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts): Enforced `assertPlatformGlActive` in `verifyAndPostRazorpaySettlement` (`accountingMode === 'gl'`) and `resolveRazorpaySettlementException` (`adjusted_to_5990`/`4330`), and gated batch GL mode strictly on `getPlatformCutoverConfig`.
  - Test fixture updates (for GL-enabled test cases only): [`tests/stage2c2c-sales-cogs-inventory-gl.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2c-sales-cogs-inventory-gl.test.mjs), [`tests/stage2c2d-cod-custody.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2d-cod-custody.test.mjs), [`tests/stage2c2e-razorpay-settlement.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2e-razorpay-settlement.test.mjs), [`scripts/test-integration.mjs`](file:///D:/Dhatree/URMedApp/scripts/test-integration.mjs).
- **Migration/Schema Impact:** None (`accounting_cutover_configs` already supported `entity_scope = 'platform'` in `0053`).
- **Fix Implemented:** Platform-level operational GL posting is now impossible (`409 platform_gl_disabled`) whenever `platform.gl_enabled = 0`. *(Note: Direct Admin manual journal endpoints [`app/api/admin/gl/journals/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/gl/journals/route.ts) intentionally retain `requireAdminProfile` + period controls so Stage 2C.1 foundation tests and future `opening_balance` staging work prior to `gl_enabled = 1`.)*
- **Tests Added & Results:** Covered in [`tests/stage2c2f-phase0-remediation.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2f-phase0-remediation.test.mjs) ("Work Item 1"). Executed cleanly under `Node.js v22.23.5` (`365/365` unit tests passed, `31/31` integration checks passed, `tsc` & `eslint` `0` errors; see [`STAGE-2C.2F-PHASE-0-TEST-REPORT.md`](file:///D:/Dhatree/URMedApp/docs/audit/STAGE-2C.2F-PHASE-0-TEST-REPORT.md)).
- **Remaining Risks:** Because [`drizzle/0056_stage2c2d_cod_custody_remittance.sql`](file:///D:/Dhatree/URMedApp/drizzle/0056_stage2c2d_cod_custody_remittance.sql) triggers require `platform_journal_entry_id IS NOT NULL` on `cod_deposit_verifications` and `cod_discrepancy_resolutions`, pre-cutover remittance verifications remain blocked until `T0` / Stage 2C.2F go-live.

---

## 2. Work Item #2 — Razorpay Mixed Settlement Handling

- **Existing Behaviour:** `ingestRazorpaySettlementBatch` in [`lib/razorpay-settlement.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts) rejected batches containing both `"legacy"` (pre-`T0`) and `"gl"` (post-`T0`) captures/refunds (`HTTP 409 mixed_accounting_modes_in_settlement`), routed batches of pre-`T0` items settled post-`T0` to `verified_legacy` (zero GL), and prevented `matched_manually` from resolving an unmatched line to a pre-`T0` capture on a GL settlement batch.
- **Root Cause:** Batch accounting mode was inferred from individual capture/refund modes instead of whether the bank settlement date occurs under an active Platform GL configuration (`platform.gl_enabled = 1` and `settlementDate >= cutoverDate`).
- **Files Changed:** [`lib/razorpay-settlement.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts).
- **Migration/Schema Impact:** None (`razorpay_settlement_items.accounting_mode` and `razorpay_settlements.accounting_mode` already support `'legacy'` and `'gl'` independently per `0057`).
- **Fix Implemented:**
  - Replaced `detectAnyVendorGlEnabled` with `resolveSettlementBatchAccountingMode(db, settlementDate, detectedModes)`:
    - While `platform.gl_enabled = 0`: rejects any GL-mode capture (`409 platform_gl_disabled`) and keeps legacy settlements in `"legacy"` (`verified_legacy`, zero GL). Zero `T0` date logic runs until `platform.gl_enabled = 1` and a `cutover_date` exists.
    - When `platform.gl_enabled = 1` and `settlementDate < cutoverDate`: rejects GL captures (`409 pre_cutover_backdate_blocked`) and keeps pre-`T0` settlements `"legacy"`.
    - When `platform.gl_enabled = 1` and `settlementDate >= cutoverDate`: classifies the payout batch as `"gl"` (`Dr 1012 / Dr 5310 / Dr 152x / Cr 1110` upon Admin bank verification), clearing both pre-`T0` Opening `1110` balances and post-`T0` capture `1110` balances without creating duplicate revenue, advance (`2110`), or vendor clearing (`2200`) entries, while preserving each item's true `"legacy"` or `"gl"` origin on `razorpay_settlement_items`.
    - Updated `matched_manually` exception resolution so pre-`T0` open captures/refunds can match onto a post-`T0` GL settlement batch (while blocking GL captures on pre-`T0` legacy batches).
    - Preserved strict exception holds (`missing_local_tx`, `amount_mismatch`, `duplicate_claim`, `settlement_adjustment`, `missing_gst_evidence`) with zero auto write-offs or fabricated entries.
- **Tests Added & Results:** Covered in [`tests/stage2c2f-phase0-remediation.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2f-phase0-remediation.test.mjs) ("Work Item 2"). Passed under `Node.js v22.23.5`.
- **Remaining Risks:** Assumes pre-`T0` unsettled Razorpay balances will be accurately loaded into Opening `1110` at `T0` before mixed batches are verified.

---

## 3. Work Item #3 — COD Opening Custody Reconciliation (`v_cod_rider_custody_summary`)

- **Existing Behaviour:** `v_cod_rider_custody_summary` ([`drizzle/0056_stage2c2d_cod_custody_remittance.sql`](file:///D:/Dhatree/URMedApp/drizzle/0056_stage2c2d_cod_custody_remittance.sql)) included `opening_balance` `1120` debits inside `gl_1120_custody_balance_paise` (via unbounded `je.status IN ('posted', 'reversed')` subquery) while joining `cod_collections` strictly on `c.accounting_mode = 'gl'`, without exposing `opening_balance_1120_paise` or accounting for pre-`T0` opening custody settled post-`T0`. Consequently, [`getAdminCodCustodyOverview`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts) flagged any non-collection opening balance in `1120` as `reconciled = false`.
- **Root Cause:** `v_cod_rider_custody_summary` and `getAdminCodCustodyOverview` equated GL `1120` solely to `unremitted_cash_paise + pending_verification_paise + open_shortage_paise` from GL-mode `cod_collections`.
- **Files Changed:**
  - [`drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql`](file:///D:/Dhatree/URMedApp/drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql) + [`drizzle/meta/_journal.json`](file:///D:/Dhatree/URMedApp/drizzle/meta/_journal.json) (`idx: 58`): Recreated `v_cod_rider_custody_summary` adding `opening_balance_1120_paise` (`je.entry_type = 'opening_balance'` on `1120` for `party_type = 'rider'`) and `settled_legacy_collection_paise` (`cod_collections.accounting_mode = 'legacy'` verified into Platform GL), while preserving all existing COD custody/remittance columns and `COD-OD-01`..`09` whole-order rules.
  - [`lib/cod-custody.ts`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts): Updated `getDeliveryAgentCodCustodySummary` and `getAdminCodCustodyOverview` to surface `openingBalance1120Paise` / `totalOpening1120Paise` and compute `reconciled` as `gl1120BalancePaise === unremittedCashPaise + pendingVerificationPaise + openShortagePaise + openingBalance1120Paise - settledLegacyCollectionPaise`.
  - [`tests/stage2c2d-cod-custody.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2d-cod-custody.test.mjs): Applied migration `0058` to test DB setup.
- **Migration/Schema Impact:** View-only recreation in `0058` (`DROP VIEW IF EXISTS` + `CREATE VIEW v_cod_rider_custody_summary`). Zero table/CoA/cutover modifications.
- **Fix Implemented:** Opening `1120` custody balances are surfaced directly in `v_cod_rider_custody_summary` and reconcile cleanly in `getAdminCodCustodyOverview` without requiring GL-mode `cod_collections` rows.
- **Tests Added & Results:** Covered in [`tests/stage2c2f-phase0-remediation.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2f-phase0-remediation.test.mjs) ("Work Item 3"). Migration `0058` passed both fresh (`0000`–`0058`) and populated upgrade (`0000`–`0057` -> `0058`) SQLite execution (`Python 3.13.14` `sqlite3`), and all Node `v22.23.5` unit (`365/365`) & integration (`31/31`) checks passed.
- **Remaining Risks:** Because `opening_balance` `1120` amounts without linked `cod_collections` rows cannot be allocated into whole-order rider batches under `COD-OD-09`, non-collection opening `1120` custody recovery must either bridge pre-`T0` unremitted deliveries into `cod_collections` (`legacy`) at cutover or use a dedicated settlement workflow designed in Stage 2C.2F Phase 1.

---

## 4. Work Item #4 — Supplier Payment Cap (`lib/supplier-payments.ts`)

- **Existing Behaviour:** Both `listSupplierPayments` and `recordSupplierPayment` in [`lib/supplier-payments.ts`](file:///D:/Dhatree/URMedApp/lib/supplier-payments.ts), as well as the `supplier_payments_insert_guard` trigger in [`drizzle/0050_stage2b_subledger_foundations.sql`](file:///D:/Dhatree/URMedApp/drizzle/0050_stage2b_subledger_foundations.sql), capped supplier payments using `purchase_orders.total_paise - returned - paid` rather than actual received goods liabilities (`purchase_receipts`). Meanwhile, [`lib/purchase-lifecycle.ts`](file:///D:/Dhatree/URMedApp/lib/purchase-lifecycle.ts) recognizes AP (`2011`) strictly per `purchase_receipts.total_paise`.
- **Root Cause:** For `partially_received` POs, allowing payment up to `purchase_orders.total_paise` let operators disburse cash against unreceived PO portions without an authorized supplier advance (`1220`).
- **Files Changed:**
  - [`lib/supplier-payments.ts`](file:///D:/Dhatree/URMedApp/lib/supplier-payments.ts): Added `receivedPurchaseLiabilitySql` computing `MIN(po.total_paise, SUM(receipt.total_paise))` (falling back to `purchase_receipt_items.line_total_paise` or legacy `posted`/`received` PO total when zero pre-`0053` receipt rows exist), exposed `receivedPaise` alongside `totalPaise`, capped `outstandingPaise` & `recordSupplierPayment` at `receivedPaise - returnedPaise - paidPaise`, and kept `payment_status` as `'partially_paid'` while `po.status = 'partially_received'` until all PO items are received and settled.
  - [`drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql`](file:///D:/Dhatree/URMedApp/drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql): Replaced `supplier_payments_insert_guard` so SQLite/D1 enforces the identical received-liability ceiling (`supplier_payment_invalid`).
  - [`tests/integration/phase0-api.integration.test.mjs`](file:///D:/Dhatree/URMedApp/tests/integration/phase0-api.integration.test.mjs): Added partial-receipt supplier payment cap HTTP scenario.
- **Migration/Schema Impact:** Trigger replacement (`DROP TRIGGER IF EXISTS` + `CREATE TRIGGER supplier_payments_insert_guard`) in `0058`.
- **Fix Implemented:** Both service logic and DB trigger cap supplier payments to actual received `purchase_receipts` liabilities minus returns and prior payments while preserving partial receipts and partial payments.
- **Tests Added & Results:** Covered in [`tests/stage2c2f-phase0-remediation.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2f-phase0-remediation.test.mjs) ("Work Item 4") and [`tests/integration/phase0-api.integration.test.mjs`](file:///D:/Dhatree/URMedApp/tests/integration/phase0-api.integration.test.mjs). Passed under `Node.js v22.23.5` (`unit` + built-Worker D1 integration).
- **Remaining Risks:** Vendor supplier directory summaries ([`app/api/vendor/suppliers/route.ts`](file:///D:/Dhatree/URMedApp/app/api/vendor/suppliers/route.ts) `grossPurchasePaise`) still sum PO totals for display metrics (their `payablePaise` ledger calculation in `[id]/route.ts` already reflects actual receipts/entries).

---

## 5. Work Item #5 — Opening-Balance Document Purpose (`opening_balance_schedule`)

- **Existing Behaviour:** [`app/api/documents/route.ts`](file:///D:/Dhatree/URMedApp/app/api/documents/route.ts) omitted `"opening_balance_schedule"` from `allowedPurposes` and excluded `"admin"` from `requireLocalProfile`, while [`lib/document-access.ts`](file:///D:/Dhatree/URMedApp/lib/document-access.ts) had no explicit branch handling `opening_balance_schedule`.
- **Root Cause:** Upload/download allowlists predated Stage 2C.2F planning.
- **Files Changed:**
  - [`app/api/documents/route.ts`](file:///D:/Dhatree/URMedApp/app/api/documents/route.ts): Added `"opening_balance_schedule"` to `allowedPurposes`, added `"admin"` to `requireLocalProfile`, enforced `proofExtensions` (`jpg/jpeg/png/pdf` with magic-byte validation), restricted upload to `profile.role === "admin"`, and validated optional `vendorId` against `vendors` before reading file bytes.
  - [`lib/document-access.ts`](file:///D:/Dhatree/URMedApp/lib/document-access.ts): Explicitly denied `opening_balance_schedule` downloads for all non-admin roles (`vendor`, `delivery`, `customer`), allowing active `admin` download via existing `app/api/documents/[id]/route.ts` audit & sandboxed security headers.
  - [`tests/integration/phase0-api.integration.test.mjs`](file:///D:/Dhatree/URMedApp/tests/integration/phase0-api.integration.test.mjs): Added `POST/GET /api/documents` `opening_balance_schedule` RBAC assertions.
- **Migration/Schema Impact:** None (`stored_documents.purpose` is unconstrained text).
- **Fix Implemented:** Minimum safe admin-only upload & download governance with existing quota, magic-byte, R2 rollback, and audit trail preserved.
- **Tests Added & Results:** Covered in [`tests/stage2c2f-phase0-remediation.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2f-phase0-remediation.test.mjs) ("Work Item 5 & 6") and [`tests/integration/phase0-api.integration.test.mjs`](file:///D:/Dhatree/URMedApp/tests/integration/phase0-api.integration.test.mjs). Passed under `Node.js v22.23.5` (`unit` + built-Worker D1/R2 integration).
- **Remaining Risks:** If Stage 2C.2F Phase 5 later requires read-only vendor download of vendor-scoped opening schedules, an explicit `requireVendorOnboardingAccess` check should be reviewed then.

---

## 6. Work Item #6 — Admin Expense GL Safety Guard (`postAdminExpense`) & CoA Blocker

- **Investigation Conclusion:** Once GL is active (`gl_enabled = 1`) for an entity scope (`platform` when `vendorId === null`, or `vendor` when `vendorId !== null`), `postAdminExpense` **cannot** safely continue posting only to legacy `ledger_entries` (`EXPENSE` / `CASH_ON_HAND` | `BANK_CLEARING` | `CASH_BANK`). Stage 2C moves cash/bank accounts (`1011`/`1012`/`1013`), operating expenses (`5xxx`), and accrued liabilities (`2012`/`2400`) into `journal_entries`, so continuing legacy-only `ledger_entries` writes under an active GL would omit expenses from the GL Trial Balance and break cash/bank reconciliation (`OD-04`).
- **Missing Account Dependencies & CA Blockers (`CUT-OD-09`):**
  1. `AdminOperationsCenter` ([`app/operations-centers.tsx`](file:///D:/Dhatree/URMedApp/app/operations-centers.tsx#L81)) captures `expenseHead` as arbitrary free text (`<input name="expenseHead" required/>`), not a controlled CoA mapping to [`lib/chart-of-accounts.ts`](file:///D:/Dhatree/URMedApp/lib/chart-of-accounts.ts).
  2. Full expense CoA classifications (Audit/Legal/Professional Fees, Fixed Asset CapEx vs. OpEx, TDS `2400`, GST input tax `151x`/`152x`/`5910`, and bank `1012` vs. clearing `1013`) await formal CA approval under `CUT-OD-09`.
  3. No schema/UI control currently distinguishes a new post-`T0` expense (`Dr 5xxx`) from cash settlement of an opening accrued liability (`Dr 2012`/`2400`).
- **Safe Guard Implemented (Zero Unapproved CoA Invention):**
  - [`lib/admin-expense.ts`](file:///Dhatree/URMedApp/lib/admin-expense.ts): Before allocating `expenses` IDs or writing rows, `postAdminExpense` resolves `resolveVendorAccountingMode(db, vendorId, expenseDate)` when `vendorId !== null` or `resolvePlatformAccountingMode(db, expenseDate)` when `vendorId === null`:
    - When `gl_enabled = 0` (or `accounting_cutover_configs` is absent in isolated unit mocks): calls `assertNoLegacyDualPosting(accountingMode.mode, "legacy", "admin expense")` and preserves existing legacy `expenses` + `ledger_entries` + `audit_events` batch behavior unchanged.
    - When `gl_enabled = 1`: blocks pre-`T0` backdates (`409 pre_cutover_backdate_blocked`) and throws `GlDomainError(..., 409, "admin_expense_gl_blocked")` before ID allocation or DB writes, preventing unsupported legacy-only expense posting while GL is active.
  - [`app/api/admin/operations/route.ts`](file:///Dhatree/URMedApp/app/api/admin/operations/route.ts): Explicit `GlDomainError` catch returns `Response.json({ error: error.message, code: error.code }, { status: error.status })` (`409`) rather than `500`.
- **Tests Added:** [`tests/admin-expense-atomicity.test.mjs`](file:///Dhatree/URMedApp/tests/admin-expense-atomicity.test.mjs) and [`tests/stage2c2f-phase0-remediation.test.mjs`](file:///Dhatree/URMedApp/tests/stage2c2f-phase0-remediation.test.mjs) cover both `gl_enabled = 0` legacy preservation and `gl_enabled = 1` (`409 admin_expense_gl_blocked` + `409 pre_cutover_backdate_blocked`) per entity scope with zero leaked rows.
- **Remaining Risks / Pre-`T0` Blocker:** Admin expense creation on any scope with `gl_enabled = 1` remains intentionally blocked until CA approves `CUT-OD-09` CoA leaves, GST/TDS treatment, and opening accrual settlement handling.

---

## 7. Independent Final Verification

- `accounting_cutover_configs.gl_enabled = 0` preserved: `Select-String` across `app/` and `lib/` confirmed zero callers invoke `configureVendorGlCutover` or `configurePlatformGlCutover` outside [`lib/gl-cutover.ts`](file:///Dhatree/URMedApp/lib/gl-cutover.ts) and test fixtures, and no SQL migration enables GL (`0053` defaults `gl_enabled = 0`).
- Zero `opening_balances` rows, zero `opening_balance` journal entries, zero `T0` cutover dates, zero unapproved CoA accounts (`lib/gl-seed.ts` & `0051`–`0057` diff empty), and zero unresolved `gst_tax_ledger` schema changes exist.
- Migration [`0058_stage2c2f_phase0_reconciliation_guards.sql`](file:///Dhatree/URMedApp/drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql) (`idx: 58` in [`_journal.json`](file:///Dhatree/URMedApp/drizzle/meta/_journal.json)) passed both fresh (`0000`–`0058`) and populated upgrade (`0000`–`0057` -> `0058`) SQLite verification via Python `3.13.14` `sqlite3` (zero data loss; view and trigger verified). Migrations `0000`–`0057` remain unmodified.
- Full validation under **`Node.js v22.23.5` (`npm 10.9.9`)** passed cleanly after final edits: `npx tsc --noEmit` (exit `0`), `npm run lint` (exit `0`), `npm run build` (exit `0`), `npm run validate:artifact` (exit `0`), `npm run test:unit` (`365/365` passed, `0` failed, exit `0`), and `npm run test:integration:built` (`31/31` passed, exit `0`).
- Git tree remains uncommitted (`git log -n 2 --oneline`: `17ff958 Add files via upload`, `b6fc394 Add files via upload`; zero commits or pushes executed).
