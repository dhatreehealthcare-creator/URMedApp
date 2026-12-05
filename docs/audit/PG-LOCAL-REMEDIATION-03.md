# PG-LOCAL-REMEDIATION-03 — Admin sales report return calculation

**Run date:** 3 December 2026 (Asia/Kolkata)  
**Target:** Existing local application at `http://127.0.0.1:5175`, explicitly selected loopback PostgreSQL `pocdb`  
**Disposition:** Confirmed report defect fixed and locally verified. Prepare for PG-LOCAL-ACCEPTANCE-04; this report does **not** grant business acceptance.

## Root cause and complete calculation path

The admin Operational reports UI (`app/admin-operational-reports.tsx`) submits its selected date range, channel, grouping, vendor and search values to `GET /api/admin/reports/sales`. The route requires an admin profile and calls `loadAdminSalesReport` through `withDomainDb`; JSON and CSV use the same calculation. Dates come from the IST date controls and the report converts PostgreSQL `timestamptz` or D1 timestamps to the Asia/Kolkata business date before filtering. The UI itself did not calculate return amounts.

In `lib/admin-reporting.ts`, gross online activity came from completed orders with tax invoices, and offline activity came from completed POS events. The returns arm joined **every** completed `sales_returns` item regardless of `return_category`, invoice, or recognized sale. The payment cancellation/refund path creates a completed `sales_returns` row with `return_category='pre_delivery_cancel'` for a captured but undelivered order. Orders 4 and 7 were excluded from gross because they are cancelled and have no invoices, yet their two 11,200-paise return rows were subtracted from net sales. The report did not query `payment_refunds`; the misclassification arose from the return arm, not from an additional refund sum. The same SQL template served PostgreSQL and D1, so this was a shared business logic error.

The ordinary return path records `post_delivery_return` against an eligible completed online sale or completed offline POS sale. Offline POS issues its tax invoice in the sale transaction. The existing order lifecycle does not support cancelling a completed invoiced sale. A synthetic cancelled-after-invoice record is therefore treated as an inconsistent source state and excluded from both sale and return activity.

## Correction and files changed

The sales activity CTE now:

1. Counts online gross only for a completed order with its invoice, as before.
2. Counts offline gross only for a completed POS event with an invoice for that store and sale.
3. Counts returns only when the record is completed, categorized `post_delivery_return`, has an invoice matching its source type, source ID and vendor, and its source sale is completed. The invoice and source checks use `EXISTS` to avoid multiplying amounts through joins.
4. Continues to use item amounts for gross and returns, so `netSalesPaise = grossSalesPaise - returnedPaise`; taxable and GST nets use the same subtraction. Refund rows and payment reversals are not independently summed.

The PostgreSQL placeholders remain parameterized through the existing report adapter. The same eligibility predicates and grouping run in D1. IST conversion, selected date ranges, channel, vendor, medicine search, sorting, paging and CSV routing were not changed.

| File | Change |
| --- | --- |
| `lib/admin-reporting.ts` | Invoice-backed offline gross and qualified, invoice-backed sale returns in the shared report CTE. |
| `tests/admin-operational-reporting.test.mjs` | Existing D1 fixture now carries return category/source and the normal offline invoice. |
| `tests/pg/admin-reporting-pg.test.mjs` | Existing temporary PostgreSQL fixture mirrors those relationships. This file was already untracked in the preserved migration worktree. |
| `tests/admin-sales-report-returns.test.mjs` | New common D1/PostgreSQL scenario matrix, using in-memory SQLite and PostgreSQL temporary tables only. |
| `docs/audit/PG-LOCAL-REMEDIATION-03.md` | This evidence record. |

No schema, migration, payment, refund, order, GL, runtime selector, or UI code was changed. No shared business row was inserted, updated, deleted or backfilled for the fix.

## Before and after on the preserved December 3 records

The **before** figures are the observed admin API/UI result recorded in `PG-LOCAL-ACCEPTANCE-03.md`. The **after** figures were freshly checked through the running admin API, refreshed admin UI, and read-only PostgreSQL report calculation with `dateFrom=2026-12-03&dateTo=2026-12-03`.

| Metric | Before | After |
| --- | ---: | ---: |
| Sale transactions / sold units | 3 / 3 | 3 / 3 |
| Gross item sales | ₹336 | ₹336 |
| Return transactions / returned units | 4 / 4 | 2 / 2 |
| Returns | ₹448 | ₹224 |
| Net item sales | **−₹112** | **₹112** |
| Gross taxable / GST collected | ₹300 / ₹36 | ₹300 / ₹36 |
| Returned taxable / GST reversed | ₹400 / ₹48, inferred from four equal rows | ₹200 / ₹24 |
| Net taxable / net GST | −₹100 / −₹12, inferred | ₹100 / ₹12 |

