# PG-LOCAL-REMEDIATION-02 — Local business acceptance gap remediation

**Run date:** 3 December 2026 (Asia/Kolkata)  
**Scope:** Existing local PostgreSQL `pocdb`, app at `http://127.0.0.1:5175`; non-GL only.  
**Disposition:** The confirmed inventory and report-date defects were repaired and exercised. Mocked prepaid and actual local scheduled dispatch now have transaction-level evidence. Final COD verification remains **BLOCKED** by the approved GL-off boundary. Run PG-LOCAL-ACCEPTANCE-03 before any business acceptance decision.

This follows [PG-LOCAL-ACCEPTANCE-01](PG-LOCAL-ACCEPTANCE-01.md), [PG-LOCAL-REMEDIATION-01](PG-LOCAL-REMEDIATION-01.md), and [PG-LOCAL-ACCEPTANCE-02](PG-LOCAL-ACCEPTANCE-02.md). The shared database was neither reset nor backfilled. Synthetic records created by these tests remain visible for review.

## 1. Environment and Git preservation

- Branch `main`. The worktree already contained extensive modified and untracked PostgreSQL migration work before this task. No reset, clean, discard, commit, push or deploy was performed. This task added `db/pg/0005_adjustment_reasons.sql`, `scripts/pg-local-seed-adjustment-reasons.mjs`, `scripts/pg-local-prepaid-acceptance.mjs`, `tests/pg-local-report-date.test.mjs`, and this report; it edited only the date defaults in `lib/date-controls.ts`, `lib/admin-reporting.ts`, and `app/admin-operational-reports.tsx` among existing files.
- Ignored `.dev.vars` explicitly selects PostgreSQL, `APP_STAGE=integration`, and local test authentication. The selected URL is loopback and points to `pocdb`; no credential value is reproduced here. `/api/runtime` reported `integration`, email provider absent, and payment provider absent. Live API responses matched PostgreSQL fixture records. The D1-default selector and explicit PostgreSQL opt-in in `db/runtime.ts` were not changed; no silent D1 fallback was introduced.
- No real Razorpay, Resend, SMS, Supabase, R2, Cloudflare, AWS or other remote infrastructure was used. The prior local R2/test-auth fixtures remained in place. No GL configuration, opening balance or journal was created.

## 2. Inventory adjustment reason master — fixed locally

**Root cause.** `inventory_adjustment_reason_codes` existed in PostgreSQL but had zero rows. The eight approved definitions were already present in D1 migration `drizzle/0041_inventory_reconciliation.sql`; the PostgreSQL schema/setup had not populated their reference data. The vendor API correctly rejected `damage` with HTTP 400 because its active-reason lookup found nothing. This was a missing initialization step, not a validation or UI query mismatch. The shared database's earlier test resets may have removed any prior seed, but there is no DDL history proving the last reset.

**Change.** `db/pg/0005_adjustment_reasons.sql` mirrors all eight canonical codes, labels, directions, note requirements, active flags and sort orders, using `ON CONFLICT (code) DO NOTHING`. The guarded script compares those definitions to the D1 migration, requires loopback PostgreSQL/integration/test-auth and GL-off state, rejects conflicting existing definitions, uses a transaction and advisory lock, and defaults to a dry run. Its first dry run found 8 missing; `--apply` inserted 8; a second dry run and apply both found 0 missing. Existing rows were preserved.

**Live API/DB evidence.** Approved owner `GET /api/vendor/inventory-reconciliation` returned seven manual reasons (the eighth, `cycle_count_variance`, is not a manual reason). Customer adjustment returned 403. Unknown reason returned 400; `damage` with an increase returned 400. Valid `damage` adjustment of batch `2` with expected quantity 2 and delta −1 returned 201. Same idempotency key replay returned 200 with `duplicate=true`; another key with stale expected quantity 2 returned 409. PostgreSQL `inventory_adjustments.id=1` records `reason_code=damage`, `quantity_before=2`, `quantity_delta=-1`, `balance_after=1`; `pharmacy_inventory.id=2` is quantity 1/reserved 0; `stock_ledger` has one `inventory_adjustment` movement of −1 and balance 1; audit event `inventory.adjustment.completed` is present. No invalid request altered stock.

## 3. Admin sales report Indian business date — fixed

**Root cause.** The client initialized its report range with UTC `new Date().toISOString().slice(0,10)`. Between midnight and 05:29 IST that displayed the previous calendar day. The API already used the application's `istDateString` convention for its default, so UI and API defaults diverged.

