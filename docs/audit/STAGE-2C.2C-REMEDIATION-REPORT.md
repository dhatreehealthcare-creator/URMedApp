# URMedApp — Stage 2C.2C Accounting Integrity Remediation Report

**Scope:** Remediation of findings from the Stage 2C.2C Independent Read-Only Audit  
**Migration:** `drizzle/0055_stage2c2c_accounting_remediation.sql` (registered in `drizzle/meta/_journal.json` at `idx: 55`)  
**Default Cutover State:** Disabled (`gl_enabled = 0` preserved; no Stage 2C.2D features started)

---

## 1. Executive Summary & Scope Confirmation

This remediation resolves four accounting integrity and test-coverage findings identified in the Stage 2C.2C independent audit:

1. **Finding A — Concurrent Unpaid Online Reservations on Mixed Paid/Free Batches:** Unpaid `inventory_reservations` previously tracked only total `quantity` (`reserved_quantity`), without isolating paid vs. free units at reservation time or enforcing allocation invariants at the database trigger layer.
2. **Finding B — Concurrent Credit POS Returns & Customer Collections Over-Crediting AR (`1210`):** Bilateral AR offset bounds between `sales_returns.receivable_offset_paise` and `customer_credit_collections.amount_paise` previously lacked a `BEFORE INSERT` guard on `sales_returns` and an offset-aware check in `customer_credit_collections_insert_guard`.
3. **Finding C — Incremental Mixed-Line Return Rounding & Zero-Cost Pre-Delivery Cancellation Edge Cases:** Incremental partial returns on mixed paid+free lines could drift or misallocate cost, and pre-delivery cancellation could inflate `free_quantity` on batches with `purchase_price_paise = 0` or fail `sales_return_quantity_guard` when `beginOrderRefund` omitted `paid_quantity` / `free_quantity` on `sales_return_items`.
4. **Finding D — Missing Stage 2C.2C GL-Mode HTTP Integration & Concurrency Regression Tests:** Expanded unit concurrency/rounding/zero-cost regressions and end-to-end Miniflare Worker HTTP integration tests covering GL-mode online capture, delivery, COD fail-closed `409`, credit POS collections, partial returns, and Razorpay refund settlement.

**Boundary Confirmation:** No Stage 2C.2D work (COD settlement, rider custody, payouts, or opening-balance `T0` seeding) was started, and `gl_enabled` remains `0` by default.

---

## 2. Files Changed

### Database Migration & Schema
- `drizzle/0055_stage2c2c_accounting_remediation.sql`
- `drizzle/meta/_journal.json` (`idx: 55`, `tag: "0055_stage2c2c_accounting_remediation"`)
- `db/schema.ts`

### Application Services & API Routes
- `app/api/orders/route.ts`
- `lib/inventory-reservations.ts`
- `lib/offline-pos.ts`
- `lib/inventory-adjustments.ts`
- `lib/customer-credit-collections.ts`
- `lib/sales-returns.ts`
- `lib/payment-lifecycle.ts`
- `app/api/orders/[id]/tracking/route.ts`

### Automated Tests & Reporting
- `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs`
- `scripts/test-integration.mjs`
- `tests/integration/phase0-api.integration.test.mjs`
- `docs/audit/STAGE-2C.2C-REMEDIATION-REPORT.md`

---

## 3. Root Causes, Implemented Fixes & Database Concurrency Protections

### A. Concurrent Unpaid Online Reservations on Mixed Paid/Free Inventory (`Finding A`)
- **Root Cause:** Online checkout allocated paid-first COGS in application memory, but `pharmacy_inventory` only tracked `reserved_quantity` while `inventory_reservations` and `order_items` did not store `paid_quantity` and `free_quantity`. Two concurrent unpaid checkouts reading stale `free_quantity` / `quantity` before commit could oversubscribe paid or free units, or cause COGS (`cost_paise`) and `free_quantity` decrements at Razorpay capture to diverge from the actual unreserved composition.
- **Schema & Backfill (`0055`, `db/schema.ts`):**
  - Added `pharmacy_inventory.reserved_free_quantity` (`NOT NULL DEFAULT 0 CHECK (reserved_free_quantity >= 0)`).
  - Added `paid_quantity` and `free_quantity` (`NOT NULL DEFAULT 0 CHECK (... >= 0)`) to `order_items`, `inventory_reservations`, `offline_sale_items`, and `sales_return_items`, backfilling pre-`0055` rows from existing `cost_paise` and `purchase_price_paise` ratios and syncing `reserved_free_quantity` on active reservations.
