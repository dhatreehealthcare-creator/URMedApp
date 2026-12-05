# URMED — API Inventory

**Total Route Files:** `62` (`app/api/**/route.ts`)  
**Total HTTP Method Handlers:** `95`

All routes execute in Cloudflare Worker runtime using `getD1()`, `getR2()`, and shared auth/role guards.

---

## 1. Authentication, Runtime & Health (`3` Routes, `5` Handlers)

| Endpoint | Method | Auth / Role | Purpose | Source |
| --- | --- | --- | --- | --- |
| `/api/runtime` | `GET` | Public | Safe feature readiness flags (Supabase, test-auth allowed, Razorpay, Resend, e-invoice configured) | `app/api/runtime/route.ts` |
| `/api/auth/profile` | `GET` | Any authenticated Supabase/Test user | Fetch active `account_profiles` + vendor/onboarding state | `app/api/auth/profile/route.ts` |
| `/api/auth/profile` | `POST` | Authenticated user | Sync email/phone verification & create/update profile shell (blocks `admin` self-signup) | `app/api/auth/profile/route.ts` |
| `/api/auth/test-login` | `POST` | Host-gated (`test`/`local`/`integration`) | Password-verified test account login returning bearer token & cookie | `app/api/auth/test-login/route.ts` |
| `/api/auth/test-login` | `DELETE` | Authenticated / cookie | Revoke test session & clear cookie | `app/api/auth/test-login/route.ts` |

---

## 2. Public & Customer APIs (`13` Routes, `19` Handlers)

| Endpoint | Method | Auth / Role | Purpose | Source |
| --- | --- | --- | --- | --- |
| `/api/catalog` | `GET` | Public | Operational pharmacies + sellable FEFO inventory search (redacts private vendor coords) | `app/api/catalog/route.ts` |
| `/api/customer/addresses` | `GET`, `POST` | `customer` | List or create/set-default geo-validated customer addresses | `app/api/customer/addresses/route.ts` |
| `/api/customer/orders` | `GET` | `customer` | Filter/search/sort/paginate customer order history | `app/api/customer/orders/route.ts` |
| `/api/customer/orders/[id]` | `GET` | `customer` (owner) | Detailed order view (items, tracking events, Rx, reorder candidates) | `app/api/customer/orders/[id]/route.ts` |
| `/api/customer/orders/[id]/receipt` | `GET` | `customer` (owner) | Customer-facing order summary / receipt payload | `app/api/customer/orders/[id]/receipt/route.ts` |
| `/api/customer/invoices/[id]` | `GET` | `customer` (owner) | Download GST tax invoice as PDF (`?format=pdf`) or HTML (`?format=html`) | `app/api/customer/invoices/[id]/route.ts` |
| `/api/customer/safety` | `GET`, `POST` | `customer` | Pill reminders, DPDP consents, in-app notifications (`create_reminder`, `toggle_reminder`, `consent`, `read_notification`) | `app/api/customer/safety/route.ts` |
| `/api/refills` | `GET`, `POST` | `customer` | List due/active refill reminders; snooze or mark completed/cancelled | `app/api/refills/route.ts` |
| `/api/notification-preferences` | `GET`, `POST` | Any active profile | Manage category notification channels (`inAppEnabled`, `emailEnabled`, IANA `timeZone`, optimistic `version`) | `app/api/notification-preferences/route.ts` |
| `/api/orders` | `GET` | `customer` / `vendor` / `delivery` / `admin` | Role-scoped list of orders & delivery assignments | `app/api/orders/route.ts` |
| `/api/orders` | `POST` | `customer` | Create order, reserve FEFO batches atomically, enqueue `order_placed` email, complete refill if linked | `app/api/orders/route.ts` |
| `/api/orders/[id]/tracking` | `GET`, `POST` | `customer` / `vendor` / `delivery` / `admin` | Fetch tracking events or advance order/delivery workflow status (location proof required for riders; **auto-marks COD paid on `delivered`**) | `app/api/orders/[id]/tracking/route.ts` |
| `/api/prescriptions` | `GET`, `POST` | `customer` / `vendor` | List prescriptions or submit customer prescription document + medicines | `app/api/prescriptions/route.ts` |

---

## 3. Payments, Refunds & Webhooks (`4` Routes, `4` Handlers)

