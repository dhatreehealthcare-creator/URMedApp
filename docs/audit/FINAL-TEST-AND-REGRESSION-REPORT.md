# Final test and regression report — 11 December 2026

All results below are from runs made during this audit, after the changes.

| Check | Command | Result |
|---|---|---|
| Unit and source tests (121 files) | `npm run test:unit` | 596 passed, 0 failed, 1 skipped |
| PostgreSQL tests (39 files, fresh database each) | `tests/pg/*.test.mjs` with their `PG_*_TEST=1` flags | 306 passed, 0 failed |
| — of which cross-module journeys (new) | `PG_CROSS_MODULE_TEST=1` | 17 passed |
| — of which authorization sweep (new) | `PG_AUTH_SWEEP_TEST=1` | 5 passed, 629 refusals checked |
| API integration on D1 against the production build | `npm run test:integration:built` | passed |
| TypeScript | `tsc --noEmit` | passed |
| Lint | `npm run lint` | 0 errors, 33 warnings (unused lint comments and `<img>` advice) |
| Production build | `npm run build` | passed |
| Migration consistency | D1 migrations applied from empty by the integration suite; PostgreSQL built from the schema by every PG test; table lists compared | consistent |
| Responsive, public pages | headless Chrome, 26 pages × 1440, 1280, 1024, 768, 390, 360 | 156 views: no horizontal overflow, no script errors |
| Style regression after CSS cleanup | computed style of every element, before and after | 156 views identical |

## Not covered

- Real identity provider, SMS, email, Razorpay.
- Signed-in vendor and customer screens were not re-measured at all widths in this pass; administrator pages were measured when each was built.
- No load, penetration or browser-compatibility testing (Chrome only).
- No browser test clicks through a whole journey; journeys are tested through the API.
