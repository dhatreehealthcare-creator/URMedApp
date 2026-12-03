# URMedApp — Stage 2C.2 Detailed Implementation Plan

> **Date:** 27 November 2026  
> **Precondition Completed:** Stage 2C.1 General Ledger Foundation (`0051_stage2c_gl_foundation.sql`, `lib/chart-of-accounts.ts`, `lib/accounting-periods.ts`, `lib/gl-posting.ts`, `lib/vendor-access.ts`, Admin & Vendor GL APIs; verified at `328/328` unit tests and `25/25` Miniflare integration scenarios).  
> **Gate Rule:** **Do NOT start implementing Stage 2C.2** until explicit owner approval is given on this plan and pending CA/Owner subdecisions (`OD-01`–`OD-06`).  
> **Explicit Deferral Boundary:** Stage 2C.2 covers **transaction integration, subledger workflows, basic GST recording, and cutover tooling**. Financial Statements UI/APIs (`Trial Balance`, `P&L`, `Balance Sheet`, `Cash Flow`) remain deferred to **Stage 2C.3** AFTER underlying subledgers and opening balances are reconciled (`Safeguard #12`).

---

## 1. Cross-Cutting Legacy-vs-GL Cutover & Dual-Posting Prevention Architecture

Before executing any Stage 2C.2 transaction workstream, one foundational rule guarantees **Safeguard #6 (zero duplicate posting)**, **Safeguard #9 (zero invented balances)**, and **Safeguard #10 (zero historical backfill)**:

1. **Legacy Boundary (`accounting_cutover_configs` or store/platform cutover config):**
   - Pre-cutover (`created_at / entry_date < cutover_date`) remains untouched in legacy `ledger_entries`.
   - From `cutover_date` (`T0`) onward — or for verified Stage 2C.2 workflows once switched over cleanly per entity — each business workflow calls `postBalancedJournalEntry(...)` (`lib/gl-posting.ts`) **instead of** writing ad-hoc `INSERT INTO ledger_entries` rows (`dual_write` is explicitly forbidden because mixing unguarded `ledger_entries` writes with `journal_entries` risks split truth and double counting in unified views).
   - Historical read APIs (`/api/admin/operations` legacy viewer, `/api/vendor/suppliers` pre-cutover rows) preserve read-only access to `ledger_entries` for historical `< T0` records while operational subledgers (`supplier_payments`, `customer_credit_collections`, `cod_remittances`, `razorpay_settlements`) maintain authoritative open balances.
2. **Stage 2C.1 Guard Corrections (Planned in Migration `0052` Before Workstreams Begin):**
   - Restrict `closed` period reopening strictly to Admin (`/api/admin/gl/periods`) — remove `reopen` of `'closed'` periods from `/api/vendor/gl/periods` (`OD-05`).
   - Enforce `party_type = 'rider'` + positive `party_id` in `lib/gl-posting.ts` & DB trigger `journal_entry_lines_insert_guard` for `1120` (`control_subledger = 'cod_rider'`, `OD-02`).
   - Add immutability triggers to `gst_tax_ledger` (once header is posted) and `opening_balances` (once `status = 'posted'`).

---

## 2. Workstreams Overview & Technical Design

### Workstream A — Inventory and COGS (`OD-01`)

- **Relevant Existing Modules & APIs:**
  - `lib/purchase-lifecycle.ts` (`receivePurchaseOrder`)
  - `lib/supplier-returns.ts` (`completeSupplierReturn`)
  - `lib/offline-pos.ts`, `lib/inventory-reservations.ts`, `app/api/orders/route.ts`, `app/api/orders/[id]/tracking/route.ts`
  - `lib/sales-returns.ts` (`processVendorSalesReturn`)
  - `lib/inventory-adjustments.ts` (`applyInventoryAdjustment`, `completeInventoryCount`)
  - `app/api/inventory/route.ts` (post-cutover direct stock / initial capitalization gating)
