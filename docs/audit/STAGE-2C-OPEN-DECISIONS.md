# URMedApp — Stage 2C Accounting Decisions Register (`OD-01` through `OD-06`)

> **Date Recorded:** 27 November 2026  
> **Stage:** 2C Decision Finalization & Stage 2C.2 Planning *(Post-Stage 2C.1 Foundation)*  
> **Confirmed Tax Regime:** URMed is registered as a **Regular GST taxpayer**.  
> **Strict Compliance Rule:** Unresolved subdecisions (`PENDING CA APPROVAL` / `PENDING OWNER APPROVAL`) must NOT be guessed or automated until formally signed off.

---

## Summary Status Overview

| Decision ID | Decision Title | Overall Approval Status | Safe to Plan / Design Now? | Blocker(s) Before Execution |
| :--- | --- | :--- | :--- | --- |
| **`OD-01`** | Inventory Costing (`Paid-First`) | **`DECIDED` / `PARTIALLY DECIDED`** | Yes *(Workstream A)* | Confirm FEFO multi-batch cost consumption tie-breaker & exhausted-batch restock rule (`PENDING OWNER / CA APPROVAL`) |
| **`OD-02`** | COD Cash Custody (`Agent -> Company Deposit`) | **`DECIDED` / `PARTIALLY DECIDED`** | Design & Subledger Prep Ready *(Workstream C)* | Deposit frequency & shortage-resolution / vendor remittance split policy (`PENDING OWNER APPROVAL`) |
| **`OD-03`** | Razorpay Settlement (`Company Account, URMed Bears MDR + GST`) | **`DECIDED` / `PARTIALLY DECIDED`** | Yes *(Workstream D)* | Platform-to-vendor payout timing & settlement batch frequency rules (`PENDING OWNER APPROVAL`) |
| **`OD-04`** | Accounting Cutover (`Opening Balances Only`) | **`DECIDED` / `PENDING CA APPROVAL`** | Infrastructure Prep Only; Cutover Import Blocked | Agreed Cutover Date `T0` & CA-attested opening balance schedules (`PENDING CA APPROVAL`) |
| **`OD-05`** | Accounting Period Reopening (`Company Owner/Admin Only`) | **`DECIDED` / `PARTIALLY DECIDED`** | Authority Decided; Tightening Guard Planned | Soft-close role authority, FY period numbering convention, & Retained Earnings close cadence (`PENDING OWNER / CA APPROVAL`) |
| **`OD-06`** | GST Accounting Policy (`Basic GST Ledger Now; Defer Detailed ITC`) | **`DECIDED` / `PENDING CA APPROVAL`** | Basic Recording Ready *(Workstream F)* | Detailed ITC eligibility criteria, Sec 17(5) / Sec 17(5)(h) reversals, delivery GST, goodwill refund credit notes, Rule 37/42/3B offset (`PENDING CA APPROVAL`) |

---

## `OD-01` — Inventory Costing

- **Decision ID:** `OD-01`
- **Decision Title:** Inventory Costing for Paid Stock and Free Bonus Units
- **Selected Option:** **Option A — Paid-First Costing**
- **Date Recorded:** `27 November 2026`
- **Approval Status:** **`DECIDED`** *(Core costing model)* / **`PARTIALLY DECIDED`** *(Multi-batch consumption ordering confirmation recommended)*

### Approved Business Rules
- Paid stock retains its actual acquisition cost (`purchase_price_paise`).
- Free bonus stock carries zero (`₹0`) acquisition cost.
- Sales COGS must follow **paid-first allocation** within a batch (paid units are consumed at acquisition cost before free bonus units consume at `₹0`).
- Inventory valuation must explicitly distinguish paid stock from free stock (`MAX(quantity - free_quantity, 0) * purchase_price_paise`).
- Free quantities must not artificially increase inventory asset value.

**Approved Valuation Example:**

| Stock | Quantity | Unit cost | Total cost |
|---|---:|---:|---:|
| Purchased | 100 | ₹10 | ₹1,000 |
| Free bonus | 20 | ₹0 | ₹0 |
| **Total** | **120** | — | **₹1,000** |

