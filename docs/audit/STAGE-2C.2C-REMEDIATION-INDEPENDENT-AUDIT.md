# Independent Read-Only Audit — Stage 2C.2C Remediation

**Audit Mode:** Strictly read-only inspection of final source code, SQLite/D1 migrations, tests, and packaged Worker integration suite  
**Reviewed Documents:** `docs/audit/STAGE-2C.2C-IMPLEMENTATION-REPORT.md`, `docs/audit/STAGE-2C.2C-REMEDIATION-REPORT.md`  
**Target Migration:** `drizzle/0055_stage2c2c_accounting_remediation.sql` (`idx: 55` in `drizzle/meta/_journal.json`)  
**Default GL Cutover State:** Disabled (`gl_enabled = 0`, verified zero seeded cutover rows)  
**Stage 2C.2D Scope:** Not started

---

## Summary Matrix

| Audit Area | Status | Notes |
| --- | --- | --- |
| 1. Online reservation concurrency | **PASS** | DB triggers + `reserved_free_quantity` + paid/free split prevent over-reservation and double-costing |
| 2. Credit POS return & collection concurrency | **PASS** | `sales_returns_receivable_offset_guard` + `customer_credit_collections_insert_guard` enforce bilateral `1210` limit |
| 3. Incremental paid/free return & pre-delivery cancel | **PASS** | `cumulativeProRata` integer split reconciles exact `1310`/`5011`; zero-cost batch cancel preserves `free_quantity = 0` |
| 4. Migration `0055` & database integrity | **PASS** | Clean `0000`–`0055` fresh apply + pre-`0055` upgrade backfill (one minor expired-TTL pre-`0055` zero-cost-free note) |
| 5. HTTP integration coverage | **PARTIAL** | 6 single-flow GL HTTP journeys pass; concurrent mixed reservation & concurrent credit return/collection lack HTTP tests |
| 6. Existing accounting controls (`OD-01`–`OD-06`) | **PASS** | `gl_enabled = 0`, no dual posting, no `T0` fabrication, FEFO intact, COD `409`, `OD-06` unchanged |
| 7. Six-command validation suite | **PASS** | All 6 commands exited `0` against the unmodified final workspace (`345/345` unit, `27/27` integration) |

---

## 1. Online Reservation Concurrency — **PASS**

### Original Defect
Unpaid `inventory_reservations` previously tracked only total `quantity` (`pharmacy_inventory.reserved_quantity`) without persisting or enforcing `paid_quantity` and `free_quantity` at reservation time, allowing concurrent unpaid checkouts on mixed paid+free batches to race on paid vs. free composition before Razorpay capture.

### Verified Code & Database Evidence
- **Schema (`drizzle/0055_stage2c2c_accounting_remediation.sql`, `db/schema.ts`):** Added `pharmacy_inventory.reserved_free_quantity`, `order_items.paid_quantity` / `free_quantity`, and `inventory_reservations.paid_quantity` / `free_quantity`.
- **Database Triggers (`drizzle/0055_stage2c2c_accounting_remediation.sql`):**
  - `pharmacy_inventory_allocation_bounds_guard` (`L78-91`) rejects negative counts, `free_quantity > quantity`, `reserved_free_quantity > free_quantity`, `reserved_free_quantity > reserved_quantity`, and `(reserved_quantity - reserved_free_quantity) > (quantity - free_quantity)` (`inventory_allocation_bounds_invalid`).
  - `inventory_reservation_insert_guard` (`L95-125`) enforces `(paid_quantity + free_quantity) = quantity`, active status, non-expired `expires_at`, exact parity with `order_items.paid_quantity` / `free_quantity`, `item.cost_paise = NEW.paid_quantity * COALESCE(inventory.purchase_price_paise, 0)`, and remaining unreserved paid & free capacity.
  - `inventory_reservation_after_insert` (`L129-143`) atomically updates both `reserved_quantity` and `reserved_free_quantity` with capacity predicates (`reservation_stock_unavailable`).
  - `inventory_reservation_identity_guard` (`L147-158`) locks `order_id`, `order_item_id`, `vendor_id`, `inventory_id`, `quantity`, `paid_quantity`, and `free_quantity`.
  - `inventory_reservation_commit_guard` & `inventory_reservation_after_commit` (`L162-203`) atomically decrement `quantity`, `free_quantity`, `reserved_quantity`, and `reserved_free_quantity`; `inventory_reservation_after_release` (`L207-220`) decrements `reserved_quantity` and `reserved_free_quantity` on release/expiry.
