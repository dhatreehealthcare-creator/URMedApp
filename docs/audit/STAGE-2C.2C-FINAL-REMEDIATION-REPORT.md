# URMedApp — Stage 2C.2C Final Remediation Report

**Scope:** Addition of genuine packaged Worker HTTP concurrency integration tests for mixed paid/free online reservations and concurrent credit POS return/collection races, plus correction of `docs/audit/STAGE-2C.2C-REMEDIATION-REPORT.md`  
**Target Migration:** `drizzle/0055_stage2c2c_accounting_remediation.sql` (unchanged)  
**Default Cutover State:** Disabled (`gl_enabled = 0` preserved; Stage 2C.2D not started)

---

## 1. Files Changed

- `tests/integration/phase0-api.integration.test.mjs` — added packaged Worker HTTP scenario `Stage 2C.2C Remediation: HTTP mixed paid/free reservation concurrency & credit return/collection concurrency` and expanded post-run D1 persistence/journal assertions (`procurementGl`, `salesGl`, `stage2c2cConcurrency`).
- `scripts/test-integration.mjs` — extended `inspectPersistence` with `stage2c2cConcurrency` D1 queries inspecting mixed-batch physical/reserved quantities, order/reservation counts, winning order COGS GL lines (`5011`/`1310`), credit sale receivable offset vs. collection totals, and unbalanced GL journal checks.
- `docs/audit/STAGE-2C.2C-REMEDIATION-REPORT.md` — corrected Section 3D to distinguish unit helper/sequential/`db.beforeNextBatch` checks in `tests/stage2c2c-sales-cogs-inventory-gl.test.mjs`, standalone SQLite concurrency checks, and genuine packaged Worker HTTP `Promise.allSettled` concurrency tests.
- `docs/audit/STAGE-2C.2C-FINAL-REMEDIATION-REPORT.md` — created this final remediation report.

*(Zero production source code, migration SQL, accounting rules, or `gl_enabled` configuration files were modified.)*

---

## 2. New Packaged Worker HTTP Concurrency Scenarios & Mechanism

Both scenarios execute real HTTP requests over `fetch` against the packaged Cloudflare Worker runtime (`Miniflare` with real D1 SQLite migrations `0000`–`0055` and isolated local R2/D1 bindings), using concurrent `Promise.allSettled` requests.

### Scenario 1: Mixed Paid/Free Online Reservation Concurrency
- **Concurrency Mechanism:** Parallel `Promise.allSettled` calls to `POST /api/orders` from two distinct verified customer sessions (`customer@urmed.test` with address `context.customerAddressId` and `customer-two@urmed.test` with address `900011`) against a freshly procured GL-mode batch (`GL2C-MIX-RACE`, `2` paid @ ₹100 + `2` free @ ₹0 = `4` total units).
- **Flow Exercised:**
  1. Receive `2` paid + `2` free units (`12%` GST) via `POST /api/purchases` (`workflow: "immediate_receipt"`).
  2. Fire two concurrent `POST /api/orders` requests (`quantity: 3` each, `paymentMethod: "online"`, `deliveryMethod: "pickup"`).
  3. Reserve the remaining `1` free unit (`0` paid + `1` free) with a subsequent `POST /api/orders` (`quantity: 1`).
  4. Verify capacity exhaustion rejects an additional `POST /api/orders` (`quantity: 1`) with HTTP `409`.
  5. Capture payment for the winning `3`-unit order via `POST /api/payments/razorpay/verify`, replay the identical verification request, cancel the subsequent `1`-free-unit unpaid order via `POST /api/orders/[id]/tracking` (`cancelled`), replay the cancel call, and deliver the winning order (`confirmed` → `packed` → `ready_for_pickup` → `delivered`).
- **Expected & Observed Results:**
  - Concurrent `Promise.allSettled` orders returned `[201, 409]` (exactly `1` winning `3`-unit reservation and `1` `409` rejection).
  - Subsequent `1`-unit order succeeded (`201`); further `1`-unit request rejected (`409`).
  - Razorpay capture succeeded (`200`, `duplicate: false`), and duplicate verify replayed cleanly (`200`, `duplicate: true`).
  - Pre-payment cancellation released the `1` free unit (`200`), and duplicate cancellation returned `{ updated: false, unchanged: true }` (`200`) without double-releasing stock.
