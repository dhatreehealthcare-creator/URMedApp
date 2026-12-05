# URMedApp — Stage 2C Chart of Accounts Design (`Regular GST Taxpayer`)

> **Date:** 2026-11-27
> **Stage:** 2C — General Ledger Architecture & Accounting Design Audit (**Design Only — No Code or DB Changes**)
> **Confirmed Policy Baseline:** URMed operates as a **Regular GST taxpayer** (`CGST`, `SGST`, `IGST` Output Liability & eligible Input Tax Credit `ITC`), with integer `INR` paise precision and strict entity scoping (`vendor` pharmacy stores vs `platform` corporate entity).

---

## 1. Account Taxonomy & Structural Rules

Every account in `chart_of_accounts` belongs to one of five core classes (`account_type`) and obeys a deterministic normal balance (`normal_balance`):

| Class Code Range | `account_type` | `normal_balance` | Financial Statement Presentation |
| --- | --- | --- | --- |
| `1000–1999` | `asset` | `debit` | Balance Sheet — Assets (Current Cash, Clearing, Receivables, Inventory, GST ITC Receivable) |
| `2000–2999` | `liability` | `credit` | Balance Sheet — Liabilities (Payables, Customer Advances/Refunds, GST Output Liability, Rider/Payout Liabilities) |
| `3000–3999` | `equity` | `credit` | Balance Sheet — Equity (Owner Capital, Opening Balance Equity, Retained Earnings, Current Earnings) |
| `4000–4999` | `revenue` | `credit` *(except `42xx` Sales Returns = `debit`)* | Profit & Loss — Operating Revenue, Contra-Revenue (`4200`), Other Income (`4300`) |
| `5000–5999` | `expense` | `debit` *(except `5140` / `5310` gain offsets = `credit`)* | Profit & Loss — COGS (`50xx`), Inventory Loss/Variance (`51xx`), Operating & Gateway Expenses (`52xx–59xx`) |

### Coverage of All 15 Required Domains

