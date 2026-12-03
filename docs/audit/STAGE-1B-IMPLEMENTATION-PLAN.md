# URMedApp — Stage 1B Implementation Plan: Financial & Security Correctness

> **Date:** 2026-11-27
> **Scope:** Stage 1B implementation plan addressing `TF-004`, `TF-005`, `TF-009`, `TF-011`, and confirmed Stage 1B security/financial integrity findings against current code and database schema.
> **Constraints:** SQLite / Cloudflare D1 architecture preserved; no PostgreSQL migration; no unrelated UI or module rewrites; no dependency upgrades; no real Razorpay credentials or live transactions.

---

## 1. Confirmed Findings & Verification Status

| ID / Area | Confirmation Status | Summary of Confirmed Issue |
| --- | --- | --- |
| **TF-005** (Sales return calculation & state) | **Confirmed** | `app/api/vendor/operations/route.ts` computes `refund = quantity * item.unitPrice` (`unit_price_paise` or `i.sale_price_paise`), ignoring original line/invoice discounts (`discount_paise`), GST components (`cgst_paise`, `sgst_paise`, `igst_paise`, `taxable_paise`), prior cumulative returns, source sale ownership/status (`paid`/`completed`), and GST reversal ledger entries (`GST_PAYABLE` vs `SALES_RETURNS`). |
| **TF-004** (Razorpay partial refunds blocked) | **Confirmed** | Partial and multi-step Razorpay refunds are blocked at **all three layers**: (1) `drizzle/0042_solid_hardball.sql` creates `UNIQUE INDEX payment_refunds_order_uidx ON payment_refunds(order_id)` and trigger `payment_refunds_insert_guard` forcing `current_order.payment_status = 'paid'`, `inventory_status = 'committed'`, and `current_order.total_paise = NEW.amount_paise`; (2) `lib/payment-lifecycle.ts` only implements `beginFullOrderRefund` using `totalPaise`; (3) `app/api/webhooks/razorpay/route.ts` looks up `WHERE refund.provider_payment_id = ? LIMIT 1` and rejects `refund.amount !== order.totalPaise` with HTTP `409`. |
| **TF-011** (RBAC evaluation order & gating) | **Confirmed** (+1 newly confirmed route) | (a) `app/api/payments/razorpay/refund/route.ts` queries `orders` and evaluates `vendorId === profile.vendorId` / returns `404` *before* calling `requireVendorPermission(request, "sale.write")`. (b) `app/api/vendor/operations/route.ts` `GET` reads `profile.vendorId!` before `requireVendorPermission(request, "inventory.read")`, and `POST` mutates DB via `releaseExpiredReservations(db)` before checking `requireVendorPermission(...)`. (c) **Additional confirmed route:** `app/api/documents/[id]/route.ts` queries `stored_documents` and returns `400`/`404` *before* calling `requireLocalProfile(...)`, allowing unauthenticated document ID enumeration. |
| **TF-009** (Non-atomic ID allocation & integrity) | **Confirmed** | `lib/admin-expense.ts` and `lib/category-governance.ts` allocate primary keys with `SELECT COALESCE(MAX(id),0)+1` outside a write lock before `db.batch([...])`, creating a concurrency race causing primary-key `UNIQUE` failures or mismatched ledger/audit IDs. |

---

## 2. Detailed Remediation Design

### 2.1 Sales Return Financial Correctness (`TF-005`)

**Affected Files & Tables:**
- New helper module: `lib/sales-returns.ts`
- API route: `app/api/vendor/operations/route.ts`
- Database tables read/written: `orders`, `order_items`, `offline_sales`, `offline_sale_items`, `offline_sale_events`, `sales_returns`, `sales_return_items`, `payment_refunds`, `pharmacy_inventory`, `stock_ledger`, `ledger_entries`, `audit_events`
- Reporting compatibility verified against: `lib/admin-reporting.ts` (`loadAdminSalesReport` subtracts `sales_return_items.amount_paise` from `order_items.line_total_paise` / `offline_sale_items.line_total_paise`)
- DB trigger verified: `drizzle/0030_harden_runtime_integrity.sql` (`sales_return_quantity_guard`)

