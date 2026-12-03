# URMedApp — Stage 1C Implementation Report: Operational Workflow Completion

> **Date:** 2026-11-27
> **Stage:** 1C — Operational Workflow Completion (`TF-006`, `TF-019`, `TF-014`, `TF-010`)
> **Preconditions:** Stage 0 (`BASELINE-VERIFICATION-REPORT.md`), Stage 1A (`STAGE-1A-OUTBOX-IMPLEMENTATION-REPORT.md`), and Stage 1B (`STAGE-1B-FINANCIAL-SECURITY-IMPLEMENTATION-REPORT.md`) completed and preserved.
> **Constraints:** SQLite / Cloudflare D1 preserved (`0` schema changes, `0` new migrations, `0` PostgreSQL migration changes); zero dependency upgrades; Stage 1B payment/refund logic untouched.

---

## 1. Executive Summary

Stage 1C completed four verified operational workflow and UX gaps across delivery proof capture, admin outbox governance, offline POS & customer safety reminders, and storefront navigation controls:

1. **`TF-006` (Delivery Proof Workflow):** Enabled `"delivery_proof"` document uploads (`jpg`, `jpeg`, `png`, `pdf`) exclusively for the delivery rider assigned to an active order (`assigned`, `picked_up`, or `out_for_delivery`) when `proof_document_id` is unset. Bound proof uploads directly to `delivery_assignments.proof_document_id` and supported optional `proofDocumentId` attachment at the `"delivered"` milestone without permitting unauthorized attachment or overwrite (`409`). Exposed authenticated proof upload and download controls in `DeliveryOperationsCenter` and `CustomerOrderHistory`.
2. **`TF-019` (Admin Email Outbox Endpoint & UI):** Implemented `GET` and `POST /api/admin/email-outbox` protected by `requireAdminProfile` with `Cache-Control: private, no-store`, masked recipient addresses, and `dead_letter`-only retry (`409` on non-`dead_letter` states), backed by a compact `"Transactional email delivery"` operations card inside `AdminOperationsCenter`.
3. **`TF-014` (Offline POS Rx Selection & Pill Reminder Edit/Delete):** Added a direct approved unused prescription capture selector and `"Use capture"` action in `OfflinePosCenter` (`app/offline-pos.tsx`) powered by a `usedInSaleId` projection in `GET /api/vendor/pos/prescriptions`, and added owner-scoped `update_reminder` and `delete_reminder` actions + UI controls in `app/api/customer/safety/route.ts` and `CustomerSafetyCenter`.
4. **`TF-010` (Homepage Interactive Storefront Controls):** Extracted pure storefront navigation helpers into `lib/storefront-navigation.ts` and wired `app/page.tsx`, `app/requirements-portal.tsx`, and `app/live-marketplace.tsx` so the delivery location selector toggles a helpful location popover, `"Popular:"` and category chips filter medicine search state cleanly, and `"Add in live cart"` navigates to `/customer?section=orders&addInventoryId=<id>` where the cart adds the selected inventory item automatically.

---

## 2. Changes Implemented by Area

### 2.1 Delivery Proof Workflow (`TF-006`)
- **`app/api/documents/route.ts`**:
  - Enabled `"delivery_proof"` inside `allowedPurposes` (`jpg`, `jpeg`, `png`, `pdf` via `proofExtensions` and `matchesSignature` magic-byte checks).
  - Enforced authorization **before** buffering bytes (`file.arrayBuffer()`), reserving D1 metadata, or calling `getR2().put()`: verifies `profile.role === "delivery"`, `orderId` lookup on `delivery_assignments` where `rider_profile_id = profile.id`, active status (`assigned`, `picked_up`, or `out_for_delivery`), and `proof_document_id IS NULL` (`409` if already recorded).
  - Atomically sets `stored_documents.status = 'active'` and binds `delivery_assignments.proof_document_id` in the same D1 batch (`AND proof_document_id IS NULL`), rolling back R2 and deleting the pending document record if a concurrent request binds a proof first.