- **Expected Debit / Credit Posting Scenarios (`vendor` scope, via `lib/gl-posting.ts`):**
  1. **Purchase Receipt Inventory Cost (`receivePurchaseOrder`):** Dr `1310` Saleable Inventory (`paid_qty * purchase_price_paise`; `free_quantity = ₹0`).
  2. **Sale COGS Recognition (Online `delivered` & Offline POS `completed`):** Dr `5011` COGS / Cr `1310` Inventory (`SUM(cost_paise)` computed strictly paid-first per batch).
  3. **Sales Return COGS Reversal (`sales_returns`):**
     - If `disposition = 'restocked'` (`sealed` & unexpired): Dr `1310` Inventory / Cr `5011` COGS (`returned_cost_paise`).
     - If `disposition = 'quarantined'` (`damaged`/`expired`): Dr `1320` Quarantine Inventory / Cr `5011` COGS, plus immediate write-down/impairment Dr `5110` or `5120` / Cr `1320` (unless pending vendor claim disposition).
  4. **Manual Adjustment / Cycle Count (`inventory_adjustments`):**
     - Paid loss (`cost_paise < 0`): Dr `5110` (damage/shrinkage) or `5120` (`expired_stock`) / Cr `1310` (`ABS(cost_paise)`).
     - Free-unit loss (`free_quantity_delta < 0`, `cost_paise = 0`): no `1310` / `51xx` monetary JE (`₹0` value).
     - Paid gain (`cost_paise > 0`): Dr `1310` / Cr `4330` Inventory Cycle-Count Gain.
  5. **Direct Opening Stock (`POST /api/inventory` post-cutover):** Disable arbitrary post-cutover zero-GL inserts OR require explicit `opening_balances` / PO / Owner Capital `3010` journal (`1310` Dr / `3010` Cr).
- **Required Schema Changes:** None beyond `0050` cost columns (`cost_paise`, `unit_cost_paise`, `free_quantity`, `free_quantity_delta`) — verify `inventory_adjustments` stores paid-first split cleanly on quarantine/expired write-offs.
- **Idempotency Requirements:** `journal_entry_sources` keyed by `('purchase_receipts', id, 'grn_posted')`, `('orders', id, 'cogs_recognized')`, `('offline_sales', id, 'cogs_recognized')`, `('sales_returns', id, 'return_cogs_reversed')`, `('inventory_adjustments', id, 'stock_adjustment')`.
- **Rollback & Correction Strategy:** Reversal JE via `reverseJournalEntry` + replacement adjustment session (no direct mutation of `inventory_adjustments` or `journal_entries`).
- **Unit Tests:** Extend `tests/stage2b-financial-correctness.test.mjs` / new `tests/stage2c2-inventory-cogs.test.mjs` verifying mixed paid+free batches (`100 @ ₹10 + 20 free = ₹1,000`), paid-first depletion to `₹0` COGS on final free units, quarantined vs restocked return COGS, zero double counting.
- **Miniflare D1 Integration Tests:** Receive mixed paid+free PO -> complete partial paid sale + sale crossing into free units -> return damaged vs sealed unit -> adjust expired batch -> assert `1310` GL balance equals `SUM(MAX(quantity - free_quantity, 0) * purchase_price_paise)`.
- **Dependencies & Blockers:** Dependent on `OD-01` confirmation on multi-batch FEFO ordering & exhausted-batch restock rule (`PENDING OWNER/CA APPROVAL`, low friction). Requires period creation (`accounting_periods`) active for target entity.

---

### Workstream B — Sales and Refunds (`OD-01`, `OD-03`, `OD-06`)

- **Relevant Existing Modules & APIs:**
  - `lib/inventory-reservations.ts` (`captureOnlineOrderPayment`)
  - `app/api/orders/[id]/tracking/route.ts` (delivery completion & COD trigger)
  - `lib/offline-pos.ts` (`completeOfflineSale`)
  - `lib/sales-returns.ts` (`processVendorSalesReturn` + new counter refund payout)
  - `lib/payment-lifecycle.ts` (`reconcileProviderRefund`)
  - `lib/customer-credit-collections.ts` (`recordCustomerCreditCollection`)
