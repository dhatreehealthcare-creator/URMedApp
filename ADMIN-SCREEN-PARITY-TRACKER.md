# Admin screen parity tracker

| Page | Screen | Status |
|---|---|---|
| 01 | Admin Dashboard | Implemented 11 December 2026; approved |
| 02 | Registrations | Implemented 11 December 2026; approved |
| 03 | Product Categories | Implemented 11 December 2026; approved |
| 04 | Registered Stores | Implemented 11 December 2026; approved |
| 05 | Store Ledgers | Implemented 11 December 2026; approved |
| 06 | Stock Reports | Implemented 11 December 2026; approved |
| 07 | Sales Reports | Implemented 11 December 2026; approved |
| 08 | Expenses | Implemented 11 December 2026; approved |
| 09 | Balance Sheet (readiness notice) | Implemented 11 December 2026; approved. The Balance Sheet itself does not exist |
| 10 | Home Delivery Report | Implemented 11 December 2026; awaiting owner review |
| Others | Vendor approvals, Product Master, COD custody, Razorpay settlements, rider assignment, Settings | No approved design. They keep their earlier look inside the new frame. |

## Page 01 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Sidebar | Matches | No "Balance Sheet" or "Users & Access": the app has no such pages (D1, D2) |
| Logo | Existing Medby logo | The mockup draws a different mark |
| Typography | Plus Jakarta Sans, as in the customer portal | The brief names Inter (D6) |
| Header search, bell, profile | Matches | Search asks where to look; the bell lists pending work |
| Date selector | Matches, and works | |
| Five KPI cards | Matches | Stock card shows "available to sell" because no stock history exists to compare with yesterday |
| Sales trend with 7 Days / 30 Days / This Month | Matches | |
| Pending Actions | Matches | Prescription Reviews is a count only (D3) |
| Recent Registrations | Matches | |
| Recent Orders | Matches | The link reads "Delivery orders" (D4) |

## Where each earlier admin function now lives

| Function | Sidebar |
|---|---|
| Registration directory | Registrations → All, Vendor, Customer Registrations |
| Licence and pharmacist review | the details panel on Registrations, and Registrations → Vendor approvals |
| Bank account review | Registrations → Vendor approvals |
| Product categories (Tablet, Capsule, …) | Product Categories |
| Product master and approvals | Product Master |
| Store location map | Registered Stores |
| Store ledgers | Store Ledgers → Store Ledgers |
| Expense entry | Store Ledgers → Expense entry |
| COD custody, Razorpay settlements | Store Ledgers |
| Stock report | Stock Reports |
| Sales report | Sales Reports |
| Expense report and expense entry | Expenses (Add Expense replaces Store Ledgers → Expense entry) |
| Delivery dispatch, delivery report | Home Delivery |
| Compliance readiness, reminders, email outbox | Settings → System & email |
| Database status, recovered-data archive | Settings → Database & archive |

## Page 02 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title, description | Matches | |
| "Add Registration" button | Left out | administrators cannot create accounts (D7) |
| All / Vendors / Customers tabs | Matches, live counts | |
| Four summary cards | Matches | Approved, Pending and Rejected are labelled "Pharmacies"; the Customers view shows Active, Unverified, Suspended or Inactive (D8) |
| Search, Type, Status, Location, date, Reset | Matches | Location is typed, not a list (D9); the date range is two fields |
| Table | Matches | No selection checkboxes: there are no bulk actions (D10) |
| View and more actions | Matches | The "more" menu appears for pharmacies only |
| Pagination | Matches | 25 per page, the existing page size (the mockup shows 5) |
| Sidebar | Expanded with three views | "Vendor approvals" stays as a fourth entry for bank review |

## Page 03 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title, description, Add Category | Matches | |
| Search, status filter, Reset | Matches | |
| Table: name, status, edit and on/off | Matches | Names are the stored ones ("Aerosol", "Transdermal Patch") |
| Pagination | Matches | 25 per page |
| Sidebar | Matches, plus "Product Master" | the product approval queue that used to sit under this entry needed its own (D12) |

