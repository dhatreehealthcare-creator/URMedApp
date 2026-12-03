# URMedApp — Stage 2A Implementation & Accounting Audit Report

> **Date:** 2026-11-27
> **Stage:** 2A — Accounting & Financial Reporting Audit (**Audit & Design Only — Zero Implementation Changes**)
> **Baseline Assessed:** Post Stage 0, Stage 1A, Stage 1B, and Stage 1C (`73` Drizzle tables, `50` SQL migrations `0000`–`0049`, `318 / 318` unit tests, `23 / 23` integration scenarios)
> **Scope Constraint:** No application source code, database schema, migration SQL, or test files modified.

---

## 1. Executive Summary

URMedApp already contains strong **single-event operational and tax-snapshot engineering**—integer paise arithmetic, FEFO batch allocation, immutable `tax_invoices` / `tax_invoice_lines`, atomic SQLite `db.batch()` commits, `entity_sequences`, immutable `stock_ledger` and `audit_events`, and cumulative BigInt pro-ration on sales returns (`Stage 1B`).

However, URMedApp does **not** currently implement a genuine double-entry general ledger capable of supporting a Trial Balance, Profit & Loss Statement, Balance Sheet (`A-BAL-01`), Cash Flow Statement, or GST Input/Output return reconciliation.

### Key Conclusions
1. **Transaction-Log Pseudo-Ledger (`NOT IMPLEMENTED` as a General Ledger):** `ledger_entries` (`db/schema.ts:1089-1101`) is an unconstrained flat posting log accepting 17 ad-hoc free-text `account_code` strings. There is no `chart_of_accounts`, no account class (Asset / Liability / Equity / Revenue / Expense), no journal-entry header/line batch invariant, no accounting periods or closing entries, no opening balances, and **zero SQLite immutability/balance triggers on `ledger_entries`** (`drizzle/0024_public_lilith.sql:157-173`).
2. **Critical Double-Entry & Stage 1B Return/Refund Bugs (`CONFIRMED`):**
   - **Double-posted returns & refunds (`TF-020`):** When an online return (`lib/sales-returns.ts:301-341`) is followed by a linked Razorpay refund (`lib/payment-lifecycle.ts:471-484`), `SALES_RETURNS` (Dr) and `CUSTOMER_REFUNDS` (Cr) are both posted **twice**, `CASH_BANK` is never credited on cash payout, and pre-delivery cancelled online orders post `SALES_RETURNS` even though `SALES` was never credited (because online orders only post `online_order` entries at `'delivered'`).
   - **Purchase & Supplier Return Asymmetry (`TF-022`):** Purchases debit `'PURCHASES'` inclusive of GST against `'ACCOUNTS_PAYABLE'` (without Input GST ITC accounts). Supplier returns (`lib/supplier-returns.ts:105,114-117`) calculate returns **without GST**, price **free bonus units** at `purchasePricePaise`, debit `'SUPPLIER_PAYABLE'` (a different string from `'ACCOUNTS_PAYABLE'`), and **no supplier payment / AP settlement endpoint exists**.
   - **Unledgered Inventory & COGS (`TF-021`, `TF-023`):** Neither `order_items` nor `offline_sale_items` snapshots `purchase_price_paise`; no `INVENTORY` asset account or `COGS` expense account exists; opening stock (`POST /api/inventory`) and manual/cycle-count shrinkage or expiry write-offs (`lib/inventory-adjustments.ts`) write zero `ledger_entries`; and `loadAdminStockReport` (`lib/admin-reporting.ts:156`) over-values batches containing free goods (`purchase_price_paise * quantity`).