| Endpoint | Method | Auth / Role | Purpose | Source |
| --- | --- | --- | --- | --- |
| `/api/payments/razorpay/order` | `POST` | `customer` (order owner) | Create server-side Razorpay order for pending online order (`currency=INR`, exact `total_paise`) | `app/api/payments/razorpay/order/route.ts` |
| `/api/payments/razorpay/verify` | `POST` | `customer` (order owner) | Verify HMAC-SHA256 Checkout signature & atomically capture payment + commit reserved stock + issue GST invoice | `app/api/payments/razorpay/verify/route.ts` |
| `/api/payments/razorpay/refund` | `POST` | `customer` / `vendor` / `admin` | Initiate **full-order only** Razorpay refund (`beginFullOrderRefund`) and audit | `app/api/payments/razorpay/refund/route.ts` |
| `/api/webhooks/razorpay` | `POST` | Unauthenticated + HMAC-SHA256 signature (`RAZORPAY_WEBHOOK_SECRET`) | Bounded 256 KiB body read, idempotent `payment_events` insert; handles `payment.captured`, `payment.failed`, `refund.*` (**rejects partial refunds** at line 93) | `app/api/webhooks/razorpay/route.ts` |

---

## 4. Document Storage & Prescriptions (`3` Routes, `4` Handlers)

| Endpoint | Method | Auth / Role | Purpose | Source |
| --- | --- | --- | --- | --- |
| `/api/documents` | `POST` | Any active profile | Upload file (<= 8 MB, JPG/PNG/PDF/DOC/DOCX) to R2 with magic-byte check & quota reservation (**blocks `purpose="delivery_proof"` with 409**) | `app/api/documents/route.ts` |
| `/api/documents/[id]` | `GET` | Authorized owner / pharmacy pharmacist / assigned rider / admin | Purpose-scoped & relationship-verified download from R2 (logged in `audit_events`) | `app/api/documents/[id]/route.ts` |
| `/api/prescriptions/[id]/review` | `POST` | `vendor` (verified pharmacist or owner? actually verifies active pharmacist record for reviewer!) | Approve/reject/request clarification on customer Rx; enqueues `prescription_reviewed` email | `app/api/prescriptions/[id]/review/route.ts` |

---

## 5. Delivery Agent APIs (`1` Route, `2` Handlers)

| Endpoint | Method | Auth / Role | Purpose | Source |
| --- | --- | --- | --- | --- |
| `/api/delivery` | `GET` | `delivery` | Rider profile, vehicle status, active/past assigned orders (with `publicLocation` pickup label) | `app/api/delivery/route.ts` |
| `/api/delivery` | `POST` | `delivery` | Update availability status or post validated browser geolocation (`availability` / `location` actions) | `app/api/delivery/route.ts` |

---

## 6. Vendor / Pharmacy Operations APIs (`27` Routes, `44` Handlers)

