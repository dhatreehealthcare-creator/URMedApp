# Final customer module audit — 11 December 2026

Baseline: `docs/urmed (1).docx`. Requirement detail: [FINAL-REQUIREMENTS-TRACEABILITY.md](FINAL-REQUIREMENTS-TRACEABILITY.md) (CR, CO, CL, CS). Earlier customer audit (11 December): `CUSTOMER-REQUIREMENTS-TRACEABILITY.md`; its claims were re-run, not copied.

## Health

Working. Sign-up to purchase history, prescription orders, pickup and home delivery, cancellation and pill reminders pass on PostgreSQL (`tests/pg/customer-end-to-end-pg.test.mjs`, `tests/pg/cross-module-end-to-end-pg.test.mjs`).

Not proven: real SMS OTP, verification email, password reset, online payment.

## Screens

| Screen | Route | Class |
|---|---|---|
| Home / storefront | `/` | Retain |
| Search results | `/search` | Retain |
| Medicine detail, alternatives | `/medicines/[id]`, `/medicines/[id]/alternatives` | Retain |
| Cart, checkout, review, payment, confirmation | `/cart`, `/checkout`, `/review`, `/payment`, `/order-confirmation/[id]` | Retain; online payment blocked (no keys) |
| Prescription upload and status | `/prescription-upload`, `/prescription-status[/id]` | Retain |
| Account, purchases, addresses, reminders | `/customer` | Fixed: order and upload times |
| Sign in | `/customer` and `/customer/login` | Decision required: two sign-in screens (C1) |
| Password and verification pages | `/customer/forgot-password`, `reset-password`, `verification-pending`, `sign-out` | Retain |

## Fixed in this audit

- Purchase history and prescription upload times were read as device-local time on the D1 database, showing them hours off (`app/customer-order-history.tsx`, `app/prescription-upload-client.tsx`).

## Responsive

All public customer pages rendered at 1440, 1280, 1024, 768, 390 and 360 px with no horizontal overflow and no script errors. Signed-in account screens were not re-measured in this pass (last measured in `CUSTOMER-RESPONSIVE-VALIDATION.md`).
