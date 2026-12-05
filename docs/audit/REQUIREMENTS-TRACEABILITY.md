# URMED — Requirements Traceability Matrix

This traceability matrix evaluates the **current codebase** against two requirement sources found in `docs/`:
1. **Baseline Specification (`83` Requirements)**: `docs/urmed (1).docx` and `docs/REQUIREMENTS_GAP_ANALYSIS_AND_IMPLEMENTATION_ROADMAP.md` (`V-*`, `C-*`, `A-*` + Phase 0–7 decisions `D-01`..`D-15`).
2. **Draft Multi-Branch Platform SRS (`61` IDs)**: `docs/URMED_Developer_SRS.docx` (Draft v1.0, `26 Nov 2026`, marked *"Draft for product-owner approval... No existing source code or application was inspected"*).

---

## 1. Baseline Requirements Coverage Summary (`83` Documented Requirements)

| Coverage Status | Count | Share | Notes |
| --- | ---: | ---: | --- |
| **Implemented** | **64** | **77.1%** | Core workflow, API, schema, and UI implemented (some have roadmap hardening notes like hosted E2E) |
| **Partial** | **18** | **21.7%** | Foundation exists, but key sub-capabilities, reliability wiring, or exports are incomplete/buggy |
| **Missing** | **1** | **1.2%** | Explicitly unimplemented (`A-BAL-01`: Trial Balance, P&L, Balance Sheet) |
| **Total Baseline** | **83** | **100.0%** | Strictly reflects verified repo inspection (`2026-11-27`, updated after Stage 2B financial correctness repairs) |

*(Note: If Partial requirements are weighted at 50%, effective weighted baseline coverage is **88.0%**; raw full-completion rate is **77.1%**.)*

---

## 2. Vendor Module Traceability (`40` Baseline Requirements)