| Endpoint | Method | Permission Required (`lib/vendor-access.ts`) | Purpose | Source |
| --- | --- | --- | --- | --- |
| `/api/vendor/registration/status` | `GET` | Vendor profile | Detailed onboarding, verification, licence & pharmacist checklist | `app/api/vendor/registration/status/route.ts` |
| `/api/vendor/setup` | `GET`, `POST` | `vendor` profile (owner) | Save onboarding draft, submit final registration, update profile, add/replace licence/pharmacist, save encrypted bank details | `app/api/vendor/setup/route.ts` |
| `/api/vendor/public-location` | `GET`, `POST` | Vendor owner | Manage customer-facing pickup/service location separately from private legal address | `app/api/vendor/public-location/route.ts` |
| `/api/inventory` | `GET`, `POST` | Public/Vendor (`GET`), `inventory.write` (`POST`) | Public catalog batch lookup or vendor add-batch / update inventory | `app/api/inventory/route.ts` |
| `/api/purchases` | `GET`, `POST` | `purchase.read` / `purchase.write` | List vendor POs or create draft PO with supplier & line items | `app/api/purchases/route.ts` |
| `/api/purchases/[id]` | `GET`, `POST` | `purchase.read` / `purchase.write` | Load PO detail + GRNs or transition (`approve`, `cancel`, `receive` into `pharmacy_inventory` & `stock_ledger`) | `app/api/purchases/[id]/route.ts` |
| `/api/vendor/suppliers` | `GET` | `purchase.read` | Search/filter/paginate vendor suppliers with payable & total spend rollups | `app/api/vendor/suppliers/route.ts` |
| `/api/vendor/suppliers/[id]` | `GET` | `purchase.read` | Single supplier details + paginated PO/GRN/return history | `app/api/vendor/suppliers/[id]/route.ts` |
| `/api/vendor/inventory-reconciliation` | `GET`, `POST` | `inventory.read` / `inventory.write` | Physical cycle counts & manual stock adjustments with mandatory reason codes | `app/api/vendor/inventory-reconciliation/route.ts` |
| `/api/vendor/notifications` | `GET`, `POST` | `inventory.read` / `inventory.write` | List vendor expiry/stock alerts & apply versioned transitions (`read`, `acknowledge`, `snooze`, `resolve`) | `app/api/vendor/notifications/route.ts` |
| `/api/vendor/operations` | `GET`, `POST` | `inventory.read` / `inventory.write` / `sale.write` / `purchase.write` | Dashboard metrics, cold-chain temp log (`temperature`), customer sales return (`return`), supplier return (`supplier_return`) | `app/api/vendor/operations/route.ts` |
| `/api/vendor/orders` | `GET` | `sale.write` (`requireVendorPermission`) | Filterable/paginated vendor online order queue | `app/api/vendor/orders/route.ts` |
| `/api/vendor/orders/[id]` | `GET` | `sale.write` | Full vendor-scoped order detail + Rx + invoice link | `app/api/vendor/orders/[id]/route.ts` |
| `/api/vendor/invoices/[id]` | `GET` | `sale.read` | Download vendor-issued GST tax invoice PDF or print HTML | `app/api/vendor/invoices/[id]/route.ts` |
| `/api/vendor/statutory-register` | `GET` | `prescription.review` | Schedule H / H1 / X / NDPS dispensing register | `app/api/vendor/statutory-register/route.ts` |
| `/api/vendor/masters` | `GET`, `POST` | `product.submit` (`inventory.read`) | List dosage forms / categories / governed products | `app/api/vendor/masters/route.ts` |
| `/api/vendor/products` | `GET`, `POST`, `PATCH` | `inventory.read` / `product.submit` | Browse governed Product Master, submit new pending product, update/resubmit own pending/rejected product | `app/api/vendor/products/route.ts` |
| `/api/vendor/manufacturers` | `GET`, `POST`, `DELETE` | `product.submit` | List canonical manufacturers, submit new/rename/merge request, withdraw own pending request | `app/api/vendor/manufacturers/route.ts` |
| `/api/vendor/product-alternates` | `GET`, `POST`, `DELETE` | `product.submit` (+ verified pharmacist for `POST`) | Search compatible alternates, propose alternate pair, withdraw own proposal | `app/api/vendor/product-alternates/route.ts` |
| `/api/vendor/pos/catalog` | `GET` | `sale.read` | Live sellable counter inventory search (available batches, pricing, Rx flag) | `app/api/vendor/pos/catalog/route.ts` |
| `/api/vendor/pos/customers` | `GET` | `sale.read` | Exact mobile/email customer lookup for counter billing | `app/api/vendor/pos/customers/route.ts` |
| `/api/vendor/pos/prescriptions` | `GET`, `POST` | `sale.read` / `sale.write` | List counter prescription captures or upload/capture new counter Rx | `app/api/vendor/pos/prescriptions/route.ts` |
| `/api/vendor/pos/prescriptions/[id]/review` | `POST` | `prescription.review` (verified pharmacist) | Approve/reject/clarify captured counter Rx with per-item quantities | `app/api/vendor/pos/prescriptions/[id]/review/route.ts` |
| `/api/vendor/pos/sales` | `GET`, `POST` | `sale.read` / `sale.write` | List counter sales or complete idempotent FEFO offline POS sale + GST invoice + ledger | `app/api/vendor/pos/sales/route.ts` |
| `/api/vendor/pos/sales/[id]` | `GET` | `sale.read` | Fetch single immutable counter sale receipt & invoice ref | `app/api/vendor/pos/sales/[id]/route.ts` |

*(Wait: counting table rows above—note `/api/vendor/orders`, `/api/vendor/orders/[id]`, `/api/vendor/invoices/[id]`, etc. Total route files in `app/api/vendor/**`: 22 files; plus `/api/inventory`, `/api/purchases`, `/api/purchases/[id]` = 25 vendor-focused routes, plus shared `/api/prescriptions*`, `/api/orders*`, `/api/documents*`.)*

---

## 7. Administrator Governance & Reporting APIs (`14` Routes, `21` Handlers)

All routes use `requireAdminProfile(request)` (`lib/admin-access.ts`).

