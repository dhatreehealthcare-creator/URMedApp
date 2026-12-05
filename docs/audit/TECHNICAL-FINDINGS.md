# URMED — Technical Findings Register

Every finding below is strictly **evidence-driven** from repository source inspection and test/environment checks performed during the discovery phase. **Confirmed Issues** are directly verified in code/config/test output; **Suspected Issues / Validation Required** require runtime execution with Node `>=22.13.0`, installed `node_modules`, and external provider sandboxes.

---

## Confirmed Issues (`26`: `7` Open, `19` Resolved)

### Critical (`3`)

#### `TF-001` — Transactional Email Outbox Consumer Cron Is Unwired (`worker/index.ts`, `vite.config.ts`) *(Resolved in Stage 1A)*
- **Severity**: Critical -> Resolved | **Status**: **Resolved in Stage 1A** (`docs/audit/STAGE-1A-OUTBOX-IMPLEMENTATION-REPORT.md`) | **Category**: Incomplete Implementation / Background Jobs
- **Resolution Summary**: Added `TRANSACTIONAL_EMAIL_OUTBOX_CRON = "7,17,27,37,47,57 * * * *"` to `lib/scheduled-job-config.ts` (re-exported by `lib/transactional-email-outbox.ts`), registered it in `vite.config.ts` (`triggers.crons`), handled it in `worker/index.ts` `scheduled()`, and enforced it in `scripts/validate-artifact.sh`.
- **Verification**: Verified `"7,17,27,37,47,57 * * * *"` in `dist/server/wrangler.json`, unit-tested in `tests/transactional-email-outbox.test.mjs` & `tests/reminder-processing.test.mjs`, and end-to-end verified in Miniflare Worker integration tests (`npm run test:integration`, `21 / 21` scenarios passed).

#### `TF-002` — PostgreSQL Migration Blocked by 97 SQLite Triggers, Raw D1 SQL, and `sqlite-core` Schema
- **Severity**: Critical | **Status**: Confirmed | **Category**: Database Architecture / Migration Blocker
- **Description**: Objective #7 targets migration from Cloudflare D1 (SQLite) to PostgreSQL. However, business-critical invariants (immutable ledgers, stock reservation guards, tax invoice auto-line generation, expiry quarantine, manufacturer governance, POS completion) are implemented inside **97 SQLite triggers** (`RAISE(ABORT, ...)`), `sqlite-core` Drizzle schema (`73` tables), and raw SQLite SQL strings across `62` API routes and `70` lib files instead of Drizzle query builders or application/PL-pgSQL abstractions.
- **Evidence**:
  - `db/schema.ts` lines 1–1346 (`sqliteTable`)
  - `db/index.ts` (`drizzle-orm/d1`), `db/d1.ts`
  - `drizzle/0024`–`0049` (SQLite triggers, `4` views, SQLite syntax: `INSERT OR IGNORE`, `GLOB`, `json_valid`, `json_type`, `COLLATE NOCASE`, `changes()`, `AUTOINCREMENT`, `entity_sequences`)
  - Raw D1 `.batch()` SQLite statements across `62` API routes and `71` lib files (`MAX(id)+1` in `lib/admin-expense.ts` & `lib/category-governance.ts` replaced by atomic SQLite `entity_sequences` in Stage 1B, which would map to native PostgreSQL `SEQUENCE` / `IDENTITY` / `RETURNING id`)
- **Expected behavior**: Portable schema, repository/data-access layer, and trigger/transaction semantics compatible with PostgreSQL.
- **Actual behavior**: Application tightly coupled to D1 `.batch()` + SQLite dialect + trigger-based integrity.
- **Recommended resolution**: Build a phased DB abstraction and PostgreSQL DDL/PL-pgSQL migration plan (`IDENTITY` sequences replacing `MAX(id)+1`, `ON CONFLICT DO NOTHING`, PL/pgSQL trigger functions, Drizzle `pg-core` schema, Hyperdrive/`pg` connection driver) verified by dual-dialect/PostgreSQL integration tests before cutover.
- **Dependencies**: Decision on PostgreSQL host (Supabase Postgres / RDS / Neon) and Cloudflare Hyperdrive/TCP worker adapter.
- **Testing required**: Full integration suite executed against real PostgreSQL instance validating all 97 trigger equivalents and atomic multi-step rollbacks.

#### `TF-003` — Local Build, Lint, TypeScript Check, and Unit/Integration Tests Blocked on Windows / Missing Dependencies *(Resolved in Stage 0 for Portable Node 22 + Git Bash; Windows PATH Note Remains)*
- **Severity**: Critical (Initial) -> Low (Remaining Host Note) | **Status**: Confirmed -> **Resolved in Stage 0** (`docs/audit/BASELINE-VERIFICATION-REPORT.md`) | **Category**: Environment / Build & CI Portability
- **Description**: Initially `node_modules` was absent, host ran Node `v20.20.2` (`engines.node >=22.13.0`), Windows `C:\Windows\System32\bash.exe` is an unconfigured WSL stub (`execvpe(bash) failed`), and 4 files had Windows path/binary-spawn bugs (`tests/build-preview-workflow.test.mjs`, `tests/customer-identity-source.test.mjs`, `scripts/build-verified.sh`, `scripts/test-integration.mjs`).
- **Stage 0 Resolution**:
  - Verified and extracted Node.js `v22.23.5` (`npm 10.9.9`) into `C:\Users\kiran\.local\node-v22.23.5` and ran reproducible `npm ci` (`525` packages).
  - Fixed `URL.pathname` -> `fileURLToPath(...)` in `tests/build-preview-workflow.test.mjs` and `tests/customer-identity-source.test.mjs`.
  - Updated `scripts/build-verified.sh` (`node .../vinext/dist/cli.js build`) and `scripts/test-integration.mjs` (`process.execPath` on `node_modules/wrangler/bin/wrangler.js`) so Node spawns cross-platform JS entrypoints cleanly on Windows.
