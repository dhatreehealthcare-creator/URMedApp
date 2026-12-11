# Admin workflow validation: Page 01 Dashboard

API: `GET /api/admin/dashboard?range=7d|30d|month&date=YYYY-MM-DD` (administrators only, not cached). No schema change. `gl_enabled` stays 0.

## Definitions

"Today" is the Indian calendar day. The date selector moves the day-based figures; totals are always current.

| Figure | Definition | Same code as |
|---|---|---|
| Total Registrations | all accounts, every role | Registrations |
| + today | accounts created that day | |
| Registered Stores | all pharmacies | Registered Stores |
| + in 7 days | pharmacies created in the 7 days ending that day | |
| Total Stock Units | physical quantity of active batches | Stock Reports |
| available to sell | unreserved, unexpired, not quarantined | Stock Reports |
| Today's Sales | completed sales less completed returns, online and counter | Sales Reports (net) |
| % vs yesterday | change from the day before; hidden if that day had no sales | |
| Home Delivery Orders | pharmacy and Medby deliveries created in the 30 days ending that day | Home Delivery report |
| Sales trend | the Sales figure, per day | Sales Reports |
| New Vendor Registrations | submitted, not suspended, not rejected, not yet both approved and verified | |
| New Product Approvals | products with status "pending" | Product Categories |
| Prescription Reviews | prescriptions with status "uploaded", all pharmacies | |
| Low Stock Alerts | medicines with at least one batch at or below its reorder level | Stock Reports, "low" |
| Recent Registrations | latest 5 accounts; location is only the town from the address | |
| Recent Orders | latest 5 online orders (counter sales are not orders) | |

## Tables read

`account_profiles`, `vendors`, `vendor_public_locations`, `customer_addresses`, `pharmacy_inventory`, `products`, `orders`, `order_items`, `offline_sales`, `offline_sale_items`, `offline_sale_events`, `sales_returns`, `sales_return_items`, `tax_invoices`, `delivery_assignments`, `prescriptions`.

## Controls

| Control | Result |
|---|---|
| KPI cards | open Registrations, Registered Stores, Stock Reports, Sales Reports, Home Delivery |
| 7 Days / 30 Days / This Month, date | reload the figures |
| Pending: vendors / products / low stock | Vendor approvals / Product Categories / Stock Reports filtered to low |
| View All / Delivery orders | Registrations / Home Delivery |
| Search (Ctrl+K) | Registrations, Stores, Products or Delivery orders, filtered by the term |
| Bell | pending vendors, products and low stock |
| Profile menu | Back to marketplace, Log out |

# Page 02 Registrations

APIs: `GET /api/admin/registrations` (extended with `state`, `location`, `tabs`, `summary`), new read-only `GET /api/admin/registrations/[id]`, and the unchanged `POST /api/admin/vendor-compliance` for decisions. All administrators only. No schema change.

## Status of a registration (first rule that applies)

| Status | Rule |
|---|---|
| Suspended | pharmacy suspended, or account suspended |
| Inactive | account not active |
| Rejected | pharmacy: approval or compliance rejected |
| Approved | pharmacy: approval approved and compliance verified |
| Pending | pharmacy: registration submitted |
| Incomplete | pharmacy: registration not submitted |
| Unverified | customer: email or phone not verified |
| Active | everyone else |

## Counting

- One registration is one account. Delivery and administrator accounts are included in "All".
- Tab counts are all accounts of that type, ignoring filters.
- Summary cards follow the tab, search, location and date filters, but not the status filter.
- Approved, Pending and Rejected count pharmacy accounts only; customers have no approval step. So the three do not add up to the total.
- Registration dates are Indian calendar dates.
- Location is the town at the end of the pharmacy address, or of the customer's default address. The filter matches anywhere in that address.

## Actions

| Action | Who | Rule (unchanged) |
|---|---|---|
| View details | any registration | read-only; no bank data |
| Verify licence or pharmacist | pending records | approval happens only when a current licence and a pharmacist are both verified |
| Reject | pending records | needs a reason of 5 characters or more |
| Show in Registered Stores | pharmacies | navigation |

