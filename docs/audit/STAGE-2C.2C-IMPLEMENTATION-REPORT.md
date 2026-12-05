# URMedApp — Stage 2C.2C Implementation Report

**Scope:** Sales, Counter POS, COGS, Customer AR Collections, Sales Returns, Counter Refund Payouts, Online Refunds & Physical Inventory Adjustment GL Integration  
**Migration:** `drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql` (registered in `drizzle/meta/_journal.json` at `idx: 54`)  
**Default Cutover State:** Disabled (`gl_enabled = 0` / no active cutover rows seeded)

---

## 1. Cutover Routing, Zero Dual Posting & Legacy Preservation

Stage 2C.2C routes all sales, customer receipts, returns, online order lifecycle transitions, refunds, and inventory adjustments through `resolveVendorAccountingMode` and `assertNoLegacyDualPosting` (`lib/gl-cutover.ts`):

- **Default Legacy Mode Preserved (`gl_enabled = 0`):** Vendors without an active `accounting_cutover_configs` row continue writing solely to legacy `ledger_entries` with zero GL journal emissions.
- **GL Mode Single-Ledger Enforcement (`gl_enabled = 1`):** Active GL tenants validate `transactionDate >= cutover_date` (`pre_cutover_backdate_blocked` if earlier), emit balanced Stage 2C journals via `prepareBalancedJournalPosting`, and write zero rows to legacy `ledger_entries`.
- **Direct Opening-Stock Gate (`app/api/inventory/route.ts`):** Direct `POST /api/inventory` with `quantity > 0` returns HTTP `409` in GL mode (`OD-04` parity guard) so unledgered inventory cost cannot bypass AP/GL valuation (`1310`), while zero-quantity catalog batch registration and legacy mode remain intact.
- **Database Trigger Compatibility (`drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql`):** Recreated `offline_sale_events_completed_guard` (from `0045_legal_human_torch.sql`) to require strict XOR alignment: legacy vendors require balanced `ledger_entries` with zero `offline_sales` GL sources, whereas active GL vendors require a posted, balanced `journal_entries` entry via `journal_entry_sources` (`source_table = 'offline_sales'`, `posting_event = 'offline_sale_completed'`) with zero `ledger_entries`.

---

## 2. Implemented GL Workflows & Posting Mappings

### A. Counter POS Sales (`lib/offline-pos.ts`, `lib/sales-gl.ts`)
- Pre-allocates `offline_sales.id` via `allocateEntityId(db, "offline_sales")`.
- Computes paid-first COGS per line (`paidConsumed = min(qty, max(0, quantity - free_quantity))`), carrying `free_quantity` bonus stock at ₹0 financial cost (`OD-01`), and decrements `pharmacy_inventory.free_quantity` after paid units are exhausted.
- Delegates GL preparation in `mode === "gl"` to `prepareOfflineSaleGlStatements`:
  - **Dr `1011`** Cash on Hand (`cash`), **`1013`** Bank Clearing (`upi | card`), or **`1210`** Accounts Receivable — Trade Customers (`credit`, with required `party_type = 'customer'`, `party_id = customerProfileId`) = `total_paise`
  - **Cr `4120`** Offline Counter Sales = `subtotal_paise`
  - **Cr `2310` / `2320` / `2330`** Output CGST / SGST / IGST = `cgst_paise` / `sgst_paise` / `igst_paise`
  - **Dr `5011`** Cost of Goods Sold — Pharmacy Sales / **Cr `1310`** Saleable Inventory = `totalCostPaise` (omitted if ₹0 free-only)
  - **`gst_tax_ledger`:** `direction = 'output'`, `tax_event = 'sale_invoice'`

### B. Customer Credit Collections (`lib/customer-credit-collections.ts`, `lib/sales-gl.ts`)
- In `mode === "gl"`, `recordCustomerCreditCollection` replaces legacy `ledger_entries` with `prepareCustomerCreditCollectionGlStatements` inside the single atomic `db.batch()`:
  - **Dr `1011`** (`cash`) or **`1013`** (`upi | card | bank_transfer`) = `amount_paise`
  - **Cr `1210`** Accounts Receivable — Trade Customers (`party_type = 'customer'`, `party_id = customerProfileId`) = `amount_paise`

