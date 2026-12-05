# URMED — Module Inventory

This document catalogs every logical functional module in URMedApp, its responsibilities, backend/frontend/lib locations, and implementation completeness against existing codebase behavior.

---

## Module Summary (19 Functional Modules Identified)

| # | Module | Status | Primary Code Locations |
| --- | --- | --- | --- |
| 1 | Authentication, Profiles & Role Access | Implemented | `lib/auth-server.ts`, `lib/role-access.ts`, `lib/admin-access.ts`, `lib/vendor-access.ts`, `lib/test-auth.ts`, `app/account-access.tsx`, `app/auth-panel.tsx`, `app/api/auth/*` |
| 2 | Vendor Onboarding & Compliance Review | Implemented | `lib/vendor-registration.ts`, `lib/vendor-registration-status.ts`, `lib/vendor-verification-return.ts`, `lib/vendor-compliance-review.ts`, `lib/bank-account-review.ts`, `lib/encryption.ts`, `app/vendor-setup.tsx`, `app/vendor-compliance.tsx`, `app/api/vendor/setup/route.ts`, `app/api/admin/vendor-compliance/route.ts` |
| 3 | Vendor Public Location & Privacy | Implemented | `lib/vendor-public-location.ts`, `lib/location-privacy.ts`, `lib/geo.ts`, `app/vendor-public-location.tsx`, `app/geo-location-picker.tsx`, `app/api/vendor/public-location/route.ts` |
| 4 | Governed Product Master & Variants | Implemented (gaps vs P2-09) | `lib/product-master.ts`, `lib/dosage-forms.ts`, `lib/category-governance.ts`, `app/product-master.tsx`, `app/api/vendor/products/route.ts`, `app/api/admin/products/route.ts`, `app/api/vendor/masters/route.ts` |
| 5 | Manufacturer Governance & Merge | Implemented | `lib/manufacturer-governance.ts`, `app/manufacturer-master.tsx`, `app/api/vendor/manufacturers/route.ts`, `app/api/admin/manufacturers/route.ts` |
| 6 | Governed Product Alternates | Implemented | `lib/product-alternates.ts`, `app/product-alternates.tsx`, `app/api/vendor/product-alternates/route.ts`, `app/api/admin/product-alternates/route.ts` |
| 7 | Public & Customer Storefront Catalog | Partial UI gaps | `lib/operational-vendor.ts`, `app/page.tsx`, `app/live-marketplace.tsx`, `app/api/catalog/route.ts` |
| 8 | Customer Profile, Addresses & Cart | Implemented | `lib/customer-registration.ts`, `lib/customer-address.ts`, `lib/customer-cart.ts`, `app/customer-address-book.tsx`, `app/api/customer/addresses/route.ts`, `app/api/customer/orders*` |
| 9 | Online Ordering, FEFO & Reservations | Implemented (minor hardcoded fee) | `lib/inventory-reservations.ts`, `lib/reservation-recovery.ts`, `lib/order-workflow.ts`, `lib/order-controls.ts`, `app/api/orders/route.ts`, `app/api/vendor/orders*`, `app/api/admin/recovery/route.ts`, `app/vendor-order-queue.tsx`, `app/customer-order-history.tsx` |
| 10 | Prescription Upload & Pharmacist Review | Implemented (online + offline) | `app/prescription-center.tsx`, `app/api/prescriptions*`, `app/api/vendor/pos/prescriptions*`, `app/offline-pos.tsx` |
| 11 | Payments & Refunds (Razorpay + COD) | Partial (no partial refunds / COD cash tracking) | `lib/razorpay.ts`, `lib/payment-lifecycle.ts`, `lib/bounded-request-body.ts`, `app/api/payments/razorpay/*`, `app/api/webhooks/razorpay/route.ts` |
| 12 | Delivery Dispatch & Live Rider Tracking | Partial (`delivery_proof` upload blocked) | `lib/delivery-location.ts`, `lib/operations-controls.ts`, `app/operations-centers.tsx` (`DeliveryOperationsCenter`), `app/api/delivery/route.ts`, `app/api/orders/[id]/tracking/route.ts`, `app/api/admin/operations/route.ts` |
| 13 | Procurement, Purchase Orders & GRN | Implemented | `lib/purchase-lifecycle.ts`, `lib/purchase-status.ts`, `lib/purchase-conflicts.ts`, `lib/supplier-returns.ts`, `app/procurement-center.tsx`, `app/purchase-lifecycle-center.tsx`, `app/supplier-directory.tsx`, `app/api/purchases*`, `app/api/vendor/suppliers*` |
| 14 | Inventory Management, Alerts & Reconciliation | Implemented | `lib/inventory-adjustments.ts`, `lib/vendor-inventory-alerts.ts`, `lib/vendor-notifications.ts`, `app/stock-reconciliation-center.tsx`, `app/vendor-notification-inbox.tsx`, `app/api/inventory/route.ts`, `app/api/vendor/inventory-reconciliation/route.ts`, `app/api/vendor/notifications/route.ts` |
| 15 | Offline Counter POS & Sales Returns | Partial return pricing/refund gaps | `lib/offline-pos.ts`, `app/offline-pos.tsx`, `app/api/vendor/pos/*`, `app/api/vendor/operations/route.ts` |
| 16 | Tax Invoicing (GST PDF/HTML) & Ledger/Expenses | Partial (no P&L / Trial / Balance Sheet) | `lib/tax-invoice.ts`, `lib/admin-expense.ts`, `lib/money.ts`, `app/invoice-client.ts`, `app/api/customer/invoices/[id]/route.ts`, `app/api/vendor/invoices/[id]/route.ts` |
| 17 | Statutory Compliance & Cold-Chain Monitoring | Implemented (manual temp log + IRN config check) | `app/api/vendor/statutory-register/route.ts`, `app/api/vendor/operations/route.ts`, `app/operations-centers.tsx` |
| 18 | Customer Safety, Reminders, Consents & Outbox | Partial (email outbox cron/UI missing; no edit/delete pill reminders) | `lib/refill-engine.ts`, `lib/reminder-processing.ts`, `lib/notification-preferences.ts`, `lib/transactional-email-outbox.ts`, `lib/resend.ts`, `app/refill-center.tsx`, `app/notification-preferences.tsx`, `app/api/refills/route.ts`, `app/api/customer/safety/route.ts`, `app/api/notification-preferences/route.ts`, `app/api/admin/reminders/process/route.ts` |
| 19 | Admin Governance, Reporting & Document Vault | Partial (CSV only, page-1 export cap; no malware scanner; no outbox admin) | `lib/admin-reporting.ts`, `lib/admin-registrations.ts`, `lib/admin-store-map.ts`, `lib/document-access.ts`, `lib/document-upload-quota.ts`, `lib/audit.ts`, `app/admin-*.tsx`, `app/api/admin/*`, `app/api/documents*` |

---

## Unused / Legacy / Draft Artifacts Not Mapped as Active Modules

1. **Demo Starter Example (`examples/d1/`)**: `examples/d1/db/schema.ts`, `examples/d1/app/api/notes/route.ts` — leftover template example; not wired into app routes or `db/schema.ts`.
2. **Legacy Recovered Customer Archive (`customers` table)**: Seeded via `0001_urmed_seed_support.sql`; exposed only read-only via `GET /api/admin/architecture` (total count / search) and excluded from customer authentication (`lib/customer-identity.ts`).
3. **New Draft Multi-Branch Modules (`docs/URMED_Developer_SRS.docx`)**: Organization/Branch tenancy (`TEN-01`..`06`), Inter-Branch Transfers (`TRF-01`..`02`), Cashier Shifts (`POS-05`), Loyalty/Wallet (`CRM-02`), Pharmacy Subscriptions/Payouts (`ADM-01`), Backup Export (`OPS-01`) — **NOT implemented in codebase** (draft SRS not yet approved).
