# URMED (URMedApp) — Application Overview

**Assessment Date:** 2026-11-27  
**Repository:** `d:\Dhatree\URMedApp` (`https://github.com/dhatreehealthcare-creator/URMedApp`)  
**Assessment Mode:** Read-only discovery and technical/functional assessment (no application code, configuration, schema, or migration files modified).

---

## 1. Executive Summary

URMedApp (`URMED Pharmacy & Medicine Delivery`) is a Next.js App Router + Cloudflare Workers (via Vinext) pharmacy marketplace, retail/counter POS, procurement, regulatory compliance, and local delivery platform designed for Indian retail pharmacies.

The repository represents an **active mid-build codebase** evolved across multiple implementation phases (`Phase 0` through `Phase 7` in `docs/REQUIREMENTS_GAP_ANALYSIS_AND_IMPLEMENTATION_ROADMAP.md`) starting from a Vite/Vinext Cloudflare D1 starter (`examples/d1/`) plus a recovered legacy MySQL backup (`scripts/import-urmed-backup.mjs`, seeded in `drizzle/0001`–`0022`). Over 27 functional SQL migrations (`0000`, `0023`–`0048`) and 62 API route files (`95` HTTP handlers) have been built, alongside `18` App Router page files (`app/**/page.tsx`) and `73` Drizzle `sqliteTable` tables.

However, **important gaps remain** between documented requirements, recent partial features (such as the transactional email outbox added in migration `0048`), the newly drafted multi-branch SaaS SRS (`docs/URMED_Developer_SRS.docx`, Draft v1.0 dated 26 Nov 2026), and production readiness for PostgreSQL migration.

---

## 2. Technology Stack (Verified in `package.json`, `tsconfig.json`, `vite.config.ts`)

| Layer | Technology / Version | Notes |
| --- | --- | --- |
| Runtime | Cloudflare Workers (`worker/index.ts`), `nodejs_compat`, Node engine `>=22.13.0` | Host inspected on Windows with Node `v20.20.2`; `node_modules` absent |
| Framework | Next.js `16.2.6` + React `19.2.6` + **Vinext `0.0.50`** + Vite `8.0.13` | Built via `vite build` / Vinext (`build/sites-vite-plugin.ts`) |
| Language | TypeScript (`strict: true`, `noEmit: true`, `allowImportingTsExtensions: true`) | `.ts`/`.tsx` modules; ESM test runner relies on `--experimental-strip-types` |
| Database & ORM | Cloudflare D1 (SQLite) + Drizzle ORM `0.45.2` (`sqlite-core`) / Drizzle Kit `0.31.10` | `db/schema.ts` (73 tables); runtime queries use raw D1 SQL (`db/d1.ts`) rather than Drizzle query builder |
| Object Storage | Cloudflare R2 (`BUCKET` binding via `db/storage.ts`) | Prescriptions, drug licences, pharmacist certs, POs |
| Authentication | Supabase Auth (`@supabase/supabase-js` `^2.112.2`) + Test Auth (`lib/test-auth.ts`) | Host-gated test auth for `test`/`local`/`integration` hosts only |
| Payments | Razorpay (Checkout + HMAC-SHA256 verification + Webhook + Refund API) | `lib/razorpay.ts`, `lib/payment-lifecycle.ts`, `lib/bounded-request-body.ts` |
| Email | Resend API (`lib/resend.ts`) + partial outbox (`lib/transactional-email-outbox.ts`) | Outbox cron/worker dispatch not yet wired in `worker/index.ts` or `vite.config.ts` |
| Documents & PDF | `pdf-lib` `^1.17.1` + print HTML fallback (`lib/tax-invoice.ts`) | GST tax invoices and customer receipts |
| Maps & Icons | `leaflet` `^1.9.4` (consent-gated OSM tiles in `app/geo-location-picker.tsx`), `lucide-react` `^0.468.0` | Admin store map uses tile-free SVG/coordinate visualization (`app/admin-store-map.tsx`) |
| Tooling | Wrangler `4.92.0`, Miniflare `4.20260515.0`, ESLint `9` (`eslint-config-next`) | Build/start/lint scripts wrap `bash scripts/*.sh` |

---

## 3. Codebase Footprint (Verified Counts)

| Artifact Category | Count | Location |
| --- | ---: | --- |
| App Router Pages (`page.tsx`) | 18 | `app/**/page.tsx` |
| App Shared/Client/UI Files | 46 | `app/*.tsx`, `app/*.ts`, `app/*.css` |
| Backend API Route Files (`route.ts`) | 62 | `app/api/**/route.ts` |
| Exported API HTTP Handlers | 95 | `GET`, `POST`, `PATCH`, `DELETE` across `app/api/**/route.ts` |
| Shared Domain/Lib Modules | 70 | `lib/*.ts` |
| Database Tables (`db/schema.ts`) | 73 | `db/schema.ts` |
| Drizzle SQL Migrations | 49 | `drizzle/0000`–`0048` (27 functional/schema + 22 seed SQL files) |
| Database Triggers | 97 | `drizzle/0024`–`0048` |
| Database Views | 3 distinct (4 DDL definitions) | `sellable_inventory` (0024, 0030), `inventory_alerts`, `vendor_compliance_summary` |
| Cloudflare Cron Triggers (Configured) | 3 | `lib/scheduled-job-config.ts`, `vite.config.ts`, `worker/index.ts` (4th outbox cron defined in `lib/` only) |
| Unit Test Files | 66 (`315` `test()`/`it()` cases) | `tests/*.test.mjs` |
| Integration Test Suite | 1 (`2,140` lines) | `tests/integration/phase0-api.integration.test.mjs` + `fixtures/phase0.sql` |

