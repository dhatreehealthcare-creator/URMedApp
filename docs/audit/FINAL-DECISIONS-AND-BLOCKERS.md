# Final decisions and blockers — 11 December 2026

## Blocks going live (high)

| ID | Item | Needed from the owner |
|---|---|---|
| H-1 | Real sign-up has never been tried: SMS OTP, verification email, automatic sign-in, password reset and change (11 requirements) | one real sign-up per portal with a phone and inbox |
| H-2 | Online payment is not configured | Razorpay test keys, then a test payment, refund and webhook |
| H-3 | No way to add a delivery rider in the application | decide how riders are onboarded (a new screen is new work) |
| H-4 | Production runs on PostgreSQL in plan, but only D1 staging has been deployed | the planned migration and a PostgreSQL staging run |
| H-5 | No scheduled jobs on staging: pill reminders, expiry alerts and unpaid-order expiry never run | schedules on the deployed worker |

## Business decisions (current behaviour kept)

| ID | Question |
|---|---|
| Q-1 | "Ledger creation for individual stores": is automatic ledger plus viewing enough, or must an administrator create ledgers by hand? |
| Q-2 | Balance Sheet: accounting start date, accountant approval of accounts, opening balances (see `ADMIN-DECISIONS-AND-BLOCKERS.md` B2–B5) |
| Q-3 | Should the D1 path require cash confirmation like PostgreSQL does? (changes payment behaviour) |
| Q-4 | Keep two customer sign-in screens? (customer C1) |
| Q-5 | Remove the hidden old vendor analytics? (vendor D4) |
| Q-6 | Delivery-time target; failed-delivery outcome |
| Q-7 | How is a wrong expense corrected? (admin D23) |

## Smaller open items

| ID | Severity | Item |
|---|---|---|
| M-1 | Medium | No virus scanning of uploads |
| M-2 | Medium | The server records an administrator expense twice if the same request is sent twice (the form blocks repeat clicks) |
| L-1 | Low | Public stock feed shows reserved quantity and reorder level |
| L-2 | Low | The printed tax invoice shows its issue time in UTC; changing a tax document needs approval |
| L-3 | Low | The sign-in page briefly shows an "integration setup" notice while loading |
| L-4 | Low | Staging sample data has a prescription order without a prescription flag and prescriptions without files |