- **Remaining Operational Note**: Windows terminals running project scripts must prepend `C:\Users\kiran\.local\node-v22.23.5` and `C:\Program Files\Git\bin` to `PATH` ahead of Node 20 and `C:\Windows\System32\bash.exe`. No `typecheck` script exists in `package.json` (`npx tsc --noEmit` must be run manually).

---

### High (`6`)

#### `TF-004` — Partial Razorpay Refunds Blocked by Full-Order Webhook Equality Check & Single Full-Refund Path *(Resolved in Stage 1B)*
- **Severity**: High -> Resolved | **Status**: **Resolved in Stage 1B** (`docs/audit/STAGE-1B-FINANCIAL-SECURITY-IMPLEMENTATION-REPORT.md`) | **Category**: Incorrect Business Logic / Payments
- **Resolution Summary**:
  - Added migration `drizzle/0049_stage1b_financial_integrity.sql` (and updated `db/schema.ts`) dropping the 1-to-1 `payment_refunds_order_uidx` unique index in favor of `payment_refunds_order_idx` plus a single-active-pending constraint (`payment_refunds_active_pending_order_uidx`), and updated `payment_refunds_insert_guard` / `payment_refunds_update_guard` to enforce cumulative `pending + processed <= order.total_paise`.
  - Added `beginOrderRefund`, `canRequestPartialRefund`, and `getOrderRefundSummary` in `lib/payment-lifecycle.ts`, preserving `beginFullOrderRefund` for full pre-acceptance cancellation while enabling vendor/admin partial refunds, balance cap validation, optional `salesReturnId` linking, idempotent retries, and SQL `CASE`-derived `orders.payment_status` (`partially_refunded` / `refunded` / `refund_pending` / `paid`).
  - Updated `app/api/payments/razorpay/refund/route.ts`, `app/api/webhooks/razorpay/route.ts` (matching refunds via `provider_refund_id`, `refund_receipt`, or `(provider_payment_id, amount_paise)` without blocking `refund.amount !== order.totalPaise`), and `app/api/customer/orders/[id]/route.ts` + `receipt/route.ts`.
- **Verification**: Covered in `tests/payment-lifecycle.test.mjs` and packaged Worker integration tests (`npm run test:integration`, scenario `Stage 1B proves sales returns with discount/GST, partial Razorpay refunds, RBAC gating, and concurrent IDs`).

#### `TF-005` — Customer Sales Return Ignores Proportional Line Discounts & GST Breakdown (`lib/sales-returns.ts`, `app/api/vendor/operations/route.ts`) *(API & Accounting Resolved in Stage 1B)*
- **Severity**: High -> Resolved | **Status**: **API & Accounting Resolved in Stage 1B** (`docs/audit/STAGE-1B-FINANCIAL-SECURITY-IMPLEMENTATION-REPORT.md`; UI enhancement deferred outside Stage 1B UI scope) | **Category**: Financial Calculation (`P3-06`)
- **Resolution Summary**:
  - Implemented `lib/sales-returns.ts` (`calculateSalesReturnComponents`, `processVendorSalesReturn`) and wired `POST /api/vendor/operations` (`action === "return"`) to compute cumulative BigInt half-up pro-rated refunds from the original `order_items` / `offline_sale_items` line discount, taxable value, CGST, SGST, and IGST with zero penny drift across partial/multiple returns.
  - Enforces cross-vendor source ownership (`404`), source sale eligibility (completed counter sale or delivered paid online order, `409`), remaining quantity & refundable online balance headroom (`409`), sealed vs damaged/expired stock restoration/quarantine rules, balanced GST-reversed ledger entries (`SALES_RETURNS` + `CGST_PAYABLE`/`SGST_PAYABLE`/`IGST_PAYABLE` for offline, `GST_PAYABLE` for online, vs `CUSTOMER_REFUNDS`), and audit events.
  - *(Note: Searching/picking orders visually instead of entering numeric `sourceId` in `app/operations-centers.tsx` remains a minor UI ergonomics enhancement.)*
- **Verification**: Covered by `tests/sales-returns.test.mjs` and Miniflare integration tests.