### C. Online Prepaid Orders — Payment Capture & Delivery (`lib/inventory-reservations.ts`, `app/api/orders/[id]/tracking/route.ts`, `lib/sales-gl.ts`)
- **Razorpay Payment Capture (`captureOnlineOrderPayment` → `prepareOnlinePaymentCaptureGlStatements`):**
  - Preserves compatibility with minimal legacy schemas lacking `orders.customer_profile_id` via `hasTableColumn`.
  - **Dr `1110`** Razorpay / PG Receivable Clearing / **Cr `2110`** Customer Advances & Unfulfilled Online Order Liability = `total_paise`
- **Online Order Delivery (`POST /api/orders/[id]/tracking` → `prepareOnlineOrderDeliveryGlStatements`):**
  - **Fail-Closed Gate (`OD-02` / Stage 2C.2D):** Cash-on-delivery (`payment_method = 'cod'`) delivery in GL mode fails closed with HTTP `409` awaiting Stage 2C.2D COD rider custody & self-delivery rules.
  - **Prepaid Delivery GL Entry:**
    - **Dr `2110`** Customer Advances = `total_paise`
    - **Cr `4110`** Online Sales = `subtotal_paise`
    - **Cr `2310` / `2320` / `2330`** Output GST = `cgst_paise` / `sgst_paise` / `igst_paise`
    - **Cr `4310`** Delivery Fee Income (`delivery_fee_paise`, `0` computed GST per `OD-06`)
    - **Dr `5011`** COGS / **Cr `1310`** Saleable Inventory = sum of `order_items.cost_paise` (if > 0)
    - **`gst_tax_ledger`:** `direction = 'output'`, `tax_event = 'sale_invoice'`
  - Error mapping via `mapPostingDbError` and `GlDomainError` ensures closed-period / domain errors return structured `4xx` responses instead of `500`.

### D. Sales Returns & Counter Refund Payouts (`lib/sales-returns.ts`, `app/api/vendor/operations/route.ts`, `lib/sales-gl.ts`)
- **Post-Delivery Sales Returns (`processVendorSalesReturn` → `prepareSalesReturnGlStatements`):**
  - Supports optional `idempotencyKey` (`sales_returns_vendor_idempotency_uidx`) and persists `return_category = 'post_delivery_return'` and `receivable_offset_paise` (via `hasTableColumn` compatibility check for older minimal test fixtures).
  - Fixes paid/free unit allocation and restores `pharmacy_inventory.free_quantity` proportionally when mixed paid+free returns are saleable (`sealed` / `unopened`), without falsely assigning purchase cost to ₹0 free units.
  - Offsets open customer receivable balance (`1210`, `party_type = 'customer'`) first on credit POS returns before crediting `2120` Customer Refunds Payable for any excess:
    - **Dr `4210`** Sales Returns Online or **`4220`** Sales Returns Offline = `taxable_paise`
    - **Dr `2310` / `2320` / `2330`** Output GST Reversal = `cgst_paise` / `sgst_paise` / `igst_paise`
    - **Cr `1210`** (`receivable_offset_paise`, if > 0) and/or **Cr `2120`** Customer Refunds Payable (`refund_paise - receivable_offset_paise`, if > 0)
    - **`gst_tax_ledger`:** `direction = 'output'`, `tax_event = 'credit_note_sale'`
    - **Inventory & COGS Reversal (when `returnedCostPaise > 0`):**
      - *Saleable (`sealed` / `unopened`):* **Dr `1310`** / **Cr `5011`**
      - *Non-saleable (`damaged` / `expired`):* **Dr `1320`** / **Cr `5011`** (return intake into quarantine), immediately paired with **Dr `5110`** (damaged) or **`5120`** (expired) / **Cr `1320`** (immediate impairment to keep quarantined inventory at ₹0 carrying value; Section 17(5)(h) ITC reversal remains unautomated per `OD-06`).