- **Expected Debit / Credit Posting Scenarios:**
  1. **Online Prepaid Capture (`platform` + `vendor` bridge, see Workstream D):** Company receives funds in `1110` (`platform`) against `2200` Inter-Entity Settlement (`platform`), while pharmacy records pending customer order obligation (`2200` Due from Platform Dr / `2110` Customer Advances Cr — or unified advance upon delivery).
  2. **Online Delivery Revenue (`vendor` scope):** Dr `2110` Customer Advances (`total_paise` if prepaid) or Dr Inter-Entity / COD Settlement (`2200` if company COD custody) -> Cr `4110` Online Sales (`subtotal_paise`), `2310/2320/2330` Output GST (`order_items` exact sums), `4310` Delivery Fee Income (`delivery_fee_paise`). *(Combined with COGS leg `5011`/`1310` in the same JE batch.)*
  3. **Offline POS Sale (`vendor` scope):** Dr `1011` Cash (`cash`) / `1013` Bank Clearing (`upi`/`card`) / `1210` AR (`credit`, `party_type='customer'`, `party_id`) -> Cr `4120` POS Sales, `2310`, `2320`, `2330` *(plus COGS leg `5011`/`1310`)*.
  4. **Customer Credit Collection (`vendor` scope):** Dr `1011` or `1013` / Cr `1210` AR (`party_type='customer'`, `party_id`).
  5. **Pre-Delivery Order Cancellation Refund:** Reverses advance liability (`2110`/`2200` Dr) against Razorpay Clearing (`1110` Cr) with **zero** `4210` Sales Returns and **zero** `23xx` GST impact (`sales_returns.return_category = 'pre_delivery_cancel'`).
  6. **Sales Return (`online` & `offline`, delivered):** Dr `4210`/`4220` Sales Returns + `2310/2320/2330` Output GST (actual item sums) -> Cr `1210` AR (`party='customer'`, unpaid credit portion first) + Cr `2120` Customer Refunds Payable (remainder).
  7. **Online Linked / Standalone Refund Payout & NEW Offline POS Refund Payout:**
     - Online: Dr `2120` (`vendor`) / clears via `2200` & Cr `1110` Razorpay (`platform`).
     - Offline counter payout (`refund_payouts` table): Dr `2120` / Cr `1011` Cash or `1013` Bank Clearing so counter returns never leave perpetual hanging `2120` liabilities!
- **Required Schema Changes:**
  - New immutable table `refund_payouts` (settling offline `2120` cash/UPI payouts, preventing payout > `sales_returns.refund_paise - ar_offset`).
  - Add `return_category` column (`'post_delivery_return' | 'pre_delivery_cancel'`) on `sales_returns`.
- **Idempotency Requirements:** `journal_entry_sources` per `(table, id, event)` + unique `idempotency_key` on `refund_payouts` and `customer_credit_collections`.
- **Rollback & Correction Strategy:** Failed settlement or failed delivery rolls back atomically; voiding/reversing an incorrect offline refund payout or credit collection uses `reverseJournalEntry`.
- **Unit & Miniflare D1 Tests:** Full lifecycle for prepaid online order, COD order, POS cash/UPI/credit sales + partial collections, pre-delivery cancellation (zero return revenue), linked return + refund payout, and verification of `0` rows written to legacy `ledger_entries` post-cutover.
- **Dependencies & Blockers:** Needs Workstream A (`COGS`/`1310`), Workstream C (for COD delivery debit leg), Workstream D (for Razorpay `platform` clearing leg), and CA confirmation on `OD-06` subdecisions for standalone goodwill refund GST & delivery fee taxability.

---

### Workstream C — COD Custody (`OD-02`)

- **Relevant Existing Modules & APIs:**
  - `app/api/orders/[id]/tracking/route.ts`
  - `app/api/delivery/route.ts`
  - `db/schema.ts` (`delivery_agents`, `delivery_assignments`, `orders`)
- **Expected Debit / Credit Posting Scenarios:**
  1. **Delivery Agent Collects COD at Customer Door (`delivery_status = 'delivered'`):**
     - `platform` JE: Dr `1120` COD Cash-in-Transit (**`party_type = 'rider', party_id = agent_id`**) / Cr `2200` Inter-Entity Vendor Settlement Clearing (`total_paise`). *(Agent now holds **company cash custody**; Bank `1012` is untouched.)*
     - `vendor` JE: Dr `2200` Inter-Entity Platform Settlement Receivable / Cr `4110`, `2310–2330`, `4310` *(+ COGS `5011`/`1310`)*.
  2. **Delivery Agent Deposits / Remits Cash to Company & Company Verifies Deposit:**
     - Draft remittance created by rider/ops (`pending_verification` — **no bank GL yet!**).
     - Only when Company Admin/Finance **verifies** physical vault cash or bank deposit proof:
       - Matched verified amount: Dr `1012` Bank Current (or `1011` Company Cash Vault) / Cr `1120` COD Cash-in-Transit (`party_type = 'rider', party_id = agent_id`).
  3. **Discrepancy / Shortage Handling (`expected_paise > deposited_paise`):**
     - Verified amount posts to `1012`/`1011`; shortage **remains open inside `1120`** against `party_id = agent_id` (`status = 'discrepancy_open'`) until resolved!
     - Upon authorized shortage resolution: either subsequent cash recovery (`1012` Dr / `1120` Cr) OR explicit owner-approved shortage write-off (`5320` COD Cash Shortage Dr / `1120` Cr).