#### `TF-006` — `delivery_proof` Document Uploads Explicitly Blocked (409) Despite Delivery Workflow Schema Support *(Resolved in Stage 1C)*
- **Severity**: High -> Resolved | **Status**: **Resolved in Stage 1C** (`docs/audit/STAGE-1C-OPERATIONAL-WORKFLOWS-REPORT.md`; external malware scanner `SA-001` remains unconfigured) | **Category**: Broken Contract / Missing Functionality (`P4-02`, `P7-02`)
- **Resolution Summary**:
  - Enabled `"delivery_proof"` uploads (`jpg`, `jpeg`, `png`, `pdf` with `matchesSignature` magic-byte checks) in `POST /api/documents` exclusively for the assigned active rider (`assigned`, `picked_up`, `out_for_delivery`) with `proof_document_id IS NULL`, authorizing before byte reads and atomically setting `delivery_assignments.proof_document_id` with R2/D1 race rollback.
  - Wired optional `proofDocumentId` attachment to the `"delivered"` milestone in `POST /api/orders/[id]/tracking`, exposed `proofDocumentId` in `/api/delivery`, `/api/customer/orders/[id]`, and `/api/vendor/orders/[id]`, and added proof upload/download UI controls in `DeliveryOperationsCenter` and `CustomerOrderHistory`.
  - Documented explicitly that `malware_status = 'content_validated'` performs magic-byte/type/size checks only; no external AV scanner is configured (`SA-001` still open).
- **Verification**: Covered by `tests/document-upload-hardening.test.mjs`, `tests/stage1c-operational-workflows.test.mjs`, and Miniflare integration scenario coverage in `tests/integration/phase0-api.integration.test.mjs`.
- **Testing required**: Integration test verifying assigned rider can upload `delivery_proof`, non-assigned rider receives `403`, and customer/vendor/admin can view.

#### `TF-007` — Prescription Review Email `dedupeKey` Collides After Resubmission (`app/api/prescriptions/[id]/review/route.ts`) *(Resolved in Stage 1A)*
- **Severity**: High -> Resolved | **Status**: **Resolved in Stage 1A** (`docs/audit/STAGE-1A-OUTBOX-IMPLEMENTATION-REPORT.md`) | **Category**: Bug / Notification Loss
- **Resolution Summary**: Added `prescriptionReviewEmailDedupeKey(prescriptionId, decision, reviewId)` in `lib/transactional-email-outbox.ts` and updated `app/api/prescriptions/[id]/review/route.ts` to bind the committed `prescription_reviews.id`. Repeated `clarification_required` decisions after customer resubmission generate distinct outbox events, verified by both unit and Miniflare integration tests.

#### `TF-008` — Scheduled Reminders Bypass Outbox (`lib/reminder-processing.ts`) *(Resolved in Stage 1A)*
- **Severity**: High -> Resolved | **Status**: **Resolved in Stage 1A** (`docs/audit/STAGE-1A-OUTBOX-IMPLEMENTATION-REPORT.md`) | **Category**: Inconsistent Architecture / Reliability
- **Resolution Summary**: Refactored `processDueReminders()` in `lib/reminder-processing.ts` to atomically enqueue `refill_due` and `pill_due` events via `prepareTransactionalEmailEnqueueStatement` inside the reminder batch, preserving consent/preference eligibility, in-app notifications, same-day deduplication across `transactional_email_outbox` and legacy audit records, and retry safety across transient Resend failures. Verified in `tests/reminder-processing.test.mjs` and `npm run test:integration`.

#### `TF-009` — Non-Atomic Manual ID Allocation Pattern (`SELECT COALESCE(MAX(id),0)+1`) in Expenses & Categories *(Resolved in Stage 1B)*
- **Severity**: High -> Resolved | **Status**: **Resolved in Stage 1B** (`docs/audit/STAGE-1B-FINANCIAL-SECURITY-IMPLEMENTATION-REPORT.md`) | **Category**: Concurrency / Financial Data Integrity
- **Resolution Summary**: Added `entity_sequences` table in `drizzle/0049_stage1b_financial_integrity.sql` (`db/schema.ts`) and `allocateEntityId` helper in `lib/sequence.ts` using write-locked SQLite `UPDATE ... RETURNING`. Replaced `SELECT COALESCE(MAX(id),0)+1` in `lib/admin-expense.ts` and `lib/category-governance.ts` (as well as pre-allocating `sales_returns` IDs in `lib/sales-returns.ts`), while preserving atomic `db.batch()` rollback semantics and mapping category duplicate `UNIQUE` constraints to HTTP `409`.
- **Verification**: Verified via concurrent `Promise.all` tests in `tests/admin-expense-atomicity.test.mjs`, `tests/category-governance.test.mjs`, and `npm run test:integration`.

---

### Medium (`5`)

#### `TF-010` — Public Homepage Has Non-Functional / Stub Interactive Controls (`app/page.tsx`) *(Resolved in Stage 1C)*
- **Severity**: Medium -> Resolved | **Status**: **Resolved in Stage 1C** (`docs/audit/STAGE-1C-OPERATIONAL-WORKFLOWS-REPORT.md`; Playwright browser DOM E2E still deferred) | **Category**: Incomplete Frontend UI
- **Resolution Summary**:
  - Extracted pure navigation/cart-intent helpers (`STOREFRONT_POPULAR_SEARCHES`, `STOREFRONT_CATEGORY_QUERIES`, `storefrontAddToCartUrl`, `parseCustomerPortalIntent`) in `lib/storefront-navigation.ts`.
  - Wired `app/page.tsx` header delivery location selector to toggle an accessible location popover (`aria-expanded`) linking to `/customer?section=orders`, wired `"Popular:"` tags and `"Medicines by Category"` cards to filter search and focus the query input, and wired `"Add in live cart"` to `/customer?section=orders&addInventoryId=<id>` handled cleanly by `app/requirements-portal.tsx` and `app/live-marketplace.tsx`.