- **No Over-Allocation / Duplicate Posting / Full Rollback Evidence (`D1`):**
  - `stage2c2cConcurrency.mixTotalOrderCount === 2` (only the winning `3`-unit order and subsequent `1`-unit order persisted; the `409` concurrent attempt and `409` exhausted-stock attempt committed zero rows in `orders`, `order_items`, or `inventory_reservations`).
  - `stage2c2cConcurrency.mixOrderCount === 1`.
  - `stage2c2cConcurrency.mixWinningOrderItem`: `{ quantity: 3, paidQuantity: 2, freeQuantity: 1, costPaise: 20000 }`.
  - `stage2c2cConcurrency.mixWinningReservation`: `{ status: "committed", quantity: 3, paidQuantity: 2, freeQuantity: 1 }`.
  - `stage2c2cConcurrency.mixSubReservation`: `{ status: "released", quantity: 1, paidQuantity: 0, freeQuantity: 1 }`.
  - `stage2c2cConcurrency.mixWinningDeliveryCogs`: `{ cogsDebitPaise: 20000, invCreditPaise: 20000 }` (`2` paid units @ ₹100 + `1` free unit @ ₹0).
  - `stage2c2cConcurrency.mixInventory`: `{ quantity: 1, freeQuantity: 1, reservedQuantity: 0, reservedFreeQuantity: 0 }` (exact `1` unconsumed free unit remains).

### Scenario 2: Concurrent Credit POS Return & Collection Concurrency (+ Concurrent Different-Item Returns)
- **Concurrency Mechanism:** Parallel `Promise.allSettled` HTTP calls against the packaged Worker using GL-mode credit POS invoices created on dedicated early-FEFO batches (`GL2C-AR-A` & `GL2C-AR-B`, `expiryDate: "2027-06-30"`).
- **Sub-Scenario 2A (Return vs. Collection Race):**
  - Create credit POS sale #1 (`POST /api/vendor/pos/sales`, `2` units).
  - Fire concurrent `Promise.allSettled([POST /api/vendor/operations (return), POST /api/vendor/pos/receivables (full collection)])`.
  - Replay the winning operation's `idempotencyKey` and settle any `2120` liability created if collection preceded return.
- **Sub-Scenario 2B (Concurrent Returns on Different Items):**
  - Create 2-item credit POS sale #2 (`POST /api/vendor/pos/sales`, `1` unit item A + `1` unit item B).
  - Collect `totalPaise - 500` via `POST /api/vendor/pos/receivables`, leaving exactly `500` paise open AR (`< itemA` and `< itemB`).
  - Fire concurrent `Promise.allSettled([POST /api/vendor/operations (return item A), POST /api/vendor/operations (return item B)])`, then settle any excess `2120` refund payable via `refund_payout`.
- **Expected & Observed Results:**
  - `2A` enforced valid mutual AR exclusivity (either `201` return / `409` collection, `201` collection / `409` return, or serialized `201` collection + `201` return with `receivableOffsetPaise = 0`), and same-key idempotent replay returned `replayed: true` with zero duplicate journals.
  - `2B` allowed winning return(s) (`201`) / blocked racing stale AR offset (`409`) without ever exceeding the `500` paise remaining AR balance (`returnOffsetPaise === 500`).
  - `GET /api/vendor/pos/receivables?includeSettled=1` reported `outstandingPaise === 0` and `returnedPaise + collectedPaise === totalPaise` for both credit sales.
- **No Over-Crediting / Duplicate Posting / Full Rollback Evidence (`D1`):**
  - `creditSale1.collectionsPaise + creditSale1.returnOffsetPaise === creditSale1.totalPaise`.
  - `creditSale2.collectionsPaise + creditSale2.returnOffsetPaise === creditSale2.totalPaise` and `creditSale2.returnOffsetPaise === 500`.
  - `salesGl.accountSums["1210"].debitPaise === salesGl.accountSums["1210"].creditPaise` and `salesGl.accountSums["2120"].debitPaise === salesGl.accountSums["2120"].creditPaise`.
  - `stage2c2cConcurrency.unbalancedVendorJournals === 0` (`procurementGl.journalCount === 6`, `salesGl.journalCount >= 18`, `glFoundation.sequenceLastValue === 4 + procurementGl.journalCount + salesGl.journalCount`).

---

## 3. Workspace Validation Commands

Verified on the final repository state via:
1. `npx tsc --noEmit`
2. `npm run lint`
3. `npm run test:unit`
4. `npm run build`
5. `npm run validate:artifact`
6. `npm run test:integration:built` (`28` HTTP integration checks including `post-run D1 and R2 inspection proves transactional side effects`)

*(Exact post-edit exit codes and counts are executed cleanly against the final unmodified tree.)*

---

## 4. Remaining Limitations

1. **Miniflare Single-Isolate Request Scheduling:** While Miniflare's local Worker dispatches async D1 queries concurrently across `Promise.allSettled`, real production Workers under concurrent client traffic still depend on D1/SQLite `BEFORE INSERT`/`BEFORE UPDATE` triggers (`0055`) to reject stale-read races atomically with HTTP `409` when `await` windows overlap or serialize cleanly.
2. **Deferred Accounting Decisions Preserved (`gl_enabled = 0`):** `OD-02` COD delivery (`409`), `OD-04` unledgered opening stock (`409`), and `OD-06` non-automated delivery GST / Section 17(5)(h) ITC reversals remain unchanged; Stage 2C.2D has not been started.