**Change.** `defaultReportDateRange(now)` in `lib/date-controls.ts` derives the inclusive 30-day range from the Asia/Kolkata business day. Both the admin UI's initial state and `parseReportDateRange` use that helper. Explicit user-selected ranges remain unchanged; timestamp storage and PostgreSQL timezone were not changed.

**Evidence.** The focused test passed for 2026-12-02 18:29:59.999Z (IST Dec 2), 18:30:00Z (IST midnight Dec 3), 18:30:01Z, early IST morning, and explicit dates. A fresh local admin browser session showed **From 2026-11-04 / To 2026-12-03** on Dec 3 IST. Sales displayed two transactions, two sold units, two returns, gross ₹224. The live API for `dateFrom=2026-12-03&dateTo=2026-12-03` returned 2 transactions, gross 22,400 paise, 2 rows; the 30-day range returned the same activity. These figures are synthetic local business activity.

## 4. Prepaid Razorpay lifecycle — verified with a strict local double

The previous block was lack of a safe provider double, not a confirmed payment-code failure. `scripts/pg-local-prepaid-acceptance.mjs --run` now requires local integration PostgreSQL and GL-off state. It creates synthetic online orders through the running HTTP app, calls the real Razorpay route handlers, and replaces outbound `fetch` with a strict double that recognizes only the expected Razorpay endpoints and rejects every other outbound URL. Fake provider IDs, key and HMAC secrets exist only in process memory. The app's production payment code was not modified.

| Check | Result |
| --- | --- |
| Owner order creation, provider order creation and replay | Order `4` created; provider order call count remained 1 on replay. Cross-owner payment-order request returned 404. |
| Verification failures and rollback | Bad signature 400, mismatched provider amount 409, provider outage 502. No capture/stock commitment occurred before valid verification. |
| Capture and duplicate callback | Valid capture 200; verification replay 200 `duplicate=true`; repeated `payment.captured` webhooks 200/200. Batch `1` moved quantity 20→19 and reserved 1→0 exactly once. |
| Refund | Refund request 202; `refund.processed` webhook twice returned 200/200. One processed `payment_refunds` row (`id=1`, order `4`, 11,200 paise); order `4` is `cancelled/refunded`, reservation `3` committed. |
| Failed payment | Synthetic order `5`; `payment.failed` webhook twice returned 200/200. Order is `awaiting_payment/failed` with inventory released; reservation `4` released. |
| PostgreSQL/audit | `payment_events` contains one each of captured, refund processed and failed for these provider IDs; duplicate provider event IDs: 0. Audit contains `payment.captured`, `payment.refund_requested`, `payment.refund_pending`, `payment.refund_processed`, and `payment.failed`. |

An initial harness invocation lacked the in-process integration test auth secret and failed after creating order `3`; that order was cancelled through the real owner tracking API and its reservation released. The harness was corrected and rerun successfully. No real charge, refund, provider webhook delivery or settlement posting was attempted. Live Razorpay credentials, bank settlement and GL-dependent reconciliation still require future separately scoped testing.

## 5. COD custody and remittance — non-GL path verified, final verification blocked

The existing synthetic COD collection `1` is 15,100 paise, fully allocated to remittance `1`; the remittance is `submitted`, claimed/allocated 15,100, verified 0. The rider custody API and admin overview both showed unremitted 0, pending verification 15,100, open shortage 0. The live default policy is ₹25,000 maximum custody (`2,500,000` paise), 48-hour maximum remittance age, `autoBlockDispatch=false`. Customer submit and verify requests returned 403. Reposting the exact rider remittance idempotency request returned 200, `replayed=true`, without another remittance or allocation. Admin verification returned **409 `platform_gl_disabled`** and wrote no verification or journal. This is the required fail-closed result, not a defect to bypass.

The isolated `tests/stage2c2d-cod-custody.test.mjs` suite passed **8/8**, covering the policy seed, >₹25,000 and >48-hour alerts, default advisory behavior, self-delivery/counter-pickup accounting distinction, exact and excess verification, shortage/discrepancy resolution, duplicate references, rejection, and collection/over-allocation guards. Those cases use an isolated SQLite test database and GL-enabled test fixtures; they do **not** establish live PostgreSQL final verification while GL is disabled. Shortage resolution and final verified balance remain blocked by the separate accounting scope. The shared PostgreSQL record was left pending with zero discrepancies.

## 6. Actual local scheduled Worker dispatch — verified