- **Counter Refund Payout Settlement (`recordOfflineRefundPayout` + `refund_payouts` table + `POST /api/vendor/operations` `action: "refund_payout"`):**
  - Guarded by `refund_payouts_insert_guard` (enforcing cumulative payout ≤ `MAX(0, refund_paise - receivable_offset_paise)` on completed post-delivery offline returns), `refund_payouts_no_update`, `refund_payouts_no_delete`, and idempotency key + fingerprint validation.
  - **Dr `2120`** Customer Refunds Payable / **Cr `1011`** Cash on Hand or **`1013`** Bank Clearing = `amount_paise`.

### E. Online Pre-Delivery Cancellations & Razorpay Refunds (`lib/payment-lifecycle.ts`, `lib/sales-gl.ts`)
- **`beginOrderRefund`:**
  - Blocks standalone post-delivery goodwill refunds in GL mode without a linked `salesReturnId` (HTTP `409`, `OD-06`) before invoking Razorpay.
  - Pre-delivery cancellation tags `return_category = 'pre_delivery_cancel'`, emits zero revenue/COGS/GST reversal journals, and restores `free_quantity` proportionally for mixed orders.
- **`reconcileProviderRefund` (`prepareOnlineProviderRefundGlStatements`):**
  - Detects linked sales returns via `sales_return_id` / `return_category = 'post_delivery_return'` / `journal_entry_sources` (`sales_returns`).
  - **Pre-delivery cancellation:** **Dr `2110`** Customer Advances / **Cr `1110`** Razorpay Clearing
  - **Linked post-delivery return settlement:** **Dr `2120`** Customer Refunds Payable / **Cr `1110`** Razorpay Clearing

### F. Physical Inventory Adjustments & Cycle Counts (`lib/inventory-adjustments.ts`, `lib/inventory-gl.ts`)
- Pre-allocates `inventory_adjustments.id` via `allocateEntityId(db, "inventory_adjustments")` for variance lines and delegates to `prepareInventoryAdjustmentGlStatements`:
  - **Decrease (`costPaise < 0`):** **Dr `5120`** Expiry Write-off (`expiry_write_off`) or **`5110`** Inventory Shrinkage / Loss (`damage`, `theft_shrinkage`, negative cycle count) / **Cr `1310`** Saleable Inventory
  - **Increase (`costPaise > 0`):** **Dr `1310`** Saleable Inventory / **Cr `4330`** Inventory Cycle-Count & Found-Stock Gain
  - **Zero-cost free bonus adjustments (`costPaise === 0`):** Skips GL emission cleanly (`OD-01`).
  - Stale-stock concurrency errors (`inventory_adjustment_stale` / `inventory_count_stale`) fall through cleanly from `mapPostingDbError` to `mapGuardError`, while GL trigger failures (`accounting_period_closed`, etc.) roll back the entire `db.batch()` including stock quantities.

---

## 3. Schema Additions, Sequences & Updated Documentation

- **`drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql`** & **`db/schema.ts`** & **`drizzle/meta/_journal.json` (`idx: 54`):**
  - Added `return_category`, `receivable_offset_paise`, `idempotency_key`, `request_fingerprint` + `sales_returns_vendor_idempotency_uidx` on `sales_returns`.
  - Created `refund_payouts` table + constraints + `refund_payouts_insert_guard`, `refund_payouts_no_update`, `refund_payouts_no_delete`.
  - Seeded `entity_sequences` for `offline_sales`, `inventory_adjustments`, and `refund_payouts` (registered in `lib/sequence.ts`).
  - Updated `offline_sale_events_completed_guard` for GL/legacy XOR validation.
- **`docs/audit/STAGE-2C-TRANSACTION-POSTING-MATRIX.md`:** Updated Scenarios 1, 2, 3, 4a, 4b, 4c, 5, 11a, 11b, and 11c to reflect Stage 2C.2C flows and fail-closed gates.

