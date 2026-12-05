# URMedApp — Stage 2C.2F Cutover Architecture & Controls Design

**Stage:** Stage 2C.2F — Opening Balances & Accounting Cutover  
**Last Updated:** 2026-11-30 IST (Corrected Record)  
**Governance Baseline:**
- **`CUT-OD-01` (`T0` Date):** Remains **`OPEN`** (exact `T0` unapproved; cutover gates cannot execute until Owner + CA approve exact `T0`).
- **`CUT-OD-02`..`04`, `06`..`07`, `10`..`11`:** Owner-Selected (**Option A**), with formal CA sign-offs pending.
- **`CUT-OD-05`:** Owner accepted portal-reconciled opening GST balances with separation of eligible, provisional, and blocked ITC; **`TECH-DEP-04` technical implementation (`gst_tax_ledger` migration vs. GL-only) is NOT approved and remains pending CA sign-off**.
- **`CUT-OD-08` (Corrected):** Do **not** force `3020 = 0`; Opening Equity represents the **supported residual** after verified assets and liabilities with CA approval, a balanced Opening Trial Balance (`Dr == Cr`), investigation of unexplained differences, and zero artificial balancing entries.
- **`CUT-OD-09` (Clarified):** Owner approved CA-reviewed CoA additions approach only; proposed CoA codes remain unapproved until CA approves codes, names/hierarchy, classification, normal balance, financial statement mapping, and entity scope.
- **`CUT-OD-12` (Corrected):** Phased reporting — **Phase 1** (Trial Balance, Balance Sheet, General Ledger, Subledger Reconciliation) is mandatory before GL activation; **Phase 2** (P&L, GST Summary, Inventory Valuation, AR/AP, Cash Flow, FY closing & retained-earnings process) moves to **Stage 2D**.
- **Binding Earlier-Stage Decisions:** `OD-01`..`OD-06`, `COD-OD-01`..`COD-OD-09`, and `RZP-OD-01`..`RZP-OD-06` remain fully preserved.

---

## 1. Core Cutover Rules & Non-Negotiable Invariants

1. **Zero Historical Backfill (`OD-04`):** Historical transactions prior to `T0` remain untouched in operational tables and legacy `ledger_entries`. Stage 2C.2F strictly prohibits backfilling pre-`T0` transactions into GL journals.
2. **GL Disabled Until All Cutover Gates Pass:** `accounting_cutover_configs.gl_enabled` remains **`0`** across `platform` and all `vendors` until CA CoA & `TECH-DEP-04` approvals, technical fixes (`TECH-DEP-02`..`06`), `T0` selection (`CUT-OD-01`), CA-approved opening schedules, balanced Opening Trial Balance, and Phase 1 Financial Statements are verified.
3. **Simultaneous Dual-Entity Cutover (`CUT-OD-02` Option A):** `platform` (Company) and all active `vendors` (Pharmacies) share the same approved `T0` so Stage 2C.2D `urmed` COD (`2200`) and Stage 2C.2E Razorpay capture/refund (`2200`) dual-scope postings stay consistent.
4. **Supported Residual Opening Equity (`CUT-OD-08` Corrected):**
   - Do **not** enforce `SUM(3020) = 0` (`3020 === 0`) as a GL activation condition.
   - Opening equity (`3010`, `3030`, `3090`, and `3020` where applicable) equals the **supported residual after verified assets and liabilities**, backed by supporting schedules and CA approval.
   - The Opening Trial Balance **must balance** (`SUM(Debit) === SUM(Credit)`), unexplained differences must be investigated, and **artificial balancing entries are strictly prohibited**.
5. **Hard Date Partition (`CUT-OD-01` / `CUT-OD-10`):** Events `< T0` are blocked from `system_posting` (`409 pre_cutover_backdate_blocked`) after activation; events `>= T0` post strictly to GL (`assertNoLegacyDualPosting`) with zero writes to `ledger_entries`.

---

## 2. Entity Scope & Synchronization Design (`TECH-DEP-02`, `TECH-DEP-05`)