## Page 04 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title, description | Matches | |
| "Add Store" button | Left out | administrators cannot create stores (D13) |
| Four summary cards | Matches, live counts | |
| List View / Map View | Matches | |
| Search, Status, City, Reset | Matches | plus "More" holding the earlier approval, home-delivery and map-point filters |
| Store table | Matches | an inactive store shows why |
| Map | Matches: OpenStreetMap streets, markers, zoom, popup | |
| Pagination | Matches | 25 per page |

## Page 05 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title | Matches | description reads "ledger transactions and account information" |
| Four summary cards | Layout matches | Total Stores, Ledger Entries, Total Debits, Total Credits instead of Billed, Received, Outstanding (D16) |
| Search, Store, period, Reset | Matches | the period is two date fields; no search by store code |
| Store table | Layout matches | no Store Code (none exists); Entries, Debits, Credits, Last entry |
| Selected store panel | Matches | balances by account, then recent transactions |
| View Full Ledger | Matches | account filter, period, pages; running total when one account is chosen |
| Sidebar | Matches, with sub-entries | Expense entry, COD custody, Razorpay settlements |

## Page 06 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title, Medicine-wise / Manufacturer-wise | Matches | |
| Four summary cards | Matches, live figures | |
| Store, search, Manufacturer, Stock Status, Reset, Export | Matches | no "As of Date": there is no stock history (D19) |
| Medicine table | Matches | one row per medicine; several batches open underneath |
| Manufacturer table | Not drawn in the mockup | medicines, stores, available and total units, low / near expiry / out of stock |
| Distribution chart | Matches | share of available units: top four and "Others" |
| Pagination | Matches | 25 per page |

## Page 07 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title, Date-wise / Medicine-wise | Matches | |
| Four cards | Matches | "Net Sales" (not "Total Sales") and "Sales Transactions" (not "Total Orders", since counter sales are not orders) |
| Date range, Store, search, Reset, Export | Matches | the range is two date fields; plus a Channel filter (online / counter) |
| Sales trend, Daily / Weekly / Monthly | Matches | |
| Date-wise table | Matches | adds a Returns column; 10 rows per page |
| Medicine-wise table | Not drawn in the mockup | manufacturer, sales, units, gross, returns, net |

## Page 08 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title, Add Expense | Matches | |
| Four cards | Matches | Total Expenses follows the filters; This/Last Month are calendar months |
| Date range, Head, Payment Mode, search, Reset, Export | Matches | the range is two date fields |
| Expense table | Matches | **no Status column**: expenses have no status, so "Paid" is not shown. Reference and store appear under the purpose when present |
| Views | Added | Date-wise, Head-wise (required) and Store-wise (kept from the earlier report) |
| Expense Trend, Expenses by Head | Matches | the ring covers the selected dates (not only this month); four largest heads, the rest counted as "N other heads" |
| Balance Sheet, Users & Access in the sidebar | Not built | no approved design |

## Page 09 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title, unavailable notice, illustration | Matches | |
| Five prerequisite cards | Matches | statuses follow the records (Pending Approval, Not Validated, Required) instead of "Required" on all; each card adds where it stands today; a "status as of" date |
| Sidebar | Balance Sheet added after Home Delivery | Users & Access not built (no approved design) |

## Page 10 against the approved mockup

| Area | Status | Difference from the mockup |
|---|---|---|
| Breadcrumb, title, four cards | Matches | each card says what it counts; Total includes cancelled |
| Filters, Reset, Export | Matches | two date fields; search is order ID, store or rider (not customer) |
| Orders table | Matches | payment shows mode and recorded status; modes are Online and COD only (UPI/Card are not recorded) |
| View details | Matches | dialog with order, delivery, payment, cash record and status history |
| Status overview, performance trend | Matches | trend counts delivered orders by order date |
| Sidebar | Home Delivery has Delivery Report and Assign riders | the rider assignment tool moved to its own entry, unchanged |
