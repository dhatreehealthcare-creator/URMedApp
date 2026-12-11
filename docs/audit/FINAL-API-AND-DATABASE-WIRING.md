# Final API and database wiring — 11 December 2026

## Totals

| Item | Count |
|---|---|
| Pages | 30 |
| API route files | 119 |
| Called by a screen | 100 |
| Without a screen (all intentional, below) | 19 |
| Internal links and redirects pointing nowhere | 0 |
| Database tables (PostgreSQL schema) | 102 |

## APIs without a screen

| API | Why it stays |
|---|---|
| `/api/admin/gl/accounts` (GET,POST) | accounting API, switched off (gl_enabled=0) |
| `/api/admin/gl/audit` (GET) | accounting API, switched off (gl_enabled=0) |
| `/api/admin/gl/journals` (GET,POST) | accounting API, switched off (gl_enabled=0) |
| `/api/admin/gl/journals/[id]/reverse` (POST) | accounting API, switched off (gl_enabled=0) |
| `/api/admin/gl/journals/[id]` (GET) | accounting API, switched off (gl_enabled=0) |
| `/api/admin/gl/periods` (GET,POST) | accounting API, switched off (gl_enabled=0) |
| `/api/auth/test-login` (POST,DELETE) | test sign-in, used by the integration suite |
| `/api/catalog/[id]/alternatives` (GET) | catalogue detail variants, covered by tests; screens use /api/catalog/[id] |
| `/api/catalog/[id]/composition` (GET) | catalogue detail variants, covered by tests; screens use /api/catalog/[id] |
| `/api/catalog/[id]/pack` (GET) | catalogue detail variants, covered by tests; screens use /api/catalog/[id] |
| `/api/customer/receivables` (GET) | customer credit balance, covered by tests; no customer screen |
| `/api/vendor/gl/accounts` (GET) | accounting API, switched off (gl_enabled=0) |
| `/api/vendor/gl/audit` (GET) | accounting API, switched off (gl_enabled=0) |
| `/api/vendor/gl/journals` (GET,POST) | accounting API, switched off (gl_enabled=0) |
| `/api/vendor/gl/journals/[id]/reverse` (POST) | accounting API, switched off (gl_enabled=0) |
| `/api/vendor/gl/journals/[id]` (GET) | accounting API, switched off (gl_enabled=0) |
| `/api/vendor/gl/periods` (GET,POST) | accounting API, switched off (gl_enabled=0) |
| `/api/vendor/reports/summary` (GET) | old analytics data, kept pending vendor decision D4 |
| `/api/webhooks/razorpay` (POST) | called by the payment provider |

`GET /api/vendor/orders` is also superseded by `/api/vendor/orders/unified` but is covered by tests and was kept. `GET /api/vendor/inventory/summary` had no caller and no test and was removed.

## APIs and their callers