- **Application Services & Routes:**
  - `app/api/orders/route.ts` (`L195-249, L319-372, L398-400`) preserves existing FEFO (`ORDER BY date(i.expiry_date), i.id`), computes paid-first split from unreserved paid vs. unreserved free stock, passes `trackPaidFree: true` to `prepareOnlineOrderReservation`, protects COD deductions against `reserved_free_quantity`, and maps `inventory_allocation_bounds_invalid` to HTTP `409`.
  - `lib/inventory-reservations.ts` (`L200-230, L244-330`) skips duplicate `free_quantity` subtraction when `0055`'s `inventory_reservations.free_quantity` trigger handles commits atomically, maintains single atomic `db.batch(...)` for inventory/order/journal writes, and returns idempotent `{ committed: false, duplicate: true }` on repeat capture and `0` changes on repeat release.
  - `lib/offline-pos.ts` (`L517-667`) and `lib/inventory-adjustments.ts` (`L103-129, L150-156`) both subtract `reserved_free_quantity` before computing unreserved paid/free units.

### Reproduction & Test Evidence
- **Independent Reproduction (full `0000`–`0055` SQLite with `Promise.allSettled` async barrier):** On a mixed batch (`4` qty = `2` paid @ `10000` + `2` free @ `0`), two concurrent unpaid checkouts requesting `2` units each resulted in `1` committed reservation (`paid=2, free=0`) and `1` atomic rollback rejecting with `reservation_stock_unavailable`. Re-reading unreserved stock for retry reserved the remaining `0` paid + `2` free units cleanly (`reserved_quantity=4, reserved_free_quantity=2`). Subsequent release, duplicate release, capture, and duplicate capture preserved exact physical/reserved balances and idempotency.
- **Unit Suite Reference:** `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs:1147-1217` (direct helper/SQL sequential test verifying `reserved_free_quantity`, expiry release, idempotent capture, and `5011`/`1310` delivery COGS of `30000` matching committed `cost_paise`).

---

## 2. Credit POS Return and Collection Concurrency — **PASS**

### Original Defect
Concurrent credit POS returns (including returns against different line items) and concurrent return vs. `customer_credit_collections` requests could read the same pre-transaction receivable balance and over-credit GL account `1210`.

### Verified Code & Database Evidence
- **Database Triggers (`drizzle/0055_stage2c2c_accounting_remediation.sql`):**
  - `sales_returns_receivable_offset_guard` (`BEFORE INSERT ON sales_returns`, `L265-320`) rejects negative or excess `receivable_offset_paise`, enforces `0` offset on non-credit/non-offline/cancel rows, and requires credit POS post-delivery return `receivable_offset_paise` to equal `MIN(NEW.refund_paise, MAX(0, sale.total_paise - SUM(prior.receivable_offset_paise) - SUM(completed collections)))` (`sales_return_receivable_offset_invalid`).
  - Upgraded `customer_credit_collections_insert_guard` (`BEFORE INSERT ON customer_credit_collections`, `L324-355`) checks `NEW.amount_paise <= MAX(0, sale.total_paise - SUM(sr.receivable_offset_paise) - SUM(completed collections))` (`customer_credit_collection_invalid`).