- **Required Schema Changes (Migration):**
  - Extend `journal_entry_lines_insert_guard` (`0052`) for `cod_rider` mandatory `(party_type='rider', party_id)`.
  - New tables:
    - `cod_collections` (1:1 per delivered COD `order_id`, tracks `agent_id`, `vendor_id`, `expected_paise`, `collected_paise`, `collected_at`, `custody_status`: `'in_custody' | 'remittance_submitted' | 'verified' | 'shortage_open' | 'resolved'`, `journal_entry_id`).
    - `cod_remittances` (agent deposit batch, `remittance_number`, `agent_id`, `claimed_paise`, `verified_paise`, `deposit_mode`, `bank_reference`, `proof_document_id`, `status`: `'submitted' | 'verified' | 'discrepancy' | 'rejected'`, `verified_by_profile_id`, `verified_at`, `journal_entry_id`).
    - `cod_remittance_items` (links specific `cod_collections` rows to a remittance batch cleanly).
    - `cod_discrepancies` (open shortage/excess variance per remittance/agent, resolution notes, recovery/write-off `journal_entry_id`).
- **Idempotency Requirements:** `UNIQUE(order_id)` on `cod_collections`, `UNIQUE(agent_id, idempotency_key)` on `cod_remittances`, and `journal_entry_sources` on delivery collection, deposit verification, and discrepancy resolution.
- **Rollback & Correction Strategy:** Unverified submitted remittances stay outside bank GL (`1012`) until verified and can be rejected cleanly (`submitted -> rejected`); verified GL postings can only be reversed via `reverseJournalEntry` + compensating discrepancy record.
- **Unit & Miniflare D1 Tests:** Rider delivers 2 COD orders (`1120` Dr per `agent_id`, `1012` unchanged) -> submits partial cash deposit -> finance verifies partial deposit (`1012` updated only for verified cash; shortage remains open on `1120` for that agent!) -> subsequent resolution clears remaining `1120`; reject remitting the same order twice (`409`); reject unverified/non-admin remittance verification (`403`).
- **Dependencies & Blockers:** Ready to build core `cod_collections` / `cod_remittances` verification flow; **blocked** only on **Owner subdecisions** for deposit cadence cap (`hold limit`), shortage write-off approval vs payroll deduction policy, and `deliveryMethod = 'pharmacy'` self-delivery rule (`OD-02`).

---

### Workstream D — Razorpay Settlement (`OD-03`)

- **Relevant Existing Modules & APIs:**
  - `lib/inventory-reservations.ts` (`captureOnlineOrderPayment`)
  - `lib/payment-lifecycle.ts` (`reconcileProviderRefund`)
  - `app/api/webhooks/razorpay/route.ts`
  - `orders` (`provider_settlement_ref`, `captured_at`)
- **Expected Debit / Credit Posting Scenarios (Strictly `platform` scope, `vendor_id = NULL` for `1110`/`5310`/`1012`):**
  1. **Payment Capture (`payment.captured` webhook / verify):**
     - `platform` JE: Dr `1110` Razorpay Payment Gateway Clearing (`total_paise`, gross) / Cr `2200` Inter-Entity Settlement Clearing (`total_paise`).
     - `vendor` JE: Dr `2200` Inter-Entity Platform Clearing Receivable / Cr `2110` Customer Advances (`total_paise`). *(Vendors retain full gross order proceeds; **zero** MDR ever deducted from `vendor_id`!)*
  2. **Refund Processed (`refund.processed` webhook):**
     - Reverses company liability cleanly (`2200` Dr / `1110` Cr on `platform`; vendor clears `2120`/`2110` against `2200`).
  3. **Actual Razorpay Settlement Reconciliation (`settlement.processed` / CSV-API import):**
     - Must ingest exact settled gross (`SUM(captures) - SUM(refunds)`), actual provider fee (`fee_excl_gst_paise`), actual fee GST (`fee_gst_paise`), and actual bank payout (`net_payout_paise = gross - fee - fee_gst`):
       - Dr `1012` Bank Current Account (`net_payout_paise`)
       - Dr `5310` Razorpay MDR & Transaction Fees (`fee_excl_gst_paise`, `platform` ONLY!)
       - Dr `1521/1522/1523` Input GST Provisional on MDR (`fee_gst_paise`, `platform` — or basic GST bucket pending `OD-06` CA sign-off; NEVER charged to vendor!)
       - Cr `1110` Razorpay Payment Gateway Clearing (`gross_settled_paise`)
       - Plus `gst_tax_ledger` row (`direction = 'input'`, `tax_event = 'expense_itc'`, `itc_eligibility = 'provisional'`, counterparty Razorpay GSTIN).