**Root Cause:**
1. `POST /api/vendor/operations` (`action === "return"`) queries `unitPrice` and computes `quantity * unitPrice`, omitting original discounts (`discount_paise`) and GST (`cgst_paise`, `sgst_paise`, `igst_paise`, `taxable_paise`).
2. When `item` is not matched or falls back to `i.sale_price_paise` (current inventory price), price changes after the sale corrupt historical refund amounts.
3. No ownership/status check confirms that an `online` order belongs to the vendor and has `payment_status IN ('paid', 'partially_refunded', 'refunded')` (excluding unpaid/cancelled/unconfirmed orders), nor that an `offline` sale belongs to the vendor with a `completed` event.
4. No remaining monetary cap checks cumulative returned + refunded amounts across multiple returns or online payment refunds.
5. `ledger_entries` debits full `refund` to `SALES_RETURNS` instead of separating `SALES_RETURNS` (`taxable_paise`) and `GST_PAYABLE` (`tax_paise`), leaving `GST_PAYABLE` overstated after returns.

**Proposed Correction (`lib/sales-returns.ts`):**
1. **Strict input validation**: require `sourceType IN ('online', 'offline')`, positive integer `sourceId`, positive integer `inventoryId`, positive integer `quantity`, `condition IN ('sealed', 'damaged', 'expired')`, and `reason.trim().length >= 3`.
2. **Source ownership & eligibility**:
   - `online`: load `orders` scoped by `id = sourceId AND vendor_id = vendorId`; reject (`404`) if missing; reject (`409`) if `order_status = 'cancelled'` or `delivery_status <> 'delivered'` or `payment_status NOT IN ('paid', 'partially_refunded')`. Aggregate original `order_items` for `(order_id, inventory_id)` (`SUM(quantity)`, `SUM(unit_price_paise * quantity)` gross, `SUM(discount_paise)`, `SUM(taxable_paise)`, `SUM(cgst_paise)`, `SUM(sgst_paise)`, `SUM(igst_paise)`, `SUM(line_total_paise)`). If item is absent on the order, return `404`/`409`. Note: online delivery fee (`delivery_fee_paise`) is excluded from per-item return calculation unless explicitly refunded via Razorpay partial/full refund.
   - `offline`: load `offline_sales` joined with `offline_sale_events (event_type = 'completed')` scoped by `id = sourceId AND vendor_id = vendorId`; reject (`404`) if missing. Aggregate `offline_sale_items` for `(offline_sale_id, inventory_id)`. Note `offline_sale_items` already stores line-level allocated `discount_paise`, `taxable_paise`, `cgst_paise`, `sgst_paise`, `igst_paise`, `tax_paise`, `line_total_paise`.
3. **Prior returns & deterministic cumulative rounding**:
   - Query prior non-cancelled `sales_returns` + `sales_return_items` for the same `(vendor_id, source_type, source_id, inventory_id)` (`priorQty`). Reject (`409`) if `quantity > origQty - priorQty`.
   - Also check prior returned total amount (`priorLineAmountPaise`) on that line and cumulative non-failed `payment_refunds` vs non-refund-linked `sales_returns` on the sale so cumulative returned value can never exceed original line total (`origLineTotalPaise`) or remaining refundable sale balance.
   - Use **cumulative BigInt half-up pro-ration with exact prior-delta subtraction**:
     For each component `C` in `[taxablePaise, cgstPaise, sgstPaise, igstPaise, discountPaise]`:
     - `priorC = cumAllocated(origC, priorQty, origQty)`
     - `nextC = cumAllocated(origC, priorQty + quantity, origQty)` (which equals `origC` when `priorQty + quantity === origQty`, and `Number((BigInt(origC) * BigInt(k) + BigInt(origQty) / 2n) / BigInt(origQty))` otherwise)
     - `deltaC = nextC - priorC`
     This mathematical identity guarantees `0 <= deltaC`, monotonic growth across any sequence of partial returns (e.g. `1+1+1` of `3`), and `sum(deltaC) === origC` with zero rounding drift.
   - `deltaTaxPaise = deltaCgst + deltaSgst + deltaIgst`; `refundPaise = deltaTaxable + deltaTaxPaise`. Assert `refundPaise === cumAllocated(origLineTotal, priorQty + qty, origQty) - cumAllocated(origLineTotal, priorQty, origQty)` within component sum equality (`lineTotalPaise = taxablePaise + cgstPaise + sgstPaise + igstPaise` holds identically on all tax invoice/POS/order lines).
