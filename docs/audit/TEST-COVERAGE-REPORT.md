# URMED — Test Coverage & Verification Report

*(Updated after **Stage 2C.2A GL Foundation Hardening** on `2026-11-27`.)*

---

## 1. Test Suite Inventory

| Test Category | Location | Files | Subtests / Scope | Execution Prerequisites |
| --- | --- | ---: | ---: | --- |
| Unit Tests (`npm run test:unit`) | `tests/*.test.mjs` | **73** | **331** executed subtests | Node `>=22.13.0` (`--experimental-strip-types`, `node:sqlite`), plus `npm run build` (`dist/server/index.js`) |
| — Pure Static / Source Inspection & Domain Tests | `tests/*.test.mjs` | 73 | Includes **Stage 2C.2A `tests/stage2c2a-gl-hardening.test.mjs`**, Stage 2C.1 `stage2c1-gl-foundation`, Stage 2B `stage2b-financial-correctness`, Stage 1C `stage1c-operational-workflows`, Stage 1B `stage1b-authorization` & `sales-returns`, and `sqlite`/`dist/` checks | Build artifact required for `rendered-html`, `product-master`, `product-alternates` |
| End-to-End Worker Integration Suite (`npm run test:integration`) | `tests/integration/phase0-api.integration.test.mjs` + `fixtures/phase0.sql` | 1 (`3,200+` lines) | **25** end-to-end Miniflare scenarios against local D1 & R2 | Node `>=22.13.0`, Git Bash / Bash, `node_modules` installed |

---

## 2. Verified Stage 2C.2A Execution Results (`Node v22.23.5`, `npm ci` Complete)

Full Stage 2C.2A details appear in `docs/audit/STAGE-2C.2A-IMPLEMENTATION-REPORT.md`; earlier baseline and Stage 1A/1B/1C/2A/2B/2C.1 reports remain documented in `BASELINE-VERIFICATION-REPORT.md`, `STAGE-1A-OUTBOX-IMPLEMENTATION-REPORT.md`, `STAGE-1B-FINANCIAL-SECURITY-IMPLEMENTATION-REPORT.md`, `STAGE-1C-OPERATIONAL-WORKFLOWS-REPORT.md`, `STAGE-2A-ACCOUNTING-AUDIT-REPORT.md`, `STAGE-2B-FINANCIAL-CORRECTNESS-IMPLEMENTATION-REPORT.md`, and `STAGE-2C.1-GL-FOUNDATION-IMPLEMENTATION-REPORT.md`.

| Check | Command | Outcome | Scope / Notes |
| --- | --- | --- | --- |
| **TypeScript** | `npx tsc --noEmit` | **PASS** (`exit 0`) | `0` type errors under `strict: true` |
| **ESLint** | `npm run lint` | **PASS** (`exit 0`) | `eslint-config-next/core-web-vitals` + `typescript` (`0` errors, `0` warnings) |
| **Production Build** | `npm run build` | **PASS** (`exit 0`) | All 5 Vite/Vinext RSC/SSR/client environments + `validate-artifact.sh` |
| **Artifact Validation** | `npm run validate:artifact` | **PASS** (`exit 0`) | Confirmed `DB`, `BUCKET`, `ASSETS`, all `53` migrations (`0000`–`0052`), and **4** cron triggers |
| **Unit Tests** | `npm run test:unit` | **PASS (`331 / 331`, `exit 0`)** | All `73` files (`0` fail, `0` skipped, `0` cancelled), including `tests/stage2c2a-gl-hardening.test.mjs` |
| **Integration Tests** | `npm run test:integration` | **PASS (`25 / 25`, `exit 0`)** | All `53` D1 migrations + repeat idempotency + all `25` Miniflare HTTP/D1/R2 & Worker scheduled-cron scenarios passed (including Stage 2C.2A closed-period reopen guard, `1120` `cod_rider` validation, & D1 immutability triggers) |

---

## 3. Coverage Mapping by Module