| API | Methods | Access check | Called from |
|---|---|---|---|
| `/api/admin/architecture` | GET | requireAdminProfile | requirements-portal.tsx |
| `/api/admin/cod-custody` | GET,POST | requireAdminProfile | admin-cod-custody-center.tsx |
| `/api/admin/cod-discrepancies/[id]/resolve` | POST | requireAdminProfile | admin-cod-custody-center.tsx |
| `/api/admin/cod-remittances/[id]/reject` | POST | requireAdminProfile | admin-cod-custody-center.tsx |
| `/api/admin/cod-remittances/[id]` | GET | requireAdminProfile | admin-cod-custody-center.tsx |
| `/api/admin/cod-remittances/[id]/verify` | POST | requireAdminProfile | admin-cod-custody-center.tsx |
| `/api/admin/dashboard` | GET | requireAdminProfile | admin-dashboard.tsx |
| `/api/admin/email-outbox` | GET,POST | requireAdminProfile | operations-centers.tsx |
| `/api/admin/manufacturers` | GET,PATCH | requireAdminProfile | manufacturer-master.tsx |
| `/api/admin/operations` | GET,POST | requireAdminProfile | admin-expenses.tsx, operations-centers.tsx |
| `/api/admin/product-alternates` | GET,PATCH | requireAdminProfile | product-alternates.tsx |
| `/api/admin/product-categories` | GET,POST,PATCH | requireAdminProfile | admin-product-categories.tsx |
| `/api/admin/products` | GET,PATCH | requireAdminProfile | product-master.tsx |
| `/api/admin/razorpay-settlements/config` | GET,POST | requireAdminProfile | admin-razorpay-settlement-center.tsx |
| `/api/admin/razorpay-settlements/exceptions/[id]/resolve` | POST | requireAdminProfile | admin-razorpay-settlement-center.tsx |
| `/api/admin/razorpay-settlements` | GET,POST | requireAdminProfile | admin-razorpay-settlement-center.tsx |
| `/api/admin/razorpay-settlements/[id]/reject` | POST | requireAdminProfile | admin-razorpay-settlement-center.tsx |
| `/api/admin/razorpay-settlements/[id]` | GET,PATCH | requireAdminProfile | admin-razorpay-settlement-center.tsx |
| `/api/admin/razorpay-settlements/[id]/verify` | POST | requireAdminProfile | admin-razorpay-settlement-center.tsx |
| `/api/admin/recovery` | GET | requireAdminProfile | requirements-portal.tsx |
| `/api/admin/registrations` | GET | requireAdminProfile | admin-registration-list.tsx |
| `/api/admin/registrations/[id]` | GET | requireAdminProfile | admin-registration-detail-panel.tsx |
| `/api/admin/reminders/process` | GET,POST | authorize,requireAdminProfile | operations-centers.tsx |
| `/api/admin/reports/expenses` | GET | requireAdminProfile | admin-expenses.tsx |
| `/api/admin/reports/home-delivery` | GET | requireAdminProfile | admin-home-delivery.tsx |
| `/api/admin/reports/sales` | GET | requireAdminProfile | admin-sales-reports.tsx |
| `/api/admin/reports/stock` | GET | requireAdminProfile | admin-stock-reports.tsx |
| `/api/admin/store-ledgers` | GET | requireAdminProfile | admin-store-ledgers.tsx |
| `/api/admin/store-ledgers/[id]` | GET | requireAdminProfile | admin-store-ledgers.tsx |
| `/api/admin/stores/map` | GET | requireAdminProfile | admin-registered-stores.tsx |
| `/api/admin/vendor-compliance` | GET,POST | requireAdminProfile | admin-registration-detail-panel.tsx, vendor-compliance.tsx, lib/admin-registration-detail.ts |
| `/api/auth/local-test-login` | POST,DELETE | public by design | auth-panel.tsx |
| `/api/auth/profile` | GET,POST | requireAuthUser | account-access.tsx, auth-panel.tsx, vendor-verification-return.tsx |
| `/api/catalog` | GET | public by design | page.tsx, search/page.tsx, vendor-purchase-upload.tsx |
| `/api/catalog/suggest` | GET | public by design | page.tsx |
| `/api/catalog/[id]` | GET | public by design | medicine-alternatives-client.tsx, medicine-detail-client.tsx, page.tsx |
| `/api/catalog-reference/manufacturers/search` | GET | public by design | catalog-autocomplete.tsx |
| `/api/catalog-reference/medicines/search` | GET | public by design | catalog-autocomplete.tsx |
| `/api/customer/addresses` | GET,POST | requireLocalProfile | checkout-delivery-client.tsx, customer-address-book.tsx, order-confirmation-client.tsx |
| `/api/customer/invoices/[id]` | GET | requireLocalProfile | customer-order-history.tsx, order-confirmation-client.tsx |
| `/api/customer/orders` | GET | requireLocalProfile | customer-order-history.tsx |
| `/api/customer/orders/[id]/receipt` | GET | requireLocalProfile | customer-order-history.tsx |
| `/api/customer/orders/[id]` | GET | requireLocalProfile | customer-order-history.tsx, order-confirmation-client.tsx |
| `/api/customer/safety` | GET,POST | requireLocalProfile | operations-centers.tsx, reminder-delivery-notice.tsx |
| `/api/delivery/cod-custody` | GET | requireLocalProfile | delivery-cod-center.tsx |
| `/api/delivery/cod-remittances` | POST | requireLocalProfile | delivery-cod-center.tsx |
| `/api/delivery` | GET,POST | requireLocalProfile | operations-centers.tsx |
| `/api/documents` | POST | requireLocalProfile,requireVendorPermission,requireVendorOnboardingAccess | delivery-cod-center.tsx, operations-centers.tsx, prescription-upload-client.tsx |
| `/api/documents/[id]` | GET | requireLocalProfile | admin-cod-custody-center.tsx, admin-registration-detail-panel.tsx, customer-order-history.tsx |
| `/api/inventory/ledger` | GET | requireVendorPermission | vendor-branch-manager.tsx, vendor-inventory-screen.tsx, vendor-stock-alerts.tsx |
| `/api/inventory` | GET,POST | requireVendorPermission | customer-cart-client.tsx, prescription-upload-client.tsx, review-client.tsx |
| `/api/notification-preferences` | GET,POST | requireLocalProfile | notification-preferences.tsx, reminder-delivery-notice.tsx |
| `/api/orders` | GET,POST | requireLocalProfile,requireVendorPermission | prescription-status-client.tsx, review-client.tsx |
| `/api/orders/[id]/tracking` | GET,POST | requireLocalProfile,requireVendorPermission | admin-home-delivery.tsx, customer-order-history.tsx, operations-centers.tsx |
| `/api/payments/razorpay/order` | POST | requireLocalProfile | review-client.tsx |
| `/api/payments/razorpay/refund` | POST | requireLocalProfile,requireVendorPermission | customer-order-history.tsx |
| `/api/payments/razorpay/verify` | POST | requireLocalProfile | review-client.tsx |
| `/api/prescriptions` | GET,POST,DELETE | requireIsoDate,requireLocalProfile,requireVendorPermission | checkout-delivery-client.tsx, order-confirmation-client.tsx, payment-client.tsx |
| `/api/prescriptions/[id]/review` | POST | requireVendorPermission | vendor-order-detail-screen.tsx, vendor-prescription-dashboard.tsx |
| `/api/purchases/ocr` | POST | requireVendorPermission | vendor-purchase-upload.tsx |
| `/api/purchases` | GET,POST | requireVendorPermission | procurement-center.tsx, purchase-lifecycle-center.tsx, vendor-purchase-upload.tsx |
| `/api/purchases/[id]` | GET,POST | requireVendorPermission | purchase-lifecycle-center.tsx, vendor-purchase-upload.tsx |
| `/api/refills` | GET,POST | requireLocalProfile | refill-center.tsx |
| `/api/runtime` | GET | public by design | marketplace-client.ts |
| `/api/vendor/branches` | GET,POST | requireVendorPermission | operations-centers.tsx, procurement-center.tsx, vendor-branch-manager.tsx |
| `/api/vendor/catalog/match` | POST | requireVendorPermission | vendor-purchase-upload.tsx |
| `/api/vendor/dashboard` | GET | requireVendorPermission | vendor-dashboard.tsx |
| `/api/vendor/inventory/list` | GET | requireVendorPermission | vendor-inventory-screen.tsx |
| `/api/vendor/inventory-reconciliation` | GET,POST | requireVendorPermission | stock-reconciliation-center.tsx |
| `/api/vendor/invoices/[id]` | GET | requireVendorPermission | vendor-order-detail-screen.tsx, vendor-pos-screen.tsx |
| `/api/vendor/manufacturers/list` | GET | requireVendorPermission | vendor-manufacturers-screen.tsx |
| `/api/vendor/manufacturers` | GET,POST,DELETE | requireVendorPermission | manufacturer-master.tsx, vendor-manufacturers-screen.tsx |
| `/api/vendor/masters` | GET,POST | requireVendorPermission | vendor-purchases-screen.tsx, vendor-suppliers-screen.tsx |
| `/api/vendor/notifications` | GET,POST | requireVendorPermission | requirements-portal.tsx, vendor-stock-alerts.tsx |
| `/api/vendor/operations` | GET,POST | requireVendorPermission | operations-centers.tsx |
| `/api/vendor/orders` | GET | requireVendorPermission | vendor-order-detail-screen.tsx, vendor-orders-screen.tsx |
| `/api/vendor/orders/unified` | GET | requireVendorPermission | vendor-orders-screen.tsx |
| `/api/vendor/orders/[id]` | GET | requireVendorPermission | vendor-order-detail-screen.tsx, vendor-orders-screen.tsx |
| `/api/vendor/pos/catalog` | GET | requireVendorPermission | vendor-pos-screen.tsx |
| `/api/vendor/pos/customers` | GET | requireVendorPermission | vendor-pos-screen.tsx |
| `/api/vendor/pos/prescriptions` | GET,POST | requireVendorPermission | vendor-pos-screen.tsx |
| `/api/vendor/pos/prescriptions/[id]/review` | POST | requireVendorPermission | vendor-pos-screen.tsx |
| `/api/vendor/pos/receivables` | GET,POST | requireVendorPermission | vendor-pos-screen.tsx |
| `/api/vendor/pos/sales` | GET,POST | requireVendorPermission | vendor-pos-screen.tsx |
| `/api/vendor/pos/sales/[id]` | GET | requireVendorPermission | vendor-pos-screen.tsx, vendor-sales-reports.tsx |
| `/api/vendor/product-alternates` | GET,POST,DELETE | requireAlternateSubmissionAccess | product-alternates.tsx, product-master.tsx, vendor-product-master-screen.tsx |
| `/api/vendor/products` | GET,POST,PATCH | requireVendorPermission | product-master.tsx, vendor-inventory-screen.tsx, vendor-product-master-screen.tsx |
| `/api/vendor/public-location` | GET,POST | requireVendorOnboardingAccess | vendor-public-location.tsx |
| `/api/vendor/purchases/list` | GET | requireVendorPermission | vendor-purchases-screen.tsx |
| `/api/vendor/purchases/summary` | GET | requireVendorPermission | procurement-center.tsx |
| `/api/vendor/registration/status` | GET | requireVendorOnboardingAccess | vendor-registration-status.tsx |
| `/api/vendor/reports/sales` | GET | requireVendorPermission | vendor-sales-reports.tsx |
| `/api/vendor/sales-returns/[id]/payout` | POST | requireVendorPermission | operations-centers.tsx |
| `/api/vendor/setup` | GET,POST | requireIsoDate,requireBankAccess,requireLocalProfile,requireVendorPermission,requireVendorOnboardingAccess | vendor-account-screen.tsx, vendor-setup.tsx |
| `/api/vendor/statutory-register` | GET | requireVendorPermission | operations-centers.tsx |
| `/api/vendor/stock-alerts` | GET,POST | requireVendorPermission | vendor-stock-alerts.tsx |
| `/api/vendor/suppliers` | GET | requireVendorPermission | supplier-directory.tsx, vendor-suppliers-screen.tsx |
| `/api/vendor/suppliers/[id]/payments` | GET,POST | requireVendorPermission | supplier-directory.tsx |
| `/api/vendor/suppliers/[id]` | GET | requireVendorPermission | supplier-directory.tsx |

## Database

- PostgreSQL schema (`db/schema.ts`) and the D1 migrations (`drizzle/`) define the same tables. D1 has one extra, `entity_sequences`, which allocates IDs there.
- Only `opening_balances` is not queried by application code; it belongs to the accounting work not yet authorised.
- Staging (read-only check): no foreign-key violations, no orphan order lines, no negative or over-reserved stock, no duplicate invoices, no unbalanced ledger postings, GL enabled for 0 entities.
- **No schema change, migration or data change was made.**
- PostgreSQL is verified locally only. Staging runs on D1.