- **Required Schema Changes (Migration):**
  - `razorpay_settlements` (`id`, `settlement_id` UNIQUE from Razorpay `setl_*`, `settlement_utr`, `settled_at`, `settlement_date` IST, `gross_captures_paise`, `gross_refunds_paise`, `fee_excl_gst_paise`, `fee_gst_paise`, `net_payout_paise`, `status`: `'imported' | 'reconciled' | 'discrepancy'`, `journal_entry_id`, `raw_payload_hash`).
  - `razorpay_settlement_items` (`settlement_id`, `entity_type`: `'payment' | 'refund'`, `provider_entity_id`, `order_id`, `gross_paise`, `fee_paise`, `tax_paise`, `net_paise`, `UNIQUE(provider_entity_id, entity_type)`).
  - Add `'razorpay_settlement'` handling + `payment_events` dedupe key support in `app/api/webhooks/razorpay/route.ts`.
- **Idempotency Requirements:** Unique `provider_event_id` in `payment_events` + unique `settlement_id` (`setl_*`) + unique `(provider_entity_id, entity_type)` in `razorpay_settlement_items` + `journal_entry_sources('razorpay_settlements', id, 'settlement_reconciled')`.
- **Rollback & Correction Strategy:** Unreconciled/mismatched settlement imports fail validation (`409 settlement_mismatch`) cleanly without mutating `1110`/`1012`; mistaken settlement imports reverse via `reverseJournalEntry`.
- **Unit & Miniflare D1 Tests:** Capture order (`₹1,000`) + process partial refund (`₹200`) -> import Razorpay settlement (`gross ₹800`, `MDR ₹16`, `GST ₹2.88`, `net ₹781.12`) -> verify duplicate webhook / duplicate settlement ID replay returns idempotent `200`/`201` once, verify `1110` balance returns to `0`, verify `vendor` GL contains **`₹0` of `5310`**, and verify `5310` + `1012` + fee GST live strictly on `platform`.
- **Dependencies & Blockers:** MDR & Bank Settlement on `platform` can build immediately; **vendor disbursement payout scheduling (`2200 -> vendor bank`) & settlement ingestion frequency** need Owner confirmation (`OD-03`).

---

### Workstream E — Purchases and Suppliers (`OD-01`, `OD-06`)

- **Relevant Existing Modules & APIs:**
  - `lib/purchase-lifecycle.ts` (`receivePurchaseOrder`)
  - `lib/supplier-returns.ts` (`completeSupplierReturn`)
  - `lib/supplier-payments.ts` (`recordSupplierPayment`, `/api/vendor/suppliers/[id]/payments`)
  - `app/api/vendor/suppliers/route.ts` & `[id]/route.ts`
- **Expected Debit / Credit Posting Scenarios (`vendor` scope via `lib/gl-posting.ts`):**
  1. **Purchase Receipt (GRN, `receivePurchaseOrder`):**
     - Dr `1310` Inventory (`taxable_paise`, paid qty; free bonus `₹0`)
     - Dr `1521` / `1522` / `1523` Provisional Input GST (`cgst_paise`, `sgst_paise`, `igst_paise` per `OD-06` safe mode — NO eligibility presumed yet!)
     - Cr `2011` Accounts Payable — Trade Suppliers (`total_receipt_payable_paise`, **`party_type = 'supplier', party_id = supplier_id`**)
  2. **Supplier Return (`completeSupplierReturn`):**
     - Paid return: Dr `2011` Accounts Payable (`party = supplier`) -> Cr `1310` Inventory (`taxable_paise`, or `1320` if quarantined) + Cr `1521`/`1522`/`1523` Provisional Input GST Reversed (`cgst/sgst/igst_paise`).
     - Free-unit return: `total_paise = 0` (`₹0` AP/Inventory/Tax GL impact).
  3. **Supplier Payment (`recordSupplierPayment`, full & partial):**
     - Dr `2011` Accounts Payable (`amount_paise`, **`party_type = 'supplier', party_id = supplier_id`**) / Cr `1011` Cash (`cash`) or `1013` Bank Clearing (`bank_transfer`/`upi`/`cheque`/`card`).
