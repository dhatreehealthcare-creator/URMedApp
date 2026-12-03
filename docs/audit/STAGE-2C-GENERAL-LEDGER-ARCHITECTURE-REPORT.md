# URMedApp — Stage 2C General Ledger Architecture & Accounting Design Audit Report

> **Date:** 2026-11-27
> **Stage:** 2C — General Ledger Architecture & Accounting Design Audit (**Architecture & Audit Only**)
> **Confirmed Business Policy:** URMed is registered as a **Regular GST taxpayer** (`CGST`, `SGST`, `IGST` Output Liability & validated Input Tax Credit `ITC`).
> **Strict Compliance Confirmation:** **ZERO** application code files, **ZERO** Drizzle schema or migration SQL files, **ZERO** database data/records, **ZERO** UI financial statement screens, and **ZERO** PostgreSQL migration steps were modified or created during Stage 2C.

---

## 1. Executive Summary & Architectural Verdict

Stage 2B (`drizzle/0050_stage2b_subledger_foundations.sql`, verified at `321 / 321` unit tests and `24 / 24` Miniflare integration scenarios) repaired URMed's most severe transactional calculation bugs (`TF-020`, `TF-022`–`TF-026`): duplicate return+refund postings, missing capture clearing liabilities, supplier GST & free-unit overcharges, missing supplier/credit-receivable settlements, IST date drift, and tax-inclusive sales reporting.

However, inspecting the post-Stage-2B codebase confirms that **`TF-021` (`A-BAL-01`) remains open**, and URMed still runs on a **flat, unconstrained event-posting table (`ledger_entries`)** rather than a true General Ledger. In addition, the confirmed **Regular GST taxpayer** policy exposes specific GST split, perpetual inventory/COGS, and clearing-settlement gaps that Stage 2C must design out cleanly before financial statement implementation.

### Stage 2C Deliverable Suite
- **Architecture & Statements Master Report:** `docs/audit/STAGE-2C-GENERAL-LEDGER-ARCHITECTURE-REPORT.md` *(this document)*
- **Chart of Accounts Specification:** [STAGE-2C-CHART-OF-ACCOUNTS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-CHART-OF-ACCOUNTS.md)
- **Database Schema, Triggers & Reversal Design:** [STAGE-2C-DATABASE-DESIGN.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-DATABASE-DESIGN.md)
- **Central Posting Architecture & 14-Scenario Matrix:** [STAGE-2C-TRANSACTION-POSTING-MATRIX.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-TRANSACTION-POSTING-MATRIX.md)
- **Unresolved Decisions Register:** [STAGE-2C-OPEN-DECISIONS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-OPEN-DECISIONS.md)

---

## 2. Phase 1 — Existing Post-Stage-2B Architecture Audit

Inspection of all current posting services, `db/schema.ts`, `drizzle/0024`–`0050`, and API routes established the exact live transaction inventory below:

### 2.1 Current Transaction-to-Ledger Inventory (Verified Post-Stage 2B)

