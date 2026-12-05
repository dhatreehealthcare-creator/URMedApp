# PG-LOCAL-ACCEPTANCE-01 — Local PostgreSQL business acceptance assessment

**Assessment date:** 3 December 2026 (Asia/Calcutta)  
**Target:** local URMedApp at `http://127.0.0.1:5175` and the existing local PostgreSQL 16 container  
**Method:** read-only inspection of the running UI, HTTP responses, PostgreSQL catalog and records, source tests, and Git state. No application code, schema, or business data was changed for this assessment.

## Executive assessment

**Overall: BLOCKED — local business acceptance is not established.** The public UI loads and unauthenticated protected routes deny access. The current local database, however, has no operational business records, lacks all five PostgreSQL views supplied by `db/pg/0003_views.sql`, and the running UI reports that private authentication integrations are not configured. Consequently no complete authenticated business journey was observed from UI action through API response to committed PostgreSQL state. Prior technical test results provide useful component evidence, but do not replace this business acceptance gate.

No workflow below is marked PASS on the basis of HTTP 200 or source assertions alone. No application defect was conclusively reproduced beyond the incomplete local database state; that state is itself an acceptance blocker.

## 1. Environment and Git state

- Git: `main...origin/main`. The worktree already contained extensive PostgreSQL migration changes before this assessment: modified tracked application, library, test, and build files, plus untracked `db/pg/`, `tests/pg/`, and other migration files. `git diff --stat` showed approximately 27,970 insertions and 4,401 deletions across tracked changes. Existing work was preserved; no commit, push, reset, clean, or discard was performed.
- Runtime: Vite responded on `127.0.0.1:5175`; Docker container `urmed-pg16-test` was running PostgreSQL `16.16` on local port `55432`. The ignored `.dev.vars` contains the variable names `URMED_USE_POSTGRES` and `DATABASE_URL`. Their values were neither printed nor included here. This is the local PostgreSQL selection used for the application. The D1-default code path was not changed.
- Local authentication: `.dev.vars` does not define `APP_STAGE` or the test-auth configuration. `lib/test-auth.ts` requires `APP_STAGE=integration` and an integration test auth secret for its test-login route. `POST /api/auth/test-login` with an empty JSON body returned `404`. The database contains four active test accounts and five test sessions, but no usable local UI sign-in was available in this runtime. No credential or secret was requested or exposed.
- Prior reported technical gate, **not rerun here**: PostgreSQL integration 111/111, authenticated routes 11/11, D1/unit 375/375, TypeScript, ESLint, production build, and artifact validation passed in PG-IMPL-23. The PostgreSQL suites under `tests/pg/` are not included by the default `test:unit` glob in `package.json`. Many suites run `DROP SCHEMA public CASCADE` in setup. Running them against this shared database would violate the read-only assessment and obscure its current state.
- The homepage, `/customer`, `/vendor`, and `/admin` were inspected in a browser. The homepage rendered but displayed no product cards in “Everyday Health essentials.” Customer, vendor, and admin entry screens each displayed “Private integration setup” and instructed that test keys be connected. No authenticated UI session was established.

## 2. HTTP and PostgreSQL observations

| Read-only request against the running app | Observed status | Interpretation |
| --- | ---: | --- |
| `GET /` | 200 | Public shell renders. |
| `GET /api/catalog` | 200 | Public catalog route responds; the database has zero products. |
| `GET /api/inventory` | 200 | Public inventory route responds; the database has zero inventory rows. |
| `GET /api/customer/orders` | 401 | Unauthenticated customer request denied. |
| `GET /api/vendor/operations` | 401 | Unauthenticated vendor request denied. |
| `GET /api/admin/reports/stock` | 401 | Unauthenticated admin report denied. |
| `GET /api/admin/registrations` | 401 | Unauthenticated admin registration request denied. |
| `GET /api/admin/stores/map` | 401 | Unauthenticated admin map request denied. |
| `GET /api/refills` | 401 | Unauthenticated refill request denied. |
| `GET /api/prescriptions` | 401 | Unauthenticated prescription request denied. |
| `GET /api/delivery/cod-custody` | 401 | Unauthenticated custody request denied. |
| `POST /api/auth/test-login` with `{}` | 404 | Local test-login facility is disabled in this runtime. |

The 401 responses verify only the unauthenticated boundary. They do not prove role or ownership rules for signed-in users. Public 200 responses do not establish completed business workflows.

Read-only PostgreSQL counts in the current local database:

| Record set | Rows | Record set | Rows |
| --- | ---: | --- | ---: |
| profiles | 9 | vendors | 4 |
| products | 0 | inventory | 0 |
| orders | 0 | offline_sales | 0 |
| purchases | 0 | prescriptions | 0 |
| refills | 0 | invoices | 0 |
| cod_collections | 0 | cod_remittances | 0 |
| payment_events | 0 | payment_refunds | 0 |
| audit_events | 3 | journals | 0 |

The GL/cutover configuration probe found **zero rows with `gl_enabled` set or a cutover date set**. No GL journal or opening balance was created or tested. This assessment did not enable GL or set T0.

The schema catalog contained 96 base tables, 329 indexes, 150 triggers, and **zero views**. All five views defined in `db/pg/0003_views.sql` were absent from the running database: `inventory_alerts`, `sellable_inventory`, `vendor_compliance_summary`, `v_cod_rider_custody_summary`, and `v_razorpay_clearing_reconciliation`. The last two are queried by `lib/cod-custody.ts` and `lib/razorpay-settlement.ts`; authenticated calls to those code paths are therefore at risk of failing on this database. That expected failure was not induced because an authenticated local session was unavailable.

Read-only integrity probes returned zero invalid inventory quantities, zero duplicate order numbers, zero orphan order items, zero orphan invoices, zero orphan audit actors, zero invalid database constraints, and zero mismatched predecessor links among the three audit events. These are **limited, mostly vacuous** checks: the operational tables are empty, and no complete transaction was produced during this assessment. Audit event content hashes and immutability were not re-proven against the running database.

PostgreSQL mode is configured in the local runtime and the running database was directly inspected. The observed public routes are consistent with that database. This does **not** constitute a per-route proof that D1 cannot be used as a silent fallback. Prior PostgreSQL tests exercise a deliberately unsuitable D1 binding, but the current end-to-end UI session did not demonstrate that guard for each workflow.

## 3. Workflow-by-workflow acceptance results

Status refers to **this live local end-to-end assessment**. Source-test assertions are cited as supporting technical evidence only; their earlier pass counts were supplied in the handover and were not rerun. Each BLOCKED item needs an authenticated UI journey, matching API observations, and before/after PostgreSQL checks before it can become PASS.

