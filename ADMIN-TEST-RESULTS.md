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

## Staging, signed in as administrator (11 December 2026)

| Figure | Dashboard | Source page |
|---|---|---|
| Total Registrations | 6 | 6 |
| Registered Stores | 2 | 2 |
| Total Stock Units / available | 825 / 825 | 825 / 825 |
| Sales on 10 December | ₹27 | ₹27 (Sales Reports) |
| Home Delivery Orders | 12 | 12 |
| Low Stock Alerts | 1 | 1 |
| New Product Approvals | 3 | 3 pending |

Chart periods (30 days: 30 points; this month: 11), the date selector, store search and Settings worked; no console errors. Found and fixed: amounts with ten-paise endings showed one decimal.

This supersedes "Not tested: signed in as an administrator on staging" above.

# Page 02 Registrations, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 558 passed, 0 failed, 1 skipped |
| PostgreSQL, all 30 files | 211 passed, 0 failed |
| Registrations on PostgreSQL (`PG_ADMIN_REGISTRATIONS_TEST=1`) | 8 checks passed: access (401/403 for list, details and decisions), three views, search by name/business/email/phone, status/location/date filters alone and combined, pagination, details without bank data, approval needing both checks with audit, rejection needing a reason |
| API integration on D1 against the production build | passed, including combined filters and details |
| TypeScript, production build | passed |
| Lint | 0 errors (32 existing warnings) |

Headless Chrome with sample data: 1672, 1440, 1280, 1024, 768, 390 and 360 px had no horizontal overflow, page or details panel. Tabs, every filter, combined filters, pagination, Reset, details, the actions menu, verify, reject-without-reason, Escape, empty and error states worked; no script errors.

## Staging, signed in as administrator (Page 02)

Commit `7146d2a`, version `4f037ef0-55a0-40b0-a633-eee321336668`. 6 registrations: 2 vendors (1 approved, 1 incomplete), 2 customers (1 active, 1 unverified), 1 delivery, 1 admin. The three views, cards, status, location, search and date filters, Reset and a pharmacy's details loaded with no API errors and no horizontal overflow. Verify and Reject were **not** pressed on staging; they are covered by the PostgreSQL test.

# Page 03 Product Categories, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests (includes the D1 save rules) | 562 passed, 0 failed, 1 skipped |
| PostgreSQL, all 31 files | 222 passed, 0 failed |
| Categories on PostgreSQL (`PG_ADMIN_CATEGORIES_TEST=1`) | 10 checks passed: loading, access (401/403), add, empty/invalid/duplicate names, simultaneous duplicate, rename keeping product links, deactivate (products kept, hidden from pharmacies), activate, search/filter/pages, audit log |
| API integration on D1 against the production build | passed, including a pharmacy no longer seeing a deactivated category |
| TypeScript, production build | passed |
| Lint | 0 errors (31 existing warnings) |

Headless Chrome with sample data: 1586, 1440, 1280, 1024, 768, 390 and 360 px had no horizontal overflow, page or dialog. Add, empty and duplicate errors, edit with the name filled in, cancel and confirm deactivation, activate, search, status filter, Reset, Escape, breadcrumb, Product Master, empty and error states worked; no script errors.

## Staging, signed in as administrator (Page 03)

Commit `50c3c88`, version `aebb6553-ca6f-4039-9b7a-471b76a5168e`. The eight stored categories load, all active; search, status filter (empty result), Reset, the edit dialog (name filled in), the deactivation confirmation (6 products use Tablet) and Product Master work, with no horizontal overflow. Nothing was saved on staging: add, rename and deactivate are **not** exercised there.

# Page 04 Registered Stores, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 567 passed, 0 failed, 1 skipped |
| PostgreSQL, all 32 files | 230 passed, 0 failed |
| Stores on PostgreSQL (`PG_ADMIN_STORES_TEST=1`) | 7 checks passed: access (401/403), counts, search by name/location/contact, status and city filters, map points and missing coordinates, private data absent from the public catalogue, pagination |
| API integration on D1 against the production build | passed, including store counts and access |
| TypeScript, production build | passed |
| Lint | 0 errors (31 existing warnings) |