| Workflow | Source File & Line | `reference_type` | `entry_date` Source | Debit Code(s) | Credit Code(s) | Stage 2B DB Safeguard |
| --- | --- | --- | --- | --- | --- | --- |
| **Online Payment Capture** | `lib/inventory-reservations.ts:221-241` | `online_payment_capture` | `istDateString()` | `RAZORPAY_CLEARING` | `CUSTOMER_ADVANCES` | `NOT EXISTS` guard; sets `orders.captured_at` |
| **Online Order Delivery** | `app/api/orders/[id]/tracking/route.ts:206-221` | `online_order` | `istDateString()` | `CUSTOMER_ADVANCES` *(if captured)* else `CASH_BANK` *(COD)* | `SALES`, `GST_PAYABLE`, `DELIVERY_INCOME` | `NOT EXISTS` guard; sets `delivered_at` |
| **Pre-Delivery Cancel Refund** | `lib/payment-lifecycle.ts:512-569` | `payment_refund` | `istDateString()` | `CUSTOMER_ADVANCES` | `RAZORPAY_CLEARING` | `0042` & `0049` refund cap/transition triggers |
| **Linked Online Return Refund** | `lib/payment-lifecycle.ts:501-569` | `payment_refund` | `istDateString()` | `CUSTOMER_REFUNDS` | `RAZORPAY_CLEARING` | Checks `EXISTS(sales_return ledger)` |
| **Standalone Partial Refund** | `lib/payment-lifecycle.ts:521-569` | `payment_refund` | `istDateString()` | `SALES_RETURNS`, `GST_PAYABLE` | `RAZORPAY_CLEARING` | Cumulative BigInt GST pro-ration |
| **Counter POS Sale** | `lib/offline-pos.ts:622-635` | `offline_sale` | `istDateString()` | `CASH_ON_HAND` / `BANK_CLEARING` / `ACCOUNTS_RECEIVABLE` | `SALES`, `CGST_PAYABLE`, `SGST_PAYABLE`, `IGST_PAYABLE` | `offline_sale_events_completed_guard` checks `SUM(Dr)=SUM(Cr)=total` |
| **Sales Return (Online/POS)** | `lib/sales-returns.ts:344-400` | `sales_return` | `input.todayIso ?? istDateString()` | `SALES_RETURNS`, plus `CGST/SGST/IGST_PAYABLE` *(POS)* or `GST_PAYABLE` *(online)* | `ACCOUNTS_RECEIVABLE` *(unpaid credit POS)*, remainder `CUSTOMER_REFUNDS` | `sales_return_quantity_guard` trigger + cumulative cap |
| **Purchase Receipt (GRN)** | `lib/purchase-lifecycle.ts:360-390` | `purchase_receipt` | `receivedOn` (IST validated) | `PURCHASES` *(taxable)*, `GST_INPUT` *(tax)* | `ACCOUNTS_PAYABLE` *(total)* | `0039` receipt guards + active-batch unit cost guard |
| **Supplier Return** | `lib/supplier-returns.ts:207-227` | `supplier_return` | `istDateString()` | `ACCOUNTS_PAYABLE` *(total paid)* | `PURCHASE_RETURNS` *(taxable)*, `GST_INPUT` *(tax)* | `supplier_return_quantity_guard` + `₹0` free qty |
| **Supplier Payment** | `lib/supplier-payments.ts:321-338` | `supplier_payment` | `draft.paymentDate` (IST) | `ACCOUNTS_PAYABLE` | `CASH_ON_HAND` *(cash)* / `BANK_CLEARING` *(non-cash)* | `0050` `supplier_payments_insert_guard` + immutable triggers |
| **Customer Credit Collection** | `lib/customer-credit-collections.ts:335-352` | `customer_credit_collection` | `draft.collectionDate` (IST) | `CASH_ON_HAND` *(cash)* / `BANK_CLEARING` *(non-cash)* | `ACCOUNTS_RECEIVABLE` | `0050` `customer_credit_collections_insert_guard` + immutable |
| **Inventory Adj / Cycle Count** | `lib/inventory-adjustments.ts:215-227, 381-392` | `inventory_adjustment` | `istDateString()` | Loss: `INVENTORY_SHRINKAGE` / Gain: `INVENTORY` | Loss: `INVENTORY` / Gain: `INVENTORY_ADJUSTMENT_GAIN` | `0041` immutable + reserved floor triggers |
| **Admin / Store Expense** | `lib/admin-expense.ts:55-62` | `expense` | `input.expenseDate` | `EXPENSE` | `CASH_ON_HAND` / `BANK_CLEARING` / `CASH_BANK` | `entity_sequences` atomic ID |
| **Opening Stock** | `app/api/inventory/route.ts:140-156` | — | — | **NONE (`0` ledger entries)** | **NONE (`0` ledger entries)** | Writes `stock_ledger` only |
| **Cold-Chain Quarantine** | `app/api/vendor/operations/route.ts:70-84` | — | — | **NONE** | **NONE** | Sets `quarantine_status` only |

