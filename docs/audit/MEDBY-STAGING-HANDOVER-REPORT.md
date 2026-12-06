# Medby — Complete Staging Implementation & Deployment Readiness Report

**Date:** 6 December 2026 (Asia/Kolkata)  
**Branch:** `codex/dhatree-staging` (uncommitted working changes preserved alongside `docs/audit/URMED-STAGING-MASTER-01.md` and `docs/audit/evidence/`)  
**Target Staging URL:** `https://staging.medby.in`  
**Target Stack:** Cloudflare Worker `urmed-staging-d1` (Dhatree account `7125383accf0a72f7447e8da728bf176`), D1 `urmed-staging-db` (`4b22145b-b702-4094-be5e-567916d55a7f`), Supabase `medby-staging-free` (`https://uefgmknvdgqaroxmogio.supabase.co`), private bucket `medby-staging-documents`, `URMED_USE_POSTGRES="0"`, `gl_enabled=0`, `triggers.crons=[]`.

---

## 1. Executive Summary

End-to-end engineering work for Medby Customer Discovery/Comparison/Clinical-Info/Rx workflows and Vendor Multi-Branch Inventory/PO OCR/Stock Ledger workflows has been implemented across database migrations (D1 + PostgreSQL parity), backend domain services and HTTP APIs, Next.js/Vinext UI components, security headers, and automated unit + Miniflare integration tests.

- **Local Implementation & Verification:** **COMPLETE** (`tsc --noEmit`, ESLint with `0` errors, production Vinext build + `validate:artifact`, `validate-local-migrations.mjs` across `60` migrations, `39`-file free-staging migration package, `wrangler deploy --config dist/server/wrangler.free-staging.dhatree.medby.domain.json --dry-run`, and **32/32** full-stack Miniflare D1/R2 HTTP integration scenarios all pass after the last code/test edit; `npm run test:unit` passes **407/409** with **1** skipped PG bootstrap test and **1** failure caused solely by no local PostgreSQL server running on `127.0.0.1:55432`).
- **Remote Cloudflare Dhatree Deployment (`https://staging.medby.in`):** **DEPLOYED & SMOKE-VERIFIED** — Wrangler authenticated under Dhatree account `7125383accf0a72f7447e8da728bf176` (`dhatreehealthcare@gmail.com`) via `XDG_CONFIG_HOME=C:\Users\kiran\.wrangler-dhatree`; `0059_medby_phase2_phase3_staging.sql` applied cleanly (`56` commands, `0` pending migrations, `0` FK violations); Worker `urmed-staging-d1` deployed as version **`89d63b3d-fc3d-452e-bea7-b7fdc88176ba`** serving both `https://staging.medby.in` and `https://urmed-staging-d1.dhatreehealthcare.workers.dev`. Note that `urmed-staging-db` currently contains only the 4 synthetic `account_profiles` and 3 pending/inactive synthetic `products` (0 vendors/branches, `0` GL cutover configs, `0` journal entries), and customer write OTP remains intentionally active (`phone_verified = 0`).

---

## 2. Repository & Architecture Audit Findings

- **Runtime & Framework:** Next.js compiled via `vinext` into `dist/server/index.js` + `dist/client/`, targeting Cloudflare Workers (`compatibility_date: 2026-05-15`, `nodejs_compat`).
- **Dual-Database Adapter (`withDomainDb`):** Default runtime uses Cloudflare D1 (`URMED_USE_POSTGRES="0"`). All new schema and query modules maintain PostgreSQL parity (`db/pg/0006_medby_phase2_phase3_staging.sql`, `db/schema.ts`, `isPgClient` / `isPgQueryable` branches, plus `hasTableColumn` guards where existing unit-test mocks use partial tables).
- **Private Storage & Document Security:** Documents (`prescription`, `offline_prescription`, `purchase_order_document`, `product_image`, delivery proof, licences) store metadata in D1 (`stored_documents`) with binary payloads in private Supabase Storage (`medby-staging-documents` on free staging) or R2 (local/integration). Downloads use strict owner/tenant RBAC in `lib/document-access.ts` and `app/api/documents/[id]/route.ts`, returning `404` on unauthorized cross-tenant lookups to prevent ID enumeration.
- **Guardrails Preserved:** Zero cron triggers on free staging (`triggers.crons: []`), zero paid R2/Images/SMS dependencies, `URMED_USE_POSTGRES="0"`, `gl_enabled=0`, `journal_entries=0`, and mandatory customer email + phone verification preserved for transactional writes.

