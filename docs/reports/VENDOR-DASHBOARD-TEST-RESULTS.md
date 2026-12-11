# Vendor Dashboard – Test Results (2026-12-10)

Honest status: the vendor workflow was **not exercised with a signed-in vendor against PostgreSQL** in this pass. The local test vendor needs the fixture password from `.dev.vars`, which could not be read in this session, and staging was serving 500 on data APIs.

## Passed
| Check | Result |
|---|---|
| TypeScript (`tsc --noEmit`) | pass |
| ESLint on changed files | pass |
| Unit suite (`tests/*.test.mjs`) | 441 / 452 pass, 10 failing, 1 other. The failures are the previously documented stale customer/contract tests; none touch the dashboard. There is no unit test for the dashboard route yet. |
| Desktop-tablet render (800 px pane) | header, nav, KPIs, quick actions, sales chart, inventory donut verified on screen **with mock data** |
| Mobile render (375 px) | header, store line, KPIs, quick actions and bottom nav verified on screen **with mock data** |

Mock data came from a temporary preview page (deleted). It proves layout only, not integration.

## Not tested (need a signed-in local vendor)
Items 1-5, 14-35 and 38-40 of the assignment checklist: vendor login redirect, real store name/location, notification count, KPI values, navigation targets, quick actions, date filter with real data, recent orders, expiry list with real batches, vendor data isolation, loading/empty/error states against real responses, 1440/1280/1024/768/360 widths.

## How to complete
1. Sign in locally at `http://localhost:5173/vendor` as `pglocal01-vendor@urmed.test` with the fixture password (Docker Postgres is up).
2. Or sign in on staging once its database quota has reset.
Then I run the full checklist and capture screenshots.
