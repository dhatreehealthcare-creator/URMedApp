# Stage 2C.2D — Security, Controls & Verification Test Plan

**Security Scope:** Strict isolation across `delivery` agents, `vendor` tenants, `customer` accounts, and `admin` personnel, plus database-level financial integrity and Worker integration concurrency proofs.

---

## 1. Role-Based Access Control (RBAC) Matrix

| Action / Resource | Customer | Vendor / Staff | Delivery Agent | Active Admin (`submittedBy !== self`) | Same Admin Who Submitted Remittance |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Place COD Order (`POST /api/orders`) | **Allow** | Deny | Deny | Deny | — |
| Mark `urmed` COD Order Delivered & Confirm Cash | Deny | Deny (`403`) | **Allow (Assigned Only)** | Allow (Override with audit) | Allow |
| Mark `pharmacy` / `pickup` COD Delivered (`COD-OD-01` Approved Option A) | Deny | **Allow (Own Store)** | Deny (`403`) | Allow | Allow |
| Read Own Rider COD Custody & Open Orders | Deny (`403`) | Deny (`403`) | **Allow (Own `agent_id` Only)** | Allow (via Admin API) | Allow |
| Submit COD Deposit Remittance (`POST /api/delivery/cod-remittances`) | Deny (`403`) | Deny (`403`) | **Allow (Own Collections Only)** | Deny (`403`, or admin-proxy logged) | — |
| Download Deposit Proof (`GET /api/documents/[id]`) | Deny (`403`) | Deny (`403`) | **Allow (Uploader Only)** | **Allow** | Allow |
| View All Riders Custody Queue (`/api/admin/cod-custody`) | Deny (`403`) | Deny (`403`) | Deny (`403`) | **Allow** | Allow |
| Verify or Reject Deposit Remittance | Deny (`403`) | Deny (`403`) | Deny (`403`) | **Allow** | **DENY (`403` + DB Trigger)** |
| Resolve Shortage / Approve `5320` Write-Off | Deny (`403`) | Deny (`403`) | Deny (`403`) | **Allow (Non-Rider)** | **DENY if Rider** |
| Read Vendor's Own Order COD Settlement Tag | Order Owner | **Allow (Own Orders Only)** | Assigned Only | Allow | Allow |

---

## 2. Threat Model & Key Control Mitigations

| Threat / Abuse Vector | Mitigation in Stage 2C.2D | Enforcement Layer |
| :--- | :--- | :--- |
| **Phantom Cash Confirmation / Proof-Only Bypass** | Proof upload (`POST /api/documents`) and remittance submission post **zero GL cash movement** (`1120` remains Dr balance). Only independent Admin confirmation moves `1120 -> 1012` (bank/UPI/NEFT/IMPS with `bankStatementRef`) or `1011` (`company_cash_office`), never `1013` (`COD-OD-07` Opt A). | Posting design + DB `CHECK` + API workflow |
| **Self-Verification Collusion** | Verified profile ID cannot match submitted profile ID (`verified_by_profile_id <> submitted_by_profile_id`), nor match rider's `profile_id` on discrepancy closure. | Application RBAC + `CHECK` constraint + SQLite `BEFORE INSERT` trigger |
| **Double-Allocation / Double-Deposit of Same Order** | One `cod_collections` row per `order_id`; partial unique index `cod_alloc_active_collection_uidx` on active allocations + `cod_remittance_allocations_insert_guard` cumulative trigger (`allocated <= collected`). | Unique indexes + triggers |
| **Duplicate Bank UTR / Deposit Slip Reuse** | Partial unique index `cod_remittances_bank_ref_uidx` on `(deposit_mode, UPPER(TRIM(deposit_reference))) WHERE status <> 'rejected' AND deposit_mode <> 'company_cash_office'`. | Partial unique index |
| **Cross-Rider Hijacking** | Rider cannot query or allocate `collectionIds` owned by another `agent_id`. | API scoping + SQLite trigger (`collection.agent_id = NEW.agent_id`) |
| **Vendor Privilege Escalation into Platform `1120` / `5320`** | Vendor APIs enforce `entity_scope = 'vendor'`; admin endpoints enforce `requireAdminProfile`; CoA rules block vendor JEs from touching other vendors or platform `5320` write-offs. | Route guards + `resolveGlScope` |
| **Dual Posting (`legacy` + `gl`) on Delivery** | `resolveVendorAccountingMode` + `assertNoLegacyDualPosting` enforce mutually exclusive routing in `tracking/route.ts`. | Runtime guard |
| **Doorstep Underpayment, Overpayment, or Invoice Tampering** | Strict `collectedAmountPaise === order.totalPaise` (`COD-OD-02` Approved Option A; no admin/OTP override), immutable order totals/tax splits, DB `CHECK` & `cod_collections_insert_guard` (`cod_amount_mismatch`), plus `cod_collections_update_guard`. | API validation + SQLite `CHECK` & triggers |
| **Post-Delivery COD Returns Altering `1120` or Rider Paying Refunds from COD Cash** | `sales_returns` creates vendor `Cr 2120` only; settled exclusively via separate audited non-rider payout (`Dr 2120 / Cr 1011|1013|1012`). Rider `1120`, `cod_collections`, and `cod_remittances` remain 100% immutable/unaffected (`cod_collections_update_guard`), and delivery agents receive `403` on payout routes (`COD-OD-08` Opt A). | Route RBAC + SQLite triggers + `lib/sales-returns.ts` isolation |
| **Closed Accounting Period Backdating** | Both `vendor` and `platform` periods are validated in `prepareBalancedJournalPosting` and D1 period triggers before commit. | Period resolver + `0051` triggers |

