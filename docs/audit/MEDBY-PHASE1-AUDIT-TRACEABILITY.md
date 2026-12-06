# Medby — Phase 1 Repository Audit & Requirement Traceability Matrix

**Date:** 2026-12-06  
**Branch:** `codex/dhatree-staging`  
**Target Hostname:** `https://staging.medby.in` (`urmed-staging-d1`, Cloudflare Dhatree `…f176`, D1 `urmed-staging-db`, Supabase `medby-staging-free`, private bucket `medby-staging-documents`, `URMED_USE_POSTGRES="0"`)  
**Status Legend:** `Implemented` | `Partially implemented` | `Not implemented` | `Blocked by external dependency`

---

## 1. Architecture & Runtime Summary

- **Framework & Build:** Next.js `16.5.0` compiled by `vinext 0.0.50` into `dist/server/index.js` + `dist/client/`, deployed as a Cloudflare Worker (`wrangler 4.92.0`).
- **Database Dual Engine (`withDomainDb` / `db/runtime.ts`):**
  - **D1 (`urmed-staging-db`):** Default free-staging runtime (`URMED_USE_POSTGRES="0"`).
  - **PostgreSQL (`db/client.ts`, `db/pg/*`):** Dual-supported via `isPgClient(conn)` branches for future PG migration parity.
  - **Free Staging Migration Pipeline (`scripts/prepare-free-staging-migrations.mjs`):** Selects `0000_*`, injects `0001_synthetic_staging_catalog.sql`, appends `0023_*..0058_*` (strict count checks in `tests/free-staging-preparation.test.mjs`), keeping synthetic data free of real-patient/legacy backups and fixed passwords.
- **Document Storage (`db/storage.ts`, `app/api/documents/**`):**
  - Private Cloudflare R2 (`R2`) or private Supabase Storage (`medby-staging-documents`), streamed server-side after RBAC verification (`lib/document-access.ts`), checksum SHA-256, magic-byte validation (`image/jpeg`, `image/png`, `application/pdf`), and quota enforcement (`lib/document-upload-quota.ts`).