- **Verification**: Covered by `tests/stage1c-operational-workflows.test.mjs`, TypeScript, ESLint, and Vite production build (`rendered-html.test.mjs`). Live headless browser DOM automation (Playwright) remains deferred.

#### `TF-011` — Vendor Operations, Refund & Document Routes RBAC/Auth Evaluation Order *(Resolved in Stage 1B)*
- **Severity**: Medium -> Resolved | **Status**: **Resolved in Stage 1B** (`docs/audit/STAGE-1B-FINANCIAL-SECURITY-IMPLEMENTATION-REPORT.md`) | **Category**: Authorization Consistency
- **Resolution Summary**:
  - Updated `app/api/payments/razorpay/refund/route.ts` to call `requireVendorPermission(request, "sale.write", authenticated)` and use `vendorAccess.vendorId` *before* querying `orders` or returning `404`.
  - Updated `app/api/vendor/operations/route.ts` `GET` (`inventory.read`) and `POST` (`permissionForOperation(action)`) to enforce `requireVendorPermission` *before* database reads or calling `releaseExpiredReservations(db)`.
  - Fixed an additional Stage 1B finding in `app/api/documents/[id]/route.ts`, moving `requireLocalProfile` ahead of `stored_documents` lookup so unauthenticated callers receive `401` rather than leaking existence via `404`.
- **Verification**: Verified in `tests/stage1b-authorization.test.mjs` and negative RBAC integration tests in `npm run test:integration`.

#### `TF-012` — Admin CSV Export Silently Caps at 100 Rows & Lacks XLSX/PDF Formats (`P6-10`)
- **Severity**: Medium | **Status**: Confirmed | **Category**: Incomplete Reporting Feature
- **Description**: Admin operational reports (`sales`, `stock`, `expenses`, `home-delivery`) only export CSV and the UI export button hardcodes `pageSize=100&page=1`, truncating larger datasets without warning.
- **Evidence**:
  - `app/admin-operational-reports.tsx` line 134 (`exportParameters.set("pageSize", "100"); exportParameters.set("page", "1")`)
  - `lib/admin-reporting.ts` (supports `format=csv` only; no XLSX or PDF formatter)
- **Expected behavior**: Exports cover full filtered dataset (bounded stream or explicit max-row indicator) and support documented export formats (`P6-10`).
- **Actual behavior**: Silently exports first 100 matching rows in CSV only.
- **Recommended resolution**: Add unpaginated (capped/streamed) CSV export limit or clear truncation warning header/UI banner, and implement PDF/XLSX generators if required in Phase 6.
- **Dependencies**: Reporting spec sign-off.
- **Testing required**: Integration test verifying multi-page report export behavior.

#### `TF-013` — Hardcoded Online Delivery Fees & Unimplemented MRP/Barcode/UOM/Financial Reporting Features
- **Severity**: Medium | **Status**: Confirmed | **Category**: Incomplete Documented Features
- **Description**: Several Phase 2 / Phase 6 features documented in `docs/REQUIREMENTS_GAP_ANALYSIS_AND_IMPLEMENTATION_ROADMAP.md` are still missing or simplified:
  - Delivery fees hardcoded (`0` / `2500` / `3900` paise in `app/api/orders/route.ts` line 238) instead of configurable vendor/distance slabs (`P4-02`).
  - No `MRP >= sale_price` validation in `POST /api/inventory` or `POST /api/purchases`, no barcode scan/lookup, no UOM/pack conversion (`P2-09`), and `product_ceiling_prices` table exists in schema with zero runtime enforcement.
  - No Chart of Accounts, Trial Balance, P&L, or Balance Sheet (`A-BAL-01`, `P6-04`, `P6-08`; UI explicitly warns `"Not profit or a balance sheet"` in `app/operations-centers.tsx` line 70).
  - GST E-Invoice / IRN (`P6-05`) checks env vars only with no IRP submission logic.
- **Evidence**: `app/api/orders/route.ts` line 238; `app/operations-centers.tsx` line 70; `app/api/admin/operations/route.ts` line 55; `db/schema.ts` (`product_ceiling_prices` never referenced in `app/` or `lib/`).
- **Expected behavior**: Complete Phase 2/3/4/6 features per roadmap decisions.
- **Actual behavior**: Partial / placeholder behavior with transparent disclaimers in UI.
- **Recommended resolution**: Implement remaining roadmap items in Phase order after fixing P0 blockers.
- **Dependencies**: Business rules sign-off (delivery fee matrix, chart of accounts, IRP provider).
- **Testing required**: Domain unit & integration tests per feature.

#### `TF-014` — Offline POS UX Friction & Pill Reminder Missing Edit/Delete *(Resolved in Stage 1C)*
- **Severity**: Medium -> Resolved | **Status**: **Resolved in Stage 1C** (`docs/audit/STAGE-1C-OPERATIONAL-WORKFLOWS-REPORT.md`) | **Category**: Incomplete UI Workflow
- **Resolution Summary**:
  - Exposed `usedInSaleId` in `GET /api/vendor/pos/prescriptions` (`app/api/vendor/pos/prescriptions/route.ts`) and added an approved unused Rx selector + `"Use capture"` action in `OfflinePosCenter` (`app/offline-pos.tsx`) while preserving manual numeric input.
  - Added owner-scoped `update_reminder` and `delete_reminder` actions (plus strict integer validation on `toggle_reminder`) in `app/api/customer/safety/route.ts` with `audit_events` logging, and added inline Edit and Delete controls in `CustomerSafetyCenter` (`app/operations-centers.tsx`).
