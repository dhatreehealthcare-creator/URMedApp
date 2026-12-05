# PG-LOCAL-REMEDIATION-01 — Local PostgreSQL acceptance blockers

**Date:** 3 December 2026 (Asia/Calcutta)  
**Scope:** existing local PostgreSQL database `pocdb` and `http://127.0.0.1:5175` only. This follows [PG-LOCAL-ACCEPTANCE-01](PG-LOCAL-ACCEPTANCE-01.md). No remote infrastructure, production migration, payment, email, or SMS was used.

## Outcome

The three environmental blockers have been remediated sufficiently to begin the next local business acceptance run: all five required views are present and match the repository definitions; a gated local browser test-login path is available; and a small, idempotent synthetic fixture provides test identities, an operational pharmacy, a public OTC product and batch. This is **environment readiness**, not a claim that the fourteen business workflows have passed end to end.

## 1. Missing PostgreSQL views — root cause and repair

The selected `.dev.vars` PostgreSQL URL pointed to the local Docker database `pocdb`, schema `public`, as user `pocuser`. The database had all 17 base tables referenced by the five view definitions but zero views. `migration_audit` had zero rows and its columns describe imported source files, not a PostgreSQL DDL migration ledger. There is no recorded application of `db/pg/0003_views.sql` to this current database. The local role could create the views, so permissions were not the blocker; the database and `public` search path matched the application configuration.

The likely explanation for the discrepancy with PG-IMPL-03 is a **later destructive PG test setup**. `tests/pg/auth-rbac-pg.test.mjs` drops and recreates `public`, then applies the Drizzle schema plus `0001_extensions_and_constraints.sql` and `0002_triggers.sql`, but omits `0003_views.sql`. The current database contains that suite's characteristic test-account/profile fixture state. Several other PG suites also reset `public`, with inconsistent view application. This is strong evidence for a later test reset, but the exact last command cannot be proven without a DDL history. It is not evidence that the original PG-IMPL-03 view definitions were wrong. The omission also explains why an earlier successful migration check did not certify the later shared database state.

The repository definitions are in `db/pg/0003_views.sql`:

| View | Main dependencies |
| --- | --- |
| `inventory_alerts` | `pharmacy_inventory`, `products` |
| `sellable_inventory` | inventory, products, vendors, account profiles, licences, pharmacists |
| `vendor_compliance_summary` | vendors, licences, pharmacists |
| `v_cod_rider_custody_summary` | delivery agents, profiles, COD records, journal lines, chart of accounts |
| `v_razorpay_clearing_reconciliation` | settlement and exception records, journal lines, chart of accounts |

Added `scripts/pg-local-repair-views.mjs`. Its default mode is a dry run. It refuses a non-loopback PostgreSQL URL or a DB/schema mismatch, compiles each repository definition as a temporary view, compares canonical `pg_get_viewdef` output with any existing view, and creates **only missing views** in one transaction when called with `--apply`. A mismatched existing definition aborts without replacement. It neither drops nor rewrites tables, records, triggers, indexes, constraints, or existing views.

**Observed:** dry run reported five missing views; `--apply` created five; representative `SELECT * ... LIMIT 1` queries succeeded for all five (0 rows for inventory alerts, sellable inventory, and rider custody; 1 row for compliance and settlement reconciliation at that moment). A second dry run reported zero missing or mismatched views. After fixture seeding, `sellable_inventory` returned the single test batch. PostgreSQL catalog verification found exactly five expected public views and zero unvalidated constraints.

## 2. Local test authentication — root cause and changes

The previous UI depended on Supabase client configuration, which was absent in the local `.dev.vars`. The existing `/api/auth/test-login` route already supported server-validated PostgreSQL test accounts and hashed, expiring bearer sessions, but it required `APP_STAGE=integration` and a server-only integration secret. Those keys were absent, so an unauthenticated call returned 404. The browser had no path into the existing test-account flow. The application uses bearer `Authorization` headers; it does **not** issue auth cookies for this test flow, so cookie domain, path, SameSite, and Secure attributes were not the cause. Browser persistence for the test token uses origin-scoped `sessionStorage`; use the same `127.0.0.1:5175` origin throughout a session.

The ignored local `.dev.vars` was updated with `APP_STAGE=integration`, `URMED_LOCAL_TEST_AUTH=1`, a randomly generated integration auth secret, and a randomly generated fixture password. Values were not printed or added to Git. `.dev.vars` remains ignored. No Supabase URL/key was added; live Supabase and its callback/refresh behavior remain a separate integration gate.