- **Database Triggers (`0055`):**
  - `pharmacy_inventory_allocation_bounds_guard` (`BEFORE UPDATE` on `quantity`, `free_quantity`, `reserved_quantity`, `reserved_free_quantity`): aborts with `inventory_allocation_bounds_invalid` if `quantity < 0`, `free_quantity < 0`, `reserved_quantity < 0`, `reserved_free_quantity < 0`, `free_quantity > quantity`, `reserved_quantity > quantity`, `reserved_free_quantity > free_quantity`, `reserved_free_quantity > reserved_quantity`, or reserved paid units `(reserved_quantity - reserved_free_quantity)` exceed physical paid units `(quantity - free_quantity)`.
  - `inventory_reservation_insert_guard` & `inventory_reservation_after_insert`: verifies `order_items` `paid_quantity`/`free_quantity`/`cost_paise` parity and atomically increments `reserved_quantity` and `reserved_free_quantity` only while unreserved paid and unreserved free units cover the request (`reservation_stock_unavailable`).
  - `inventory_reservation_identity_guard`: prevents post-insert mutation of `order_id`, `order_item_id`, `vendor_id`, `inventory_id`, `quantity`, `paid_quantity`, or `free_quantity` (`reservation_identity_immutable`).
  - `inventory_reservation_commit_guard` & `inventory_reservation_after_commit`: atomically decrements `quantity`, `free_quantity`, `reserved_quantity`, and `reserved_free_quantity` upon capture (`committed`).
  - `inventory_reservation_after_release`: releases both `reserved_quantity` and `reserved_free_quantity` upon `released` / `expired`.
- **Service & Route Updates:**
  - `app/api/orders/route.ts` calculates unreserved paid vs. unreserved free stock (`reserved_free_quantity`-aware), writes `paid_quantity` / `free_quantity` onto `order_items`, enables `trackPaidFree: true` on `prepareOnlineOrderReservation` (`lib/inventory-reservations.ts`), guards COD deductions against unreserved paid/free capacity, and maps `inventory_allocation_bounds_invalid` to HTTP `409`.
  - `lib/offline-pos.ts` and `lib/inventory-adjustments.ts` respect `reserved_free_quantity` when consuming or adjusting unreserved stock and map `inventory_allocation_bounds_invalid` to HTTP `409`.
  - `lib/inventory-reservations.ts` (`captureOnlineOrderPayment`) delegates physical `free_quantity` decrement to the `0055` commit trigger when `inventory_reservations.free_quantity` exists to prevent double-decrement.

#### Before vs. After Example (Mixed Batch: 2 Paid @ ₹100 + 2 Free @ ₹0)
- **Before:** Two concurrent unpaid checkouts of `qty = 2` could both read `quantity=4, free_quantity=2`, reserve total `qty = 2 + 2 = 4`, and either compute conflicting `cost_paise` or violate physical free/paid split upon payment capture.
- **After:** Checkout #1 reserves `paid_quantity = 2, free_quantity = 0` (`reserved_quantity = 2, reserved_free_quantity = 0, cost_paise = 20000`). Checkout #2 sees `0` unreserved paid units and `2` unreserved free units, reserving `paid_quantity = 0, free_quantity = 2` (`reserved_free_quantity = 2, cost_paise = 0`), or any racing stale payload expecting paid stock fails cleanly inside D1 with `reservation_stock_unavailable` (HTTP `409`).

---

