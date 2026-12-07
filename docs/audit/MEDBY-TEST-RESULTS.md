# Medby — Group 1 Test & Responsive Verification Results

**Date:** 6 December 2026  
**Branch:** `codex/dhatree-staging`  
**Build & Runtime Target:** Cloudflare Worker + D1 (`vinext` bundle, 61 D1 migrations)  

---

## 1. Automated Code, Schema, Build & Integration Gates (Latest Run Against Final Bundle)

| Check | Command | Outcome | Notes |
|---|---|---|---|
| **TypeScript** | `node node_modules/typescript/bin/tsc --noEmit` | **PASS (exit 0)** | `0` errors |
| **ESLint** | `npm run lint` | **PASS (0 errors)** | `3` pre-existing warnings (`app/protected-role-route.tsx:40`, `app/vendor-setup.tsx:266`, `lib/inventory-adjustments.ts:136`) |
| **D1 Migrations** | `node scripts/validate-local-migrations.mjs` | **PASS (exit 0)** | `migrations: 61`, `firstApplied: 61`, `repeatApplied: 0`, `manufacturerState: 3500`, `manufacturerAliases: 3500`, `manufacturerAudit: 1` |
| **Production Build & Artifact Validation** | `npm run build` & `npm run validate:artifact` | **PASS (exit 0)** | Worker handlers, `61` D1 migrations (`40` packaged staging migrations), R2, client assets, scheduled jobs, and hosting bindings aligned |
| **Built Worker HTTP Integration** | `npm run test:integration:built` | **PASS (32 / 32)** | Includes `Medby Phase 2 & 3 HTTP APIs` and `/api/catalog/[id]/{composition,alternatives,pack}` + `/api/vendor/catalog/match` (`INTEGRATION_EXIT=0`) |
| **Group 1 Catalogue & Matching Spec** | `node --experimental-strip-types --test --test-reporter=spec tests/medby-group1-catalogue-matching.test.mjs` | **PASS (3 / 3)** | `pure normalization helpers and deterministic equivalence rules`, `Gemer Dapa XR 10/1/500 end-to-end search, multi-ingredient matching, verified vs unverified alternatives, missing clinical info, and DB triggers`, `Group 1 API routes preserve authorization, validation, and no-automatic-substitution contracts` |
| **P7 Accessibility & Privacy Suite** | `node --experimental-strip-types --test tests/p7-ui-accessibility-privacy.test.mjs` | **PASS (8 / 8)** | Focus visibility, keyboard controls, responsive nav rule, ARIA status/alerts, non-cacheable auth headers |
| **Sales Report Return Matrix** | `node --experimental-strip-types --test tests/admin-sales-report-returns.test.mjs` | **14 PASS / 1 FAIL** | **13/13 D1 scenario subtests + D1 parent suite pass.** Single failure at `line 154` (`local PostgreSQL sales calculation matches the D1 scenario matrix`): `connect ECONNREFUSED 127.0.0.1:55432` (environment blocker — see Section 2). |
| **Full Unit Suite** | `npm run test:unit` | **410 PASS / 1 SKIP / 1 FAIL** | All `410` D1/domain/UI/Group 1 tests pass (`412` total). `1` skipped: `tests/pg-bootstrap-schema.test.mjs` (requires `URMED_PG_BOOTSTRAP_URL`). `1` failed: `tests/admin-sales-report-returns.test.mjs:154` (`ECONNREFUSED 127.0.0.1:55432`). |

---

## 2. Investigation of `tests/admin-sales-report-returns.test.mjs:154`

- **Root Cause:** Environment service unavailability — **not** an application regression.
  - `tests/admin-sales-report-returns.test.mjs:144` runs the identical `checkCases(db, t)` assertion matrix (`13` scenarios across cancellations, returns, refunds, IST boundaries, and grouping) against D1 SQLite `:memory:` and passes (`57.75ms` / `118.45ms`).
  - `tests/admin-sales-report-returns.test.mjs:154` targets loopback PostgreSQL `postgres://pocuser:pocpass@127.0.0.1:55432/pocdb` (existing Docker container `urmed-pg16-test`) configured in `.dev.vars`, and fails immediately on `db.transaction(...)` (`connect ECONNREFUSED 127.0.0.1:55432`) because Docker Desktop Service (`com.docker.service`) and WSL distro `docker-desktop` are `Stopped`, no listener is bound on port `55432`, and no standalone Windows `postgres`/`pg_ctl` binary is installed.
  - Attempted starting `com.docker.service` via sanctioned service control (`Start-Service com.docker.service`), which was blocked by non-elevated Windows permissions (`Cannot open com.docker.service service on computer '.'`).
  - **Test Integrity Preserved:** The failing test was neither skipped, weakened, nor removed.

---

## 3. Live Local D1 Browser & Responsive Verification (Final Bundle)

Tested against the final rebuilt `wrangler dev` production preview on `http://127.0.0.1:3000` with `URMED_USE_POSTGRES=0` (live seeded D1 database with `250k+` medicines):