Added `/api/auth/local-test-login` as a narrow server-side adapter to the existing test-login POST/DELETE routes. The adapter is available only when all of these are true: integration stage, explicit local-test-auth flag, a sufficiently long server secret, explicit PostgreSQL selection with a loopback DB URL, a loopback app URL, and same-origin browser `Origin` (plus `Sec-Fetch-Site` when supplied). It injects the integration key **on the server**, never into browser configuration. The account email/password is still checked against `test_accounts`; the token is random, stored hashed in `test_sessions`, expires after eight hours, and is revalidated against the account and active profile on every protected request. The existing RBAC and ownership checks remain in the route handlers. No client-supplied role or user ID is trusted. No middleware was disabled; protection is enforced by route-level authentication helpers.

`/api/runtime` exposes only the boolean `localTestAuth` for this gated mode. `AuthPanel` shows a local test login form when Supabase is absent, restores a session from `sessionStorage` after page navigation, checks the returned profile's role, and clears/revokes the token on sign-out. The normal Supabase path and the D1-default runtime selector remain intact. The local mode does not send OTP or email and does not create new accounts through public registration.

**Observed HTTP results against the restarted local server:**

| Check | Status/result |
| --- | --- |
| `/api/runtime` | 200; `stage=integration`, `localTestAuth=true`, `supabase.ready=false` |
| Wrong fixture password | 401 |
| Login request without `Origin` | 404 |
| Customer, admin, vendor, rider test logins | 200 each |
| Missing token / malformed test token on `/api/auth/profile` | 401 / 401 |
| Valid customer profile / customer orders | 200 / 200 |
| Customer token on admin stock report | 403 |
| Admin stock report / vendor operations / rider custody with correct roles | 200 / 200 / 200 |
| Same customer token after loading `/customer` | 200 |
| Customer token after its DB session was made expired | 401 |

The expiration check updated only the verification session and then removed it. Three other verification-only fixture sessions were revoked. No fixture test session remained after verification. Browser inspection confirmed the customer page renders the **Local test account access** login form. An actual browser credential submission was not performed because the ignored random password was kept out of automation logs; the same server login path was exercised over HTTP. This is a remaining UI verification item for the next acceptance run.

## 3. Controlled test data

Added `scripts/pg-local-seed-acceptance.mjs`, which refuses non-loopback PostgreSQL, requires the explicit local integration configuration and strong ignored fixture password, checks that all five views exist and that GL/T0/journals are inactive, and runs in one transaction with an advisory lock. It creates only records identified by the `pglocal01` namespace. It checks existing fixture records before reuse and aborts on a mismatch rather than overwriting them. Running it twice produced the same counts.

The minimum baseline supports sign-in, role/ownership checks, vendor onboarding versus approved operations, public discovery, checkout setup, delivery role access, reports, and the start of stock and procurement journeys:

| Fixture | Created |
| --- | ---: |
| Synthetic profiles and matching test accounts: admin, customer, second customer, approved vendor owner, draft vendor owner, rider | 6 each |
| Approved and draft pharmacies | 2 |
| Verified licence and pharmacist for the approved pharmacy | 1 each |
| Published pharmacy location, customer address, delivery agent | 1 each |
| Test category, dosage form, approved OTC product, available inventory batch | 1 each |

All email addresses use `@urmed.test`; names, phones, licence and registration identifiers, and addresses are synthetic. The initial product and quantity 20 batch are a **fixture baseline**, not evidence that the governance or stock adjustment workflow ran. The seed creates no order, purchase, prescription, invoice, payment, refund, COD collection, audit event, stock movement, GL journal, or opening balance. Later acceptance should create those through application flows and compare them with this baseline. External provider calls must remain mocked.

### Cleanup strategy

Do not bulk-delete or reset the shared database. The fixture's ownership keys are `account_profiles.auth_user_id LIKE 'test:pglocal01:%'`, `test_accounts.email LIKE 'pglocal01-%@urmed.test'`, product `source='local_acceptance_fixture'` plus its exact normalized name, and inventory batch `PGLOCAL01-BATCH`; the related vendor, licence, pharmacist, location, address, rider, category and dosage rows are connected to those keys. Before cleanup, enumerate any orders, reservations, stock ledger, audit events, financial records, or other descendants referencing these IDs. Preserve and review business/audit records produced by the acceptance run. If any remain, **stop cleanup** until their retention and reversal rules are resolved. Do not bypass immutable-audit triggers.