| Req ID | Description | Status | Source Evidence | Missing / Gaps & Tests |
| --- | --- | --- | --- | --- |
| `V-REG-01`..`02` | Business name & owner name | **Implemented** | `lib/vendor-registration.ts`, `app/api/vendor/setup/route.ts`, `app/vendor-setup.tsx` | `tests/vendor-registration.test.mjs` |
| `V-REG-03`..`05` | 10-digit phone, OTP verification, duplicate rejection | **Implemented** | `lib/identity-verification.ts`, `lib/identity-conflicts.ts`, `lib/auth-server.ts`, `app/api/auth/profile/route.ts` | Live hosted Twilio OTP E2E pending (`tests/identity-conflicts.test.mjs`) |
| `V-REG-06`..`08` | 10-digit landline (optional), email duplicate, password | **Implemented** | `lib/vendor-registration.ts`, `lib/vendor-profile.ts`, `app/account-access.tsx` | `tests/vendor-profile.test.mjs`, `tests/account-access.test.mjs` |
| `V-REG-09`..`11` | GSTIN, drug licence upload, private geo-pin | **Implemented** | `app/api/documents/route.ts`, `app/geo-location-picker.tsx`, `app/api/vendor/setup/route.ts` | Malware scan (`SA-001`) pending (`tests/document-upload-hardening.test.mjs`) |
| `V-REG-12` | Registration status tracker | **Implemented** | `app/vendor/registration/status/page.tsx`, `lib/vendor-registration-status.ts`, `app/vendor-registration-status.tsx` | `tests/vendor-registration-status.test.mjs` |
| `V-REG-13`..`14` | Email verification link & return auto-login | **Partial** | `app/vendor/verification-return/page.tsx`, `lib/vendor-verification-return.ts` | Dependent on external Supabase SMTP/redirect config (`tests/vendor-verification-return.test.mjs`) |
| `V-LOGIN-01` | Vendor login & recovery pages | **Implemented** | `app/vendor/login/page.tsx`, `forgot-password`, `reset-password`, `sign-out` | `tests/account-access.test.mjs` |
| `V-LOGIN-02` | Verified email login gate & resend | **Partial** | `app/account-access.tsx` | Missing server resend throttling & live provider E2E proof |
| `V-PRO-01`..`08` | Editable profile, OTP phone change, read-only email, licence renewal, private/public geo, home delivery, encrypted bank, password change | **Implemented** | `app/vendor-setup.tsx`, `app/vendor-public-location.tsx`, `lib/encryption.ts`, `lib/bank-account-review.ts` | Encryption key rotation runbook pending (`tests/bank-account-review.test.mjs`, `tests/vendor-public-location.test.mjs`) |
| `V-ORD-01` | Vendor order queue & detail view | **Implemented** | `app/api/vendor/orders/*`, `app/vendor-order-queue.tsx`, `lib/vendor-order-query.ts` | `tests/vendor-order-queue.test.mjs` |
| `V-ORD-02` | Vendor order status progression & Rx gate | **Implemented** (sandbox-mocked) | `lib/order-workflow.ts`, `lib/payment-lifecycle.ts`, `lib/transactional-email-outbox.ts`, `app/api/orders/[id]/tracking/route.ts`, `app/api/documents/route.ts` | Order emails wired via outbox (`TF-001` Stage 1A); partial/full refunds (`TF-004` Stage 1B); active-rider `delivery_proof` upload & `"delivered"` attachment (`TF-006` Stage 1C) (`tests/payment-lifecycle.test.mjs`, `tests/stage1c-operational-workflows.test.mjs`) |
| `V-SALE-01` | Offline counter POS sale & invoice | **Implemented** | `lib/offline-pos.ts`, `lib/sales-returns.ts`, `lib/customer-credit-collections.ts`, `app/offline-pos.tsx`, `app/api/vendor/pos/*` | Discount & GST pro-rated sales return API/ledger fixed (`TF-005` Stage 1B); Stage 2B (`TF-025`/`TF-023`) added POS cost snapshots & customer credit receivable collections (`tests/offline-pos.test.mjs`, `tests/sales-returns.test.mjs`, `tests/stage2b-financial-correctness.test.mjs`) |
| `V-STK-01`..`04` | PO creation, multi-line batch/expiry/GST, auto totals | **Implemented** | `lib/purchase-lifecycle.ts`, `app/api/purchases/*`, `app/purchase-lifecycle-center.tsx` | `tests/purchase-order-lifecycle.test.mjs` |
| `V-STK-05` | Opening / direct stock entry | **Partial** | `app/api/inventory/route.ts`, `app/procurement-center.tsx` | UI omits manufacture date & dosage fields; policy vs PO overlap unclear (`NEEDS CLARIFICATION`) |
| `V-STK-06` | Immutable stock ledger & reconciliation | **Implemented** | `db/schema.ts` (`stock_ledger`), `lib/inventory-adjustments.ts`, `app/stock-reconciliation-center.tsx` | `tests/inventory-adjustments.test.mjs` |
| `V-PRD-01`..`05` | Dosage form taxonomy, generic/trade, product info, alternates, strengths | **Implemented** | `lib/product-master.ts`, `lib/dosage-forms.ts`, `lib/product-alternates.ts` | `tests/product-master.test.mjs`, `tests/product-alternates.test.mjs`, `tests/product-variant-model.test.mjs` |
| `V-PRD-06` | Purchase and sale price per unit | **Partial** | `pharmacy_inventory`, `order_items`, `offline_sale_items` | No price history/audit log, no `MRP >= sale_price` check, no UOM conversion, `product_ceiling_prices` unused (`TF-013`) |
| `V-PRD-07`..`10` | Batch number, manufacturer governance, Rx mandatory, GST slabs (0/5/12/18/28) | **Implemented** | `lib/manufacturer-governance.ts`, `lib/product-master.ts`, `lib/tax-invoice.ts` | `tests/manufacturer-governance.test.mjs`, `tests/tax-invoice.test.mjs` |
| `V-SUP-01`..`03` | Supplier add, view, edit, history & settlement | **Implemented** | `app/api/vendor/suppliers/*`, `lib/supplier-payments.ts`, `app/supplier-directory.tsx`, `lib/vendor-supplier-query.ts` | Stage 2B (`TF-022`) added partial/full `supplier_payments` settlement & `ACCOUNTS_PAYABLE` rollup (`tests/vendor-supplier-directory.test.mjs`, `tests/stage2b-financial-correctness.test.mjs`) |
| `V-MFR-01`..`02` | Manufacturer request, view, rename, merge | **Implemented** | `app/api/vendor/manufacturers`, `app/api/admin/manufacturers`, `app/manufacturer-master.tsx` | `tests/manufacturer-governance.test.mjs` |
| `V-ALT-01`..`02` | Near-expiry (90-day) & zero/low stock vendor alerts | **Implemented** | `lib/vendor-inventory-alerts.ts`, `lib/vendor-notifications.ts`, `app/vendor-notification-inbox.tsx`, `worker/index.ts` | `tests/vendor-inventory-alerts.test.mjs`, `tests/vendor-notification-lifecycle.test.mjs` |
| `V-RPT-01`..`02` | Offline & online sales reports | **Partial** | `lib/admin-reporting.ts`, `app/api/admin/reports/sales/route.ts` | Only admin-accessible (no vendor report download), CSV capped at 100 rows (`TF-012`), no XLSX/PDF |