| Required Category (#) | Primary Account Code(s) | Summary / Control Parents |
| --- | --- | --- |
| **1. Assets** | `1000–1999` | `1000`, `1100`, `1200`, `1300`, `1400`, `1500` |
| **2. Liabilities** | `2000–2999` | `2000`, `2100`, `2200`, `2300`, `2400` |
| **3. Equity** | `3000–3999` | `3000` |
| **4. Revenue** | `4000–4199` | `4000`, `4100` |
| **5. Sales Returns** | `4200–4299` | `4200` (Contra-Revenue) |
| **6. Direct Costs / COGS** | `5000–5199` | `5000`, `5100` |
| **7. Operating Expenses** | `5200–5899` | `5200`, `5300`, `5400`, `5500` |
| **8. Other Income & Expenses** | `4300–4399`, `5900–5999` | `4300`, `5900` |
| **9. GST Input Tax Credit** | `1500–1599` | `1510–1512` (Eligible), `1520–1522` (Provisional/2B Pending), `5910` (Blocked ITC Expensed) |
| **10. GST Output Liability** | `2300–2399` | `2310` (`CGST`), `2320` (`SGST`), `2330` (`IGST`), `2390` (Electronic Credit/Cash Ledger Offset) |
| **11. Payment Gateway Clearing** | `1110–1139` | `1110` (`RAZORPAY_CLEARING`), `1120` (`COD_RIDER_CLEARING`) |
| **12. Customer Advances** | `2110` | `2110` (`CUSTOMER_ADVANCES` — Unearned prepaid receipts) |
| **13. Accounts Receivable** | `1200–1299` | `1210` (`ACCOUNTS_RECEIVABLE` — Customer Credit POS Control) |
| **14. Accounts Payable** | `2000–2099` | `2010` (`ACCOUNTS_PAYABLE` — Trade Suppliers Control), `2020` (`EXPENSE_PAYABLE`) |
| **15. Inventory** | `1300–1399` | `1310` (`INVENTORY_MERCHANDISE`), `1320` (`INVENTORY_QUARANTINE`), `1390` (Valuation Impairment Reserve) |

---

## 2. Proposed Master Chart of Accounts (`chart_of_accounts`)

*(Legend: `is_group = 1` indicates header/rollup account that cannot receive direct journal lines; `control_type` marks accounts reconciled against operational subledgers; `entity_scope` = `vendor` | `platform` | `both`.)*

| Code | Parent Code | Account Name | Type | Sub-Type | Normal Balance | Group? | Scope | Control / Subledger |
| --- | --- | --- | --- | --- | --- | :---: | --- | --- |
| `1000` | `NULL` | Assets | `asset` | `header` | `debit` | Yes | `both` | — |
| `1010` | `1000` | Cash and Bank Balances | `asset` | `cash_group` | `debit` | Yes | `both` | — |
| `1011` | `1010` | Cash on Hand (Store Counter / Petty Cash) | `asset` | `cash` | `debit` | No | `both` | Counter / Cash Drawer |
| `1012` | `1010` | Bank Current Account (Settled Funds) | `asset` | `bank` | `debit` | No | `both` | Bank Statement |
| `1013` | `1010` | Bank Clearing (UPI / Card / NEFT / Cheque In-Transit) | `asset` | `bank_clearing` | `debit` | No | `both` | Settlement Batch |
| `1100` | `1000` | Payment & Delivery Clearing Assets | `asset` | `clearing_group` | `debit` | Yes | `both` | — |
| `1110` | `1100` | Razorpay Payment Gateway Clearing | `asset` | `gateway_clearing` | `debit` | No | `both` | `orders` / `payment_refunds` / `razorpay_settlements` |
| `1120` | `1100` | COD Cash-in-Transit (Rider Custody Receivable) | `asset` | `cod_clearing` | `debit` | No | `both` | `delivery_assignments` / `cod_remittances` |
| `1200` | `1000` | Receivables | `asset` | `ar_group` | `debit` | Yes | `vendor` | — |
| `1210` | `1200` | Accounts Receivable — Customer POS Credit | `asset` | `accounts_receivable` | `debit` | No | `vendor` | `offline_sales` (`credit`) + `customer_credit_collections` |
| `1220` | `1200` | Supplier Debit / Overpayment Receivable | `asset` | `supplier_receivable` | `debit` | No | `vendor` | Future supplier credit notes above PO balance |
| `1300` | `1000` | Merchandise Inventory | `asset` | `inventory_group` | `debit` | Yes | `vendor` | — |
| `1310` | `1300` | Inventory — Saleable Pharmacy Stock (At Paid Cost) | `asset` | `inventory` | `debit` | No | `vendor` | `pharmacy_inventory` (`quarantine_status = 'available'`) |
| `1320` | `1300` | Inventory — Quarantined / Damaged / Expired Stock (Pending Disposition) | `asset` | `inventory_quarantine` | `debit` | No | `vendor` | `pharmacy_inventory` (`quarantine_status <> 'available'`) |
| `1390` | `1300` | Allowance for Expired & Damaged Stock Impairment | `asset` | `inventory_reserve` | `credit` | No | `vendor` | Contra-asset (`stock_loss` valuation reserve) |
| `1500` | `1000` | GST Input Tax Credit & Indirect Tax Assets | `asset` | `gst_input_group` | `debit` | Yes | `both` | — |
| `1510` | `1500` | Eligible GST Input Tax Credit (Claimable ITC) | `asset` | `gst_input_eligible` | `debit` | Yes | `both` | — |
| `1511` | `1510` | CGST Input Tax Credit Receivable | `asset` | `cgst_input` | `debit` | No | `both` | `purchase_receipt_items` / `gst_tax_lines` |
| `1512` | `1510` | SGST Input Tax Credit Receivable | `asset` | `sgst_input` | `debit` | No | `both` | `purchase_receipt_items` / `gst_tax_lines` |
| `1513` | `1510` | IGST Input Tax Credit Receivable | `asset` | `igst_input` | `debit` | No | `both` | `purchase_receipt_items` / `gst_tax_lines` |
| `1520` | `1500` | Provisional / Unmatched Input GST (Pending GSTR-2B / 180-Day Validation) | `asset` | `gst_input_provisional` | `debit` | Yes | `both` | — |
| `1521` | `1520` | CGST Input Provisional | `asset` | `cgst_input_provisional` | `debit` | No | `both` | GSTR-2B reconciliation queue |
| `1522` | `1520` | SGST Input Provisional | `asset` | `sgst_input_provisional` | `debit` | No | `both` | GSTR-2B reconciliation queue |
| `1523` | `1520` | IGST Input Provisional | `asset` | `igst_input_provisional` | `debit` | No | `both` | GSTR-2B reconciliation queue |
| `1590` | `1500` | Electronic Cash Ledger Balance (GST Portal Deposit) | `asset` | `gst_cash_ledger` | `debit` | No | `both` | GST Challan PMT-06 payments |
| `2000` | `NULL` | Liabilities | `liability` | `header` | `credit` | Yes | `both` | — |
| `2010` | `2000` | Trade & Operating Payables | `liability` | `ap_group` | `credit` | Yes | `both` | — |
| `2011` | `2010` | Accounts Payable — Trade Suppliers | `liability` | `accounts_payable` | `credit` | No | `vendor` | `purchase_orders`, `supplier_returns`, `supplier_payments` |
| `2012` | `2010` | Accrued Expenses & Service Vendors Payable | `liability` | `expense_payable` | `credit` | No | `both` | Unpaid expense bills / gateway invoice accruals |
| `2100` | `2000` | Customer Liabilities & Unearned Revenue | `liability` | `customer_liability_group` | `credit` | Yes | `vendor` | — |
| `2110` | `2100` | Customer Advances & Prepaid Order Deposits | `liability` | `customer_advances` | `credit` | No | `vendor` | `orders` (`captured_at IS NOT NULL AND delivered_at IS NULL`) |
| `2120` | `2100` | Customer Refunds Payable (Approved Return Pending Cash/Gateway Payout) | `liability` | `customer_refunds` | `credit` | No | `vendor` | `sales_returns`, `payment_refunds`, `refund_payouts` |
| `2200` | `2000` | Inter-Entity Platform / Vendor Settlement Clearing | `liability` | `settlement_clearing` | `credit` | No | `both` | Marketplace payout settlement (`vendor_id` vs `platform`) |
| `2300` | `2000` | GST Output Tax Liabilities | `liability` | `gst_output_group` | `credit` | Yes | `both` | — |
| `2310` | `2300` | CGST Output Liability | `liability` | `cgst_output` | `credit` | No | `both` | `tax_invoices`, `sales_returns`, `orders` |
| `2320` | `2300` | SGST Output Liability | `liability` | `sgst_output` | `credit` | No | `both` | `tax_invoices`, `sales_returns`, `orders` |
| `2330` | `2300` | IGST Output Liability | `liability` | `igst_output` | `credit` | No | `both` | `tax_invoices`, `sales_returns`, `orders` |
| `2390` | `2300` | GST Net Liability Settled / GSTR-3B Offset Clearing | `liability` | `gst_settlement` | `credit` | No | `both` | Monthly GSTR-3B filing & ITC cross-utilization journal |
| `2400` | `2000` | Statutory & Payroll Deductions Payable (TDS / GST TDS) | `liability` | `statutory_payable` | `credit` | No | `both` | Future statutory withholding |
| `3000` | `NULL` | Equity | `equity` | `header` | `credit` | Yes | `both` | — |
| `3010` | `3000` | Owner's Capital / Share Capital | `equity` | `capital` | `credit` | No | `both` | Capital injection & entity incorporation |
| `3020` | `3000` | Opening Balance Equity (Cutover Clearing Account) | `equity` | `opening_balance_equity` | `credit` | No | `both` | Used strictly at cutover (`opening_balances`), closed/reclassified to `3010`/`3030` once verified |
| `3030` | `3000` | Retained Earnings (Prior Closed Periods) | `equity` | `retained_earnings` | `credit` | No | `both` | Period-end close journal (`period_close`) |
| `3090` | `3000` | Owner Drawings / Distributions | `equity` | `drawings` | `debit` | No | `vendor` | Partner/proprietor withdrawals |
| `4000` | `NULL` | Revenue | `revenue` | `header` | `credit` | Yes | `both` | — |
| `4100` | `4000` | Pharmaceutical Sales Revenue (Tax-Exclusive) | `revenue` | `sales_group` | `credit` | Yes | `vendor` | — |
| `4110` | `4100` | Online Pharmacy Sales | `revenue` | `sales_online` | `credit` | No | `vendor` | `orders` (`delivered`), `tax_invoices` (`online_order`) |
| `4120` | `4100` | Counter POS Retail Sales | `revenue` | `sales_offline` | `credit` | No | `vendor` | `offline_sales`, `tax_invoices` (`offline_sale`) |
| `4200` | `4000` | Sales Returns & Allowances (Contra-Revenue, Tax-Exclusive) | `revenue` | `sales_returns_group` | `debit` | Yes | `vendor` | — |
| `4210` | `4200` | Sales Returns — Online Delivered Orders | `revenue` | `sales_returns_online` | `debit` | No | `vendor` | `sales_returns` (`source_type='online'` & delivered) + post-delivery standalone refunds |
| `4220` | `4200` | Sales Returns — Counter POS Sales | `revenue` | `sales_returns_offline` | `debit` | No | `vendor` | `sales_returns` (`source_type='offline'`) |
| `4300` | `4000` | Other Operating Income | `revenue` | `other_income_group` | `credit` | Yes | `both` | — |
| `4310` | `4300` | Delivery Fee Income (Tax-Exclusive) | `revenue` | `delivery_income` | `credit` | No | `vendor` | `orders.delivery_fee_paise` |
| `4320` | `4300` | Purchase Cash Discounts / Supplier Rebates | `revenue` | `purchase_discounts` | `credit` | No | `vendor` | Future supplier credit notes / volume rebates |
| `4330` | `4300` | Inventory Cycle-Count Gain / Rounding Gain | `revenue` | `other_gain` | `credit` | No | `both` | Positive cycle-count variance & rounding tolerances |
| `5000` | `NULL` | Direct Costs & Expenses | `expense` | `header` | `debit` | Yes | `both` | — |
| `5010` | `5000` | Cost of Goods Sold (COGS) | `expense` | `cogs_group` | `debit` | Yes | `vendor` | — |
| `5011` | `5010` | COGS — Medicines & Healthcare Products | `expense` | `cogs` | `debit` | No | `vendor` | `order_items.cost_paise`, `offline_sale_items.cost_paise`, `sales_return_items.cost_paise` |
| `5019` | `5010` | Legacy Periodic Purchases Clearing (Stage 2B Transition Only — Zero Balance Once Perpetual Backfilled) | `expense` | `purchases_legacy` | `debit` | No | `vendor` | Legacy `PURCHASES` / `PURCHASE_RETURNS` migration bridge |
| `5100` | `5000` | Inventory Shrinkage, Expiry & Write-Offs | `expense` | `shrinkage_group` | `debit` | Yes | `vendor` | — |
| `5110` | `5100` | Inventory Shrinkage & Damaged Stock Loss | `expense` | `shrinkage_loss` | `debit` | No | `vendor` | `inventory_adjustments` (`quantity_delta < 0`) |
| `5120` | `5100` | Inventory Expiry & Quarantine Write-Off | `expense` | `expiry_loss` | `debit` | No | `vendor` | Expired / excursion quarantine destruction |
| `5130` | `5100` | Reversed ITC Expense on Written-Off Goods (Section 17(5)(h)) | `expense` | `itc_reversal_loss` | `debit` | No | `vendor` | Mandatory GST ITC reversal on destroyed/lost/expired stock |
| `5200` | `5000` | Operating & Administrative Expenses | `expense` | `opex_group` | `debit` | Yes | `both` | — |
| `5210` | `5200` | Store Rent & Utilities | `expense` | `rent_utilities` | `debit` | No | `both` | `expenses` (`expense_head` mapped) |
| `5220` | `5200` | Salaries, Pharmacist Stipends & Staff Costs | `expense` | `payroll` | `debit` | No | `both` | `expenses` |
| `5230` | `5200` | Logistics, Delivery & Packaging Expense | `expense` | `logistics_expense` | `debit` | No | `both` | `expenses` |
| `5240` | `5200` | Software, Cloud & Infrastructure Hosting | `expense` | `tech_expense` | `debit` | No | `both` | `expenses` |
| `5250` | `5200` | General Administrative & Miscellaneous Operating Expense | `expense` | `admin_expense` | `debit` | No | `both` | Default unmapped `expenses` fallback |
| `5300` | `5000` | Payment Gateway & Banking Charges | `expense` | `finance_group` | `debit` | Yes | `both` | — |
| `5310` | `5300` | Razorpay Payment Gateway MDR & Transaction Fees | `expense` | `gateway_fees` | `debit` | No | `both` | `razorpay_settlements` |
| `5320` | `5300` | COD Cash Shortage / Unrecoverable Rider Variance | `expense` | `cash_variance` | `debit` | No | `both` | `cod_remittances` shortage write-off |
| `5900` | `5000` | Other Non-Creditable / Non-Operating Expenses | `expense` | `other_expense_group` | `debit` | Yes | `both` | — |
| `5910` | `5900` | Ineligible / Blocked GST Input Tax (Section 17(5) / Rule 42-43) | `expense` | `blocked_itc_expense` | `debit` | No | `both` | Purchase/expense lines where ITC is statutorily disallowed |
| `5920` | `5900` | GST Interest, Late Fees & Penalties | `expense` | `tax_penalties` | `debit` | No | `both` | Non-deductible / non-creditable statutory interest |
| `5990` | `5900` | Penny Rounding & Tax Allocation Variance | `expense` | `rounding` | `debit` | No | `both` | Immaterial rounding variance (<= ₹1) |

*(Note: Sub-accounts under `52xx` (`5210–5250`) can be extended without schema migration via `chart_of_accounts` inserts; expense `expense_head` taxonomy in `expenses` should enforce an explicit allowlist or foreign-key CoA mapping in Stage 2C instead of unvalidated free text.)*

---

## 3. Mapping Existing Stage 2B `account_code` Identifiers to Stage 2C CoA

All **23 distinct `account_code` string literals** observed in the Stage 2B codebase (21 actively written in Stage 2B services + 2 legacy compatibility references `SUPPLIER_PAYABLE` and `CASH_BANK` fallback) map deterministically into the proposed Stage 2C Chart of Accounts:

| Current Stage 2B `account_code` | Current Emitter(s) in Repository | Target Stage 2C Code | Target Account Name | Migration / Structural Action Needed |
| --- | --- | --- | --- | --- |
| `CASH_ON_HAND` | `lib/offline-pos.ts`, `lib/customer-credit-collections.ts`, `lib/supplier-payments.ts`, `lib/admin-expense.ts` | `1011` | Cash on Hand | Direct 1:1 mapping (`1011`). |
| `BANK_CLEARING` | `lib/offline-pos.ts`, `lib/customer-credit-collections.ts`, `lib/supplier-payments.ts`, `lib/admin-expense.ts` | `1013` *(or `1012` post-settlement)* | Bank Clearing (UPI/Card/NEFT/Cheque) | Map clearing receipts/payments to `1013`; bank feed sweep moves net settled funds to `1012`. |
| `CASH_BANK` | `app/api/orders/[id]/tracking/route.ts:207` (COD deliver), `lib/admin-expense.ts:15` (fallback) | **Split:** `1120` *(COD)* / `1012` *(Bank)* | COD Rider Cash-in-Transit (`1120`) / Bank Current (`1012`) | **Deprecate.** Separate COD rider custody (`1120`) from actual bank settlement (`1012`) and disallow uncategorized fallback modes in `admin-expense.ts`. |
| `RAZORPAY_CLEARING` | `lib/inventory-reservations.ts`, `lib/payment-lifecycle.ts` | `1110` | Razorpay Payment Gateway Clearing | Direct 1:1 mapping (`1110`); add payout sweep into `1012` + `5310` fees + `1511–1513` fee ITC. |
| `ACCOUNTS_RECEIVABLE` | `lib/offline-pos.ts`, `lib/sales-returns.ts`, `lib/customer-credit-collections.ts` | `1210` | Accounts Receivable — Customer POS Credit | Direct 1:1 mapping (`1210`) with mandatory `party_type = 'customer'`, `party_id = customer_profile_id`. |
| `INVENTORY` | `lib/inventory-adjustments.ts:216,382` | `1310` *(and `1320` for quarantine)* | Inventory — Saleable Pharmacy Stock | **Fix Perpetual Model:** Debit `1310` on purchases/opening stock/returns; credit `1310` on COGS & supplier returns; reclassify damaged/expired into `1320`/`5120`. |
| `PURCHASES` | `lib/purchase-lifecycle.ts:363` | `1310` *(Perpetual)* / `5019` *(Legacy bridge)* | Inventory (`1310`) *(legacy: `5019`)* | **Convert GRN from Periodic (`PURCHASES`) to Perpetual (`1310` `INVENTORY`)** so GRN + Shrinkage + COGS live cleanly inside one asset/expense cycle. |
| `PURCHASE_RETURNS` | `lib/supplier-returns.ts:215` | `1310` / `1320` *(Perpetual)* / `5019` *(Legacy)* | Inventory (`1310`/`1320`) | Under perpetual inventory, returning stock to supplier directly credits `1310` (or `1320` if quarantined) at original cost (`purchase_price_paise`); any supplier price variance goes to `4320`/`5990`. |
| `GST_INPUT` | `lib/purchase-lifecycle.ts:374`, `lib/supplier-returns.ts:222` | `1511`, `1512`, `1513` *(or `1521–1523` / `5910`)* | CGST / SGST / IGST Input Tax Credit | **Split required:** Derive intrastate vs interstate from `vendor.gst_number` + `supplier.gst_number`/Place of Supply into `1511`+`1512` or `1513` (and provisional `152x` or blocked `5910` per eligibility decision). |
| `CUSTOMER_ADVANCES` | `lib/inventory-reservations.ts`, `app/api/orders/[id]/tracking/route.ts`, `lib/payment-lifecycle.ts` | `2110` | Customer Advances & Prepaid Order Deposits | Direct 1:1 mapping (`2110`). |
| `CUSTOMER_REFUNDS` | `lib/sales-returns.ts`, `lib/payment-lifecycle.ts` | `2120` | Customer Refunds Payable | Direct 1:1 mapping (`2120`) + **add counter cash/bank payout entry** (`2120` Dr / `1011` or `1013` Cr) for POS returns! |
| `ACCOUNTS_PAYABLE` | `lib/purchase-lifecycle.ts`, `lib/supplier-returns.ts`, `lib/supplier-payments.ts` | `2011` | Accounts Payable — Trade Suppliers | Direct 1:1 mapping (`2011`) with mandatory `party_type = 'supplier'`, `party_id = supplier_id`. |
| `SUPPLIER_PAYABLE` | Legacy pre-Stage-2B rows queried in `app/api/vendor/suppliers/route.ts` & `[id]/route.ts` | `2011` | Accounts Payable — Trade Suppliers | Historical cleanup backfill maps all `SUPPLIER_PAYABLE` rows to `2011`. |
| `CGST_PAYABLE` | `lib/offline-pos.ts`, `lib/sales-returns.ts` (offline) | `2310` | CGST Output Liability | Direct 1:1 mapping (`2310`). |
| `SGST_PAYABLE` | `lib/offline-pos.ts`, `lib/sales-returns.ts` (offline) | `2320` | SGST Output Liability | Direct 1:1 mapping (`2320`). |
| `IGST_PAYABLE` | `lib/offline-pos.ts`, `lib/sales-returns.ts` (offline) | `2330` | IGST Output Liability | Direct 1:1 mapping (`2330`). |
| `GST_PAYABLE` | `app/api/orders/[id]/tracking/route.ts`, `lib/sales-returns.ts` (online), `lib/payment-lifecycle.ts` (standalone refund) | `2310`, `2320`, `2330` | CGST / SGST / IGST Output Liability | **Split required:** Use `order_items` / `sales_return_items` `cgst_paise`, `sgst_paise`, `igst_paise` directly instead of lump `GST_PAYABLE`. |
| `SALES` | `app/api/orders/[id]/tracking/route.ts`, `lib/offline-pos.ts` | `4110` *(online)* / `4120` *(POS)* | Online / Counter POS Sales | Split by sales channel cleanly for margin analysis. |
| `SALES_RETURNS` | `lib/sales-returns.ts`, `lib/payment-lifecycle.ts` | `4210` *(online)* / `4220` *(POS)* | Sales Returns (Online / Counter POS) | Direct split by `source_type`. |
| `DELIVERY_INCOME` | `app/api/orders/[id]/tracking/route.ts` | `4310` | Delivery Fee Income | Direct mapping (`4310`), plus explicit GST output decision if delivery fees become taxable. |
| `INVENTORY_ADJUSTMENT_GAIN` | `lib/inventory-adjustments.ts:222,387` | `4330` | Inventory Cycle-Count Gain / Rounding Gain | Direct 1:1 mapping (`4330`). |
| `INVENTORY_SHRINKAGE` | `lib/inventory-adjustments.ts:216,382` | `5110` *(damage/variance)* / `5120` *(expiry)* | Inventory Shrinkage / Expiry Write-Off | Split by `reason_code` (`expired_stock` -> `5120`, damage/shrinkage/count loss -> `5110`) + trigger `5130` vs `1511–1513` per Section 17(5)(h). |
| `EXPENSE` | `lib/admin-expense.ts:57` | `5210`–`5250` *(or `5910`)* | Operating Expenses by Expense Head | Map `expenses.expense_head` deterministically to CoA sub-accounts instead of collapsing all OPEX into one `'EXPENSE'` bucket. |