Headless Chrome with sample data: list and map views at 1672, 1440, 1280, 1024, 768, 390 and 360 px had no horizontal overflow. List-to-map and marker-to-list selection, zoom, search, filters (kept across views), Reset, More filters, pagination, details, the actions menu, empty and error states worked; no script errors and no requests to outside hosts.

Found and fixed: a store with blank coordinates was plotted at 0,0.

## Staging, signed in as administrator (Page 04)

Commit `16bdb67`, version `0e42d306-bbf5-427e-ad40-9358f01ee59b`. 2 stores: 1 active, 1 inactive (registration not submitted, no coordinates, listed as "Map location unavailable"), 1 location. Cards, status filter, search, list and map views, marker popup and both stores' details worked, with no horizontal overflow. No map tiles were requested; the only outside hosts were the sign-in provider and Cloudflare analytics.

## Street map added (owner decision), 11 December 2026

Unit 567 passed, 1 skipped; stores PostgreSQL 7 checks; integration, TypeScript, lint (0 errors) and build passed. Headless Chrome with sample data at 1672 to 360 px: no overflow; markers, list/marker selection, zoom, fit-all, search and view switching worked; no tiles requested on narrow screens until the map was opened; tile requests carried only tile numbers and the site address.

Staging (commit `7472b7b`, version `83d69902-a98a-4b14-9e00-d4708dffb2d2`): street tiles loaded around the one located store, its marker and popup worked, no tile error and no horizontal overflow.

# Page 05 Store Ledgers, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests (includes the D1 calculations) | 571 passed, 0 failed, 1 skipped |
| PostgreSQL, all 33 files | 236 passed, 3 failed on the first run, all in the email outbox and vendor onboarding files; both files passed in two further runs and none of their code changed (timing-dependent tests) |
| Ledgers on PostgreSQL (`PG_ADMIN_LEDGERS_TEST=1`) | 7 checks passed: access (401/403), store totals including stores with none, search/store/period filters, account totals, running totals, pages/empty/unknown store, and no ledger, audit or journal rows changed by viewing |
| API integration on D1 against the production build | passed, including ledger totals and access |
| TypeScript, production build | passed |
| Lint | 0 errors (31 existing warnings) |

Headless Chrome with sample data: 1672, 1440, 1280, 1024, 768, 390 and 360 px had no horizontal overflow on the directory or the full ledger. Selecting stores, a store with no entries, search, store and period filters, Reset, full ledger, account filter, View All, breadcrumb, Expense entry, empty and error states worked; no script errors.

Found and fixed: after saving an expense or assigning a delivery rider, the form raised an error although the record was saved.

## Staging, signed in as administrator (Page 05)

Commit `b5a8a8b`, version `08b78ab1-ba9c-42cc-a283-0198c07d110a`. 2 stores, 1 with entries: 10 entries, debits and credits ₹71.80, matching a direct read of the database; account totals matched; cash on hand ran to ₹27.00 (the two test counter sales). The empty store, period filter (no entries from 11 December), full ledger and account filter worked, with no errors or horizontal overflow. Expense entry was not submitted on staging.

# Page 06 Stock Reports, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 575 passed, 0 failed, 1 skipped |
| PostgreSQL, all 34 files | 247 passed, 0 failed |
| Stock report on PostgreSQL (`PG_ADMIN_STOCK_TEST=1`) | 8 checks passed: access, medicine rows against the inventory table, card counts and near-expiry batches matching the pharmacy Stock Alerts figure, every status filter, combined filters, manufacturer/medicine/chart reconciliation under 11 filter combinations, stock unchanged by viewing, export of all 135 rows with filters |
| API integration on D1 against the production build | passed, including reconciliation and complete export |
| TypeScript, production build | passed |
| Lint | 0 errors (31 existing warnings) |