- **Required Schema Changes (Migration):**
  - Add `supplier_gstin`, `place_of_supply_state_code`, `supply_type` (`'intrastate' | 'interstate'`) to `purchase_orders` / `purchase_receipts` / `supplier_returns`.
  - Add `cgst_paise`, `sgst_paise`, `igst_paise` columns on `purchase_receipt_items`, `purchase_receipts`, `supplier_returns`, and `supplier_return_items`.
- **Idempotency Requirements:** `journal_entry_sources` per `('purchase_receipts', id, 'grn_received')`, `('supplier_returns', id, 'debit_note_posted')`, `('supplier_payments', id, 'payment_completed')` + existing `UNIQUE(vendor_id, idempotency_key)` on `supplier_payments`.
- **Rollback & Correction Strategy:** Uncommitted PO receipt / return batch rolls back atomically; supplier return reversals / payment void adjustments create balanced reversal journals preserving `supplier_payments` immutability.
- **Unit & Miniflare D1 Tests:** Intrastate & interstate GRN with paid + free units -> partial supplier return -> partial UPI + final cash supplier payment -> verify `SUM(2011 Cr - Dr by party_id = supplier)` matches `SUM(received_payable - returns - payments)` to `0` paise and no `PURCHASES` / `PURCHASE_RETURNS` periodic rows emit post-cutover.
- **Dependencies & Blockers:** Minimal blockers! Safe to proceed early once `purchase_receipts` CGST/SGST/IGST columns and provisional `1521–1523` posting convention (`OD-06`) are confirmed in this plan.

---

### Workstream F — Basic GST Recording (`OD-06`)

- **Relevant Existing Modules & APIs:**
  - `db/schema.ts` (`gst_tax_ledger`, `tax_invoices`, `order_items`, `offline_sales`, `sales_returns`, `expenses`)
  - `lib/gl-posting.ts` (`gstTaxEntries`)
  - `lib/admin-expense.ts`
- **Expected Scope & Explicitly Safe Operations:**
  - **SAFE NOW (Stage 2C.2):**
    1. Split every online sale (`order_items`) and online sales return (`sales_return_items`) into exact `2310` CGST Output, `2320` SGST Output, `2330` IGST Output (eliminating lumped `'GST_PAYABLE'`).
    2. Split every purchase receipt and supplier return into intrastate `CGST + SGST` vs interstate `IGST` via `vendor.gst_number` vs `suppliers.gst_number` / `place_of_supply_state_code`, routing input tax to `1521–1523` (`Provisional / Pending Classification`) + recording `gst_tax_ledger` rows (`itc_eligibility = 'provisional'`).
    3. Write immutable `gst_tax_ledger` records (`sale_invoice`, `credit_note_sale`, `purchase_receipt`, `debit_note_purchase`, MDR `expense_itc` as `'provisional'`) atomically alongside each `journal_entries` post.
    4. Provide read-only GST transaction register query endpoints/views summarizing raw Output (`2310–2330`) and Pending Input (`1521–1523`) by period, HSN/taxable/CGST/SGST/IGST, and supplier GSTIN without claiming final GSTR-3B net ITC eligibility.
  - **EXPLICITLY DEFERRED UNTIL CA APPROVAL (`OD-06`):**
    - Auto-promoting `152x` -> `151x` (`Eligible ITC`)
    - Automated Section 17(5) blocked-credit routing (`5910`)
    - Automated Section 17(5)(h) ITC reversal (`5130` Dr / `151x` Cr) on expired/damaged stock write-offs
    - Delivery fee (`4310`) GST rate rules and standalone goodwill refund Section 34 rules
    - Rule 37 (180-day unpaid AP reversal), Rule 42/43 common-credit reversal, and Section 49(5) GSTR-3B set-off (`2390`)
- **Required Schema Changes (Migration):**
  - Add `gst_tax_ledger_no_update` and `gst_tax_ledger_no_delete` triggers (`0052`) tied to `journal_entries.status <> 'draft'`.
  - Add `supply_type`, `counterparty_gstin`, `cgst_paise`, `sgst_paise`, `igst_paise` on procurement tables (`purchase_receipts`, `supplier_returns`).
- **Idempotency & Rollback Strategy:** `gst_tax_ledger` rows insert inside the exact same `db.batch()` as `journal_entries`; reversal journals emit matching opposite-signed / tagged reversal rows in `gst_tax_ledger` (never mutating historical GST rows!).
- **Unit & Miniflare D1 Tests:** Intrastate 50/50 split vs interstate 100% IGST, odd-paise deterministic rounding (`floor`/`half-up`), immutable `gst_tax_ledger` triggers, and verification that NO automatic `1511–1513` credit promotion or `5130` reversal triggers fire silently.