---

## 3. Comprehensive Test Plan (Unit, Trigger, & Worker Integration)

Tests must live across Node unit tests (`tests/unit/`), DB trigger/migration suites, and packaged Worker HTTP integration tests (`tests/integration/phase0-api.integration.test.mjs`). **Zero tests may relax assertions or run against mock-only databases for concurrency checks.**

### 3.1 Unit & Domain Logic Tests (`tests/unit/cod-custody.test.ts` / `.mjs`)
1. `prepareCodDeliveryGlStatements` (`urmed` GL mode, **`COD-OD-06` Approved Option A**):
   * Verifies dual-scope output in single atomic statement set: Vendor JE (`Dr 2200 [gross totalPaise]` / `Cr 4110 [subtotal], 2310/2320/2330 [GST], 4310 [deliveryFee]` + `Dr 5011 / Cr 1310`) + Platform JE (`Dr 1120 [party=rider, totalPaise]` / `Cr 2200 [totalPaise]`).
   * Asserts **exact gross `2200` equality** (`vendor 2200 Dr === platform 2200 Cr === order.totalPaise`), confirms `4310` delivery fee remains in vendor scope, verifies **zero** platform delivery revenue or platform GST ledger entries, and confirms **zero** commission deductions (Stage 2C.2E).
   * Confirms `free_quantity > 0` carries `0` COGS cost (`paid-first` valuation preserved).
   * Confirms intrastate vs interstate (`2330` IGST) `gst_tax_ledger` output row correctness on vendor scope only.
   * Rejects closed `platform` period even when `vendor` period is open (and closed `vendor` period even when `platform` is open), accepts both `open` and `soft_closed` for `system_posting`, and rejects pre-cutover `entryDate < cutoverDate`.
2. `prepareCodRemittanceVerificationGlStatements`:
   * **Exact match (`verified === allocated`, `COD-OD-07` Approved Option A):** `bank_deposit`/`upi_transfer`/`neft_imps` -> `Dr 1012 / Cr 1120 [party=rider]`; `company_cash_office` -> `Dr 1011 / Cr 1120 [party=rider]`; rejects `1013` Bank Clearing unconditionally.
   * **Underpayment / Shortage (`verified < allocated`, `COD-OD-04` Approved Option A — e.g., ₹10,000 custody vs ₹9,700 verified):** posts **only** `Dr 1012/1011 (₹9,700) / Cr 1120 [party=rider] (₹9,700)`, retains `₹300` in rider `1120`, creates `cod_discrepancies (status='open_under_investigation')`, never debits `5320` automatically, and never references `1225`.
   * **Discrepancy resolution:** `recovered_from_rider` -> `Dr 1012/1011 / Cr 1120 [party=rider]`; `approved_shortage_writeoff` -> requires authorized non-rider Admin + reason + timestamp + audit log before posting `Dr 5320 / Cr 1120 [party=rider]`.
   * **Excess rejection (`verified > allocated`, `COD-OD-05` Approved Option B):** throws conflict (`cod_excess_verification_blocked`), produces **zero** GL statements, never adds/uses `2140` or `4340`, never recognizes unexplained excess as revenue/gain (`4330`), and never mutates `allocated_amount_paise`.
