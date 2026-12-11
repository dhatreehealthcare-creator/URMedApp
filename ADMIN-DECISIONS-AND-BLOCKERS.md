# Admin portal: decisions and open issues

## Decisions for the owner (current behaviour kept until decided)

| # | Question | Current behaviour |
|---|---|---|
| D1 | The mockup shows "Balance Sheet". | Left out: there is no balance sheet, and accounting (`gl_enabled`) is off |
| D2 | The mockup shows "Users & Access". | Left out: no page manages users or permissions yet |
| D3 | Should administrators review prescriptions? | No. Pharmacists do; the dashboard shows the count only |
| D4 | Is an "all orders" page needed? | None exists, so the Recent Orders link opens delivery orders |
| D5 | Should Total Registrations include administrator accounts? | Yes, matching the Registrations page |
| D6 | The brief names Inter; the customer portal uses Plus Jakarta Sans. | Plus Jakarta Sans, so the two portals match |

## Open issues outside Page 01

| # | Issue |
|---|---|
| I1 | The Registrations page filters dates by UTC; the dashboard counts by Indian date. Registrations between midnight and 5:30 am fall on different days. |
| I2 | Fixed on 11 December 2026: the expense and delivery-assignment forms raised an error after a successful save. |
| I3 | Pages other than the dashboard still have their earlier design. |

## Page 02 decisions (current behaviour kept until decided)

| # | Question | Current behaviour |
|---|---|---|
| D7 | Should administrators be able to add a registration? | No such function exists, so there is no button |
| D8 | Is it right that Approved / Pending / Rejected apply to pharmacies only? | Yes: customers are never approved or rejected |
| D9 | Should Location be a dropdown? | Typed: accounts have only a free-text address, no city field. A dropdown needs a schema change |
| D10 | Are bulk actions wanted? | None exist, so there are no checkboxes |

## Page 02 notes

- I1 is fixed: the registration date filter now uses Indian dates.
- Not changed: a licence can be verified or rejected before the pharmacy has submitted its registration.

## Page 03

| # | Item | State |
|---|---|---|
| D11 | Which list is "Product Categories"? | Decided by the owner: the Tablet/Capsule list |
| D12 | Where do product approvals go? | New sidebar entry "Product Master"; the dashboard and search link there |
| N1 | The internal `categories` grouping has no screen (staging holds one test entry) | Left as it is |

## Page 04

| # | Question | Current behaviour |
|---|---|---|
| D13 | Should administrators be able to add a store? | No such function exists, so there is no button |
| D14 | Should the map show streets, as in the mockup? | Decided by the owner: yes, OpenStreetMap. The provider can tell which area is being viewed. Its free tile service is meant for light use; a paid tile provider may be needed if admin traffic grows |
| D15 | Stores have no city or state field. | The city comes from the free-text address; the state shown in the mockup is not available |

## Page 05

| # | Question | Current behaviour |
|---|---|---|
| D16 | The mockup shows Billed, Received and Outstanding. Should the system track them per store? | Not shown. Defining what a store is billed and owes needs an accounting decision and likely new records |
| D17 | Is full store accounting wanted (chart of accounts, opening balances, reconciliation, balance sheet)? | Not built. Confirm the policy with an accountant first (roadmap P6-04) |
| D18 | Should stores have a store code? | None exists; adding one needs a schema change |

## Page 06

| # | Question | Current behaviour |
|---|---|---|
| D19 | Is a stock position "as of" a past date needed? | Not offered: only current stock is stored. It would need stock to be rebuilt from the stock ledger |
| D20 | Should low stock be judged per medicine (total across batches) rather than per batch? | Per batch, as the pharmacy screens do |
| N2 | The dashboard "Low Stock Alerts" count no longer includes empty batches, so it can be lower than before | Intended: it now matches pharmacy screens; empty stock shows as Out of Stock |

## Page 07

| # | Question | Current behaviour |
|---|---|---|
| D21 | Should delivery fees count as sales? | No, in both the admin and pharmacy reports |
| D22 | Should a payment refund without a goods return reduce sales? | No; only completed returns do |

## Page 08

| # | Question | Current behaviour |
|---|---|---|
| D23 | How is a wrong expense corrected? Edit and reversal need accounting rules. | Not possible. Nothing is edited or deleted; the form says so |
| D24 | Should bills or receipts be attached to expenses? | No attachments |
| D25 | Should expense heads be a fixed list? | Free text, with earlier heads suggested; spellings are not merged |
| B1 | GL posting of expenses waits for CA-approved account mappings and accrual/ITC rules (CUT-OD-09). | Legacy ledger posting; refused if GL is switched on |
| N3 | The server does not de-duplicate expense requests: the same request sent twice records two expenses. | The form sends one at a time; a server-side key would need an approved change |

## Page 09: what blocks the Balance Sheet

| # | Blocker | Who |
|---|---|---|
| B2 | Exact accounting start date (CUT-OD-01). | Owner with CA |
| B3 | CA sign-off on the Chart of Accounts, including missing fixed-asset, deposit and loan accounts (CUT-OD-09), and the GST opening method (CUT-OD-05). | CA |
| B4 | Opening balance schedules: bank, cash, stock, dues, tax, assets, capital (Stage 2C.2F phase 0D). | Owner and CA |
| B5 | Opening balances, Trial Balance and Balance Sheet are not built or authorised (A-BAL-01, P6-08). | Owner to authorise |

The audit findings TF-020 and TF-022 to TF-025 were repaired in Stage 2B; the ledger foundation for TF-021 exists but is switched off. Repairs do not make earlier records a verified opening position.

| # | Question | Current behaviour |
|---|---|---|
| D26 | The mockup lists Profit & Loss as a prerequisite, while the cutover plan (CUT-OD-12) delivers the Balance Sheet first and Profit & Loss later. Which is right? | The page follows the mockup; the records are unchanged |

## Page 10

| # | Question or blocker | Current behaviour |
|---|---|---|
| B6 | COD cash collection is not proven on delivery (SA-002). Needs an approved cash workflow. | Shown as "Marked paid", with a warning; unchanged |
| D27 | Should there be a delivery-time target (SLA)? | None shown. The earlier SLA, distance, fee, method and rider filters are not on the new page; the API still accepts them |
| D28 | Should the trend count by delivery date instead of order date? | By order date, so it matches the Delivered card |
| N4 | Distance needs the pharmacy to publish its location. | "Not available" until then |