---

## 3. Customer Module Traceability (`17` Baseline Requirements)

| Req ID | Description | Status | Source Evidence | Missing / Gaps & Tests |
| --- | --- | --- | --- | --- |
| `C-REG-01`..`05` | Customer signup, 10-digit OTP phone, duplicate checks, password | **Implemented** | `lib/customer-registration.ts`, `app/account-access.tsx`, `lib/auth-server.ts` | `tests/customer-registration.test.mjs`, `tests/identity-conflicts.test.mjs` |
| `C-LOGIN-01` | Customer login, forgot/reset password, sign-out | **Implemented** | `app/customer/login`, `forgot-password`, `reset-password`, `sign-out` | `tests/account-access.test.mjs` |
| `C-LOGIN-02` | Verified email login gate & verification return | **Partial** | `lib/customer-registration.ts` line 46 redirects to `/customer` | No `/customer/verification-return` hash handler (`TF-S01`, `detectSessionInUrl: false`) |
| `C-ORD-01`..`05`, `07` | Checkout name/phone, geo address, search/cart, Rx upload, live cart, pickup/delivery | **Implemented** | `app/live-marketplace.tsx`, `lib/storefront-navigation.ts`, `lib/customer-cart.ts`, `app/customer-address-book.tsx`, `app/api/orders/route.ts`, `app/api/prescriptions/route.ts` | Homepage quick-search & `"Add in live cart"` handoff (`TF-010`) and `delivery_proof` (`TF-006`) resolved in Stage 1C; hardcoded delivery fee slabs (`TF-013`) & Playwright DOM E2E still open (`tests/customer-cart.test.mjs`, `tests/inventory-reservations.test.mjs`, `tests/stage1c-operational-workflows.test.mjs`) |
| `C-ORD-06` | Payment (Razorpay & COD) | **Partial** | `app/api/payments/razorpay/*`, `app/api/webhooks/razorpay/route.ts`, `app/api/orders/[id]/tracking/route.ts` | Partial & multi-step Razorpay refunds supported (`TF-004` resolved in Stage 1B); COD cash proof on deliver still pending (`SA-002`) (`tests/payment-lifecycle.test.mjs`) |
| `C-HIS-01`..`02` | Purchase history, reorder & GST invoice access | **Implemented** | `app/customer-order-history.tsx`, `app/api/customer/orders/*`, `app/api/customer/invoices/[id]/route.ts` | `tests/customer-order-history.test.mjs`, `tests/tax-invoice.test.mjs` |
| `C-REM-01` | Pill reminder (drug name, time/date, recurrence) | **Implemented** | `app/api/customer/safety/route.ts`, `lib/reminder-processing.ts`, `app/operations-centers.tsx` | Reminder outbox delivery (`TF-008` Stage 1A) and `update_reminder`/`delete_reminder` full CRUD (`TF-014` Stage 1C) resolved (`tests/reminder-processing.test.mjs`, `tests/stage1c-operational-workflows.test.mjs`) |
| `C-REM-02` | Refill/reorder reminder | **Partial** | `lib/refill-engine.ts`, `app/refill-center.tsx`, `app/api/refills/route.ts` | Direct Resend send bypasses outbox (`TF-008`) (`tests/refill-engine.test.mjs`) |