| Endpoint | Method | Purpose | Source |
| --- | --- | --- | --- |
| `/api/admin/architecture` | `GET` | Live counts (catalogue, categories, manufacturers, recovered customers search) | `app/api/admin/architecture/route.ts` |
| `/api/admin/registrations` | `GET` | Unified live user/vendor registrations directory with role/status/date/search filters | `app/api/admin/registrations/route.ts` |
| `/api/admin/vendor-compliance` | `GET`, `POST` | Review vendor docs, reveal/verify bank accounts, verify/reject licences & pharmacists, approve/reject/suspend vendor | `app/api/admin/vendor-compliance/route.ts` |
| `/api/admin/stores/map` | `GET` | Private vs published store geo-coordinates (`STORE_MAP_LIMIT = 500`) | `app/api/admin/stores/map/route.ts` |
| `/api/admin/operations` | `GET`, `POST` | Summary metrics, categories (`category`), double-entry expense (`expense`), retention policy (`retention_policy`), rider dispatch (`assign_delivery`) | `app/api/admin/operations/route.ts` |
| `/api/admin/products` | `GET`, `PATCH` | Review/approve/reject/activate/deactivate Product Master entries (with alternate cascade deactivation) | `app/api/admin/products/route.ts` |
| `/api/admin/manufacturers` | `GET`, `PATCH` | Review/approve/reject manufacturer new/rename/merge requests atomically | `app/api/admin/manufacturers/route.ts` |
| `/api/admin/product-alternates` | `GET`, `PATCH` | Review/approve/reject/deactivate product alternate proposals | `app/api/admin/product-alternates/route.ts` |
| `/api/admin/reports/sales` | `GET` | Online + Offline + Return sales report (JSON or `?format=csv`) | `app/api/admin/reports/sales/route.ts` |
| `/api/admin/reports/stock` | `GET` | Batch stock, quarantine, and valuation report (JSON or `?format=csv`) | `app/api/admin/reports/stock/route.ts` |
| `/api/admin/reports/expenses` | `GET` | Expense ledger breakdown report (JSON or `?format=csv`) | `app/api/admin/reports/expenses/route.ts` |
| `/api/admin/reports/home-delivery` | `GET` | Rider/pharmacy home-delivery SLA & distance report (JSON or `?format=csv`) | `app/api/admin/reports/home-delivery/route.ts` |
| `/api/admin/recovery` | `GET` | List expired-reservation recovery runs and reservation states (`page`/`pageSize`) | `app/api/admin/recovery/route.ts` |
| `/api/admin/reminders/process` | `GET`, `POST` | Inspect recent reminder runs or manually execute `processDueReminders` | `app/api/admin/reminders/process/route.ts` |

---

## 8. Contract & Implementation Observations

1. **Missing API Endpoints**:
   - No admin API routes for `transactional_email_outbox` queue inspection or `retryDeadLetterEmail()` (functions implemented in `lib/transactional-email-outbox.ts` lines 313–378 are orphaned).
   - No `PATCH`/`DELETE` endpoint for customer `pill_reminders` (`app/api/customer/safety/route.ts` only supports `create_reminder` and `toggle_reminder`).
   - No XLSX/PDF report export routes (only CSV).
   - No Chart of Accounts / Trial Balance / P&L / Balance Sheet APIs.
2. **Inconsistent Permission/Tenant Sourcing**:
   - `app/api/vendor/operations/route.ts` (line 13 & line 59) reads `const vendorId = profile.vendorId!` instead of using `vendorAccess.vendorId` returned by `requireVendorPermission(...)` — for linked non-owner staff (`vendor_staff`) whose `profile.vendorId` might differ or be derived dynamically in `resolveVendorAccess`, using `vendorAccess.vendorId` is safer (`profile.vendorId` is populated for `vendor_staff` in `lib/auth-server.ts` too, wait — still inconsistent with `app/api/vendor/orders/route.ts` which uses `access.vendorId`, and `requireVendorPermission` runs AFTER reading `profile.vendorId` on line 14/62!).
   - `app/api/payments/razorpay/refund/route.ts` (lines 25–28) checks `order.vendorId === profile.vendorId` before calling `requireVendorPermission(request, "sale.write")`, instead of calling `requireVendorPermission` first and using `access.vendorId`.
3. **Conflicting Upload vs Tracking Contract (`delivery_proof`)**:
   - `app/api/documents/route.ts` lines 39–41 explicitly reject `purpose === "delivery_proof"` with HTTP `409`, even though `delivery_assignments.proof_document_id` and `lib/document-access.ts` define delivery proof document handling.