- **Security & Auth:**
  - Customer/Vendor/Admin profiles synced via Supabase Auth JWT (`lib/auth-server.ts`); customer writes enforce both `emailVerified` and `phoneVerified` (**must not be bypassed**).
  - Security headers (`lib/security-headers.ts`) apply `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, HSTS, and `Permissions-Policy` (currently `camera=()`, which blocks desktop webcam `getUserMedia` until tightened to `camera=(self)`).
- **Financial / Accounting Guardrails:** `gl_enabled=0`, `T0` unset, `journal_entries=0`; Workers Free 10 ms CPU/request & 50 subrequests; `triggers.crons=[]`; zero paid APIs/SMS/R2/Images.

---

## 2. Requirement Traceability Matrix

### Phase 2A — Customer Homepage & Medicine Discovery (`app/page.tsx`, `app/api/catalog/**`)

| Requirement | Classification | Evidence / Gap Summary |
|---|---|---|
| Dual search by **Brand Name** AND **Composition / Salt** | **Partially implemented** | `app/api/catalog/route.ts` searches `p.normalized_name` (prefix) and `p.composition` (substring), but omits `normalized_generic_name`, `normalized_trade_name`, and `product_ingredients`. |
| Autocomplete / instant suggestions while typing | **Not implemented** | `app/page.tsx` uses a 300ms grid filter only (`q >= 2`); no suggestion dropdown or `/api/catalog/suggest` endpoint exists. |
| Exact brand matches ranked first | **Not implemented** | `app/api/catalog/route.ts` orders by `inventory.expiry_date ASC` or `p.name ASC` without exact-match (`=`) priority. |
| Structured search result fields (Brand/Name, Active Ingredient + Strength, Dosage Form, Release Type, Marketer/Manufacturer, Pack Size, Selling Price, Unit Price, MRP) | **Partially implemented** | `app/api/catalog/route.ts` returns `name`, `composition`, `manufacturer`, `packaging`, `salePricePaise`, `prescriptionRequired`; missing `dosageForm`, `releaseType`, `marketer`, `mrpPaise`, `packSizeValue`/`Unit`, computed `unitPricePaise`, and product image. `app/page.tsx` hardcodes `mrp: ""`. |
| Prominent **Upload Prescription** option on homepage | **Not implemented** | Prescription upload sits behind `/customer` workspace (`app/prescription-center.tsx`), not prominent on `app/page.tsx`. |
| Area / PIN-code delivery or pickup availability check | **Partially implemented** | `customer_addresses` & `vendor_public_locations` store Haversine lat/lng + `pincode`, but catalog API/homepage has no PIN-code input or `vendor_branch_pincodes` availability filter. |

### Phase 2B — Medicine Details, Comparison Engine & Clinical Information

| Requirement | Classification | Evidence / Gap Summary |
|---|---|---|
| Medicine detail view (image, ingredients + per-ingredient strengths, dosage form, release type, marketer, pack size, MRP/selling/unit price, Rx badge) | **Not implemented** | No dedicated `/medicines/[id]` route, `/api/catalog/[id]` endpoint, `product_ingredients` table, `route_of_administration`/`release_type`/`marketer`/`image` columns exist. |
| Exact-match Verified Alternative Comparison Engine (identical active ingredients + individual strengths + dosage form + route + release type) | **Partially implemented** | Governance (`lib/product-alternates.ts`, `drizzle/0040`) stores approved `product_alternates` with `automaticSubstitution: false` for single-ingredient products, but no customer comparison API/UI exists and `route`/`release_type`/multi-ingredient equality are not modeled. |
| Sorted strictly ascending by **Unit Price**, baseline pinned at top, `% cheaper / costlier` shown, clear empty state `"No verified alternatives found."`, never auto-replace | **Not implemented** | Needs customer comparison endpoint & UI table/drawer with exact baseline comparison rules. |
| Structured Clinical Information (plain-language overview, approved uses, how it works, directions, common side effects, warnings, storage, FAQs, clinical reviewer + last reviewed + `Needs clinical review` badge) | **Partially implemented** | `products.product_information` is a single flat string; no structured clinical table/fields, FAQ JSON, or clinical review audit columns exist. |

### Phase 2C — Customer Prescription Upload & Pharmacist Review

| Requirement | Classification | Evidence / Gap Summary |
|---|---|---|
| Camera capture (`desktop webcam` + `mobile camera`) with denied/unavailable fallback | **Not implemented** | `app/prescription-center.tsx` has a basic `<input type="file">`; `lib/security-headers.ts` disables `camera=()`. |
| Image (JPG/PNG) & PDF upload, inline preview before submission & after upload, replace before review | **Partially implemented** | `POST /api/documents` validates JPG/PNG/PDF + magic bytes (`8 MB`), `openDocument` opens in new tab only (no inline preview), and `POST /api/prescriptions` `replacePrescriptionId` currently allows replacing only `clarification_required` (not pre-review `uploaded`). |
| Explicit submission confirmation + customer status labels (`Under Review`, `Clearer Copy Required`, `Reviewed`) | **Partially implemented** | DB uses `uploaded` / `clarification_required` / `approved` / `rejected`; UI renders raw string `replaceAll("_", " ")`. |
| Pharmacist structured mapping (`productId`, dosage, duration, qty) & customer post-review medicines + availability + pricing display | **Partially implemented** | `POST /api/prescriptions/[id]/review` inserts free-text `prescription_items` (`medicine_text`), but lacks `product_id` linkage and `GET /api/prescriptions` does not return `prescription_items` + live stock/price. |
| Hosted staging OTP sign-in/write gate (`staging.medby.in` customer writes) | **Blocked by external dependency** | SMS OTP is intentionally disabled on Free staging (`phone_verified = 0` on hosted D1 synthetic accounts; OTP bypass forbidden). End-to-end verified customer Rx + order checkout runs cleanly in isolated local D1/Miniflare & PG tests with verified synthetic sessions. |

### Phase 3 — Vendor Portal, Branch-Wise Inventory, PO OCR & Stock Ledger

| Requirement | Classification | Evidence / Gap Summary |
|---|---|---|
| Branch-wise stock architecture (`vendor_branches`, branch selector, branch-scoped inventory/POS/orders/returns/staff) | **Not implemented** | No `vendor_branches` table or `branch_id` column exists; all inventory/purchases/sales key strictly on `vendor_id`. |
| PO Upload (`Take Photo`, `Upload Image`, `Upload PDF`) in `Add Stock -> Upload Purchase Order` | **Not implemented** | `app/api/documents/route.ts` `allowedPurposes` has no `purchase_order_document`; `app/procurement-center.tsx` is manual entry only. |
| OCR / Document Extraction (Header: supplier, invoice/PO number, invoice date; Lines: item, batch, expiry, qty, pack, price, tax/discount) + editable review & catalogue matching | **Not implemented** | Needs free-tier compatible extraction (`<10 ms` Worker PDF text-layer/structured parser in `POST /api/purchases/ocr` + client-side image/canvas OCR + fuzzy/exact `products` matcher) and review UI. |
| Pack-to-unit conversion (`5 strips × 10 tablets = 50 tablets`), physical qty confirmation before stock update, partial receipt (`partially_received`), duplicate PO invoice prevention | **Partially implemented** | `purchase_orders_vendor_invoice_uidx` & `receivePurchaseOrder` (`partially_received`) exist in `lib/purchase-lifecycle.ts`, but pack-count × units-per-pack explicit model & PO-document confirmation screen are missing. |
| Online order FEFO reservation/deduction/release, Offline POS deduction, Customer returns (restockable vs damaged/expired/quarantine), Supplier returns | **Implemented / Branch gap** | FEFO reservations (`lib/inventory-reservations.ts`), POS (`lib/offline-pos.ts`), customer returns (`lib/sales-returns.ts`), and supplier returns (`lib/supplier-returns.ts`) are implemented and tested on `vendor_id`; need `branch_id` propagation and `quantity_before`/`batch_number` ledger logging. |
| Immutable Stock Movement Ledger with `branch`, `medicine`, `batch`, `quantity before`, `quantity after`, `transaction type & ref`, `user`, `timestamp` | **Partially implemented** | `stock_ledger` has append-only triggers and `quantity_delta`/`balance_after`/`reference_type`/`reference_id`/`actor_profile_id`/`created_at`, but lacks `branch_id`, `quantity_before`, and `batch_number`. |

### Phase 4 & 5 — Infrastructure, Security, Staging Manifest & Quality Gates

| Requirement | Classification | Evidence / Gap Summary |
|---|---|---|
| Additive D1 & PG schema parity + free-staging migration prep | **Implemented (needs `0059` update)** | `scripts/prepare-free-staging-migrations.mjs` + `db/pg/*` + `tests/free-staging-preparation.test.mjs` enforce strict lockstep migration counts (`59` -> update to `60`). |
| Staging Wrangler manifest (`staging.medby.in` + `urmed-staging-d1`) & build validation | **Implemented** | `scripts/prepare-free-staging-config.mjs` & `scripts/validate-artifact.sh` verified in repo. |
| Remote Cloudflare deployment & live staging verification | **Pending execution** | Depends on completing Phases 2–6, confirming Wrangler auth (`…f176`), running migration + deploy + live verification. |