### 2.2 Remaining Architectural Defects, Inconsistencies & Missing Postings (`CONFIRMED`)

Even after Stage 2B fixes, **nine structural blockers** prevent deriving a valid General Ledger or reliable Financial Statements directly from `ledger_entries`:

1. **Perpetual vs. Periodic Inventory Contradiction (`CONFIRMED`):**
   - `receivePurchaseOrder` debits `PURCHASES` (`lib/purchase-lifecycle.ts:363`) and `completeSupplierReturn` credits `PURCHASE_RETURNS` (`lib/supplier-returns.ts:215`), whereas `applyInventoryAdjustment` and `completeInventoryCount` (`lib/inventory-adjustments.ts:216,382`) adjust `INVENTORY` directly.
   - Neither online sales (`orders/[id]/tracking`) nor offline POS (`offline-pos.ts`) nor sales returns (`sales-returns.ts`) post `COGS` <-> `INVENTORY`, despite Stage 2B now snapshotting `cost_paise` on line items (`order_items`, `offline_sale_items`, `sales_return_items`).
   - Direct opening stock (`app/api/inventory/route.ts:140-156`) creates stock balances with **zero** `INVENTORY` / `OPENING_EQUITY` accounting entries. Consequently, `INVENTORY` in `ledger_entries` starts at `0`, drops negative on write-offs, and never ties to physical stock cost.
2. **Unsplit GST Codes Inadequate for Regular GST Taxpayer (`CONFIRMED`):**
   - Online order delivery (`tracking/route.ts:215`), online returns (`sales-returns.ts:378`), and standalone refunds (`payment-lifecycle.ts:551`) emit flat `'GST_PAYABLE'` instead of splitting `'CGST_PAYABLE'`, `'SGST_PAYABLE'`, `'IGST_PAYABLE'` (already calculated on `order_items` and `sales_returns`).
   - Purchases (`purchase-lifecycle.ts:374`) and supplier returns (`supplier-returns.ts:222`) emit flat `'GST_INPUT'` because `purchase_orders` lacks `supplier_gstin` comparison / state-level `cgst_paise` / `sgst_paise` / `igst_paise` split, **and** expenses (`expenses`) carry no vendor GSTIN or ITC split at all.
   - Zero distinction exists between **Eligible ITC**, **Provisional ITC (GSTR-2B pending)**, **Blocked ITC (Section 17(5))**, and **Section 17(5)(h) ITC reversals on damaged/expired stock write-offs**.
3. **Unresolved Settlement Balances (`CUSTOMER_REFUNDS`, `CASH_BANK`, `RAZORPAY_CLEARING`):**
   - **Offline POS cash/digital returns (`lib/sales-returns.ts:394`)** credit `CUSTOMER_REFUNDS`, but **no payout workflow exists** to debit `CUSTOMER_REFUNDS` and credit `CASH_ON_HAND` / `BANK_CLEARING`. Every counter return leaves an uncleared `CUSTOMER_REFUNDS` credit!
   - **COD delivery (`tracking/route.ts:207`)** still debits ambiguous `'CASH_BANK'` instead of `COD_RIDER_CLEARING` followed by cash remittance (`SA-002` / `D-15`).
   - **`RAZORPAY_CLEARING`** accumulates net receipts without gateway settlement payout entries (`BANK` Dr + `MDR_FEE` Dr + `FEE_GST_INPUT` Dr / `RAZORPAY_CLEARING` Cr).
   - **Pre-delivery cancellation audit record:** `beginFullOrderRefund` (`payment-lifecycle.ts:302`) inserts a `sales_returns` row for cancellation evidence; Stage 2C GST & sales reporting must exclude `delivery_status <> 'delivered'` `sales_returns` rows so cancelled advances are never treated as GSTR-1 Credit Notes.