4. **Atomic Persistence in `db.batch`**:
   - Insert `sales_returns` using a unique server-generated `return_number` and `credit_note_number`. (Allocate ID atomically or look up via `sales_returns` unique `return_number` in SQL where needed; for `audit_events` + `ledger_entries`, allocate `sales_returns` ID atomically via `entity_sequences` with test fallback, or use subquery + pre-allocated ID!)
   - Insert `sales_return_items` with `amount_paise = refundPaise`, `condition`, `disposition = condition === 'sealed' ? 'restock' : 'scrap'`. (Protected by SQLite trigger `sales_return_quantity_guard`.)
   - If `condition === 'sealed'`, atomically increment `pharmacy_inventory.quantity` and insert `stock_ledger` (`movement_type = 'sales_return_restock'`). Otherwise keep `pharmacy_inventory.quantity` unchanged (`damaged`/`expired` never re-enters sellable stock).
   - Post balanced `ledger_entries`:
     - `SALES_RETURNS` Debit `deltaTaxable`
     - `GST_PAYABLE` Debit `deltaTaxPaise` (when `deltaTaxPaise > 0`)
     - `CASH_BANK` Credit `refundPaise`
     Total Debits (`deltaTaxable + deltaTaxPaise`) == Total Credits (`refundPaise`).
   - Append `audit_events` (`action = 'sales_return.completed'`).
   - Keep `POST /api/vendor/operations` response fields backward-compatible (`{ completed: true, returnNumber, creditNote, creditNoteNumber, refundPaise, taxablePaise, taxPaise, cgstPaise, sgstPaise, igstPaise, discountPaise }`).

**Regression Risks & Controls:**
- Ensure `sales_return_items.amount_paise` stores the net GST-inclusive refunded amount so `loadAdminSalesReport` continues computing `netSalesPaise = line_total_paise - amount_paise` accurately.
- Existing `admin-operational-reporting.test.mjs` and `sales_return_quantity_guard` trigger remain 100% compatible.

---

### 2.2 Razorpay Refund Correctness (`TF-004`)

**Affected Files & Tables:**
- Schema & migration: `db/schema.ts`, new migration `drizzle/0049_stage1b_financial_integrity.sql`, `drizzle/meta/_journal.json`
- Refund service: `lib/payment-lifecycle.ts`
- API & webhook routes: `app/api/payments/razorpay/refund/route.ts`, `app/api/webhooks/razorpay/route.ts`, `app/api/customer/orders/[id]/route.ts`, `app/api/customer/orders/[id]/receipt/route.ts`

**Root Cause:**
1. `0042` enforced a 1-to-1 `UNIQUE(order_id)` index and an insert trigger requiring `amount_paise = order.total_paise` and `payment_status = 'paid'`.
2. `lib/payment-lifecycle.ts` only exposed `beginFullOrderRefund` and assumed full-order cancellation & full stock release on every refund.
3. `app/api/webhooks/razorpay/route.ts` resolved orders by `WHERE refund.provider_payment_id = ? LIMIT 1` and rejected any webhook where `refund.amount !== order.totalPaise`.

