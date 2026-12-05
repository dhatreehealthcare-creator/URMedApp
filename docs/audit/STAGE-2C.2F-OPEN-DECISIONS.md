# URMedApp — Stage 2C.2F Consolidated Decisions & Approval Register

**Stage:** Stage 2C.2F — Opening Balances & Accounting Cutover  
**Last Updated:** 2026-11-30 IST (Corrected Record)  
**Status Summary:**
- **`CUT-OD-01`:** Remains **`OPEN`** (no exact `T0` date approved).
- **`CUT-OD-02` through `CUT-OD-07`, `CUT-OD-10`, `CUT-OD-11`:** **Owner-Selected (Accepted Approach)**, with formal CA sign-offs tracked separately.
- **`CUT-OD-08` (Corrected):** Owner **rejected forcing `3020 === 0`**; opening equity represents the supported residual after verified assets and liabilities with CA approval and a balanced Opening Trial Balance.
- **`CUT-OD-09` (Clarified):** Owner approved the **approach of CA-reviewed CoA additions**; specific proposed codes remain **unapproved** pending full CA CoA sign-off.
- **`CUT-OD-05` (Clarified):** Owner accepted portal-reconciled GST balances separating eligible, provisional, and blocked ITC; **`TECH-DEP-04` technical implementation (`gst_tax_ledger` migration vs. GL-only) is NOT approved and remains pending CA sign-off**.
- **`CUT-OD-12` (Corrected):** Owner approved **phased reporting** (Phase 1 mandatory before GL activation; Phase 2 deferred to Stage 2D).

