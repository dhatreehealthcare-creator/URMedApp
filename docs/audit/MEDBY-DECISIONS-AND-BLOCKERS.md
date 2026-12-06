# Medby — Decisions and Blockers

**Date:** 6 December 2026  
**Branch:** `codex/dhatree-staging`

---

## Architectural & Clinical Decisions (Group 1)

1. **Reuse Existing Catalogue Tables Rather Than Duplicating Medicine Entities:**
   - Kept `products`, `dosage_forms`, `manufacturers`, `product_ingredients`, `product_clinical_info`, and `product_alternates` as the canonical catalogue model, adding only targeted Group 1 columns via `drizzle/0060_medby_group1_catalogue_matching.sql` (`db/pg/0007_medby_group1_catalogue_matching.sql` for PG parity).
2. **Preserve Backward-Compatible `alternatives` Alongside Explicit Verified/Unverified/Non-Equivalent Lists:**
   - `GET /api/catalog/[id]` and `GET /api/catalog/[id]/alternatives` continue returning `alternatives` sorted ascending by unit price for existing callers, while exposing `verifiedAlternatives` (active approved `product_alternates`), `unverifiedAlternatives` (exact composition/formulation equivalents pending clinical verification), and `similarNonEquivalent` with structured `mismatchReasons[]`.
   - `policy.automaticSubstitution` remains `false` across all payloads.
3. **Separate Catalogue Reference Pricing From Branch Selling Prices:**
   - Added `reference_mrp_paise`, `reference_sale_price_paise`, and `referenceUnitPricePaise` on `products` so catalogue metadata remains cleanly decoupled from `pharmacy_inventory` branch-level `mrp_paise` and `sale_price_paise`.
4. **Canonical Mass Conversion in Deterministic Equivalence (SQL + TypeScript):**
   - `canonicalStrengthPair` and the recreated `product_alternates_insert_guard` / `product_alternates_update_guard` triggers normalize `g`/`mg`/`mcg` mass units (`0.5 g` = `500 mg`, `500 mcg` = `0.5 mg`) while keeping non-mass units strict.
   - Any difference in active ingredient count (e.g., 2 of 3 salts), individual strength, dosage form, route of administration, or release profile (`immediate_release` vs `extended_release` / `unspecified`) disqualifies equivalence and classifies the candidate under `similar_non_equivalent`.
5. **No Auto-Posting on Uncertain Vendor Catalogue Matches:**
   - `matchCatalogMedicinesForVendor` and `POST /api/vendor/catalog/match` always return `requiresExplicitConfirmation: true` and `autoPostAllowed: false`, requiring explicit `confirmProductId` validation; `enrichOcrWithCatalogAndSupplierMatches` in `lib/purchase-ocr.ts` leaves `selectedMatch = null` (`requiresConfirmation = true`) whenever `matchConfidence !== "exact"`.

---

## Open Blockers & Environment Constraints

| Item | Impact | Status / Mitigation |
|---|---|---|
| **Local PostgreSQL Test Instance Stopped (`127.0.0.1:55432`)** | `tests/admin-sales-report-returns.test.mjs:154` fails with `connect ECONNREFUSED 127.0.0.1:55432` (while all `13` identical D1 scenarios pass), and `tests/pg-bootstrap-schema.test.mjs` skips without `URMED_PG_BOOTSTRAP_URL`. | Docker Desktop (`com.docker.service` / `urmed-pg16-test`) is `Stopped` and cannot be started from a non-elevated shell (`Cannot open com.docker.service service on computer '.'`). All PG parity migrations (`db/pg/0007_...sql`) and PG SQL branches are implemented and type-checked; PG test execution awaits user-started Docker Desktop. |
| **Staging Deployment & Git Push Explicitly Deferred for Group 1** | Per Group 1 rules, changes remain uncommitted on `codex/dhatree-staging` and are not deployed to `https://staging.medby.in` yet. | Verified on clean local D1/Miniflare Worker preview (`test:integration:built` and local `preview-production.sh`). |
| **Legacy Catalog Data Enrichment** | Existing pre-0059 legacy imported `products` rows have empty `route_of_administration` / `release_type` until enriched or governed. | Matching engine never auto-classifies products with mismatched or missing release/route against verified extended-release formulations. |