3. Self-delivery (`pharmacy`) & Store Pickup (`pickup`) (`COD-OD-01` Approved Option A):
   * Verifies `Dr 1011` Cash on Hand (vendor scope) + `Cr 4110, 2310/2320/2330, 4310` + paid-first COGS (`Dr 5011 / Cr 1310`).
   * Verifies **zero** `1120` rider-custody lines, **zero** `2200` clearing lines, and `cod_collections (agent_id = NULL, platform_journal_entry_id = NULL, status = 'vendor_self_collected')`.
4. Doorstep COD Collection Enforcement (`COD-OD-02` Approved Option A):
   * **Exact full collection:** `collectedAmountPaise === order.totalPaise` succeeds, records `cod_collections`, and posts expected GL without altering locked `orders`/`order_items` totals or tax splits.
   * **Underpayment rejection:** `collectedAmountPaise < order.totalPaise` (even with admin actor or mock override flags) fails closed (`cod_amount_mismatch`, zero GL postings, zero `cod_collections`).
   * **Overpayment rejection:** `collectedAmountPaise > order.totalPaise` fails closed (`cod_amount_mismatch`, zero GL postings, zero `cod_collections`).
5. Pure helper invariants: duplicate collection IDs in batch rejected, non-cash remittance without ref/proof rejected, self-verification blocked.

### 3.2 Migration `0056` & SQLite Trigger Tests (Real D1 / SQLite)
1. **Collection Guard:** Inserting `cod_collections` for a non-COD order, non-delivered order, mismatched `agent_id`, or `collected_amount_paise <> orders.total_paise` (underpayment or overpayment) fails with SQLite `CHECK` / trigger abort (`cod_collection_invalid` / `cod_amount_mismatch`).
2. **Immutability:** `UPDATE` of `collected_amount_paise` or `DELETE` on `cod_collections`, `cod_remittances`, `cod_deposit_verifications`, `cod_discrepancies` aborts cleanly (`cod_collection_immutable` / `cod_audit_record_immutable`).
3. **Over-Allocation Trigger:** Attempting to insert an allocation exceeding `collected_amount_paise` or mixing different `agent_id`s in one remittance aborts (`cod_over_allocation`).
4. **Self-Verification DB Trigger:** Inserting `cod_deposit_verifications` where `verified_by_profile_id = submitted_by_profile_id` aborts at DB trigger level even if API check were bypassed (`cod_self_verification_forbidden`).
5. **Reconciliation View Math Check:** Across multi-rider deliveries, partial batches, rejections, shortages, recoveries, and write-offs, verify:
   `v_cod_rider_custody_summary.gl_1120_custody_balance_paise === unremitted_cash_paise + pending_verification_paise + open_shortage_paise`.

### 3.3 Packaged Worker HTTP Integration & Concurrency Tests (`tests/integration/phase0-api.integration.test.mjs`)
Run against the actual compiled OpenNext/Cloudflare Worker + migrated D1 database via Miniflare:

1. **Legacy Mode Non-Regression:**
   * Vendor with `gl_enabled = 0` completes COD `urmed` delivery -> `orders.payment_status = 'paid'`, legacy `ledger_entries` created (`CASH_BANK`), `journal_entries` count unchanged (`0` dual-posting).
