# Vendor API and database mapping

Every vendor API takes the pharmacy from the signed-in session, never from the browser.

| Workflow | Screen (`app/`) | API | Main tables | Access |
|---|---|---|---|---|
| Sign-up, login, recovery | `vendor-register`, `account-access` | identity provider, `/api/auth/profile` | `account_profiles`, `vendors` | public, then owner |
| Onboarding | `vendor-setup` | `/api/vendor/setup`, `/api/documents` | `vendors`, `vendor_licences`, `pharmacists`, `stored_documents` | owner |
| Registration status | `vendor-registration-status` | `/api/vendor/registration/status` | plus `vendor_bank_accounts`, `audit_events` | owner |
| Profile, bank, password | `vendor-account-screen` | `/api/vendor/setup`, `/api/vendor/public-location` | `vendor_bank_accounts`, `vendor_public_locations` | owner; bank also before approval |
| Dashboard | `vendor-dashboard` | `/api/vendor/dashboard` | orders, sales, inventory | reports.read |
| Orders | `vendor-orders-screen`, `vendor-order-detail-screen` | `/api/vendor/orders/unified`, `/[id]`, `/api/orders/[id]/tracking`, `/api/prescriptions/[id]/review`, `/api/vendor/invoices/[id]` | `orders`, `order_items`, `order_tracking_events`, `prescriptions`, `invoices` | sale.write / prescription.review |
| Counter sales | `vendor-pos-screen` | `/api/vendor/pos/*` | `offline_sales`, `offline_sale_items`, `invoices`, `stock_ledger` | sale.write |
| Stock entry | `vendor-inventory-screen` | `/api/inventory`, `/api/inventory/ledger`, `/api/vendor/inventory/list` | `pharmacy_inventory`, `stock_ledger` | inventory.write |
| Purchases | `vendor-purchases-screen`, `vendor-purchase-upload`, `purchase-lifecycle-center`, `procurement-center` | `/api/purchases`, `/[id]`, `/ocr`, `/api/vendor/purchases/*` | `purchase_orders`, `purchase_order_items`, `purchase_receipts`, `accounting_entries` | purchase.write |
| Suppliers | `vendor-suppliers-screen`, `supplier-directory` | `/api/vendor/suppliers`, `/[id]/payments`, `/api/vendor/masters` | `suppliers`, `supplier_payments` | purchase.write |
| Manufacturers | `vendor-manufacturers-screen`, `manufacturer-master` | `/api/vendor/manufacturers`, `/list` | `manufacturers`, `manufacturer_requests` | product.submit |
| Products, alternates | `vendor-product-master-screen` | `/api/vendor/products`, `/api/vendor/product-alternates` | `products`, `product_alternates` | product.submit |
| Stock alerts | `vendor-stock-alerts` | `/api/vendor/stock-alerts`, `/api/vendor/notifications` | `pharmacy_inventory`, `notifications`, `notification_preferences` | inventory.read |
| Sales reports | `vendor-sales-reports` | `/api/vendor/reports/sales` | orders, offline sales, invoices, returns | reports.read |
| Branches | `vendor-branch-manager` | `/api/vendor/branches` | `vendor_branches` | owner / manager |
| Counter tools | `operations-centers`, `stock-reconciliation-center` | `/api/vendor/operations`, `/sales-returns`, `/statutory-register`, `/inventory-reconciliation` | returns, temperature logs, reconciliation | per tool |

Administrator side used by these workflows (unchanged): `/api/admin/vendor-compliance`, `/api/admin/products`, `/api/admin/manufacturers`, `/api/admin/product-alternates`.

No schema change was made in this audit.