### Verified Surfaces & Viewports (`scrolledX = 0` Across All Viewports)

| Surface | Mobile (`375x812`) | Tablet (`768x1024` / `1024x768`) | Desktop (`1440x900`) |
|---|---|---|---|
| **Homepage (`/`)** | `htmlW=bodyW=360`; nav wraps `Partner console` cleanly onto row 2 with zero scrollbars; `.cart-button` has `aria-label="Live cart"` | `768x1024` (`htmlW=753`): hero `.prescription-card` & `.rating-card` anchor cleanly around `.delivery-card`. `1024x768` (`htmlW=1009`): all 4 `.main-nav` links and `"Live cart"` button stay single-line (`white-space: nowrap`) | `htmlW=1425`; aligned 4-column card grid, consistent visual hierarchy, clear spacing and typography |
| **Medicine Search (`/` `Generic` -> `"Paracetamol"`)** | Elevated suggestions dropdown and 2-column search result cards (`Catalogue results for “Paracetamol”`, 24 cards) fit cleanly (`card w=161, right=175`) with full-width uniform `Compare & details` and `Stock unavailable` buttons | 2-column grid (`card w=348, right=368`) and search controls fit cleanly without clipping | 4-column grid (`card w=282, right=405`), live suggestions dropdown (`5`-7 items) and action footer baselines align cleanly |
| **Medicine Detail (`/medicines/1`)** | `htmlW=360`; `.medicine-detail-wrap w=336`; hero card, `Sildenafil 25 mg`, specs, `Upload Rx` (`inline-flex`), and CTA fit 100% inside card with zero right-edge clipping | `htmlW=753`; `.medicine-detail-wrap w=721`; right-aligned header actions (`Upload Rx`, `Live cart`) and full spec layout render cleanly | `htmlW=1425`; `.medicine-detail-wrap w=1160`; 2-column hero media + specs and clinical panel align cleanly |
| **Alternative Comparison (`/medicines/1`)** | `.detail-panel w=336`; baseline card + `No automatic substitution` pill + non-equivalent exclusions (`w=303`) fit cleanly; `.alternatives-table` (`w=659`) scrolls cleanly inside `.alternatives-table-wrap` (`w=303`) | Table (`w=675`), comparison columns, and exclusions (`w=675`) fit natively with zero horizontal scroll | Full width comparison table (`w=1115`), verified/unverified badges, and exclusions (`w=1115`) render aligned |

### Final Saved Screenshot Artifacts (`C:\Users\kiran\.gemini\antigravity\brain\9a0e15cb-5aae-439b-a76c-c07525ecfe61\browser_sandbox\screenshots\`)
- **Homepage (`/`):** `step_132_shot_1.png` (`375x812`), `step_132_shot_2.png` (`768x1024`), `step_132_shot_3.png` (`1024x768`), `step_132_shot_4.png` (`1440x900`)
- **Medicine Search (Suggestions + Results):**
  - Autocomplete dropdown: `step_132_shot_5.png` (`375x812`), `step_132_shot_6.png` (`768x1024`), `step_132_shot_7.png` (`1440x900`)
  - Search result cards (`Paracetamol`): `step_134_shot_1.png` (`375x812`), `step_134_shot_2.png` (`768x1024`), `step_134_shot_3.png` (`1440x900`)
- **Medicine Detail (`/medicines/1`):** `step_143_shot_1.png` (`375x812`), `step_143_shot_2.png` (`768x1024`), `step_143_shot_3.png` (`1440x900`)
- **Alternative Comparison (`/medicines/1`):**
  - Comparison table: `step_143_shot_4.png` (`375x812`), `step_143_shot_6.png` (`768x1024`), `step_143_shot_8.png` (`1440x900`)
  - Non-equivalent exclusions list: `step_143_shot_5.png` (`375x812`), `step_143_shot_7.png` (`768x1024`), `step_143_shot_9.png` (`1440x900`)

---

## 4. Remaining Limitations

1. **Local PostgreSQL Live Test Execution Pending User-Started Docker Engine:** `tests/admin-sales-report-returns.test.mjs:154` and `tests/pg-bootstrap-schema.test.mjs` require Docker Desktop (`com.docker.service`) and container `urmed-pg16-test` (`127.0.0.1:55432`) / `URMED_PG_BOOTSTRAP_URL` to execute PostgreSQL queries locally.
2. **Pre-existing Local `vinext` Font Asset Requests in `wrangler dev` Preview:** Five `.woff2` font asset URLs under `/workspace/sites/urmed-pharmacy/.vinext/fonts/...` return `404` / `net::ERR_ABORTED` in local `wrangler dev` preview (fallback web/system font renders cleanly without blocking functionality or layout).
3. **Pre-0059 Legacy Imported Catalog Rows:** Existing legacy `products` rows without curated `route_of_administration` or `release_type` metadata fail closed against verified extended-release formulations until enriched in subsequent Group governance workflows.

---

# Medby — Group 2 Test & Verification Results

