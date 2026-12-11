# Vendor Orders – Test Results (2026-12-10)

Environment: local dev server + local Docker PostgreSQL, real local data for vendor 22 (121 online orders, 1 offline sale). **The authenticated vendor login was not used** (fixture password not readable in this session). The listing was exercised through a temporary dev-only route that runs the **same handler code** with a fixed vendor id; it was deleted afterwards. Authorization checks therefore rely on the shared `requireVendorPermission` call and code review, not on a live run.

## Passed on real data (via temporary route)
| Check | Result |
|---|---|
| Tab counts | All 122 / Online 121 / Offline 1 |
| Offline tab | 1 row, marked Offline, status Completed |
| Chip filter Out for Delivery | 15 rows; tab counts update to 15 / 15 / 0 |
| Search by customer name | 22 matches, first 20 shown |
| Search by phone | 9 matches |
| Search by order id | 1 match |
| Search `%` | 0 results (wildcard escaped, not treated as match-all) |
| Date range 5-6 Dec 2026 | 7 rows |
| Reset | returns to 122 orders, search cleared |
| Pagination | page 2 shows 21-40 of 122, page 2 highlighted |
| CSV export | text/csv attachment, 122 rows + header, offline-only export returns the 1 sale |
| Empty state | "No orders found. Try changing your search or filters." |
| View Details (online) | callback receives the order id; Create Offline Sale callback fires |
| Responsive | 375 px mobile cards, 1000-1100 px table; screenshots taken |

## Automated
- `tests/vendor-orders-list.test.mjs` 7 / 7 pass (parsing, date validation, PG and SQLite placeholder order, chip/offline exclusion, LIKE escaping, vendor scoping).
- TypeScript and ESLint clean on changed files.
- Full suite 448 / 459 pass; the 10 failures are the pre-existing stale tests (unchanged).

## Not tested
Real vendor login and permission denial (401/403 UI paths verified by code only; override of fetch did not take effect in the preview), prescription-status chips with data (the local orders have no prescriptions, counts are 0), D1 branch against a live D1 database, Create Offline Sale and View Details landing screens in the real portal, 360/390/768/1280/1440 widths (only mobile and ~1000-1100 checked), regression run of the POS and old queue workflows.
