# Stage 2C.2D — Implementation Plan

**Current Phase:** Phase 1 (Planning Only — Do NOT implement code until Phase 1 sign-off & blocking Open Decisions are approved).
**Prerequisites Completed:** Stage 2C.2C Final Independent Approval Audit passed (`APPROVE STAGE 2C.2D`).
**Cutover Guardrail:** Production & default vendor `gl_enabled` **must remain `0`** throughout all Stage 2C.2D development and verification.

---

## 1. Pre-Implementation Sign-Off Checklist (Approval Gates)

### Approved Decisions
* **`COD-OD-01` — APPROVED (Option A):** Pharmacy self-delivery (`delivery_method = 'pharmacy'`) and counter-pickup (`delivery_method = 'pickup'`) COD are accounted directly in the **vendor entity** (`Dr 1011` Cash on Hand) and **must not** post to platform `1120` rider custody or inter-entity clearing `2200`. URMed fleet deliveries (`delivery_method = 'urmed'`) continue using the platform rider-custody workflow. *(Removed from unresolved blockers.)*
* **`COD-OD-02` — APPROVED (Option A):** Full collection or non-delivery (`collectedAmountPaise === order.totalPaise`). Partial/short collection and overpayment are prohibited (no admin/OTP override); locked invoice totals and tax splits remain immutable at doorstep; non-payment / inability to pay full amount is marked failed/undelivered with goods returned to the pharmacy and zero revenue/GST/`1120`/`2200` postings. *(Removed from unresolved blockers.)*
* **`COD-OD-03` — APPROVED (Option A):** Immediately set `orders.payment_status = 'paid'` on successful delivery and exact full COD cash collection (customer obligation settled at doorstep; do not wait for deposit verification); track rider custody/remittance solely via `cod_collections.status`; preserve existing `sales_returns` eligibility for `'paid'` / `'partially_refunded'` orders; remittance verification never modifies `orders.payment_status`. *(Removed from unresolved blockers.)*

* **`COD-OD-04` — APPROVED (Option A):** At deposit verification, clear only verified cash (`Dr 1012/1011, Cr 1120` `party=rider`), keep open shortage outstanding in `1120` against that rider under `cod_discrepancies (open_under_investigation)`, clear on rider recovery (`Dr 1012/1011, Cr 1120`), and transfer to expense `5320` only upon explicit authorized Admin write-off approval with actor, reason, timestamp, and audit trail. Do **not** create or use a `1225` account; preserve the `1120` rider reconciliation identity. *(Removed from unresolved blockers.)*
* **`COD-OD-05` — APPROVED (Option B):** Reject remittance verification with **`HTTP 409`** whenever `verifiedAmountPaise > allocatedAmountPaise`. Do **not** add CoA accounts `2140` or `4340` in Stage 2C.2D, do **not** post unsupported/unbalanced journals or recognize unexplained excess as revenue/gain, do **not** silently alter/reallocate `allocated_amount_paise`, keep the remittance pending reconciliation until Finance identifies missing allocations or resolves offline, and preserve full audit records of blocked/rejected attempts. *(Removed from unresolved blockers.)*
* **`COD-OD-06` — APPROVED (Option A):** For `urmed` fleet COD deliveries: Vendor entity posts `Dr 2200` (gross COD total) / `Cr 4110` (product revenue), `Cr 2310/2320/2330` (output GST), `Cr 4310` (delivery fee income, retained in vendor entity) + `Dr 5011 / Cr 1310`; Platform entity posts `Dr 1120` (`party_type = 'rider', party_id = agent.id`) / `Cr 2200` for the exact same gross COD amount. Both `vendor` and `platform` periods must be `open` or `soft_closed`; both JEs and operational updates commit atomically; zero platform delivery-fee revenue or platform GST invoicing; commissions and net vendor payouts stay deferred to Stage 2C.2E. *(Removed from unresolved blockers.)*
* **`COD-OD-07` — APPROVED (Option A):** Bank/UPI/NEFT/IMPS deposits debit `1012` (*Bank Current Account*) requiring unique `deposit_reference`, uploaded `cod_deposit_proof`, and independent Admin bank/transaction confirmation (`bank_statement_ref`); company office cash handovers debit `1011` (*Cash on Hand*) requiring authorized physical receipt confirmation; uploading proof or submitting a remittance never triggers GL movement; duplicate references and duplicate verifications are rejected; proof, verifier identity, timestamp, and audit history are preserved; `1013` (*Bank Clearing*) is never used. *(Removed from unresolved blockers.)*
* **`COD-OD-08` — APPROVED (Option A):** Delivered COD orders remain eligible for `sales_returns`, creating vendor `Cr 2120 — Customer Refunds Payable`, settled exclusively through a separate, explicitly authorized, audited non-rider refund payout (`Dr 2120 / Cr cash or bank`) preserving actor, timestamp, reference, proof, and audit history. Customer returns and payouts must never reduce `1120`, modify/net against `cod_collections` or `cod_remittances`, or allow riders to pay refunds from unremitted COD cash. Inter-entity settlement coordination remains deferred to Stage 2C.2E. *(Removed from unresolved blockers.)*
* **`COD-OD-09` — APPROVED (Option A):** Maximum rider COD custody threshold ₹25,000 (`2500000` paise) default (configurable), remittance deadline 48 hours from collection (configurable), whole-order allocation only on submission, Admin visibility & alerts for threshold breaches, and no automatic dispatch lock by default. *(All decisions `COD-OD-01` through `COD-OD-09` approved; zero unresolved blockers remain.)*