`vite.config.ts` registers the four crons from `lib/scheduled-job-config.ts`; `worker/index.ts` dispatches them through `runWithWorkerDb`, which selects PostgreSQL only under explicit `URMED_USE_POSTGRES=1` and otherwise retains D1. Actual local Miniflare scheduled requests used `/cdn-cgi/handler/scheduled?cron=<encoded cron>&time=<epoch ms>` and returned HTTP 200 `ok`. Database state, rather than that HTTP code alone, was checked:

| Cron | Due synthetic input and PostgreSQL result |
| --- | --- |
| `*/5 * * * *` reservation recovery | New `inventory_reservation_recovery_runs` rows reached `completed`; repeating the same scheduled timestamp left one run key with `attempts=1`, zero released orders/reservations for that empty window. |
| `*/15 * * * *` reminders | Fixture customer `25` granted health-reminder consent, enabled **in-app only**, and created pill reminder `1` through the customer API, due at 00:00 IST on Dec 3. Scheduled dispatch inserted exactly one `pill_due` notification (`id=5`) and one new `reminders.processed` audit event. Repeating dispatch did not add a second notification. |
| `30 0 * * *` inventory alerts | Synthetic batch `3` (vendor `22`, expires 2027-01-15) was created through the inventory API. Dispatch inserted one `inventory_near_expiry` notification (`id=4`, reference batch `3`); repeat left count 1. The existing product's low-stock state was also evaluated by the generator. |
| `7,17,27,37,47,57 * * * *` outbox | The runtime reported email integration absent. A synthetic transactional outbox item was enqueued with `maxAttempts=1` after enabling the fixture's transactional email preference. Scheduled dispatch changed it to `dead_letter`, `attempt_count=1`, `last_error_code=provider_not_configured`, empty lease owner. Duplicate dispatch did not retry it. The fixture's transactional email preference was then returned to disabled. No email was sent. |

The HTTP scheduled endpoint is a **local Worker simulation**. It establishes entry-point dispatch, PostgreSQL selection, state changes, deduplication, lease completion and provider-unavailable handling locally. Real Cloudflare cron delivery, runtime bindings, and live provider delivery remain future integration tests. No production Worker was triggered.

## 7. Regression and integrity

- Focused report-date and COD tests: **10/10** passed. PostgreSQL adapter/local-test-auth tests: **12/12** passed. `npx tsc --noEmit` passed. Targeted ESLint on changed code/scripts/tests passed. A Node 24 production `vinext` build and Sites artifact validation passed, including D1/R2 binding and all four cron declarations. The first build attempt through Windows `bash` failed because WSL had no `/bin/bash`; a Git Bash attempt used Node 20 and failed on `node:fs/promises.glob`. Running the unchanged build script with Git Bash and Node 24 succeeded. Destructive PostgreSQL suites were not rerun against this shared database.
- PostgreSQL final check: 8 adjustment reasons, one completed manual adjustment; batch quantities/reservations `1:20/0`, `2:1/0`, `3:1/0`; invalid or over-reserved inventory rows 0; reservation-vs-inventory mismatches 0; duplicate order numbers 0; orphan order items 0; orphan invoice lines 0; unvalidated foreign keys 0. No duplicate payment provider event or provider refund ID. COD collection/remittance/allocations all agree at 15,100 paise, with verified 0 pending GL. The strict mock outbox item is terminal after one attempt; pill and expiry notification counts remain one each after duplicate dispatch.
- `accounting_cutover_configs` has **0 rows** (hence `gl_enabled` remains off and T0 unset); `journal_entries` has **0 rows**. The local seed script checks these before applying reference data, and the prepaid harness checks them before its transactions.

## 8. Remaining boundaries and next run

1. **Blocked by approved GL-off scope:** Final COD remittance verification, shortage settlement and GL-dependent Razorpay settlement posting. Do not enable GL or create journals for this acceptance gate.
2. **Future live integrations:** Supabase auth, Razorpay charging/refunds and bank settlement, Resend email, real R2, and deployed Cloudflare cron delivery were not verified. Local test accounts, strict provider doubles, in-app notifications and provider-unavailable handling are the evidence here.
3. **PG-LOCAL-ACCEPTANCE-03:** Rerun the full business workflow assessment against the preserved local PostgreSQL state. Include the manual adjustment UI, live admin date defaults, prepaid UI-to-mocked-provider path, current COD pending state, and scheduled job evidence. Use guarded seed dry run first; do not run destructive PG test setup on `pocdb`. Report any workflow that still lacks live end-to-end evidence as blocked or not tested. This remediation report is **not** a business acceptance sign-off.