| # | Workflow | Status | Live evidence and acceptance gap | Relevant existing technical evidence |
| ---: | --- | --- | --- | --- |
| 1 | Authentication, authorization, role-based access | **BLOCKED** | Login UI showed private integration setup; test-login returned 404. Protected route 401s confirm an anonymous boundary only. No signed-in role or ownership matrix was exercised. | `tests/pg/auth-rbac-pg.test.mjs` asserts profile/session behavior, RBAC, conflicts, races, and registration rollback. |
| 2 | Vendor onboarding, compliance, approval | **BLOCKED** | Vendor registration screen was visible, but no identity/session was available to submit or approve. Four vendor rows exist, with no before/after onboarding state observed. | `tests/pg/vendor-onboarding-pg.test.mjs` asserts draft, submission, review, location, bank masking, concurrent rejection, and audit-failure rollback. Running DB also lacks `vendor_compliance_summary`. |
| 3 | Product catalog and manufacturer/category governance | **BLOCKED** | Public catalog API returned 200 and no products exist. No vendor/admin catalog action, approval, or PostgreSQL delta was observed. | `tests/pg/catalog-governance-pg.test.mjs` checks governance, duplicate/cross-vendor rejection, search, alternates, races, and some rollback counts. |
| 4 | Inventory, stock adjustments, reservations | **BLOCKED** | Public inventory API returned 200; inventory is empty. No stock quantity, reservation, ledger, or rollback could be followed live. | `tests/pg/inventory-stock-alerts-pg.test.mjs` asserts quantities, reservations, authorization, concurrency, alerts, and audit links. `inventory_alerts` and `sellable_inventory` views are missing in the running DB. |
| 5 | Procurement, purchase lifecycle, supplier operations | **BLOCKED** | No purchase records and no authenticated vendor operations session; no PO-to-receipt-to-payment journey or DB reconciliation observed. | `tests/pg/procurement-pg.test.mjs` checks PO, GRN, supplier return/payment, GST, stock, legacy ledger, audit rollback, and GL-disabled rejection. |
| 6 | Customer checkout and payment lifecycle | **BLOCKED** | No products, inventory, or orders; customer sign-in unavailable. No local checkout or payment transition occurred. No real payment was attempted. | `tests/pg/orders-checkout-pg.test.mjs` and `payments-lifecycle-pg.test.mjs` assert totals, FEFO reservations, idempotency, failures, refunds, and DB rollback with mocked Razorpay. |
| 7 | Order processing, delivery, tracking | **BLOCKED** | Customer orders API returned 401; orders table empty. No dispatch, proof, delivery, tracking, or state transition was observed. | `tests/pg/sales-customer-ops-pg.test.mjs` checks delivered/completed state from seeded order/assignment/proof; `documents-pg.test.mjs` covers proof authorization. No single observed checkout-to-delivery journey. |
| 8 | COD collection, rider custody, remittance | **BLOCKED** | Custody API returned 401; collections and remittances empty. The custody summary view is absent. No custody balance or remittance state could be validated live. | `tests/pg/cod-settlement-bank-refill-pg.test.mjs` covers collection, cap/SLA, race, rejection/retry. Successful verified remittance is gated while GL remains disabled and is not accepted here. |
| 9 | Tax invoice generation and retrieval | **BLOCKED** | Invoices table empty; no eligible completed sale/order. No generated invoice, line reconciliation, download, or ownership check was observed live. | `tests/pg/tax-invoice-pg.test.mjs` asserts header/line amounts, tax, single issuance, source links, ownership, immutability, rollback, and PDF signature/size. Rendered PDF layout is not covered. |
| 10 | Sales returns, refunds, customer credit collections | **BLOCKED** | No paid/completed source sale or payment records. No return, credit, payout, refund, or receivable delta observed live. | `tests/pg/sales-customer-ops-pg.test.mjs` covers returns, quarantine, payout replay, and selected rejection paths; `payments-lifecycle-pg.test.mjs` covers mocked refunds. Detailed payout/credit-note DB assertions are incomplete. |
| 11 | Prescriptions and refill lifecycle | **BLOCKED** | Prescription/refill APIs returned 401 and both tables are empty. No review-to-order-to-refill journey observed. | `tests/pg/cod-settlement-bank-refill-pg.test.mjs` and `reminder-processing-pg.test.mjs` check rejection, consent, reminder processing, retries, and repeat orders with mocked providers; some review state/history assertions remain shallow. |
| 12 | Admin reports, registrations, store map | **BLOCKED** | All three sampled admin APIs returned 401; admin UI had private integration setup. Reports could not be reconciled to real business records. | `tests/pg/admin-reporting-pg.test.mjs` uses temporary tables that shadow real tables; `auth-rbac-pg.test.mjs` primarily checks report HTTP 200 and array shape. |
| 13 | Audit event generation and audit history | **BLOCKED** | Three existing audit events and valid predecessor links were observed, but no live business mutation produced a new event and no signed-in history/ownership view was checked. | Reminder/outbox PG tests recompute some hashes and assert links. Inventory test checks hash length, not content; immutable update/delete was not directly demonstrated in inspected tests. |
| 14 | Scheduled Worker workflows | **NOT TESTED** | No scheduled handler was invoked during this read-only assessment. Provider delivery and deployed cron schedule are outside the local environment. | `tests/pg/reminder-processing-pg.test.mjs` and `cod-settlement-bank-refill-pg.test.mjs` call Worker handlers with mock context and assert selected idempotency, consent, outbox, race, and rollback behavior. |

## 4. Authorization, negative cases, and transaction rollback

- **Observed live:** eight protected API requests returned 401 without a session. The test-login route returned 404 without its integration configuration. These are safe negative checks; no state-changing request was sent to a business route.
- **Not observed live:** customer/vendor/admin role separation, cross-vendor and cross-customer object ownership, record-level 403/404 masking, signed-in success cases, idempotent retries, concurrent state transitions, and transaction rollback after a forced failure. They must not be inferred from the anonymous 401 responses.
- **Existing test evidence:** PG suites contain many direct PostgreSQL assertions, race tests, and injected audit-failure rollback tests. Important unclosed assertions include unchanged inventory quantity after a failed two-line stock count, unchanged stock/financial ledger rows in some procurement rollback cases, a full dispatch-to-delivery journey, payout rollback, and detailed prescription review history. The prior pass report applies to those test fixtures, not to this current shared database.

## 5. External integration boundary