### Accounting Implications
- Purchase receipts (`1310` Saleable Inventory Dr / `2011` AP Cr) value only `paid_quantity * purchase_price_paise`; `free_quantity` increments physical stock quantity without inflating `1310` asset value.
- Sales (`5011` COGS Dr / `1310` Inventory Cr) recognize paid unit costs first on each batch; remaining free strips emit `₹0` COGS cleanly.
- Sales returns restore `cost_paise` proportionally to `1310` (or `1320` quarantine if damaged/expired, immediately impaired to `5110`/`5120`), and write-offs of remaining bonus free units post `₹0` loss.
- Stock asset valuation equals the sum of unconsumed paid batch quantities × acquisition cost, ensuring physical count reconciles to `1310` + `1320`.

### Implementation Implications
- Stage 2B already tracks `free_quantity` on `pharmacy_inventory`, paid-first COGS math in `lib/offline-pos.ts` and `app/api/orders/route.ts`, proportional `cost_paise` on `sales_return_items`, and blocks conflicting active-batch `purchase_price_paise` changes (`409`).
- Stage 2C.2 must replace legacy periodic `'PURCHASES'` / `'PURCHASE_RETURNS'` entries with perpetual `1310` / `5011` postings through `lib/gl-posting.ts`, post inventory adjustments (`1310`/`5110`/`5120`/`4330`), and wire approved post-cutover opening stock (`1310` / `3020` or `3010`).

### Remaining Subdecisions (`PENDING OWNER / CA APPROVAL`)
1. **Multi-Batch Cost Ordering (`ORDER BY` across different batches):** Active batches currently allocate in **FEFO order (`expiry_date ASC, inventory.id ASC`)**. Owner/CA should formally confirm that FEFO-per-batch physical flow also governs financial COGS across multiple differently priced batches of the same product (versus global FIFO by receipt date regardless of expiry), and confirm how an already-exhausted batch row (`quantity = 0`) reused at a new purchase price is handled.

---

## `OD-02` — COD Cash Custody

- **Decision ID:** `OD-02`
- **Decision Title:** Cash-on-Delivery (COD) Rider Collection, Custody & Remittance
- **Selected Option:** **Delivery Agent Collection → Company Deposit**
- **Date Recorded:** `27 November 2026`
- **Approval Status:** **`DECIDED`** *(Core custody & company deposit flow)* / **`PARTIALLY DECIDED`** *(Deposit frequency, shortage recovery, and vendor settlement timing pending)*

### Approved Business Workflow
1. Delivery agent collects COD payment from the customer.
2. Collection is recorded against the delivery agent (`party_type = 'rider'`, `party_id = agent_id`).
3. Collected amount is tracked as **company cash in the delivery agent's custody** (`1120` COD Cash-in-Transit).
4. Delivery agent deposits/remits the collected amount to the company.
5. Company verifies the deposit.
6. Collection and deposit are reconciled.
7. Shortages and discrepancies remain outstanding until resolved.

### Accounting Implications
- **Strict Separation Rule:** Until remittance is verified, COD funds **must NOT** be represented as deposited bank cash (`1012`) or settled store cash (`1011`).
- At COD delivery (`delivery_status = 'delivered'`), debit `1120` COD Cash-in-Transit (**company/platform custody** with mandatory `party_type = 'rider', party_id = agent_id`) rather than `CASH_BANK`.
- Because customer sale revenue/GST belong to the dispensing pharmacy (`vendor_id`) while the rider remits cash to URMed Company (`platform`), inter-entity settlement clearing (`2200`) bridges pharmacy order receivable/credit vs company COD custody (`1120`).
- Upon verified company bank/cash deposit: Dr `1012` Bank Current (or `1011` Company Cash Vault) / Cr `1120` (`party_type = 'rider'`), leaving any unremitted difference open in `1120` until resolved or formally written off to `5320` COD Cash Shortage.

### Implementation Implications
- Requires new Stage 2C.2 subledger tables (`cod_collections`, `cod_remittances`, `cod_remittance_items`, `cod_discrepancies`) with immutable remittance/verification state transitions.
- Requires enforcing `party_type = 'rider'` & `party_id` in `lib/gl-posting.ts` & DB trigger `journal_entry_lines_insert_guard` when posting to `1120` (`control_subledger = 'cod_rider'`).
- Requires removing legacy immediate `CASH_BANK` debit + instant settled cash assumption in `app/api/orders/[id]/tracking/route.ts`.

### Remaining Subdecisions (`PENDING OWNER APPROVAL`)
1. **Deposit Frequency & Threshold Rules:** Allowed cash holding window/cap before blocking new COD assignments for an agent (`PENDING OWNER APPROVAL`).
2. **Shortage / Discrepancy Resolution Rule:** Criteria for agent payroll deduction/wallet recovery vs authorized write-off to `5320` (`PENDING OWNER APPROVAL`).
3. **Pharmacy Self-Delivery (`deliveryMethod = 'pharmacy'`) vs Fleet (`'urmed'`) Boundary:** Confirm whether self-delivered vendor COD orders settle directly into pharmacy cash `1011` or follow the same agent-custody remittance verification (`PENDING OWNER APPROVAL`).