---

## 4. Admin Module Traceability (`14` Baseline Requirements — Wait: 40 + 17 + 14? Check exact breakdown!)
*(Self-check of baseline total: Vendor `V-*` = `V-REG` 14 + `V-LOGIN` 2 + `V-PRO` 8 + `V-ORD` 2 + `V-SALE` 1 + `V-STK` 6 + `V-PRD` 10 + `V-SUP` 3 + `V-MFR` 2 + `V-ALT` 2 + `V-RPT` 2 = **52**; Customer `C-*` = `C-REG` 5 + `C-LOGIN` 2 + `C-ORD` 7 + `C-HIS` 2 + `C-REM` 2 = **18**; Admin `A-*` = `A-REG` 3 + `A-CAT` 1 + `A-LED` 1 + `A-RPT` 4 + `A-EXP` 2 + `A-BAL` 1 + `A-DEL` 1 = **13**. `52 + 18 + 13 = 83` exact! Good catch verifying arithmetic!)*

| Req ID | Description | Status | Source Evidence | Missing / Gaps & Tests |
| --- | --- | --- | --- | --- |
| `A-REG-01`..`02` | List registrations + role/name/status/date filters | **Implemented** | `lib/admin-registrations.ts`, `app/api/admin/registrations/route.ts`, `app/admin-registration-list.tsx` | `tests/admin-registrations.test.mjs` |
| `A-REG-03` | View registered stores by location | **Implemented** | `lib/admin-store-map.ts`, `app/api/admin/stores/map/route.ts`, `app/admin-store-map.tsx` | `tests/admin-store-map.test.mjs` |
| `A-CAT-01` | Product categories governance | **Implemented** | `lib/category-governance.ts`, `lib/sequence.ts`, `app/api/admin/operations/route.ts`, `app/operations-centers.tsx` | Atomic sequence ID allocation (`TF-009` resolved in Stage 1B) (`tests/category-governance.test.mjs`) |
| `A-LED-01` | Store ledgers | **Partial** | `ledger_entries`, `supplier_payments`, `customer_credit_collections`, `chart_of_accounts`, `accounting_periods`, `journal_entries`, `journal_entry_lines`, `lib/gl-posting.ts`, `/api/vendor/gl/*`, `/api/admin/gl/*` | Stage 2B repaired subledger double-posting (`TF-020`), `GST_INPUT`/AP (`TF-022`), shrinkage (`TF-023`), capture vs delivery timing (`TF-024`), & IST dates (`TF-025`); **Stage 2C.1** implemented CoA (`76` seeded accounts), accounting periods, double-entry posting/reversal engine, DB immutability triggers (`0051`), & GL foundation APIs; **Stage 2C.2** remains to wire business workflows & opening balances (`P6-04`) |
| `A-RPT-01`..`04` | Stock (medicine/mfr) & Sales (date/medicine) reports | **Partial** | `lib/admin-reporting.ts`, `app/admin-operational-reports.tsx`, `app/api/admin/reports/*` | Stage 2B fixed free-unit stock valuation (`TF-023`), IST date grouping (`TF-025`), and tax-exclusive sales metrics (`TF-026`); CSV 100-row UI cap (`TF-012`) and XLSX/PDF formats remain open |
| `A-EXP-01`..`02` | Expense posting & date/head report | **Partial** | `lib/admin-expense.ts`, `lib/sequence.ts`, `lib/admin-reporting.ts`, `app/api/admin/reports/expenses/route.ts` | Atomic sequence ID (`TF-009` Stage 1B) & payment-mode Cash/Bank credit mapping (`TF-026` Stage 2B); expense head CoA normalization, edit/reversal, attachments, & CSV 100-row cap remain open |
| `A-BAL-01` | Balance sheet | **Missing** | GL storage foundation (`0051`, `lib/gl-posting.ts`) implemented in Stage 2C.1; Financial Statement screens explicitly deferred (`STAGE-2C.1-GL-FOUNDATION-IMPLEMENTATION-REPORT.md`) | Stage 2C.2 / 2C.3: business posting integration + Trial Balance, P&L, & Balance Sheet (`P6-08`) awaiting sign-off on `OD-01`–`OD-06` |
| `A-DEL-01` | Home delivery report | **Partial** | `lib/admin-reporting.ts`, `app/api/admin/reports/home-delivery/route.ts` | CSV 100-row UI cap (`TF-012`), COD cash proof absent (`SA-002`), internal private coord fallback (`SA-003`) |