| Integration | Locally established | Mocked in existing technical tests | Still needs later integration acceptance |
| --- | --- | --- | --- |
| Supabase authentication | UI explicitly reported private integration setup; no authenticated browser session. | Test-auth fixtures and intercepted provider responses in PG suites. | Test identity configuration and real authentication contract in an approved non-production environment. |
| Razorpay | No financial transaction or webhook sent. | Order, capture, signature, refund, settlement, and webhook scenarios use provider doubles. | Provider sandbox contract, webhook delivery/replay, settlement files, reconciliation. |
| Resend | No real email sent. | Worker and outbox tests intercept email calls and inspect queued/sent payloads. | Provider sandbox delivery, suppression/consent, retry behavior. |
| R2 / Cloudflare | No remote object or platform operation. | Document and Worker paths use local/mocked bindings where asserted. | Object storage permissions and deployed Worker/cron wiring in a later environment. |

The Worker test's fetch interception can pass unrecognized requests to the original `fetch`; therefore it is evidence of the asserted mocked paths, not a guarantee that every possible external request is isolated. No real customer payment, SMS, email, or remote infrastructure operation was performed during this assessment.

## 6. Defects and acceptance blockers, prioritized

1. **P1 — Current PostgreSQL database is missing the five required views.** Reproduce read-only with `SELECT to_regclass('public.v_cod_rider_custody_summary'), to_regclass('public.v_razorpay_clearing_reconciliation');` (both returned `NULL`); `SELECT schemaname, viewname FROM pg_views WHERE schemaname = 'public';` returned no rows. `db/pg/0003_views.sql` defines five views; the application directly queries two of them. This is a concrete local schema/environment defect. Complete schema setup must be verified in an isolated acceptance database before authenticated acceptance runs. No view was applied during this assessment.
2. **P1 — Authenticated local UI acceptance cannot start with the present configuration.** Reproduce by opening `/customer`, `/vendor`, or `/admin`: each shows “Private integration setup.” `POST /api/auth/test-login` with `{}` returns 404. Establish approved local test identity/mocks without exposing credentials, then verify customer, vendor, rider, and admin sessions and ownership. This is an acceptance-environment blocker, not a confirmed application authorization defect.
3. **P1 — No operational fixtures exist to exercise the requested journeys.** PostgreSQL counts for products, inventory, orders, purchases, invoices, prescriptions, refills, COD, and payments are all zero. No business data was inserted or backfilled to change this result. Establish controlled, isolated acceptance fixtures through normal application flows, after the initial findings are reviewed.
4. **P2 — The technical test database lifecycle does not certify the running database.** Multiple PG suites drop and recreate `public`; others use temporary shadow tables. Their passing assertions do not prove that this currently running schema is complete, as the absent views demonstrate. Use a dedicated disposable test database and a separate stable acceptance database, with a schema parity preflight.
5. **P2 — Cross-workflow and some rollback evidence remains incomplete.** Existing tests are substantial but often start from seeded intermediate states, use response-shape checks for some admin/Rx paths, and omit some before/after ledger or audit assertions. Add a controlled UI/API/DB acceptance run covering the gaps listed above; do not treat this as a confirmed production defect.

## 7. Reproduction and next actions

Read-only reproduction of the observed blockers:

1. Inspect `git status --short --branch` before any action; preserve the existing migration worktree.
2. Open `http://127.0.0.1:5175/`, `/customer`, `/vendor`, and `/admin`. Observe public rendering and the private integration setup message on the three sign-in entry points.
3. Request the endpoints in section 2 without cookies; note public 200 and protected 401 statuses. Submit `POST /api/auth/test-login` with `{}` and observe 404. Never enter or print a real secret.
4. In the existing local PostgreSQL connection, run read-only `SELECT to_regclass('public.inventory_alerts'), to_regclass('public.sellable_inventory'), to_regclass('public.vendor_compliance_summary'), to_regclass('public.v_cod_rider_custody_summary'), to_regclass('public.v_razorpay_clearing_reconciliation');` and compare with `db/pg/0003_views.sql`.
5. Query the relevant table counts and GL setting without writing data; compare with section 2. The empty transaction tables explain why end-to-end financial and inventory invariants could not be established.

**Recommended sequence after review:** prepare a separate local acceptance database with the complete intended PostgreSQL schema and an explicit schema parity check; configure safe local authentication and mocked external services; create isolated test actors and business records through normal UI/API flows; then execute the fourteen journeys with before/after PostgreSQL queries, ownership and failure cases, and audit reconciliation. Keep GL disabled and T0 unset throughout this acceptance exercise. Record provider sandbox and deployed Worker/cron checks as separate later gates. The current findings should be reviewed before any application code change.
