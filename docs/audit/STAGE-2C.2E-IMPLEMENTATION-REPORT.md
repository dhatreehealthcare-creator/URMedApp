# URMedApp — Stage 2C.2E Implementation Report

**Stage:** Stage 2C.2E — Razorpay Settlement & MDR Accounting  
**Date:** 2026-11-30 IST  
**Approved Baseline:** `RZP-OD-01` through `RZP-OD-06` Option A, Platform GST State = Telangana (`36`).  

---

## 1. Summary of Implemented Architecture

### 1.1 Database Migration & Schema
- **[`drizzle/0057_stage2c2e_razorpay_settlement.sql`](file:///D:/Dhatree/URMedApp/drizzle/0057_stage2c2e_razorpay_settlement.sql)** (registered at idx `57` in [`drizzle/meta/_journal.json`](file:///D:/Dhatree/URMedApp/drizzle/meta/_journal.json) and modeled in [`db/schema.ts`](file:///D:/Dhatree/URMedApp/db/schema.ts)):
  - `razorpay_settlement_configs` singleton row (`id = 1`, `platform_state_code = '36'`, `razorpay_supplier_gstin = ''`, `mdr_gst_account_mode = 'provisional_152x'`, `auto_sync_enabled = 0`) + delete-prevention trigger.
  - `razorpay_settlements` settlement batch table enforcing exact net math (`gross_capture_paise - refund_deduction_paise + adjustment_paise - fee_paise - fee_tax_paise`), GST split CHECKs, GSTR-2B reconciliation tracking, active provider settlement ID / UTR uniqueness (`WHERE status <> 'rejected'`), insert/update/delete immutability triggers, and `verified_posted`/`verified_legacy` preconditions.
  - `razorpay_settlement_items` line-level recon table with partial unique index (`razorpay_settlement_items_active_claim_uidx`) blocking double settlement of any captured payment or processed refund across non-rejected batches, plus `BEFORE UPDATE` and `BEFORE DELETE` audit triggers.
  - `razorpay_settlement_exceptions` discrepancy & missing-GST-evidence table (`missing_local_tx`, `amount_mismatch`, `duplicate_claim`, `unmatched_bank_credit`, `settlement_adjustment`, `rounding_variance`, `missing_gst_evidence`, `tax_classification_unavailable`) with active Admin & GL link triggers.
  - `v_razorpay_clearing_reconciliation` reconciliation view and `entity_sequences` initialization.
- **[`lib/sequence.ts`](file:///D:/Dhatree/URMedApp/lib/sequence.ts):** Registered `razorpay_settlements` and `razorpay_settlement_exceptions` sequences.

### 1.2 Entity-Boundary Transition (`RZP-OD-03` Option A)
- **[`lib/sales-gl.ts`](file:///D:/Dhatree/URMedApp/lib/sales-gl.ts):**
  - `prepareOnlinePaymentCaptureGlStatements`: When GL mode is active (`gl_enabled = 1`), atomically checks BOTH `platform` and `vendor` accounting periods and batches:
    - Platform JE (`entity_scope = 'platform'`, `posting_event = 'online_payment_capture'`): `Dr 1110` / `Cr 2200` (`totalPaise`)
    - Vendor JE (`entity_scope = 'vendor'`, `posting_event = 'online_payment_capture_vendor'`): `Dr 2200` / `Cr 2110` (`totalPaise`)
  - `prepareOnlineProviderRefundGlStatements`: Atomically checks BOTH `platform` and `vendor` periods and batches:
    - Vendor JE (`entity_scope = 'vendor'`, `posting_event = 'provider_refund_processed'`): `Dr 2110|2120` / `Cr 2200` (`amountPaise`)
    - Platform JE (`entity_scope = 'platform'`, `posting_event = 'provider_refund_processed_platform'`): `Dr 2200` / `Cr 1110` (`amountPaise`)
  - Preserves legacy/GL XOR isolation (`assertNoLegacyDualPosting`) with zero historical backfill.

### 1.3 Razorpay Settlement, Zero-Fabrication GST & GL Posting Services
- **[`lib/razorpay.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay.ts):** Added `fetchRazorpaySettlement`, `fetchRazorpaySettlements`, and `fetchRazorpaySettlementRecon` for Razorpay Settlements & Combined Recon APIs.
- **[`lib/razorpay-settlement-gst.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement-gst.ts):** Implemented `resolveSettlementFeeGstClassification`:
  - Classifies Karnataka (`29`) supplier -> Telangana (`36`) platform to `provisional_igst_1523`.
  - Classifies Telangana (`36`) supplier -> Telangana (`36`) platform to `provisional_cgst_sgst_1521_1522` **only** when explicit valid CGST/SGST splits summing to `feeTaxPaise` are supplied.
  - Never fabricates supplier GSTINs or tax splits: emits `missing_gst_evidence` or `tax_classification_unavailable` exception whenever authoritative evidence is missing or invalid.
- **[`lib/razorpay-settlement-gl.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement-gl.ts):**
  - `prepareRazorpaySettlementGlStatements`: Posts balanced Platform journal entries (`Dr 1012` / `Dr 5310` / `Dr 1523` or `1521+1522` / `Cr 1110`, plus `Cr 1012` for negative net refund-heavy payouts) and provisional ITC `gst_tax_ledger` rows (`direction = 'input'`, `tax_event = 'expense_itc'`, `itc_eligibility = 'provisional'`).
  - `prepareRazorpayExceptionAdjustmentGlStatements`: Posts explicit Admin-approved variance resolutions (`5990` / `1110` for negative shortfalls, `1110` / `4330` for positive surpluses).
- **[`lib/razorpay-settlement.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay-settlement.ts):**
  - Two-stage ingestion/matching (`ingestRazorpaySettlementBatch`, `syncRazorpaySettlementsFromApi`, `parseRazorpaySettlementCsv`) with zero premature GL movement.
  - Variance direction enforcement (`variance_direction_mismatch` 409), reject guard against posted adjustment journals (`settlement_has_posted_exception_journals` 409), unexplained surplus rejection (`unexplained_settlement_surplus` 409), Finance Admin bank verification (`verifyAndPostRazorpaySettlement`), GSTR-2B status updates (`updateSettlementGstr2bStatus`), `1110` holdback visibility, and read-only per-vendor `2200` balance summary.

### 1.4 Webhook, Admin APIs & Admin UI
- **[`app/api/webhooks/razorpay/route.ts`](file:///D:/Dhatree/URMedApp/app/api/webhooks/razorpay/route.ts):** Added signed `settlement.processed` webhook verification and idempotent ingestion (via `payment_events`) with zero GL movement on receipt.
- **Admin APIs (`requireAdminProfile` + `private, no-store`):**
  - [`app/api/admin/razorpay-settlements/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/razorpay-settlements/route.ts) (`GET` overview; `POST` `api_sync`, `manual_json`, `manual_csv`)
  - [`app/api/admin/razorpay-settlements/[id]/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/razorpay-settlements/%5Bid%5D/route.ts) (`GET` detail; `PATCH` GSTR-2B status)
  - [`app/api/admin/razorpay-settlements/[id]/verify/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/razorpay-settlements/%5Bid%5D/verify/route.ts)
  - [`app/api/admin/razorpay-settlements/[id]/reject/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/razorpay-settlements/%5Bid%5D/reject/route.ts)
  - [`app/api/admin/razorpay-settlements/exceptions/[id]/resolve/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/razorpay-settlements/exceptions/%5Bid%5D/resolve/route.ts)
  - [`app/api/admin/razorpay-settlements/config/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/razorpay-settlements/config/route.ts)
- **Admin UI:** [`app/admin-razorpay-settlement-center.tsx`](file:///D:/Dhatree/URMedApp/app/admin-razorpay-settlement-center.tsx) integrated into [`app/requirements-portal.tsx`](file:///D:/Dhatree/URMedApp/app/requirements-portal.tsx) (`"razorpay_settlements"` tab).