---

## 2. Sequenced Implementation Architecture (Phase 2 Blueprint)

### Step 1 — Sequences & Migration `0056` *(No CoA Account Additions)*
* **Files:** `drizzle/0056_stage2c2d_cod_custody_remittance.sql`, `drizzle/meta/_journal.json`, `db/schema.ts`, `lib/sequence.ts`. *(Per `COD-OD-04` Option A and `COD-OD-05` Option B, `lib/chart-of-accounts.ts` requires **zero** new CoA accounts in Stage 2C.2D.)*
* **Work:**
  * Add `cod_collections`, `cod_remittances`, `cod_remittance_allocations`, `cod_deposit_verifications`, `cod_discrepancies`, view `v_cod_rider_custody_summary`, partial unique indexes, and all `BEFORE INSERT/UPDATE/DELETE` guards.
  * Seed `entity_sequences` rows and update `SEQUENCE_TABLES` in `lib/sequence.ts`.
  * Verify `cod_deposit_proof` support in `stored_documents` / `/api/documents`.
  * Ensure zero impact to existing `gl_enabled = 0` legacy workflows.

### Step 2 — Domain Services & GL Posting Helpers
* **New Modules:**
  * `lib/cod-gl.ts`: Pure & D1-statement builders (`prepareCodUrmedDeliveryGlStatements`, `prepareCodSelfDeliveryGlStatements`, `prepareCodVerificationGlStatements`, `prepareCodDiscrepancyResolutionGlStatements`), enforcing dual-scope `vendor` + `platform` open-period checks, cutover date enforcement, `1120` rider control party binding, and balanced JE checks.
  * `lib/cod-custody.ts`: Service layer for COD collection recording, rider custody queries, batch remittance submission (atomic batch + idempotency fingerprint), admin verification/rejection (RBAC + non-self-verification), and discrepancy resolution.
* **Existing Module Updates:**
  * `app/api/orders/[id]/tracking/route.ts`: Replace Stage 2C.2C `OD-02` HTTP `409` gate with full COD collection & GL posting for GL-mode orders; preserve exact legacy `CASH_BANK` posting when `mode === 'legacy'` (guarding `assertNoLegacyDualPosting`).
  * `lib/sales-gl.ts` / `lib/gl-posting.ts`: Reuse `resolveOutputSupplyContext`, `prepareBalancedJournalPosting`, `reverseJournalEntry`, and `mapPostingDbError` (extend `mapPostingDbError` to translate new SQLite trigger codes `cod_self_verification_forbidden`, `cod_over_allocation`, `cod_collection_invalid`, etc. cleanly to `409`/`403` `GlDomainError`).
  * `app/api/documents/route.ts` & `app/api/documents/[id]/route.ts`: Support `cod_deposit_proof` upload (for `delivery` & `admin`) and strict download authorization.
  * `lib/sales-returns.ts`: Add audited non-rider online COD `2120` refund payout helper (`Dr 2120 / Cr cash or bank`, reusing `refund_payouts` without touching `1120`/`cod_*` per `COD-OD-08` Option A).

### Step 3 — Delivery, Admin & Return-Payout REST API Endpoints
* **New API Route Handlers:**
  * `app/api/delivery/cod-custody/route.ts` (`GET`)
  * `app/api/delivery/cod-remittances/route.ts` (`POST`)
  * `app/api/admin/cod-custody/route.ts` (`GET`)
  * `app/api/admin/cod-remittances/[id]/route.ts` (`GET`)
  * `app/api/admin/cod-remittances/[id]/verify/route.ts` (`POST`)
  * `app/api/admin/cod-remittances/[id]/reject/route.ts` (`POST`)
  * `app/api/admin/cod-discrepancies/[id]/resolve/route.ts` (`POST`)
  * `app/api/vendor/sales-returns/[id]/payout/route.ts` (`POST`, non-rider `2120` settlement per `COD-OD-08` Option A)