2. **GL Mode End-to-End COD Cycle (Happy Path Batch Remittance) & `orders.payment_status` Invariant (`COD-OD-03` Option A):**
   * Enable GL cutover on isolated test vendor (`setupStage2c2b` pattern) + ensure open `platform` period.
   * Create 2 `urmed` COD orders (including mixed paid/free batch inventory!), verify initial `orders.payment_status = 'cod_due'`.
   * Deliver both via `delivery` token with GPS proof (`POST /api/orders/[id]/tracking`).
   * **Check 1 (Immediately Post-Collection & Gross `2200` Equality):** Verify `orders.payment_status === 'paid'`, `cod_collections.status === 'collected_by_rider'`, Vendor JE (`2200 Dr [gross totalPaise]`, `4110`, GST `2310/2320`, `4310` delivery fee, `5011/1310`, `gst_tax_ledger`) + Platform JE (`1120 Dr party=rider [gross totalPaise]`, `2200 Cr [gross totalPaise]`), asserting exact `vendor 2200 Dr === platform 2200 Cr`, zero platform `4310`/`gst_tax_ledger`, and soft-closed period compatibility.
   * **Check 2 (Post-Delivery Return Eligibility Before Remittance & `2120` Payout Isolation — `COD-OD-08` Opt A):** Confirm a post-delivery sales return via `sales_returns` succeeds on a delivered COD order while `cod_collections.status === 'collected_by_rider'` (creating vendor `Cr 2120`), then settle the return via the dedicated non-rider refund payout (`Dr 2120 / Cr 1011` or `1013`, preserving actor, reference, timestamp, and `accounting_audit_log`). Assert `cod_collections`, `cod_remittances`, and rider `1120` custody balance remain **100% unchanged**, and assert a `delivery` token attempting refund payout or refunding from COD float fails with **`HTTP 403`**.
   * **Check 3 (Proof Upload & Pending Verification — `COD-OD-07` Opt A):** Rider uploads `cod_deposit_proof` (`POST /api/documents`) -> confirm **zero GL journals** triggered by upload; reject remittance submit without `depositReference`/`proofDocumentId` for `bank_deposit` -> `400`; reject duplicate `depositReference` across batches -> `409`; submit valid batch -> `orders.payment_status` remains `'paid'`, `cod_collections.status === 'remitted_pending_verification'`, and `1120` GL balance has NOT decreased yet.
   * Distinct active Admin verifies batch (`POST /api/admin/cod-remittances/[id]/verify` with `bankStatementRef`) -> `200`, Platform JE (`Dr 1012 / Cr 1120 [party=rider]`, never `1013`), rider's `1120` balance drops to `0`; duplicate verify attempt with new key fails `409` (`cod_remittance_already_finalized`); also test `company_cash_office` -> `Dr 1011 / Cr 1120` and confirm `proof_document_id`, `verified_by_profile_id`, `verified_at`, and `accounting_audit_log` preserved.
   * **Check 4 (Post-Verification):** Verify `cod_collections.status === 'verified_settled'` and `orders.payment_status` remains `'paid'` (remittance verification does not alter `orders.payment_status`).
3. **Underpayment / Shortage Retention (`1120`), Recovery, Excess Rejection (`409`), & Approved `5320` Write-Off (`COD-OD-04` Opt A & `COD-OD-05` Opt B):**
   * Deliver orders totaling `₹10,000` (1000000 paise) -> Remit `₹10,000`.
   * **Excess rejection test:** Distinct Admin attempts `POST /api/admin/cod-remittances/[id]/verify` with `verifiedAmountPaise = 1020000` (`> 1000000`) -> returns **`HTTP 409`** (`cod_excess_verification_blocked`), **zero GL journals posted**, **no `2140`/`4340`/`4330` postings**, remittance stays `submitted`, `allocated_amount_paise` remains unchanged (`1000000`), and `accounting_audit_log` records the blocked attempt. (Also verify Finance can `/reject` with audit reason and resubmit with missing order included before exact verification.)
   * **Underpayment / Shortage test:** Admin verifies `₹9,700` -> `verified_short`, `cod_discrepancies (status='open_under_investigation', amount_paise=30000)` created, `1120` balance remains **`₹300`** (`30000` paise) against rider (`0` posted to `5320`; `0` `1225` accounts).
   * **Shortage recovery & write-off:** Resolve `₹200` via rider UPI recovery -> `Dr 1012 / Cr 1120 [party=rider]`, `1120` balance drops to `₹100`. Reject `5320` write-off without reason/unauthorized role -> `400`/`403`; then authorized non-rider Admin approves `₹100` write-off with reason -> `Dr 5320 / Cr 1120 [party=rider]`, `accounting_audit_log` captures actor, reason, and timestamp, discrepancy closed, `1120` balance drops to `0`, and `v_cod_rider_custody_summary` identity holds at every step.