- **Application Services:**
  - `lib/sales-returns.ts` (`L176-231, L372-387, L515-518, L731-754`) computes remaining credit AR using `receivable_offset_paise`, replays concurrent identical `idempotencyKey` inserts cleanly in `catch`, rejects key reuse with mismatched payload (`409`), and maps `sales_return_receivable_offset_invalid` to HTTP `409`.
  - `lib/customer-credit-collections.ts` (`L146-188, L269-308, L413-431`) projects outstanding receivables via `sr.receivable_offset_paise`, handles concurrent same-key replays, and maps trigger aborts (`customer_credit_collection_invalid`) to HTTP `409` with full D1 batch rollback.

### Reproduction & Test Evidence
- **Independent Reproduction (`Promise.allSettled` on full migrated DB):**
  1. On a `63000`-paise two-item credit sale after a `40000`-paise collection (`23000` AR remaining), concurrent returns against **Item A** and **Item B** serialized in SQLite so only `1` return committed (`receivable_offset_paise = 23000` or `21000`) and the racing return aborted; total AR credits (`collections + receivable_offset_paise`) stayed `<= 63000`.
  2. On a fresh `42000`-paise credit sale, concurrent full return (`42000`) + cash collection (`30000`) allowed `1` winner and rejected the loser atomically.
- **Unit Suite Reference:** `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs:1219-1322` (uses `db.beforeNextBatch` hook rather than `Promise.all`, plus same-key replay & conflicting-key `409` checks).

---

## 3. Incremental Paid/Free Return Allocation & Zero-Cost Pre-Delivery Cancellation — **PASS**

### Original Defect
Repeated partial returns across mixed paid/free sale lines risked fractional rounding drift between returned inventory cost and GL `1310` / `5011`; additionally, pre-delivery cancellation restored `free_quantity` heuristics based on `purchase_price_paise = 0` (misclassifying zero-cost paid stock as free) and omitted `paid_quantity`/`free_quantity` when inserting `sales_return_items`.

### Verified Code & Database Evidence
- **Database Trigger (`0055` `L224-263`):** `sales_return_quantity_guard` enforces `(NEW.paid_quantity + NEW.free_quantity) = NEW.quantity` and separate remaining caps on `quantity`, `paid_quantity`, and `free_quantity` against `order_items` / `offline_sale_items` minus prior non-cancelled `sales_return_items`.
- **Service Logic:**
  - `lib/sales-returns.ts` (`L55-68, L490-510, L668-708`) uses persisted `paid_quantity`/`free_quantity` on source items & prior returns, allocates exact integer cumulative paid/free quantities via `cumulativeProRata`, derives `returnedCostPaise` over `paidUnitsReturned` out of `originalPaidQty`, restores `free_quantity` only for saleable (`sealed` + non-expired) returns, and persists `paid_quantity`/`free_quantity` onto `sales_return_items`.
  - `lib/payment-lifecycle.ts` (`beginOrderRefund`, `L311-443`) and `app/api/orders/[id]/tracking/route.ts` (`L241-280`) restore `SUM(item.free_quantity)` from `order_items`, never treating `purchase_price_paise = 0` paid units as free stock, and `beginOrderRefund` inserts `SUM(item.paid_quantity), SUM(item.free_quantity)` into `sales_return_items`.

### Test Evidence
- `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs:1324-1399` executes `1+1+1+1+1` incremental returns against a `4 paid + 1 free` line verifying exact `10000` cost multiples on every step (`cumPaidReturned = 4`, `cumFreeReturned = 1`, `cumCostReturned = 40000`, `1310` parity at each step), plus pre-delivery cancel of a `purchase_price_paise = 0, paid_quantity = 2, free_quantity = 0` order restoring `{ quantity: 3, free_quantity: 0 }`, and trigger abort on direct `free_quantity > quantity`.

---

## 4. Migration `0055` and Database Integrity — **PASS**