---

## 3. Recommended Implementation Sequence & Dependency Gates

```
Stage 2C.2A (Prep, Schema 0052 & Security Fixes)
   ├── Stage 2C.2B (Workstream E + F: Purchases, Suppliers AP & Basic GST Split into 152x Provisional)  [LOW RISK - READY NOW]
   ├── Stage 2C.2C (Workstream A + B: Perpetual Inventory 1310, Paid-First COGS 5011, Sales/Returns/Payouts) [Needs OD-01 tie-breaker + OD-06 Delivery/Goodwill note]
   ├── Stage 2C.2D (Workstream C: COD Custody 1120 -> Agent Deposit -> Verification -> Discrepancies)   [Needs OD-02 Deposit Cap & Shortage Rules]
   └── Stage 2C.2E (Workstream D: Company Razorpay 1110 -> MDR 5310 -> Net Bank 1012 & 2200 Settlement) [Needs OD-03 Settlement & Vendor Payout Schedule]
          │
          ▼  (WAIT FOR CA APPROVAL OF CUTOVER DATE T0 + SIGNED OPENING BALANCES — OD-04)
Stage 2C.2F (Opening Balance Import, Cutover Lock & Subledger-to-GL Reconciliation Proof)
          │
          ▼  (AFTER SUBLEDGER == GL RECONCILIATION VERIFIED AT ZERO VARIANCE)
Stage 2C.3 (Financial Statements: General Ledger, Trial Balance, P&L, Balance Sheet A-BAL-01, Cash Flow, GST Registers)
```

| Proposed Sub-Stage | Scope | Dependencies | Acceptance Criteria | Required Approvals Before Coding | Migration? | Tests Required | Rollback Strategy |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Stage 2C.2A** Foundations & Schema `0052` | Tighten `/api/vendor/gl/periods` reopen block (`OD-05`), `cod_rider` party DB trigger + `lib/gl-posting.ts`, `gst_tax_ledger` & `opening_balances` immutability triggers, `return_category`, `refund_payouts`, GST procurement columns, `cod_*` & `razorpay_settlements` tables, `cutover` config table | Stage 2C.1 | All triggers pass D1 repeatable migration test; closed period reopen works ONLY via admin; `1120` rejects missing `rider` `party_id` | Plan sign-off | **Yes (`0052`)** | Trigger, RBAC & constraint unit tests + D1 migration check | Additive tables/columns only; down-safe prior to transaction wiring |
| **Stage 2C.2B** Workstreams E & F *(Purchases, AP & Basic GST)* | Intrastate/interstate purchase GST capture into `1521–1523` + `gst_tax_ledger`, perpetual `1310` on GRNs & supplier returns, `supplier_payments` via `lib/gl-posting.ts` | Stage 2C.2A | Every GRN, supplier return & payment posts balanced GL + `2011` (`party=supplier`); zero periodic `'PURCHASES'` post-cutover | None blocking (`OD-06` provisional bucket approved) | Covered in `0052` | Paid/free GRN, return, partial payment, `2011 == open AP` parity tests | Atomic `db.batch()` rollback; `reverseJournalEntry` for posted docs |
| **Stage 2C.2C** Workstreams A & B *(Inventory/COGS & Sales/Refunds)* | Online/POS sales + COGS (`5011`/`1310`), credit collections (`1210`), sales returns COGS + `refund_payouts` (`2120`), inventory adjustments (`5110`/`5120`/`4330`), direct stock GL gate | Stage 2C.2A, 2C.2B | `1310+1320` matches paid physical valuation; POS cash refund payout clears `2120`; pre-delivery cancels skip `4210`/`23xx`; no legacy duplicate `ledger_entries` | Confirm `OD-01` FEFO multi-batch rule; confirm `OD-06` temporary treatment for delivery GST & goodwill refunds (`deemed 0 GST until CA sign-off` or hold) | Covered in `0052` | Paid-first depletion across batches, return restock/quarantine, credit AR offset, counter payout unit & D1 tests | Feature/cutover gate keeps `< T0` isolated; batch abort + `reverseJournalEntry` |
| **Stage 2C.2D** Workstream C *(COD Custody)* | Replace `CASH_BANK` in `tracking/route.ts` with `cod_collections` + `1120` (`rider` party) / `2200`; build remittance batch upload, finance verification (`1012`/`1011`), & open discrepancy ledger | Stage 2C.2A, 2C.2C | Unremitted COD never appears in `1012`/`1011`; verified deposit clears `1120`; short deposit leaves exact balance in `1120` until resolved | **Owner approval (`OD-02`)**: deposit cadence/limit, shortage write-off rules, & `'pharmacy'` self-delivery scope | Covered in `0052` | Rider collection, partial deposit, finance verify, open discrepancy, RBAC unit & Miniflare D1 tests | Submission stays out of bank GL until verify; reversal JE + discrepancy reopen |
| **Stage 2C.2E** Workstream D *(Company Razorpay Settlement)* | Route `captureOnlineOrderPayment` & `reconcileProviderRefund` through `platform` `1110` + `2200` clearing; build `razorpay_settlements` import/webhook reconciling gross -> `1012` Bank + `5310` MDR (`platform`) + fee GST (`platform`, never vendor!) | Stage 2C.2A, 2C.2C | `1110` reconciles captures - refunds - settlements to `0`; `vendor` GL never receives `5310` or fee GST; duplicate webhooks/settlements ignored | **Owner approval (`OD-03`)**: settlement ingestion channel & company->vendor `2200` payout frequency | Covered in `0052` | Multi-order capture + refund + net MDR settlement reconciliation + replay unit & D1 tests | Raw settlement errors abort `db.batch()` (`409`); reversal JE for erroneous imports |
| **Stage 2C.2F** Opening Cutover Execution *(Blocked Pending CA)* | Attested `opening_balances` CSV/JSON staging, validation (`Dr == Cr`, all control `party_id`s), posting `opening_balance` JEs (`3020`), locking `T0` cutover, & full subledger reconciliation check | Stage 2C.2B–E, **CA Signed Balances** | Trial balance balanced at `T0`; `1210 == AR`, `2011 == AP`, `1310+1320 == Paid Stock`, `1110/1120 == open clearing` | **CA approval (`OD-04`)**: exact `T0` date + signed balances | None (uses `0052`) | Opening trial balance parity + duplicate cutover rejection + post-cutover date guard tests | `opening_balances` stay `draft` until atomic verify; reversible only by admin + audit before operational traffic |

