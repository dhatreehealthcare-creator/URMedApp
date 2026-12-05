# URMedApp — Stage 2C.2B Implementation Report

**Scope:** Purchases, Supplier Returns, Supplier Payments & Basic Input GST Recording (`Provisional 1521–1523` + `gst_tax_ledger`)  
**Migration:** `drizzle/0053_stage2c2b_procurement_gst_gl.sql` (registered in `drizzle/meta/_journal.json` at `idx: 53`)  
**Default Cutover State:** Disabled (`gl_enabled = 0` / no active cutover rows seeded)

---

## 1. Cutover Control Architecture & No-Dual-Posting Guarantee

Stage 2C.2B introduces `accounting_cutover_configs` and `lib/gl-cutover.ts` (`resolveVendorAccountingMode`, `getVendorCutoverConfig`, `configureVendorGlCutover`, `assertNoLegacyDualPosting`):

- **Default Legacy State:** No active `accounting_cutover_configs` rows are seeded in `0053_stage2c2b_procurement_gst_gl.sql`. Every vendor without an active row (`gl_enabled = 1` + valid `cutover_date`) resolves to `mode: "legacy"`, preserving Stage 2B `ledger_entries` behavior untouched with `0` GL rows emitted.
- **Valid Cutover Authority:** `configureVendorGlCutover` ([gl-cutover.ts](file:///d:/Dhatree/URMedApp/lib/gl-cutover.ts)) explicitly requires an active company administrator profile (`account_profiles.role = 'admin' AND status = 'active'`), reinforced by database triggers `accounting_cutover_configs_insert_guard` and `accounting_cutover_configs_update_admin_guard` in [0053_stage2c2b_procurement_gst_gl.sql](file:///d:/Dhatree/URMedApp/drizzle/0053_stage2c2b_procurement_gst_gl.sql) (`403 cutover_admin_required`). Once `system_posting` or `opening_balance` entries exist in `journal_entries`, `accounting_cutover_configs_lock_guard` and `accounting_cutover_configs_no_delete` prevent disabling GL or altering `cutover_date`.
- **Single-Ledger Routing (Zero Dual Posting):**
  - `mode === "legacy"` → writes `ledger_entries` only; emits zero `journal_entries` / `gst_tax_ledger` rows.
  - `mode === "gl"` → validates `transactionDate >= cutover_date` (blocking pre-cutover backdating with HTTP `409 pre_cutover_backdate_blocked`) and writes balanced Stage 2C GL entries via `prepareBalancedJournalPosting` only, with zero writes to legacy `ledger_entries`.
- **Payable View Reconciliation:** `app/api/vendor/suppliers/route.ts` and `app/api/vendor/suppliers/[id]/route.ts` aggregate net Accounts Payable from both legacy `ledger_entries` (`ACCOUNTS_PAYABLE` / `SUPPLIER_PAYABLE`) and posted/reversed GL account `2011` (`party_type = 'supplier'`), and union GL `2011` lines into the supplier ledger detail view without double counting.

---

## 2. Workstream Implementations

### Workstream A — Purchase Orders & Goods Receipts (GRNs)

- **PO Creation & Lifecycle (`app/api/purchases/route.ts`, `lib/purchase-lifecycle.ts`):**
  - Creating a `draft` PO, approving (`approved`), or cancelling (`cancelled`) writes **0** GL entries.
  - PO creation resolves non-fabricated GST context (`supplier.gst_number` vs `vendors.gst_number`) via `resolveProcurementTaxContext(..., { requireForGl: false })` and persists line and header `cgst_paise`, `sgst_paise`, `igst_paise`, `supplier_gstin`, `place_of_supply_state_code`, and `supply_type` onto `purchase_orders` and `purchase_order_items`.
- **Accepted GRN (`receivePurchaseOrder` in `lib/purchase-lifecycle.ts`, `app/api/purchases/[id]/route.ts`):**
  - Pre-allocates `purchase_receipts.id` via `allocateEntityId(db, "purchase_receipts")`.
  - Validates paid receipts against remaining `orderedQuantity` and free bonus receipts against remaining `orderedFreeQuantity`.
  - Supports optional `idempotencyKey` with SHA-256 request fingerprinting (`purchase_receipts_vendor_idemp_uidx`).
  - Values paid units using cumulative half-up pro-rata allocation and values `free_quantity` bonus stock at ₹0 financial cost (`freeQuantity` increments inventory quantity only).
  - In `mode === "gl"`, delegates to `preparePurchaseReceiptGlStatements` (`lib/procurement-gl.ts`) inside the same `db.batch()`:
    - **Dr `1310`** `Inventory — Saleable Pharmacy Stock (At Paid Cost)` = `taxable_paise`
    - **Dr `1521`** `CGST Input Provisional` = `cgst_paise` (intrastate)
    - **Dr `1522`** `SGST Input Provisional` = `sgst_paise` (intrastate)
    - **Dr `1523`** `IGST Input Provisional` = `igst_paise` (interstate)
    - **Cr `2011`** `Accounts Payable — Trade Suppliers` (`party_type = 'supplier'`, `party_id = supplierId`) = `total_paise`
    - **`gst_tax_ledger`:** `direction = 'input'`, `tax_event = 'purchase_receipt'`, `itc_eligibility = 'provisional'`
  - Free-only GRNs with `total_paise === 0` skip financial journal creation cleanly.

### Workstream B — Supplier Returns

- **`completeSupplierReturn` (`lib/supplier-returns.ts`, `app/api/vendor/operations/route.ts`):**
  - Pre-allocates `supplier_returns.id` via `allocateEntityId(db, "supplier_returns")` and supports optional `idempotencyKey` (`supplier_returns_vendor_idemp_uidx`).
  - Inspects `pharmacy_inventory.quarantine_status`: returns from `'available'` stock credit **`1310`**; returns from quarantined/damaged/expired batches (`quarantine_status <> 'available'`) credit **`1320`** (`Inventory — Quarantined / Damaged / Expired Stock (Pending Disposition)`).
  - Recreated trigger `supplier_return_quantity_guard` in `0053` enforces non-negative paid/free bounds, pure free-only return eligibility (`quantity = 0, free_quantity >= 1`), matching `vendor_id`, remaining per-item paid/free ceilings, and physical `pharmacy_inventory.quantity` and `pharmacy_inventory.free_quantity` inside the SQLite transaction before commit so concurrent depletion cannot leave committed GL or return rows.
  - In `mode === "gl"`, delegates to `prepareSupplierReturnGlStatements`:
    - **Dr `2011`** `Accounts Payable — Trade Suppliers` (`party_type = 'supplier'`, `party_id = supplierId`) = `total_paise`
    - **Cr `1310` or `1320`** = `taxable_paise`
    - **Cr `1521` / `1522` / `1523`** Provisional Input GST = `cgst_paise` / `sgst_paise` / `igst_paise`
    - **`gst_tax_ledger`:** `direction = 'input'`, `tax_event = 'debit_note_purchase'`, `itc_eligibility = 'provisional'`

### Workstream C — Supplier Payments

- **`recordSupplierPayment` (`lib/supplier-payments.ts`):**
  - Preserves outstanding-balance guards (`total - returned - paid`), `supplier_payments_insert_guard`, and `idempotencyKey` + `requestFingerprint` protection.
  - In `mode === "gl"`, replaces legacy `ledger_entries` statements with `prepareSupplierPaymentGlStatements` inside the single atomic `db.batch()`:
    - **Dr `2011`** `Accounts Payable — Trade Suppliers` (`party_type = 'supplier'`, `party_id = supplierId`) = `amount_paise`
    - **Cr `1011`** `Cash on Hand (Store Counter / Petty Cash)` when `payment_mode === 'cash'`, or **Cr `1013`** `Bank Clearing (UPI / Card / NEFT / Cheque In-Transit)` for `upi | bank_transfer | cheque | card`
  - Emits zero `gst_tax_ledger` rows.

### Workstream D — Basic GST Handling & Validation

- Implemented in `lib/procurement-gst.ts` (`extractGstinStateCode`, `resolveProcurementTaxContext`, `splitTaxPaiseBySupplyType`, `resolveLineGstSplit`):
  - **No Fabrication:** Never invents `supplier_gstin`, `place_of_supply_state_code`, or `supply_type`.
  - **Intrastate vs. Interstate Split:** Matching 2-digit GSTIN/PoS state codes produce `intrastate` (`CGST = floor(tax / 2)`, `SGST = tax - CGST`, `IGST = 0`); differing state codes produce `interstate` (`IGST = tax`, `CGST = SGST = 0`). Conflicting explicit `supplyType` and state codes fail with `409`.
  - **Missing Classification Guard:** When GL cutover is active (`mode === "gl"`) and `tax_paise > 0`, missing/invalid counterparty GSTIN or place-of-supply state code fails safely with HTTP `409 missing_procurement_gst_classification` before writing any operational or GL rows.
  - **Stage Boundaries:** Records input GST strictly in Provisional Input GST accounts (`1521–1523`) with `itc_eligibility = 'provisional'` — zero automatic eligible ITC claims (`1511–1513`), blocked credits, Rule 42/43 reversals, or GSTR-3B settlement entries.

---

## 3. Atomicity, Idempotency & Schema Additions

- **`lib/gl-posting.ts` Refactor:** Extracted `prepareBalancedJournalPosting(input)` (reused by `postBalancedJournalEntry` and all procurement GL helpers in `lib/procurement-gl.ts`). Every operational mutation (receipt/return/payment, inventory/order/stock-ledger update, GL draft → lines → source → `gst_tax_ledger` → posted → `accounting_audit_log`) commits or rolls back inside a **single D1 `db.batch()`**. Failed GL constraints (`accounting_period_closed`, `accounting_period_soft_closed`, invalid COA, missing GST metadata) roll back the operational row cleanly (`GlDomainError` mapped to domain errors).
- **Schema (`drizzle/0053_stage2c2b_procurement_gst_gl.sql`, `db/schema.ts`, `lib/sequence.ts`):**
  - Added `accounting_cutover_configs` with immutability triggers (`accounting_cutover_configs_lock_guard`, `accounting_cutover_configs_no_delete`).
  - Added GST split columns (`supplier_gstin`, `place_of_supply_state_code`, `supply_type`, `cgst_paise`, `sgst_paise`, `igst_paise`) and `purchase_receipts` / `supplier_returns` idempotency columns & partial unique indexes (`purchase_receipts_vendor_idemp_uidx`, `supplier_returns_vendor_idemp_uidx`).
  - Seeded `entity_sequences` for `purchase_receipts` and `supplier_returns`.

---

## 4. Verification Results & Audit Remediation Files

### Audit Remediation Files Updated After Initial Audit

- `drizzle/0053_stage2c2b_procurement_gst_gl.sql` — added `accounting_cutover_configs_insert_guard` and `accounting_cutover_configs_update_admin_guard` (`cutover_admin_required`), and strengthened `supplier_return_quantity_guard` with `pharmacy_inventory.free_quantity` & `vendor_id` abort checks inside `db.batch()`.
- `lib/gl-cutover.ts` — enforced active `role = 'admin'` actor check inside `configureVendorGlCutover`.
- `lib/gl-posting.ts` — mapped `cutover_admin_required` to HTTP `403` in `mapPostingDbError`.
- `lib/purchase-lifecycle.ts` — verified `orderedFreeQuantity` comparison on free-quantity receipt validation (line 272).
- `tests/stage2c2b-procurement-gl.test.mjs` — added regression tests for `orderedFreeQuantity > orderedQuantity` receipts, concurrent `completeSupplierReturn` & `free_quantity` depletion atomicity, and unauthorized/non-admin/inactive-admin cutover rejection.

### Complete Final-Tree Validation Results

- **TypeScript (`npx tsc --noEmit`):** PASS (0 errors)
- **ESLint (`npm run lint`):** PASS
- **Production Build (`npm run build`):** PASS
- **Artifact Validation (`npm run validate:artifact`):** PASS
- **Unit Tests (`npm run test:unit`):** **337/337 PASS** (`tests/stage2c2b-procurement-gl.test.mjs` expanded to 6 test suites including audit remediation regressions alongside legacy Stage 0–2C.2A suites)
- **Miniflare D1/R2 Integration Suite (`npm run test:integration:built`):** **25/25 PASS**, including all 54 packaged migrations (`0000`–`0053`), default legacy Stage 2B regression verification, Stage 2C.1/2C.2A verification, and end-to-end Stage 2C.2B HTTP procurement → GL cutover verification (`POST /api/purchases`, `POST /api/purchases/[id]`, `POST /api/vendor/operations`, `POST /api/vendor/suppliers/[id]/payments`, `GET /api/vendor/suppliers/[id]`).

---

## 5. Deferred Scope & Open Items Before Activation

- **Explicitly Deferred (Not Implemented in Stage 2C.2B):** Sales/POS & COGS GL integration (Stage 2C.2C), Customer AR / Razorpay settlement / COD custody GL (Stage 2C.2D), ITC eligibility review & GSTR-3B offset automation (Stage 2C.3), historical opening-balance cutover import/activation UI, and Financial Statements / Trial Balance UI (Stage 2D).
- **Pre-Activation Operational Prerequisites:** Before enabling `gl_enabled = 1` for a pharmacy tenant, confirm CA-approved `cutover_date`, ensure active supplier master records carry verified 15-character GSTINs, ensure vendor GSTIN is populated, and maintain open `accounting_periods` covering posting dates.