4. **Zero DB Immutability, Balance, CoA, or Period Constraints on `ledger_entries` (`TF-021`):**
   - Confirmed via `drizzle/0024_public_lilith.sql:157-173` and trigger search across `0024`–`0050`: `ledger_entries` has **zero** `no_update`, `no_delete`, `debit >= 0`, CoA foreign-key, period lock, or multi-line balance triggers (only `offline_sale_events_completed_guard` in `0044`/`0045` checks single-sale balance).
5. **Unbounded Entity Boundary (`vendor` vs `platform`) & Legacy Code Drift:**
   - `ledger_entries.vendor_id` is nullable (`admin-expense.ts` uses `NULL` for platform expenses), while Razorpay collections carry `vendor_id = o.vendor_id`. Multi-store vs platform marketplace clearing (`vendor_bank_accounts`, platform commission) is unmodeled.
   - `app/api/vendor/suppliers/route.ts` and `[id]/route.ts` still query `IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')` for pre-Stage-2B rows; fallback `'CASH_BANK'` persists in `admin-expense.ts:15`.
6. **Non-Reversible Expenses & Missing Accrual/GST Validation:** `postAdminExpense` accepts client-provided `expenseDate` without period validation, treats `expense_head` as free text mapped to one generic `'EXPENSE'` code, and lacks a journal reversal workflow.
7. **Untaxed Online Delivery Fee (`orders/route.ts:238`):** Delivery fee (`0` / `2500` / `3900` paise) has `0` GST applied; regular GST treatment on ancillary delivery requires statutory confirmation.
8. **Standalone Goodwill Refund GST Ambiguity (`payment-lifecycle.ts:551`):** Reverses proportional `GST_PAYABLE` on `total_paise` even when delivery fee had 0 tax (slight denominator distortion if `delivery_fee_paise > 0`), and assumes Section 34 Credit Note eligibility without physical goods return.
9. **Historical Data Discontinuity:** Historical pre-Stage-2B rows lack `cost_paise`, `free_quantity`, and clean subledgers; zero opening balances exist for Cash, Bank, AR, AP, Inventory, GST, or Owner Equity.

---

## 3. Proposed Stage 2C General Ledger Architecture

### 3.1 Core Structural Components (Detailed in Companion Documents)
- **Structured Chart of Accounts ([STAGE-2C-CHART-OF-ACCOUNTS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-CHART-OF-ACCOUNTS.md)):** Hierarchical `1000–5999` numeric CoA covering all 15 accounting categories with explicit `entity_scope` (`vendor | platform | both`), `is_group`, `normal_balance`, subledger `control_subledger`, and full 23-code migration map from Stage 2B.
- **Normalized GL Schema & Triggers ([STAGE-2C-DATABASE-DESIGN.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-DATABASE-DESIGN.md)):** Replaces free-text `ledger_entries` with `chart_of_accounts`, `accounting_periods`, `journal_entries`, `journal_entry_lines`, `journal_entry_sources`, `accounting_audit_log`, plus `opening_balances`, `gst_tax_ledger`, and operational clearing tables (`razorpay_settlements`, `cod_remittances`, `refund_payouts`).
- **Two-Phase Commit Balance Strategy (D1 SQLite & PostgreSQL Ready):** Because SQLite lacks deferred multi-row commit triggers, every posting opens `journal_entries` with `status = 'draft'`, inserts all lines + source/tax rows inside one `db.batch()`, and atomically updates `status = 'posted'` guarded by a SQLite `BEFORE UPDATE` trigger enforcing `SUM(debit_paise) == SUM(credit_paise) > 0`, valid period status (`open` or authorized `soft_closed`), active non-group CoA accounts matching `entity_scope`, and required control-account `party_id`. Once `posted`, triggers block all mutations except linking one balanced reversal journal (`reverses_journal_id`).