A reviewed record cannot be reviewed again (409). Every decision writes an audit event, shown under Review history.

## Not available anywhere in the application

Creating a registration, suspending or reactivating an account, and bulk actions.

# Page 03 Product Categories

## Which data

The app has two lists. The owner chose (11 December 2026) that this page manages **`dosage_forms`** — Tablet, Capsule, Injection, Ointment, Cream, Aerosol, Transdermal Patch, Syrup — which pharmacies pick as "Product Category". The separate `categories` table (an internal grouping) is unchanged and keeps its API; its old screen could not be opened from anywhere and was removed.

API: `/api/admin/product-categories` — GET (search, status, page), POST (add), PATCH (rename, activate, deactivate). Administrators only. No delete. No schema change.

## Rules

| Rule | Behaviour |
|---|---|
| Name | required, spaces tidied, at most 60 characters, needs a letter or number |
| Duplicate | refused whatever the capitals or spacing, including two requests at once |
| New category | starts active |
| Rename | same ID, code and products |
| Deactivate | asks for confirmation and shows how many products use it |
| While inactive | not offered to pharmacies for new or edited products; its products stay in the catalogue but get no alternative-medicine suggestions, and editing one requires choosing an active category |
| Activate | immediate |
| Audit | every add and change recorded with who, before and after |

# Page 04 Registered Stores

API: `GET /api/admin/stores/map` (the existing endpoint, extended with `state`, `city`, `page`, `pageSize`, `summary`, `cities`, `points`). Administrators only, not cached. Details reuse the Page 02 registration panel. No schema change.

## Definitions

| Item | Rule |
|---|---|
| Total Stores | every pharmacy record |
| Active | the rule customers are served by (`lib/operational-vendor.ts`): registration submitted, approved, compliance verified, not suspended, current verified drug licence and pharmacist |
| Inactive | every other store; the row says why: Suspended, Rejected, Registration not submitted, Awaiting review, or Licence or pharmacist not current |
| Cities / Locations | distinct towns, taken from the end of each registered address |
| Cards | whole directory; filters do not change them |
| Search | store or owner name, registered or public address, phone, email |
| Map point | the published public point if there is one, otherwise the private registered point; the popup says which |
| No location | blank or 0,0 coordinates: the store stays in the list, marked "Map location unavailable" |

A store can count as "Approved" on Registrations and be Inactive here if its licence or pharmacist has expired.

## Privacy

Private coordinates and addresses are returned only by the administrator endpoint. The public catalogue does not include them.

The map shows OpenStreetMap street tiles (owner decision, 11 December 2026). The tile provider receives tile numbers and the site address, so it can tell which area an administrator is viewing; it receives no store names or records. No tiles load until a map is on screen.

# Page 05 Store Ledgers

New read-only APIs, administrators only: `GET /api/admin/store-ledgers` and `GET /api/admin/store-ledgers/[id]` (id 0 = entries with no store). Nothing is posted, changed or migrated; `gl_enabled` stays 0.

## What the ledger holds

`ledger_entries`: store, account code, date, description, debit, credit, source type and source id. Posted automatically by counter sales, online orders and payments, refunds and returns, purchases, supplier payments and returns, stock adjustments, credit collections, settlements and administrator expenses. Each transaction writes matching debit and credit lines.

## Shown, and how it is calculated

| Item | Calculation |
|---|---|
| Total Stores | all pharmacies; "with ledger entries" counts those with at least one line in the period |
| Ledger Entries, Total Debits, Total Credits | sums of the lines in the chosen period, all stores and platform entries |
| Per store: entries, debits, credits, last entry | the same, for that store |
| Balances by account | debits less credits per account code for the period; Dr or Cr says which is larger |
| Running total | shown only for one account: that account added up from its first recorded line, including lines before the period |

## Not shown, because the data cannot support it

- Billed, received and outstanding per store: no such measure exists; customer credit is tracked per customer, not as a store balance.
- Store codes.
- A single running balance across accounts: debits and credits cancel out.

## Not built (would need accounting approval)

Chart of accounts and account names, opening balances, period closing, reconciliation, trial balance, profit and loss, balance sheet, ledger export, manual journal entries.

# Page 06 Stock Reports