**Design Decisions & State Model:**
1. **D1 Migration (`drizzle/0049_stage1b_financial_integrity.sql`)**:
   - Preserve `drizzle/0042_solid_hardball.sql` untouched so existing migration-level trigger tests continue passing (`tests/payment-lifecycle.test.mjs`).
   - Recreate `payment_refunds` without `payment_refunds_order_uidx` (or drop `payment_refunds_order_uidx` directly — wait: `DROP INDEX IF EXISTS payment_refunds_order_uidx;` is supported cleanly in SQLite without recreating the table! Wait: check foreign keys / existing indices: dropping `payment_refunds_order_uidx` + creating non-unique `CREATE INDEX IF NOT EXISTS payment_refunds_order_idx ON payment_refunds(order_id, id);` is minimal, safe, and non-destructive!), and `DROP TRIGGER` + `CREATE TRIGGER` for `payment_refunds_insert_guard`, `payment_refunds_update_guard`, and `payment_refunds_no_delete` (keeping `COUNT = 3` matching `phase0-api.integration.test.mjs:2140`!).
   - Updated `payment_refunds_insert_guard`:
     - Enforce `order.payment_method = 'online'`, `order.payment_status IN ('paid', 'refund_pending', 'partially_refunded')`, `order.razorpay_payment_id <> ''`, `NEW.vendor_id = order.vendor_id`, `NEW.customer_profile_id = order.customer_profile_id`, `NEW.provider_payment_id = order.razorpay_payment_id`, `NEW.status = 'pending'`, `NEW.provider_refund_id IS NULL`.
     - Enforce balance ceiling atomically at DB level:
       `NEW.amount_paise > 0 AND NEW.amount_paise <= order.total_paise - COALESCE((SELECT SUM(existing.amount_paise) FROM payment_refunds existing WHERE existing.order_id = NEW.order_id AND existing.status IN ('pending', 'processed')), 0)`.
     - Allow only one concurrent `'pending'` refund per `order_id` (`NOT EXISTS (SELECT 1 FROM payment_refunds active WHERE active.order_id = NEW.order_id AND active.status = 'pending')`), preventing double-refund races cleanly!
     - Full pre-fulfilment refund vs partial refund stock guard: keep `order.inventory_status = 'committed'` (when `inventory_status` is committed on online paid orders, even partially refunded delivered orders remain `inventory_status = 'committed'`; once a full cancellation releases stock, `inventory_status` becomes `'released'` so no further refunds can be inserted!).
   - Updated `payment_refunds_update_guard`:
     - Preserve immutability of `order_id`, `vendor_id`, `customer_profile_id`, `provider_payment_id`, `refund_receipt`, `amount_paise`, `created_at`.
     - Preserve terminal `'processed'` immutability (`failed` webhook cannot reverse `processed`).
     - Allow `pending -> processed | failed`, `failed -> pending` (retry on remaining balance `<= total_paise - other non-failed`), and `sales_return_id` one-time linkage (`OLD.sales_return_id IS NULL`) matching `sales_returns.vendor_id`, `'online'`, `order_id`, `refund_paise = amount_paise`.
   - Update `db/schema.ts` `paymentRefunds` index definition to replace `uniqueIndex("payment_refunds_order_uidx")` with `index("payment_refunds_order_idx").on(table.orderId, table.id)` and `entitySequences` table definition (plus `validate-local-migrations.mjs` runs `0049` idempotently!).