**Non-Negotiable Invariants:**
1. **`gl_enabled = 0` Default Preserved:** General Ledger remains disabled until all cutover gates, CA approvals, Phase 1 reports, and balanced opening balances are satisfied.
2. **Zero Historical Backfill (`OD-04` Preserved):** Historical pre-`T0` transactions remain untouched in operational tables and legacy `ledger_entries`; no historical GL backfill is permitted.
3. **Prior Approved Baselines Preserved:** `OD-01` through `OD-06` ([`STAGE-2C-OPEN-DECISIONS.md`](file:///D:/Dhatree/URMedApp/docs/audit/STAGE-2C-OPEN-DECISIONS.md)), `COD-OD-01` through `COD-OD-09` ([`STAGE-2C.2D-OPEN-DECISIONS.md`](file:///D:/Dhatree/URMedApp/docs/audit/STAGE-2C.2D-OPEN-DECISIONS.md)), and `RZP-OD-01` through `RZP-OD-06` ([`STAGE-2C.2E-OPEN-DECISIONS.md`](file:///D:/Dhatree/URMedApp/docs/audit/STAGE-2C.2E-OPEN-DECISIONS.md)) remain binding.

---

## 1. Consolidated Decision & Approval Matrix

| ID | Topic | Owner-Selected / Corrected Position | Owner Status | Formal CA Approval Status | Code Impl. Blocker? | Go-Live (`gl_enabled=1`) Blocker? | Primary Dependencies |
| :--- | :--- | :--- | :---: | :--- | :---: | :---: | :--- |
| **`CUT-OD-01`** | Exact cutover date `T0` & opening JE effective date | **OPEN** *(No exact `T0` approved; Rec: `YYYY-MM-01`, opening JE on `T0 - 1` inside `soft_closed` period)* | **`OPEN`** | **Pending Owner + CA Date Selection** | **Partial** *(Core modules can prep; exact `T0` blocks dry run & period seeding)* | **HARD BLOCKER** | `accounting_periods`, `accounting_cutover_configs` |
| **`CUT-OD-02`** | Simultaneous vs. phased cutover | **Option A:** Simultaneous `T0` across Platform + all active Vendors | **Owner-Selected (Option A)** | **Pending CA Concurrence** | **Yes** *(Platform cutover resolver & COD/RZP gating)* | **HARD BLOCKER** | `TECH-DEP-02` (`lib/gl-cutover.ts`, `lib/cod-custody.ts`) |
| **`CUT-OD-03`** | Pre-`T0` unsettled Razorpay (`1110`) / COD (`1120`) settled `>= T0` | **Option A:** Route `>= T0` settlements through GL to clear Opening `1110` / `1120` | **Owner-Selected (Option A)** | **Pending CA Concurrence** | **Yes** *(Settlement & COD view transition fix)* | **HARD BLOCKER** | `TECH-DEP-03` (`lib/razorpay-settlement.ts`, `v_cod_rider_custody_summary`) |
| **`CUT-OD-04`** | Opening inventory valuation & damaged/expired write-down | **Option A:** Paid-First `1310`/`1320` (`OD-01`) + `1390` allowance for impaired stock | **Owner-Selected (Option A)** | **Pending CA Sign-Off on `1390` Write-Down** | **No** *(CoA `1310`/`1320`/`1390` exist)* | **HARD BLOCKER** *(Physical stocktake + `1390` schedule)* | `pharmacy_inventory`, `OD-01` |
| **`CUT-OD-05`** | Opening GST balances & carryforward representation | **Owner Policy Accepted:** Portal-reconciled opening GST balances separating **eligible, provisional, and blocked ITC** *(+ `1590` cash ledger / `231x` output)*; **technical storage under `TECH-DEP-04` undecided** | **Owner-Selected Policy; Tech Choice Unapproved** | **Pending CA Sign-Off on Schedules & `TECH-DEP-04` Schema Choice** | **Yes** *(`gst_tax_ledger` migration NOT approved; blocks `0058+` GST schema decisions)* | **HARD BLOCKER** *(GST Portal exports + CA sign-off)* | `TECH-DEP-04` (`gst_tax_ledger` `0051` CHECK constraints) |
| **`CUT-OD-06`** | Opening inter-entity clearing (`2200`) treatment | **Option A:** Verified cross-entity claims at `T0 - 1` with `Platform 2200 + SUM(Vendors 2200) === 0` | **Owner-Selected (Option A)** | **Pending CA Verification** | **Yes** *(Cross-entity TB validator)* | **HARD BLOCKER** | `2200` inter-entity reconciliation schedule |
| **`CUT-OD-07`** | Fixed Assets & Accumulated Depreciation at cutover | **Option A:** Include CA-verified Fixed Assets & Accumulated Depreciation in Opening Balance Sheet | **Owner-Selected (Option A)** | **Pending CA FAR / WDV Sign-Off** | **Yes** *(Depends on `CUT-OD-09` CA CoA approval)* | **HARD BLOCKER** *(CA Fixed Asset Register)* | `CUT-OD-09`, `TECH-DEP-05` |
| **`CUT-OD-08`** | Opening Balance Equity (`3020`), Capital & Retained Earnings | **Corrected Decision:** **Do NOT enforce `SUM(3020) = 0`.** Opening equity = supported residual after verified assets & liabilities; Opening TB must balance (`Dr == Cr`); investigate unexplained differences; no artificial balancing entries | **Owner-Selected (Rejected `3020 === 0`)** | **Pending CA Sign-Off on Supporting Equity Schedules & Residual** | **Yes** *(Opening validator checks `Dr == Cr` + schedules, NOT `3020 == 0`)* | **HARD BLOCKER** *(CA-approved opening equity & schedules)* | All 14 opening schedules, `opening_balances` validator |
| **`CUT-OD-09`** | Chart of Accounts additions | **Approach Approved Only:** Owner approved CA-reviewed CoA additions approach; **all proposed account codes are NOT yet approved** | **Owner Approved Approach Only; Codes Unapproved** | **Pending Formal CA Approval of Codes, Names/Hierarchy, Classification, Normal Balance, FS Mapping & Scope** | **Yes** *(No CoA additions or migrations permitted before CA sign-off)* | **HARD BLOCKER** | `TECH-DEP-05` (`lib/chart-of-accounts.ts`, `lib/admin-expense.ts`) |
| **`CUT-OD-10`** | Cutover operational freeze window & `< T0` cutoff lock | **Option A:** `T0 - 1` EOD operational freeze, pre-`T0` cleanup, hard `< T0` backdate block (`409`) | **Owner-Selected (Option A)** | **Pending CA Concurrence** | **Yes** *(Pre-flight + platform date guard)* | **HARD BLOCKER** | `CUT-OD-01`, `TECH-DEP-02` |
| **`CUT-OD-11`** | Opening balance evidence, dual control & immutability | **Option A:** Uploaded CA schedules (`stored_documents`) + dual approval + DB trigger immutability | **Owner-Selected (Option A)** | **Pending CA Attestation Workflow Review** | **Yes** *(Doc purpose & approval flow)* | **HARD BLOCKER** | `TECH-DEP-06` (`stored_documents`, `opening_balances`) |
| **`CUT-OD-12`** | Financial Reporting scope | **Corrected Decision (Phased):** **Phase 1 (Mandatory before GL activation):** Trial Balance, Balance Sheet, General Ledger, Subledger Reconciliation. **Phase 2 (Stage 2D):** P&L, GST Summary, Inventory Valuation, Receivables/Payables, Cash Flow, FY closing & retained-earnings process | **Owner-Selected (Phased Reporting)** | **Pending CA Format Review for Phase 1 Statements** | **Yes** *(Phase 1 reports mandatory in 2C.2F; Phase 2 deferred to Stage 2D)* | **HARD BLOCKER for Phase 1 Only** *(Phase 2 NOT required for GL activation)* | `journal_entry_lines`, operational subledgers |

---

## 2. Explicit Governance Separation: Owner Decisions vs. Formal CA Approval

### 2.1 Owner-Selected Decisions (`CUT-OD-02`..`CUT-OD-12`, with `CUT-OD-01` `OPEN`)
- **Preserved Owner Selections:** Simultaneous dual-entity cutover (`CUT-OD-02` Option A), GL settlement clearing of pre-`T0` unsettled Razorpay/COD (`CUT-OD-03` Option A), Paid-First inventory + `1390` allowance (`CUT-OD-04` Option A), portal-reconciled GST opening balances separating eligible/provisional/blocked ITC (`CUT-OD-05`), zero-sum inter-entity `2200` (`CUT-OD-06` Option A), Fixed Assets inclusion (`CUT-OD-07` Option A), `T0 - 1` operational freeze (`CUT-OD-10` Option A), and proof-backed dual approval (`CUT-OD-11` Option A).
- **Corrected Owner Decisions Recorded Here:**
  - **`CUT-OD-08`:** Owner explicitly **rejected forcing `3020 = 0`**. Opening equity must be the supported residual after verified assets and liabilities, backed by supporting schedules and CA approval, with a strictly balanced Opening Trial Balance (`SUM(Debit) === SUM(Credit)`), investigation of any unexplained differences, and **zero artificial balancing entries**.
  - **`CUT-OD-12`:** Owner approved **phased reporting**: **Phase 1** (Trial Balance, Balance Sheet, General Ledger, Subledger Reconciliation) is mandatory before GL activation; **Phase 2** (Profit & Loss, GST Summary, Inventory Valuation, Receivables and Payables, Cash Flow, FY-end closing & retained-earnings process) belongs to **Stage 2D** and is **not** a gate for initial GL activation unless a separate dependency is demonstrated and approved.
  - **`CUT-OD-09`:** Owner approved the **approach** of CA-reviewed CoA additions; proposed account codes remain unapproved drafts.
  - **`CUT-OD-05`:** Owner accepted the business policy for GST opening balances; **`TECH-DEP-04` schema handling is NOT approved**.
- **`CUT-OD-01` Remains `OPEN`:** Exact cutover date `T0` has not been approved.

### 2.2 Formal CA Approvals Required Before Implementation / Migration / Go-Live
1. **Mandatory Before Any CoA Additions or Stage 2C.2F Migrations (`0058+`):**
   - **`CUT-OD-09` Full CoA Sign-Off:** CA must approve **account codes**, **names & hierarchy**, **classification** (`asset`/`liability`/`equity`/`revenue`/`expense`), **normal balance** (`debit`/`credit`), **financial statement mapping**, and **entity scope** (`vendor`/`platform`/`both`). No account additions or migrations may run prior to this sign-off.
   - **`CUT-OD-05` / `TECH-DEP-04` Schema Decision:** CA must decide and approve whether opening GST balances are represented purely in GL `journal_entry_lines` (`1511–1513` eligible, `1521–1523` provisional, blocked ITC separated/disclosed, `1590` cash ledger, `2310–2330`/`2390` output) OR via a migrated `gst_tax_ledger` schema. **`gst_tax_ledger` migration is NOT approved.**
2. **Mandatory Before Dry Run & Production `gl_enabled = 1` Activation:**
   - Exact **`T0`** calendar date (`CUT-OD-01`) + `T0 - 1` period soft-close approval.
   - CA approval of all 14 opening balance schedules, including Fixed Asset Register / WDV (`CUT-OD-07`), GST portal reconciliations (`CUT-OD-05`), `2200` inter-entity reconciliation (`CUT-OD-06`), `1390` impairment write-down (`CUT-OD-04`), and supporting schedules for **Opening Equity / residual** (`CUT-OD-08`), plus Phase 1 statement format verification (`CUT-OD-12`).

---

## 3. Technical Dependencies & Contradictions Requiring Resolution Before Implementation

Inspected directly against existing code and migrations `0000`–`0057`:

1. **`TECH-DEP-01` (`CUT-OD-01` Open `T0` Date & Period Lifecycle):**
   - No exact `T0` date is approved; `accounting_periods` (`T0 - 1` `soft_closed` + `T0` `open`) and `accounting_cutover_configs.cutover_date` remain unseeded (`gl_enabled = 0`).
2. **`TECH-DEP-02` (Platform Cutover Gate Missing + Stage 2C.2D Violation of `gl_enabled = 0`):**
   - [`lib/gl-cutover.ts`](file:///D:/Dhatree/URMedApp/lib/gl-cutover.ts) only implements `vendor` helpers (`getVendorCutoverConfig`, `resolveVendorAccountingMode`, `configureVendorGlCutover`); zero `platform` cutover helpers exist.
   - [`verifyCodRemittanceBatch`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L1062-L1077) and [`resolveCodDiscrepancy`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L1503) unconditionally post Platform GL entries without verifying `accounting_cutover_configs` (`entity_scope = 'platform'`, `gl_enabled = 1`), contradicting `CUT-OD-02` and the rule that GL remain disabled until all cutover gates pass.
3. **`TECH-DEP-03` (`CUT-OD-03` Option A vs. `lib/razorpay-settlement.ts` & `v_cod_rider_custody_summary`):**
   - [`lib/razorpay-settlement.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts#L278-L322) and line [`811`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts#L811-L824) classify pre-`T0` captures as `"legacy"` (`verified_legacy`, zero GL) and reject mixed batches (`HTTP 409 mixed_accounting_modes_in_settlement`), leaving Opening Platform `1110` uncleared when settled `>= T0`.
   - [`v_cod_rider_custody_summary`](file:///Dhatree/URMedApp/drizzle/0056_stage2c2d_cod_custody_remittance.sql#L690-L717) filters `cod_collections` by `c.accounting_mode = 'gl'` while summing all posted Platform GL `1120` lines (`gl_1120_custody_balance_paise`), creating a reconciliation gap for pre-`T0` unremitted rider cash unless bridged cleanly.
4. **`TECH-DEP-04` (`CUT-OD-05` GST Policy vs. `gst_tax_ledger` CHECK Constraints in `0051` — UNAPPROVED):**
   - [`drizzle/0051_stage2c_gl_foundation.sql`](file:///Dhatree/URMedApp/drizzle/0051_stage2c_gl_foundation.sql#L329-L352) restricts `gst_tax_ledger.tax_event` to `('sale_invoice', 'credit_note_sale', 'purchase_receipt', 'debit_note_purchase', 'expense_itc', 'itc_reversal', 'gstr3b_settlement')` and `supply_type` to `('intrastate', 'interstate')`, with no `opening_balance` event and no dedicated blocked-ITC account separation beyond `1511–1513` (eligible), `1521–1523` (provisional), `1590` (cash ledger), and `5910` (post-cutover blocked ITC expense).
   - How opening GST carryover maps into GL-only vs. `gst_tax_ledger` (and whether blocked pre-`T0` ITC is disclosed off-balance-sheet / tracked in working schedules / excluded from claimable `151x`/`152x`) requires **explicit CA technical approval**; `gst_tax_ledger` migration is **not** approved.
5. **`TECH-DEP-05` (`CUT-OD-09` Unapproved CoA Additions + `lib/admin-expense.ts` Legacy Bypass):**
   - [`lib/chart-of-accounts.ts`](file:///D:/Dhatree/URMedApp/lib/chart-of-accounts.ts#L131-L140) contains `5210`–`5250` OpEx leaves, but lacks Fixed Assets, Accumulated Depreciation, Security Deposits, and Borrowings/Loans. Any illustrative code numbers (`14xx/149x`, `1230`, `2510`, etc.) are **unapproved drafts** awaiting full CA sign-off under `CUT-OD-09`.
   - [`lib/admin-expense.ts`](file:///D:/Dhatree/URMedApp/lib/admin-expense.ts#L1-L69) writes exclusively to `expenses` + legacy `ledger_entries` with zero GL cutover check and must route through GL (and settle Opening `2012`/`2400`) upon cutover.
6. **`TECH-DEP-06` (`lib/supplier-payments.ts` Partial-PO Cap & `stored_documents` Purpose Allowlist):**
   - [`lib/supplier-payments.ts`](file:///D:/Dhatree/URMedApp/lib/supplier-payments.ts#L170-L260) caps payments by `purchase_orders.total_paise` instead of `purchase_receipts`, creating a cutoff edge case for partial POs crossing `T0`.
   - [`app/api/documents/route.ts`](file:///D:/Dhatree/URMedApp/app/api/documents/route.ts) and [`lib/document-access.ts`](file:///D:/Dhatree/URMedApp/lib/document-access.ts) require registering `'opening_balance_schedule'` for `CUT-OD-11`.

---

## 4. Detailed Decision Records (`CUT-OD-01` through `CUT-OD-12`)

### `CUT-OD-01` — Cutover Date (`T0`) & Effective Date of Opening Entry *(STATUS: `OPEN`)*
- **Owner Status:** **`OPEN`** — No exact `T0` calendar date has been approved.
- **CA Approval Requirement:** Joint Owner + CA selection of exact `T0` (`YYYY-MM-01` recommended) and soft-close confirmation for `T0 - 1`.
- **Technical Rule (When Selected):** Opening JE (`entry_type = 'opening_balance'`) posts cleanly inside `T0 - 1` (`soft_closed` period permits `opening_balance` while blocking `system_posting`), leaving `>= T0` exclusively for post-cutover transactions.

### `CUT-OD-02` — Simultaneous vs. Phased Entity Cutover *(OWNER-SELECTED: Option A)*
- **Selected Decision (Option A):** Activate `platform` and all active `vendors` on the same `T0`.
- **CA Approval Requirement:** Formal CA concurrence on simultaneous cutover schedule.

### `CUT-OD-03` — In-Flight Pre-`T0` Razorpay (`1110`) & COD (`1120`) Settled `>= T0` *(OWNER-SELECTED: Option A)*
- **Selected Decision (Option A):** Include unsettled pre-`T0` captures in Opening Platform `1110` and unremitted pre-`T0` `urmed` COD in Opening Platform `1120` (`party_type = 'rider'`), clearing them via Platform GL when settled/verified `>= T0`.
- **CA Approval Requirement:** CA sign-off on `T0 - 1` unsettled Razorpay (`1110`) and COD rider (`1120`) schedules.

### `CUT-OD-04` — Closing Inventory Valuation & Damaged/Expired Stock *(OWNER-SELECTED: Option A)*
- **Selected Decision (Option A):** Paid-First (`OD-01`: `purchase_price_paise * MAX(quantity - free_quantity, 0)`) split across `1310` (available) and `1320` (quarantined), plus `Cr 1390` impairment allowance for non-recoverable expired/damaged batches pending disposal.
- **CA Approval Requirement:** CA sign-off on physical stocktake sheets and `1390` impairment schedule.

### `CUT-OD-05` — Opening GST Balances & Carryforward Representation *(POLICY ACCEPTED; `TECH-DEP-04` PENDING CA)*
- **Owner-Selected Policy:** Portal-reconciled opening GST balances with strict separation of **eligible ITC** (`1511–1513`), **provisional ITC** (`1521–1523`), and **blocked ITC** (`Section 17(5)` / non-claimable), alongside Electronic Cash Ledger (`1590`) and Output GST (`2310–2330`/`2390`).
- **Pending Technical / CA Decision (`TECH-DEP-04`):** **`gst_tax_ledger` migration is NOT approved.** CA must formally approve both the reconciled opening GST schedules and the exact technical representation (GL `journal_entry_lines`-only vs. schema update to `gst_tax_ledger`).

### `CUT-OD-06` — Opening Inter-Entity Clearing (`2200`) Treatment *(OWNER-SELECTED: Option A)*
- **Selected Decision (Option A):** Record verified open cross-entity balances at `T0 - 1` enforcing consolidated **`Platform 2200 + SUM(All Vendors 2200) === 0`**.
- **CA Approval Requirement:** CA verification of the Inter-Entity Reconciliation Schedule.

### `CUT-OD-07` — Fixed Assets & Accumulated Depreciation at Cutover *(OWNER-SELECTED: Option A)*
- **Selected Decision (Option A):** Include CA-verified Fixed Assets and Accumulated Depreciation in the Opening Balance Sheet at `T0 - 1`.
- **CA Approval Requirement:** Statutory CA Fixed Asset Register (FAR / WDV) sign-off + CoA approval under `CUT-OD-09`.

### `CUT-OD-08` — Opening Balance Equity (`3020`), Capital & Retained Earnings *(CORRECTED OWNER DECISION)*
- **Owner-Selected Policy (Explicitly Rejected `3020 === 0`):**
  1. Do **not** enforce `SUM(3020) = 0` (`3020 === 0`) as a GL activation condition.
  2. Opening equity (`3010`, `3030`, `3090`, and `3020` where applicable) must represent the **supported residual after verified assets and liabilities**.
  3. The Opening Trial Balance **must balance** (`SUM(Debit) === SUM(Credit)`).
  4. Unexplained differences must be investigated prior to final sign-off.
  5. Opening equity must be backed by supporting schedules and **formal CA approval**.
  6. Do **not** create artificial balancing entries or unexplained plugs.
- **CA Approval Requirement:** Mandatory CA sign-off on verified Opening Equity / supported residual schedules and investigation clearance before `gl_enabled = 1`.

### `CUT-OD-09` — Required Chart of Accounts Additions *(APPROACH APPROVED; CODES UNAPPROVED)*
- **Owner-Selected Policy:** Owner approved the **approach** of CA-reviewed CoA additions.
- **Unapproved Status:** All candidate accounts discussed during discovery (such as Fixed Assets, Accumulated Depreciation, Security Deposits, Loans/Borrowings, and any additional OpEx/Depreciation accounts) are **not yet approved**.
- **Mandatory CA Gate Before Any CoA Additions or Migrations:** No account additions or migrations may proceed until the CA formally approves all six specifications for every proposed account:
  1. Account codes
  2. Names and hierarchy
  3. Classification
  4. Normal balance
  5. Financial statement mapping
  6. Entity scope

### `CUT-OD-10` — Operational Freeze Window & `< T0` Cutoff Enforcement *(OWNER-SELECTED: Option A)*
- **Selected Decision (Option A):** Execute a planned `T0 - 1` EOD freeze for physical stocktake and cash counts, complete pre-`T0` operational cleanup prior to activation, and block any `system_posting < T0` or `ledger_entries >= T0`.
- **CA Approval Requirement:** CA concurrence on `T0 - 1` cutoff procedures.

### `CUT-OD-11` — Opening Balance Evidence, Dual Control & Immutability *(OWNER-SELECTED: Option A)*
- **Selected Decision (Option A):** Require uploaded CA supporting schedules (`stored_documents` purpose `opening_balance_schedule`), explicit preparer vs. approver sign-off (with auditable solo-admin control if applicable), and DB trigger immutability on `opening_balances` (`status = 'posted'`) and `accounting_cutover_configs` (`gl_enabled = 1`).
- **CA Approval Requirement:** CA attestation checklist sign-off.

### `CUT-OD-12` — Financial Reporting Scope *(CORRECTED OWNER DECISION: PHASED)*
- **Owner-Selected Policy (Phased Reporting):**
  - **Phase 1 — Mandatory before GL activation (Stage 2C.2F):**
    1. Trial Balance
    2. Balance Sheet
    3. General Ledger
    4. Subledger Reconciliation
  - **Phase 2 — Stage 2D (Deferred; NOT mandatory for initial GL activation):**
    1. Profit & Loss
    2. GST Summary
    3. Inventory Valuation
    4. Receivables and Payables
    5. Cash Flow
    6. Financial-year closing and retained-earnings process
  - **Rule:** Phase 2 reports must **not** block initial GL activation unless a separate technical or accounting dependency is demonstrated and explicitly approved.
- **CA Approval Requirement:** CA format review of Phase 1 financial statements before `gl_enabled = 1`.