### Verified Evidence
- **Fresh Execution (`0000`–`0055`):** Executed cleanly across all `56` SQL migrations in standalone `DatabaseSync(':memory:')` and repeatedly in `npm run test:integration:built` (`[integration] applying all packaged migrations to clean local D1 state`, `proving migration application is repeatable`).
- **Pre-`0055` Upgrade & Backfill:** Independently seeded pre-`0055` schema (`0000`–`0054`) with a mixed `6 qty` (`4 paid + 2 free`) inventory batch and an active `3 qty` (`2 paid + 1 free`, `cost_paise = 20000`) unpaid reservation, applied `0055`, verified backfilled `order_items` (`paid_quantity=2, free_quantity=1`), `inventory_reservations` (`paid_quantity=2, free_quantity=1`), and `pharmacy_inventory.reserved_free_quantity = 1`, then successfully ran `captureOnlineOrderPayment` post-upgrade (`quantity=3, free_quantity=1, reserved_quantity=0, reserved_free_quantity=0`).
- **All Triggers & Immutability Verified:** Allocation bounds, reservation identity & lifecycle transitions, return quantity/offset/collection guards, `refund_payouts` immutability, posted journal immutability (`journal_entries`, `journal_entry_lines`, `gst_tax_ledger`, `accounting_audit_log`), and FK/check constraints remain enforced.
- **Minor Observation (non-blocking):** In `0055` `L20-29`, if an active unpaid `order_items` row on a pure `purchase_price_paise = 0, free_quantity > 0` free-only batch happened to exist *during* the `0055` upgrade window, `ELSE quantity` classifies it as `paid_quantity = quantity` (causing `inventory_reservation_commit_guard` to block capture because `quantity - free_quantity = 0`, after which 15-minute TTL release restores stock cleanly). Post-`0055` orders always write explicit `paid_quantity`/`free_quantity`.

---

## 5. HTTP Integration Coverage — **PARTIAL**

Distinguishing genuine packaged Worker HTTP requests (`tests/integration/phase0-api.integration.test.mjs`) from direct unit helper calls (`tests/stage2c2c-sales-cogs-inventory-gl.test.mjs`):

### Covered by Genuine Packaged Worker HTTP Requests + D1 Inspection
- Online payment capture: `POST /api/payments/razorpay/verify` (`phase0-api.integration.test.mjs:3279-3286, 3350-3357`)
- Online delivery revenue/GST/COGS posting: `POST /api/orders/${glOrd1Id}/tracking` (`phase0-api.integration.test.mjs:3288-3293`)
- Pre-delivery cancellation + webhook refund: `POST /api/payments/razorpay/refund` + `POST /api/webhooks/razorpay` (`phase0-api.integration.test.mjs:3358-3375`)
- Linked post-delivery return + Razorpay refund + webhook: `POST /api/vendor/operations` + `POST /api/payments/razorpay/refund` + `POST /api/webhooks/razorpay` (`phase0-api.integration.test.mjs:3306-3339`), plus standalone goodwill `409` (`L3296-3299`)
- GL-mode COD delivery HTTP `409` fail-closed rejection: `POST /api/orders/${context.glCodOrderId}/tracking` (`phase0-api.integration.test.mjs:3395-3398`), D1 status verified (`deliveryStatus: "ready_for_pickup", paymentStatus: "cod_due"`)
- Customer credit POS + `/api/vendor/pos/receivables` collection: (`phase0-api.integration.test.mjs:3246-3268`)
- D1 reconciliation (`scripts/test-integration.mjs:682-708`, `phase0-api.integration.test.mjs:3610-3630`): `12` GL sales/online/return/refund/payout/adjustment journals, balanced `1110`, `2110` (`debit === credit`), `4110`, `4120`, `1210` (`debit === credit`), `2120` (`debit === credit`), `5011`, `5110`, `gst_tax_ledger` (`sale_invoice` & `credit_note_sale`), and `refund_payouts` delete guard.