---

## 3. Requirement Traceability Matrix Status

Full Phase 1 baseline matrix was authored in [MEDBY-PHASE1-AUDIT-TRACEABILITY.md](file:///d:/Dhatree/URMedApp/docs/audit/MEDBY-PHASE1-AUDIT-TRACEABILITY.md). Final status after Phase 2–6 implementation:

| Area | Implemented Behavior | Verification Scope |
|---|---|---|
| **Customer Brand + Composition Search & Autocomplete** | Brand (`normalized_name`, `normalized_trade_name`, `normalized_generic_name`) + salt/composition (`composition`, `product_ingredients`) search, exact brand ranking priority, autocomplete suggestions (`GET /api/catalog/suggest`), PIN-code availability filter, MRP/selling/unit price, Pack Size, Marketer, Release Type, Dosage Form, Upload Rx CTA (`app/page.tsx`, `app/api/catalog/route.ts`, `lib/customer-catalog.ts`). | Unit (`tests/medby-customer-catalog-rx.test.mjs`) + Miniflare HTTP (`test:integration:built`). |
| **Medicine Detail, Clinical Info & Comparison Engine** | Dedicated detail page `/medicines/[id]` + `GET /api/catalog/[id]` (`app/medicines/[id]/page.tsx`, `app/medicine-detail-client.tsx`). Displays per-ingredient strengths, dosage form, route, release type, marketer, MRP/selling/unit price, structured clinical info, clinical review status (`needs_review`/`reviewed`), and exact-match Verified Alternatives sorted ascending by unit price with `% cheaper` / `% costlier`, `"No verified alternatives found."` empty state, and `automaticSubstitution: false`. | Unit + Miniflare HTTP (`/api/catalog/[id]`, `/medicines/[id]`). |
| **Customer Prescription Upload, Camera Capture & Pharmacist Review** | `Permissions-Policy: camera=(self)` (`lib/security-headers.ts`), desktop webcam (`getUserMedia`) + mobile `capture="environment"` fallback, inline pre-submit and post-upload JPG/PNG/PDF preview, pre-review replacement for both `uploaded` and `clarification_required`, customer status labels (`Under Review`, `Clearer Copy Required`, `Reviewed`), pharmacist structured `product_id` mapping, and confirmed medicines cart handoff (`app/prescription-center.tsx`, `app/api/prescriptions/route.ts`, `app/api/prescriptions/[id]/review/route.ts`). | Unit + security header tests + local D1 tests. Hosted SMS OTP write-gate on `staging.medby.in` remains intentionally active (`phone_verified = 0`). |
| **Vendor Multi-Branch Stock Architecture** | `vendor_branches` & `vendor_branch_pincodes`, branch CRUD/switching (`app/api/vendor/branches/route.ts`, `app/vendor-branch-manager.tsx`), staff-to-branch scoping, branch isolation in `lib/vendor-branches.ts`, and `branch_id` propagation across inventory, purchases, orders, POS, sales returns, supplier returns, and stock adjustments. | Unit (`tests/medby-vendor-branch-po-ocr.test.mjs`) + Miniflare HTTP cross-vendor `404` & `403` isolation checks. |
| **PO Document Upload, Worker-Safe OCR & Physical Receipt** | Added `purchase_order_document` & `product_image` document purposes; built free-tier Worker-safe PDF text stream parser & invoice/PO parser + catalogue matcher + pack-to-unit calculation (`orderedPackCount * unitsPerPack`) + partial receipt (`partially_received`) + duplicate invoice protection + physical qty confirmation UI (`lib/purchase-ocr.ts`, `app/api/purchases/ocr/route.ts`, `app/vendor-purchase-upload.tsx`, `lib/purchase-lifecycle.ts`). | Unit + Miniflare HTTP (`POST /api/documents`, `POST /api/purchases/ocr`). |
| **Immutable Stock Movement Ledger** | Added `branch_id`, `quantity_before`, `batch_number` to `stock_ledger`, append-only immutability preserved, chronological inspection endpoint `GET /api/inventory/ledger` (`app/api/inventory/ledger/route.ts`), populated across purchase receipts, online reservations/completions/releases, POS sales, customer returns, supplier returns, and manual adjustments. | Unit + Miniflare HTTP (`GET /api/inventory/ledger`). |

---

## 4. Database & Migration Changes Implemented

- **SQLite / D1 (`drizzle/0059_medby_phase2_phase3_staging.sql` + `drizzle/meta/_journal.json` idx `59`):**
  - Added `vendor_branches`, `vendor_branch_pincodes`, `product_ingredients`, `product_clinical_info`.
  - Additive columns on `products` (clinical/pack/route/release/marketer/trade/image metadata), `pharmacy_inventory` (`branch_id`), `purchase_orders` / `purchase_receipts` / `purchase_order_items` / `purchase_receipt_items` (`branch_id`, `source_document_id`, `ocr_extracted_json`, `ordered_pack_count`, `units_per_pack`, `received_pack_count`, `pack_label`, `discount_paise`), `offline_sales` / `orders` / `sales_returns` / `supplier_returns` (`branch_id`), `stock_ledger` (`branch_id`, `quantity_before`, `batch_number`), and `vendor_staff` (`branch_id`). (`prescription_items.product_id` already existed from `0024_public_lilith.sql`.)
- **PostgreSQL Parity (`db/pg/0006_medby_phase2_phase3_staging.sql`, `db/schema.ts`, `scripts/pg-bootstrap.mjs`):**
  - Mirror tables, constraints, and additive columns kept in lockstep with D1 migration `0059`.
- **Free Staging Packaging (`scripts/prepare-free-staging-migrations.mjs`, `tests/free-staging-preparation.test.mjs`):**
  - Updated to enforce `60` source migrations (`0000`–`0059`) yielding **`39`** synthetic staging migrations under `dist/free-staging-drizzle/`.

---

## 5. Implemented Backend Modules, API Routes, and UI Components

### Modified Tracked Files (32 paths)
- `app/api/catalog/route.ts`, `app/api/documents/route.ts`, `app/api/inventory/route.ts`, `app/api/orders/route.ts`, `app/api/prescriptions/route.ts`, `app/api/prescriptions/[id]/review/route.ts`, `app/api/purchases/route.ts`
- `app/page.tsx`, `app/prescription-center.tsx`, `app/procurement-center.tsx`, `app/requirements-portal.tsx`, `app/globals.css`
- `db/schema.ts`, `drizzle/meta/_journal.json`, `docs/audit/URMED-STAGING-MASTER-01.md`
- `lib/document-access.ts`, `lib/inventory-adjustments.ts`, `lib/inventory-reservations.ts`, `lib/offline-pos.ts`, `lib/payment-lifecycle.ts`, `lib/purchase-lifecycle.ts`, `lib/sales-returns.ts`, `lib/security-headers.ts`, `lib/storefront-navigation.ts`, `lib/supplier-returns.ts`
- `scripts/pg-bootstrap.mjs`, `scripts/prepare-free-staging-config.mjs`, `scripts/prepare-free-staging-migrations.mjs`
- `tests/free-staging-preparation.test.mjs`, `tests/integration/phase0-api.integration.test.mjs`, `tests/manufacturer-governance.test.mjs`, `tests/security-headers.test.mjs`

### New Modules, Routes, Migrations, and Tests
- `lib/customer-catalog.ts`, `lib/vendor-branches.ts`, `lib/purchase-ocr.ts`
- `app/api/catalog/suggest/route.ts`, `app/api/catalog/[id]/route.ts`, `app/api/vendor/branches/route.ts`, `app/api/inventory/ledger/route.ts`, `app/api/purchases/ocr/route.ts`
- `app/medicines/[id]/page.tsx`, `app/medicine-detail-client.tsx`, `app/vendor-branch-manager.tsx`, `app/vendor-purchase-upload.tsx`
- `drizzle/0059_medby_phase2_phase3_staging.sql`, `db/pg/0006_medby_phase2_phase3_staging.sql`
- `docs/audit/MEDBY-PHASE1-AUDIT-TRACEABILITY.md`, `tests/medby-customer-catalog-rx.test.mjs`, `tests/medby-vendor-branch-po-ocr.test.mjs`

---

## 6. Test Coverage & Exact Verification Results

All checks below ran after the final edit:

| Check / Command | Exact Result | Notes |
|---|---|---|
| `node node_modules/typescript/bin/tsc --noEmit` | **Passed** (`exit 0`) | Zero TypeScript errors. |
| `npm run lint` | **Passed** (`exit 0`) | `0` errors, `3` warnings (`app/protected-role-route.tsx:40`, `app/vendor-setup.tsx:266`, `lib/inventory-adjustments.ts:136`). |
| `npm run build` (`scripts/build-verified.sh`) | **Passed** (`exit 0`) | Built `dist/server/index.js` + `dist/client/` assets. |
| `npm run validate:artifact` | **Passed** (`exit 0`) | Verified Worker handlers, D1 migrations, assets, and bindings. |
| `node scripts/validate-local-migrations.mjs` | **Passed** (`exit 0`) | `{"migrations":60,"firstApplied":60,"repeatApplied":0,"manufacturerState":3500,"manufacturerAliases":3500,"manufacturerAudit":1}`. |
| `node scripts/prepare-free-staging-migrations.mjs` | **Passed** (`exit 0`) | `Verified 39 synthetic free-staging migrations`. |
| `node scripts/prepare-free-staging-config.mjs` | **Passed** (`exit 0`) | Rendered `dist/server/wrangler.free-staging.dhatree.medby.domain.json` (`urmed-staging-d1`, `staging.medby.in`, `workers_dev=true`, `preview_urls=false`, `triggers.crons=[]`, zero R2/Images/PG). |
| `npx wrangler deploy --config dist/server/wrangler.free-staging.dhatree.medby.domain.json --dry-run` | **Passed** (`exit 0`) | Total upload `7333.66 KiB / gzip: 1496.97 KiB` across 31 ESM modules + 58 client assets. |
| `npm run test:integration:built` | **Passed** (`exit 0`) | All **32/32** scenarios in isolated Miniflare D1/R2 runtime passed (including `Medby Phase 2 & 3 HTTP APIs` + `post-run D1 and R2 inspection proves transactional side effects`). |
| `npm run test:unit` | **407 passed, 1 skipped, 1 failed** | Single failure: `tests/admin-sales-report-returns.test.mjs:154` (`ECONNREFUSED 127.0.0.1:55432` — no local PostgreSQL running on `55432`). Skipped: `tests/pg-bootstrap-schema.test.mjs` (`URMED_PG_BOOTSTRAP_URL` unset). All D1/Medby/security/free-staging/governance tests passed. |
| Live HTTPS & remote D1 check on `https://staging.medby.in` | **Deployed & Smoke-Verified** | Worker version **`89d63b3d-fc3d-452e-bea7-b7fdc88176ba`** (`urmed-staging-d1`). Remote D1 `urmed-staging-db`: `migrations=39`, `0` pending, `PRAGMA foreign_key_check=[]`, `products=3` (`pending`, `active=0`), `profiles=4`, `vendors=0`, `branches=0`, `cutoverConfigs=0`, `journals=0`. HTTPS: `GET /` `200`, `GET /medicines/1` `200`, `GET /api/runtime` `200` (`stage="staging"`), `GET /api/catalog?limit=5` `200` (`returned=0`), `GET /api/catalog/suggest?q=synthetic` `200`, `GET /api/catalog/1` `404`, unauthenticated `GET /api/vendor/branches` `401`, `GET /api/inventory/ledger` `401`, `POST /api/purchases/ocr` `401`, `GET /api/admin/reports/sales` `401`, `POST /api/auth/local-test-login` `404`; `Permissions-Policy: camera=(self)`. |

---

## 7. Security & Permission Review

- **Tenant & Branch Isolation:** Vendor branches, branch PIN codes, purchase orders, OCR parsing (`documentId` + `vendorId`), stock ledger queries, and PO uploads enforce authenticated vendor ownership and fail closed with `403`/`404` for customers or rival vendors.
- **Cross-Tenant Document Protection:** `app/api/documents/[id]/route.ts` enforces server-side RBAC and returns `404` for unauthorized document IDs (verified in Miniflare HTTP integration tests for `purchase_order_document`).
- **Camera Permissions:** `lib/security-headers.ts` sets `Permissions-Policy: camera=(self)` allowing only same-origin capture without widening geolocation/mic grants.
- **Free Staging Auth Gate Preserved:** Phone verification remains mandatory for customer writes (`phone_verified=0` on synthetic Free staging accounts until a real/test SMS provider is explicitly configured).

---

## 8. Staging Environment & Secrets Verification Status

- Verified configuration values in `dist/server/wrangler.free-staging.dhatree.medby.domain.json`:
  - `name`: `"urmed-staging-d1"`, `account_id`: `"7125383accf0a72f7447e8da728bf176"`
  - `workers_dev`: `true`, `preview_urls`: `false`, `routes`: `[{"pattern":"staging.medby.in","custom_domain":true}]`
  - `vars`: `APP_STAGE="staging"`, `URMED_USE_POSTGRES="0"`, `URMED_DOCUMENT_STORAGE="supabase"`, `SUPABASE_URL="https://uefgmknvdgqaroxmogio.supabase.co"`, `SUPABASE_STORAGE_BUCKET="medby-staging-documents"`
  - `d1_databases[0]`: `database_name="urmed-staging-db"`, `database_id="4b22145b-b702-4094-be5e-567916d55a7f"`, `migrations_dir="../free-staging-drizzle"`
  - `triggers`: `{"crons":[]}`
- Existing Cloudflare Worker Secrets verified by **names only** via `npx wrangler secret list --name urmed-staging-d1`: `DATA_ENCRYPTION_KEY`, `SUPABASE_ANON_KEY`, `SUPABASE_STORAGE_SECRET_KEY` (all `secret_text`, never retrieved or read).

---

## 9. Remaining Operational Notes & Post-Deploy Follow-Ups

1. **Seed / Onboard Staging Catalogue & Vendor Data via App Workflows:**
   - `urmed-staging-db` currently has 4 synthetic `account_profiles` and 3 unapproved placeholder `products` (`governance_status='pending'`, `active=0`) with 0 vendors/branches. Authenticated admin governance + vendor onboarding + branch creation + stock receipt in staging will populate live searchable inventory on `https://staging.medby.in`.
2. **Hosted Mobile OTP Write-Gate:**
   - Customer order placement / Rx upload writes in live staging require `phone_verified = 1`, which remains gated because SMS OTP is intentionally disabled on Cloudflare/Supabase Free staging.
3. **Git Hygiene / Review Before Commit:**
   - Do not commit `docs/audit/evidence/` screenshots if they expose Supabase project/user identifiers on a public GitHub repository.

---

## 10. Exact Execution Commands for Next Authenticated Dhatree Operator

```powershell
# 1. Authenticate an isolated Wrangler session to Dhatree (…f176)
$env:XDG_CONFIG_HOME = "C:\Users\kiran\.wrangler-dhatree"
npx wrangler login
npx wrangler whoami   # verify account ID 7125383accf0a72f7447e8da728bf176

# 2. Inspect pending free-staging D1 migrations (expect only 0059 / index 39)
npx wrangler d1 migrations list urmed-staging-db --config dist/server/wrangler.free-staging.dhatree.medby.domain.json --remote

# 3. Apply the additive free-staging D1 migration
npx wrangler d1 migrations apply urmed-staging-db --config dist/server/wrangler.free-staging.dhatree.medby.domain.json --remote

# 4. Deploy Worker to urmed-staging-d1 + https://staging.medby.in
npx wrangler deploy --config dist/server/wrangler.free-staging.dhatree.medby.domain.json

# 5. Verify secret names (names only) & live Medby Phase 2/3 endpoints
npx wrangler secret list --name urmed-staging-d1
curl.exe -sS https://staging.medby.in/api/runtime
curl.exe -sS "https://staging.medby.in/api/catalog/suggest?q=dolo"
```