---

## `OD-03` — Razorpay Settlement

- **Decision ID:** `OD-03`
- **Decision Title:** Razorpay Payment Collection, MDR Charges & Bank Settlement
- **Selected Option:** **Company Razorpay Account (URMed Bears Processing Fees & Fee GST)**
- **Date Recorded:** `27 November 2026`
- **Approval Status:** **`DECIDED`** *(Core account & fee bearer model)* / **`PARTIALLY DECIDED`** *(Settlement batch frequency & vendor disbursement rules pending)*

### Approved Business Workflow & Fee Bearer
1. Customer pays through Razorpay into **URMed's company Razorpay account** (`platform` scope, `vendor_id = NULL`).
2. Razorpay deducts processing charges (MDR).
3. Applicable GST on processing charges is accounted for.
4. Remaining net settlement reaches **URMed's company bank account** (`platform` `1012`).
5. URMed reconciles payment, processing fees, fee GST, and bank settlement using actual Razorpay settlement records.
- **Confirmed Fee Bearer:** **URMed Company** bears Razorpay processing fees and applicable GST as company expenses. Processing charges **must NEVER** be allocated to pharmacies/vendors, and no marketplace split-payment (Route) model may be assumed.

### Accounting Implications
- **Entity Boundary Split:** Gateway clearing (`1110`), MDR Expense (`5310`), Input GST on MDR (`1511–1513` or provisional/expense per `OD-06`), and Bank Settlement (`1012`) occur strictly at **company (`platform`, `vendor_id = NULL`) scope**.
- Customer prepayments / pharmacy order proceeds collected by the company bridge cleanly to each pharmacy (`vendor_id`) via `2200` Inter-Entity Platform / Vendor Settlement Clearing.
- Net Bank Settlement journal (`platform` scope):
  - Dr `1012` Bank Current Account (net bank credit)
  - Dr `5310` Razorpay MDR & Transaction Fees (tax-exclusive fee borne by company)
  - Dr `1521–1523` (or basic GST ledger input bucket per `OD-06` — `GST on MDR`)
  - Cr `1110` Razorpay Payment Gateway Clearing (`gross_settled_paise`)
- Refund settlements credit `1110` at `platform` scope, matching company Razorpay deductions accurately.

### Implementation Implications
- Current Stage 2B code (`lib/inventory-reservations.ts:223`, `lib/payment-lifecycle.ts:565`) posts `RAZORPAY_CLEARING` with `vendor_id = o.vendor_id`, which must be refactored in Stage 2C.2 to post `1110` at `entity_scope = 'platform'` bridged cleanly with `2200`.
- Requires new settlement subledger tables (`razorpay_settlements`, `razorpay_settlement_items`) and idempotent `settlement.processed` webhook + settlement CSV/API reconciliation import without assuming fixed settlement cadence (T+1/T+2).

### Remaining Subdecisions (`PENDING OWNER APPROVAL`)
1. **Settlement Ingestion Channel:** Automated Razorpay Settlement API poll / `settlement.processed` webhook vs manual finance settlement import (`PENDING OWNER APPROVAL`).
2. **Company-to-Pharmacy Disbursement Schedule & Platform Commission:** Frequency and calculation basis for settling pharmacy net proceeds out of `2200` (`PENDING OWNER APPROVAL`).
3. **MDR Fee GST Input Treatment:** Linked to `OD-06` CA approval on provisional vs claimed ITC for Razorpay tax invoices (`PENDING CA APPROVAL`).

---

## `OD-04` — Accounting Cutover

- **Decision ID:** `OD-04`
- **Decision Title:** Accounting Cutover & Historical Balance Transition
- **Selected Option:** **Opening Balances Only (Zero Historical Backfill)**
- **Date Recorded:** `27 November 2026`
- **Approval Status:** **`DECIDED`** *(Cutover strategy)* / **`PENDING CA APPROVAL`** *(Exact cutover date `T0` & attested opening balances)*

