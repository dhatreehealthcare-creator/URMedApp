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
| I2 | The expense and delivery-assignment forms read the form after saving, which raises an error after a successful save. |
| I3 | Pages other than the dashboard still have their earlier design. |