---

## Architectural Decisions & Blockers (Group 2)

1. **Preserve Legacy Null-Branch Test Fixture Compatibility With Strict Non-Default Isolation:**
   - All rows prior to `0061` / `0008` are backfilled to the vendor's default branch. When a vendor or customer queries or orders against the **default** active branch (`branch.isDefault = true`), legacy post-migration test fixtures without `branch_id` remain visible via `COALESCE(i.branch_id, defaultBranchId) = defaultBranchId`; for any **secondary/non-default** branch (`isDefault = false`), queries strictly enforce `i.branch_id = branchId` so no stock leaks across branches.
2. **Preserve `quarantine_status = 'returned_quarantine'` Alongside Dedicated `damaged_quantity` & `expired_quantity` Counters:**
   - Rather than replacing Stage 1B/Phase 3 quarantine semantics, `processVendorSalesReturn` increments `damaged_quantity` (for `damaged`) or `expired_quantity` (for `expired`) while keeping `quantity` untouched and retaining `quarantine_status = 'returned_quarantine'` for existing compliance tests and operational filters.
3. **Conditional Group 2 `stock_ledger` Snapshot Writes for Legacy SQLite Unit Fixtures:**
   - Existing pre-`0061` SQLite unit fixtures (such as `tests/inventory-reservations.test.mjs` and `tests/purchase-lifecycle.test.mjs`) construct minimal schemas without `available_before`, `damaged_quantity`, or `reserved_quantity`. `lib/stock-ledger.ts` and the modified domain services detect column availability via `hasTableColumn` (`hasGroup2Snapshots`, `hasInvReserved`) so migrated databases log complete 3-axis snapshots and reservation events (`order_reserve`, `order_release`, `order_expire`) while preserving 100% compatibility with legacy fixture suites.
4. **Preserve General Ledger Cutover Guard (`gl_enabled = 0` Default):**
   - No Group 2 change enables `gl_enabled`. D1 remains the default database runtime with full PostgreSQL parity in `db/pg/0008_medby_group2_inventory_stock.sql` and domain `tx` code paths.
5. **Group 2 Remaining Blockers:**
   - **Local PostgreSQL Service Stopped (`127.0.0.1:55432`)**: `com.docker.service` (`Manual`, `Stopped`) cannot be started from a non-elevated shell and `127.0.0.1:55432` refuses TCP connections; PG queries in `tests/admin-sales-report-returns.test.mjs:154` fail `ECONNREFUSED` and `tests/pg-bootstrap-schema.test.mjs` skips until Docker Desktop is started by the user.
   - **Authenticated `/vendor` Browser Views Behind Live Auth Gate in Local Offline Preview**: Supabase auth keys are absent in the offline D1 preview environment, and `localTestAuth` requires `URMED_USE_POSTGRES=1` + reachable `127.0.0.1:55432` PostgreSQL (`lib/test-auth.ts:14`, `tests/pg-local-test-auth.test.mjs`). Without Playwright or auth bypasses (explicitly forbidden), live browser screenshots verified `/vendor` Register & Login tabs (`final_step_82.png`), `/vendor/login`, `/`, and `/medicines/1`, while all Group 2 Vendor APIs, concurrency races, and ledger workflows were verified end-to-end against real HTTP/D1 Workers (`test:integration:built`, `33/33`) and migrated SQLite concurrency suites (`medby-group2-inventory-stock.test.mjs`, `2/2`).

---

## Architectural Decisions & Blockers (Group 3)

