# URMED — Frontend Inventory

## 1. Frontend Architecture Overview

- **Router**: Next.js 16 App Router (`app/`) rendered via Vinext (`vite.config.ts`) inside Cloudflare Worker SSR + client hydration.
- **Pages**: **18** `page.tsx` routes. No dynamic `[id]` page routes exist in `app/`; detail views render inline inside portal tabs/panels.
- **Components & Helpers**: **46** supporting files (`37` `.tsx` / `.ts` files + `7` CSS modules + `app/globals.css` + `app/layout.tsx` + `error.tsx` / `loading.tsx` / `not-found.tsx`).
- **Role Protection**: Role portals wrap client workspaces in `app/protected-role-route.tsx`, which authenticates client-side via `GET /api/auth/profile` before displaying protected UI, then issues Bearer-authenticated requests via `app/marketplace-client.ts` (`authenticatedFetch`).

---

## 2. All Frontend Routes (`18` Page Files)

| Route Path | Source File | Access / Role | Purpose |
| --- | --- | --- | --- |
| `/` | `app/page.tsx` | Public | Landing storefront, medicine & vendor catalog search, navigation to portals, trust badges |
| `/customer` | `app/customer/page.tsx` | Customer (guarded by `ProtectedRoleRoute`) | Live catalog, multi-vendor cart, address book, checkout, order history, prescriptions, refills, pill reminders, consents, notification prefs |
| `/customer/login` | `app/customer/login/page.tsx` | Public | Customer sign-in, registration, OTP phone verification UI (`AccountAccessPage`) |
| `/customer/forgot-password` | `app/customer/forgot-password/page.tsx` | Public | Customer password reset email request (`AccountAccessPage`) |
| `/customer/reset-password` | `app/customer/reset-password/page.tsx` | Public | Customer password reset completion (`AccountAccessPage`) |
| `/customer/sign-out` | `app/customer/sign-out/page.tsx` | Authenticated / Public | Customer sign-out confirmation & session clear (`AccountAccessPage`) |
| `/customer/verification-pending` | `app/customer/verification-pending/page.tsx` | Authenticated | Email/phone verification status & resend flow (`AccountAccessPage`) |
| `/vendor` | `app/vendor/page.tsx` | Vendor (owner & staff) | Multi-tab pharmacy portal: setup/compliance, public location, operations, offline POS, order queue, inventory/procurement/purchases/suppliers, products/manufacturers/alternates, notifications |
| `/vendor/login` | `app/vendor/login/page.tsx` | Public | Vendor sign-in and new pharmacy registration (`AccountAccessPage`) |
| `/vendor/forgot-password` | `app/vendor/forgot-password/page.tsx` | Public | Vendor password reset request (`AccountAccessPage`) |
| `/vendor/reset-password` | `app/vendor/reset-password/page.tsx` | Public | Vendor password reset completion (`AccountAccessPage`) |
| `/vendor/sign-out` | `app/vendor/sign-out/page.tsx` | Authenticated / Public | Vendor sign-out (`AccountAccessPage`) |
| `/vendor/verification-pending` | `app/vendor/verification-pending/page.tsx` | Authenticated | Vendor onboarding/email verification waiting screen (`AccountAccessPage`) |
| `/vendor/registration/status` | `app/vendor/registration/status/page.tsx` | Vendor | Dedicated onboarding & compliance checklist tracker (`VendorRegistrationStatusView`) |
| `/vendor/verification-return` | `app/vendor/verification-return/page.tsx` | Public/Callback | Supabase email verification URL fragment handler (`VendorVerificationReturnClient`) |
| `/vendor/verification-return/problem` | `app/vendor/verification-return/problem/page.tsx` | Public | Safe error/recovery page for malformed/expired verification links |
| `/delivery` | `app/delivery/page.tsx` | Delivery Rider | Rider assignment dashboard, live browser geolocation tracking, status updates (`DeliveryOperationsCenter`) |
| `/admin` | `app/admin/page.tsx` | Administrator | Governance console: vendor compliance review, registrations, store map, products/manufacturers/alternates/categories, operational reports, expenses, dispatch, reminders |

---

## 3. Global App Chrome & Shared Infrastructure Files