The fresh API response had HTTP 200, `transactions=3`, `returnTransactions=2`, `soldQuantity=3`, `returnedQuantity=2`, `grossSalesPaise=33600`, `returnedPaise=22400`, `netSalesPaise=11200`, `netTaxableSalesPaise=10000`, and `netGstPaise=1200`. Its offline row was ₹112 gross, ₹112 returns, ₹0 net; its online row was ₹224 gross, ₹112 returns, ₹112 net. CSV returned HTTP 200 with a header and those two rows. The refreshed admin Sales screen showed 3 transactions, 2 return transactions, 3 sold units, 2 returned units, ₹336 gross, online ₹112 net and offline ₹0 net. An anonymous request returned 401; a local test customer request returned 403. Temporary test sessions were revoked after API verification.

### PostgreSQL source evidence

Read-only SQL on the preserved shared database showed:

| Return ID | Source | Category | Status | Item amount | Invoice | Source state | Report treatment |
| ---: | --- | --- | --- | ---: | --- | --- | --- |
| 1 | online order 1 | `post_delivery_return` | completed | ₹112 | invoice 1 | completed | Included |
| 2 | offline sale 1 | `post_delivery_return` | completed | ₹112 | invoice 2 | completed event | Included |
| 3 | online order 4 | `pre_delivery_cancel` | completed | ₹112 | none | cancelled | Excluded |
| 4 | online order 7 | `pre_delivery_cancel` | completed | ₹112 | none | cancelled | Excluded |

`payment_refunds` for orders 4 and 7 each has a processed 11,200-paise refund linked to return 3 or 4. Neither refund is a sale return for report purposes. Invoice 1 belongs to online order 1 and totals 15,100 paise including its delivery fee, while its merchandise lines total 11,200 paise; the report intentionally uses item amounts. Invoice 2 belongs to offline sale 1 and totals 11,200 paise; invoice 3 belongs to completed online order 6 and totals 11,200 paise. These three invoiced sales supply the 33,600-paise gross merchandise amount. No invoice for orders 4 or 7 appeared.

**Reproduce:** As a local test admin, open Admin → Operational reports → Sales, set both date fields to `2026-12-03`, select all channels, and Refresh; or request `GET /api/admin/reports/sales?dateFrom=2026-12-03&dateTo=2026-12-03`. Compare the response with the four return rows and invoices above. The previous implementation gives four returns and −11,200-paise net; the corrected implementation gives two returns and +11,200-paise net. No further payment action is needed to reproduce from the preserved data.

## Regression and integrity verification

- Focused non-destructive suites: **45/45 passing** across the new D1/PostgreSQL matrix, existing admin report suites, IST date tests, sales-return tests, and payment lifecycle tests.
- The new matrix runs **13 named cases in each engine**: exact December 3 reproduction; single and multiple pre-delivery cancellations without invoices; completed invoiced sale; partial and full valid returns; refund without a qualifying return; multiple returns without duplicate aggregation; return without source invoice; offline completion without invoice; unsupported cancelled-after-invoice state; the second before IST midnight; and explicit cross-day date range with channel/group/vendor filters. Expected summaries match in both engines. PostgreSQL tests use connection-local temporary tables within a transaction; shared public tables are not reset or modified.
- `tsc --noEmit`: passed. Targeted ESLint on the report and touched tests: passed. Verified production build: passed; artifact validator confirmed Worker handlers, D1 migrations, R2 binding, client assets and scheduled jobs. `git diff --check`: no whitespace errors.
- Live API and direct report calculation both returned the same 33,600/22,400/11,200-paise gross/returns/net result. The read-only source query confirmed both qualifying invoices and both uninvoiced cancellations. Authentication negatives remained 401/403.
- `.dev.vars` explicitly selected loopback PostgreSQL for local verification. `db/runtime.ts` still selects D1 when `URMED_USE_POSTGRES` is not enabled. Both backends ran the same calculation-level expectations; no observed API result came from an unintended D1 fallback.

## Limits and preserved state

This is local synthetic business data with mocked or absent external payment, identity, email/SMS, object storage and Cloudflare services. No live integration result, real transaction or real communication is claimed. The current model has no supported cancellation after completed invoicing; the test covers an inconsistent synthetic state, not an approved cancellation workflow. The report recognizes sales on invoice/POS completion dates and returns on return-record dates; a narrow period containing a later valid return but not its original sale can therefore have a negative net under the existing reporting definition. No new financial definition or historic-data repair was introduced. D1 environments need the existing migration that supplies `sales_returns.return_category` before using this report version.

The branch remains `main` with extensive pre-existing modified and untracked migration work; all of it was preserved. This task made only the file changes listed above. No reset, clean, commit, push, deployment, shared-database reset, cloud provisioning, production migration, opening balance or GL posting occurred. Final read-only guard: `accounting_cutover_configs=0` rows, so **`gl_enabled=0` and T0 remains unset**; `journal_entries=0`.

**Next action:** Run PG-LOCAL-ACCEPTANCE-04 against the preserved local environment to reassess business workflows. Do not infer overall acceptance from this focused report fix.