- **`app/api/orders/[id]/tracking/route.ts`**:
  - Accepts optional `proofDocumentId` only when `profile.role === "delivery"` and `status === "delivered"`.
  - Validates ownership (`owner_profile_id = profile.id`), vendor match, `purpose = 'delivery_proof'`, `status = 'active'`, rejects proof replacement (`409`), and uses `COALESCE(proof_document_id, ?)` on `delivery_assignments`.
- **`app/api/delivery/route.ts`, `app/api/customer/orders/[id]/route.ts`, `app/api/vendor/orders/[id]/route.ts`**:
  - Expose `proofDocumentId` from `delivery_assignments` on delivery tasks and order detail responses so authorized participants can retrieve the proof via existing `GET /api/documents/[id]` access rules.
- **`app/operations-centers.tsx` (`DeliveryOperationsCenter`) & `app/customer-order-history.tsx` (`CustomerOrderHistory`)**:
  - Delivery dashboard supports uploading a `delivery_proof` image/PDF per active delivery assignment (before or alongside `"Mark delivered"`) and downloading stored proof via authenticated Bearer requests.
  - Customer order detail renders `"Delivery proof recorded"` download button when `detail.proofDocumentId` is present.

### 2.2 Admin Email Outbox API & UI (`TF-019`)
- **`app/api/admin/email-outbox/route.ts`** (new):
  - `GET`: Enforces `requireAdminProfile(request)`, parses optional `status` filter (`queued`, `processing`, `sent`, `failed`, `dead_letter`), returns `{ counts, items }` from `listTransactionalEmailOutbox`, and responds with `Cache-Control: private, no-store`.
  - `POST`: Enforces `requireAdminProfile(request)`, requires `{ action: "retry_dead_letter", outboxId }` (`400` on invalid payload), delegates to `retryDeadLetterEmail({ db, outboxId, actorProfileId: admin.id, cfRay })`, maps `TransactionalEmailOutboxError` (`400`, `404`, `409`), and returns `Cache-Control: private, no-store`.
- **`app/operations-centers.tsx` (`AdminOperationsCenter`)**:
  - Added a compact `"Transactional email delivery"` section on the overview tab displaying status counts, masked recipient emails, error code summaries, and a `"Retry"` button rendered exclusively for `dead_letter` entries.

### 2.3 Offline POS Rx Capture & Pill Reminder Edit/Delete (`TF-014`)
- **`app/api/vendor/pos/prescriptions/route.ts`**:
  - Adds `usedInSaleId` (`(SELECT s.id FROM offline_sales s WHERE s.offline_prescription_id = op.id ORDER BY s.id DESC LIMIT 1)`) to `GET` responses.
- **`app/offline-pos.tsx` (`OfflinePosCenter`)**:
  - Adds an approved unused prescription capture dropdown in the sale form and `"Use capture"` / `"Linked to sale #<id>"` controls in the counter Rx review queue while preserving manual numeric capture ID entry.
- **`app/api/customer/safety/route.ts` & `app/operations-centers.tsx` (`CustomerSafetyCenter`)**:
  - Validates positive integer `reminderId` on `toggle_reminder`, adds `update_reminder` (title, dosage, scheduleTime, note) and `delete_reminder` actions scoped strictly by `customer_profile_id = profile.id` (`404` when absent or owned by another user) with `audit_events` logging.
  - Adds inline reminder Edit and Delete buttons in `CustomerSafetyCenter`.

### 2.4 Storefront Navigation & Cart Handoff (`TF-010`)
- **`lib/storefront-navigation.ts`** (new):
  - Centralizes `STOREFRONT_POPULAR_SEARCHES`, `STOREFRONT_CATEGORY_QUERIES`, `storefrontAddToCartUrl`, and `parseCustomerPortalIntent`.
- **`app/page.tsx`, `app/requirements-portal.tsx`, `app/live-marketplace.tsx`**:
  - Header delivery location button toggles an accessible popover (`aria-expanded`) linking signed-in/returning customers to saved addresses in `/customer?section=orders`.
  - `"Popular:"` tags and `"Medicines by Category"` cards filter the live storefront query and focus the search input.
  - `"Add in live cart"` navigates to `/customer?section=orders&addInventoryId=<id>`; `RequirementsPortal` reads the query parameter via `parseCustomerPortalIntent` and passes `pendingAddInventoryId` to `LiveMarketplace`, which fetches public inventory if needed and adds the item once cleanly.

