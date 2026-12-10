# Customer test results: module audit, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 546 passed, 0 failed, 1 skipped |
| PostgreSQL, all 28 files | 194 passed, 0 failed |
| Customer end-to-end journey (`PG_CUSTOMER_E2E_TEST=1`) | 12/12 steps |
| API integration against the production build | passed |
| TypeScript, production build | passed |
| Lint | 0 errors (39 warnings) |
| Layout, 14 pages at 6 widths | no problems |

Failures during the audit were outdated assertions about the removed old shop and prescription panel (now pointed at the new pages), and two faults in the new journey test itself.

Not tested: real email, SMS, online payment.

---

# Earlier results

# Customer test results

## Screen 02 (2026-12-09)
- `tests/catalog-refine.test.mjs`: 5/5 pass (parse, AND filters, price range, stable sorting, facet counts).
- Full `node --test tests/*.test.mjs`: 429 tests, 417 pass, 11 fail, identical before and after this screen. Failures are pre-existing source-text/contract tests (e.g. looking for `location-control` and checkout copy in the old homepage, free-staging migration set, local PostgreSQL sales matrix needing a local DB, vendor/admin route-gate checks). Not caused by Screen 02; not fixed here.
- `tsc --noEmit` clean; eslint clean on new files (one `<img>` warning, intentional).
- `npm run build` + artifact validation pass.
- Local PostgreSQL is not reachable in this environment, so live behaviour was verified on staging (D1 path).

## Screen 03 (2026-12-09)
- `tsc --noEmit` clean; eslint clean on changed files (img warnings only). `npm run build` + artifact validation pass.
- Existing unit suite unchanged from Screen 02 (417/429; same 11 pre-existing failures).
- Live checks listed in CUSTOMER-WORKFLOW-VALIDATION.md.

## Screen 04 (2026-12-09)
tsc clean; eslint clean on changed files; build + artifact validation pass; unit suite unchanged (417/429, same 11 pre-existing failures). Live and mock-fed checks in CUSTOMER-WORKFLOW-VALIDATION.md.

## Screen 05 (2026-12-09)
tsc clean; eslint clean (0 errors) on changed files; build + artifact validation pass; unit suite unchanged (417/429, same 11 pre-existing failures). Live checks in CUSTOMER-WORKFLOW-VALIDATION.md.

## Screen 06 (2026-12-09)
tsc clean; eslint 0 errors on changed files; build + artifact validation pass. New `tests/prescription-upload-screen.test.mjs` 3/3 pass; existing prescription/document/cart suites unchanged (the 1 failing "production customer marketplace…" test is one of the 11 pre-existing failures). Browser checks in CUSTOMER-WORKFLOW-VALIDATION.md.

## Screen 07 (2026-12-09)
tsc clean; eslint 0 errors on changed files; build + artifact validation pass; unit suite unchanged (same 11 pre-existing failures); `tests/prescription-upload-screen.test.mjs` 3/3. Live checks in CUSTOMER-WORKFLOW-VALIDATION.md.

## Screen 08 (2026-12-09)
tsc clean; eslint 0 errors; build + artifact validation pass; unit suite 420/432 (same 11 pre-existing failures; +3 new from Screen 06). Order API fee refactor is behaviour-neutral (same 0/2500/3900). Live checks in CUSTOMER-WORKFLOW-VALIDATION.md.

## Screen 09 (2026-12-09)
tsc clean; eslint 0 errors; build + artifact validation pass; unit suite unchanged (same 11 pre-existing failures). No payment/accounting code or tests were modified. Live checks in CUSTOMER-WORKFLOW-VALIDATION.md.

## Screen 10 (2026-12-10)
tsc clean; eslint 0 errors; build + artifact validation pass; new `tests/order-review-screen.test.mjs` 4/4; full unit suite 424/436 (same 11 pre-existing failures). Order, payment, accounting and COD code paths unchanged except the optional consent field in the audit payload. Live checks in CUSTOMER-WORKFLOW-VALIDATION.md.

## Screen 11 (2026-12-10)
tsc clean; eslint 0 errors; build + artifact validation pass; new `tests/order-confirmation-screen.test.mjs` 3/3; full suite 427/439 (same 11 pre-existing failures). No order, payment, invoice or accounting code changed. Live/mock checks in CUSTOMER-WORKFLOW-VALIDATION.md.