| File | Type | Purpose |
| --- | --- | --- |
| `app/layout.tsx` | Root Layout (SSR) | Loads Google Fonts (`Manrope`, `Plus Jakarta Sans`), sets metadata (**Note**: contains `"codex-preview": "development"` at lines 18–20). |
| `app/globals.css` | Global CSS | Theme tokens, accessibility `:focus-visible` outlines, responsive navigation rules. |
| `app/error.tsx` | Client Error Boundary | Accessible fallback (`role="alert"`, `onClick={reset}`). |
| `app/loading.tsx` | Loading UI | Accessible `aria-live="polite"`, `role="status"` loading indicator. |
| `app/not-found.tsx` | 404 UI | `"Page not found"` with link back to `/`. |
| `app/marketplace-client.ts` | Client Helper | Supabase JS client (`detectSessionInUrl: false`), `authenticatedFetch`, API token management, test-auth session handling. |
| `app/invoice-client.ts` | Client Helper | Blob download (`downloadInvoice`) and print popup (`printInvoice`) for GST PDF/HTML invoices. |
| `app/chatgpt-auth.ts` | Server Helper | Reads OpenAI Sites proxy headers (`oai-authenticated-user-email`); intentionally NOT trusted by admin authorization (`tests/admin-authorization.test.mjs`). |

---

## 4. Reusable Components & Workspaces (`33` Components + `7` CSS Modules)

| Component File | CSS Module | Primary Consumers | Key Functionality |
| --- | --- | --- | --- |
| `app/protected-role-route.tsx` | — | `/customer`, `/vendor`, `/delivery`, `/admin` | Role guard, profile hydration, redirect/sign-in prompts |
| `app/account-access.tsx` | — | `/customer/*`, `/vendor/*` | Unified login, signup, forgot/reset password, phone OTP verification, resend email, sign-out |
| `app/auth-panel.tsx` | — | `RequirementsPortal` / Auth modals | Session summary, test-login switcher (on allowed hosts), role sign-in panel |
| `app/requirements-portal.tsx` | — | `/customer`, `/vendor`, `/delivery`, `/admin` | Top-level role workspace shell & module tab router |
| `app/live-marketplace.tsx` | `customer-cart.module.css` | `/customer` | Public/operational pharmacy catalog search, multi-vendor cart builder, Razorpay/COD checkout |
| `app/customer-address-book.tsx` | — | `/customer` | Saved addresses list, default toggle, map-pinned creation (`GeoLocationPicker`) |
| `app/customer-order-history.tsx` | `customer-order-history.module.css` | `/customer` | Filterable/paginated customer order history, tracking timeline, cancellation, reorder, receipt/invoice actions |
| `app/prescription-center.tsx` | — | `/customer`, `/vendor` | Prescription file upload, pharmacist approval/rejection/clarification workflow |
| `app/refill-center.tsx` | — | `/customer` | Refill reminder list, snooze/dismiss, one-click reorder into cart |
| `app/notification-preferences.tsx` | `notification-preferences.module.css` | `/customer`, `/vendor`, `/admin` | Category-wise in-app/email toggles, IANA timezone selector, consent link enforcement |
| `app/geo-location-picker.tsx` | — | `CustomerAddressBook`, `VendorSetup`, `VendorPublicLocation` | Opt-in Leaflet/OSM map + browser GPS capture + coordinate inputs |
| `app/vendor-setup.tsx` | — | `/vendor` | Pharmacy draft/submission form, licence & pharmacist upload, encrypted bank update, password reauth change |
| `app/vendor-registration-status.tsx` | — | `/vendor/registration/status` | Step-by-step verification/compliance checklist & blockers |
| `app/vendor-verification-return.tsx` | — | `/vendor/verification-return` | Parses `#access_token` signup fragment, seeds vendor profile shell, strips hash before API calls |
| `app/vendor-public-location.tsx` | — | `/vendor` | Publish customer-facing pickup/service point separately from private registered address |
| `app/vendor-compliance.tsx` | — | `/admin` | Admin compliance verification queue (licences, pharmacists, bank reveal/verification, approve/reject/suspend) |
| `app/vendor-order-queue.tsx` | `vendor-order-queue.module.css` | `/vendor` | Vendor online order queue filtering/sorting, Rx gate check, status progression, GST invoice triggers |
| `app/vendor-notification-inbox.tsx` | `vendor-notification-inbox.module.css` | `/vendor` | Accessible notification dialog (`role="dialog"`, Escape handling) for expiry/low-stock/zero-stock alerts |
| `app/offline-pos.tsx` | `offline-pos.module.css` | `/vendor` (`VendorOperationsCenter`) | Counter catalog, cart, walk-in/registered customer lookup, counter Rx capture/review, FEFO counter checkout, GST invoice |
| `app/operations-centers.tsx` | — | `/vendor`, `/admin`, `/delivery` | Houses `CustomerSafetyCenter`, `VendorOperationsCenter`, `StatutoryRegisterCenter`, `AdminOperationsCenter`, `DeliveryOperationsCenter` |
| `app/procurement-center.tsx` | — | `/vendor` | Quick batch inventory add & vendor catalog inventory overview |
| `app/purchase-lifecycle-center.tsx` | — | `/vendor` | Structured PO creation, approval, partial/full GRN receiving, discrepancy view |
| `app/supplier-directory.tsx` | `supplier-directory.module.css` | `/vendor` | Supplier directory search/sort, payable balance & purchase history drawer |
| `app/stock-reconciliation-center.tsx` | — | `/vendor` | Cycle count sessions, variance approval, manual stock adjustments with reason codes |
| `app/product-master.tsx` | — | `/vendor`, `/admin` | Structured medicine creation/submission (strength, dosage form, pack, UOM, schedule, HSN, GST) & admin approval queue |
| `app/product-alternates.tsx` | — | `/vendor`, `/admin` | Exact generic/form/strength alternate proposals and admin approval queue |
| `app/manufacturer-master.tsx` | — | `/vendor`, `/admin` | Manufacturer new/rename/merge request submission and admin governance queue |
| `app/admin-operational-reports.tsx` | `admin-operational-reports.module.css` | `/admin` | Sales, Stock, Expenses, and Home Delivery SLA reports + CSV export |
| `app/admin-registration-list.tsx` | — | `/admin` | Cross-role live registrations directory with status/role/date filters |
| `app/admin-store-map.tsx` | — | `/admin` | Tile-free SVG coordinate plot comparing private registered vs published pharmacy points |