1. **Dual-Layer Purchase Workflow Without Breaking `0039` Trigger & `purchase-order-lifecycle` Contracts:**
   - Added `intake_stage` (`uploaded`, `ocr_processing`, `review_required`, `draft`, `submitted`, `approved`, `partially_received`, `received`, `rejected`, `cancelled`) and `document_type` (`purchase_order`, `supplier_invoice`) via `0062` / `0009` while keeping canonical DB `status IN ('draft','approved','partially_received','received','cancelled')` and exact `workflow === "draft" ? "draft" : "immediate_receipt"` compatibility in `app/api/purchases/route.ts`.
   - `submit` transitions `intake_stage = 'submitted'` while keeping DB `status = 'draft'`; `reject` transitions `intake_stage = 'rejected'` and DB `status = 'cancelled'` with mandatory rejection reason and `rejected_*` audit metadata.
2. **Strict Pre-Receipt Batch & Expiry Editability Guard:**
   - `receivePurchaseOrder` allows editing `batchNumber` / `expiryDate` inside GRN receipt ONLY when `received_quantity === 0 AND received_free_quantity === 0 AND inventory_id === null`, enforcing expiry > invoice date and throwing `409` if stock has already been received on that line.
3. **Preserve Source Contracts (`purchase-select-button`, `localTestAuth`, `gl_enabled=0`):**
   - Retained native `<button aria-pressed={purchase.id === selectedId} className="purchase-select-button">` and `role="status"` / `role="alert"` semantics (`tests/p7-ui-accessibility-privacy.test.mjs`), kept `gl_enabled = 0`, and maintained D1 as default with PG parity SQL in `db/pg/0009_medby_group3_vendor_portal.sql`.
4. **Remaining Environment Blockers (Unchanged from Groups 1 & 2):**
   - **Local PostgreSQL Service (`127.0.0.1:55432`) Stopped**: `tests/admin-sales-report-returns.test.mjs:154` fails (`connect ECONNREFUSED 127.0.0.1:55432`) and `tests/pg-bootstrap-schema.test.mjs` skips until Docker Desktop is started by the user.
   - **Authenticated `/vendor` Browser Views Behind Live Auth Gate**: Without auth bypasses, local preview displays `"Authentication keys are not connected yet"` on login; all Group 3 APIs, multi-page uploads, OCR, transitions, pre-receipt batch edits, and history filters are proved via `test:integration:built` (`34/34`) and `tests/medby-group3-vendor-portal.test.mjs` (`2/2`).

---

## Architectural Decisions & Blockers (Group 4)

1. **PIN-Code Branch Selection Inside Catalogue Details & Public Inventory Without Duplicating Inventory Engines:**
   - Fixed `getProductCatalogDetail` (D1 & PG) in `lib/customer-catalog.ts` so both the primary product offer and candidate alternative offers rank operational branches mapped to the requested PIN code ahead of lower-priced branches in other PINs, matching `searchCatalogPaginated` and `GET /api/inventory?pincode=...`.
2. **Checkout Duplicate Submission Prevention Compatible With Pre-0063 Test Fixtures:**
   - Added `orders.idempotency_key` & `orders.request_fingerprint` + `orders_customer_idempotency_uidx` in `0063` / `0010` guarded by `hasTableColumn(conn, "orders", "idempotency_key")` in `app/api/orders/route.ts`, plus explicit `try/catch` HTTP `400` validation around `asPositiveInteger` and safe Razorpay gate check when `config.integrations.payments` is false.
3. **Cart Persistence & Live Revalidation Over Existing `/api/inventory` & Group 2 Reservations:**
   - Stored customer cart & PIN state in browser `localStorage` (`lib/customer-cart.ts`), re-reconciled quantities and prices against `GET /api/inventory` (`reconcileCustomerCartWithOffers`), and preserved Group 2 `inventory_reservations` / `allocateFefo` on `POST /api/orders`.