API: the existing `GET /api/admin/reports/stock`, extended (`manufacturer`, stock states `in`, `near`, `out`, `details=1`, `cards`). Administrators only. Read-only; no schema change.

## Definitions (live inventory, active batches)

| Item | Rule |
|---|---|
| Available quantity | quantity less reserved, for batches not quarantined, cold-chain safe and not expired |
| Total Units in Stock | physical quantity (the dashboard figure); the card also says how many are available |
| Total Medicines | different products with stock records, not batches |
| Low stock | a batch with 0 < quantity − reserved ≤ its reorder level, as on the pharmacy Inventory screen. A medicine is low if any of its batches is |
| Near expiry | a batch with stock expiring from today to three months ahead, as on pharmacy Stock Alerts |
| Expired | stock in batches past their date. The database deactivates a batch entered already expired, so this is stock that expired while held |
| Out of stock | nothing available |
| In stock | something available and no low batch |

Each condition is counted separately, so one medicine can be both low and near expiry; both badges show.

## Manufacturer view

A status filter first picks medicines; manufacturer figures are added up from exactly those medicines' batches. Totals therefore equal the medicine view for the same filters. Each batch is counted once.

## Filters

Store, manufacturer, search (medicine, manufacturer or store name) and status combine and carry across both views. The cards ignore the status filter.

## Export

CSV of the current view with the current filters, **all** matching rows. Above 10,000 rows it refuses and asks for narrower filters. Columns are unchanged from before; batch-level lines are not exported.

# Page 07 Sales Reports

API: the existing `GET /api/admin/reports/sales`, extended (`combine=1`, `details=1`, `interval=day|week|month`). Administrators only. Read-only; no schema change. The calculation is unchanged and is the same one the dashboard and the pharmacy Sales Reports use.

## What counts

| Item | Rule |
|---|---|
| Online sale | order status completed, with a tax invoice; dated by the invoice |
| Counter sale | counter sale with a completed event and a tax invoice; dated by that event |
| Excluded | cancelled, pending or uninvoiced orders; unfinished counter sales |
| Returns | completed post-delivery returns of those sales, subtracted on the return date. Pending returns and pre-delivery cancellations are not subtracted |
| Refunds | counted only through a completed return; a payment refund alone does not change sales |
| Payment status | not a filter: a completed, invoiced sale counts, including credit sales |
| Amount | item line totals after discount, including GST; delivery fees excluded |
| Gross / Net | gross is before returns; net is gross less returns |
| Duplicates | the database allows one invoice per sale and one completed event per counter sale |
| Day | Indian Standard Time |

## Cards

Net Sales; Sales Transactions (online orders + counter sales; a return is not a sale); Units Sold (returned units shown separately); Stores with at least one sale in the period.

## Views and chart

Date-wise lists days that had a sale or a return, so a day can be negative. Medicine-wise lists the same lines by product. The chart adds the same figures per day, Monday–Sunday week or calendar month, including empty ones, and its total equals the table's. With a medicine search, every figure covers only the matching lines.

## Export

CSV of the current view and filters, **all** rows, amounts in paise, channel column "all" (or the chosen channel). Above 10,000 rows it refuses and asks for narrower filters. Date ranges are limited to 366 days.

# Page 08 Expenses

APIs reused: `GET /api/admin/reports/expenses` (extended with `details=1`, `interval=day|week|month`, reference search) and `POST /api/admin/operations` with `action: "expense"` (unchanged). Administrators only. No schema change.

## Reports

| View | Rows |
|---|---|
| Date-wise | one per expense, newest first: purpose, head, amount, date, payment mode; reference and store when present |
| Head-wise | one per head as typed: count, share, amount |
| Store-wise | one per store, plus "Platform / unallocated" |

All three use the same filtered records, so their totals are equal. Heads are free text: "Utilities" and "utilities" are listed separately, while the head filter (as before) ignores capitals and shows both.

## Figures

| Figure | Definition |
|---|---|
| Total Expenses | sum of amounts matching all filters, including the dates |
| This Month / Last Month | whole calendar month in Indian time, with the head, payment and search filters but not the selected dates. This Month includes any expense dated later in the month |
| Expense Heads | heads with at least one matching expense |
| Trend | the same amounts per day, Monday–Sunday week or month |