1. **Extend [`lib/gl-cutover.ts`](file:///D:/Dhatree/URMedApp/lib/gl-cutover.ts) for Platform Cutover:**
   - Implement `getPlatformCutoverConfig(db)`, `resolvePlatformAccountingMode(db, transactionDate?)`, and `configurePlatformGlCutover(...)` backed by the `entity_scope = 'platform'` singleton row in [`accounting_cutover_configs`](file:///Dhatree/URMedApp/drizzle/0053_stage2c2b_procurement_gst_gl.sql).
2. **Gate Stage 2C.2D Platform Verification Against `platform.gl_enabled` (`TECH-DEP-02`):**
   - Update [`verifyCodRemittanceBatch`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L1062-L1077) and [`resolveCodDiscrepancy`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L1503) to enforce `resolvePlatformAccountingMode(db, verificationDate)` instead of posting GL rows unconditionally while `gl_enabled = 0`.
3. **Upgrade [`lib/admin-expense.ts`](file:///D:/Dhatree/URMedApp/lib/admin-expense.ts) for GL Cutover & Accrual Settlement (`TECH-DEP-05`):**
   - Route `>= T0` expenses through `journal_entries` (using existing `5210`–`5250` or CA-approved CoA accounts under `CUT-OD-09`), block `ledger_entries` writes `>= T0`, and allow explicit settlement of Opening Accrued Expenses/TDS (`Dr 2012/2400 / Cr 1012`) without double-expensing.
4. **Gate CoA Extensions Strictly on Formal CA Sign-Off (`CUT-OD-09`):**
   - No Fixed Asset, Accumulated Depreciation, Security Deposit, Borrowings, or additional expense accounts may be seeded or migrated until the CA formally approves **account codes, names & hierarchy, classification, normal balance, financial statement mapping, and entity scope**.

---

## 3. Opening Balance Representation & Technical Contradiction Resolutions

All 14 inventory categories ([`STAGE-2C.2F-OPENING-BALANCE-INVENTORY.md`](file:///D:/Dhatree/URMedApp/docs/audit/STAGE-2C.2F-OPENING-BALANCE-INVENTORY.md)) stage in `opening_balances` (`status = 'draft'`) with uploaded supporting documents (`purpose = 'opening_balance_schedule'`, `TECH-DEP-06`), reconcile against subledgers, and post into one balanced `journal_entries` (`entry_type = 'opening_balance'`) per entity:

1. **Cash & Bank (`1011`, `1012`, `1013`):** Loaded from signed physical cash count sheets and BRS-reconciled bank statements (`T0 - 1` close). Legacy `ledger_entries` balances are not copied blindly.
2. **Inventory Valuation (`1310`, `1320`, `1390`, `CUT-OD-04` Option A):** Paid-First physical stock valuation (`OD-01`: `purchase_price_paise * MAX(quantity - free_quantity, 0)`) split into `1310` (`available`) and `1320` (quarantined), plus CA-certified `Cr 1390` impairment allowance for non-recoverable expired/damaged stock pending disposal.
3. **Subledger Control Accounts (`1210`, `2011`/`1220`, `1120`):**
   - `1210` (`party_type = 'customer'`): Reconciled to [`lib/customer-credit-collections.ts`](file:///D:/Dhatree/URMedApp/lib/customer-credit-collections.ts).
   - `2011` (`party_type = 'supplier'`) & `1220`: Reconciled to received unpaid goods (`purchase_receipts <= T0 - 1` less `supplier_returns` less `supplier_payments`); update [`lib/supplier-payments.ts`](file:///D:/Dhatree/URMedApp/lib/supplier-payments.ts) (`TECH-DEP-06`) for partial-receipt POs at `T0 - 1`.
   - `1120` (`party_type = 'rider'`): Reconciled to open pre-`T0` `urmed` COD collections, pending remittances, and open shortages per rider; align `v_cod_rider_custody_summary` (`0056` line `716`, `TECH-DEP-03`) for pre-`T0` open rider custody.
4. **Customer Advances (`2110`) & Refunds (`2120`):** Derived from pre-`T0` paid undelivered online orders (`2110`) and unpaid completed returns / pending `payment_refunds` (`2120`).
5. **Unsettled Razorpay (`1110`) & Inter-Entity `2200` (`CUT-OD-03`, `CUT-OD-06`):**
   - `1110` matches Razorpay Unsettled Report at `T0 - 1`. Update [`lib/razorpay-settlement.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts) (`TECH-DEP-03`) so `>= T0` verified bank payouts clear Opening `1110` via Platform GL even when settled items include pre-`T0` captures/refunds.
   - Consolidated `2200` obeys **`Platform 2200 + SUM(All Vendors 2200) === 0`**.
6. **GST Carried Forward (`CUT-OD-05` Policy Accepted; `TECH-DEP-04` Unapproved):**
   - Opening GST balances come from portal reconciliations and CA schedules separating **eligible ITC (`1511–1513`)**, **provisional ITC (`1521–1523`)**, and **blocked ITC** (`Section 17(5)` / non-claimable — excluded from claimable ITC assets and documented in working schedules / CA-approved accounts), plus Electronic Cash Ledger (`1590`) and Output GST (`2310–2330`/`2390`).
   - **Pending Technical Decision (`TECH-DEP-04`):** `gst_tax_ledger` migration is **NOT approved**. CA must approve whether opening GST resides solely in GL `journal_entry_lines` (`151x`/`152x`/`1590`/`231x`/`2390`) OR via a future CA-approved `gst_tax_ledger` schema update.
7. **Fixed Assets, Accruals, Loans & Supported Residual Opening Equity (`CUT-OD-07`, `CUT-OD-08`, `CUT-OD-09`):**
   - CA-approved FAR/WDV (on CA-approved asset/depreciation CoA accounts), accruals (`2012`), statutory payables (`2400`), loans (on CA-approved liability CoA account), and supporting schedules for Opening Equity (`3010`/`3030`/`3090`/`3020` residual) combine into a **balanced Opening Trial Balance (`SUM(Debit) === SUM(Credit)`)** with **zero artificial balancing entries**.

---

## 4. In-Flight Transactions Spanning `T0` (Boundary Matrix)

| Boundary Scenario (`< T0` -> `>= T0`) | Opening Balance State (`T0 - 1`) | Post-`T0` Event Routing (`>= T0`) | Required Remediation / Verification |
| :--- | :--- | :--- | :--- |
| **Online Paid `< T0`, Delivered `>= T0`** | Vendor `Cr 2110`; Platform `Dr 1110` (if unsettled) + `2200` aligned | `Dr 2110 / Cr 4110, 23xx, 4310` & `Dr 5011 / Cr 1310` | Works cleanly once Opening `2110`, `1310`, and `2200` match open paid orders. |
| **Razorpay Captured `< T0`, Settled `>= T0`** | Platform `Dr 1110` (Opening unsettled pool) | Platform `Dr 1012, 5310, 152x / Cr 1110` (`CUT-OD-03`) | **Fix `TECH-DEP-03`:** Remove `mixed_accounting_modes_in_settlement` block for post-cutover settlements when Platform GL is active. |
| **`urmed` COD Delivered `< T0`, Remitted `>= T0`** | Platform `Dr 1120 (party=rider)` | Platform `Dr 1012/1011 / Cr 1120 (party=rider)` | **Fix `TECH-DEP-02` & `TECH-DEP-03`:** Gate verification on Platform `gl_enabled = 1` & reconcile open pre-`T0` rider custody in `v_cod_rider_custody_summary`. |
| **Delivered `< T0`, Returned `>= T0`** | Pre-`T0` revenue in prior period equity residual | Normal post-`T0` return (`4190`/`4210`/`4220`, `23xx`, `1310`/`1320`, `2120`) | Supported cleanly by Stage 2C.2C/2D return logic. |
| **Credit Sale `< T0`, Collected `>= T0`** | Vendor `Dr 1210 (party=customer)` | `Dr 1011/1012 / Cr 1210 (party=customer)` | Supported cleanly by `recordCustomerCreditCollection`. |
| **PO Received `< T0`, Paid `>= T0`** | Vendor `Cr 2011 (party=supplier)` (`purchase_receipts` unpaid) | `Dr 2011 (party=supplier) / Cr 1012/1011` | **Fix `TECH-DEP-06`:** Align `supplier-payments.ts` PO-vs-receipt cap cleanly. |
| **Accrued Expense `< T0`, Paid `>= T0`** | `Cr 2012` / `Cr 2400` | `Dr 2012/2400 / Cr 1012` (settlement, NOT `5xxx` expense) | **Fix `TECH-DEP-05`:** Upgrade `lib/admin-expense.ts` for GL routing + accrual settlement mode. |

---

## 5. Activation Gates & Phased Financial Reporting (`CUT-OD-11`, `CUT-OD-12`)

### 5.1 Mandatory Cutover Gates Before `gl_enabled = 1`
1. **CA & Governance Gate:** `CUT-OD-01` exact `T0` approved; formal CA approvals obtained for `CUT-OD-09` (all 6 CoA attributes), `CUT-OD-05`/`TECH-DEP-04` (GST technical design), `CUT-OD-07` (FAR/WDV), `CUT-OD-08` (supporting equity schedules & residual approval), and all 14 uploaded schedules (`opening_balance_schedule`).
2. **Operational Freeze Gate (`CUT-OD-10`):** `T0 - 1` EOD stocktake adjustments, physical cash counts, and pre-`T0` operational cleanup finalized with zero `draft` GL journals remaining.
3. **Subledger Tie-Out & Consolidation Gate:** Exact tie-out of `1310/1320`, `1210`, `2011`, `1120`, `1110`, `2110`, `2120`, and **`Platform 2200 + SUM(Vendors 2200) === 0`**.
4. **Balanced Opening TB & Equity Gate (`CUT-OD-08` Corrected):** Opening `opening_balance` JE posted (`opening_balances` locked immutable by `0052` triggers) with **`SUM(Debit) === SUM(Credit)`**, all unexplained differences investigated, zero artificial balancing entries, and CA-approved supporting schedules for opening equity (`3020` NOT forced to `0`).
5. **Phase 1 Financial Statements Verification (`CUT-OD-12` Corrected):** Verify **Trial Balance**, **Balance Sheet (`Assets == Liabilities + Equity`)**, **General Ledger**, and **Subledger Reconciliation** before activating `gl_enabled = 1`.
6. **Dual Approval & Irreversible Lock (`0053`):** Active Admin + Owner/CA sign-off flips `accounting_cutover_configs.gl_enabled` `0 -> 1` on `platform` and all active `vendors`, engaging `accounting_cutover_configs_lock_guard`.

### 5.2 Phase 2 Financial Reporting Scope — Stage 2D (NOT Mandatory for Initial GL Activation)
Deferred to **Stage 2D** under `CUT-OD-12`:
- Profit & Loss
- GST Summary
- Inventory Valuation report
- Receivables and Payables aging/summary reports
- Cash Flow Statement
- Financial-year closing and retained-earnings process (`period_close` -> `3030`)