4. **Remaining Blockers & Observations (Group 4):**
   - **Local PostgreSQL Service (`127.0.0.1:55432`) Stopped:** `tests/admin-sales-report-returns.test.mjs:154` fails (`ECONNREFUSED 127.0.0.1:55432`) and `tests/pg-bootstrap-schema.test.mjs` skips until Docker Desktop is started.
   - **Authenticated `/customer` Runtime Views Behind Live Auth Gate in Offline Preview:** `/customer` and `/customer/login` render clean protected workspaces showing `"Authentication keys are not connected yet"` when submitting login; authenticated checkout/Rx/history flows are proved end-to-end against real HTTP/D1/R2 Workers in `test:integration:built` (`35/35`).
   - **Font Preload Warnings (`ERR_ABORTED`) & Inner Registration Secondary Icon:** Offline `wrangler dev` aborts `.vinext/fonts/*.woff2` font requests (falling back cleanly to system fonts), and at `375px` width the inner `"Create customer account"` card renders its small secondary outline shield icon on its own row below `"Supabase secures the account..."`.

---

## Architectural Decisions, Compliance Notes & Blockers (Group 5)

1. **Two-Step Review Claim Lock Preserving Single-Decision Trigger (`0064` & `0011`):**
   - Recreated SQLite `prescription_review_single_decision` and PostgreSQL `fn_prescription_review_single_decision()` so `prescription_reviews` accepts clinical decisions from both `'uploaded'` and `'under_review'` states while still rejecting duplicate post-decision inserts (`prescription_already_reviewed` / HTTP `409`).
   - Added `action: "start_review"` on `POST /api/prescriptions/[id]/review` (claimed atomically by an active, verified, unexpired pharmacist and recorded in `audit_events` as `prescription.review_started` without creating a premature `prescription_reviews` decision row).
2. **D1 Rejection Stock Restoration & `audit_events.entity_id` String Type Fix:**
   - Replaced the pre-Group 5 D1 rejection branch in `app/api/prescriptions/[id]/review/route.ts` with `prepareD1RejectedPrescriptionOrderStatements`, ensuring committed COD orders also flip `inventory_status` from `'committed'` to `'released'` (matching PostgreSQL) and write full Group 2 3-axis `stock_ledger` entries (`order_release` / `order_cancel_restore`), plus releasing `inventory_reservations` cleanly on online orders.
   - Fixed `enrichPrescriptionRecords` in `lib/prescription-management.ts` to bind `stringIds = ids.map(String)` when joining `audit_events.entity_id` (stored as text by `lib/audit.ts`), preventing empty SQLite/PG timeline queries.
3. **Clean Document Superseding & Pre-Review Withdrawal Without Deleting Audit History:**
   - Replacing a prescription via `POST /api/prescriptions` (`replacePrescriptionId`) marks the prior `stored_documents` row `status = 'replaced'` while appending its ID to `previous_document_ids_json` and incrementing `replaced_count`, ensuring `/api/documents/[id]` stops serving stale superseded files (`404`) without breaking FK references or review history.
   - Added `DELETE /api/prescriptions?id=...` exclusively for unreviewed (`status = 'uploaded'`), unlinked customer drafts (`prescriptions.status = 'cancelled'`, `stored_documents.status = 'deleted'`, audited via `prescription.withdrawn`).
4. **Unresolved Regulatory & Legal Compliance Questions (Out of Code Scope):**
   - **Digital E-Prescription Retention & Physical Verification Schedules:** Statutory retention periods (e.g., Drugs and Cosmetics Rules Schedule H / H1 / X physical inspection vs digital scan archival durations, pharmacist digital wet-signature standards, and state licensing authority audit export formats) require formal legal/regulatory sign-off before production launch. Code maintains immutable review/audit rows and private document storage ready for policy retention configuration.