**Date:** 6 December 2026  
**Branch:** `codex/dhatree-staging`  
**Build & Runtime Target:** Cloudflare Worker + D1 (`vinext` bundle, 62 D1 migrations / 41 packaged staging migrations)

## 1. Automated Code, Schema, Build & Integration Gates (Latest Post-Edit Run)

| Check | Command | Outcome | Notes |
|---|---|---|---|
| **TypeScript** | `npm exec tsc -- --noEmit` | **PASS (exit 0)** | `0` errors |
| **ESLint** | `npm run lint` | **PASS (0 errors)** | `2` pre-existing warnings (`app/protected-role-route.tsx:40`, `app/vendor-setup.tsx:266`) |
| **D1 Migrations** | `node scripts/validate-local-migrations.mjs` | **PASS (exit 0)** | `migrations: 62`, `firstApplied: 62`, `repeatApplied: 0`, `manufacturerState: 3500`, `manufacturerAliases: 3500`, `manufacturerAudit: 1` |
| **Production Build & Artifact Validation** | `npm run build` & `npm run validate:artifact` | **PASS (exit 0)** | Worker handlers, `62` D1 migrations (`41` packaged staging migrations), R2, client assets, scheduled jobs, and hosting bindings aligned |
| **Built Worker HTTP Integration** | `npm run test:integration:built` | **PASS (33 / 33)** | All 33 real HTTP Worker scenarios pass (`Phase 0 D1/R2 API integration suite passed`), including **Medby Group 2 genuine HTTP `Promise.all` concurrent stock races** (duplicate/partial GRN receipts, last-unit POS sale race `[201, 409]`, last-unit online reservation race `[201, 409]`, concurrent cancellation & payment capture idempotency, and 3-axis ledger invariant verification) |
| **Group 2 Inventory & Stock Engine** | `node --test tests/medby-group2-inventory-stock.test.mjs` | **PASS (2 / 2)** | Deterministic branch/return/trigger suite + dedicated genuine `Promise.all` concurrent stock race suite (online last-unit reserve race, POS last-unit sale race, same-key & over-receipt GRN races, concurrent release & capture idempotency, rollback, and 3-axis `stock_ledger` invariants) |
| **Focused Group 1 & Domain Regressions** | `node --test` across `medby-group1`, `medby-group2`, `medby-vendor-branch-po-ocr`, `inventory-reservations`, `sales-returns`, `purchase-lifecycle`, `purchase-order-lifecycle`, `p7-ui-accessibility-privacy`, `pg-local-test-auth` | **PASS (51 / 51)** | Zero failures, zero skips |
| **Full Unit Suite** | `npm run test:unit` | **412 PASS / 1 SKIP / 1 FAIL** | `414` total (`tests/*.test.mjs`). Only failure: `tests/admin-sales-report-returns.test.mjs:154` (`connect ECONNREFUSED 127.0.0.1:55432`, `com.docker.service` stopped); only skip: `tests/pg-bootstrap-schema.test.mjs` (`Requires isolated URMED_PG_BOOTSTRAP_URL`) |

## 2. Live Browser & Responsive Checks Across Viewports (`http://127.0.0.1:3000`)

Inspected against rebuilt `wrangler dev` local D1 preview (`375x812`, `430x932`, `768x1024`, `1024x768`, `1366x768`, `1440x900`):

