# URMedApp — Stage 2C.2F Phase 0 Independent Audit Findings Register

**Audit Date:** 2026-11-30 IST  
**Severity Summary:** `0` Critical, `0` High, `2` Medium, `2` Low, `1` Informational

---

## P0-AUD-01 — Premature `delivery_agents` & Sequence Mutation Before Platform GL Activation Gate

- **Severity:** **Medium**
- **Exact File & Function:** [`app/api/orders/[id]/tracking/route.ts`](file:///D:/Dhatree/URMedApp/app/api/orders/%5Bid%5D/tracking/route.ts#L173-L297) (`POST` handler), calling [`prepareCodUrmedDeliveryGlStatements`](file:///D:/Dhatree/URMedApp/lib/cod-gl.ts#L133-L163).
- **Reproduction Scenario:**
  1. Enable GL for Vendor `#1` (`vendor.gl_enabled = 1`) while Platform GL remains disabled (`platform.gl_enabled = 0`).
  2. Assign a `urmed` COD order (`order_id`) to a delivery rider.
  3. Have the delivery rider call `POST /api/orders/[id]/tracking` with `status = "delivered"`, valid `codConfirmation`, and fresh browser GPS `locationProof` (`capturedAt`).
- **Actual Observed Behaviour:**
  - Lines `173–176` immediately execute `UPDATE delivery_agents SET current_latitude=?, current_longitude=?, updated_at=? WHERE profile_id=? AND julianday(updated_at)<julianday(?)` against D1, persisting the GPS proof timestamp (`locationProof.capturedAt`).
  - Line `272` allocates an ID from `entity_sequences` (`allocateEntityId(db, "cod_collections")`).
  - Line `277` calls `prepareCodUrmedDeliveryGlStatements`, which throws `GlDomainError` (`409 platform_gl_disabled`) at `lib/cod-gl.ts:162` (`assertPlatformGlActive`).
- **Expected Behaviour:** Disabled platform GL (`platform.gl_enabled = 0`) must reject before any business-state mutation or sequence allocation so retrying after configuration/fix does not fail on consumed state.
- **Financial, Security or Operational Impact:**
  - Zero GL or COD financial corruption (`journal_entries`, `cod_collections`, and `orders` are never written because `db.batch` does not run).
  - Operational defect if vendor GL is ever active while platform GL is disabled: the rider's valid GPS timestamp is consumed (`updated_at` advanced), causing immediate retries with the same `locationProof` to return `409` (`"This delivery location proof was already used. Capture a fresh position"`), and a `cod_collections` sequence number is burned.
- **Recommended Correction:** Check `assertPlatformGlActive(db, entryDate)` before `UPDATE delivery_agents` (lines `173–176`) and `allocateEntityId(db, "cod_collections")` (line `272`) for `urmed` COD deliveries in `gl` mode, or move the `delivery_agents` geolocation `UPDATE` inside the final atomic `db.batch(statements)`.

---

## P0-AUD-02 — Reversed `opening_balance` `1120` Journal Breaks COD Custody Reconciliation

- **Severity:** **Medium**
- **Exact File & Function:** [`drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql`](file:///D:/Dhatree/URMedApp/drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql#L21-L32) (`v_cod_rider_custody_summary` view) and [`lib/cod-custody.ts`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L795-L802) (`getAdminCodCustodyOverview`).
- **Reproduction Scenario:**
  1. In Phase 1+, post an `opening_balance` journal entry debiting account `1120` (`party_type = 'rider'`, `party_id = 1`, `amount = 50,000` paise).
  2. Reverse that journal entry using [`reverseJournalEntry`](file:///D:/Dhatree/URMedApp/lib/gl-posting.ts#L1161-L1317), which sets original JE `status = 'reversed'` and posts a counter-entry with `entry_type = 'reversal', status = 'posted'` (`credit_paise = 50,000` on `1120`).
  3. Call `getAdminCodCustodyOverview(db)`.
- **Actual Observed Behaviour:**
  - `gl_1120_custody_balance_paise` sums all `je.status IN ('posted', 'reversed')` lines on `1120`: `+50,000 - 50,000 = 0`.
  - `opening_balance_1120_paise` filters `WHERE ... je.entry_type = 'opening_balance' AND je.status IN ('posted', 'reversed')`, so it counts the `'reversed'` original `+50,000` while excluding the `'reversal'` JE `-50,000`, returning `50,000`.
  - `getAdminCodCustodyOverview` evaluates `0 === 0 + 0 + 0 + 50,000 - 0` and reports `reconciled: false` (`allRidersReconciled: false`).
- **Expected Behaviour:** Reversing an `opening_balance` `1120` journal should leave `opening_balance_1120_paise = 0` so `gl_1120_custody_balance_paise` and custody subledger components continue to reconcile (`reconciled: true`).
- **Financial, Security or Operational Impact:** False reconciliation failure on Admin COD Custody overview if an opening custody journal is corrected via reversal during Stage 2C.2F Phase 1+. Zero impact during Phase 0 (`gl_enabled = 0`, zero opening journals).
- **Recommended Correction:** Update `opening_balance_1120_paise` in `v_cod_rider_custody_summary` (in a Phase 1 migration and PostgreSQL port) to filter `je.status = 'posted'` (`AND je.entry_type = 'opening_balance'`), or explicitly include `entry_type = 'reversal'` entries whose `reverses_journal_id` targets an `opening_balance` journal.

---

## P0-AUD-03 — Pre-`0050`/`0053` `purchase_receipts` Without Backfilled Totals Resolve to `receivedPaise = 0`

- **Severity:** **Low**
- **Exact File & Function:** [`lib/supplier-payments.ts`](file:///D:/Dhatree/URMedApp/lib/supplier-payments.ts#L27-L50) (`receivedPurchaseLiabilitySql`, called by `listSupplierPayments` and `recordSupplierPayment`) and [`drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql`](file:///D:/Dhatree/URMedApp/drizzle/0058_stage2c2f_phase0_reconciliation_guards.sql#L82-L100) (`supplier_payments_insert_guard`).
- **Reproduction Scenario:**
  1. Take a purchase order received under migration `0039`–`0049` (after `0039_purchase_lifecycle.sql` created `purchase_receipts`, before `0050`/`0053` added `purchase_receipts.total_paise` and `purchase_receipt_items.line_total_paise` with `DEFAULT 0` and zero backfill).
  2. Call `listSupplierPayments` or `recordSupplierPayment` against that PO.
- **Actual Observed Behaviour:** Because a `purchase_receipts` row exists (`EXISTS (...)` is `TRUE`), `receivedPurchaseLiabilitySql` and `supplier_payments_insert_guard` evaluate `SUM(pr.total_paise)` / `SUM(pri.line_total_paise)`, returning `0` instead of falling back to `po.total_paise`. `outstandingPaise` shows `0` and payment is rejected (`409` / `supplier_payment_invalid`).
- **Expected Behaviour:** `0053+` partial receipts and 100%-free receipts must use actual receipt totals (`0` when free-only), while historical `0039`–`0049` received POs (`po.status IN ('received', 'posted')` with unpopulated receipt prices/totals on paid lines) should remain payable up to `po.total_paise - returned - paid`.
- **Financial, Security or Operational Impact:** Prevents settling historical unpaid POs received under pre-`0050` schema if any exist in production data; zero risk of overpayment (fails safe toward `0`) and zero impact on `0053+` receipts or new Stage 2C.2F workflows.
- **Recommended Correction:** Backfill monetary totals on pre-`0050`/`0053` `purchase_receipt_items` and `purchase_receipts` rows during Stage 2C.2F Phase 1 cutover preparation (or fallback when `po.status IN ('received', 'posted')`, receipt totals are `0`, and `pri` contains `quantity > 0` with `purchase_price_paise = 0`).

---

## P0-AUD-04 — Excess-Verification Audit Log Written Before `assertPlatformGlActive` in `verifyCodRemittanceBatch`

- **Severity:** **Low**
- **Exact File & Function:** [`lib/cod-custody.ts`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts#L1023-L1082) (`verifyCodRemittanceBatch`).
- **Reproduction Scenario:** With `platform.gl_enabled = 0` and an existing `submitted` legacy COD remittance (`allocatedAmountPaise = 10000`), an Admin calls `POST /api/admin/cod-remittances/[id]/verify` with `verifiedAmountPaise = 12000`.
- **Actual Observed Behaviour:** Lines `1024–1042` insert an `accounting_audit_log` entry (`cod.remittance.verify_excess_blocked`) and throw `409 cod_excess_verification_blocked` before reaching `await assertPlatformGlActive(input.db, verificationDate)` at line `1081`.
- **Expected Behaviour:** Consistent with `resolveCodDiscrepancy`, `assertPlatformGlActive` should reject with `platform_gl_disabled` before executing any excess-verification audit batch.
- **Financial, Security or Operational Impact:** Minimal / non-blocking: zero business-state mutation occurs (`cod_remittances`, `cod_collections`, `cod_deposit_verifications`, and `journal_entries` remain unchanged); only an audit attempt row is recorded.
- **Recommended Correction:** Move `await assertPlatformGlActive(input.db, verificationDate)` immediately after the replay check (`line 1018`) in `verifyCodRemittanceBatch`.

---

## P0-AUD-05 — Admin Manual Journal API Remains Uncoupled from `gl_enabled` Gate (Intentional Governance Boundary)

- **Severity:** **Informational**
- **Exact File & Function:** [`app/api/admin/gl/journals/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/gl/journals/route.ts#L46-L99) (`POST` handler).
- **Reproduction Scenario:** Admin sends `POST /api/admin/gl/journals` (`action: "post"`, `entityScope: "platform"`, `entryType: "system_posting"` or `"opening_balance"`) into an open period while `gl_enabled = 0`.
- **Actual Observed Behaviour:** Succeeds whenever an open period exists for the target date (relied upon by existing Stage 2C.1 API foundation integration tests at [`phase0-api.integration.test.mjs:2720-2989`](file:///D:/Dhatree/URMedApp/tests/integration/phase0-api.integration.test.mjs#L2720-L2989) and required for future Phase 1/2 `opening_balance` staging prior to flipping `gl_enabled = 1`).
- **Expected Behaviour:** Documented separation: automated operational subledgers (`COD`, `Razorpay`, `Sales`, `Procurement`, `Admin Expense`) obey `gl_enabled`, while manual Admin journal staging awaits Stage 2C.2F Phase 1/2 cutover governance controls (`CUT-OD-01`..`12`).
- **Financial, Security or Operational Impact:** Requires operational discipline not to manually post `opening_balance` journals via `/api/admin/gl/journals` until Phase 1/2 CA schedules and `T0` are approved.
- **Recommended Correction:** Retain as-is during Phase 0; in Stage 2C.2F Phase 1/2, gate `entryType = 'opening_balance'` through dedicated cutover-orchestration checks (and disallow ad-hoc `entryType = 'system_posting'` on `/api/admin/gl/journals` once Stage 2C.1 test expectations are migrated).