---

## 4. User Roles & Operational Portals

1. **Public / Customer (`role: "customer"`)**:
   - Storefront catalog (`/`) with public medicine/store discovery (`GET /api/catalog`, redacted private vendor addresses).
   - Customer portal (`/customer`, `/customer/login`, `/customer/forgot-password`, `/customer/reset-password`, `/customer/sign-out`, `/customer/verification-pending`): profile verification (email + OTP phone), saved geo-tagged addresses, cart & multi-vendor checkout, prescription upload, Razorpay/COD payment, order history, tax invoice/receipt PDF/HTML, refill & pill reminders, DPDP data consents, and notification preferences.
2. **Pharmacy Vendor (`role: "vendor"` + RBAC sub-roles via `vendor_staff`)**:
   - Sub-roles implemented in `lib/vendor-access.ts`: `owner`, `pharmacist`, `inventory_manager`, `counter_staff`, `delivery_coordinator`.
   - Onboarding & compliance portal (`/vendor`, `/vendor/login`, `/vendor/registration/status`, `/vendor/verification-return`, `/vendor/verification-return/problem`, plus auth subroutes): verified email + OTP phone, drug licence upload (Forms 20/21/20B/21B/20F/21F), pharmacist verification, encrypted settlement bank details (`AES-GCM`), published public pickup/service location.
   - Operations workspace: Governed Product Master submissions, Manufacturer & Product Alternate proposals, Supplier directory, Purchase lifecycle (PO -> Approve -> GRN Receive -> Stock Ledger), Physical Stock Counts & Adjustments, Supplier Returns (debit notes), Online Order Queue & Prescription Review, Offline Counter POS (FEFO allocation + OTC/Rx + GST invoice), Sales Returns (credit notes), Cold-chain temperature logging, Statutory Register (Schedule H/H1/X), Inventory Alert Inbox.
3. **Delivery Agent (`role: "delivery"`)**:
   - Rider dashboard (`/delivery`): assignment queue, live browser geolocation tracking (capped freshness/accuracy/rate limit in `lib/delivery-location.ts`), pickup/transit/delivery progression, COD collection mark-on-deliver.
4. **Platform Administrator (`role: "admin"`)**:
   - Admin governance console (`/admin`): vendor compliance review (licences, pharmacists, encrypted bank reveal & approval), user/vendor registration directory, store geo map, Product Master / Manufacturer / Product Alternate / Category governance, operational reports (sales, stock, expenses, home delivery + CSV export), double-entry expense posting, delivery rider dispatch, expired reservation recovery inspection, reminder batch trigger, e-invoice/compliance governance metrics.

---

## 5. Document Landscape Observed

| Document | Path | Role & Status |
| --- | --- | --- |
| Baseline Gap Analysis & Roadmap | `docs/REQUIREMENTS_GAP_ANALYSIS_AND_IMPLEMENTATION_ROADMAP.md` | Authoritative baseline tracker derived from `urmed (1).docx` + Phases 0–7 (last updated `2026-08-13`, slightly lags migration `0048`). |
| Legacy Requirements Spec | `docs/urmed (1).docx` | Original Vendor (`V-*`), Customer (`C-*`), Admin (`A-*`) module specification. |
| **Multi-Tenant Platform SRS (NEW)** | `docs/URMED_Developer_SRS.docx` | Draft v1.0 (`26 Nov 2026`). Explicitly states *"Draft for product-owner approval... No existing source code or application was inspected"*. Introduces Multi-Branch Tenancy (`TEN-*`), Inter-Branch Transfers (`TRF-*`), Cashier Shifts (`POS-05`), Loyalty/Wallet (`CRM-02`), SaaS Subscriptions (`ADM-01`), etc. |
| Architecture & Governance Specs | `docs/ACCOUNT_IDENTITY_SOURCE_OF_TRUTH.md`, `IDENTITY_VERIFICATION_AND_VENDOR_ONBOARDING.md`, `PRODUCTION_PROVIDER_AND_RELEASE_CONFIGURATION.md`, `GOVERNED_PRODUCT_MASTER.md`, `GOVERNED_PRODUCT_ALTERNATES.md`, `DOSAGE_FORM_TAXONOMY.md`, `MANUFACTURER_GOVERNANCE_AND_MERGE.md`, `NOTIFICATION_CHANNEL_POLICY.md`, `PRODUCT_VARIANT_MODEL_AND_0038_MIGRATION.md`, `SCHEDULED_REMINDER_PROCESSING.md` | Targeted design specifications covering Phases 1–5 & 7. |
| Starter Example | `examples/d1/` | Leftover Vinext D1 starter sample (`notes` table/API), unused by production routing. |
