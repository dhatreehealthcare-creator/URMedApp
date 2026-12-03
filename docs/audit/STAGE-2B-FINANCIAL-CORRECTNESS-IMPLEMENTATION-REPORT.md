# URMedApp — Stage 2B Implementation Report: Financial Correctness Repairs & Subledger Foundations

> **Date:** 2026-11-27
> **Stage:** 2B — Financial Correctness Repairs & Subledger Foundations (`TF-020`, `TF-022`, `TF-023`, `TF-024`, `TF-025`, `TF-026`)
> **Preconditions:** Stage 0, Stage 1A, Stage 1B, Stage 1C, and Stage 2A Accounting Audit (`docs/audit/STAGE-2A-ACCOUNTING-AUDIT-REPORT.md`) completed and preserved.
> **Explicit Boundary:** Stage 2B repairs subledger correctness, GST/costing snapshots, payables/receivables settlements, and IST/tax-exclusive reporting **without** introducing general-ledger screens (`chart_of_accounts`, `journal_entries`, `journal_entry_lines`, Trial Balance, P&L, Balance Sheet — deferred to **Stage 2C / `TF-021`**) or starting PostgreSQL migration.

---

## 1. Executive Summary

Stage 2B repaired all six confirmed transactional and subledger accounting defects (`TF-020`, `TF-022`, `TF-023`, `TF-024`, `TF-025`, `TF-026`) across schema, financial domain logic, API routes, vendor UI surfaces, and automated tests:

1. **`TF-020` (Refund & Sales Return Correctness):** Separated online payment capture (`RAZORPAY_CLEARING` Dr / `CUSTOMER_ADVANCES` Cr + `orders.captured_at`) from delivery revenue recognition (`CUSTOMER_ADVANCES` or COD `CASH_BANK` Dr / `SALES`, `GST_PAYABLE`, `DELIVERY_INCOME` Cr + `orders.delivered_at`). Fixed `reconcileProviderRefund` so:
   - Linked returns settle `CUSTOMER_REFUNDS` Dr / `RAZORPAY_CLEARING` Cr without double-posting `SALES_RETURNS`.
   - Pre-delivery cancellations settle `CUSTOMER_ADVANCES` Dr / `RAZORPAY_CLEARING` Cr without creating phantom `SALES_RETURNS` debits.
   - Post-delivery standalone partial refunds pro-rate proportional `GST_PAYABLE` reversal via cumulative half-up BigInt arithmetic and credit `RAZORPAY_CLEARING`.
   - `sales_returns` and `sales_return_items` now persist structured `gross_paise`, `discount_paise`, `taxable_paise`, `cgst_paise`, `sgst_paise`, `igst_paise`, `tax_paise`, and `cost_paise`.
2. **`TF-022` (Purchases, Input GST ITC, Supplier Returns & Supplier Payments):**
   - `receivePurchaseOrder` splits `PURCHASES` (taxable) and `GST_INPUT` (Input GST ITC) against `ACCOUNTS_PAYABLE`, persists cumulative BigInt pro-rated tax/taxable line totals per receipt on `purchase_receipt_items`, tracks bonus `free_quantity` separately on `pharmacy_inventory`, and rejects active-batch conflicting purchase unit cost overrides (`409`).
   - `completeSupplierReturn` unifies on `ACCOUNTS_PAYABLE`, reverses proportional `GST_INPUT` + `PURCHASE_RETURNS` on paid returns, and requires `freeQuantity` returns to post at `₹0` (`totalPaise = 0`).
   - Implemented full & partial supplier settlement (`lib/supplier-payments.ts`, `GET`/`POST /api/vendor/suppliers/[id]/payments`, immutable `supplier_payments` table + DB triggers in migration `0050`, supplier directory settlement form in `app/supplier-directory.tsx`, and payable ledger rollup updates in `GET /api/vendor/suppliers` & `[id]`).
3. **`TF-023` (Inventory Costing & Write-Offs):**
   - Added `free_quantity` tracking to `pharmacy_inventory` across purchases, supplier returns, online checkout/commits, offline POS, and inventory adjustments; `loadAdminStockReport` now values physical paid stock via `MAX(quantity - free_quantity, 0) * purchase_price_paise` so bonus units no longer inflate inventory asset value.
   - Snapshotted `unit_cost_paise` and `cost_paise` at sale time (`order_items`, `offline_sale_items`), return time (`sales_return_items`), and adjustment/count time (`inventory_adjustments`), and posted shrinkage (`INVENTORY_SHRINKAGE` Dr / `INVENTORY` Cr) and count-gain (`INVENTORY` Dr / `INVENTORY_ADJUSTMENT_GAIN` Cr) ledger entries for paid stock adjustments while valuing free-unit write-offs at `₹0`.
