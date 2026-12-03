# Stage 2C.2C — Final Independent Approval Audit

**Audit Scope:** Completely independent, read-only approval audit of the final Stage 2C.2C remediation  
**Reviewed Documents:** `docs/audit/STAGE-2C.2C-REMEDIATION-INDEPENDENT-AUDIT.md`, `docs/audit/STAGE-2C.2C-REMEDIATION-REPORT.md`, `docs/audit/STAGE-2C.2C-FINAL-REMEDIATION-REPORT.md`  
**Default GL Cutover State:** Disabled (`gl_enabled = 0` in schema/code; zero seeded production cutover rows)  
**Stage 2C.2D Status:** Not started

---

## Summary Matrix

| Audit Criterion | Result | Summary |
| --- | --- | --- |
| 1. Mixed paid/free reservation concurrency (HTTP & D1) | **PASS** | Genuine `Promise.allSettled` `POST /api/orders` race + D1 triggers enforce paid/free bounds, idempotent capture/cancel, and exact COGS |
| 2. Credit return/collection concurrency (HTTP & D1) | **PASS** | Genuine `Promise.allSettled` return vs. collection and different-item returns enforce `1210` bounds, replay idempotency, and complete rollback |
| 3. Integration test quality & mutation sensitivity | **PASS** | Real Miniflare Worker HTTP `fetch` execution, `Promise.allSettled` dispatch, direct SQLite D1 assertions; tests fail if guards are removed |
| 4. Migrations `0054`/`0055` & accounting controls | **PASS** | Paid-first costing, FEFO ordering, GST rules, COD `409`, `OD-04` `409`, `gl_enabled = 0`, zero dual posting, zero fabricated `T0` verified |
| 5. Six-command validation suite | **PASS** | All 6 commands exited `0` (`345/345` unit, `28/28` HTTP integration checks) on the unmodified tree |
| 6. Git status & documentation alignment | **PASS** | Clean targeted working tree, no unexplained diffs or report-vs-code discrepancies |

---

## Exact Files & Code Paths Inspected

- **Migrations & Schema:** `drizzle/0054_stage2c2c_sales_cogs_inventory_gl.sql` (`L1-173`), `drizzle/0055_stage2c2c_accounting_remediation.sql` (`L1-355`), `drizzle/meta/_journal.json` (`idx: 54`, `idx: 55`), `db/schema.ts`
- **API Routes & Services:** `app/api/orders/route.ts` (`L1-411`), `app/api/orders/[id]/tracking/route.ts` (`L120-392`), `app/api/vendor/operations/route.ts` (`L1-100`), `app/api/vendor/pos/receivables/route.ts` (`L1-47`), `app/api/inventory/route.ts` (`L1-90`), `lib/inventory-reservations.ts` (`L1-330`), `lib/offline-pos.ts` (`L420-740`), `lib/inventory-adjustments.ts` (`L1-559`), `lib/sales-returns.ts` (`L1-992`), `lib/customer-credit-collections.ts` (`L1-438`), `lib/payment-lifecycle.ts` (`L300-795`), `lib/gl-cutover.ts` (`L1-160`), `lib/gl-posting.ts` (`L250-410`), `lib/sales-gl.ts` (`L1-830`), `lib/inventory-gl.ts` (`L1-80`)
- **Integration & Unit Test Suites:** `tests/integration/phase0-api.integration.test.mjs` (`L1-180, L3400-3775, L3960-4076`), `scripts/test-integration.mjs` (`L170-310, L680-765`), `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs` (`L1147-1399`)

---

## 1. Mixed Paid/Free Reservation Concurrency — **PASS**

- **Genuine Concurrent HTTP Execution:** `tests/integration/phase0-api.integration.test.mjs` (`L3405-3459`) procures a `2` paid @ ₹100 + `2` free @ ₹0 batch (`GL2C-MIX-RACE`) via `POST /api/purchases` and submits two parallel `POST /api/orders` requests (`quantity: 3` each) from `customer` (`customerAddressId`) and `customerTwo` (`900011`) inside `Promise.allSettled`.
- **Expected/Verified Behavior:** Exactly `1` request returns `201` (`winners.length === 1`) and `1` loses with `409` (`losers.length === 1`); a subsequent `POST /api/orders` (`quantity: 1`) allocates the remaining `1` free unit (`201`), and a further `quantity: 1` request is rejected (`409`).
- **Capture, Cancellation, Delivery & Idempotency:**
  - `POST /api/payments/razorpay/verify` captures payment (`200`, `duplicate: false`) and a duplicate verify replays cleanly (`200`, `duplicate: true`).
  - `POST /api/orders/[id]/tracking` (`cancelled`) releases the unpaid `1`-free-unit order (`200`) and duplicate cancellation returns `{ updated: false, unchanged: true }` (`200`) without double-releasing.
  - Order delivery (`confirmed` → `packed` → `ready_for_pickup` → `delivered`) posts `5011`/`1310` COGS for the `2` paid units only (`costPaise = 20000`).