- **Verification**: Covered by `tests/stage1c-operational-workflows.test.mjs` and Miniflare integration scenario checks in `tests/integration/phase0-api.integration.test.mjs`.

---

### Low (`3`)

#### `TF-015` — Stale Development Metadata (`"codex-preview": "development"`) Enforced by Test
- **Severity**: Low | **Status**: Confirmed | **Category**: Configuration / Release Hygiene
- **Description**: `app/layout.tsx` lines 18–20 inject `<meta name="codex-preview" content="development" />` unconditionally in production layout, and `tests/rendered-html.test.mjs` asserts that built HTML contains it.
- **Evidence**: `app/layout.tsx` lines 18–20; `tests/rendered-html.test.mjs` lines 4–5, 32.
- **Expected behavior**: Development preview metadata omitted or gated behind non-production runtime env.
- **Actual behavior**: Emitted on every rendered HTML response.
- **Recommended resolution**: Gate metadata or remove it and update `tests/rendered-html.test.mjs` as part of release cleanup (`docs/PRODUCTION_PROVIDER_AND_RELEASE_CONFIGURATION.md`).
- **Dependencies**: None.
- **Testing required**: Update `tests/rendered-html.test.mjs`.

#### `TF-016` — `vendor/setup` Phone Duplicate Check `UNION` Returns `{ id: null }` If Unlinked Vendor Exists
- **Severity**: Low | **Status**: Confirmed | **Category**: Edge Case / Bug
- **Description**: `app/api/vendor/setup/route.ts` lines 179–180 and 229–230 query `SELECT id FROM account_profiles WHERE phone = ? AND id <> ? UNION SELECT profile_id AS id FROM vendors WHERE phone = ? AND id <> ? LIMIT 1`. If a `vendors` row exists with the same phone and `profile_id IS NULL`, SQLite returns `{ id: null }` — truthy in JS (`if (duplicate)`), triggering `IdentityConflictError`, which is safer than allowing duplicates, though misleading if unlinked draft rows share phone numbers; conversely `vendorId` check already excludes self.
- **Evidence**: `app/api/vendor/setup/route.ts` lines 178–182, 228–232; `db/schema.ts` (`vendors.profile_id` nullable integer).
- **Expected behavior**: Explicit column selection (`1 AS found`) or clean `COALESCE` check.
- **Actual behavior**: Relies on `{ id: null }` object truthiness.
- **Recommended resolution**: Normalize query to `SELECT 1 AS conflict` for clarity.
- **Dependencies**: None.
- **Testing required**: Regression unit test for unlinked vendor phone conflict.

#### `TF-017` — Unused Starter Code (`examples/d1/`) & Stale Roadmap Status Doc
- **Severity**: Low | **Status**: Confirmed | **Category**: Documentation / Repository Hygiene
- **Description**: `examples/d1/` (`notes` table & API) remains in the repo unused, and `docs/REQUIREMENTS_GAP_ANALYSIS_AND_IMPLEMENTATION_ROADMAP.md` was last updated `2026-08-13` (prior to migrations `0046`–`0048`), causing drift between documented progress and actual code.
- **Evidence**: `examples/d1/app/api/notes/route.ts`, `examples/d1/db/schema.ts`; `docs/REQUIREMENTS_GAP_ANALYSIS_AND_IMPLEMENTATION_ROADMAP.md` progress log vs `drizzle/0048_cool_gertrude_yorkes.sql`.
- **Expected behavior**: Clear separation or removal of template examples and up-to-date architecture docs.
- **Actual behavior**: Docs lag behind latest migrations (`0048`).
- **Recommended resolution**: Archive/remove `examples/d1/` (or exclude cleanly) and keep `docs/audit/` / roadmap synchronized after fixes.
- **Dependencies**: None.
- **Testing required**: Documentation review.

#### `TF-018` — Outdated Channel Policy Test Fails Against Outbox-Migrated API Routes (`tests/notification-preferences.test.mjs`) *(Resolved in Stage 1A)*
- **Severity**: Medium -> Resolved | **Status**: **Resolved in Stage 1A** (`docs/audit/STAGE-1A-OUTBOX-IMPLEMENTATION-REPORT.md`) | **Category**: Test / Code Drift (`0048` Incomplete Migration)
- **Resolution Summary**: Updated `tests/notification-preferences.test.mjs` lines 155–174 to verify outbox enqueueing across `orders`, `orders/[id]/tracking`, and `prescriptions/[id]/review`, and to assert `emailChannelEligibility` enforcement inside `lib/transactional-email-outbox.ts`. All `303 / 303` unit tests now pass.

#### `TF-019` — Missing Admin API Endpoint and UI for Outbox Inspection & Dead-Letter Retry *(Resolved in Stage 1C)*
- **Severity**: Medium -> Resolved | **Status**: **Resolved in Stage 1C** (`docs/audit/STAGE-1C-OPERATIONAL-WORKFLOWS-REPORT.md`) | **Category**: Incomplete Operations Tooling
- **Resolution Summary**:
  - Added `app/api/admin/email-outbox/route.ts` (`GET` & `POST`) enforcing `requireAdminProfile`, `Cache-Control: private, no-store`, masked recipient summaries via `listTransactionalEmailOutbox`, and `dead_letter`-only retry (`retry_dead_letter`) via `retryDeadLetterEmail` (`400`/`404`/`409`).
  - Added a compact `"Transactional email delivery"` operations card inside `AdminOperationsCenter` (`app/operations-centers.tsx`) with status counts, masked recipient display, and `dead_letter`-only retry triggers.
