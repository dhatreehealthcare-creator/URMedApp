# URMedApp — Stage 2C.2F Phase 0 Independent Technical & Accounting-Control Audit

**Audit Date:** 2026-11-30 IST  
**Audit Type:** Independent Read-Only Code, Schema, Migration, Control & Validation Audit  
**Final Verdict:** **APPROVED WITH NON-BLOCKING FINDINGS**

---

## 1. Executive Summary & Final Verdict

An independent, read-only review of the actual implementation, migrations, security boundaries, and Node.js `v22.23.5` test/build evidence confirms that **Stage 2C.2F Phase 0 Technical Remediation** achieves its required technical safety controls:

- Platform operational GL posting is gated by [`assertPlatformGlActive`](file:///D:/Dhatree/URMedApp/lib/gl-cutover.ts#L152-L165) (`HTTP 409 platform_gl_disabled` when `platform.gl_enabled = 0`), with `gl_enabled = 0` preserved for platform and all vendors.
- Razorpay mixed pre-`T0` / post-`T0` settlement ingestion and bank verification clear `1110` cleanly when active without creating duplicate revenue (`4110`), advance (`2110`), or vendor clearing (`2200`) entries.
- Migration [`0058_stage2c2f_phase0_reconciliation_guards.sql`](file:///D:/Dhatree/URMedApp/drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql) (`idx: 58` in [`_journal.json`](file:///D:/Dhatree/URMedApp/drizzle/meta/_journal.json)) reconciles `1120` opening custody balances in `v_cod_rider_custody_summary` and enforces received-receipt supplier payable caps alongside [`lib/supplier-payments.ts`](file:///D:/Dhatree/URMedApp/lib/supplier-payments.ts).
- `"opening_balance_schedule"` document uploads and downloads are strictly locked to active `admin` accounts.
- [`postAdminExpense`](file:///D:/Dhatree/URMedApp/lib/admin-expense.ts) fails closed atomically (`409 admin_expense_gl_blocked` / `pre_cutover_backdate_blocked`) when GL is enabled for the target scope while preserving legacy `ledger_entries` behavior when `gl_enabled = 0`.
- Post-edit validation under `Node.js v22.23.5` (`npm 10.9.9`) passed `npx tsc --noEmit` (`0`), `npm run lint` (`0`), `npm run build` (`0`), `npm run validate:artifact` (`0`), `npm run test:unit` (`365/365`), and `npm run test:integration:built` (`31/31`).

**Findings Summary (see [`STAGE-2C.2F-PHASE-0-INDEPENDENT-FINDINGS.md`](file:///D:/Dhatree/URMedApp/docs/audit/STAGE-2C.2F-PHASE-0-INDEPENDENT-FINDINGS.md)):**
- **Critical / High:** `0`
- **Medium:** `2` (`P0-AUD-01`, `P0-AUD-02`)
- **Low:** `2` (`P0-AUD-03`, `P0-AUD-04`)
- **Informational:** `1` (`P0-AUD-05`)

**Final Verdict:** **APPROVED WITH NON-BLOCKING FINDINGS**

---

## 2. Scope-by-Scope Direct Verification Matrix

### 2.1 Platform GL Activation Gates & Posting Paths
- **Verified Callers:**
  - [`prepareCodUrmedDeliveryGlStatements`](file:///D:/Dhatree/URMedApp/lib/cod-gl.ts#L162), [`prepareCodVerificationGlStatements`](file:///D:/Dhatree/URMedApp/lib/cod-gl.ts#L370), and [`prepareCodDiscrepancyResolutionGlStatements`](file:///D:/Dhatree/URMedApp/lib/cod-gl.ts#L445) all enforce `assertPlatformGlActive`.
  - [`prepareOnlinePaymentCaptureGlStatements`](file:///D:/Dhatree/URMedApp/lib/sales-gl.ts#L367) and [`prepareOnlineProviderRefundGlStatements`](file:///D:/Dhatree/URMedApp/lib/sales-gl.ts#L835) enforce `assertPlatformGlActive`.
  - [`prepareRazorpaySettlementGlStatements`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement-gl.ts#L69) and [`prepareRazorpayExceptionAdjustmentGlStatements`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement-gl.ts#L225) enforce `assertPlatformGlActive`.
  - [`verifyAndPostRazorpaySettlement`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts#L1831) (`accountingMode === "gl"`) and [`resolveRazorpaySettlementException`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts#L1656) (`adjusted_to_5990`/`4330`) enforce `assertPlatformGlActive`.
- **Exception / Mutation Check (`P0-AUD-01`, `P0-AUD-04`, `P0-AUD-05`):**
  - `captureOnlineOrderPayment`, `reconcileProviderRefund`, `verifyAndPostRazorpaySettlement`, and `resolveRazorpaySettlementException` invoke `assertPlatformGlActive` before mutating business tables.
  - However, [`app/api/orders/[id]/tracking/route.ts`](file:///D:/Dhatree/URMedApp/app/api/orders/%5Bid%5D/tracking/route.ts#L173-L297) updates `delivery_agents.updated_at` and allocates `cod_collections` sequence IDs before `prepareCodUrmedDeliveryGlStatements` runs `assertPlatformGlActive` (**`P0-AUD-01`**).

### 2.2 COD Remittance & Discrepancy Resolution Controls
- [`verifyCodRemittanceBatch`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L935-L1260): Enforces integer validation, non-future date >= `submittedDate`, non-self verification (`403`), replay idempotency (`replayed: true`) with `409 cod_remittance_already_finalized` on mismatch, excess check (`409 cod_excess_verification_blocked`), bank ref / `cod_deposit_proof` checks, allocation sum check, `assertPlatformGlActive`, `assertPlatformPeriodOpen`, and atomic `db.batch(...)`. Note excess audit log writes prior to `assertPlatformGlActive` (**`P0-AUD-04`**).
- [`rejectCodRemittanceBatch`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L1265-L1399): Replays idempotently, rejects non-self, releases `cod_collections` back to `collected_by_rider` with zero GL writes.
- [`resolveCodDiscrepancy`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L1406-L1640): Checks replay idempotency first, then immediately enforces `await assertPlatformGlActive(input.db, resolutionDate)` (`line 1484`) before querying `cod_discrepancies`, preventing any discrepancy mutation when platform GL is disabled.

### 2.3 Razorpay Mixed Pre-`T0` / Post-`T0` Settlement Handling
- [`resolveSettlementBatchAccountingMode`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts#L275-L311): Keeps legacy settlements `"legacy"` when `platform.gl_enabled = 0` or `settlementDate < cutoverDate` (rejecting `"gl"` captures with `409 platform_gl_disabled` or `pre_cutover_backdate_blocked`). When `platform.gl_enabled = 1` and `settlementDate >= cutoverDate`, routes the settlement batch to `"gl"`.
- Verified [`prepareRazorpaySettlementGlStatements`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement-gl.ts#L35-L204) only debits `1012` / `5310` / `152x` and credits `1110` (no duplicate `4110`, `2110`, or `2200` postings), and [`resolveRazorpaySettlementException`](file:///Dhatree/URMedApp/lib/razorpay-settlement.ts#L1596-L1622) allows `matched_manually` to link pre-`T0` `"legacy"` captures/refunds into a post-`T0` `"gl"` batch while rejecting post-`T0` `"gl"` items into `"legacy"` batches.

### 2.4 COD Opening Custody Reconciliation & Migration `0058`
- [`drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql`](file:///D:/Dhatree/URMedApp/drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql#L7-L64) adds `opening_balance_1120_paise` and `settled_legacy_collection_paise` to `v_cod_rider_custody_summary`, and [`getAdminCodCustodyOverview`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L795-L802) reconciles `gl1120BalancePaise === unremittedCashPaise + pendingVerificationPaise + openShortagePaise + openingBalance1120Paise - settledLegacyCollectionPaise`.
- Direct SQL verification surfaced **`P0-AUD-02`**: `opening_balance_1120_paise` includes `je.status IN ('posted', 'reversed')` with `je.entry_type = 'opening_balance'`, which leaves a reversed opening balance journal's debit inside `opening_balance_1120_paise` while `gl_1120_custody_balance_paise` nets it to `0` via its `'reversal'` counterpart.

### 2.5 Supplier Payment Limits
- [`receivedPurchaseLiabilitySql`](file:///D:/Dhatree/URMedApp/lib/supplier-payments.ts#L27-L50) and [`supplier_payments_insert_guard`](file:///Dhatree/URMedApp/drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql#L68-L119) enforce `MIN(po.total_paise, SUM(purchase_receipts liability)) - returned - paid`, blocking overpayments against unreceived PO quantities in both service logic (`listSupplierPayments`, `recordSupplierPayment`) and D1/SQLite trigger enforcement.
- Direct migration history inspection surfaced **`P0-AUD-03`**: historical `0039`–`0049` received POs whose `purchase_receipts` rows were never backfilled with `total_paise` / `line_total_paise` evaluate to `0` under `EXISTS (SELECT 1 FROM purchase_receipts ...)`.

### 2.6 Opening-Balance Document Upload & Access Controls
- [`app/api/documents/route.ts`](file:///D:/Dhatree/URMedApp/app/api/documents/route.ts#L9-L131): Restricts `"opening_balance_schedule"` to `proofExtensions` (`jpg/jpeg/png/pdf` with MIME + magic-byte checks), requires `profile.role === "admin"` (verified active by [`requireLocalProfile`](file:///D:/Dhatree/URMedApp/lib/auth-server.ts#L146-L163)), and validates optional `vendorId` before reading file bytes.
- [`lib/document-access.ts`](file:///D:/Dhatree/URMedApp/lib/document-access.ts#L92-L124) and [`app/api/documents/[id]/route.ts`](file:///D:/Dhatree/URMedApp/app/api/documents/%5Bid%5D/route.ts#L24-L43): Allow only active `admin` downloads (non-admins receive `false` -> `404`), log `"document.downloaded"` audit events, and serve with `private, no-store`, `nosniff`, and `default-src 'none'; sandbox`. `Select-String` across `app/` and `lib/` confirmed no secondary route exposes `opening_balance_schedule` rows.

### 2.7 Admin Expense Fail-Closed Behaviour
- [`postAdminExpense`](file:///Dhatree/URMedApp/lib/admin-expense.ts#L37-L88): Resolves scope accounting mode before sequence allocation (`resolveVendorAccountingMode` when `vendorId !== null`, `resolvePlatformAccountingMode` when `vendorId === null`), preserves legacy `expenses` + `ledger_entries` + `audit_events` batching when `gl_enabled = 0`, and throws `GlDomainError(..., 409, "admin_expense_gl_blocked")` (or `"pre_cutover_backdate_blocked"`) cleanly when GL is active, mapped to HTTP `409` `{ error, code }` in [`app/api/admin/operations/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/operations/route.ts#L141).

### 2.8 Migration Journal Consistency & Upgrade Safety
- [`drizzle/meta/_journal.json`](file:///D:/Dhatree/URMedApp/drizzle/meta/_journal.json): Contains `59` sequential entries (`idx` `0`–`58`), ending with `"0058_stage2c2f_phase0_reconciliation_guards"`.
- `git diff` confirms `0000`–`0057` are untouched.
- Both Python `3.13.14` `sqlite3` fresh (`0000`–`0058`) and populated upgrade (`0000`–`0057` -> `0058`) checks and `npm run test:integration:built` repeatable D1 migration execution succeeded cleanly.

### 2.9 Regression Tests & Latest Validation Evidence
- Latest validation under `Node.js v22.23.5` (`npm 10.9.9`) after final edits: `npx tsc --noEmit` (`0`), `npm run lint` (`0`), `npm run build` (`0`), `npm run validate:artifact` (`0`), `npm run test:unit` (`365/365` passed), and `npm run test:integration:built` (`31/31` passed).

---

## 3. PostgreSQL Migration Readiness Audit — Blocker Determination

- **PostgreSQL Migration Readiness Audit Blocked?**: **NO.** No Phase 0 finding blocks initiating the **PostgreSQL Migration Readiness Audit** (which is an assessment/planning audit of schema, SQL dialect, triggers, sequences, and D1-to-PostgreSQL patterns).
- **Mandatory Pre-Conditions Before Phase 1 / `T0` / Cutover Execution:**
  1. Remediate **`P0-AUD-01`** (`app/api/orders/[id]/tracking/route.ts` geolocation/sequence mutation order) before any vendor GL activation ahead of platform GL.
  2. Remediate **`P0-AUD-02`** (`v_cod_rider_custody_summary.opening_balance_1120_paise` reversed-JE handling) before staging/posting any `opening_balance` `1120` journals in Stage 2C.2F Phase 1 (and incorporate the corrected view definition into any PostgreSQL migration DDL).
  3. Address **`P0-AUD-03`** if historical pre-`0050` unpaid POs with `0`-total `purchase_receipts` rows exist in production data prior to cutover.
  4. Resolve CA-approved CoA/expense mappings (`CUT-OD-09`) before enabling GL (`postAdminExpense` remains intentionally blocked under `gl_enabled = 1`).