4. **Remittance Rejection & Resubmission:**
   * Rider submits batch -> Admin rejects with reason -> `0` GL entries posted, collections return to `collected_by_rider`, rider resubmits with corrected UTR -> succeeds (`201`) -> Admin verifies -> `1120` clears.
5. **Pre-Delivery COD Cancellation, Failed Delivery & Doorstep Amount Guard (`COD-OD-02`):**
   * **Exact collection:** Delivered `urmed` COD order with `collectedAmountPaise === order.totalPaise` commits `cod_collections`, `orders.payment_status = 'paid'`, and vendor/platform JEs with locked `orders`/`order_items` tax splits untouched.
   * **Underpayment & overpayment rejection:** Delivering with `collectedAmountPaise < order.totalPaise` or `collectedAmountPaise > order.totalPaise` (tested under both `delivery` and `admin` tokens) returns **`HTTP 409`** (`cod_amount_mismatch`), leaving order undelivered with `0` `cod_collections` and `0` GL journals.
   * **Failed delivery / pre-delivery cancel:** Customer unable to pay full amount -> rider marks failed/undelivered and stock returns -> `0` revenue (`4110`), `0` output GST, `0` `1120`, `0` `2200`, `0` `cod_collections`. Pre-delivery cancel similarly restores stock with `0` GL journals.
6. **Concurrent HTTP Stress Tests (`Promise.allSettled`):**
   * **Concurrency Case A — Simultaneous Remittance Submissions for Overlapping Orders:** Dispatch two parallel `POST /api/delivery/cod-remittances` calls selecting `[collectionA, collectionB]` and `[collectionB, collectionC]` with distinct idempotency keys. Verify **exact winner (`201`) + loser (`409`)**, total active allocation on `collectionB` never exceeds `collected_amount_paise`, and `collectionC` remains cleanly allocatable afterward.
   * **Concurrency Case B — Concurrent Admin Verify vs Verify / Verify vs Reject:** Fire parallel `verify` and `reject` (or two `verify`s with different amounts) on the same `remittanceId`. Verify **exactly 1 terminal decision wins (`200`)** and the other returns `409`, with **zero duplicate platform GL journals**.
   * **Concurrency Case C — Duplicate Delivery Completion Race:** Two parallel `POST /api/orders/[id]/tracking` (`delivered`) requests on same COD order -> exactly 1 `cod_collections`, 1 vendor JE, 1 platform JE.
7. **Authorization & Privacy Negative Tests:**
   * Vendor attempts `GET /api/admin/cod-custody` or `POST /api/admin/cod-remittances/[id]/verify` -> `403`.
   * Rider A attempts to remit Rider B's collection -> `403`/`409`.
   * Customer attempts any `/api/delivery/cod-*` or `/api/admin/cod-*` endpoint -> `403`.
   * Admin who created/submitted remittance attempts self-verification -> `403`.
8. **Period Closed Rollback Atomicity (Dual-Scope `COD-OD-06` Check):**
   * Test both asymmetric failures: (a) close `platform` period while `vendor` period is `open`, and (b) close `vendor` period while `platform` period is `open` -> attempt `urmed` COD delivery -> fails (`409 accounting_period_closed`) and **entire D1 batch rolls back**: order stays non-delivered (`payment_status = 'cod_due'`), `delivery_assignments` unchanged, `0` `cod_collections`, `0` vendor JE, `0` platform JE (`2200` remains `0` across both scopes)! Also confirm delivery succeeds cleanly when both periods are `soft_closed`.
