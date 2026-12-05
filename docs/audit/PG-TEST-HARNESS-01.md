# PG-TEST-HARNESS-01 — FEFO-specific prepaid harness repair

**Date:** 3 December 2026 (Asia/Kolkata)  
**Scope:** Local test harness and focused tests only. This does not reopen PG-LOCAL-ACCEPTANCE-04 or change its business acceptance decisions.

## Root cause

The prepaid acceptance script requested a product using `pharmacy_inventory.id=1` and then asserted that row 1 alone lost and regained one unit. Checkout correctly allocates by earliest eligible expiry, then inventory ID as a tie-breaker. The requested row identifies the product and vendor; it does not dictate the allocated batch. In PG-LOCAL-ACCEPTANCE-03, an earlier-expiring eligible batch (`id=3`) received the reservation, so the script failed with `20 !== 19` even though FEFO behaved correctly. A later run passed after that batch was depleted. PG-LOCAL-ACCEPTANCE-04 retained this as a P2 test-maintenance item.

The production PostgreSQL route locks candidate batches in ID order and then calls `allocateFefo`; the D1 route selects eligible batches by expiry/ID and calls the same allocator. No production business logic defect was demonstrated, and no production code was changed.

## Files changed

| File | Change |
| --- | --- |
| `scripts/pg-local-prepaid-acceptance.mjs` | Finds the approved synthetic product's eligible batches and customer address by fixture identity, requests the product through the last eligible batch, and derives every stock assertion from the order's actual `inventory_reservations` rows. Verifies rejected payment checks, capture, capture replay, duplicate capture webhook, processed refund, failed payment release, and duplicate failure webhook against those rows. No numeric fixture batch/address ID is assumed. |
| `tests/inventory-reservations.test.mjs` | Adds generated-ID, three-expiry D1 fixtures and split-allocation checks. Asserts an insufficient request fails; two-batch reservation/capture and release paths update physical and reserved quantities exactly once under replay. |
| `tests/pg/prepaid-fefo-parity.test.mjs` | Adds explicit opt-in PostgreSQL/D1 candidate-selection parity test using isolated SQLite memory and PostgreSQL transaction-local temporary tables. Earliest batch has nonzero reserved stock; expired and depleted rows are excluded; both engines allocate 2 + 3 units to the same expiry-ordered batches and reject a request above eligible stock. PostgreSQL transaction rolls back; shared tables are untouched. |
| `docs/audit/PG-TEST-HARNESS-01.md` | This evidence record. |

## Verification evidence

- `node --experimental-strip-types --test tests/inventory-reservations.test.mjs tests/order-controls.test.mjs`: **22/22 passed**. This includes new three-batch partial allocation, insufficient stock, two-batch payment commitment/replay, and two-batch release/replay checks. Existing reservation tests also passed.
- `PG_FEFO_TEST=1 node --experimental-strip-types --test tests/pg/prepaid-fefo-parity.test.mjs`: **1/1 passed** against explicit loopback PostgreSQL and in-memory D1. The candidate batches were deliberately inserted with IDs unrelated to expiry order; PostgreSQL's lock-order query and D1's expiry-order query produced the same final allocation through the production `allocateFefo` helper. The fixed business date was `2026-12-03`.
- `node --import tsx scripts/pg-local-prepaid-acceptance.mjs --run`: **passed** against the running local app and shared PostgreSQL with strict in-process Razorpay doubles. The request used later batch `id=2`; FEFO reserved earlier batch `id=1`. Before capture the actual reservation was active with batch 1 quantity/reserved `20/1`; after capture it was committed at `19/0`; after processed mock refund the batch was `20/0`; the separate failed order's reservation changed active `20/1` to released `20/0`. Capture replay, duplicate capture/refund/failure webhooks, and rejected provider checks left stock unchanged. Synthetic order IDs were 9 and 10; processed mock refund amount was 11,200 paise. Cross-owner payment order returned 404, bad signature 400, amount mismatch 409, provider outage 502. No real provider request was allowed by the fetch double.
- Targeted ESLint on the three changed code/test files: **passed**. `tsc --noEmit`: **passed**. `git diff --check`: no whitespace errors (Git reported only existing line-ending conversion notices elsewhere).
- Post-run direct PostgreSQL check: batches 1/2/3 quantity/reserved `20/0`, `2/0`, `0/0`; no active reservations for synthetic orders 9/10. `accounting_cutover_configs` had zero enabled/T0 rows; `journal_entries=0`. The harness also checked GL/T0/journals before writing.

## Boundaries and remaining limitations

- The shared-database prepaid run created two synthetic orders, one mock processed refund, and related audit/payment records through normal app routes. It did not reset, recreate, backfill, or delete shared data. The split-batch D1 tests use in-memory SQLite; the PostgreSQL parity test uses temporary tables and rollback. A new shared-PostgreSQL multi-batch payment run was intentionally not created because the preserved fixture currently has only one earlier eligible batch with enough stock for the one-unit live order. Prior PostgreSQL checkout integration evidence exists, but destructive PG suites were not rerun against the shared database.
- Razorpay behavior is a strict local double. Live charging, provider delivery, and settlement remain outside this task. D1 remains the default runtime; PostgreSQL was selected explicitly for these checks. GL remained disabled, T0 unset, and no journals were created.
- Branch `main` retained the existing extensive modified/untracked migration work. This task edited the harness and reservation tests and added the parity test and this report. No reset, clean, commit, push, or deploy occurred.