Amounts are the expense amount as entered, in paise. The date is the expense date entered on the form, not the time it was recorded.

## Posting (unchanged)

Fields: purpose, head, amount, date, payment mode (Bank transfer, UPI, Cash). One save writes one `expenses` row, two `ledger_entries` (debit EXPENSE; credit CASH_ON_HAND for cash, BANK_CLEARING for bank, card or UPI) and one `expense.created` audit event, together or not at all. While GL is active for the entity, posting is refused (CUT-OD-09). `gl_enabled` stays 0.

## Export

CSV of the current view and filters, **all** rows, amounts in paise, with a Reference column. Above 10,000 rows it refuses and asks for narrower filters. Date ranges are limited to 366 days.

# Page 09 Balance Sheet readiness

A static notice inside the admin workspace. It calls no API, reads no accounting data, shows no figures and offers no action. There was no earlier Balance Sheet page or placeholder to remove.

| Prerequisite | Shown as | Evidence |
|---|---|---|
| Chart of Accounts | Pending Approval | default accounts exist (`lib/chart-of-accounts.ts`); CA sign-off pending (CUT-OD-09) |
| Verified asset, liability and equity balances | Not Validated | opening schedules 1–14 not collected (Stage 2C.2F, phase 0D) |
| Trial Balance | Required | no report or endpoint exists (phase 4, not authorised) |
| Profit & Loss | Required | not built; deferred to Stage 2D (CUT-OD-12) |
| Opening balances and periods | Pending Approval | cutover date open (CUT-OD-01); no opening balances engine |

Staging database, read on 11 December 2026: GL enabled for 0 entities; 76 accounts; 0 journal entries, 0 opening balances, 0 accounting periods, 0 cutover settings.

The statuses are written into the page. They do not update themselves: change `app/admin-balance-sheet.tsx` when a prerequisite is completed.

**No accounting implementation or GL activation occurred:** no posting code, accounting API, migration, data or `gl_enabled` setting was changed.

# Page 10 Home Delivery Report

APIs reused: `GET /api/admin/reports/home-delivery` (extended with `details=1` and `group=`) and `GET /api/orders/[id]/tracking` (unchanged) for history. Read-only. No schema change.

## What is listed

Orders whose delivery method is pharmacy delivery or Medby rider, by the day they were placed (Indian time), up to 92 days and 5,000 orders at a time. Collect-in-store orders are not listed.

## Status groups

| Card | Delivery statuses |
|---|---|
| Delivered | delivered |
| In Transit | picked_up, out_for_delivery |
| Pending | awaiting_confirmation, pharmacist_review, confirmed, packed, ready_for_pickup, assigned |
| Cancelled (in the total and chart, no card) | delivery or order cancelled, whatever step it reached |
| Other | any unrecognised status; never counted as delivered or pending |

Total Deliveries = all of the above. There is no failed or returned delivery status in the system; a later goods return leaves the delivery "delivered". Pending includes online orders still awaiting payment.

## Chart and trend

The ring uses the same filtered orders as the table and cards. The trend counts delivered orders by the day they were **placed**, so its points add up to the Delivered card. No delivery-time target, SLA or performance percentage is shown: none has been approved.

## Payment and cash on delivery (SA-002, open)

Payment status is shown exactly as recorded and apart from delivery status. The delivery workflow still marks a COD order paid when it is delivered, so the page calls this "Marked paid" and says it is not proof of cash. The details show the cash collection record if one exists, otherwise "None". No payment, custody or remittance behaviour changed.

## Location privacy (SA-003, report part fixed)

The report used a store's private registered coordinates when it had no published location. It now uses only the published location; otherwise distance is "Not available". No coordinates, customer name, phone or address are in the report or export. The other part of SA-003 (permission-check order in two vendor routes) was not touched.

## Export

CSV of the current filters, **all** matching orders (previously only the 100 on one page). Above 5,000 it refuses and asks for narrower filters. Added "Status group"; removed "Elapsed minutes" and "SLA status", which depended on an unapproved target.