- **Verification**: Covered by `tests/admin-authorization.test.mjs`, `tests/stage1c-operational-workflows.test.mjs`, and Miniflare integration tests (`401`/`403` guard, masked `GET`, `409` non-`dead_letter` retry rejection, `dead_letter` retry + double-retry prevention).

---

### Stage 2A Accounting & Financial Reporting Findings (`TF-020`–`TF-026`)

Full evidence, transaction flow mapping across 19 financial events, financial-statement readiness, reconciliation matrix, and proposed target GL blueprint are documented in `docs/audit/STAGE-2A-ACCOUNTING-AUDIT-REPORT.md`.

#### `TF-020` — Return + Refund Double-Posting, Pre-Delivery Phantom Returns & Missing Cash Payout Entries *(Resolved in Stage 2B)*
- **Severity**: Critical -> Resolved | **Status**: **Resolved in Stage 2B** (`docs/audit/STAGE-2B-FINANCIAL-CORRECTNESS-IMPLEMENTATION-REPORT.md`) | **Category**: Accounting Correctness / Ledger Integrity
- **Resolution Summary**:
  - `captureOnlineOrderPayment` (`lib/inventory-reservations.ts`) records `orders.captured_at` and posts `RAZORPAY_CLEARING` Dr / `CUSTOMER_ADVANCES` Cr (`reference_type = 'online_payment_capture'`).
  - `tracking/route.ts` records `orders.delivered_at` and clears `CUSTOMER_ADVANCES` (for online orders) or debits `CASH_BANK` (for COD) against `SALES`, `GST_PAYABLE`, and `DELIVERY_INCOME`.
  - `reconcileProviderRefund` (`lib/payment-lifecycle.ts`) routes linked sales-return settlements to `CUSTOMER_REFUNDS` Dr / `RAZORPAY_CLEARING` Cr (zero double `SALES_RETURNS`), pre-delivery cancellations to `CUSTOMER_ADVANCES` Dr / `RAZORPAY_CLEARING` Cr, and standalone post-delivery partial refunds to proportional `GST_PAYABLE` + `SALES_RETURNS` Dr / `RAZORPAY_CLEARING` Cr.
  - `sales_returns` and `sales_return_items` store complete GST/discount/cost breakdowns (`0050`).
- **Verification**: `tests/stage2b-financial-correctness.test.mjs`, `tests/payment-lifecycle.test.mjs`, `tests/sales-returns.test.mjs`, and `npm run test:integration`.

#### `TF-021` — Missing Chart of Accounts, Journal Grouping, Period Locks, Ledger Immutability Triggers, COGS & Equity Accounts (`A-BAL-01`)
- **Severity**: Critical -> Medium *(Foundation Implemented; Statements & Transaction Cutover Pending)* | **Status**: **Partially Resolved in Stage 2C.1** (`docs/audit/STAGE-2C.1-GL-FOUNDATION-IMPLEMENTATION-REPORT.md`) | **Category**: Accounting Architecture (`P6-04`, `P6-08`)
- **Resolution Summary (Stage 2C.1 GL Foundation)**:
  - Implemented migration `drizzle/0051_stage2c_gl_foundation.sql` (`8` new tables: `chart_of_accounts`, `accounting_periods`, `journal_entries`, `journal_entry_lines`, `journal_entry_sources`, `accounting_audit_log`, `opening_balances`, `gst_tax_ledger`), seeded **76 canonical CoA accounts**, registered `journal_entries` in `entity_sequences`, and added **18 SQLite/D1 triggers** enforcing `draft -> posted` balance (`SUM(Dr) = SUM(Cr) > 0`, `>= 2` lines), active non-group CoA leaf posting, control-party dimensions, period locks (`open | soft_closed | closed`), posted immutability, single reversal, and append-only audit logs.
  - Implemented domain services (`lib/chart-of-accounts.ts`, `lib/accounting-periods.ts`, `lib/gl-posting.ts`, `lib/gl-shared.ts`) and RBAC-protected Admin/Vendor foundation APIs under `/api/admin/gl/*` and `/api/vendor/gl/*` (`lib/vendor-access.ts`, `lib/gl-route.ts`).
- **Remaining Stage 2C.2 / 2C.3 Scope**: Wiring business workflows (`orders`, POS, purchases, returns, expenses, COD remittance, Razorpay payouts) into `lib/gl-posting.ts` after stakeholder sign-off on `OD-01`–`OD-06`, audited opening balance cutover, and Financial Statements UI/APIs (`Trial Balance`, `P&L`, `Balance Sheet` — `A-BAL-01`).
- **Verification**: `tests/stage2c1-gl-foundation.test.mjs`, `tests/admin-authorization.test.mjs`, `tests/integration/phase0-api.integration.test.mjs`.

