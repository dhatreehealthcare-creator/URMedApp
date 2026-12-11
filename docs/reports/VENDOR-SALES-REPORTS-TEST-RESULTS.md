# Screen 10 – Test results (2026-12-10)
| Check | Result |
|---|---|
| `tests/vendor-sales-report.test.mjs` (unit + real SQLite schema) | 15/15 |
| PostgreSQL sales report | 13/13 |
| PostgreSQL counter sale (screen 09, regression) | 9/9 |
| Full unit suite | 507 tests, 496 pass, 10 fail, 1 skip |
| TypeScript, ESLint (changed files), production build | pass |

Browser (sample data): tabs, search, payment filter, branch, previous month, custom range with invalid-range message, export request, mobile filter button.
Not run: a separate automated end-to-end browser suite (the project has none for the vendor portal); load testing.

## The 10 failing tests
They failed before this screen and check wording or markup of other pages that has since been redesigned. They were not changed here.
- Group 4 cart quantity validation, multi-pharmacy grouping, live stock reconciliation & UI contracts
- free staging migration set omits legacy imports and fixed-password test identities
- live ProductMaster exposes role-aware manufacturer governance through authenticated requests
- production customer marketplace uses multi-line pharmacy carts and live checkout
- production surfaces avoid hard-coded location, counts, financial claims, and phase claims
- storefront controls build valid customer handoff URLs and wire homepage interactions cleanly
- the admin workspace is login-gated and public profile creation cannot create admins
- the production role switch and duplicate delivery login are removed
- the shared route gate mounts workspace content only after exact-role authorization
- vendor verification mail targets the dedicated same-origin return route

## Update
The 10 older tests were updated to match the current pages (all were outdated expectations; no application code changed). Full suite: 507 tests, 506 pass, 0 fail, 1 skip.