---

## 4. Mandatory Safeguards Compliance Check

| # | Safeguard | How Enforced in Stage 2C.2 Plan |
| :-: | --- | --- |
| **1** | Every posted journal is balanced | All posting flows use `postBalancedJournalEntry` (`lib/gl-posting.ts`) + `journal_entries_post_guard` SQLite trigger. |
| **2** | Every transaction has source traceability | Mandatory `journal_entry_sources` row (`source_table`, `source_id`, `posting_event`) + `accounting_audit_log`. |
| **3** | Posting is idempotent | Scope-unique `idempotency_key` + `request_fingerprint` + `journal_entry_sources_event_uidx` + subledger idempotency keys. |
| **4** | Posted journals are immutable | `journal_entries_no_update`/`no_delete`, `journal_entry_lines_no_update`/`no_delete`, `gst_tax_ledger` immutability triggers (`0052`). |
| **5** | Corrections use reversals/adjustments | `reverseJournalEntry` only; zero in-place edits on operational subledgers or posted journals. |
| **6** | No legacy/new ledger duplication | Single-cutover router via `cutover_date` (`T0`) switches each entity/workflow from legacy `ledger_entries` to `lib/gl-posting.ts` with zero dual-write overlap. |
| **7** | COD custody & bank deposits separate | Collection debits `1120` (`rider` party); Bank `1012`/`1011` is debited strictly after Company Deposit Verification (`Workstream C`). |
| **8** | Razorpay gross/fees/net separately traceable | `razorpay_settlements` & `razorpay_settlement_items` link each payout to gross `1110`, company MDR `5310`, fee GST, and net `1012` (`Workstream D`). |
| **9** | No invented opening balances | Stage 2C.2F strictly blocked until CA-signed opening schedule & `T0` provided (`OD-04`). |
| **10** | No historical transaction backfill | Historical data remains readable in legacy `ledger_entries` (`< T0`) and is never re-imported into `journal_entries`. |
| **11** | No automated GST eligibility assumptions | Purchase/MDR Input GST parks in `1521–1523` (`itc_eligibility = 'provisional'`) until CA approves statutory ITC & reversal rules (`OD-06`). |
| **12** | No financial statements until reconciled | Trial Balance, P&L, Balance Sheet, Cash Flow remain deferred to Stage 2C.3 until `2C.2F` proves 0-paise variance across all control accounts. |