When no descendants remain, delete in one explicit transaction, with `WHERE` clauses restricted to the fixture keys and IDs: inventory batch, product, address, published location, pharmacist, licence, delivery agent, draft and approved vendors, fixture test sessions/accounts, fixture profiles, category, and dosage form. Use ordinary `DELETE` without `CASCADE`; PostgreSQL foreign keys use `NO ACTION` for these parents, so an unexpected dependency makes the transaction fail and roll back. Verify fixture counts are zero before commit. The cleanup was **documented but not executed** because the next acceptance run needs these records.

## 4. Verification and safety state

- `node scripts/pg-local-repair-views.mjs` after repair: **0 missing/mismatched views**.
- `node scripts/pg-local-seed-acceptance.mjs` run twice: both succeeded, no duplicate profiles/accounts/product/batch; approved vendor and batch each passed operational/sellable queries.
- `GET /api/catalog` and `GET /api/inventory`: each returned the synthetic fixture, providing live evidence for explicit PostgreSQL mode rather than the empty local D1 binding.
- `tests/pg-local-test-auth.test.mjs`: **2/2 passed**, checking stage, flag, secret, PostgreSQL/local-host, and same-origin gates. This test does not reset a database.
- `npx tsc --noEmit`: passed. Targeted ESLint for changed application/worker/scripts: passed.
- Final read-only database probe: 6 fixture profiles, 6 fixture accounts, 2 fixture vendors, 1 product, 1 batch, 5 views, 0 fixture sessions, 0 invalid inventory allocations, 0 unvalidated constraints, 0 GL-enabled or T0-set rows, 0 journals, 0 orders, and 0 payment events.
- No destructive PG test suite was run against the shared database. No D1 fallback was introduced. The runtime selector still chooses PostgreSQL only when explicitly enabled and otherwise uses D1.

## 5. Files and database changes

| File | Purpose |
| --- | --- |
| `scripts/pg-local-repair-views.mjs` | Guarded, repeatable, non-destructive view repair and definition comparison. |
| `scripts/pg-local-seed-acceptance.mjs` | Idempotent synthetic baseline with GL safety checks. |
| `lib/test-auth.ts`, `lib/runtime-env.ts`, `worker/index.ts` | Local authentication gate and runtime binding. |
| `app/api/auth/local-test-login/route.ts`, `app/api/runtime/route.ts` | Server-only test-login adapter and local mode availability bit. |
| `app/auth-panel.tsx`, `app/marketplace-client.ts` | Local login, session restoration, bearer-token use, sign-out. |
| `tests/pg-local-test-auth.test.mjs` | Non-destructive isolation checks. |
| Ignored `.dev.vars` | Local-only stage/flag and generated values; no values shown or committed. |
| This report | Evidence and cleanup plan. |

The only schema changes were five `CREATE VIEW` operations. The only persistent business baseline changes were the namespaced synthetic fixture rows above. Test-session writes used for verification were revoked. No table, trigger, index, or constraint was dropped or recreated. No GL configuration was changed; `gl_enabled` remains false wherever configured, T0 remains unset, and journal/opening-balance counts remain zero.

## 6. Remaining limitations and next action

Local browser test-login form rendering, server-side sign-in, route roles, session reuse and expiration, views, and fixture integrity are verified. Full browser form submission and all fourteen UI-to-API-to-PostgreSQL business workflows still require the next acceptance run. Supabase, Razorpay, Resend, R2, and deployed Cloudflare/cron behavior remain unverified live; use local mocks for this run and separate sandbox/provider gates later. The fixture does not attempt COD remittance verification that requires GL, because GL must remain disabled and T0 unset.

Run the next acceptance exercise against this **stable shared local database** using the ignored local fixture credentials, without running PG suites that reset `public`. Record actual UI actions, API responses, before/after database rows, ownership and rollback checks, and audit events. Keep the local app on `127.0.0.1:5175` so the origin-scoped test session persists.

**Git:** branch `main...origin/main` remains dirty with the pre-existing PostgreSQL migration work. The files in section 5 are this task's additions/edits; no existing changes were reset, discarded or cleaned, and nothing was committed or pushed.