4. **`TF-024` (Online Revenue Timing & Tax Invoice Guard):**
   - Added `orders.captured_at`, `orders.delivered_at`, and `orders.provider_settlement_ref`.
   - Updated `prepareOnlineTaxInvoiceStatement` (`lib/tax-invoice.ts`) and `tax_invoices_insert_guard` (`0050`) to allow `payment_status IN ('paid', 'partially_refunded')` so pre-delivery partial refunds on delivered orders no longer suppress GST invoice issuance or hide sales from `loadAdminSalesReport`.
5. **`TF-025` (Customer Credit Receivables & Collections):**
   - Implemented `customer_credit_collections` (`lib/customer-credit-collections.ts`, `GET`/`POST /api/vendor/pos/receivables`, `GET /api/customer/receivables`, and counter UI in `app/offline-pos.tsx`) with idempotency, DB trigger caps (`sale.total_paise - sales_returns - collections`), zero mutation of immutable `offline_sales`, `CASH_ON_HAND` / `BANK_CLEARING` Dr vs `ACCOUNTS_RECEIVABLE` Cr postings, and `ACCOUNTS_RECEIVABLE` offset when offline credit sales are returned before collection.
6. **`TF-026` (IST Cutoff Dates, Expense Payment Modes, Tax-Exclusive Sales Reporting):**
   - Added `istDateString()` (`Asia/Kolkata`, UTC+05:30) in `lib/date-controls.ts` and replaced UTC `date('now')` / `toISOString().slice(0, 10)` financial posting dates across payment captures, tracking deliveries, refunds, sales returns, offline POS, purchases, supplier returns, inventory adjustments, and admin reports (while retaining UTC `CURRENT_TIMESTAMP` for operational event chronology).
   - Updated `postAdminExpense` (`lib/admin-expense.ts`) to map `cash` -> `CASH_ON_HAND` and bank/UPI/card/cheque -> `BANK_CLEARING`.
   - Extended `loadAdminSalesReport` to expose `grossTaxablePaise`, `gstCollectedPaise`, `returnedTaxablePaise`, `gstReversedPaise`, `netTaxableSalesPaise`, and `netGstPaise` alongside existing invoice-total fields without breaking existing CSV column contracts.

---

## 2. Database Schema & Migration `0050`