### B. Concurrent Credit POS Returns & Customer Collections (`Finding B`)
- **Root Cause:** Without a `BEFORE INSERT ON sales_returns` ceiling trigger checking `customer_credit_collections`, and while `customer_credit_collections_insert_guard` referenced `refund_paise` instead of `receivable_offset_paise`, concurrent return and collection transactions could both read the original unpaid AR balance (`1210`) and credit `1210` twice past the original invoice amount.
- **Database Triggers (`0055`):**
  - `sales_returns_receivable_offset_guard` (`BEFORE INSERT ON sales_returns`): aborts with `sales_return_receivable_offset_invalid` if `receivable_offset_paise < 0`, `receivable_offset_paise > refund_paise`, non-credit or non-post-delivery returns carry non-zero `receivable_offset_paise`, or a credit POS return's `receivable_offset_paise` deviates from `MIN(refund_paise, MAX(0, sale.total_paise - SUM(prior.receivable_offset_paise) - SUM(completed collections)))`.
  - Upgraded `customer_credit_collections_insert_guard` (`BEFORE INSERT ON customer_credit_collections`): computes remaining collectable AR using `SUM(sr.receivable_offset_paise)` alongside completed collections, aborting any racing collection exceeding remaining receivable with `customer_credit_collection_invalid`.
- **Service Updates:**
  - `lib/sales-returns.ts` uses `receivable_offset_paise` for credit remaining calculations, handles concurrent same-key `idempotencyKey` conflict replays cleanly, and maps `sales_return_receivable_offset_invalid` and `inventory_allocation_bounds_invalid` to HTTP `409`.
  - `lib/customer-credit-collections.ts` uses `sr.receivable_offset_paise` in both receivable projection SQL (`buildReceivableProjectionSql`) and `recordCustomerCreditCollection` validation (with fallback to `sr.refund_paise` on legacy test schemas lacking `0055`).

#### Before vs. After Example (₹100 Credit POS Sale with Concurrent ₹60 Return & ₹100 Collection)
- **Before:** Concurrent requests could both observe `10000` paise open AR and commit a ₹60 AR return offset plus a ₹100 AR collection (total `16000` paise credited against `1210`).
- **After:** Whichever transaction acquires the SQLite write lock first commits against the full `10000` paise balance (`receivable_offset_paise = 6000` or collection `10000`); the second serialized transaction triggers `customer_credit_collection_invalid` or `sales_return_receivable_offset_invalid` (HTTP `409`) with zero partial ledger mutation.

---

### C. Incremental Mixed-Line Return Rounding & Zero-Cost Pre-Delivery Cancellation (`Finding C`)
- **Root Cause:**
  1. Incremental partial returns from mixed paid+free lines computed prorated amounts/costs independently without tracking exact integer `paid_quantity` and `free_quantity` already returned on `sales_return_items`, risking fractional drift or cumulative cost/free-unit mismatch with original COGS (`5011` / `1310`).
  2. Pre-delivery online order cancellation restored `free_quantity` heuristics based on `purchase_price_paise = 0` rather than persisted `order_items.free_quantity`, which could falsely classify zero-cost batches as free bonus units (`free_quantity`), and `beginOrderRefund` omitted `paid_quantity` and `free_quantity` when inserting `sales_return_items`, causing `sales_return_quantity_guard` failures in `0055`.
- **Database Trigger & Service Fixes:**
  - Upgraded `sales_return_quantity_guard` (`0055`) to enforce `(NEW.paid_quantity + NEW.free_quantity) = NEW.quantity` and separate remaining caps on `quantity`, `paid_quantity`, and `free_quantity` against source `order_items` / `offline_sale_items` minus prior non-cancelled `sales_return_items`.
  - `lib/sales-returns.ts` queries persisted `paid_quantity` / `free_quantity` on source lines and prior returns, allocates exact integer cumulative paid/free units (`cumulativeProRata`) prior to computing `returnedCostPaise`, and inserts `paid_quantity` and `free_quantity` onto `sales_return_items`.
  - `lib/payment-lifecycle.ts` (`beginOrderRefund`) and `app/api/orders/[id]/tracking/route.ts` restore exact `order_items.free_quantity` on pre-delivery cancel (never misclassifying `purchase_price_paise = 0` paid stock as free), and `beginOrderRefund` inserts `SUM(item.paid_quantity), SUM(item.free_quantity)` into `sales_return_items`.