Headless Chrome with sample data: both views at 1672, 1440, 1280, 1024, 768, 390 and 360 px had no horizontal overflow. Batch expand, combined filters, filters kept across views, export, Reset, pagination, empty and error states worked; no script errors.

Found and fixed: the CSV export held only the current page (at most 100 rows); "low stock" counted empty batches; batch numbers were blank on PostgreSQL in the new detail view.

## Staging, signed in as administrator (Page 06)

Commit `f459b45`, version `417ec829-2a58-44bf-829c-38350e3728c9`. 6 medicines, 825 units (all available), 1 low, 1 near expiry, matching a direct read of the database (6 products, 11 active batches, 825 units, 1 low, 1 near expiry). Manufacturer view and chart totalled 825; the low filter, batch detail and the CSV export (6 of 6 rows) worked, with no errors or horizontal overflow.

Note on demo data: "DEMO Cough Syrup 100ml" is filed under the Tablet category.

# Page 07 Sales Reports, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 580 passed, 0 failed, 1 skipped |
| PostgreSQL, all 35 files | 258 passed, 0 failed |
| Sales report on PostgreSQL (`PG_ADMIN_SALES_TEST=1`) | 10 checks passed: access, what counts (online and counter, cancelled/pending/uninvoiced excluded, returns, GST, delivery fee), Indian day boundaries, medicine rows, combined filters, daily/weekly/monthly trend reconciliation, agreement with the pharmacy's sales report, nothing changed by viewing, export of all 130 rows, empty period |
| API integration on D1 against the production build | passed, including reconciliation and complete export |
| TypeScript, production build | passed |
| Lint | 0 errors (31 existing warnings) |

Headless Chrome with sample data: both views at 1672, 1440, 1280, 1024, 768, 390 and 360 px had no horizontal overflow. Chart grouping, combined filters kept across views, export, export failure, Reset, pagination, empty and error states worked; no script errors.

Found and fixed: the CSV export held only the current page (at most 100 rows); negative amounts were written as text, which breaks spreadsheet totals (this also applied to the other CSV reports).

## Staging (Page 07)

Commit `1cb2dd7`, version `7b9cf14c-d299-4321-8673-ec2d0eb83ac9`. `/admin` loads; the sales report and its export refuse signed-out requests (401). A direct read of the database for the last 30 days gives 2 counter sales, 3 units, ₹27.00, no online sales and no returns. The signed-in page has **not** yet been checked on staging: the browser session had ended and it needs an administrator to sign in.

# Page 08 Expenses, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 584 passed, 0 failed, 1 skipped |
| PostgreSQL, all 36 files | 270 passed, 0 failed |
| Expenses on PostgreSQL (`PG_ADMIN_EXPENSES_TEST=1`) | 11 checks passed: access, validation, posting (ledger lines and audit), date-wise fields, head/store reconciliation, combined filters, trend reconciliation, viewing changes nothing, Indian calendar months, export of all 130 rows, empty period |
| API integration on D1 against the production build | passed, including reconciliation and complete export |
| TypeScript, production build | passed |
| Lint | 0 errors (31 existing warnings) |

Headless Chrome with sample data: all three views and the Add Expense form at 1672, 1440, 1280, 1024, 768, 390 and 360 px had no horizontal overflow. Chart grouping, combined filters kept across views, export, export failure, Reset, pagination, empty and error states, save, save failure and cancel worked; no script errors.

Found and fixed: the CSV export held only the current page (at most 100 rows); while building, repeated fast clicks on Save could post an expense more than once (now blocked in the form).

## Staging (Page 08)