| Functional Domain | Unit Tests? | Integration Suite? | Key Gaps Identified |
| --- | --- | --- | --- |
| Auth, Roles & Admin Access Guards | Yes (`admin-authorization`, `test-auth`, `account-access`, `protected-role-routes`, `identity-conflicts`, `identity-verification`, `onboarding-resume`) | Yes (`phase0-api.integration.test.mjs`) | Real Supabase network OAuth/OTP roundtrips mocked/stubbed; customer email return (`/customer` with `detectSessionInUrl: false`) untested E2E. |
| Vendor Onboarding, Location Privacy, Compliance | Yes (`vendor-registration`, `vendor-profile`, `vendor-public-location`, `location-privacy`, `bank-account-review`, `vendor-compliance-review`, `stage1b-authorization`) | Yes (`401`/`403`/`404` negative RBAC checks on `vendor/operations`, `payments/razorpay/refund`, `documents/[id]`) | Live provider OTP/storage antivirus scanner (`SA-001`) pending. |
| Product Master, Manufacturers, Alternates, Taxonomy | Yes (`product-master`, `product-variant-model`, `manufacturer-governance`, `product-alternates`, `dosage-form-taxonomy`, `category-governance` concurrency) | Yes (concurrent category creates verified) | Requires `npm run build` first for `product-master` & `product-alternates` packaged-route assertions. Barcode, UOM conversions, MRP/ceiling price enforcement absent. |
| Online Ordering, FEFO & Reservations | Yes (`inventory-reservations`, `order-workflow`, `order-workflow-authorization`, `order-controls`, `customer-cart`, `customer-order-history`) | Yes | Hardcoded delivery fees (`0`/`2500`/`3900` paise) not parameterized. |
| Payments & Razorpay Webhooks | Yes (`payment-lifecycle` `0042` & `0049` partial/multi-refund triggers, `razorpay-webhook-body-limit`) | Yes (mocked Razorpay full + multi-step partial refunds & webhook reconciliation) | Live Razorpay sandbox E2E untested in local CI. |
| Offline Counter POS & Sales Returns | Yes (`offline-pos`, `sales-returns` discount/GST cumulative pro-ration & triggers, **`stage1c-operational-workflows`**) | Yes (Discounted POS cumulative returns, online delivered returns, **POS Rx `usedInSaleId` capture tracking**) | Sales return UI `sourceId` numeric input remains minor UX follow-up. |
| Procurement, Suppliers & Stock Reconciliation | Yes (`purchase-lifecycle`, `purchase-order-lifecycle`, `purchase-api-regressions`, `vendor-supplier-directory`, `inventory-adjustments`, `stage2b-financial-correctness`) | Yes (including GST PO, supplier payments & `409` overpayment checks) | Well covered for SQLite; PostgreSQL MVCC concurrency untested until PostgreSQL migration stage. |
| Tax Invoices, Expenses & Accounting | Yes (`tax-invoice`, `admin-expense-atomicity` concurrent sequence allocation, `stage2b-financial-correctness`, `stage2c1-gl-foundation`, **`stage2c2a-gl-hardening`**) | Yes (Concurrent expense creation + Stage 2B return/refund/AP/AR/GST-split + Stage 2C.1 GL CoA/period/journal/reversal/immutability/RBAC + **Stage 2C.2A closed-reopen/1120/trigger hardening**) | **Remaining Stage 2C.2 / 2C.3 GL work (`TF-021` / `A-BAL-01`):** Operational transaction wiring into `lib/gl-posting.ts`, opening equity balance cutover, COD rider cash custody (`SA-002`), and Trial Balance / P&L / Balance Sheet statements. |
| Notifications, Outbox, Reminders & Refills | Yes (`notification-preferences`, `transactional-email-outbox`, `reminder-processing`, `vendor-inventory-alerts`, `vendor-notification-lifecycle`, `refill-engine`, **`stage1c-operational-workflows`**) | Yes (scheduled outbox cron, transient 503 retry, reminders, repeated Rx reviews, **admin outbox `GET`/`POST` retry & `update_reminder`/`delete_reminder` CRUD**) | Live Resend API domain delivery mocked in Miniflare. |
| Documents, R2 Storage & Security | Yes (`document-upload-hardening`, `document-access`, `security-headers`, `admin-data-minimization`, `stage1b-authorization`, **`stage1c-operational-workflows`**) | Yes (including unauthenticated `401` metadata check & **`delivery_proof` upload/attach/download/409 overwrite guard**) | No external malware scanner configured or tested (`SA-001`, magic-byte content validation only). |
| UI Components & Storefront | Static source + pure helper checks (`p7-ui-accessibility-privacy`, `production-demo-removal`, `rendered-html`, `public-error-boundary`, **`stage1c-operational-workflows`**) | No (no Playwright / browser E2E) | Storefront controls wired via `lib/storefront-navigation.ts` (`TF-010`), but live React/DOM browser E2E tests (Playwright) remain absent. |

---

## 4. Major Testing Gaps Summary

1. **Zero Browser / DOM UI E2E Tests**: Missing Playwright coverage for live React/DOM interactions (`app/page.tsx`, customer verification return, multi-vendor checkout, file picker flows).
2. **No External Malware Scanner Tests (`SA-001`)**: `POST /api/documents` validates extensions, MIME types, and magic bytes (`content_validated`), without a real antivirus engine.
3. **Pre-Build Coupling in `npm run test:unit`**: `tests/rendered-html.test.mjs`, `tests/product-alternates.test.mjs`, and `tests/product-master.test.mjs` read/import `dist/server/index.js` synchronously, requiring `npm run build` before `npm run test:unit`.
4. **No PostgreSQL Integration Harness**: All DB tests depend on SQLite (`node:sqlite` / Miniflare D1).
5. **External Provider Sandboxes**: Real Resend, Razorpay, Supabase, and Twilio networks remain mocked in local automated runs.