3. **Why Balance Sheet (`A-BAL-01`) Is Classified as Missing (`CONFIRMED`):** Beyond lacking a UI/report endpoint (`app/operations-centers.tsx:77`), URMed lacks structural equity accounts (Owner's Capital, Retained Earnings, Current-Period Profit), Inventory asset & COGS tracking, Input GST receivable/ITC, Razorpay clearing vs Cash-in-Transit controls, supplier settlement, customer receivable collection, and opening/period-close balances. Calculating a true Balance Sheet from current data **cannot be done reliably**.
4. **PostgreSQL Compatibility:** Adding a normalized Chart of Accounts, Journal Entries (`journal_entries` + `journal_entry_lines`), Accounting Periods, and Credit/Debit Note tables using standard FK/check/ledger-sequence patterns prepares directly for PostgreSQL migration (`TF-002`) without rewriting payment/POS operational flows.

---

## 2. Existing Accounting Architecture (Audit Area A)

| Architectural Element | Status | Verified Code / Schema Evidence | Assessment |
| --- | --- | --- | --- |
| **Chart of Accounts (`chart_of_accounts`)** | `NOT IMPLEMENTED` | Absent from all `73` tables in `db/schema.ts` | Free-text `account_code` in `ledger_entries` (`db/schema.ts:1092`). `17` distinct codes hardcoded across 6 modules. |
| **Account Categories / Normal Balances** | `NOT IMPLEMENTED` | No enum/column for Asset, Liability, Equity, Income, Expense | Reporting code cannot classify debit-normal vs credit-normal accounts dynamically. |
| **General Ledger Structure** | `PARTIALLY CONFIRMED` | `ledger_entries` (`db/schema.ts:1089-1101`, `drizzle/0024:157-173`) | Flat table (`id`, `vendor_id`, `account_code`, `entry_date`, `description`, `debit_paise`, `credit_paise`, `reference_type`, `reference_id`, `created_by_profile_id`, `created_at`). No journal header, no sequence/posting status. |
| **Journal Entries (`journal_entries` + lines)** | `NOT IMPLEMENTED` | Single flat table; ad-hoc statements inside API/lib `db.batch()` | Only `offline_sale_events_completed_guard` (`0044:364-367`, `0045:249-252`) enforces `SUM(debit) == SUM(credit) == sale.total_paise` per offline sale. Other workflows have no DB-level balance check. |
| **Debit & Credit Handling** | `PARTIALLY CONFIRMED` | `admin-expense.ts`, `offline-pos.ts`, `purchase-lifecycle.ts`, `sales-returns.ts`, `supplier-returns.ts`, `payment-lifecycle.ts`, `orders/[id]/tracking/route.ts` | Individual transaction helpers insert matched `debit_paise` and `credit_paise` pairs in `db.batch()`, **except** cross-stage lifecycles (return+refund double-posting, GST-mismatched supplier returns, un-credited `ACCOUNTS_PAYABLE`/`CUSTOMER_REFUNDS`). |
| **Posting & Reversal Mechanism** | `NOT IMPLEMENTED` | No `reverses_journal_id` or `reversal` flags; `ledger_entries` has no immutability trigger | `ledger_entries` can theoretically be updated/deleted via SQL; no generalized manual/automated journal reversal exists (admin expenses cannot be edited/reversed). |
| **Transaction Reference & Audit Trail** | `CONFIRMED` | `reference_type`, `reference_id`, plus `audit_events` hash-chained log (`lib/audit.ts`) | Operational `audit_events` & `stock_ledger` are trigger-protected immutable; `ledger_entries` rows carry `reference_type`/`reference_id` but lack `journal_entry_id` and vendor/platform entity constraints. |
| **Accounting Period Handling** | `NOT IMPLEMENTED` | Absent from schema; `admin-reporting.ts:43-54` only clamps 366-day windows | No fiscal year, open/closed/locked period dates, or backdating guard. |
| **Opening & Closing Balances** | `NOT IMPLEMENTED` | Absent from `ledger_entries` & APIs (`app/api/inventory/route.ts:112-160` writes `stock_ledger` only) | Opening stock never creates an equity/opening-balance journal entry; zero retained-earnings close exists. |
| **Branch / Business Boundaries** | `PARTIALLY CONFIRMED` | `ledger_entries.vendor_id` nullable FK (`vendors.id`); single-store tenancy | Vendor operations scope by `vendor_id`; admin platform expenses store `vendor_id = NULL` (`admin-expense.ts:6`). No inter-entity clearing or multi-branch org model (`REQUIREMENTS-TRACEABILITY.md:88`). |
| **Duplicate Protection & Atomicity** | `PARTIALLY CONFIRMED` | `db.batch()`, `allocateEntityId` (`lib/sequence.ts`), idempotency keys on POS/adjustments/refunds, `NOT EXISTS` guards in SQL | Single D1 batches commit atomically; however cross-step async operations (e.g. external Razorpay HTTP call after DB pending insert, audit writes outside batch in `purchase-lifecycle.ts:340`, `supplier-returns.ts:132`, `inventory-adjustments.ts:185`) split operational commit from downstream audit/webhook reconciliation. |

**Bookkeeping Verdict:** URMed currently implements **event-scoped balanced transaction logging for selected workflows**, **NOT** genuine double-entry general-ledger accounting (`CONFIRMED`).

---

## 3. Existing Financial Tables & Their Purposes

Verified directly in `db/schema.ts` and `drizzle/*.sql`:

| Table | `db/schema.ts` Lines | Primary Financial Purpose | Immutability / DB Trigger Guard |
| --- | --- | --- | --- |
| `pharmacy_inventory` | `290–316` | Batch qty, reserved qty, `purchase_price_paise`, `sale_price_paise`, `mrp_paise`, `gst_percent` | FEFO/reservation quantity triggers (`0026`, `0032`, `0039`, `0044`) |
| `inventory_adjustments` | `368–394` | Manual/cycle-count qty delta & expected vs after snapshot (qty only, **no monetary amount**) | `inventory_adjustments_no_update`, `inventory_adjustments_no_delete` (`0041:150-159`) |
| `stock_ledger` | `764–779` | Physical unit movement ledger (`quantity_delta`, `balance_after`) | Append-only movement triggers |
| `orders` / `order_items` | `407–462` | Online customer order headers & line tax breakdown (`taxable`, `cgst`, `sgst`, `igst`, `discount`, `line_total`) | State & reservation commitment guards (`0032`, `0038`) |
| `payment_events` | `518–525` | Webhook deduplication log (`provider_event_id`, `payload_hash`) | Unique `provider_event_id` |
| `payment_refunds` | `981–1009` | Razorpay refund tracking (`sales_return_id`, `amount_paise`, `status`) | Stage 1B `0049` `insert_guard`, `update_guard`, `no_delete` |
| `vendor_bank_accounts` | `527–539` | Encrypted settlement account details (payout **not implemented**) | Verified via `bank-account-review.ts` |
| `suppliers` | `642–658` | Wholesaler/stockist directory (no credit-limit/opening-AP enforcement) | `suppliers_vendor_business_uidx` |
| `purchase_orders` / `items` | `660–706` | PO lifecycle, supplier invoice uniqueness, ordered/received qty, cost, tax | `purchase_orders_status_*_guard`, `purchase_order_item_received_quantity_*_guard` (`0039`) |
| `purchase_receipts` / `items` | `708–734` | Partial/full GRN headers & received batch qty (`received_on`) | `purchase_receipt_vendor_guard`, `purchase_receipt_item_scope_guard` (`0039`) |
| `supplier_returns` / `items` | `736–762` | Vendor-to-supplier debit notes (`total_paise`, `amount_paise`) | `supplier_return_quantity_guard` (`0039:125`) |
| `offline_sales` / `items` / `events` | `882–955` | Counter POS invoices (`gross`, `discount`, `subtotal`, `cgst`, `sgst`, `igst`, `total`) | Immutable `offline_sales_no_update/delete`, `offline_sale_events_completed_guard` (`0044`, `0045`) |
| `sales_returns` / `items` | `957–979` | Online/offline credit note header (`refund_paise` only; **no GST/discount columns**) | `sales_return_quantity_guard` (`0030:63-82`) |
| `tax_invoices` / `lines` | `1011–1074` | Immutable GST B2C/B2B invoice snapshot (`gross`, `discount`, `subtotal`, `cgst`, `sgst`, `igst`, `delivery_fee`, `total`, `irn`) | `tax_invoices_no_update/delete`, `tax_invoices_populate_lines` (`0045`) |
| `expenses` | `1076–1087` | Vendor/platform expense header (`amount_paise`, `expense_head`, `payment_mode`, `expense_date`) | **No update/delete immutability triggers** |
| `ledger_entries` | `1089–1101` | Posting log (`account_code`, `debit_paise`, `credit_paise`, `reference_type`, `reference_id`) | **No update/delete/balance triggers** |

---

## 4. Financial Transaction Flow Mapping (Audit Area B — All 19 Events)

| # | Business Event | Source API / Service | DB Tables Affected | Relevant Triggers | Ledger Created? | Debit Account(s) | Credit Account(s) | Tax Treatment | Status | Reversal / Cancel | Duplicate Protection | Existing Tests |
| :-: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **1** | **Customer order creation** | `POST /api/orders` (`app/api/orders/route.ts:268-340`) | `orders`, `order_items`, `inventory_reservations` (online) or `pharmacy_inventory`+`stock_ledger` (COD), `delivery_events`, `transactional_email_outbox` | FEFO/reservation guards (`0026`, `0032`) | **No** | — | — | Line `calculateGst` (`taxable`, `cgst`, `sgst`, `igst`; `discount=0`; delivery fee untaxed) | `awaiting_payment` / `placed` / `awaiting_prescription_review` | Online: `releaseOrderReservations`; COD: restores physical stock at tracking cancel | `order_number` UUID | `inventory-reservations.test.mjs`, `phase0` |
| **2** | **Customer payments (initiation / COD)** | `POST /api/payments/razorpay/order`; COD on `tracking` (`orders/[id]/tracking:185`) | `orders` (`razorpay_order_id`, `payment_status`) | — | Online init: **No**; COD deliver: **Yes** (at Event #6) | At COD deliver: `CASH_BANK` | At COD deliver: `SALES`, `GST_PAYABLE`, `DELIVERY_INCOME` | Tax derived at order creation | Online: `pending`; COD: `cod_due -> paid` on deliver | Cancelled COD releases stock; online expiry releases reservation | `razorpay_order_id` reuse (`order/route.ts:29`) | `payment-lifecycle.test.mjs`, `phase0` |
| **3** | **Razorpay payment success & failure** | `POST /api/payments/razorpay/verify`, `POST /api/webhooks/razorpay` -> `captureOnlineOrderPayment` (`lib/inventory-reservations.ts:158-230`) | **Success:** `orders`, `inventory_reservations`, `stock_ledger`, `payment_events`, `delivery_events`; **Failure:** `orders`, `inventory_reservations`, `payment_events` | Reservation expiry/commit triggers (`0032`) | **No** (Neither cash inflow nor unearned deposit recorded!) | — | — | Untouched until delivery | `payment_status = 'paid'` or `'failed'` | Payment failure releases reservations (`prepareOrderReservationReleaseStatements`) | `payment_events.provider_event_id` unique; `WHERE payment_status<>'paid'` | `payment-lifecycle.test.mjs`, `razorpay-webhook-body-limit.test.mjs` |
| **4** | **Payment refunds (full pre-accept cancel)** | `POST /api/payments/razorpay/refund` -> `beginFullOrderRefund` (`payment-lifecycle.ts:289-350`) + `reconcileProviderRefund` (`455-505`) | `payment_refunds`, `sales_returns`, `sales_return_items`, `pharmacy_inventory`, `stock_ledger`, `orders`, `delivery_events`, `notifications` | `0042` & `0049` `payment_refunds_*` guards | **Yes** (only on webhook/API `processed`) | `SALES_RETURNS` (`amount_paise`) — **Phantom!** (`SALES` never posted pre-delivery) | `CUSTOMER_REFUNDS` (`amount_paise`) — **Cash never credited!** | No GST separation (order not delivered yet, yet posts `SALES_RETURNS`) | `pending -> processed` or `failed -> pending` | Retry supported on `failed` | `refundReceipt` unique + single `pending` partial unique index | `payment-lifecycle.test.mjs`, `phase0` |
| **5** | **Partial refunds** | `POST /api/payments/razorpay/refund` -> `beginOrderRefund` (`145-384`) + `reconcileProviderRefund` (`455-505`) | `payment_refunds`, `orders` (`partially_refunded`/`refunded`), `delivery_events`, `notifications` | `0049` cumulative `pending+processed <= order.total_paise` | **Yes** (on `processed`) | `SALES_RETURNS` (`amount_paise`) — **Double-posts if `salesReturnId` linked!** | `CUSTOMER_REFUNDS` (`amount_paise`) — **Cash not credited!** | Ignores GST entirely in `'payment_refund'` ledger row | `pending -> processed` / `failed` | Failed retry reverts cleanly to `paid` or `partially_refunded` | `idempotencyReceipt` SHA-256 hash; active pending constraint | `payment-lifecycle.test.mjs` (`0049`), `phase0` |
| **6** | **Sales completion** | **Online:** `POST /api/orders/[id]/tracking` (`status='delivered'`, `199-240`); **POS:** `completeOfflineSale` (`offline-pos.ts:490-657`) | **Online:** `orders`, `tax_invoices`, `tax_invoice_lines`, `delivery_assignments`, `ledger_entries`, `statutory_register`, `refill_reminders`; **POS:** `offline_sales`, `offline_sale_items`, `pharmacy_inventory`, `stock_ledger`, `tax_invoices`, `ledger_entries`, `offline_sale_events` | `tax_invoices_insert_guard`, `populate_lines` (`0045`); `offline_sale_events_completed_guard` (`0044/0045`) | **Yes** | Online: `CASH_BANK`; POS: `CASH_ON_HAND` / `BANK_CLEARING` / `ACCOUNTS_RECEIVABLE` | Online: `SALES` + `GST_PAYABLE` + `DELIVERY_INCOME`; POS: `SALES` + `CGST_PAYABLE` / `SGST_PAYABLE` / `IGST_PAYABLE` | Output GST credited; COGS **not** posted; online delivery fee untaxed | `completed` | Online: partial/full return after delivery; POS: return only (no sale void) | `NOT EXISTS` checks on `online_order`; `idempotency_key` on `offline_sales` | `offline-pos.test.mjs`, `tax-invoice.test.mjs`, `order-workflow-authorization.test.mjs` |
| **7** | **Sales returns** | `POST /api/vendor/operations` (`action='return'`) -> `processVendorSalesReturn` (`sales-returns.ts:118-425`) | `sales_returns`, `sales_return_items`, `pharmacy_inventory` (sealed restocked / damaged/expired quarantined), `stock_ledger`, `ledger_entries`, `audit_events` | `sales_return_quantity_guard` (`0030`) | **Yes** | `SALES_RETURNS` (`taxablePaise`), plus `CGST_PAYABLE` / `SGST_PAYABLE` / `IGST_PAYABLE` (offline) or `GST_PAYABLE` (online) | `CUSTOMER_REFUNDS` (`refundPaise`) | Cumulative BigInt pro-rated post-discount GST & taxable reversal | `completed` | Final (no return cancellation); triggers Stage 1B cash refund hazard if later linked to Razorpay (`TF-020`) | `sales_return_quantity_guard` trigger + cumulative cap check | `sales-returns.test.mjs`, `phase0` |
| **8** | **Discounts & coupons** | **POS:** `allocatePosDiscount` (`offline-pos.ts:320-394`); **Online:** none (`discount_paise=0` at `orders/route.ts:292`) | `offline_sales.discount_paise`, `offline_sale_items.discount_paise`, `tax_invoices` | `offline_sale_events_completed_guard` checks sums | Netted inside `SALES` (`subtotal_paise = gross - discount`) | — | — | GST calculated on post-discount `taxablePaise` (GST-compliant) | Applied at POS sale | Discount pro-rated cleanly in `calculateSalesReturnComponents` | Part of `requestFingerprint` | `offline-pos.test.mjs`, `sales-returns.test.mjs` |
| **9** | **GST collection** | `calculateGst` (`order-controls.ts:28-40`); `tax_invoices` (`tax-invoice.ts`) | `orders`, `order_items`, `offline_sales`, `offline_sale_items`, `tax_invoices`, `tax_invoice_lines`, `ledger_entries` | `tax_invoices_insert_guard` (`0045`) | **Yes** (Output GST only; **zero Input GST / ITC**) | — | Online: `GST_PAYABLE`; POS: `CGST_PAYABLE`, `SGST_PAYABLE`, `IGST_PAYABLE` | Slabs `0/5/12/18/28%`; intrastate 50/50 split; interstate `IGST`; delivery fee exempt | Recorded per sale | Reversed on `sales_return` (NOT on standalone `payment_refund`) | Immutable invoice per `(source_type, source_id)` | `tax-invoice.test.mjs`, `offline-pos.test.mjs`, `sales-returns.test.mjs` |
| **10** | **Purchase orders** | `POST /api/purchases`, `PATCH /api/purchases/[id]` -> `transitionPurchaseOrder` (`purchase-lifecycle.ts:98-129`) | `purchase_orders`, `purchase_order_items`, `audit_events` | `purchase_orders_status_*_guard` (`0039`) | **No** (Correct: PO draft/approval is non-financial) | — | — | `taxablePaise`, `taxPaise`, `lineTotalPaise` calculated (`purchase-conflicts.ts:27-35`) | `draft -> approved / cancelled` | Cancellation allowed only pre-receipt | `(vendor_id, supplier_id, invoice_number)` unique NOCASE | `purchase-order-lifecycle.test.mjs` |
| **11** | **Goods received (GRN)** | `receivePurchaseOrder` (`purchase-lifecycle.ts:131-351`) | `purchase_receipts`, `purchase_receipt_items`, `purchase_order_items`, `purchase_orders`, `pharmacy_inventory`, `stock_ledger`, `ledger_entries`, `audit_events` | `purchase_order_item_received_quantity_*_guard`, `purchase_receipt_*_guard` (`0039`) | **Yes** | `PURCHASES` (tax-inclusive total! No `INVENTORY` or `GST_INPUT`) | `ACCOUNTS_PAYABLE` (tax-inclusive total) | Lumps GST into `PURCHASES`; recalculates `ROUND(... / 100.0)` per receipt; `free_quantity` cost = `0` | `partially_received` / `received` | Cannot cancel after receipt; return via `supplier_return` | Concurrency batch-quantity update checks + `meta.changes` guard | `purchase-order-lifecycle.test.mjs`, `phase0` |
| **12** | **Vendor invoices (Supplier & Customer Tax Invoices)** | Supplier invoice metadata on `purchase_orders`; Customer GST invoices via `GET /api/vendor|customer/invoices/[id]` (`tax-invoice.ts`) | `purchase_orders.invoice_number`, `tax_invoices`, `tax_invoice_lines` | `tax_invoices_no_update/delete` | Via Event #6 & #11 | — | — | Supplier GSTIN unused for ITC; Customer invoice immutable; E-invoice/IRN env-check only (`TF-013`) | Immutable snapshot (`v1`) | **Missing** (`credit_notes` / GST invoice amendment unsupported) | `tax_invoices_source_uidx` | `tax-invoice.test.mjs` |
| **13** | **Vendor payments (Supplier settlement & Marketplace payouts)** | **NOT IMPLEMENTED** (Only `vendor_bank_accounts` KYC metadata in `bank-account-review.ts`) | `purchase_orders.payment_status` stays `'unpaid'`; `vendor_bank_accounts` unused for payouts | — | **No** | **Not Implemented** | **Not Implemented** | None | Always `'unpaid'` | None | N/A | None |
| **14** | **Expenses** | `POST /api/admin/operations` (`action='expense'`) -> `postAdminExpense` (`lib/admin-expense.ts`) | `expenses`, `ledger_entries`, `audit_events` | **None on `expenses` or `ledger_entries`** | **Yes** | `EXPENSE` (ignores `expenseHead`) | `CASH_BANK` (ignores `paymentMode`) | Flat amount; no vendor GST ITC split | Active | **Missing** (no edit, void, or reversal entry) | `allocateEntityId` (`entity_sequences` atomic sequence) | `admin-expense-atomicity.test.mjs` |
| **15** | **Inventory adjustments** | `POST /api/vendor/inventory-reconciliation` -> `applyInventoryAdjustment`, `completeInventoryCount` (`inventory-adjustments.ts`) | `inventory_adjustments`, `inventory_count_sessions`, `inventory_count_lines`, `pharmacy_inventory`, `stock_ledger`, `audit_events` | `0041` insert/no_update/no_delete guards | **No** | **Missing** | **Missing** | None | `completed` | Immutable adjustment records | Mandatory `idempotencyKey` unique per vendor | `inventory-adjustments.test.mjs`, `phase0` |
| **16** | **Stock loss & expiry** | Cold-chain `POST /api/vendor/operations` (`temperature`), damaged/expired returns (`sales-returns.ts`), shrinkage/expiry `inventory-adjustments.ts`, `completeSupplierReturn` (`supplier-returns.ts`) | `temperature_logs`, `pharmacy_inventory` (`quarantine_status`), `stock_ledger`, `supplier_returns`, `ledger_entries` (supplier return only) | `supplier_return_quantity_guard`, `0041` guards | **Only for `supplier_return`** (write-offs/quarantine/expiry write **zero** ledger entries!) | Supplier return: `SUPPLIER_PAYABLE` (mismatch vs `ACCOUNTS_PAYABLE`!) | Supplier return: `PURCHASE_RETURNS` | Supplier return omits GST & over-values free units (`TF-022`) | Completed / quarantined | Final | Quantity guards on returns & adjustments | `purchase-lifecycle.test.mjs`, `sales-returns.test.mjs`, `inventory-adjustments.test.mjs` |
| **17** | **Cash transactions** | POS `'cash'` (`offline-pos.ts`); COD delivery (`orders/[id]/tracking:185,204`); Admin `'Cash'` expense (`admin-expense.ts`) | `offline_sales`, `orders`, `expenses`, `ledger_entries` | `offline_sale_events_completed_guard` | **Yes** (fragmented codes!) | POS cash: `CASH_ON_HAND`; COD: `CASH_BANK` | Expense cash: `CASH_BANK` | — | Completed on sale/deliver | Refund only via Razorpay or unlinked `CUSTOMER_REFUNDS` | Idempotency on POS; `NOT EXISTS` on online | `offline-pos.test.mjs` |
| **18** | **Online & offline POS transactions** | `POST /api/vendor/pos/sales` (`offline-pos.ts`), `POST /api/orders` + `tracking` | Online vs `offline_sales`/`offline_sale_items` | `0044`, `0045` triggers | **Yes** | POS: `CASH_ON_HAND` / `BANK_CLEARING` / `ACCOUNTS_RECEIVABLE` | POS: `SALES` + `CGST_PAYABLE` / `SGST_PAYABLE` / `IGST_PAYABLE` | Output GST itemized in POS; **AR credit sales have no customer settlement** | `completed` | POS return only; **no POS AR receipt endpoint** | `vendor_id + idempotency_key` + `requestFingerprint` | `offline-pos.test.mjs`, `phase0` |
| **19** | **Delivery charges & other fees** | `app/api/orders/route.ts:238` (`0`/`2500`/`3900` paise); `tracking/route.ts:212-214` | `orders.delivery_fee_paise`, `tax_invoices.delivery_fee_paise`, `ledger_entries` | `tax_invoices_amount_check` (`db/schema.ts:1047`) | **Yes** (at delivery only) | Included in `CASH_BANK` Dr | `DELIVERY_INCOME` Cr | **No GST applied on delivery fee**; excluded from `loadAdminSalesReport` item lines; gateway MDR/commissions unmodeled | Recorded at delivery | Not automatically isolated in partial returns | `NOT EXISTS` on `DELIVERY_INCOME` | `admin-operational-reporting.test.mjs` |

---

## 5. Debit/Credit Accounting Assessment

- **What balances today:** Single SQL batches inside `postAdminExpense`, `completeOfflineSale`, `receivePurchaseOrder`, `completeSupplierReturn`, `processVendorSalesReturn`, `orders/[id]/tracking` (`delivered`), and `reconcileProviderRefund` (`processed`) emit matching debit and credit `paise` totals **at the individual insert call site**.
- **Why global ledger balances are unreliable (`CONFIRMED`):**
  1. `ledger_entries` has **no balance check constraint or trigger** globally (only `offline_sale_events_completed_guard` checks per-sale sum equality).
  2. Linked online returns + Razorpay refunds post two unbalanced-to-reality pairs (`TF-020`).
  3. Supplier AP uses `'ACCOUNTS_PAYABLE'` on purchase vs `'SUPPLIER_PAYABLE'` on return (`TF-022`).
  4. Customer refunds credit `'CUSTOMER_REFUNDS'` as an undischarged liability and never reduce `'CASH_BANK'` or `'BANK_CLEARING'` (`TF-020`).
  5. Online prepaid cash enters Razorpay at `captureOnlineOrderPayment` with zero ledger rows (`TF-024`).
  6. `PURCHASES`, `CASH_BANK`, `ACCOUNTS_RECEIVABLE`, and `CUSTOMER_REFUNDS` never clear out through COGS, AP payments, AR receipts, or bank settlement (`TF-021`, `TF-022`, `TF-025`).

---

## 6. Profit & Loss (P&L) Readiness Assessment (Audit Area C)

| P&L Line Item | Current Classification | Evidence & Rationale |
| --- | --- | --- |
| **Gross sales** | **Implemented but incomplete** | `loadAdminSalesReport` (`lib/admin-reporting.ts:211-262`) sums `line_total_paise` (**GST-inclusive**, excluding delivery fees) rather than `taxable_paise`; `admin/operations` (`route.ts:18-19`) sums raw `total_paise` without return deductions. |
| **Sales returns** | **Implemented but incomplete** | `sales_returns` records total `refund_paise` (GST-inclusive), lacking structured `taxable_paise` and GST columns (`db/schema.ts:957-979`). `ledger_entries` `'SALES_RETURNS'` is corrupted by `payment_refund` double-postings (`TF-020`). |
| **Discounts** | **Data exists (POS) / Incomplete (Online)** | `offline_sales.discount_paise` and `offline_sale_items.discount_paise` exist cleanly (`offline-pos.ts`); online `order_items.discount_paise` is hardcoded `0` (`orders/route.ts:292`). Never surfaced on a P&L report. |
| **Net sales** | **Cannot be calculated reliably from current ledger** | Separable from operational tables *only* if reconstructing taxable amounts from `order_items`/`offline_sale_items` + `audit_events` of `sales_returns`—broken in `ledger_entries` and misreported tax-inclusive in `loadAdminSalesReport`. |
| **Cost of goods sold (COGS)** | **Cannot be calculated reliably** | **No `COGS` account exists.** Neither `order_items` (`db/schema.ts:444-462`) nor `offline_sale_items` (`915-941`) stores `purchase_price_paise`; `receivePurchaseOrder` overwrites batch `purchase_price_paise` on conflict (`purchase-lifecycle.ts:239`); `free_quantity` distorts unit cost; stock write-offs (`inventory-adjustments.ts`) are un-costed. |
| **Gross profit** | **Cannot be calculated reliably** | Blocked directly by missing COGS and inaccurate purchase/return treatment. |
| **Operating expenses** | **Implemented but incomplete** | `expenses` table & `loadAdminExpenseReport` exist (`admin-reporting.ts:269-319`), but lacks accrual dates, edit/reversal, vendor GST ITC split, bank fees/Razorpay MDR, and unbooked inventory shrinkage/expiry losses. |
| **Other income** | **Data exists (`DELIVERY_INCOME`) / Report missing** | `DELIVERY_INCOME` is credited at delivery (`tracking/route.ts:212-214`) for `delivery_fee_paise`, but excluded from P&L/sales reports (`admin-reporting.ts`). |
| **Net profit or loss** | **Not implemented / Cannot be calculated reliably** | `app/api/admin/operations/route.ts:18-20` & `app/operations-centers.tsx:77` compute `onlineSalesPaise + offlineSalesPaise - expensesPaise`, explicitly warning *"Not profit or a balance sheet"*. |

---

## 7. Balance Sheet Readiness Assessment (`A-BAL-01` — Audit Area C)

**Why `A-BAL-01` is Missing (`CONFIRMED`):** Not only does no Balance Sheet screen/query exist, **none of the three accounting equation pillars ($Assets = Liabilities + Equity$) can be constructed accurately from current database state:**

| Balance Sheet Section / Line Item | Current Classification | Evidence & Blocking Gaps |
| --- | --- | --- |
| **Cash & Bank Balances** (`CASH_BANK`, `CASH_ON_HAND`, `BANK_CLEARING`) | **Cannot be calculated reliably** | Online payments omit capture inflow (`TF-024`); refunds never credit `CASH_BANK` (`TF-020`); COD marks paid without cash custody proof (`SA-002`); POS cash vs `CASH_BANK` transfers do not exist; Admin expenses credit `CASH_BANK` even when `paymentMode='Cash'` (`admin-expense.ts:46`); no opening cash balance. |
| **Customer Receivables (`ACCOUNTS_RECEIVABLE`)** | **Implemented (Debit only) / Cannot be calculated reliably** | POS `'credit'` mode debits `ACCOUNTS_RECEIVABLE` (`offline-pos.ts:559`), **but no customer receipt / AR payment collection workflow exists** to ever credit it back down. |
| **Inventory Value (`INVENTORY`)** | **Cannot be calculated reliably** | `loadAdminStockReport` (`admin-reporting.ts:156`) calculates `purchase_price_paise * quantity` which: (a) overvalues `free_quantity` units received at ₹0, (b) allows `purchasePrice = 0` on opening stock (`api/inventory/route.ts:121`), (c) includes expired & quarantined batches without write-down reserve, and (d) has zero corresponding `INVENTORY` account in `ledger_entries`. |
| **Vendor / Accounts Payable (`ACCOUNTS_PAYABLE`)** | **Cannot be calculated reliably** | Credited by `receivePurchaseOrder` (`ACCOUNTS_PAYABLE`, GST-inclusive), debited by `completeSupplierReturn` under `'SUPPLIER_PAYABLE'` (**excluding GST** and **pricing free goods**!), and **never debited by supplier payments** (`TF-022`). |
| **GST Liabilities (Output vs Input ITC)** | **Cannot be calculated reliably** | Output GST (`GST_PAYABLE`, `CGST_PAYABLE`, `SGST_PAYABLE`, `IGST_PAYABLE`) lacks Input GST ITC (`CGST_INPUT`, `SGST_INPUT`, `IGST_INPUT` are completely absent because `PURCHASES` absorbs input GST!). `payment_refund` fails to reverse Output GST on standalone partial refunds (`TF-020`). |
| **Other Liabilities (`CUSTOMER_REFUNDS`, Customer Deposits)** | **Cannot be calculated reliably** | `CUSTOMER_REFUNDS` is credited on `sales_return` AND credited again on `payment_refund` (`TF-020`) and never cleared; prepaid Razorpay captures prior to delivery have no `UNEARNED_REVENUE` / `CUSTOMER_ADVANCES` liability account. |
| **Owner's Capital & Opening Balances** | **Not implemented** | Zero `chart_of_accounts`, zero equity accounts, zero capital injection or opening balance entry mechanism (`TF-021`). |
| **Retained Earnings & Current-Period P&L** | **Not implemented / Cannot be calculated reliably** | No accounting periods, no year-end close, and unreliable P&L inputs (`COGS`, `SALES_RETURNS`, shrinkage missing). |

---

## 8. Cash Flow & Other Financial Reports Assessment (Audit Area C)

### 8.1 Cash Flow Statement
- **Operating Activities:** **Cannot be calculated reliably** (prepaid receipts delayed until delivery; customer refunds never deduct cash; AP/AR settlements non-existent; expenses mix modes into `CASH_BANK`).
- **Investing Activities:** **Not implemented** (no fixed asset, capex, or capital purchase model).
- **Financing Activities:** **Not implemented** (no owner capital, drawings, or loan accounts).
- **Opening & Closing Cash Balances:** **Not implemented / Cannot be calculated reliably**.

### 8.2 Other Operational & Financial Reports (Prompt Section 6.D)

| Report | Classification | Evidence & Rationale |
| --- | --- | --- |
| **Trial Balance** | **Not implemented** | Absent; running `SUM(debit) - SUM(credit)` per `account_code` today reflects duplicate refund entries, split `ACCOUNTS_PAYABLE`/`SUPPLIER_PAYABLE`, and missing COGS/Inventory/Equity (`TF-020`–`TF-022`). |
| **General Ledger** | **Implemented but incomplete** | `app/api/admin/operations/route.ts:32` dumps `LIMIT 200` latest `ledger_entries` without date range, account filter, vendor filter, running balance, or pagination (`A-LED-01`). |
| **Journal Register** | **Not implemented** | No journal header entity grouping multi-line entries cleanly with narration & poster metadata. |
| **Sales Register** | **Implemented but incomplete** | `loadAdminSalesReport` (`lib/admin-reporting.ts:186-262`) exists, but mixes tax-inclusive totals with returns and omits pre-delivery partially-refunded orders missing `tax_invoices` (`TF-024`, `TF-026`) and 100-row UI CSV cap (`TF-012`). |
| **Purchase Register** | **Data exists / Report incomplete** | Vendor-only list in `GET /api/purchases` (`LIMIT 100`) & `GET /api/vendor/suppliers/[id]`; no global admin Purchase Register with GST ITC breakdown or CSV export. |
| **Expense Register** | **Implemented but incomplete** | `loadAdminExpenseReport` (`lib/admin-reporting.ts:269-319`) is solid for filtering/grouping, limited by 100-row CSV UI cap (`TF-012`) and lack of edit/reversal/attachments. |
| **GST Summary (GSTR-1 / GSTR-3B Ready)** | **Cannot be calculated reliably** | Output CGST/SGST/IGST exists in `tax_invoices`, **but** online `sales_returns` only stores lump `refund_paise` (no CGST/SGST/IGST columns in `sales_returns`), **zero Input GST ITC** exists on `purchase_orders`/`purchase_receipts` (`CGST`/`SGST`/`IGST` not split on purchases!), and no GST summary report endpoint exists. |
| **Accounts Receivable (AR)** | **Data exists (POS credit) / Incomplete** | `offline_sales` (`payment_mode='credit'`) records customer credit sales and debits `ACCOUNTS_RECEIVABLE`, **but** no AR aging report or collection receipt exists. |
| **Accounts Payable (AP)** | **Implemented but incomplete** | `GET /api/vendor/suppliers` & `/[id]` compute `payablePaise`, but require `IN ('ACCOUNTS_PAYABLE','SUPPLIER_PAYABLE')` workarounds, corrupt AP balances with taxless/free-unit supplier returns, and lack AP payments/aging (`TF-022`). |
| **Inventory Valuation** | **Implemented but incomplete** | `loadAdminStockReport` (`lib/admin-reporting.ts:106-178`) computes `stockCostPaise` & `retailValuePaise`, but overvalues free units, accepts zero-cost opening stock, and does not impair expired/quarantined batches (`TF-023`). |
| **Daily Cash & Bank Summary** | **Cannot be calculated reliably** | Fragmented across `CASH_ON_HAND` (POS), `BANK_CLEARING` (POS), `CASH_BANK` (COD + online delivered + admin expenses), UTC `date('now')` vs IST day boundaries (`TF-025`), and missing cash collection/refund cash outflows (`TF-020`, `TF-024`). |

---

## 9. Financial Reconciliation Assessment (Audit Area D)

| Reconciliation Pair | Reliable Today? | Verified Findings & Mismatches |
| --- | :---: | --- |
| **1. Sales vs Payment Records** | **Partial / Unreliable** | **POS:** Atomic `offline_sales` + `ledger_entries` match (`0044`). **Online:** Prepaid paid orders cancelled before delivery (`payment_status = 'refunded'`) never generate `online_order` `SALES` yet debit `SALES_RETURNS`; COD marks `paid` on delivery without cash evidence (`SA-002`). |
| **2. Razorpay Settlements vs App Payments** | **No** | Only payment order/capture ID (`razorpay_payment_id`) and individual refund (`provider_refund_id`) exist. Zero settlement/payout ID, fee/MDR, GST-on-fee, or bank settlement batch reconciliation exists. |
| **3. Refunds vs Original Payments** | **Partial (Stage 1B fixed balance caps)** | Stage 1B `0049` & `payment-lifecycle.ts` reliably enforce `SUM(pending + processed) <= order.total_paise` per order (`CONFIRMED`), **but** ledger side double-posts linked returns and fails to reduce `CASH_BANK` (`TF-020`). |
| **4. Sales Returns vs Inventory Restoration** | **Reliable (Physical qty)** | `processVendorSalesReturn` (`sales-returns.ts`) & `0030` `sales_return_quantity_guard` accurately tie `sales_return_items` to `stock_ledger` (`restocked` vs `quarantined`). |
| **5. Purchase Records vs Inventory Receipts** | **Partial (Qty reliable; Cost drifting)** | `0039` guards `received_quantity <= ordered` cleanly. Cost side: `ON CONFLICT` overwrites batch `purchase_price_paise` (`purchase-lifecycle.ts:239`), partial receipt GST rounding can drift by 1 paisa vs PO header, and `free_quantity` skews valuation. |
| **6. Vendor Invoices vs Vendor Payments** | **No** | Supplier invoices (`purchase_orders`) have uniqueness guards, **but vendor/supplier payment settlement does not exist**. `unpaidPurchaseCount` never decrements. |
| **7. GST Collected vs GST Reversed** | **No** | Online sales post single `GST_PAYABLE`; offline POS posts `CGST`/`SGST`/`IGST`; linked refunds double-debit GST/gross without CGST/SGST/IGST columns on `sales_returns`; standalone partial Razorpay refunds reverse **0** `GST_PAYABLE`. |
| **8. Expenses vs Cash/Bank Transactions** | **No** | `postAdminExpense` always credits `CASH_BANK` even if `paymentMode = 'Cash'`, and provides no bank reference reconciliation or receipt attachment linkage. |
| **9. Ledger Balances vs Source Transactions** | **No** | Broken across online cancellations/refunds (`TF-020`), supplier returns (`TF-022`), inventory write-offs (`TF-023`), and delivery fees/invoices (`TF-024`). |
| **10. Inventory Valuation vs Stock Movement History** | **Partial (Qty exact; Value broken)** | Physical `pharmacy_inventory.quantity` reconciles cleanly to `SUM(stock_ledger.quantity_delta)` (`stock-reconciliation-center` verifies this!). **Monetary** valuation fails due to overwritten batch cost, free-quantity dilution, and `purchasePrice = 0` opening stock (`TF-023`). |

---

## 10. Accounting Correctness Findings (Audit Area E)

1. **Floating-Point & Rounding Risks (`PARTIALLY CONFIRMED`):**
   - Core monetary totals use integer paise (`BigInt` cumulative pro-ration in `lib/sales-returns.ts:49-56`; largest-remainder distribution in `lib/offline-pos.ts:340-354`).
   - **Risk points observed:** (a) Input UI converts rupees via `Math.round(Number(value) * 100)` (`lib/money.ts:10`, `admin/operations/route.ts:72`), (b) `purchase-lifecycle.ts:303,314` uses SQLite float division `ROUND(... * gst_percent / 100.0)` independently per partial receipt rather than cumulative subtraction against `purchase_order_items.tax_paise`, and (c) `calculateGst` (`order-controls.ts:34`) uses `Math.round(taxablePaise * gstPercent / 100)` (`Math.floor(taxPaise/2)` splits odd paise CGST/SGST consistently).
2. **Currency Consistency (`CONFIRMED`):** Consistent `INR` across `tax_invoices`, Razorpay API checks (`currency !== "INR"`), and integer paise columns.
3. **Discount & Tax Allocation (`CONFIRMED` on POS & Returns; Missing Online):** `allocatePosDiscount` distributes cart-level discounts accurately without penny loss; `calculateSalesReturnComponents` preserves line discounts & GST proportions cleanly across partial returns. Online checkout lacks coupons/discounts (`discount_paise = 0`).
4. **Double-Posting & Missing Reversal Entries (`CONFIRMED` — `TF-020`):** Stage 1B `sales-returns.ts` and `payment-lifecycle.ts` post conflicting entries on `'sales_return'` + `'payment_refund'`. Admin expenses, POS sales, and sales returns lack journal reversal support.
5. **Cancelled & Pre-Delivery Orders (`CONFIRMED` — `TF-020`, `TF-024`):** Online payment capture writes zero ledger entries, while pre-acceptance refund creates `SALES_RETURNS` Dr / `CUSTOMER_REFUNDS` Cr without any prior `SALES` Cr. Pre-delivery partial refunds also prevent `tax_invoices` generation (`WHERE payment_status='paid'` at `lib/tax-invoice.ts:104`).
6. **Negative Balances & Races (`CONFIRMED`):**
   - D1 `batch([])` prevents partial commits inside single operations, and `entity_sequences` (`0049`, Stage 1B) eliminated `MAX(id)+1` collisions in `expenses`, `categories`, and `sales_returns`.
   - However, **cross-batch/external races** remain possible in `purchase-lifecycle.ts` (note audit event runs *after* `db.batch()`, line 340), `supplier-returns.ts:132`, and `ledger_entries` lacks DB-level non-negative balance / account-type constraints.
7. **Transaction Dates & Timezone Inconsistency (`CONFIRMED` — `TF-025`):** `ledger_entries.entry_date` hardcodes SQLite UTC `date('now')` in POS, online delivery, sales returns, supplier returns, and refunds, conflicting with IST business dates (`expenseDate`, `receivedOn`, and Indian retail close at midnight IST = `18:30` UTC).

---

## 11. Existing Test Coverage (Audit Area F)

| Audit Verification Criterion | Covered by Existing Tests? | Verified Evidence & Scope Limitation |
| --- | :---: | --- |
| **Single-event ledger insertion & rollback** | **Yes** | `tests/admin-expense-atomicity.test.mjs` (`EXPENSE`/`CASH_BANK` + trigger rollback), `tests/purchase-order-lifecycle.test.mjs` (`PURCHASES`/`ACCOUNTS_PAYABLE`), `tests/purchase-lifecycle.test.mjs` (`SUPPLIER_PAYABLE`/`PURCHASE_RETURNS`), `tests/sales-returns.test.mjs` (`SUM(debit)==SUM(credit)` per isolated call). |
| **Cumulative discount & GST reversal math** | **Yes** | `tests/sales-returns.test.mjs:109-234` proves zero penny drift across partial returns (`1+1+1` uneven split) and historical line pricing preservation. |
| **Partial/multi Razorpay refund balance caps & status derivation** | **Yes** | `tests/payment-lifecycle.test.mjs:122-307` and Miniflare Scenario #21 (`phase0-api.integration.test.mjs`) verify `0049` cumulative refund caps and retry transitions. |
| **Double-entry balancing across full Order -> Return -> Refund lifecycle** | **No** | `sales-returns.test.mjs` mocks isolated `ledger_entries` without running `tracking/route.ts` or `reconcileProviderRefund` afterwards; `payment-lifecycle.test.mjs:280` checks `SUM(d)==SUM(c)` **only for `payment_refund` alone**, completely missing the `TF-020` double-posting when `sales_return` + `payment_refund` + `online_order` interact! |
| **Sales-return + refund GST reversal consistency** | **No** | No test asserts `NET SALES - SALES_RETURNS == net revenue` or `GST_PAYABLE` net balance = `0` after full return + Razorpay refund. |
| **Inventory asset & COGS accounting** | **No** | `inventory-adjustments.test.mjs` tests `stock_ledger` & `inventory_adjustments` only; no ledger or COGS tests exist. |
| **Vendor / supplier payments & settlement** | **No** | Feature does not exist. |
| **Duplicate / concurrent ID allocation** | **Yes** | `admin-expense-atomicity.test.mjs:96-108` & `phase0` verify Stage 1B `entity_sequences`. |
| **Financial statements (P&L, Trial Balance, Balance Sheet)** | **No** | Statements do not exist (`admin-operational-reporting.test.mjs` only covers Stock, Sales, Expense, Home Delivery filters & CSV escaping). |
| **Period locking & timezone boundaries** | **No** | No tests exist for UTC/IST cutoff (`00:00–05:29 IST`) or closed accounting periods. |
| **Cross-subledger reconciliation** | **No** | No tests assert `AP ledger == SUM(unpaid receipts - GST-adjusted returns)` or `CASH_BANK` reconciliation against Razorpay captures & refunds. |

*(Important Finding: Passing API/unit tests on `sales-returns` and `payment-lifecycle` created a **false sense of accounting correctness** because each test asserted isolated batch balance (`d === c`) inside separate synthetic SQLite fixtures rather than end-to-end Trial Balance / GST / Cash integrity across the combined workflow.)*

---

## 12. Missing Test Scenarios Required Before Stage 2B/2C Sign-Off

1. **End-to-End Online Order -> Delivery -> Return -> Linked Partial Refund Trial Balance Test:** Verify `CASH_BANK`, `RAZORPAY_CLEARING`, `SALES`, `SALES_RETURNS`, `GST_PAYABLE`, and `CUSTOMER_REFUNDS` all net accurately with **zero double-posting** and accurate net cash movement.
2. **Pre-Delivery Paid Order Cancellation -> Full Refund Accounting Test:** Verify Razorpay capture credits `CUSTOMER_DEPOSITS` / `RAZORPAY_CLEARING` and cancellation reverses deposit & cash cleanly **without** touching `SALES_RETURNS`.
3. **Purchase Partial Receipt + GST ITC + Supplier Return Reconciliation Test:** Verify `INVENTORY`, `CGST_INPUT`/`SGST_INPUT`/`IGST_INPUT`, `ACCOUNTS_PAYABLE`, and GST-adjusted supplier returns exclude `0`-cost free bonus units.
4. **POS / Online COGS & Inventory Valuation Movement Test:** Verify FIFO/batch cost snapshot at sale, restock reversal at sealed return, and shrinkage/expiry expense recognition on damaged/expired write-offs.
5. **IST Midnight Cutoff & Period Lock Test:** Verify `2026-11-27T01:00+05:30` (`2026-11-26T19:30Z`) posts to `2026-11-27` IST and transactions inside closed `accounting_periods` reject cleanly.
6. **Balance Sheet ($A = L + E$), Trial Balance ($Dr = Cr$), P&L, and GSTR Summary Derivation Test:** Full synthetic fiscal period proving mathematical identity across all statements.

---

## 13. Critical & High-Risk Findings Register (`TF-020`–`TF-026`)

| ID | Severity | Classification | Description | Evidence File & Lines | Relevant Table / API | Business Impact | Recommended Resolution | Test Coverage |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`TF-020`** | **Critical** | `CONFIRMED` | **Return + Refund Double-Posting, Pre-Delivery Phantom Returns & Missing Cash Payouts** | `lib/sales-returns.ts:301-341`, `lib/payment-lifecycle.ts:289-343, 471-484`, `orders/[id]/tracking:203-214` | `ledger_entries`, `sales_returns`, `payment_refunds`, `POST /api/vendor/operations`, `/api/webhooks/razorpay` | Contravenes Trial Balance accuracy: `SALES_RETURNS` & `CUSTOMER_REFUNDS` doubled on linked return refunds; phantom returns created on pre-delivery cancels; `CASH_BANK` never reduced on payout; GST not reversed on standalone partial refunds. | Separate return recognition (`SALES_RETURNS` + GST Dr / `CUSTOMER_REFUNDS` Cr) from refund cash payout (`CUSTOMER_REFUNDS` or `UNEARNED_DEPOSITS` Dr / `RAZORPAY_CLEARING` Cr); recognize cash on payment capture into clearing. | Missing combined lifecycle test |
| **`TF-021`** | **Critical** | `CONFIRMED` | **No Chart of Accounts, Journal Grouping, Period Locks, Immutability Triggers, COGS or Equity Accounts (`A-BAL-01`)** | `db/schema.ts:1089-1101`, `0024:157-173`, `app/operations-centers.tsx:77`, `admin/operations/route.ts:18-32` | `ledger_entries`, `expenses`, `order_items`, `offline_sale_items`, `GET /api/admin/operations` | Makes P&L, Trial Balance, Balance Sheet (`A-BAL-01`), and Cash Flow mathematically impossible (`COGS`, `INVENTORY`, `EQUITY`, `PERIODS` absent; `ledger_entries` lacks triggers/COAs). | Introduce `chart_of_accounts`, `accounting_periods`, `journal_entries`, `journal_entry_lines` (immutable), `opening_balances`, and cost snapshot at sale. | Missing |
| **`TF-022`** | **Critical** | `CONFIRMED` | **Purchase GST Lumped into `PURCHASES`, Supplier Returns Omit GST & Price Free Goods, AP Never Paid** | `purchase-lifecycle.ts:232,239,299-321`, `supplier-returns.ts:56,80,105,114-117`, `purchases/route.ts:43-67`, `suppliers/[id]/route.ts:91-112` | `purchase_orders`, `purchase_receipts`, `supplier_returns`, `ledger_entries` | Overstates Purchases, misses Input GST ITC, understates debit-note GST reversal, charges suppliers for ₹0 free units, splits `ACCOUNTS_PAYABLE`/`SUPPLIER_PAYABLE`, and leaves all POs `'unpaid'` forever. | Split `INVENTORY` + `GST_INPUT` on receipt; track effective paid cost excluding free qty; pro-rate partial-receipt GST cleanly; add `supplier_payments` workflow & unify `ACCOUNTS_PAYABLE`. | Unit tests test current flawed formula |
| **`TF-023`** | **High** | `CONFIRMED` | **Shrinkage, Expiry Write-Offs & Opening Stock Bypass Ledger; Free Units Overvalue Inventory** | `inventory-adjustments.ts:146-325`, `api/inventory/route.ts:121,140-156`, `admin-reporting.ts:156` | `inventory_adjustments`, `pharmacy_inventory`, `ledger_entries`, `stock_ledger` | Stock loss/expiry never hits P&L expense or Inventory asset; opening stock allows `₹0` value & no Equity offset; Stock Report inflates value for batches with free units or expired items. | Require journal posting on stock adjustments (`SHRINKAGE`/`EXPIRY_LOSS`), opening stock (`INVENTORY`/`OPENING_EQUITY`), and compute weighted/paid unit cost net of free goods + quarantine reserve. | Quantity only (`inventory-adjustments.test.mjs`) |
| **`TF-024`** | **High** | `CONFIRMED` | **Online Cash/Revenue Timing Mismatch, Unproven COD Recognition, Invoice/Return Schema Gaps** | `inventory-reservations.ts:158-230`, `tracking/route.ts:185,200-214`, `tax-invoice.ts:104`, `db/schema.ts:957-979`, `admin-reporting.ts:219` | `orders`, `tax_invoices`, `sales_returns`, `ledger_entries` | Cash at Razorpay hidden until delivery; COD auto-marked `'paid'` without cash proof; pre-delivery partial refunds drop order from `tax_invoices` & Sales Report; `sales_returns` omits CGST/SGST/IGST columns & Credit Note PDF. | Post clearing/deposit at payment capture; implement COD rider cash-in-transit + settlement (`SA-002`); store structured tax breakdown on `sales_returns` & Credit Note snapshots. | Partial (`tax-invoice.test.mjs`) |
| **`TF-025`** | **High** | `CONFIRMED` | **UTC `date('now')` Ledger Drift vs IST Inputs & Flat Expense / Uncollected POS AR** | `offline-pos.ts:559,608`, `sales-returns.ts:305`, `payment-lifecycle.ts:473`, `admin-expense.ts:42,46`, `tracking/route.ts:204` | `ledger_entries`, `expenses`, `offline_sales` | Daily sales/cash close shifts midnight IST (`00:00–05:29`) into previous day; expenses ignore Cash vs Bank vs UPI accounts; POS `credit` AR has no collection endpoint. | Standardize explicit IST accounting date (`YYYY-MM-DD`) computed server-side at transaction time; map `paymentMode` to Cash/Bank/Gateway accounts; add customer AR settlement. | Missing |
| **`TF-026`** | **Medium** | `CONFIRMED` | **Sales Report Conflates GST-Inclusive Totals With Revenue & Platform vs Vendor Boundary Unstructured** | `admin-reporting.ts:216,224,231,246`, `admin/operations/route.ts:18-20,72`, `db/schema.ts:1078,1091` | `expenses`, `ledger_entries`, `/api/admin/reports/sales` | Overstates `netSalesPaise` by including Output GST; platform (`vendor_id IS NULL`) expenses share table without formal platform entity/commission settlement model. | Separate `taxableSalesPaise`, `gstPaise`, `deliveryFeePaise`, and `netTotalPaise` in reporting; assign explicit entity/platform ledger scope (`entity_type = 'platform' | 'vendor'`). | Reporting unit test asserts current total |

*(Note: Previously audited items `TF-012`, `TF-013`, and `SA-002` also intersect reporting/COD/E-Invoice readiness.)*

---

## 14. Proposed Target Accounting Architecture (Audit Area G)

To satisfy `A-BAL-01`, `A-LED-01`, P&L, Cash Flow, and GSTR reporting cleanly across D1 now and PostgreSQL later, URMed needs the **minimum complete double-entry ledger core** below (no schema edits executed in Stage 2A):

1. **`chart_of_accounts` (CoA Master):**
   - Fields: `id`, `code` (unique canonical uppercase e.g. `1010_CASH_ON_HAND`), `name`, `account_type` (`asset | liability | equity | revenue | expense`), `normal_side` (`debit | credit`), `sub_type` (`current_asset | inventory | cash | bank | ar | gst_input | ap | gst_output | refunds_payable | unearned_revenue | owner_capital | retained_earnings | sales | sales_returns | other_income | cogs | shrinkage | operating_expense`), `scope` (`vendor | platform | both`), `active`.
   - Responsibility: Eliminates ad-hoc strings (`ACCOUNTS_PAYABLE` vs `SUPPLIER_PAYABLE`) and drives Trial Balance, P&L, and Balance Sheet grouping deterministically.
2. **`accounting_periods` (Fiscal & Period Close Control):**
   - Fields: `id`, `vendor_id` (nullable for platform), `period_code` (`YYYY-MM` or FY), `start_date`, `end_date` (IST `YYYY-MM-DD`), `status` (`open | soft_closed | closed`), `closed_at`, `closed_by_profile_id`, `closing_journal_entry_id`.
   - Responsibility: Blocks backdated entries into closed periods and anchors retained earnings rollovers.
3. **`journal_entries` (Immutable Journal Header):**
   - Fields: `id` (sequence-allocated), `journal_number`, `vendor_id` (nullable = platform entity), `entity_scope` (`vendor | platform`), `entry_date` (IST `YYYY-MM-DD`), `period_id` (FK `accounting_periods`), `source_type` (`online_payment_capture | online_order_delivery | offline_sale | sales_return | payment_refund | purchase_receipt | supplier_return | supplier_payment | ar_receipt | inventory_adjustment | opening_balance | cod_settlement | expense | period_close | manual_reversal`), `source_id`, `narration`, `status` (`posted | reversed`), `reverses_journal_id` (self-FK), `idempotency_key`, `created_by_profile_id`, `created_at`.
   - Responsibility: Enforces **one atomic transaction envelope**, unique `(source_type, source_id)` / idempotency, strict IST `entry_date`, and explicit reversal links instead of row mutation.
4. **`journal_entry_lines` (Replacing Unconstrained `ledger_entries`):**
   - Fields: `id`, `journal_entry_id` (FK `journal_entries`), `line_number`, `account_id` (FK `chart_of_accounts`), `party_type` (`customer | supplier | rider | null`), `party_id`, `debit_paise`, `credit_paise`, `tax_component` (`none | cgst | sgst | igst`), `created_at`.
   - Responsibility: DB guard enforces `debit_paise >= 0`, `credit_paise >= 0`, `(debit_paise > 0) XOR (credit_paise > 0)`, **immutable (no update/delete)**, and balanced header (`SUM(debit_paise) == SUM(credit_paise) > 0`) on posting commit.
5. **`opening_balances` (Initial Cutover / Onboarding Ledger Snapshot):**
   - Links to `journal_entries` (`source_type = 'opening_balance'`) to seed Cash, Bank, AR, AP, Inventory (at paid cost), GST balances, and Owner's Capital/Retained Earnings at cutover.
6. **`account_mappings` (Event-to-Account Configuration Table / Pure Deterministic Mapper):**
   - Maps `(event_type, payment_mode, tax_component, entity_scope)` -> canonical CoA accounts (e.g., `Cash` -> `CASH_ON_HAND`, `UPI`/`Card`/`Razorpay Capture` -> `RAZORPAY_CLEARING`/`BANK_CLEARING`, `COD Delivered` -> `COD_CASH_IN_TRANSIT`).
7. **Transaction References, Reversal Entries & Reconciliation Records:**
   - Extend `sales_returns` / `sales_return_items` with explicit `gross_paise`, `discount_paise`, `taxable_paise`, `cgst_paise`, `sgst_paise`, `igst_paise`, `tax_paise` plus GST Credit Note generation; add `vendor_payments` (AP payments), `customer_credit_receipts` (POS AR settlements), `cod_collections`/`settlements`, and `bank_reconciliations` / `razorpay_settlements`.
   - Store `cost_paise_snapshot` on `order_items` and `offline_sale_items` at sale time, and weighted/batch effective paid unit cost (excluding `free_quantity`) on `pharmacy_inventory` for exact perpetual **COGS** (`COGS Dr / INVENTORY Cr`).
8. **Financial Report Generation Queries (Deterministic Read Layer):**
   - **Trial Balance:** Aggregates `journal_entry_lines` joined to `chart_of_accounts` across `[opening .. dateTo]` -> guarantees $\sum Dr = \sum Cr$.
   - **P&L:** Aggregates `revenue` minus `sales_returns` + `other_income` minus (`cogs` + `expense`) over `[dateFrom .. dateTo]`.
   - **Balance Sheet:** Aggregates cumulative `asset`, `liability`, and `equity` (including `opening_equity + prior_retained + current_period_pnl`) as of `asOfDate`.
   - **Cash Flow (Indirect or Direct):** Directly queryable from movement on `cash` & `bank` sub-type accounts categorized by `source_type`.

---

## 15. Recommended Implementation Phases

- **Stage 2B — Correctness Repairs & Subledger Foundations (Before Statements):**
  1. Fix `TF-020` (eliminate return+refund double posting, add clearing/deposit on payment capture, reverse GST on standalone partial refunds, credit `CASH_BANK`/`RAZORPAY_CLEARING` on settled payouts).
  2. Fix `TF-022` & `TF-023` (split `GST_INPUT` ITC on purchase receipts, exclude free bonus units from unit return cost, unify `ACCOUNTS_PAYABLE`, add COGS cost snapshots on sales items, post shrinkage/expiry write-offs to ledger).
  3. Add structured tax columns to `sales_returns`/`sales_return_items` + IST accounting dates (`TF-024`, `TF-025`).
- **Stage 2C — General Ledger Core & Operational Settlements:**
  1. Introduce `chart_of_accounts`, `accounting_periods`, `journal_entries`, `journal_entry_lines` (immutable), `opening_balances`, and migrate/backfill existing `ledger_entries` idempotently.
  2. Implement Supplier AP Payment recording, POS AR Credit collection, COD cash custody/remittance settlement (`D-15`), Admin expense reversal entries, and automated Razorpay settlement batch matching.
- **Stage 2D — Financial Statements & Statutory Reporting (`A-BAL-01`, `P6-04`, `P6-08`, `P6-10`):**
  1. Implement General Ledger drilldown, Trial Balance, P&L Statement, Balance Sheet, Cash Flow Statement, and GST Output/Input Summary (separating taxable revenue from GST in `loadAdminSalesReport`).
  2. Add full-dataset CSV/XLSX/PDF financial exports (`TF-012`) and complete accounting equation/reconciliation integration tests.

---

## 16. PostgreSQL Migration Considerations (`TF-002`)

1. **Standard Relational Design Over SQLite Hacks:** Using explicit `journal_entries` + `journal_entry_lines` with `BIGINT GENERATED BY DEFAULT AS IDENTITY` (instead of D1 `entity_sequences` + free-text `ledger_entries`) maps cleanly to PostgreSQL native sequences, foreign keys, `CHECK` constraints, and `DEFERRABLE INITIALLY DEFERRED` balance triggers (verifying $\sum debit = \sum credit$ at `COMMIT` time rather than SQLite statement-order workarounds!).
2. **Replace `date('now')` & String Timestamps:** Store UTC `TIMESTAMPTZ` for event audit time (`created_at`) and explicit `DATE` (`entry_date`) in `IST` (`Asia/Kolkata`) computed in TypeScript/SQL uniformly so PostgreSQL cutoff queries require zero dialect translation.
3. **Money Types:** Keep `BIGINT` (`paise`, integer minor units) rather than `NUMERIC`/`FLOAT` when migrating `db/schema.ts` to `drizzle-orm/pg-core` so Stage 1B `BigInt` cumulative math and zero-drift integer invariants carry over unchanged.

---

## 17. Explicit Limitations & Assumptions

1. **Audit Scope (`READ-ONLY`):** Findings are derived from full repository inspection (`db/schema.ts`, `drizzle/0000`–`0049`, `lib/*.ts`, `app/api/**/*.ts`, `app/*.tsx`, `tests/*.test.mjs`, and `tests/integration/phase0-api.integration.test.mjs`) and the post-Stage-1C automated baseline. No hosted production D1 database or live Razorpay account settlement CSV was inspected (`UNVERIFIED` against live hosted production balances).
2. **Assumed Accounting Standard & Entity Model:** Target recommendations assume Indian GST (CGST/SGST/IGST) mercantile (accrual) accounting in `INR` (paise) per `tax_invoices` (`snapshot_version = 1`), treating each pharmacy (`vendor_id`) as an independent accounting entity and platform operations (`vendor_id IS NULL`) as a distinct entity scope (`D-10` stakeholder/accountant sign-off recommended before Stage 2B/2C schema changes).
3. **Draft Multi-Branch SRS (`docs/URMED_Developer_SRS.docx`):** Multi-branch consolidation (`TEN-01`..`06`) and marketplace split-payouts (`FIN-03`) remain unapproved draft requirements and were **not** assumed to exist in the current single-store architecture.
