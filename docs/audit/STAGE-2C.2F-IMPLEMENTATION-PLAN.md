# URMedApp — Stage 2C.2F Implementation Plan & Tracker

**Stage:** Stage 2C.2F — Opening Balances & Accounting Cutover  
**Last Updated:** 2026-11-30 IST (Corrected Record)  
**Current Execution State:** **PLANNING LOCKED — DO NOT WRITE CODE, MIGRATIONS, OR OPENING JOURNALS YET**  
**Non-Negotiable Rules:**
- Keep `accounting_cutover_configs.gl_enabled = 0` until **every** cutover gate, CA approval, and Phase 1 report passes.
- Zero historical transaction backfill (`OD-04` preserved).
- Preserve all approved earlier-stage rules (`OD-01`..`06`, `COD-OD-01`..`09`, `RZP-OD-01`..`06`).
- Do **not** enforce `SUM(3020) = 0` (`CUT-OD-08`), do **not** run CoA migrations before CA approval (`CUT-OD-09`), do **not** assume `gst_tax_ledger` migration (`CUT-OD-05`), and keep Phase 2 reports in **Stage 2D** (`CUT-OD-12`).

---

## 1. Consolidated Stage 2C.2F Tracker

| Phase / Workstream | Owner Status | CA / Technical Prerequisite | Stage 2C.2F Status |
| :--- | :---: | :--- | :---: |
| **Phase 0A — Owner Policy Review (`CUT-OD-02`..`12`)** | **Completed & Corrected** | `02`–`04`, `06`–`07`, `10`–`11` Option A; `08` rejected `3020=0`; `09` approach-only; `05` policy accepted / tech open; `12` phased reporting | **Complete** |
| **Phase 0B — Exact Cutover Date (`CUT-OD-01`)** | **`OPEN`** | Needs exact `T0` date from Owner + CA | **BLOCKED (Go-Live Blocker)** |
| **Phase 0C — Formal CA Technical Sign-Off (`CUT-OD-09`, `CUT-OD-05`/`TECH-DEP-04`)** | **Pending CA** | CA approval of CoA codes/names/hierarchy/classification/normal balance/FS mapping/scope (`CUT-OD-09`) + `TECH-DEP-04` GST choice (no migration approved yet) | **BLOCKED (Blocks CoA/Schema Migration `0058+`)** |
| **Phase 0D — External Opening Schedules (#1–#14)** | Pending Collection | BRS, Cash Count, FAR/WDV, Accruals/TDS, GST Portal Ledgers (eligible/provisional/blocked split), `2200` recon, Supporting Equity Residual Schedules (`CUT-OD-08`) | **BLOCKED (Go-Live Blocker)** |
| **Phase 1 — Schema & CA-Approved CoA Migration (`0058+`)** | Pending Phase 0C | Only after formal CA sign-off on `CUT-OD-09` (all 6 specs) and `TECH-DEP-04` (`CUT-OD-05`) | **Blocked by Phase 0C** |
| **Phase 2 — Platform Cutover Gate & Transition Fixes** | Pending Authorization | Resolves `TECH-DEP-02`, `TECH-DEP-03`, `TECH-DEP-05`, `TECH-DEP-06` (`gl_enabled` stays `0`) | **Pending Authorization** |
| **Phase 3 — Opening Balances & Activation Engine** | Pending Authorization | Staging CRUD, subledger tie-out, `SUM(2200) == 0`, balanced TB (`Dr == Cr`, supported residual equity per `CUT-OD-08`), dual approval & lock | **Pending Authorization** |
| **Phase 4 — Phase 1 Financial Statements (`CUT-OD-12`)** | Pending Authorization | **Mandatory in 2C.2F before GL activation:** Trial Balance, Balance Sheet, General Ledger, Subledger Reconciliation *(Phase 2 reports deferred to Stage 2D)* | **Pending Authorization** |
| **Phase 5 — APIs, Document Purpose & Admin/Vendor UI** | Pending Authorization | Cutover/Opening/Phase 1 Report routes + UI workbench (`opening_balance_schedule` upload) | **Pending Authorization** |
| **Phase 6 — Verification, Dry Run & Independent Audit** | Mandatory Gate | Automated tests (`tsc`, `lint`, build, unit, Worker D1), cloned dry run at `T0 - 1`, Audit `APPROVE` | **Pending Authorization** |
| **Stage 2D *(Future Stage)* — Phase 2 Financial Reporting & Close** | **Owner-Selected (Deferred)** | P&L, GST Summary, Inventory Valuation, AR/AP reports, Cash Flow, FY-end closing & retained-earnings process (`3030`) | **Deferred to Stage 2D** |

---

## 2. Recommended Stage 2C.2F Implementation Sequence

### Step 0 — Resolve Code-Blocking & Go-Live CA/Owner Gates
1. **CA Schema & CoA Approvals (Mandatory Before Any Migration `0058+`):**
   - Obtain formal CA approval under **`CUT-OD-09`** for **account codes, names and hierarchy, classification, normal balance, financial statement mapping, and entity scope** for every new account.
   - Obtain formal CA decision on **`TECH-DEP-04` (`CUT-OD-05`)** confirming whether opening GST carryforward (separating eligible, provisional, and blocked ITC + cash ledger + output GST) uses GL `journal_entry_lines`-only or an explicitly CA-approved `gst_tax_ledger` schema update.
2. **Exact Cutover Date (`CUT-OD-01`):** Obtain joint Owner + CA selection of exact calendar `T0`.

### Step 1 — Migration `0058+` (`gl_enabled = 0` Default Preserved)
- Only after Step 0 CA approvals: add CA-approved CoA extensions ([`lib/chart-of-accounts.ts`](file:///D:/Dhatree/URMedApp/lib/chart-of-accounts.ts) + SQL), implement CA-approved `TECH-DEP-04` choice, and add any opening attestation batch metadata referencing `stored_documents` (`opening_balance_schedule`).
- Update [`drizzle/meta/_journal.json`](file:///D:/Dhatree/URMedApp/drizzle/meta/_journal.json) and [`db/schema.ts`](file:///D:/Dhatree/URMedApp/db/schema.ts), keeping `accounting_cutover_configs.gl_enabled = 0`.

### Step 2 — Platform Cutover Synchronization & Transition Fixes (`TECH-DEP-02`, `03`, `05`, `06`)
1. **`lib/gl-cutover.ts` (`TECH-DEP-02`):** Add `getPlatformCutoverConfig`, `resolvePlatformAccountingMode`, and `configurePlatformGlCutover`.
2. **`lib/cod-custody.ts` (`TECH-DEP-02` & `03`):** Gate `verifyCodRemittanceBatch` and `resolveCodDiscrepancy` on `resolvePlatformAccountingMode(db, entryDate)` so Platform GL cannot post while `gl_enabled = 0`; reconcile `v_cod_rider_custody_summary` pre-`T0` unremitted collections vs Opening `1120`.
3. **`lib/razorpay-settlement.ts` (`CUT-OD-03` / `TECH-DEP-03`):** Allow `>= T0` verified settlements to clear Opening `1110` via Platform GL even when batches include pre-`T0` captures/refunds (resolving `mixed_accounting_modes_in_settlement`).
4. **`lib/admin-expense.ts` (`TECH-DEP-05`):** Route `>= T0` expenses through GL (`5210`–`5250` or CA-approved CoA leaves, zero `ledger_entries`) and support settling Opening `2012`/`2400` accruals without double-expensing.
5. **`lib/supplier-payments.ts` & Documents (`TECH-DEP-06`):** Reconcile PO-vs-receipt AP cap for partial pre-`T0` POs; register `'opening_balance_schedule'` in [`app/api/documents/route.ts`](file:///D:/Dhatree/URMedApp/app/api/documents/route.ts) and [`lib/document-access.ts`](file:///D:/Dhatree/URMedApp/lib/document-access.ts).

### Step 3 — Opening Balance Staging, Tie-Out & Activation (`lib/opening-balances.ts`)
- Draft line CRUD & CSV/JSON importer into `opening_balances` (`status = 'draft'`), validating single-sided amounts and mandatory control parties (`1210`, `2011`, `1120`).
- Automated live subledger tie-out comparing staged rows vs `pharmacy_inventory` (`OD-01` Paid-First), `customer_credit_collections`, received unpaid `purchase_receipts`, `v_cod_rider_custody_summary`, unsettled Razorpay `1110`, `2110`, `2120`, and **`SUM(2200) === 0`**.
- Opening JE poster (`draft -> posted` immutable trigger lock) enforcing:
  - Balanced Opening Trial Balance (`SUM(Debit) === SUM(Credit)`).
  - CA-approved supporting schedules & `opening_balance_schedule` proof attached (`CUT-OD-08`, `CUT-OD-11`).
  - **No** `SUM(3020) = 0` check and **no** artificial balancing plugs (`CUT-OD-08` corrected).
- Synchronized cutover activation (`activateGlCutover` enabling `platform` + active `vendors` on `T0` per `CUT-OD-02`, triggering `cutover_config_locked` in `0053`) blocked until all gates and Phase 1 reports succeed.

### Step 4 — Phase 1 Financial Statements (`lib/gl-reports.ts`, `CUT-OD-12`)
Build **Phase 1** read-only statements required prior to `gl_enabled = 1`:
1. **Trial Balance** (Opening / Period / Closing, entity & consolidated `2200` elimination check).
2. **Balance Sheet** (`Assets == Liabilities + Equity`).
3. **General Ledger** (account-level ledger & journal drilldown).
4. **Subledger Reconciliation** (`1110`, `1120`, `1210`, `1310/1320`, `2011`, `2110`, `2120`, `2200`).

*(Phase 2 reports — Profit & Loss, GST Summary, Inventory Valuation, Receivables & Payables reports, Cash Flow, and FY-end closing/retained-earnings automation — are deferred to **Stage 2D** and do not gate initial GL activation.)*

### Step 5 — Admin & Vendor Endpoints + Operations UI
- Admin endpoints (`/api/admin/gl/cutover`, `/api/admin/gl/opening-balances*`, `/api/admin/gl/reports/*`) and scoped Vendor endpoints (`/api/vendor/gl/opening-balances`, `/api/vendor/gl/reports/*`) guarded by `requireAdminProfile` / `requireVendorPermission` + `private, no-store`.
- Cutover Readiness, Opening Balance Workbench & Phase 1 Financial Statements UI integrated into [`app/requirements-portal.tsx`](file:///D:/Dhatree/URMedApp/app/requirements-portal.tsx).

### Step 6 — Verification, Cutover Dry Run & Independent Audit
- Automated unit + Worker D1 tests covering balanced TB (`Dr == Cr`), non-enforcement of `3020 == 0`, trigger immutability, `< T0` backdate rejection, zero legacy dual posting, pre-`T0` -> post-`T0` settlements, and Phase 1 report tie-outs.
- Cloned D1 dry run at `T0 - 1` + Independent Read-Only Audit `APPROVE` before production `gl_enabled = 1` activation at `T0`.