---

## 5. Draft Multi-Branch Platform SRS (`docs/URMED_Developer_SRS.docx`) — `NEEDS CLARIFICATION`

`docs/URMED_Developer_SRS.docx` (Draft v1.0, `26 Nov 2026`, **61 IDs**: `51` requirements + `10` UAT scenarios) explicitly states it is unapproved and was authored without inspecting existing code. Its relationship to existing code is summarized below:

| SRS Domain | Requirement IDs | Alignment with Current Code | Classification |
| --- | --- | --- | --- |
| Multi-Branch SaaS Tenancy & RBAC | `TEN-01`..`06`, `RBAC-01` | Current schema is **single-store-per-vendor** (`vendors.id`); no `organizations`, `branches`, or cross-branch RBAC exists. (`RBAC-01` single-store subroles exist via `vendor_staff`.) | **NEEDS CLARIFICATION** (Requires stakeholder approval before multi-branch refactor) |
| Inter-Branch Stock Transfers | `TRF-01`, `TRF-02` | Completely absent (no branch transfer orders/dispatches/receipts). | **Missing / NEEDS CLARIFICATION** |
| Cashier Shifts & Offline POS Sync | `POS-05`, `REL-03` | No cashier shift open/close/cash-drawer reconciliation (`POS-05`) or browser IndexedDB offline queueing (`REL-03`). (`POS-01`..`04` FEFO online-connected counter POS exists.) | **Missing / NEEDS CLARIFICATION** |
| Loyalty / Wallet / Family Profiles | `CRM-02` | Absent (only single-profile `account_profiles` + reminders exist). | **Missing / NEEDS CLARIFICATION** |
| SaaS Subscriptions & Settlements | `ADM-01`, `FIN-03` | Absent (`FIN-03` bank details encrypted & stored, no Razorpay Route/payout splits or subscription billing). | **Missing / NEEDS CLARIFICATION** |
| PostgreSQL Target, Tax History, Backups | `FIN-02`, `OPS-01`, `SEC-01`..`04`, `REL-01`..`02` | D1 SQLite currently (`database migration` targeted in Objective #7); no effective-dated GST rule engine (`FIN-02`); `backup_runs` table exists without automated export job (`OPS-01`). | **Partial / Roadmap Target** |
| Core Pharmacy Modules (`PRD`, `INV`, `PUR`, `RX`, `ORD`, `PAY`, `DEL`, `CMP`, `RPT`, `CRM-01`) | `PRD-01`..`03`, `INV-01`..`05`, `PUR-01`, `RX-01`..`03`, `ORD-01`..`04`, `PAY-01`, `DEL-01`, `CMP-01`..`02`, `RPT-01`..`02`, `CRM-01` | Largely implemented at **single-store level**, subject to `TF-001`..`TF-014` and `SA-001`..`SA-004` findings. | **Partial (Single-Store Implemented)** |