#### Before vs. After Example
- **Incremental Return (3 units sold: 2 Paid @ ₹100 + 1 Free @ ₹0, returned as `1 + 1 + 1`):** Cumulative paid/free allocation assigns `(1, 0)` on return #1 (`10000` cost), `(1, 0)` on return #2 (`10000` cost), and `(0, 1)` on return #3 (`0` cost) -> exact sum `(2, 1)` and `20000` paise `1310` / `5011` reversal with `0` fractional drift at every step.
- **Zero-Cost Paid Batch Cancel (`purchase_price_paise = 0`, `paid_quantity = 2, free_quantity = 0`):** Pre-delivery cancellation restores `quantity += 2, free_quantity += 0` (leaving `free_quantity = 0`) and records `sales_return_items (quantity = 2, paid_quantity = 2, free_quantity = 0)`.

---

### D. Unit Regression & Packaged Worker HTTP Integration Coverage (`Finding D`)
- **Unit & Helper-Level Concurrency/Rounding Regressions (`tests/stage2c2c-sales-cogs-inventory-gl.test.mjs`):**
  - *Fix A (Helper/Trigger Sequence):* Sequential `prepareOnlineOrderReservation` / `releaseExpiredReservations` / `captureOnlineOrderPayment` / `prepareOnlineOrderDeliveryGlStatements` checks verifying `reserved_free_quantity`, stale reservation abort (`reservation_stock_unavailable`), expiry/duplicate release idempotency, idempotent capture, and delivery COGS reconciliation (`1310` / `5011`).
  - *Fix B (`db.beforeNextBatch` Simulated Race Hooks):* Pre-batch SQLite injection checks simulating concurrent credit POS collection before return (`sales_return_receivable_offset_invalid`, zero leaked return/JE rows) and concurrent return before collection (`customer_credit_collection_invalid`), plus same-key replay and mismatched-key `409` checks.
  - *Fix C (Incremental Rounding & Zero-Cost Cancel):* `1 + 1 + 1 + 1 + 1` incremental return parity on a mixed `4 paid + 1 free` line (`0` fractional drift, exact `1310` reconciliation per step) and `purchase_price_paise = 0` pre-delivery cancellation preserving `free_quantity = 0`.
- **Database-Level Concurrency & Migration Verification:**
  - Verified independently against full `0000`–`0055` SQLite migrations using async `Promise.allSettled` interleaving across unpaid mixed-batch checkouts, different-item credit returns, and return-vs-collection races.
- **Packaged Worker HTTP Concurrency & GL Integration Suite (`scripts/test-integration.mjs`, `tests/integration/phase0-api.integration.test.mjs`):**
  - End-to-end GL-mode Worker HTTP journeys: `/api/payments/razorpay/verify`, `POST /api/orders/[id]/tracking` (`delivered` and COD `409`), pre-delivery cancellation + Razorpay webhook, linked post-delivery return + Razorpay webhook, credit POS `/api/vendor/pos/receivables`, partial/incremental returns, and `refund_payout` settlement.
  - Real packaged Worker HTTP `Promise.allSettled` concurrency scenarios against live Miniflare D1: (1) concurrent `POST /api/orders` reservations on a mixed paid/free batch (verifying conflict rejection, subsequent free-unit allocation, duplicate capture & duplicate cancel release idempotency, and exact `5011`/`1310` COGS), and (2) concurrent credit POS return vs. collection and concurrent different-item returns via `POST /api/vendor/operations` and `POST /api/vendor/pos/receivables` with D1 AR & GL journal reconciliation.

---

## 4. Remaining Limitations & Open Governance Items

1. **D1 Batch / SQLite Trigger Serialization:** Trigger invariants (`0055`) rely on SQLite single-writer statement serialization per D1 batch; application-level `db.batch(...)` retries or concurrent requests failing with domain trigger tokens cleanly roll back the full batch with HTTP `409`.
2. **Deferred `OD-06` Policies:** Section 17(5)(h) ITC reversal on damaged/expired write-offs/returns and GST treatment of delivery fees remain manually documented (`0` auto-posted delivery GST / `0` auto ITC reversal) until explicit tax-policy finalization.
3. **Stage 2C.2D Not Started:** COD delivery (`409`), rider cash custody, PG settlement payout netting, and `T0` opening-balance seeding remain out of scope pending Stage 2C.2D approval.

---

## 5. Final Workspace Validation Checklist

Validation executed against the final repository state:
- `npx tsc --noEmit`
- `npm run lint`
- `npm run test:unit`
- `npm run build`
- `npm run validate:artifact`
- `npm run test:integration:built`
