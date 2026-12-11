# Final admin module audit — 11 December 2026

Baseline: `docs/urmed (1).docx`, "Admin Panel". Page-by-page records: `ADMIN-WORKFLOW-VALIDATION.md`, `ADMIN-TEST-RESULTS.md`.

## Health

Working for nine of the ten listed items. Balance Sheet does not exist. Ledger "creation" is partial.

| Document item | Screen | Class |
|---|---|---|
| Registrations with filters | Registrations | Retain |
| Product categories: name, status | Product Categories | Retain |
| Registered stores by location | Registered Stores | Retain |
| Ledgers for individual stores | Store Ledgers | Decision required: viewing only; entries arise from transactions |
| Stock report, medicine and manufacturer | Stock Reports | Retain |
| Sales report, date and medicine | Sales Reports | Retain |
| Expense report, date and head | Expenses | Retain |
| Balance Sheet | readiness notice | Decision required (accounting, `gl_enabled=0`) |
| Home delivery report | Home Delivery | Fixed: cash-on-delivery wording |
| (supporting) Dashboard | Dashboard | Retain |
| (supporting) Vendor approvals, Product Master | needed for vendor onboarding and product approval | Retain, older design |
| (supporting) Assign riders | needed for Medby delivery | Retain, older design |
| (supporting) COD custody, Razorpay settlements | existing money controls | Retain, older design |
| (supporting) Settings, Database & archive | governance | Retain, older design |

## Fixed in this audit

- The Home Delivery cash warning said payment is marked paid "automatically". On PostgreSQL the person delivering must confirm the exact amount. The wording now holds for both databases.