### 3.2 Regular GST Taxpayer Accounting Architecture
- **Output GST (`2310 CGST`, `2320 SGST`, `2330 IGST`):** Both online (`orders`, `tax_invoices`) and POS (`offline_sales`) post exact CGST/SGST/IGST output legs. Sales returns under Section 34 (excluding pre-delivery order cancellations) post exact pro-rated reversals from `sales_return_items`.
- **Input GST ITC (`1511 CGST`, `1512 SGST`, `1513 IGST` + `152x Provisional` + `5910 Blocked`):**
  - Determined strictly from verified `supplier.gst_number` vs `vendor.gst_number` + Place of Supply.
  - Validation gate blocks ITC for unregistered/composition suppliers and `Section 17(5)` blocked expense categories (`5910`).
  - Supports **Rule 37** (180-day unpaid AP tracking), **Section 17(5)(h)** (ITC reversal `5130` Dr / `151x` Cr when ITC-availed goods are written off as damaged/expired/lost), and monthly **GSTR-3B utilization settlement** following statutory `Section 49(5)` set-off hierarchy (`IGST -> IGST, CGST/SGST`; `CGST -> CGST, IGST`; `SGST -> SGST, IGST`).

---

## 4. Phase 5 — Financial Statements & Reports Specification

Every statement queries exclusively **`journal_entries` (`status IN ('posted', 'reversed')` + their reversal entries, filtered strictly by `vendor_id` or `entity_scope = 'platform'`) joined to `journal_entry_lines` and `chart_of_accounts`**. No report may directly mix unposted drafts or legacy pre-cutover ad-hoc strings.