---

## 3. Database Schema & Migrations

- **Migrations Added:** **None (`0` new migrations).**
- **Justification:** Existing D1 tables (`delivery_assignments.proof_document_id`, `stored_documents`, `transactional_email_outbox`, `offline_sales.offline_prescription_id`, and `pill_reminders` with zero foreign-key dependents) already supported every Stage 1C requirement without schema modifications.

---

## 4. Security & Operational Limitations Review

1. **Authorization Ordering & Tenant Isolation (`TF-006`, `TF-019`, `TF-014`):**
   - `POST /api/documents` (`delivery_proof`) authorizes `delivery` role and active assignment *before* reading upload bytes or writing R2/D1 records; cross-rider uploads return `404`/`403` and duplicate proof uploads return `409`.
   - `POST /api/orders/[id]/tracking` verifies ownership, vendor assignment, purpose, active status, and atomic `COALESCE(proof_document_id, ?)`.
   - `GET`/`POST /api/admin/email-outbox` enforces `requireAdminProfile` (`401`/`403`), strips unmasked addresses (`toEmailMasked` only), rejects non-`dead_letter` retries (`409`), and returns `Cache-Control: private, no-store`.
   - `update_reminder` and `delete_reminder` restrict mutations via `AND customer_profile_id = ?`.
2. **Malware Scanning Limitation (`SA-001` — Explicitly Documented):**
   - `POST /api/documents` enforces extension allowlists, MIME checks, `MAX_UPLOAD_BYTES` limits, and magic-byte header validation (`matchesSignature`), recording `malware_status = 'content_validated'`.
   - **No external antivirus/malware scanning provider (such as ClamAV or Cloudflare AV scanning) is currently configured or integrated.** Uploaded files are validated structurally and by content signature, **not** scanned for malware payloads; `SA-001` remains open until production AV integration is added.
3. **UI Verification Scope:**
   - Homepage controls, POS capture linking, reminder CRUD UI, and delivery proof upload/download UI are verified via `tests/stage1c-operational-workflows.test.mjs`, TypeScript strict checking, ESLint, Vite/Vinext production build, and Miniflare API integration tests. Real headless browser DOM automation (Playwright) is not installed/configured in this repository and remains deferred.

---

## 5. Stage 1C Regression Tests & Verification

- **Unit Tests Added/Updated:**
  - `tests/stage1c-operational-workflows.test.mjs` (new): Covers `storefront-navigation` URL/intent parsing, homepage/POS/reminder/delivery-proof UI wiring checks, `admin/email-outbox` handler guards & masking (`401`, `403`, `409`, `no-store`), and `customer/safety` reminder CRUD authorization & validation.
  - `tests/document-upload-hardening.test.mjs`: Updated for `delivery_proof` role/assignment/active/no-overwrite authorization instead of static `409`.
  - `tests/admin-authorization.test.mjs`: Added `/api/admin/email-outbox` auth/store/admin-gate coverage.
- **Integration Tests Updated:**
  - `tests/integration/phase0-api.integration.test.mjs`: Expanded from `22` to `23` Miniflare scenarios, adding live end-to-end verification for `delivery_proof` upload authorization (`403`/`404`/`201`/`409`), rider `delivered` attachment, customer/vendor proof download (`200`), cross-tenant block (`403`/`404`), admin outbox `GET` masking + `409` non-dead-letter rejection + `dead_letter` retry + double-retry `409`, POS `usedInSaleId` capture tracking, and customer `update_reminder` / `delete_reminder` ownership isolation.
- **Verification Status:** Verified after documentation updates in `docs/audit/TEST-COVERAGE-REPORT.md` (`tsc --noEmit`, `npm run lint`, `npm run test:unit`, `npm run build`, `npm run validate:artifact`, `npm run test:integration`).