### Approved Business Rules
- Start the new General Ledger strictly from an agreed cutover date `T0`.
- Import accountant-approved opening balances into `opening_balances` -> posted `'opening_balance'` journal entries via `3020` Opening Balance Equity.
- Keep pre-cutover historical transactions in the existing legacy system (`ledger_entries`, legacy operational tables).
- **Do NOT** backfill historical transactions into the new `journal_entries` GL.
- Preserve read-only access to historical transactions/reports through existing legacy endpoints.

### Accounting Implications
- Opening Trial Balance at `T0` (`opening_balance` journal entries) must balance `Dr == Cr` across Cash (`1011`), Bank (`1012`/`1013`), Razorpay Clearing (`1110`), Rider COD Custody (`1120`), Customer AR (`1210` with per-customer `party_id`), Paid Inventory Valuation (`1310`/`1320` excluding `free_quantity`), Open Vendor AP (`2011` with per-supplier `party_id`), Customer Advances (`2110`), Customer Refunds (`2120`), Open GST Portal/Liability Balances (`151x`/`1590`/`23xx`), and Owner Equity (`3010`/`3020`).
- Zero synthetic opening values may be generated from code; CA sign-off on exact amounts & effective date `T0` is mandatory before importing.
- Post-`T0` transactions post exclusively to the new GL (`journal_entries`) and must never duplicate onto `ledger_entries` (or legacy reports read legacy `< T0` + GL `>= T0` cleanly without overlap).

### Implementation Implications
- Stage 2C.1 created `opening_balances` and `entry_type = 'opening_balance'` cleanly with zero fabricated rows.
- Stage 2C.2 requires: an opening-balance batch workflow (validating balance, control-party dimensions, immutability triggers once posted, and one-time cutover lock per entity) plus a cutover date gate (`accounting_cutover_configs` or first period boundary) preventing duplicate posting across `T0`.
- Reconciliation plan before activating `A-BAL-01` Financial Statements must verify every subledger sum at `T0` equals its GL control balance:
  - Physical cash count == `1011`
  - Bank statements == `1012` / `1013`
  - Unsettled Razorpay captures - unsettled refunds == `1110`
  - Open unremitted COD deliveries by rider == `1120`
  - Open credit POS sales due (`total - returns - collections`) == `1210`
  - Open received PO payables (`total - returns - payments`) == `2011`
  - Active `SUM(MAX(quantity - free_quantity, 0) * purchase_price_paise)` == `1310` + `1320`
  - GST Electronic Credit/Cash Ledger & open liabilities == `151x`/`1590`/`23xx`

### Remaining Subdecisions (`PENDING CA APPROVAL`)
1. **Exact Cutover Effective Date (`T0`):** Specific calendar date (`YYYY-MM-DD`) launching Period #1 (`PENDING CA APPROVAL`).
2. **Accountant-Signed Opening Balance Values:** Attested schedule per store & platform entity (`PENDING CA APPROVAL`).

---

## `OD-05` — Accounting Period Reopening

- **Decision ID:** `OD-05`
- **Decision Title:** Accounting Period Lifecycle & Reopening Authority
- **Selected Option:** **Company Owner / Admin Only**
- **Date Recorded:** `27 November 2026`
- **Approval Status:** **`DECIDED`** *(Reopening authority)* / **`PARTIALLY DECIDED`** *(Soft-close governance, FY period numbering & Retained Earnings close cadence open)*

### Approved Business Rules
- Only an authorized **company owner / administrator** (`role = 'admin'`) can reopen a closed accounting period.
- Mandatory non-empty reopening reason (`>= 5` chars) is required.
- Actor profile identity (`reopened_by_profile_id`) and exact timestamp (`reopened_at`) must be persisted.
- Every reopening event must be written to the immutable `accounting_audit_log`.

### Accounting Implications
- Closed periods remain permanently protected against backdated or silent adjustments unless an accountable company administrator explicitly records a reopening justification in the immutable audit trail.
- Reopening transitions from `closed` cleanly without permitting modifications to historical closed timestamps.

### Implementation Implications
- Stage 2C.1 `0051_stage2c_gl_foundation.sql` (`accounting_periods_update_guard`), `lib/accounting-periods.ts`, and `/api/admin/gl/periods` already enforce `reason`, `reopened_by_profile_id`, `reopened_at`, and immutable `accounting_audit_log`.
- **Audit Finding Requiring Stage 2C.2 Tightening:** Currently `app/api/vendor/gl/periods/route.ts` permits a tenant **pharmacy vendor owner** (`staffRole === 'owner'`) to `reopen` a `closed` period. Under the approved **Company Owner/Admin Only** rule, reopening a `closed` period on `/api/vendor/gl/periods` must be restricted exclusively to Company Owner/Admin (`requireAdminProfile` via `/api/admin/gl/periods`).