Commit `3d0e735`, version `44d17412-2482-40e3-8bab-c30d7f8490fb`. `/admin` loads; the expense report, its export and expense posting refuse signed-out requests (401). A direct read shows the staging database has no expense records, so the report there is expected to be empty. The signed-in pages for 07 and 08 have **not** been checked on staging: no administrator was signed in. No test expense was posted to staging, because posted expenses cannot be removed.

# Page 09 Balance Sheet readiness, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 588 passed, 0 failed, 1 skipped (4 new: menu and access, no figures, no requests or actions, statuses against the records) |
| API integration on D1 against the production build | passed |
| TypeScript, production build | passed |
| Lint | 0 errors (31 existing warnings) |
| PostgreSQL | not rerun: no server, service or database code changed |

Headless Chrome at 1672, 1440, 1280, 1024, 768, 390 and 360 px: no horizontal overflow, no script errors, no accounting or report requests, only the breadcrumb is clickable.

## Staging (Page 09)

Commit `83b30dd`, version `2cf770d6-2cdc-4d19-91ff-b38dc73aba36`. `/admin` and `/` load; the GL APIs refuse signed-out requests (401); after deployment GL is enabled for 0 entities and there are 0 journal entries. The signed-in pages for 07, 08 and 09 have **not** been checked on staging: no administrator was signed in.

## Signed-in check of pages 07–09 on staging, 11 December 2026

Read-only, as the staging administrator, at 957 px wide. Nothing was saved.

| Page | Result |
|---|---|
| Sales Reports | ₹27 net, 2 counter sales, 3 units, 1 store: matches the direct database read. Date, medicine, daily/weekly/monthly and CSV export agree; no errors or overflow |
| Expenses | empty as expected (no expense records); all three views load; Export disabled with nothing to export; Add Expense shows the five fields and was closed without saving; old menu item gone |
| Balance Sheet | notice and five statuses shown, no figures. Found the message squeezed into a narrow column at this width; fixed in `e7cd698`, redeployed (version `1fa0ff38-b0b9-482d-9519-0dee2ff89e21`) and rechecked |

This replaces the earlier "not yet checked" notes for these pages.

# Page 10 Home Delivery Report, 11 December 2026

| Suite | Result |
|---|---|
| Unit and source tests | 594 passed, 0 failed, 1 skipped |
| PostgreSQL, all 37 files | 283 passed, 0 failed |
| Home delivery on PostgreSQL (`PG_ADMIN_DELIVERY_TEST=1`) | 12 checks passed: access, status groups (including cancelled and unknown), all filters and search, Indian days, pagination, trend reconciliation, delivery vs payment status and cash records, location and customer privacy, status history, nothing changed by viewing, export of all 130 rows, empty and too-long ranges |
| API integration on D1 against the production build | passed |
| TypeScript, production build | passed |
| Lint | 0 errors (31 existing warnings) |

Headless Chrome with sample data: page and details dialog at 1672, 1440, 1280, 1024, 768, 390 and 360 px had no overflow. Combined filters, exact-step filter, pagination, export, Reset, details and history, empty, error, export-failure and history-failure states, and the Assign riders entry worked; no script errors.

## Staging (Page 10), signed in, 11 December 2026

Final version `4fd44eca-a7f2-448e-b0e8-b725f73bc1df` (commit `bcbd18f`). Signed out, the report, export and order history are refused (401).

Signed in, read-only: 12 deliveries = 3 delivered, 3 in transit, 4 pending, 2 cancelled, matching a direct database read. Online/UPI (10) and COD (2) add up. Ring and trend agree with the cards; the CSV for "Delivered" held the same 3 orders; order details opened (these demo orders have no recorded history or rider); Reset works; no overflow at 957 px.

Found on staging and fixed there: orders recorded as `upi` were labelled "Online" and missed by the paid-ahead filter; times stored without a zone showed in the wrong day after midnight India time. Unit tests after the fixes: 595 passed, 1 skipped; delivery PostgreSQL test and D1 integration passed. The full PostgreSQL run (283) was made before these two fixes.