- **Migration:** [0050_stage2b_subledger_foundations.sql](file:///d:/Dhatree/URMedApp/drizzle/0050_stage2b_subledger_foundations.sql) (registered at index `50` in [\_journal.json](file:///d:/Dhatree/URMedApp/drizzle/meta/_journal.json), total `51` migrations `0000`–`0050`).
- **ORM Schema:** [db/schema.ts](file:///d:/Dhatree/URMedApp/db/schema.ts).
- **Sequence Registry:** [lib/sequence.ts](file:///d:/Dhatree/URMedApp/lib/sequence.ts) (`supplier_payments`, `customer_credit_collections`).

### Summary of Additive Schema & Trigger Changes
1. **`pharmacy_inventory`:** `free_quantity` (`DEFAULT 0 NOT NULL`).
2. **`inventory_adjustments`:** `unit_cost_paise`, `cost_paise`, `free_quantity_delta`.
3. **`orders` & `order_items` & `offline_sale_items`:** `captured_at`, `delivered_at`, `provider_settlement_ref` on `orders`; `unit_cost_paise`, `cost_paise` on `order_items` & `offline_sale_items`.
4. **`purchase_orders` & `purchase_receipt_items`:** `paid_paise` on `purchase_orders`; `purchase_price_paise`, `gst_percent`, `taxable_paise`, `tax_paise`, `line_total_paise` on `purchase_receipt_items`.
5. **`supplier_returns` & `supplier_return_items`:** `taxable_paise`, `tax_paise` on `supplier_returns`; `free_quantity`, `gst_percent`, `taxable_paise`, `tax_paise` on `supplier_return_items`.
6. **`sales_returns` & `sales_return_items`:** `gross_paise`, `discount_paise`, `taxable_paise`, `cgst_paise`, `sgst_paise`, `igst_paise`, `tax_paise` on both tables plus `cost_paise` on `sales_return_items`.
7. **New Table `supplier_payments`:** Immutable (`no_update`, `no_delete`), unique `(vendor_id, idempotency_key)`, and `supplier_payments_insert_guard` preventing settlement on non-received POs or overpayments beyond `total_paise - completed supplier_returns - completed supplier_payments`.
8. **New Table `customer_credit_collections`:** Immutable (`no_update`, `no_delete`), unique `(vendor_id, idempotency_key)`, and `customer_credit_collections_insert_guard` verifying completed `'credit'` sale ownership and preventing over-collection beyond `sale.total_paise - non-cancelled offline sales_returns - completed collections`.
9. **Updated Trigger `tax_invoices_insert_guard`:** Permits `source.payment_status IN ('paid', 'partially_refunded')` for delivered `online_order` invoices.
10. **Historical Data Safety:** Zero destructive rewrites or silent backfills were performed on pre-existing historical ledger or stock rows.

---

## 3. Files Created & Modified

### Domain & Helper Modules
- [lib/date-controls.ts](file:///d:/Dhatree/URMedApp/lib/date-controls.ts) — Added fixed-offset `Asia/Kolkata` (`UTC+05:30`) `istDateString(now)`.
- [lib/sequence.ts](file:///d:/Dhatree/URMedApp/lib/sequence.ts) — Added `supplier_payments` and `customer_credit_collections`.
- [lib/inventory-reservations.ts](file:///d:/Dhatree/URMedApp/lib/inventory-reservations.ts) — Online capture sets `captured_at`, decrements `free_quantity` safely under paid-first consumption, and posts `RAZORPAY_CLEARING` Dr / `CUSTOMER_ADVANCES` Cr.
- [lib/payment-lifecycle.ts](file:///d:/Dhatree/URMedApp/lib/payment-lifecycle.ts) — Populates tax/discount/cost breakdown on pre-acceptance returns, eliminates double `SALES_RETURNS` debits, avoids `SALES_RETURNS` on pre-delivery cancellations (`CUSTOMER_ADVANCES` Dr / `RAZORPAY_CLEARING` Cr), and pro-rates `GST_PAYABLE` on standalone post-delivery partial refunds.
- [lib/sales-returns.ts](file:///d:/Dhatree/URMedApp/lib/sales-returns.ts) — Persists GST/discount/cost breakdown columns, offsets `ACCOUNTS_RECEIVABLE` first when returning credit POS sales, and posts IST `entry_date`.
- [lib/tax-invoice.ts](file:///d:/Dhatree/URMedApp/lib/tax-invoice.ts) — Allows `payment_status IN ('paid', 'partially_refunded')` on delivered online orders.
- [lib/purchase-lifecycle.ts](file:///d:/Dhatree/URMedApp/lib/purchase-lifecycle.ts) — Splits `PURCHASES` + `GST_INPUT` vs `ACCOUNTS_PAYABLE`, persists cumulative pro-rated tax/taxable amounts on `purchase_receipt_items`, tracks `free_quantity`, rejects conflicting active-batch unit costs, and uses IST date bounds.
- [lib/supplier-returns.ts](file:///d:/Dhatree/URMedApp/lib/supplier-returns.ts) — Distinguishes paid vs `freeQuantity` returns (`₹0` on free stock), pro-rates `PURCHASE_RETURNS` + `GST_INPUT` Cr against `ACCOUNTS_PAYABLE` Dr, and uses IST `entry_date`.
- [lib/supplier-payments.ts](file:///d:/Dhatree/URMedApp/lib/supplier-payments.ts) *(new)* — Payables projection and idempotent supplier settlement (`ACCOUNTS_PAYABLE` Dr / `CASH_ON_HAND` or `BANK_CLEARING` Cr).
- [lib/offline-pos.ts](file:///d:/Dhatree/URMedApp/lib/offline-pos.ts) — Snapshots `unit_cost_paise` & `cost_paise`, updates `free_quantity`, and uses IST `entry_date`.
- [lib/customer-credit-collections.ts](file:///d:/Dhatree/URMedApp/lib/customer-credit-collections.ts) *(new)* — Vendor and customer receivable projections and idempotent collection posting (`CASH_ON_HAND` or `BANK_CLEARING` Dr / `ACCOUNTS_RECEIVABLE` Cr) without mutating immutable `offline_sales`.
- [lib/inventory-adjustments.ts](file:///d:/Dhatree/URMedApp/lib/inventory-adjustments.ts) — Records `unit_cost_paise`, `cost_paise`, and `free_quantity_delta`, posting `INVENTORY_SHRINKAGE` / `INVENTORY_ADJUSTMENT_GAIN` vs `INVENTORY` on paid stock adjustments and `₹0` on bonus free stock.
- [lib/admin-expense.ts](file:///d:/Dhatree/URMedApp/lib/admin-expense.ts) — Exports `expenseCreditAccountForPaymentMode` (`CASH_ON_HAND` / `BANK_CLEARING` / `CASH_BANK`).
- [lib/admin-reporting.ts](file:///d:/Dhatree/URMedApp/lib/admin-reporting.ts) — Excludes `free_quantity` from `stockCostPaise`, groups sales/deliveries by IST `+330 minutes` date, uses `istDateString` for default ranges, and reports `grossTaxablePaise`, `gstCollectedPaise`, `returnedTaxablePaise`, `gstReversedPaise`, `netTaxableSalesPaise`, and `netGstPaise`.

### API Routes & UI Components
- [app/api/orders/route.ts](file:///d:/Dhatree/URMedApp/app/api/orders/route.ts) & [app/api/orders/[id]/tracking/route.ts](file:///d:/Dhatree/URMedApp/app/api/orders/%5Bid%5D/tracking/route.ts) — Cost snapshots, `free_quantity` update on COD commit, `delivered_at` timestamp, IST ledger date, and `CUSTOMER_ADVANCES` vs `CASH_BANK` recognition at delivery.
- [app/api/vendor/suppliers/[id]/payments/route.ts](file:///d:/Dhatree/URMedApp/app/api/vendor/suppliers/%5Bid%5D/payments/route.ts) *(new)* & [app/api/vendor/suppliers/route.ts](file:///d:/Dhatree/URMedApp/app/api/vendor/suppliers/route.ts) & [app/api/vendor/suppliers/[id]/route.ts](file:///d:/Dhatree/URMedApp/app/api/vendor/suppliers/%5Bid%5D/route.ts) — Supplier payment settlement API (`purchase.write`) and updated payable/ledger rollups.
- [app/api/vendor/pos/receivables/route.ts](file:///d:/Dhatree/URMedApp/app/api/vendor/pos/receivables/route.ts) *(new)* & [app/api/customer/receivables/route.ts](file:///d:/Dhatree/URMedApp/app/api/customer/receivables/route.ts) *(new)* — Vendor collection endpoint (`sale.write`) and customer-isolated receivables view (`customer`).
- [app/supplier-directory.tsx](file:///d:/Dhatree/URMedApp/app/supplier-directory.tsx) & [app/offline-pos.tsx](file:///d:/Dhatree/URMedApp/app/offline-pos.tsx) — Compact supplier settlement and credit receivable collection UI controls.

---

## 4. Test Updates & Regression Justification

Every legacy test fixture update fell into two strictly justified categories:
1. **Adding `0050` additive columns to synthetic `:memory:` SQLite tables** (`tests/admin-operational-reporting.test.mjs`, `tests/sales-returns.test.mjs`, `tests/inventory-adjustments.test.mjs`, `tests/inventory-reservations.test.mjs`, `tests/payment-lifecycle.test.mjs`, `tests/purchase-order-lifecycle.test.mjs`, `tests/purchase-lifecycle.test.mjs`) so mocked unit schemas match real D1 migration `0050`.
2. **Updating assertions that previously asserted pre-Stage-2B accounting defects:**
   - `tests/admin-expense-atomicity.test.mjs`: Updated `"Bank transfer"` credit account expectation from `'CASH_BANK'` to `'BANK_CLEARING'`.
   - `tests/purchase-order-lifecycle.test.mjs` & `tests/purchase-lifecycle.test.mjs` & `tests/integration/phase0-api.integration.test.mjs`: Updated purchase/supplier-return assertions from lumped `PURCHASES` & split `'SUPPLIER_PAYABLE'` (`returnPaise = 5000`, `payablePaise = 250`, `supplierReturn.totalPaise = 2000`) to separated `PURCHASES` + `GST_INPUT` vs `ACCOUNTS_PAYABLE` (`returnPaise = 5250`, `payablePaise = 0`, `supplierReturn.totalPaise = 2100`).
   - `tests/integration/phase0-api.integration.test.mjs`: Updated pre-acceptance online order refund ledger expectation (`evidence.refundLedgerAccounts`) from `[CUSTOMER_REFUNDS Cr, SALES_RETURNS Dr]` to `[CUSTOMER_ADVANCES Dr, RAZORPAY_CLEARING Cr]`.
   - `tests/vendor-supplier-directory.test.mjs`: Updated UI text assertion from `"Supplier payment posting is not yet implemented"` to the new `Record supplier payment` & `/api/vendor/suppliers/${supplierId}/payments` integration.

### New Stage 2B Tests Added
- **[tests/stage2b-financial-correctness.test.mjs](file:///d:/Dhatree/URMedApp/tests/stage2b-financial-correctness.test.mjs)** (`3` test suites covering `TF-020`..`TF-026`).
- **Stage 2B Miniflare scenario in [tests/integration/phase0-api.integration.test.mjs](file:///d:/Dhatree/URMedApp/tests/integration/phase0-api.integration.test.mjs):** End-to-end Worker API verification of `401`/`403`/`404` boundaries, GST PO + free units, partial/full supplier payments + replay + `409` overpayment cap, credit POS sale -> customer portal -> partial cash & full UPI collections + `409` overpayment cap, tax-exclusive sales reporting, free-stock exclusion in stock valuation, and mode-aware admin expenses.

---

## 5. Verification Results (`2026-11-27`)

- **TypeScript (`npx tsc --noEmit`):** **PASS** (`exit 0`, 0 diagnostics).
- **ESLint (`npm run lint`):** **PASS** (`exit 0`, 0 errors/warnings).
- **Production Build & Artifact Validation (`npm run build` / `npm run validate:artifact`):** **PASS** (`exit 0`, validated `DB`, `BUCKET`, `ASSETS`, all `51` migrations `0000`–`0050`, and `4` cron triggers).
- **Unit Tests (`npm run test:unit`):** **PASS (`321 / 321`, `exit 0`)** across all `71` test files (`0` fail, `0` skipped).
- **Packaged Worker Integration Tests (`npm run test:integration`):** **PASS (`24 / 24` scenarios, `exit 0`)** against Miniflare local D1 & R2 with all `51` migrations + repeatable migration application check.

---

## 6. Explicitly Documented Unresolved Policy Decisions & Stage 2C Scope

The following statutory and accounting policy decisions were **intentionally not invented** in Stage 2B and require stakeholder sign-off ahead of **Stage 2C (`TF-021` / `A-BAL-01`)**:
1. **Mixed Paid + Free Batch Cost Consumption Rule (`TF-023`):** Stage 2B enforces paid-first quantity consumption and blocks active-batch conflicting purchase cost overwrites (`409`). Stakeholder sign-off is required to confirm whether COGS/valuation should remain **paid-first batch tracking** or switch to **diluted batch weighted-average** (`paidCost / (paidQty + freeQty)`).
2. **GST Registration Regime (`TF-022` / `GST_INPUT`):** Receipts currently credit `GST_INPUT` as claimable Input Tax Credit. Before P&L/Balance Sheet rollout, stakeholder must confirm **Regular GST dealer** (ITC offset against Output GST) vs **Composition / unregistered dealer** (Input GST expensed/capitalized into cost).
3. **COD Rider Cash Custody & Remittance (`TF-024` / `D-15` / `SA-002`):** Delivering a COD order still clears `CASH_BANK` directly on `delivery_status = 'delivered'` (`app/api/orders/[id]/tracking/route.ts`). Separate `RIDER_COD_CLEARING` / `CASH_ON_HAND` custody tracking awaits formal COD remittance workflow approval (`SA-002`).
4. **Razorpay Settlement Delay & Customer Credit Terms (`TF-024` / `D-10` / `TF-025`):** Razorpay gateway payouts settle via `RAZORPAY_CLEARING`; payout-batch reconciliation against bank statements (`provider_settlement_ref`) and customer credit limits/aging tiers remain Stage 2C/future enhancements.
5. **General Ledger & Financial Statements (`TF-021` / `A-BAL-01`):** `chart_of_accounts`, `accounting_periods`, `journal_entries`, `journal_entry_lines`, opening equity balances, Trial Balance, P&L, and Balance Sheet remain deferred to **Stage 2C**.