| # | Financial Report | Primary Source Accounts / Tables | Core Calculation & Sign Convention | Date Filter Basis (`IST YYYY-MM-DD`) | Reconciliation Rule(s) |
| :-: | --- | --- | --- | --- | --- |
| **1** | **General Ledger** | `journal_entry_lines` + `journal_entries` + `chart_of_accounts` | Opening Balance (`< dateFrom`) + chronological running balance per `account_id`: Asset/Exp `+ Dr - Cr`; Liab/Eq/Rev `+ Cr - Dr`. | `[dateFrom .. dateTo]` + prior opening `< dateFrom` | Closing Balance per account **equals** Trial Balance Ending Balance for `dateTo`. |
| **2** | **Journal Register** | `journal_entries` + `journal_entry_lines` + `journal_entry_sources` | Chronological list of posted/reversed journals (`journal_number`, `entry_type`, `narration`, `source_table:source_id`, Dr/Cr lines). | `entry_date BETWEEN dateFrom AND dateTo` | Every single journal satisfies `total_debit_paise == total_credit_paise > 0`. |
| **3** | **Trial Balance** | `journal_entry_lines` + `chart_of_accounts` grouped by `account_id` | Shows Opening Dr/Cr (`< dateFrom`), Period Movement Dr/Cr (`[dateFrom..dateTo]`), and Closing Net Dr/Cr (`<= dateTo`). | Cumulative through `dateTo` (with period columns) | $\sum \text{Opening Dr} = \sum \text{Opening Cr}$, $\sum \text{Period Dr} = \sum \text{Period Cr}$, $\sum \text{Closing Dr} = \sum \text{Closing Cr}$. |
| **4** | **Profit & Loss Statement (P&L)** | `chart_of_accounts` where `account_type IN ('revenue', 'expense')` | `Gross Sales (4110+4120)` `- Sales Returns (4210+4220)` `= Net Revenue` `+ Other Income (4300)` `- COGS (5011)` `= Gross Profit` `- Inventory Losses/Reversals (5100)` `- OPEX & Finance (5200+5300)` `- Non-Creditable (5900)` `= Net Profit / (Loss)` (all tax-exclusive). | `entry_date BETWEEN dateFrom AND dateTo` (`period_close` journals excluded from operational P&L view!) | `Net Profit` equals the exact current-period earnings plug added to `Equity` on the `dateTo` Balance Sheet. |
| **5** | **Balance Sheet (`A-BAL-01`)** | `chart_of_accounts` where `account_type IN ('asset', 'liability', 'equity')` + Current Period P&L | `Assets (1000 net of 1390)` `=` `Liabilities (2000)` `+ Equity (3010 + 3020 + 3030 - 3090 + Unclosed Net Profit)`. | Cumulative `entry_date <= asOfDate` | **Fundamental Identity:** $\text{Total Assets} \equiv \text{Total Liabilities} + \text{Total Equity}$ to exact 0 paise variance. |
| **6** | **Cash Flow Statement** | Indirect from P&L + Δ Working Capital (`11xx, 12xx, 13xx, 15xx, 20xx, 21xx, 23xx`) **AND** Direct classification of `1011–1013` cash/bank lines by `source_table`/`entry_type` | **Operating:** Net Profit + Non-Cash (`5110/5120`) + ΔAR + ΔInventory + ΔGST + ΔAP/Advances; **Investing/Financing:** ΔCapital/Drawings (`3010/3090`). | Period `[dateFrom .. dateTo]` | `Opening Cash/Bank (1011–1013)` `+ Net Cash Flow` **equals** Balance Sheet Cash/Bank as of `dateTo`. |
| **7** | **GST Input & Output Summary (GSTR-1 / 2B / 3B)** | `gst_tax_ledger` reconciled with GL accounts `1511–1513`, `1521–1523`, `1590`, `2310–2330`, `2390` | Output (`2310/2320/2330` sales less Sec 34 Credit Notes) vs Input (`1511/1512/1513` eligible less Sec 17(5)(h)/Rule 37 reversals) -> Net IGST/CGST/SGST Payable or ITC Carryforward after `Section 49(5)` offset. | Tax period (`document_date` & `entry_date` in `[from..to]`) | Net CGST/SGST/IGST ledger activity **equals** `gst_tax_ledger` sums by `direction` & `itc_eligibility` (`0` unlinked variance). |
| **8** | **Accounts Receivable (AR Aging)** | `1210` control GL + `offline_sales ('credit')`, `sales_returns`, `customer_credit_collections` | Invoice net due (`total - returns - collections`) bucketed into `0–30`, `31–60`, `61–90`, `90+` days past `saleDate`. | `asOfDate` (`entry_date <= asOfDate`) | `SUM(customer open balances)` **must equal** GL balance of account `1210` (`ACCOUNTS_RECEIVABLE`). |
| **9** | **Accounts Payable (AP Aging)** | `2011` control GL + `purchase_orders`, `supplier_returns`, `supplier_payments` | Invoice net due (`received_value - returns - payments`) bucketed `0–30`, `31–60`, `61–90`, `90+` days past `invoice_date` + **Rule 37 >180-day ITC flag**. | `asOfDate` (`entry_date <= asOfDate`) | `SUM(supplier open balances)` **must equal** GL balance of account `2011` (`ACCOUNTS_PAYABLE`) *(once partial GRNs vs PO headers align)*. |
| **10** | **Inventory Valuation Report** | `1310` & `1320` GL + `pharmacy_inventory` + `stock_ledger` | Batch paid-unit valuation (`SUM(paid_qty * cost)`), separated into Saleable (`1310`) vs Quarantined/Expired (`1320`), showing `free_quantity` count at `₹0` cost. | `asOfDate` (inventory balance + `stock_ledger` movement backout) | `SUM(active batch paid cost)` **must equal** `1310` + `1320` GL balance to 0 paise. |