2. **Idempotency & Refund Initiation (`lib/payment-lifecycle.ts` & `/api/payments/razorpay/refund`)**:
   - Accept optional `amountPaise` (`amount` in rupees or `amountPaise` integer paise, preferring explicit integer `amountPaise` with strict validation) and optional `idempotencyKey` (or `X-Idempotency-Key` header / deterministic receipt).
   - **Customer role**: continues to only allow full cancellation refund (`amountPaise === order.totalPaise` or omitted when no prior refunds exist) under `canRequestFullRefund(order, "customer")`. Customer partial refunds remain forbidden (`403`).
   - **Vendor (`sale.write`) / Admin role**: allowed to request either full pre-fulfilment cancellation refund (`canRequestFullRefund`) OR partial refund (`1 <= requestedAmount <= remainingRefundable`, including on `'delivered'` / `'completed'` / `'accepted'` / `'partially_refunded'` paid online orders, provided `inventory_status = 'committed'`). Note: if `requestedAmount` equals remaining refundable balance and order has NOT been delivered (`!['picked_up', 'out_for_delivery', 'delivered', 'completed']`), and no prior partial refunds exist, treat as full pre-fulfilment cancellation refund; otherwise treat as partial/post-fulfilment refund (`payment_refund` without cancelling remaining undelivered/delivered order items blindly!). Also allow linking an optional `salesReturnId` (for a completed online `sales_returns` belonging to that order and matching `refund_paise = amountPaise`!) when issuing a refund for returned items.
   - **Deterministic Idempotency & Retry**:
     - If an active/existing refund for the same `refund_receipt` or exact same `(orderId, amountPaise, reason)` exists:
       - If `'processed'` -> return `200 { idempotent: true, duplicate: true, refund }`.
       - If `'pending'` with `providerRefundId` -> return `200`/`202` idempotently (`duplicate: true`).
       - If `'pending'` without `providerRefundId` -> reject concurrent in-flight collision (`409` or retry safely if stalled? Keep active lock so concurrent clicks don't double-call Razorpay!).
       - If `'failed'` -> check remaining refundable balance still covers `amountPaise`, transition `failed -> pending` cleanly and retry Razorpay API (`createRazorpayRefund`), preserving `phase0-api.integration.test.mjs:1452` (`202` retry)!
   - **Razorpay API call & reconciliation**:
     - Call `createRazorpayRefund({ paymentId, amountPaise, receipt, notes, idempotencyKey: receipt })` (passing `amountPaise`, never modifying live credentials).
     - Validate provider response: `providerRefund.payment_id === order.providerPaymentId`, `providerRefund.currency === 'INR'`, `providerRefund.amount === amountPaise`.
     - **Important:** Do NOT mark `'processed'` unless Razorpay response explicitly returns `status === 'processed'`; otherwise persist `provider_refund_id` and leave `status = 'pending'` (`202`) until webhook (`refund.processed`) or reconciled confirmation arrives! (If provider returns `status === 'processed'`, call `reconcileProviderRefund` to finalize atomically.)

3. **Webhook & Status Derivation (`app/api/webhooks/razorpay/route.ts` & `lib/payment-lifecycle.ts`)**:
   - Lookup matching local `payment_refunds` record safely:
     1. First by `provider_refund_id = refund.id` (exact match).
     2. Else by `refund_receipt = refund.receipt` (when present).
     3. Else by `provider_payment_id = refund.payment_id` with `amount_paise = refund.amount` preferring `'pending'` then `'failed'` (`ORDER BY CASE status WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, id DESC LIMIT 1`).
   - Remove the `refund.amount !== order.totalPaise` rejection! Instead validate:
     - `refund.currency === "INR"` and `!refund.id` / `!refund.payment_id` checks.
     - Matched `payment_refunds.amountPaise === refund.amount` and `refund.amount <= order.totalPaise`.
     - If `refund.processed` / `refund.failed` / `refund.created` arrives asynchronously before `createRazorpayRefund` response saved `provider_refund_id`, `reconcileProviderRefund` links `provider_refund_id` cleanly.
   - Derive `orders.payment_status` accurately on settlement:
     - Query `SUM(CASE WHEN status = 'processed' THEN amount_paise ELSE 0 END) AS processedPaise` and `SUM(CASE WHEN status = 'pending' THEN amount_paise ELSE 0 END) AS pendingPaise` across all `payment_refunds` for `order_id`:
       - If `processedPaise >= order.totalPaise` -> `'refunded'`
       - Else if `processedPaise > 0` -> `'partially_refunded'`
       - Else if `pendingPaise > 0` -> `'refund_pending'`
       - Else -> Keep `'refund_pending'` only if order was already cancelled during a pre-fulfilment full refund (`order_status = 'cancelled'`), otherwise restore `'paid'` on failed partial refund!
   - Link `sales_returns` cleanly when all order items were cancelled or `salesReturnId` provided; for partial payment refunds without item return, post ledger `SALES_RETURNS` (debit) and `CUSTOMER_REFUNDS` (credit) for `refund.amount_paise` keyed by `(reference_type = 'payment_refund', reference_id = refund.id)` without overwriting earlier refunds!
   - Update `app/api/customer/orders/[id]/route.ts` & `receipt/route.ts` so `refund` returns the latest refund record deterministically (`ORDER BY id DESC LIMIT 1`), plus `refunds` summary list (`totalRefundedPaise`, `refundableRemainingPaise`), keeping existing response shape backward-compatible.

---

### 2.3 RBAC & Authorization (`TF-011`)

**Affected Files:**
- `app/api/payments/razorpay/refund/route.ts`:
  - Call `const vendorAccess = profile.role === "vendor" ? await requireVendorPermission(request, "sale.write", authenticated) : null;` IMMEDIATELY after `requireLocalProfile`, *before* parsing `orderId` / querying `orders` / returning `404`. Use `vendorAccess!.vendorId` for ownership scoping. Reject customer partial refunds (`403`).
- `app/api/vendor/operations/route.ts`:
  - `GET`: Call `const { vendorId } = await requireVendorPermission(request, "inventory.read");` FIRST, removing prior `requireLocalProfile` + `profile.vendorId!` read.
  - `POST`: Parse request body `action` -> validate valid action or map permission (`supplier_return -> "purchase.write"`, `return -> "sale.write"`, default/temperature -> `"inventory.write"`) -> call `const { profile, vendorId } = await requireVendorPermission(request, permission);` FIRST *before* calling `releaseExpiredReservations(db)` or reading/writing any tenant data.
- `app/api/documents/[id]/route.ts`:
  - Call `const { profile } = await requireLocalProfile(request, ["customer", "vendor", "admin", "delivery"], { allowIncompleteVendor: true });` FIRST *before* reading `stored_documents` or revealing `400`/`404`.
- Confirm all remaining `app/api/**` routes execute auth + permission guards before resource queries/mutations.

---

### 2.4 Financial Data Integrity & Concurrency (`TF-009`)

**Affected Files & Tables:**
- New helper: `lib/sequence.ts` (`allocateEntityId(db, "expenses" | "categories" | "sales_returns")`)
- New migration table in `drizzle/0049_stage1b_financial_integrity.sql`: `entity_sequences (entity_name TEXT PRIMARY KEY, last_value INTEGER NOT NULL DEFAULT 0)`
- Consumers: `lib/admin-expense.ts`, `lib/category-governance.ts`, `lib/sales-returns.ts`

**Root Cause & Fix:**
- `MAX(id) + 1` in `lib/admin-expense.ts` and `lib/category-governance.ts` reads the current max outside a write transaction before running `db.batch`.
- Replace with `allocateEntityId(db, entityName, tableName)`:
  1. Executes single-statement atomic write-locked sequence increment:
     `UPDATE entity_sequences SET last_value = MAX(last_value, COALESCE((SELECT MAX(id) FROM <table>), 0)) + 1 WHERE entity_name = ? RETURNING last_value AS id`.
  2. Self-heals if the row is missing (`INSERT OR IGNORE` + retry update).
  3. Preserves minimal unit-test `:memory:` compatibility (`tests/admin-expense-atomicity.test.mjs`, `tests/category-governance.test.mjs` which hand-create tables without running Drizzle migrations): only if SQLite throws `no such table: entity_sequences`, initializes `entity_sequences` (`CREATE TABLE IF NOT EXISTS entity_sequences ...`) cleanly and executes the same atomic `UPDATE ... RETURNING` rather than using an unlocked `MAX(id)+1`.
  4. In `lib/category-governance.ts`: also map SQLite `UNIQUE` constraint violations on category creation/rename cleanly to `CategoryGovernanceError(..., 409)` so concurrent duplicate creates never fail with a 500 error.
  5. Preserve single-batch transactional rollback (`expenses` + `ledger_entries` + `audit_events`; `categories` + `audit_events`).

---

## 3. Verification & Test Plan

| Suite / File | Planned Additions / Coverage |
| --- | --- |
| `tests/sales-returns.test.mjs` (new unit test) | Full online & offline returns; partial & multi-step cumulative returns (`1+1+1` rounding without drift); discounted POS & order items; intra-state CGST+SGST & inter-state IGST splits; damaged/expired non-restock disposition; cross-vendor isolation (`404`); over-return rejection (`409`); balanced `SALES_RETURNS` + `GST_PAYABLE` vs `CASH_BANK` ledger checks. |
| `tests/payment-lifecycle.test.mjs` | Update/expand unit coverage with `0049` migration triggers: partial refunds (`amount < total`), sequential partial refunds up to balance, over-balance rejection (`amount > remaining`), concurrent `'pending'` block, `processed` partial webhook status derivation (`partially_refunded` -> `refunded`), webhook matching multiple refunds on one order, failure & retry on partial refund. (Keep `0042` standalone migration test intact.) |
| `tests/admin-expense-atomicity.test.mjs` & `tests/category-governance.test.mjs` | Concurrent ID allocation tests proving distinct sequential IDs (`Promise.all`) with zero collisions while preserving atomic rollback assertions. |
| `tests/stage1b-authorization.test.mjs` (new unit test) | Negative RBAC & guard-order assertions (`401`/`403`/`404`) across `/api/payments/razorpay/refund`, `/api/vendor/operations`, `/api/documents/[id]`, ensuring unauthorized/unpermitted staff never trigger mutations (`releaseExpiredReservations`) or document/order existence probes (`404` before auth). |
| `scripts/test-integration.mjs` + `tests/integration/phase0-api.integration.test.mjs` | Extend Razorpay mock in `scripts/test-integration.mjs` to key mock refund IDs per refund receipt for partial refunds while keeping full-refund ID compatibility (`rfnd_p009_<orderId>`); test partial POS & online sales returns with discount/GST, multi-step Razorpay partial refunds + webhook settlement, denied staff (`inventory_manager`, `delivery_coordinator`) returning `403` on `/api/vendor/operations` & `/api/payments/razorpay/refund`, unauthenticated `/api/documents/1` returning `401`. |

**Full Validation Suite Required After Final Edit:**
1. `npx tsc --noEmit`
2. `npm run lint`
3. `npm run test:unit`
4. `npm run build`
5. `npm run validate:artifact`
6. `npm run test:integration`