---

## 5. Observed Frontend Defects / Incomplete Controls

1. **`app/page.tsx` Non-Functional / Stub Interactive Controls**:
   - Line 113: `<button className="location-control" type="button">` has no `onClick` handler.
   - Lines 152–156: Popular quick links (`Paracetamol`, `Diabetes care`, `BP monitors`) are `<a href="#medicines">` anchors and do not update the search query state.
   - Line 234: `"Add in live cart"` button calls `window.location.assign("/customer")` without persisting or passing the selected `inventoryId` into cart state.
2. **Hardcoded Preview Metadata (`app/layout.tsx`, lines 18–20)**: `other: { "codex-preview": "development" }` remains in root layout metadata and is even asserted by `tests/rendered-html.test.mjs`.
3. **Raw ID Input UX in Counter Returns & Rx Checkout**:
   - `app/operations-centers.tsx` line 52 (`VendorOperationsCenter` return form) requires typing raw numeric `sourceId` (order/sale ID) instead of selecting from a sale/order lookup.
   - `app/offline-pos.tsx` line 445 requires typing numeric `prescriptionCaptureId` manually into the checkout form instead of selecting an approved capture from the review queue panel below it.
4. **Admin CSV Export Truncation (`app/admin-operational-reports.tsx`, line 134)**: `exportCsv` hardcodes `pageSize=100` and `page=1`, silently exporting only the first 100 rows rather than full filtered datasets, and lacks XLSX/PDF options documented in Phase 6 (`P6-10`).
5. **Pill Reminder Edit/Delete UI Absent (`app/operations-centers.tsx` / `/customer/safety`)**: Customers can create and toggle active status on pill reminders, with no edit or delete control.
6. **Admin Outbox / Dead-Letter UI Absent**: No UI panel exists to monitor or retry failed emails in `transactional_email_outbox` (`lib/transactional-email-outbox.ts`).
7. **Customer Email Verification Return**: `lib/customer-registration.ts` line 46 redirects customer signup confirmations to `/customer` (whereas vendors have dedicated `/vendor/verification-return` hash handling while `app/marketplace-client.ts` uses `detectSessionInUrl: false` — requires runtime validation of customer email link landing behavior).