### 4.1 Explicit Prerequisites for a Reliable Opening Balance Sheet (`A-BAL-01`)
Before any Balance Sheet can be asserted as accurate (or `A-BAL-01` marked Implemented):
1. **Verified Opening Balances (`opening_balances`)** for a fixed cutover date `T0` attested by the pharmacy owner / Chartered Accountant (Cash counter count, Bank reconciliation balances, verified physical batch inventory + unit cost, confirmed AR/AP aging schedules, GST portal Electronic Credit & Cash Ledger closing balances, and Owner Capital `3010`) — **never fabricated**.
2. **Perpetual Inventory + COGS Cutover:** Historical periodic `'PURCHASES'` / `'PURCHASE_RETURNS'` stopped and `1310`/`5011` live on all receipts, sales, returns, and write-offs.
3. **Complete Clearing Account Loops:** Counter refund payout (`2120` -> `1011`/`1013`), COD rider remittance (`1120` -> `1011`/`1012`), and Razorpay payout settlement (`1110` -> `1012` + `5310`) operational.
4. **Closed-Loop Accounting Period Control:** Open `accounting_periods` starting `T0` with Trial Balance equality enforced by DB triggers.

---

## 5. Accounting Policy Decisions (`OD-01`–`OD-06`) & Stage 2C Phased Rollout

On `27 November 2026`, the business owner recorded official core policy decisions (`DECIDED` / `PARTIALLY DECIDED` / `PENDING CA APPROVAL` — detailed in [STAGE-2C-OPEN-DECISIONS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-OPEN-DECISIONS.md), [STAGE-2C-DECISION-IMPACT-ANALYSIS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C-DECISION-IMPACT-ANALYSIS.md), and [STAGE-2C.2-IMPLEMENTATION-PLAN.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C.2-IMPLEMENTATION-PLAN.md)):
1. **`OD-01` (Inventory Costing):** **Option A — Paid-First Costing** selected (`free_quantity` at `₹0`); FEFO multi-batch ordering confirmation recommended.
2. **`OD-02` (COD Cash Custody):** **Delivery Agent Collection -> Company Deposit** (`1120` rider custody separate from `1012` bank cash until verified); deposit cadence & shortage resolution open for Owner.
3. **`OD-03` (Razorpay Settlement):** **Company Razorpay Account** (`platform` `1110` / `5310` / `1012`), URMed bears MDR & fee GST (**never** allocated to pharmacies).
4. **`OD-04` (Accounting Cutover):** **Opening Balances Only** from agreed cutover `T0` (`opening_balances`, zero historical backfill); exact `T0` & balances `PENDING CA APPROVAL`.
5. **`OD-05` (Period Reopening):** **Company Owner / Admin Only** with mandatory reason & immutable `accounting_audit_log`; soft-close roles & Retained Earnings close cadence open.
6. **`OD-06` (GST Policy):** **Basic GST Ledger Now; Defer Detailed ITC Eligibility & Utilization Automation** until CA sign-off (`152x` Provisional vs `151x` Eligible preserved).

### Stage 2C Rollout Sequence
- **Stage 2C.1 (Completed):** Migration `0051`, 8 GL tables, 76 CoA rows, `accounting_periods`, `lib/gl-posting.ts`, `18` triggers, RBAC, and foundation APIs ([STAGE-2C.1-GL-FOUNDATION-IMPLEMENTATION-REPORT.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C.1-GL-FOUNDATION-IMPLEMENTATION-REPORT.md)).
- **Stage 2C.2 (Planned — Awaiting Owner Approval):** Integrate Purchases/Suppliers/Basic GST, Inventory/COGS, Sales/Refunds, COD Custody, Company Razorpay Settlement, and CA-attested Cutover ([STAGE-2C.2-IMPLEMENTATION-PLAN.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C.2-IMPLEMENTATION-PLAN.md)).
- **Stage 2C.3 (Deferred):** Financial Statements (`Trial Balance`, `P&L`, `Balance Sheet` `A-BAL-01`, `Cash Flow`, GST summaries) strictly after cutover reconciliation.

---

## 6. Strict Read-Only Compliance Confirmation

Per Stage 2C instructions:
- **No application source code (`app/`, `lib/`, `worker/`, `db/schema.ts`) was modified.**
- **No Drizzle SQL migrations (`drizzle/*.sql`) or `_journal.json` were created or edited.**
- **No database records or financial balances were modified or fabricated.**
- **No financial statement UI screens or PostgreSQL migration changes were implemented.**