### Gaps Identified in Test Suite & Remediation Report
1. **Missing Worker HTTP Test — Mixed Paid/Free Reservation Concurrency:** `tests/integration/phase0-api.integration.test.mjs` contains no concurrent `POST /api/orders` HTTP race test against a mixed paid/free batch (`reserved_free_quantity`).
2. **Missing Worker HTTP Test — Concurrent Credit Return & Collection:** `tests/integration/phase0-api.integration.test.mjs` tests `/api/vendor/pos/receivables` sequentially after a credit sale and has no concurrent HTTP `Promise.all` race test combining `POST /api/vendor/operations` (credit return) with `POST /api/vendor/pos/receivables` (collection).
3. **Unit Test vs. Remediation Report Discrepancy:** `docs/audit/STAGE-2C.2C-REMEDIATION-REPORT.md` (`L103`) states that `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs` added `Promise.allSettled` concurrent mixed-batch online reservation contention; in the actual file (`L1147-1217`), Fix A executes sequential SQL inserts and `prepareOnlineOrderReservation(...)` calls rather than `Promise.allSettled` or `POST /api/orders`, and Fix B (`L1242, L1285`) uses a `db.beforeNextBatch` mock hook rather than `Promise.all`. (While our standalone `Promise.allSettled` checks independently proved the production code and DB triggers handle concurrent execution cleanly, the test files themselves do not yet exercise true concurrent HTTP or `Promise.allSettled` execution for those two scenarios.)

---

## 6. Existing Accounting Controls — **PASS**

- **GL Cutover Default (`gl_enabled = 0`):** Confirmed in `drizzle/0053`, `lib/gl-cutover.ts`, and empty default `accounting_cutover_configs` table after applying all migrations `0000`–`0055`.
- **Single-Ledger Enforcement:** `assertNoLegacyDualPosting` + `offline_sale_events_completed_guard` enforce strict GL vs. legacy XOR (`ledgerEntriesTotal` unchanged across GL stages in HTTP integration).
- **No Fabricated Opening Balances / `T0`:** Direct `POST /api/inventory` with `quantity > 0` in GL mode continues returning HTTP `409` (`OD-04`, verified at `phase0-api.integration.test.mjs:3140-3151`); `opening_balances` remains unused/protected.
- **`OD-01`, `OD-02`, `OD-06` Compliance:** Paid-first costing, existing FEFO ordering (`ORDER BY date(i.expiry_date), i.id`), COD fail-closed `409` (`OD-02`), zero auto-posted delivery GST, blocked standalone goodwill refunds (`409`), and non-automated Section 17(5)(h) ITC reversals (`OD-06`) all remain intact with no silent business-rule changes.

---

## 7. Final Validation Suite (Unmodified Workspace)

Executed verbatim against the unmodified final repository:

1. `npx tsc --noEmit` — **Exit `0`** (`0` errors)
2. `npm run lint` — **Exit `0`** (`eslint . --ignore-pattern dist --ignore-pattern .next`, `0` errors)
3. `npm run test:unit` — **Exit `0`** (`345` tests, `345` passed, `0` failed, `0` skipped, `0` cancelled)
4. `npm run build` — **Exit `0`** (bounded `vinext build` + artifact check complete)
5. `npm run validate:artifact` — **Exit `0`** (`Worker handlers, D1 migrations, R2, client assets, scheduled jobs, and hosting bindings are aligned`)
6. `npm run test:integration:built` — **Exit `0`** (all `27` Phase 0 / Stage 1–2C packaged Worker D1/R2 integration checks + post-run persistence verification passed)

---

## Final Audit Verdict

While all core accounting logic, database concurrency triggers, backfill behavior, and existing controls (`OD-01`–`OD-06`, `gl_enabled = 0`) are **verified and sound** in production code, Section 5 (`HTTP integration coverage`) explicitly requires packaged Worker HTTP tests for **mixed paid/free reservation concurrency** and **concurrent credit return and collection**, which are absent from `tests/integration/phase0-api.integration.test.mjs`, and `STAGE-2C.2C-REMEDIATION-REPORT.md` inaccurately describes Fix A's unit test as using `Promise.allSettled`.

Therefore, add genuine concurrent Worker HTTP integration tests for those two scenarios in `tests/integration/phase0-api.integration.test.mjs` (plus true concurrent `Promise.allSettled` assertions in `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs` and accurate reporting in `STAGE-2C.2C-REMEDIATION-REPORT.md`) before proceeding to Stage 2C.2D.

`FIX STAGE 2C.2C BEFORE PROCEEDING`