#### `TF-022` — Purchase GST Lumped into `PURCHASES`, Supplier Returns Omit GST & Overvalue Free Units, and Supplier Payments Unimplemented *(Resolved in Stage 2B)*
- **Severity**: Critical -> Resolved | **Status**: **Resolved in Stage 2B** (`docs/audit/STAGE-2B-FINANCIAL-CORRECTNESS-IMPLEMENTATION-REPORT.md`; GST Regular vs Composition dealer confirmation documented) | **Category**: Procurement & Payables Accounting
- **Resolution Summary**:
  - `receivePurchaseOrder` (`lib/purchase-lifecycle.ts`) splits `PURCHASES` + `GST_INPUT` Dr vs `ACCOUNTS_PAYABLE` Cr, persists cumulative half-up BigInt pro-rated tax/taxable breakdown per receipt on `purchase_receipt_items`, tracks `free_quantity` in `pharmacy_inventory`, and rejects active-batch conflicting purchase prices (`409`).
  - `completeSupplierReturn` (`lib/supplier-returns.ts`) unifies on `ACCOUNTS_PAYABLE`, reverses proportional `GST_INPUT` + `PURCHASE_RETURNS`, and values `freeQuantity` returns strictly at `₹0`.
  - Implemented `supplier_payments` subledger (`0050`), `lib/supplier-payments.ts`, `GET`/`POST /api/vendor/suppliers/[id]/payments`, payable updates on `/api/vendor/suppliers`, and settlement UI in `app/supplier-directory.tsx`.
- **Verification**: `tests/purchase-order-lifecycle.test.mjs`, `tests/purchase-lifecycle.test.mjs`, `tests/vendor-supplier-directory.test.mjs`, `tests/stage2b-financial-correctness.test.mjs`, and `npm run test:integration`.

#### `TF-023` — Inventory Shrinkage, Expiry Write-Offs & Opening Stock Bypass Ledger; Free Units Overvalue Inventory *(Resolved in Stage 2B)*
- **Severity**: High -> Resolved | **Status**: **Resolved in Stage 2B** (`docs/audit/STAGE-2B-FINANCIAL-CORRECTNESS-IMPLEMENTATION-REPORT.md`; mixed paid+free COGS policy & opening equity deferred to Stage 2C) | **Category**: Inventory Accounting & Valuation
- **Resolution Summary**:
  - Tracked `free_quantity` on `pharmacy_inventory`; updated `loadAdminStockReport` (`lib/admin-reporting.ts`) to value `MAX(quantity - free_quantity, 0) * purchase_price_paise`.
  - Snapshotted `unit_cost_paise` / `cost_paise` on sales, returns, and adjustments; updated `applyInventoryAdjustment` and `completeInventoryCount` (`lib/inventory-adjustments.ts`) to persist cost deltas and post `INVENTORY_SHRINKAGE` / `INVENTORY_ADJUSTMENT_GAIN` vs `INVENTORY` ledger entries.
- **Verification**: `tests/inventory-adjustments.test.mjs`, `tests/admin-operational-reporting.test.mjs`, and `tests/stage2b-financial-correctness.test.mjs`.

#### `TF-024` — Online Cash/Revenue Timing Mismatch, Unproven COD Recognition, Invoice & Return Schema Gaps *(Resolved in Stage 2B)*
- **Severity**: High -> Resolved | **Status**: **Resolved in Stage 2B** (`docs/audit/STAGE-2B-FINANCIAL-CORRECTNESS-IMPLEMENTATION-REPORT.md`; COD rider custody `SA-002`/`D-15` & Credit Note PDF remain deferred) | **Category**: Revenue, Cash Custody & Tax Compliance
- **Resolution Summary**:
  - Recorded `captured_at` & `delivered_at` on `orders` and separated capture liability (`CUSTOMER_ADVANCES`) from delivery revenue (`SALES`/`GST_PAYABLE`/`DELIVERY_INCOME`).
  - Updated `prepareOnlineTaxInvoiceStatement` (`lib/tax-invoice.ts`) and `tax_invoices_insert_guard` (`0050`) to allow `payment_status IN ('paid', 'partially_refunded')`, and added structured CGST/SGST/IGST/discount/taxable columns to `sales_returns` and `sales_return_items`.
- **Verification**: `tests/stage2b-financial-correctness.test.mjs` and `npm run test:integration`.

#### `TF-025` — UTC `date('now')` Ledger Drift vs IST Inputs, Flat Expense Payment Mode & Unsettled POS AR *(Resolved in Stage 2B)*
- **Severity**: High -> Resolved | **Status**: **Resolved in Stage 2B** (`docs/audit/STAGE-2B-FINANCIAL-CORRECTNESS-IMPLEMENTATION-REPORT.md`) | **Category**: Period Cutoff & Subledger Controls
- **Resolution Summary**:
  - Standardized `istDateString()` (`Asia/Kolkata`, UTC+05:30) in `lib/date-controls.ts` across all financial `entry_date` postings and date-range defaults.
  - Mapped `postAdminExpense` (`lib/admin-expense.ts`) credit accounts to `CASH_ON_HAND` (`cash`) vs `BANK_CLEARING` (`upi`/`card`/`bank`/`cheque`).
  - Implemented `customer_credit_collections` (`0050`), `lib/customer-credit-collections.ts`, `GET`/`POST /api/vendor/pos/receivables`, `GET /api/customer/receivables`, and POS receivables collection UI in `app/offline-pos.tsx`.
- **Verification**: `tests/admin-expense-atomicity.test.mjs`, `tests/stage2b-financial-correctness.test.mjs`, and `npm run test:integration`.