### Remaining Subdecisions (`PENDING OWNER / CA APPROVAL`)
1. **Soft-Close Authorization:** Confirm whether vendor store owners (`accounts.periods.manage`) may trigger `soft_close` / `close`, or whether `close` is also Company Admin-only (`PENDING OWNER APPROVAL`).
2. **Fiscal Year Period Numbering & Naming Convention:** Confirm whether `period_code = 'YYYY-MM'` with `FY20xx-yy` (April–March) meets CA statutory reporting preferences (`PENDING CA APPROVAL`).
3. **Retained Earnings Close Cadence (`3030`):** Confirm annual-only close on `March 31` vs monthly earnings sweep (`PENDING CA APPROVAL`).

---

## `OD-06` — GST Accounting Policy

- **Decision ID:** `OD-06`
- **Decision Title:** Regular GST Taxpayer Recording & Deferred ITC Automation
- **Selected Option:** **Basic GST Ledger Now; Defer Detailed ITC Eligibility & Utilization Automation Until CA Approval**
- **Date Recorded:** `27 November 2026`
- **Approval Status:** **`DECIDED`** *(Defer detailed ITC automation; maintain GST CoA)* / **`PENDING CA APPROVAL`** *(Detailed statutory ITC rules, reversals & GSTR-3B offset)*

### Approved Business Rules
- URMed operates as a **Regular GST taxpayer** (`CGST`, `SGST`, `IGST` tracked separately).
- Maintain the full canonical GST Chart of Accounts (`1511–1513`, `1521–1523`, `1590`, `2310–2330`, `2390`, `5130`, `5910`, `5920`) and `gst_tax_ledger` schema.
- Record raw GST transaction values, taxable value, counterparty GSTIN, Place of Supply state code, supply type (`intrastate | interstate`), and `cgst` / `sgst` / `igst` components.
- **Do NOT** automatically assume all purchase/expense Input GST is eligible ITC.
- Defer detailed ITC eligibility rules, Section 17(5) blocked-credit auto-routing, Section 17(5)(h) write-off ITC auto-reversal, Rule 37 / Rule 42 automation, and GSTR-3B utilization automation until CA approval.

### Safe Basic Recording Functions (Ready for Stage 2C.2)
1. **Sales Output GST Recording (`orders` delivery, `offline_sales`):** Post tax-exclusive sales (`4110`/`4120`) + split `2310` CGST / `2320` SGST / `2330` IGST Output Liability and mirror rows in `gst_tax_ledger` (`direction = 'output', tax_event = 'sale_invoice'`).
2. **Linked Physical Sales Return Output GST Recording (`sales_returns`):** Record Section 34 Credit Note tax splits into `2310`/`2320`/`2330` and `gst_tax_ledger` (`tax_event = 'credit_note_sale'`), excluding pre-delivery cancellations (`return_category = 'pre_delivery_cancel'`).
3. **Purchase & Expense Tax Capture Into Neutral/Provisional Input Bucket (`1521–1523` / `'provisional'`):** Persist supplier GSTIN, PoS, intrastate/interstate supply type, and CGST/SGST/IGST amounts into `gst_tax_ledger` (`itc_eligibility = 'provisional'`) and provisional accounts (`1521–1523`) so input taxes are accurately captured without presuming ITC claimability prior to CA verification!

### Remaining Subdecisions (`PENDING CA APPROVAL`)
1. **Provisional -> Eligible ITC Promotion Trigger:** GSTR-2B reconciliation rule promoting `1521–1523` -> `1511–1513` (`PENDING CA APPROVAL`).
2. **Section 17(5) Blocked Credit Allowlist & Section 17(5)(h) Expiry/Damage Reversal Rule:** Explicit expense allowlist and per-batch purchase GST reversal rules on write-offs (`PENDING CA APPROVAL`).
3. **Delivery Fee Taxability (`4310`):** Whether delivery fees carry composite/18% SAC GST (`PENDING CA APPROVAL`).
4. **Standalone Goodwill Refund GST Treatment:** Whether partial refunds without physical item return adjust `2310–2330` under Section 34 (`PENDING CA APPROVAL`).
5. **Rule 37 (180-Day Unpaid AP), Rule 42/43 (Mixed Exempt/Taxable Turnover), and GSTR-3B (`Section 49(5)`) Set-Off Schedule (`PENDING CA APPROVAL`).