* Enforce `Cache-Control: private, no-store`, strict schema validation, idempotency replay checks, and `requireLocalProfile` / `requireAdminProfile`.

### Step 4 — Delivery & Admin User Interfaces
* **Files:** `app/operations-centers.tsx`, `app/requirements-portal.tsx`, and focused modular UI components (e.g., `app/delivery-cod-center.tsx`, `app/admin-cod-custody-center.tsx`).
* **Work:**
  * Add Rider COD Custody Summary + Delivery Cash Collection Checkbox + Batch Deposit Submission + Remittance History to `DeliveryOperationsCenter`.
  * Add Admin COD Reconciliation & Discrepancy Workbench section to `RequirementsPortal` (`admin` portal).
  * Confirm mobile responsiveness, accessible error/status banners, and zero vendor leakage.

### Step 5 — Unit, Trigger & Packaged Worker HTTP Integration Tests
* **Files:** New unit test file(s) (`tests/unit/cod-custody.test.ts` / `cod-triggers.test.mjs`) + new Stage 2C.2D test section in `tests/integration/phase0-api.integration.test.mjs`.
* Run full mandatory validation suite after final edit: TypeScript check, ESLint, unit tests, Next/OpenNext build, artifact validation, and Miniflare HTTP integration suite.

### Step 6 — Implementation Report & Independent Read-Only Audit Gate
* Produce `docs/audit/STAGE-2C.2D-IMPLEMENTATION-REPORT.md` documenting exact modified files, migrations, and complete command outputs.
* **Pause for Fresh Independent Read-Only Audit** before considering Stage 2C.2E (Vendor Payouts, Platform Commission & Inter-Entity `2200` Settlement).

---

## 3. Risks, Dependencies & Legacy Compatibility

| Risk / Dependency | Severity | Mitigation Strategy |
| :--- | :--- | :--- |
| **Missing Open `platform` Accounting Period Blocks Vendor COD Delivery** | **High** | Dual-period preflight check (`vendor` + `platform`) cleanly surfaces actionable `accounting_period_closed` error (`409`) BEFORE any DB mutation; admin runbook & test harness ensure `platform` periods are opened during cutover setup. |
| **Partial D1 Batch Failure Leaves Orphaned Order Status / Stock Deduction** | **Critical** | Combine order `delivered` transition, `delivery_assignments`, `delivery_events`, `cod_collections`, JE-A (`vendor`), and JE-B (`platform`) into **one atomic `db.batch()`** (pre-allocating all IDs via `allocateEntityId`). |
| **Dual-Entity COD Scope (`urmed` vs `pharmacy`/`pickup`)** | **Resolved (`COD-OD-01` Option A)** | `pharmacy`/`pickup` route strictly to vendor `1011` (zero `1120`/`2200`); `urmed` routes via dual-scope `2200` clearing and `1120` platform rider custody. |
| **Legacy Mode (`gl_enabled = 0`) Behavioral Regression** | **High** | Preserve existing `tracking/route.ts` legacy branch intact; verify in integration tests that legacy vendors do not touch `journal_entries` or break existing legacy tests. |
| **Post-Delivery Return Reversing `1120` Incorrectly** | **High** | Explicit design boundary: returns hit vendor `4210`/`2120` only (`lib/sales-gl.ts`); rider `1120` custody ledger stays untouched. |
| **Cross-Stage Dependency with Stage 2C.2E** | **Medium** | Inter-entity `2200` balances (`vendor Dr == platform Cr`) accumulate cleanly per delivered `urmed` COD order so Stage 2C.2E can batch vendor settlements directly against `2200` without retroactive backfills. |

---

## 4. Phase 2 Acceptance Criteria (Definition of Done)

Stage 2C.2D implementation cannot be marked complete until every item below is verified:
1. Migration `0056` applies cleanly on top of `0055` on a fresh database and upgrades an existing pre-`0056` database without data loss.
2. `gl_enabled` remains `0` in default/production configuration; existing legacy COD integration tests continue to pass untouched.
3. In GL mode (`gl_enabled = 1`), `urmed` COD delivery atomically creates `cod_collections` + balanced `vendor` JE + balanced `platform` JE (`1120` `party_type='rider'`) or rolls back 100% cleanly on error/closed period.
4. Batch remittance submission and admin verification (`verified_matched`, `verified_short`, `rejected`, shortage recovery, shortage `5320` write-off) maintain exact trial balance and exact equality between `v_cod_rider_custody_summary` and `1120` GL balances.
5. Self-verification, cross-rider batching, double-remittance concurrency, and vendor access to company/platform custody all fail cleanly in both SQLite triggers and Miniflare HTTP integration tests.
6. All 6 validation gates (`typecheck`, `lint`, `unit tests`, `build`, `artifact validation`, `integration tests`) pass on the final workspace tree with zero skipped assertions.
