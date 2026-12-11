# Final vendor module audit — 11 December 2026

Baseline: `docs/urmed (1).docx`. Requirement detail: [FINAL-REQUIREMENTS-TRACEABILITY.md](FINAL-REQUIREMENTS-TRACEABILITY.md) (VR … REP).

## Health

Working. Registration, administrator approval, products, suppliers, purchases, stock, alerts, counter and online sales, returns and reports pass on PostgreSQL (`tests/pg/vendor-end-to-end-pg.test.mjs`, `cross-module-end-to-end-pg.test.mjs`), and the dashboard figures equal the screens they link to.

Not proven: real SMS OTP, verification email, password reset and change.

## Screens

| Screen | Class | Note |
|---|---|---|
| Register, login, verification return, registration status | Retain | needs a live sign-up |
| Dashboard | Retain | |
| Orders, order details | Retain | |
| Prescriptions | Retain | supports prescription orders |
| Sales (counter) | Retain | |
| Sales → Returns & stock tools | Fixed | duplicate summary cards removed |
| Stock Entry / Inventory | Retain | |
| Product Master (with alternates) | Retain | |
| Purchase Orders | Fixed | times |
| Suppliers, Manufacturers | Retain | |
| Stock Alerts and pop-up | Retain | |
| Sales Reports | Retain | |
| My Profile, bank details, password | Retain | |
| Branches & Stock Ledger | Retain | not in the document; stock and sales depend on branches |

## Fixed in this audit

1. "Returns & stock tools" showed its own near-expiry figure (90 days in UTC, not 3 months), a per-batch low-stock count and a sales total that ignored returns, disagreeing with Dashboard, Stock Alerts and Sales Reports. The four cards were removed; the tools remain (`app/operations-centers.tsx`).
2. Purchase, branch-ledger and stock-count times were shown hours off on D1.