- **D1 Persistence Proof (`scripts/test-integration.mjs:709-733`, `phase0-api.integration.test.mjs:3999-4028`):**
  - `mixTotalOrderCount === 2` (loser `409` attempts rolled back with zero orphan rows), `mixOrderCount === 1`, `mixWinningOrderItem` (`quantity: 3, paidQuantity: 2, freeQuantity: 1, costPaise: 20000`), `mixWinningReservation` (`committed`), `mixSubReservation` (`released`, `freeQuantity: 1`), `mixWinningDeliveryCogs` (`cogsDebitPaise: 20000, invCreditPaise: 20000`), and `mixInventory` (`{ quantity: 1, freeQuantity: 1, reservedQuantity: 0, reservedFreeQuantity: 0 }`).

---

## 2. Credit Return / Collection Concurrency — **PASS**

- **Genuine Concurrent HTTP Execution:** `tests/integration/phase0-api.integration.test.mjs` (`L3533-3768`) uses dedicated early-FEFO batches (`GL2C-AR-A`, `GL2C-AR-B`, `expiryDate: "2027-06-30"`) to execute:
  1. **Sub-Scenario 2A (`L3590-3668`):** Concurrent `Promise.allSettled([POST /api/vendor/operations (return), POST /api/vendor/pos/receivables (full collection)])` on Credit Sale #1, followed by idempotent replay (`retReplay.payload.replayed === true` at `201` or `colReplay.payload.replayed === true` at `200`).
  2. **Sub-Scenario 2B (`L3702-3756`):** Partial collection leaving `500` paise open AR on 2-item Credit Sale #2, followed by concurrent `Promise.allSettled` item returns (`inventoryId: arBatchA.id` vs. `arBatchB.id`), settling any `2120` refund liability via `refund_payout`.
- **D1 Persistence & Journal Proof (`scripts/test-integration.mjs:734-750`, `phase0-api.integration.test.mjs:3992-4041`):**
  - `creditSale1.collectionsPaise + creditSale1.returnOffsetPaise === creditSale1.totalPaise`.
  - `creditSale2.collectionsPaise + creditSale2.returnOffsetPaise === creditSale2.totalPaise` and `creditSale2.returnOffsetPaise === 500`.
  - `salesGl.accountSums["1210"].debitPaise === salesGl.accountSums["1210"].creditPaise` (> `0`) and `salesGl.accountSums["2120"].debitPaise === salesGl.accountSums["2120"].creditPaise` (> `0`).
  - `stage2c2cConcurrency.unbalancedVendorJournals === 0` (`procurementGl.journalCount === 6`, `salesGl.journalCount >= 18`, `glFoundation.sequenceLastValue === 4 + procurementGl.journalCount + salesGl.journalCount`).

---

## 3. Integration Test Quality & Counterfactual Strength — **PASS**

- **True Worker Dispatch:** `api()` (`phase0-api.integration.test.mjs:74-98`) dispatches live HTTP `fetch` requests against `process.env.URMED_INTEGRATION_BASE_URL` backed by Miniflare (`scripts/test-integration.mjs:284-315`) running the packaged Cloudflare Worker bundle with isolated local D1 (`0000`–`0055` applied and verified repeatable) and R2 bindings.
- **Direct D1 Post-Run Connection:** `inspectPersistence(context)` executes direct SQLite queries against the local D1 file using `context.glConMixInvId`, `context.glConWinOrderId`, `context.glConSubOrderId`, `context.glConCreditSale1Id`, and `context.glConCreditSale2Id` wired in `phase0-api.integration.test.mjs` and verified inside `post-run D1 and R2 inspection proves transactional side effects`.
- **Protection Sensitivity:** Removing `0055` reservation triggers (`inventory_reservation_insert_guard` / `pharmacy_inventory_allocation_bounds_guard`) or `reserved_free_quantity` checks would break `winners.length === 1`, `mixTotalOrderCount === 2`, `mixInventory`, or `mixWinningDeliveryCogs`; removing `sales_returns_receivable_offset_guard` or `customer_credit_collections_insert_guard` would break `creditSale2.returnOffsetPaise === 500`, `creditSale1` equality, and `salesGl.accountSums["1210"]` debit/credit parity.