#### `TF-026` — Sales Report Conflates GST-Inclusive Collections With Net Sales Revenue *(Resolved in Stage 2B)*
- **Severity**: Medium -> Resolved | **Status**: **Resolved in Stage 2B** (`docs/audit/STAGE-2B-FINANCIAL-CORRECTNESS-IMPLEMENTATION-REPORT.md`) | **Category**: Financial Reporting Accuracy
- **Resolution Summary**: Extended `loadAdminSalesReport` (`lib/admin-reporting.ts`) to group by IST `+330 minutes` dates and expose `grossTaxablePaise`, `gstCollectedPaise`, `returnedTaxablePaise`, `gstReversedPaise`, `netTaxableSalesPaise`, and `netGstPaise` alongside existing invoice total fields.
- **Verification**: `tests/admin-operational-reporting.test.mjs`, `tests/stage2b-financial-correctness.test.mjs`, and `npm run test:integration`.

---

## Suspected Issues Requiring Runtime Validation (`4` -> `3` Open, `1` Resolved)

#### `TF-S01` — Customer Email Confirmation Link Landing With `detectSessionInUrl: false`
- **Severity**: High | **Status**: Suspected (Requires Live Supabase Validation) | **Category**: Authentication Flow
- **Description**: `lib/customer-registration.ts` line 46 sets `customerVerificationReturnUrl(origin)` to `/customer`, whereas `lib/vendor-registration-status.ts` line 38 routes vendors to `/vendor/verification-return` (`VendorVerificationReturnClient`), which explicitly parses `#access_token` from the URL hash because `app/marketplace-client.ts` creates the Supabase browser client with `detectSessionInUrl: false` (commented in `lib/vendor-verification-return.ts` lines 12–14). `/customer` (`app/customer/page.tsx`) does not mount `VendorVerificationReturnClient`.
- **Evidence**: `lib/customer-registration.ts` line 46; `lib/vendor-verification-return.ts` lines 11–16.
- **Expected behavior**: Clicking the email verification link in Supabase email sends customers cleanly into an authenticated `/customer` session.
- **Actual behavior**: Unverified — if Supabase redirects with implicit `#access_token=...` and `detectSessionInUrl: false`, `/customer` may ignore the fragment and leave the customer unauthenticated until manual login.
- **Recommended resolution**: Test live Supabase customer signup confirmation flow in browser/Playwright and add shared verification-return handling if needed.
- **Dependencies**: Live Supabase Auth project configuration.
- **Testing required**: Live Supabase customer email confirmation E2E test.

#### `TF-S02` — TypeScript Type Errors Under Strict Mode (`noEmit: true`) *(Resolved in Stage 0)*
- **Severity**: Medium | **Status**: **Resolved (Verified Zero Errors)** | **Category**: Build / Type Safety
- **Description**: `tsc --noEmit` could not run offline prior to dependency installation. In Stage 0 (`2026-11-27`), `npx tsc --noEmit` executed on Node `v22.23.5` with `node_modules` installed and **passed cleanly (`exit code 0`, 0 diagnostics)**.
- **Evidence**: Stage 0 verification (`docs/audit/BASELINE-VERIFICATION-REPORT.md`).
- **Recommended resolution**: Add `"typecheck": "tsc --noEmit"` script to `package.json` for CI visibility.

#### `TF-S03` — Outbound Per-Request `GET /auth/v1/user` Latency & Rate-Limit Risk Under Load
- **Severity**: Medium | **Status**: Suspected | **Category**: Performance / Scalability
- **Description**: `lib/auth-server.ts` authenticates Bearer JWTs by issuing a live HTTP request to `${SUPABASE_URL}/auth/v1/user` on every authenticated API request rather than verifying JWT signatures via JWKS/HMAC secret locally. Under heavy POS/cart traffic or Supabase rate limits, this adds external roundtrip latency inside Cloudflare Workers and risks `429` throttling.
- **Evidence**: `lib/auth-server.ts` (live fetch to Supabase `/auth/v1/user`).
- **Expected behavior**: Fast, resilient token verification within Worker SLA.
- **Actual behavior**: Unbenchmarked external HTTP hop on every API call.
- **Recommended resolution**: Benchmark under realistic POS/API concurrency; consider JWKS/JWT verification + short-lived cache or explicit status check fallback.
- **Dependencies**: Supabase Auth configuration (asymmetric JWKS vs legacy JWT secret).
- **Testing required**: Load/latency profiling against Supabase staging project.

#### `TF-S04` — Client Cart State Persistence / Multi-Vendor Checkout UX Under Reloads
- **Severity**: Low | **Status**: Suspected | **Category**: Frontend UX / State
- **Description**: `app/live-marketplace.tsx` manages customer cart in client state/storage; multi-vendor grouped checkout submits separate per-vendor orders sequentially. Failure recovery if one vendor order succeeds and another fails requires Playwright E2E verification.
- **Evidence**: `lib/customer-cart.ts` (`groupCustomerCart`), `app/live-marketplace.tsx`.
- **Expected behavior**: Partial multi-vendor checkout failures clearly isolate succeeded orders vs failed vendor carts without losing cart lines.
- **Actual behavior**: Needs live E2E browser verification.
- **Recommended resolution**: Cover with browser E2E test suite during Phase 8 testing.
- **Dependencies**: Running Miniflare + browser test runner.
- **Testing required**: Playwright multi-vendor checkout failure recovery scenario.