---

## 4. Explicitly Unresolved / Deferred Accounting Decisions (Zero Silent Assumptions)

- **`OD-01` (FEFO Tie-Breaker & Exhausted Batch Behavior):** Existing FEFO ordering (`ORDER BY date(expiry_date), id`) is preserved untouched; same-expiry multi-batch tie-breaking rules remain pending formal Owner/CA sign-off.
- **`OD-02` (COD Rider Custody & Self-Delivery):** Online COD delivery fails closed (`409`) in GL mode until Stage 2C.2D (`cod_collections`, `cod_remittances`, and `'pharmacy'` self-delivery accountability).
- **`OD-03` (Razorpay PG Settlement Batching & MDR):** Online payment clearing sits in `1110`; settlement fee/MDR expense (`5310`) and bank settlement (`1012`) remain Stage 2C.2E.
- **`OD-04` (Opening Stock & Cutover `T0` Balances):** Unledgered opening stock (`POST /api/inventory` with `quantity > 0`) is blocked (`409`) in GL mode pending formal `T0` cutover import.
- **`OD-06` (Delivery Fee GST, Goodwill Refunds, Sec 17(5)(h) ITC Reversal):** Delivery fee (`4310`) carries zero computed GST; standalone post-delivery goodwill refunds without a linked `sales_return_id` fail closed (`409`) in GL mode; Section 17(5)(h) ITC reversals (`5130` / `151x`) are not automated.

---

## 5. Changed Files & Verification Results

### Files Added or Modified in Stage 2C.2C
- **Database & Schema:** `drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql`, `drizzle/meta/_journal.json`, `db/schema.ts`, `lib/sequence.ts`, `lib/gl-shared.ts`
- **New GL Modules:** `lib/sales-gl.ts`, `lib/inventory-gl.ts`
- **Operational & API Integrations:** `lib/offline-pos.ts`, `lib/customer-credit-collections.ts`, `lib/inventory-adjustments.ts`, `lib/inventory-reservations.ts`, `lib/sales-returns.ts`, `lib/payment-lifecycle.ts`, `app/api/orders/[id]/tracking/route.ts`, `app/api/vendor/operations/route.ts`, `app/api/inventory/route.ts`
- **Documentation & Tests:** `docs/audit/STAGE-2C-TRANSACTION-POSTING-MATRIX.md`, `docs/audit/STAGE-2C.2C-IMPLEMENTATION-REPORT.md`, `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs`, `scripts/test-integration.mjs`, `tests/integration/phase0-api.integration.test.mjs`

### Final Validation Suite Results
- **TypeScript (`npx tsc --noEmit`):** PASS (0 errors)
- **ESLint (`npm run lint`):** PASS (0 errors, 0 warnings)
- **Unit Tests (`npm run test:unit`):** **342/342 PASS** (`tests/stage2c2c-sales-cogs-inventory-gl.test.mjs` 5 comprehensive multi-step test suites + all 337 Stage 0–2C.2B suites)
- **Production Build (`npm run build`):** PASS
- **Artifact Validation (`npm run validate:artifact`):** PASS
- **Miniflare D1/R2 Integration Suite (`npm run test:integration:built`):** **26/26 scenarios + post-run D1/R2 inspection PASS** (including all 55 migrations `0000`–`0054`, legacy Stage 0–2B regression suites, Stage 2C.1/2C.2B GL suites, and Stage 2C.2C HTTP `POST /api/inventory` 409 gate, `POST /api/vendor/pos/sales`, `POST /api/vendor/operations` partial return + counter `refund_payout` + over-payout 409 rejection, `POST /api/vendor/inventory-reconciliation` adjustment, and GL/GST/sequence D1 verification).

---

## 6. Stop Gate

Stage 2C.2C is complete and verified. **GL cutover remains disabled by default (`gl_enabled = 0`).** Stage 2C.2D (COD rider custody) has **not** been started.