---

## 4. Migration Integrity & Accounting Controls — **PASS**

- **Migrations `0054` & `0055`:** Untouched since Stage 2C.2C remediation; registered sequentially in `drizzle/meta/_journal.json` (`idx: 54`, `idx: 55`), idempotently applied across clean D1 migrations in `test:integration:built`.
- **GL Default & Single-Ledger Parity:** `accounting_cutover_configs` enforces `gl_enabled INTEGER DEFAULT 0` with no active cutover rows seeded by default (`grep -rn "gl_enabled"` confirmed); `offline_sale_events_completed_guard` and `assertNoLegacyDualPosting` forbid legacy/GL double posting (`procurementGl.ledgerEntriesTotal === context.stage2c2bLedgerBefore`).
- **Existing Controls (`OD-01`, `OD-02`, `OD-04`, `OD-06`):** Paid-first costing and `ORDER BY date(i.expiry_date), i.id` FEFO preserved; COD delivery fails closed (`409`); direct `POST /api/inventory` with `quantity > 0` fails closed (`409`, zero `T0` fabrication); delivery GST (`0`) and unautomated Section 17(5)(h) ITC reversal unchanged.

---

## 5. Final Validation Suite Results (Current Workspace)

All six commands executed cleanly on the final unmodified tree:

1. `npx tsc --noEmit` — **Exit `0`** (`0` errors)
2. `npm run lint` — **Exit `0`** (`eslint . --ignore-pattern dist --ignore-pattern .next`, `0` errors)
3. `npm run test:unit` — **Exit `0`** (`345` tests, `345` passed, `0` failed, `0` skipped, `0` cancelled)
4. `npm run build` — **Exit `0`** (`vinext build` + Sites artifact verification complete)
5. `npm run validate:artifact` — **Exit `0`** (`Worker handlers, D1 migrations, R2, client assets, scheduled jobs, and hosting bindings are aligned`)
6. `npm run test:integration:built` — **Exit `0`** (`28` scenarios passed cleanly, including `Stage 2C.2C Remediation: HTTP mixed paid/free reservation concurrency & credit return/collection concurrency` in `413ms` and `post-run D1 and R2 inspection proves transactional side effects` in `762ms`)

---

## 6. Git Status & Report Accuracy Verification — **PASS**

- `git status --short` confirms all changes match expected Stage 1–2C.2C deliverables (`app/`, `lib/`, `db/schema.ts`, `drizzle/`, `scripts/`, `tests/`, `docs/audit/`) with no Stage 2C.2D code or scratch artifacts polluting the repository.
- **Documentation Discrepancy Check:** The earlier discrepancy identified in `STAGE-2C.2C-REMEDIATION-INDEPENDENT-AUDIT.md` (where `STAGE-2C.2C-REMEDIATION-REPORT.md` described unit tests in `stage2c2c-sales-cogs-inventory-gl.test.mjs` as `Promise.allSettled`) has been corrected in `STAGE-2C.2C-REMEDIATION-REPORT.md` (`L101-110`). `STAGE-2C.2C-FINAL-REMEDIATION-REPORT.md` accurately describes both new HTTP concurrency scenarios, the exact `Promise.allSettled` mechanism, observed results, D1 assertions, and remaining limitations. No report-vs-code discrepancies remain.

---

## Remaining Risks & Limitations

1. **Miniflare vs. Production Contention Scheduling:** Single-isolate local Miniflare dispatches concurrent D1 RPCs cleanly across `Promise.allSettled`; true multi-edge HTTP bursts in production continue to rely on D1 SQLite single-writer transaction serialization and `0055` `BEFORE INSERT` / `BEFORE UPDATE` triggers returning atomic HTTP `409` retries.
2. **Pre-`0055` Expired Free-Only Edge Case & Deferred Stage 2C.2D Rules:** Unpaid 15-minute reservations from pre-`0055` pure `purchase_price_paise = 0` free-only batches release cleanly via `releaseExpiredReservations`; `OD-02` COD custody, `OD-04` `T0` balances, and `OD-06` Section 17(5)(h) ITC reversal / delivery fee GST await future stages.

---

`APPROVE STAGE 2C.2D`