5. **Remaining Environment Blockers & Carried Limitations (Group 5):**
   - **Local PostgreSQL Service (`127.0.0.1:55432`) Stopped:** `tests/admin-sales-report-returns.test.mjs:154` fails (`ECONNREFUSED 127.0.0.1:55432`) and `tests/pg-bootstrap-schema.test.mjs` skips until Docker Desktop (`com.docker.service`) is started.
   - **Authenticated `/vendor` & `/customer` Runtime UI Views Auth-Gated in Offline Preview:** Without live Supabase auth keys or Docker PostgreSQL for `localTestAuth`, `/vendor` and `/customer` render protected workspace login gates (and `/vendor/prescriptions` is not exposed unauthenticated, returning `404`), while all Group 5 backend APIs, document downloads, concurrency locks, and order stock flows are verified end-to-end against real HTTP/D1/R2 Workers (`test:integration:built` `36/36`).
   - **Pre-existing Preview & Group 4 Minor Items:** Offline `wrangler dev` logs `ERR_ABORTED` on `.vinext/fonts/*.woff2` font requests (cleanly falling back to system fonts), and the minor `1440x900` `"Stock unavailable"` homepage card button spacing / `375px` registration shield icon layout remain minor visual notes carried forward outside Group 5 code scope.

---

## Architectural Decisions & Remaining Blockers (Group 6 Final Sign-off)

1. **Homepage Card CTA Overflow/Edge-Touch Fix (`app/globals.css`):**
   - Updated `.product-footer button` (`width: 100%; min-width: 0; padding: 6px 8px;`) and `.card-cta-pair` (`grid-template-columns: repeat(auto-fit, minmax(122px, 1fr)); gap: 8px;`) so `"Stock unavailable"` and `"Compare & details"` render cleanly without touching button or card borders across mobile (`375x812`) and desktop (`1440x900`).
2. **Cross-Module Integration & Runtime Readiness Verification:**
   - Added `tests/medby-group6-e2e-integration.test.mjs` (`1/1`) and HTTP Worker scenario `Medby Group 6 Staging Readiness & Cross-Module E2E Verification` in `tests/integration/phase0-api.integration.test.mjs` (`37/37`), proving `/api/runtime`, `/api/catalog`, `/api/inventory/ledger` 3-axis invariants, and `/api/prescriptions` readiness under `gl_enabled=0`.
3. **Final Environment Blockers Carried to Staging Checklist (`docs/audit/MEDBY-STAGING-READINESS-CHECKLIST.md`):**
   - **Local PostgreSQL Service (`127.0.0.1:55432`) Stopped:** `com.docker.service` is `Stopped` (`Manual`) and port `55432` refuses TCP (`TcpTestSucceeded: False`), leaving `tests/admin-sales-report-returns.test.mjs:154` failing (`ECONNREFUSED`) and `tests/pg-bootstrap-schema.test.mjs` skipped until Docker/PG is provisioned.
   - **Authenticated Runtime UI Inspection Offline:** `/customer` and `/vendor` remain protected behind auth gates without live Supabase credentials or PG-backed `localTestAuth`; all authenticated APIs are verified via `npm run test:integration:built` (`37/37`).
   - **Minor Non-Blocking Visual Notes:** `1024x768` hero floating badge slight overlap with `"Pharmacist review"`, `+91` phone prefix rounded seam overlap, and offline `.vinext/fonts/*.woff2` `ERR_ABORTED` preload fallback.
4. **Final Release Remediation Resolution:**
   - **Resolved Visual Defects (`app/globals.css`):** Repositioned `.prescription-card` / `.rating-card` and fixed `.portal-field .phone-entry input` border specificity; verified clean across all 6 viewports (`final_step_27.png`).
   - **PostgreSQL & Authenticated UI Status:** Attempted `Start-Service com.docker.service`, which failed cleanly due to Windows service permissions in a non-elevated shell (`Cannot open com.docker.service service on computer '.'`). Because `lib/test-auth.ts` `localTestAuth` requires `URMED_USE_POSTGRES=1` and localhost PG, interactive browser login to authenticated Customer/Vendor/Pharmacist UI views could not be exercised offline without bypassing auth; all authenticated APIs remain verified via `npm run test:integration:built` (`37/37`).