- **Visual Fixes Applied & Verified:**
  1. `/vendor` Register vs Login switch ([app/globals.css](file:///d:/Dhatree/URMedApp/app/globals.css)): Hidden redundant single-option `.auth-switch.compact` track in Register mode via `.auth-switch.compact:has(> button:only-child) { display: none; }` while keeping `Email | Phone OTP` intact on Login mode and preserving `app/auth-panel.tsx` auth source-contract assertions (`customer-registration.test.mjs` & `identity-verification.test.mjs` `12/12` pass); verified across `375x812`, `768x1024`, and `1440x900` (`final_step_82.png`, `0` horizontal overflow).
  2. `/vendor/login` (`375x812`, `768x1024`, `1440x900`): `.milestone-hero .portal-form-grid` stretched cleanly (`286.67px` on `375px`, `440px` on `768px`/`1440px`, verified in `final_step_74.png` / `step_80_shot_2-4.png`).
  3. `/` (`375x812`): Mobile `.floating-card` stacked cleanly below the preview card with zero overlap over `"Pharmacist review"` (`step_60_shot_3.png`).
  4. `/medicines/1` (`375x812` & `430x932`): `.unverified-alt-tag` changed to `border-radius: 6px` rectangular pill (`91.41 x 61px`), comparison table scrolls cleanly inside wrapper, zero document overflow (`step_60_shot_4.png` / `step_80_shot_1.png`).
- **Remaining Preview UI Limitation (Genuine Environment Auth Gate):**
  - Legitimate local auth (`localTestAuth`) enforces `URMED_USE_POSTGRES=1` + reachable `127.0.0.1:55432` PostgreSQL (`lib/test-auth.ts:14`, `tests/pg-local-test-auth.test.mjs`), while `SUPABASE_URL`/`SUPABASE_ANON_KEY` are absent in the offline preview and `com.docker.service` is stopped on this Windows host. Authenticated `/vendor` tabs (`Branches & stock ledger`, `Counter POS & ops`, `Purchases`) are therefore blocked in interactive preview without bypassing auth, while all underlying Vendor APIs, branch isolation, ledger endpoints, and concurrent HTTP stock guards are verified via `npm run test:integration:built` (`33/33`).

---

# Medby — Group 3 Test & Responsive Verification Results

**Date:** 6 December 2026  
**Branch:** `codex/dhatree-staging` (uncommitted working tree)

## 1. Automated Verification Summary (After All Group 3 Edits)

| Verification Gate | Command | Result | Exact Coverage / Notes |
|---|---|---|---|
| **TypeScript Check** | `npm exec tsc -- --noEmit` | **PASS (exit 0)** | `0` errors across backend, domain libs, schema, and UI |
| **ESLint Check** | `npm run lint` | **PASS (exit 0)** | `0` errors, `2` pre-existing `@next/next/no-location-assign-relative-destination` warnings (`app/protected-role-route.tsx:40`, `app/vendor-setup.tsx:266`) |
| **D1 Migrations** | `node scripts/validate-local-migrations.mjs` | **PASS (exit 0)** | `migrations: 63`, `firstApplied: 63`, `repeatApplied: 0`, `manufacturerState: 3500`, `manufacturerAliases: 3500`, `manufacturerAudit: 1` |
| **Production Build & Artifact Validation** | `npm run build` & `npm run validate:artifact` | **PASS (exit 0)** | Worker handlers, `63` D1 migrations (`42` packaged staging migrations), R2, client assets, scheduled jobs, and hosting bindings aligned |
| **Built Worker HTTP Integration** | `npm run test:integration:built` | **PASS (34 / 34)** | All `34` real HTTP Worker scenarios pass (`Phase 0 D1/R2 API integration suite passed`), including **Medby Group 3 Vendor Portal** (multi-page PDF upload & OCR, draft/submitted/approved/rejected PO lifecycle, partial GRN receipt with pre-receipt `batchNumber` & `expiryDate` update, post-receipt `409` batch-lock guard, remaining qty completion, document/OCR/ledger detail trace, `?q`/`?status`/`?documentType`/`?branchId` history filters), Group 2 concurrency races, and post-run D1/R2 inspection |
| **Group 3 Unit & Workflow Suite** | `node --test tests/medby-group3-vendor-portal.test.mjs` | **PASS (2 / 2)** | Multi-page PDF inspection, header/line OCR extraction, review math helpers (`computePurchaseReviewLineTotals`, `computeReviewTotals`, `detectReviewLineIssues`, `buildOcrCorrectionsSummary`), uncertain Group 1 match non-auto-selection, `submit`/`approve`/`reject`/`receive` transitions, rejection guards, pre-receipt batch/expiry edits, partial/full GRN receipts, failed multi-line rollback, and 3-axis `stock_ledger` posting |
| **Focused Groups 1–3 & Domain Regressions** | `node --test` across `medby-group3-vendor-portal`, `medby-group2-inventory-stock`, `medby-group1-catalogue-matching`, `medby-vendor-branch-po-ocr`, `p7-ui-accessibility-privacy`, `purchase-lifecycle`, `purchase-order-lifecycle`, `free-staging-preparation`, `pg-local-test-auth` | **PASS (35 / 35)** | Zero failures, zero skips |
| **Full Unit Suite** | `npm run test:unit` | **414 PASS / 1 SKIP / 1 FAIL** | `416` total (`tests/*.test.mjs`). Only failure: `tests/admin-sales-report-returns.test.mjs:154` (`local PostgreSQL sales calculation matches the D1 scenario matrix` -> `connect ECONNREFUSED 127.0.0.1:55432`); only skip: `tests/pg-bootstrap-schema.test.mjs` (`fresh PostgreSQL bootstrap matches the generated table/column inventory and GL boundary` — requires PostgreSQL on `127.0.0.1:55432`) |

## 2. Live Browser & Responsive Checks Across Viewports (`http://127.0.0.1:3000`)

Inspected against rebuilt `wrangler dev` local D1 preview (migration `0062` applied) across all 6 viewports (`375x812`, `430x932`, `768x1024`, `1024x768`, `1366x768`, `1440x900`):

- **`/vendor` (Register, Login Email & Login Phone OTP)** & **`/vendor/login`**:
  - Zero horizontal overflow across all 6 viewports (`360px`/`375.33px` at `375x812`, `414.67px`/`430px` at `430x932`, `768px` at `768x1024`, `1008.67px`/`1024px` at `1024x768`, `1350.67px`/`1366px` at `1366x768`, `1440px` at `1440x900`).
  - Clean Register/Login segmented controls, `286.67px`–`856.67px` aligned inputs/CTAs (`440px` form container on `/vendor/login`), legible inline error feedback (`"Authentication keys are not connected yet"`) and setup notice (`"The screens are ready. Connect the test keys to send real OTPs and verification emails."`).
- **`/` (Homepage)** & **`/medicines/1` (Medicine Detail)**:
  - Zero horizontal overflow across all 6 viewports; mobile header stacks cleanly (`196.67px` at `375x812`, `169.17px` at `430x932`, `119.5px` at `768x1024`, `76.67px` on `1024x768`–`1440x900`); `.alternatives-table` scrolls cleanly inside its wrapper on `375x812` with rectangular `.unverified-alt-tag` badge (`91.41x61`).
- **Remaining Preview UI Limitation (Genuine Environment Auth Gate):**
  - Authenticated `/vendor` portal screens (`VendorPurchaseUpload`, `PurchaseLifecycleCenter`, `VendorBranchManager` batch/ledger tables) could not be interactively navigated in live browser preview without bypassing authentication because local preview lacks Supabase auth keys (`Authentication keys are not connected yet`) and `local_test_auth` requires Docker/PostgreSQL on `127.0.0.1:55432` (`com.docker.service` stopped). All underlying Group 3 APIs, multi-page uploads, OCR, transitions, pre-receipt batch edits, and history filters are verified end-to-end against the real HTTP Worker (`34/34` pass).

---

# Medby — Group 4 Test & Responsive Verification Results

**Date:** 6 December 2026  
**Branch:** `codex/dhatree-staging` (uncommitted working tree)

## 1. Automated Verification Summary (After Final Group 4 Edits & Visual Fixes)

| Verification Gate | Command | Result | Exact Coverage / Notes |
|---|---|---|---|
| **TypeScript Check** | `npm exec tsc -- --noEmit` | **PASS (exit 0)** | `0` errors across backend, domain libs, schema, and UI |
| **ESLint Check** | `npm run lint` | **PASS (exit 0)** | `0` errors, `2` pre-existing `@next/next/no-location-assign-relative-destination` warnings (`app/protected-role-route.tsx:49`, `app/vendor-setup.tsx:266`) |
| **D1 Migrations** | `node scripts/validate-local-migrations.mjs` | **PASS (exit 0)** | `migrations: 64`, `firstApplied: 64`, `repeatApplied: 0`, `manufacturerState: 3500`, `manufacturerAliases: 3500`, `manufacturerAudit: 1` |
| **Production Build & Artifact Validation** | `npm run build` & `npm run validate:artifact` | **PASS (exit 0)** | Worker handlers, `64` D1 migrations (`43` packaged staging migrations), R2, client assets, scheduled jobs, and hosting bindings aligned |
| **Built Worker HTTP Integration** | `npm run test:integration:built` | **PASS (35 / 35)** | All `35` real HTTP Worker scenarios pass (`Phase 0 D1/R2 API integration suite passed`), including **Medby Group 4 Customer Website** (catalog/suggestions with PIN `500081`, public `/api/inventory?pincode=500081` branch fields without address leaks, customer Rx upload -> pharmacist clarification_required -> resubmit clearer copy -> approved, `POST /api/orders` `400` quantity validation fix, duplicate `idempotencyKey` `200 duplicate: true` + `409` mismatched payload guard, customer order history/detail & pre-acceptance cancel stock release) |
| **Group 4 Customer Unit & Contract Suite** | `node --test tests/medby-group4-customer-website.test.mjs` | **PASS (2 / 2)** | Exact brand ranking, composition search, inactive filtering, `getProductCatalogDetail` PIN branch prioritization (`9401` at `500081` over cheaper unrelated branch), verified vs unverified alternatives, 500mg strength mismatch exclusion, cart quantity bounds, multi-pharmacy grouping, `reconcileCustomerCartWithOffers`, and UI/API source contracts |
| **Full Unit Suite** | `npm run test:unit` | **416 PASS / 1 SKIP / 1 FAIL** | `418` total (`tests/*.test.mjs`). Only failure: `tests/admin-sales-report-returns.test.mjs:154` (`local PostgreSQL sales calculation matches the D1 scenario matrix` -> `connect ECONNREFUSED 127.0.0.1:55432`); only skip: `tests/pg-bootstrap-schema.test.mjs` (`fresh PostgreSQL bootstrap matches the generated table/column inventory and GL boundary` — requires PostgreSQL on `127.0.0.1:55432`) |

## 2. Live Browser & Responsive Checks Across Viewports (`http://127.0.0.1:3000`)

Inspected rebuilt `wrangler dev` local D1 preview (migration `0063` applied) across all 6 viewports (`375x812`, `430x932`, `768x1024`, `1024x768`, `1366x768`, `1440x900`) and verified post-fix screenshots:

- **Homepage (`/`), Search Suggestions, Search Results, Pagination & PIN Check:**
  - Single-row desktop header (`76.67px` height on `1024px–1440px`) stays intact even when `PIN 500081` is active and `.pin-popover` expands; compact `15x15px` `Deliverable to PIN 500081 only` toggle and underlined `Open saved addresses & checkout` link verified cleanly; zero horizontal overflow across all 6 viewports (`bodyWidth <= viewport`).
  - Smooth suggestion loading state via `settledSuggestQuery`, `Brand match` vs `Generic` / `Composition match` distinction cards, `1,00,041 matches` / `Page 1 of 4169` pagination, and balanced card CTA buttons (`Compare & details` + stock button) across mobile and desktop.
- **Medicine Detail & Alternatives (`/medicines/1?pincode=500081`, `/medicines/11?pincode=500081`):**
  - Clean PIN banner (`Out of stock for PIN 500081`), catalogue reference price separation, pinned `Selected Brand (Baseline)` (`No automatic substitution`), `Composition` column in alternatives table, rectangular `.unverified-alt-tag` badges, non-equivalent mismatch reasons, and `Needs clinical review` banner (`final_step_105.png`); comparison table scrolls cleanly inside wrapper on mobile/tablet with zero document overflow.
- **Customer Portal & Auth Routes (`/customer`, `/customer?section=orders`, `/customer?section=prescriptions`, `/customer/login`):**
  - Verified `<main>` landmark on `/customer` auth view, aligned shield icon at `375x812`, centered `680px` `.milestone-hero` login container on `/customer/login` (`768px–1440px`), and zero horizontal overflow across all 6 viewports.
- **Remaining Preview UI Limitation (Genuine Environment Auth Gate):**
  - Authenticated `/customer` runtime views (cart checkout form submission, customer Rx upload form, customer order history list) require live Supabase keys or PostgreSQL `127.0.0.1:55432` for `local_test_auth` and show `"Authentication keys are not connected yet"` in offline preview; all underlying customer APIs (`catalog`, `inventory`, `prescriptions`, `orders`, `customer/orders`) passed end-to-end against real HTTP Workers (`35/35`).
  - Pre-existing `.vinext/fonts/*.woff2` font preload requests log `ERR_ABORTED` under offline `wrangler dev`; system fallback fonts render cleanly without layout issues.

---

# Medby — Group 5 Test & Responsive Verification Results

**Date:** 6 December 2026  
**Branch:** `codex/dhatree-staging` (uncommitted working tree)  
**Build & Runtime Target:** Cloudflare Worker + D1 (`vinext` bundle, `65` D1 migrations / `44` packaged staging migrations)

## 1. Automated Verification Summary (After All Group 5 Edits)

| Verification Gate | Command | Result | Exact Coverage / Notes |
|---|---|---|---|
| **TypeScript Check** | `npx tsc --noEmit` | **PASS (exit 0)** | `0` errors across schema, backend routes, shared prescription/document services, and UI |
| **ESLint Check** | `npm run lint` | **PASS (0 errors)** | `0` errors; `2` pre-existing `@next/next/no-location-assign-relative-destination` warnings (`app/protected-role-route.tsx:49`, `app/vendor-setup.tsx:266`) |
| **D1 Migrations & Staging Filter** | `node scripts/validate-local-migrations.mjs` & `node --test tests/free-staging-preparation.test.mjs` | **PASS (exit 0 / 3 of 3)** | `migrations: 65`, `firstApplied: 65`, `repeatApplied: 0`, `manufacturerState: 3500`, `manufacturerAliases: 3500`, `manufacturerAudit: 1`; `44` free-staging migrations |
| **Production Build & Artifact Validation** | `npm run build` & `npm run validate:artifact` | **PASS (exit 0)** | Built Worker bundle, `65` D1 migrations, R2 bindings, client assets, and scheduled handlers |
| **Built Worker HTTP Integration** | `npm run test:integration:built` | **PASS (36 / 36)** | All `36` live HTTP Worker scenarios pass (`Phase 0 D1/R2 API integration suite passed`), including **Medby Group 5 Prescription Management** (MIME/magic-byte rejection, clean pre-review withdrawal + `404` deleted doc, cross-customer `404`, cross-vendor `403`/`404`, counter-staff `403`, customer self-review `403`, Rx order hold `409` vs OTC advance `200`, `start_review` -> `clarification_required` -> customer replace + `404` superseded doc, `Promise.all` concurrent review race `[200, 409]`, dashboard filter/history verification, approved unpaid cancellation cleanup, and post-reject reservation release restoring stock), plus all Groups 1–4 & post-run D1/R2 inspection |
| **Group 5 Prescription Unit Suite** | `node --test tests/medby-group5-prescription-management.test.mjs` | **PASS (5 / 5)** | Migration `0064` trigger tests (`uploaded -> under_review -> single decision` & duplicate `prescription_already_reviewed` block), pure filter/ageing/summary/chain helpers, verified pharmacist & expired pharmacist guards, branch-scoped & cross-customer `canDownloadStoredDocument`, `nextDeliveryStatuses` hold vs OTC, D1 rejection reservation/stock release + 3-axis `stock_ledger`, and UI/security header source contracts |
| **Full Unit Suite** | `npm run test:unit` | **421 PASS / 1 SKIP / 1 FAIL** | `423` total (`tests/*.test.mjs`). Only failure: `tests/admin-sales-report-returns.test.mjs:154` (`local PostgreSQL sales calculation matches the D1 scenario matrix` -> `connect ECONNREFUSED 127.0.0.1:55432`); only skip: `tests/pg-bootstrap-schema.test.mjs` (`requires isolated URMED_PG_BOOTSTRAP_URL`) |

## 2. Live Browser & Responsive Verification (`http://127.0.0.1:3055`)

Inspected the rebuilt production Worker preview (`wrangler dev`, `65` migrations applied) across all 6 viewports (`375x812`, `430x932`, `768x1024`, `1024x768`, `1366x768`, `1440x900`) — final screenshot [final_step_46.png](file:///C:/Users/kiran/.gemini/antigravity/brain/8ef22b5b-4be1-407b-b7ad-e91ae7a5901f/browser_evidence/7baa5c90-ca6b-4663-af34-29092411299f/final_step_46.png):

- **Homepage (`/`):** `scrolledX = 0` across all 6 viewports (`scrollWidth <= innerWidth`), zero console or page errors, responsive nav wrapping (`Partner console` cleanly onto row 2 at `375px`, single row from `430px–1440px`), prominent search bar & `Upload Prescription` CTA, aligned 2-col mobile/tablet and 4-col desktop cards.
- **Medicine Detail (`/medicines/1`):** `scrolledX = 0` across all 6 viewports (`360px`..`1425px`), `Prescription Required (Rx)` badge, `Upload Rx for assistance` CTA, `No automatic substitution` notice, isolated horizontal scroll wrapper on mobile/tablet comparison table without page clipping.
- **Customer & Vendor Auth Gates (`/customer`, `/customer/login`, `/vendor`, `/vendor/login`):** Cleanly auth-gated (`0` horizontal overflow, `clippedCount = 0`), Register / Login & Email / Phone OTP tab switching verified; unauthenticated `/vendor/prescriptions` returns `404` with zero dashboard leakage.
- **Remaining Preview Limitations:** Authenticated runtime views inside `/vendor` (`VendorPrescriptionDashboard`) & `/customer` (`PrescriptionCenter`) require live Supabase keys or local Docker PostgreSQL (`127.0.0.1:55432`) and could not be interactively signed into in offline preview without bypassing auth; all authenticated endpoints and payloads were proved via `test:integration:built` (`36/36`). Offline `wrangler dev` `.vinext/fonts/*.woff2` requests return `404`/`ERR_ABORTED` and fall back cleanly to system fonts.

---

# Medby — Group 6 Final Integration, Testing & Staging Verification Results

**Date:** 6 December 2026  
**Branch:** `codex/dhatree-staging` (uncommitted working tree)  
**Build & Runtime Target:** Cloudflare Worker + D1 (`vinext` bundle, `65` D1 migrations / `44` packaged staging migrations, `gl_enabled=0`)

## 1. Automated Verification Summary (After All Group 6 Edits)

| Verification Gate | Command | Result | Exact Coverage / Notes |
|---|---|---|---|
| **TypeScript Check** | `npx tsc --noEmit` | **PASS (exit 0)** | `0` errors across schema, domain libraries, API routes, and UI |
| **ESLint Check** | `npm run lint` | **PASS (0 errors)** | `0` errors; `2` pre-existing `@next/next/no-location-assign-relative-destination` warnings (`app/protected-role-route.tsx:49`, `app/vendor-setup.tsx:266`) |
| **D1 Migrations** | `node scripts/validate-local-migrations.mjs` | **PASS (exit 0)** | `migrations: 65`, `firstApplied: 65`, `repeatApplied: 0`, `manufacturerState: 3500`, `manufacturerAliases: 3500`, `manufacturerAudit: 1` |
| **Production Build & Artifact Validation** | `npm run build` & `npm run validate:artifact` | **PASS (exit 0)** | Built Worker bundle, `65` D1 migrations, R2 bindings, client assets, and scheduled handlers |
| **Built Worker HTTP Integration** | `npm run test:integration:built` | **PASS (37 / 37)** | All `37` live HTTP Worker scenarios pass, including `Medby Group 6 Staging Readiness & Cross-Module E2E Verification: runtime health, catalog-to-POS/order/Rx-audit parity & gl_enabled=0` (`/api/runtime`, `/api/catalog`, `/api/inventory/ledger` `availableAfter = physicalAfter - reservedAfter >= 0`, `/api/prescriptions`) |
| **Groups 1–6 Focused Specs** | `node --test tests/medby-group1-*.test.mjs ... tests/medby-group6-*.test.mjs` | **PASS (15 / 15)** | All `15` tests across Groups 1–6 pass (`0` failures, `0` skips), including `tests/medby-group6-e2e-integration.test.mjs` (`1/1`) |
| **Full Unit Suite** | `npm run test:unit` | **422 PASS / 1 SKIP / 1 FAIL** | `424` total (`tests/*.test.mjs`). Only failure: `tests/admin-sales-report-returns.test.mjs:154` (`ECONNREFUSED 127.0.0.1:55432`); only skip: `tests/pg-bootstrap-schema.test.mjs` (`requires isolated URMED_PG_BOOTSTRAP_URL`) |

## 2. Live Browser & Responsive Verification (`http://127.0.0.1:3055`)

Inspected rebuilt `npm run start` local D1 preview across all 6 viewports (`375x812`, `430x932`, `768x1024`, `1024x768`, `1366x768`, `1440x900`) — final screenshot [final_step_40.png](file:///C:/Users/kiran/.gemini/antigravity/brain/8ef22b5b-4be1-407b-b7ad-e91ae7a5901f/browser_evidence/0cf663c4-4ca7-4d62-b732-0fae72241d0f/final_step_40.png):

- **Homepage (`/`):** Zero horizontal overflow across all 6 viewports (`wheelRightDeltaX = 0`, `htmlWidth <= innerWidth`). At `1440x900` and `375x812`, `.product-footer` and `.card-cta-pair` stack `"Compare & details"` and `"Stock unavailable"` cleanly with balanced padding and zero edge touching or clipping.
- **Medicine Detail (`/medicines/1`):** Zero horizontal overflow at `375x812`, `768x1024`, and `1440x900`; comparison table scrolls inside its own wrapper without page-level overflow.
- **Customer & Vendor Auth (`/customer`, `/customer/login`, `/vendor`, `/vendor/login`):** Clean alignment, zero horizontal overflow across mobile (`375x812`) and desktop (`1440x900`).
- **Minor Cosmetic & Preview Notes Observed:** At `1024x768`, the hero `"Compare alternatives"` floating badge slightly touches `"Pharmacist review"`; on `/customer` & `/vendor` registration forms, the `+91` prefix box and phone input have a minor overlapping rounded border seam; offline preview `.vinext/fonts/*.woff2` requests log `ERR_ABORTED` and fall back cleanly to system fonts; authenticated `/vendor` and `/customer` workspaces remain auth-gated without live Supabase keys or local PG `55432`.

## 3. Final Remediation Re-Verification (After `app/globals.css` Fixes)

- **UI Fixes Verified Across 6 Viewports (`http://127.0.0.1:3055/`, [final_step_27.png](file:///C:/Users/kiran/.gemini/antigravity/brain/8ef22b5b-4be1-407b-b7ad-e91ae7a5901f/browser_evidence/2e3c3d66-f512-4ac0-b8b9-9e2baacf1a17/final_step_27.png)):**
  - `1024x768`, `1366x768`, `1440x900` hero `.rating-card` (`"Compare alternatives"`) now sits cleanly below `.delivery-card` with zero overlap on `"Pharmacist review"`.
  - `/customer` and `/vendor` `.phone-entry` (`+91` prefix + input) verified flush with a single shared border and zero overlapping rounded seam at both `375x812` and `1440x900`.
  - Zero horizontal overflow across all 6 viewports (`375x812`, `430x932`, `768x1024`, `1024x768`, `1366x768`, `1440x900`).
- **Full Post-Fix Suite Results:**
  - `npx tsc --noEmit`: **PASS** (`0` errors)
  - `npm run lint`: **PASS** (`0` errors, `2` pre-existing warnings)
  - `node scripts/validate-local-migrations.mjs`: **PASS** (`65` applied, `0` repeat failures)
  - `npm run build` & `npm run validate:artifact`: **PASS** (`exit 0`)
  - `npm run test:integration:built`: **PASS (37 / 37 scenarios)**
  - Groups 1–6 focused tests: **PASS (15 / 15)**
  - `npm run test:unit`: **422 PASS / 1 SKIP / 1 FAIL** (`tests/admin-sales-report-returns.test.mjs:154` `ECONNREFUSED 127.0.0.1:55432`; `tests/pg-bootstrap-schema.test.mjs` skipped — `com.docker.service` stopped and requires Administrator elevation to start).
- **Admin 8-Tab Responsive & Alignment Remediation (`app/globals.css`, `app/operations-centers.tsx`, `app/admin-cod-custody-center.tsx`, `app/admin-razorpay-settlement-center.tsx`, `app/admin-operational-reports.tsx`, `app/admin-operational-reports.module.css`):**
  - Fixed KPI card baseline/padding (`align-items: stretch`, `.portal-panel > .portal-metrics`), bare `<h2>` card padding (`Record expense` & `Recorded expenses` + empty state), Razorpay KPI DOM structure & `.portal-field` form borders + `.portal-table-wrap` wrappers, `.architecture-grid` mobile/tablet stacking, `.requirements-nav` mobile wrapping, Operational Reports 6-KPI `auto-fit` + friendly metric labels + `.tabs small` wrap, and removed raw markdown backticks/`===` labels.
  - Re-verified post-edit: `tsc --noEmit` (`0`), `eslint app lib db scripts tests` (`0` errors), `validate-local-migrations` (`65`), `build` & `validate:artifact` (`exit 0`), Groups 1–6 focused (`15/15`), `test:integration:built` (`37/37`), and `test:unit` (`422 PASS / 1 SKIP / 1 FAIL`).
