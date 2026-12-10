# Admin test results: Page 01 Dashboard, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 556 passed, 0 failed, 1 skipped |
| PostgreSQL, all 29 files | 202 passed, 0 failed |
| Dashboard on PostgreSQL (`PG_ADMIN_DASHBOARD_TEST=1`) | 7 checks passed: access, bad filters, empty data, figures equal source screens, midnight in India, chart periods, recent lists |
| API integration on D1 against the production build (includes dashboard checks) | passed |
| TypeScript, production build | passed |
| Lint | 0 errors (32 existing warnings) |

## Responsive (headless Chrome, sample data)

1672, 1440, 1280, 1024, 768, 390 and 360 px: no horizontal overflow, no script errors. Below 900 px the sidebar becomes a menu drawer, which opens. Loading, empty and error states were rendered.

## Interaction (headless Chrome, sample data)

Chart periods, date selector, every sidebar entry, every card and pending link, both table links, all four search scopes, Ctrl+K, bell and profile menu behaved as described in `ADMIN-WORKFLOW-VALIDATION.md`.

## Found and fixed while testing

The dashboard failed on PostgreSQL because the product count opens its own transaction; it now runs before the other queries.

## Not tested

Signed in as an administrator on staging. PostgreSQL is tested locally only.

## Staging (11 December 2026)

Commit `f1c7fdf`, version `fd9a0f5b-c9de-42ce-ad79-74fa9dbc6404`. `/admin`, `/`, `/vendor`, `/customer` load; `/api/admin/dashboard` refuses signed-out requests (401). The signed-in dashboard has **not** yet been checked there: it needs an administrator to sign in.
