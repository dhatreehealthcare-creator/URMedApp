# Customer requirements traceability

**E2E n** = step n of `tests/pg/customer-end-to-end-pg.test.mjs` (real API handlers on PostgreSQL).

Status: **Met** · **Met, differs** · **Needs live check** (needs a real phone, inbox or payment account).

| Original requirement | Implementation | Test evidence | Gap found and fixed | Status |
|---|---|---|---|---|
| **Registration:** name | `/customer` register form | `customer-registration`; E2E 1 | | Met |
| Phone, 10 digits | form and server | `customer-registration` | | Met |
| Ask for OTP | identity provider, after email verification; ordering locked until done | E2E 1 | | Met, differs (C2); needs live check |
| Phone already registered | server and provider | E2E 2; `identity-conflicts` | | Met |
| Email, already registered | same | `identity-conflicts` | | Met |
| Password | provider | `customer-registration` | | Met |
| Success and verification | verification link returns to the account | `customer-registration` | | Needs live check |
| **Customer order:** name, phone | taken from the verified profile, cannot be typed over at checkout | `customer-addresses`; E2E 5 | | Met |
| Address with geo location, latitude, longitude | My Addresses with map | E2E 3 | | Met |
| **Login:** email, password | `/customer`, `/customer/login` | `account-access` | | Met |
| If verified log in, else send verification link | both sign-in screens | `customer-module-cleanup` | `/customer/login` did not send the link. **Fixed.** | Met; needs live check |
| Forgot / reset password (existing feature) | recovery pages | `customer-module-cleanup` | the link from the main sign-in opened the wrong page. **Fixed.** | Needs live check |
| **Search** | home and `/search` | E2E 4; catalogue PostgreSQL tests | | Met |
| **Add to cart**, quantities, totals, stock | `/cart` | `customer-cart`; E2E 5 | some buttons led to an old second shop. **Removed.** | Met |
| **Upload prescription order** | `/prescription-upload` | E2E 6; documents tests | "Replace with clearer copy" started a new prescription instead. **Fixed.** | Met |
| Prescription review cannot be bypassed | server refuses without a prescription; pharmacy cannot accept before pharmacist approval | E2E 6, 7 | | Met |
| **Cart** | `/cart` | as above | | Met |
| **Payment** | cash on delivery; online through Razorpay | E2E 5, 8; payment tests | online payment is not configured on staging | COD met; online needs live check |
| Failed, cancelled, duplicate payment events | webhook and order idempotency | payments and Razorpay PostgreSQL tests; E2E 5 | | Met |
| **Pick up or home delivery** | `/checkout` | E2E 5; orders tests | | Met |
| Confirmation and tracking | `/order-confirmation`, order details | E2E 9 | | Met |
| **Purchase history** | My Purchases | E2E 9, 11 | the header "Orders" links opened My Account instead. **Fixed.** | Met |
| **Pill reminder:** drug name | Pill Reminders | E2E 12 | form crashed after saving. **Fixed.** | Met |
| Reminder date | start date and time, repeat | E2E 12 | reminders were silently never sent unless two separate settings were on. **Now shown with one button.** | Met; staging sends none (B2) |
