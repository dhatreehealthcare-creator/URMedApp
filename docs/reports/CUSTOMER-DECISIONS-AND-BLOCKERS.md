# Customer module: decisions and blockers

## Decisions (current behaviour kept until decided)

| # | Question | Current behaviour |
|---|---|---|
| C1 | Keep two sign-in screens? | `/customer` (register, sign in, phone OTP) and `/customer/login` |
| C2 | The document asks for the OTP on the registration form. | Asked after email verification, as for vendors (owner decision D1 there); ordering is locked until it is done |
| C3 | Decided 11 December 2026: remove the "Admin Login" link from the public footer | Removed. Administrators open `/admin` directly. |

## Blockers

| # | Item | Needed |
|---|---|---|
| B1 | Real verification email, SMS OTP and password reset not tested | one real sign-up |
| B2 | Staging runs no scheduled jobs, so pill reminders are never sent there (unpaid-order expiry also does not run) | schedules on the deployed worker |
| B3 | Online payment not configured | Razorpay keys; then a test-mode payment |
| B4 | Reminders are in-app only; no email service key, no SMS | email service |
| B5 | Uploaded prescriptions are type-checked, not virus-scanned | scanning service |
| B6 | PostgreSQL verified locally only; staging runs on D1 | the planned migration |

## Noted, not changed (vendor side, outside this phase)

The vendor "Returns & stock tools" form reads the form element after its request returns, the same fault fixed here in pill reminders.
