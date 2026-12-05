# URMedApp — Stage 2C.2D Implementation Report

**Stage:** Stage 2C.2D — COD Rider Custody & Remittance Accounting  
**Status:** Implemented and Verified (`gl_enabled = 0` default preserved; Stage 2C.2E untouched)  
**Approved Business Decisions Covered:** `COD-OD-01` through `COD-OD-09` (all approved)

---

## 1. Summary of Decisions Implemented

| Decision | Approved Rule | Implemented Controls |
| :--- | :--- | :--- |
| **COD-OD-01** | `pharmacy` & `pickup` COD post directly in `vendor` (`Dr 1011`), zero `1120`/`2200`; `urmed` uses platform rider custody | `app/api/orders/[id]/tracking/route.ts`, `lib/cod-gl.ts`, `cod_collections_entity_scope_check` (`drizzle/0056_stage2c2d_cod_custody_remittance.sql`) |
| **COD-OD-02** | Exact doorstep cash collection only (`collectedAmountPaise === order.totalPaise`); failed/undelivered posts zero GL | `app/api/orders/[id]/tracking/route.ts` (`400 cod_confirmation_required`, `409 cod_amount_mismatch`), `cod_collections_amounts_check`, UI checkboxes (`app/operations-centers.tsx`, `app/vendor-order-queue.tsx`) |
| **COD-OD-03** | Immediate `orders.payment_status = 'paid'` upon delivered COD; remittance never mutates `orders.payment_status` | `app/api/orders/[id]/tracking/route.ts`, `lib/cod-custody.ts`, `lib/sales-returns.ts` |
| **COD-OD-04** | Shortages clear only verified amount (`Dr 1012/1011, Cr 1120`), keep shortage in `1120` under `cod_discrepancies`, settle by recovery (`Dr 1012/1011, Cr 1120`) or Admin-approved `5320` write-off; no `1225` | `verifyCodRemittanceBatch`, `resolveCodDiscrepancy`, `prepareCodVerificationGlStatements`, `prepareCodDiscrepancyResolutionGlStatements`, `v_cod_rider_custody_summary` |
| **COD-OD-05** | Reject `verifiedAmountPaise > allocatedAmountPaise` with `HTTP 409` + immutable audit log; no `2140`/`4340` | `verifyCodRemittanceBatch` (`409 cod_excess_verification_blocked`), `cod_verifications_amounts_check`, `cod_remittances_amounts_check` |
| **COD-OD-06** | Atomic dual-scope posting for `urmed`: Vendor `Dr 2200` / `Cr 4110, 2310/2320/2330, 4310` + `Dr 5011 / Cr 1310`; Platform `Dr 1120 (party=rider)` / `Cr 2200`; open accounting periods in both scopes | `prepareCodUrmedDeliveryGlStatements`, `assertPlatformPeriodOpen`, `app/api/orders/[id]/tracking/route.ts` |
| **COD-OD-07** | `bank_deposit`/`upi_transfer`/`neft_imps` -> `1012` (unique reference + `cod_deposit_proof`); `company_cash_office` -> `1011`; zero GL on proof upload; never use `1013` | `codDepositDebitAccountCode`, `submitCodRemittanceBatch`, `app/api/documents/route.ts`, `cod_remittances_proof_rule_check`, `cod_remittances_bank_ref_uidx` |
| **COD-OD-08** | Post-delivery COD returns credit `2120`, settled only by audited non-rider vendor payout (`Dr 2120 / Cr 1011\|1013`), never touching `1120` or `cod_*` | `processVendorSalesReturn`, `recordOfflineRefundPayout`, `app/api/vendor/sales-returns/[id]/payout/route.ts`, `refund_payouts_insert_guard` |
| **COD-OD-09** | ₹25,000 (`2500000` paise) default cap, 48h remittance deadline, whole-order allocation, Admin alerts, `auto_block_dispatch = 0` default | `cod_custody_policies` seeded default row, `getCodCustodyPolicy`, `upsertCodCustodyPolicy`, `getAdminCodCustodyOverview`, `app/api/admin/operations/route.ts` |

---

## 2. Database & Schema Changes

- **Migration:** [`drizzle/0056_stage2c2d_cod_custody_remittance.sql`](file:///D:/Dhatree/URMedApp/drizzle/0056_stage2c2d_cod_custody_remittance.sql) registered in [`drizzle/meta/_journal.json`](file:///D:/Dhatree/URMedApp/drizzle/meta/_journal.json) (index `56`).
- **New Tables:** `cod_custody_policies`, `cod_collections`, `cod_remittances`, `cod_remittance_allocations`, `cod_deposit_verifications`, `cod_discrepancies`, `cod_discrepancy_resolutions`.
- **Altered Table:** `refund_payouts.proof_document_id` (nullable FK to `stored_documents(id)`) plus updated trigger `refund_payouts_insert_guard` permitting post-delivery returns on delivered online `cod` orders alongside `offline` sales while blocking `delivery` actors and any `delivery_agents` profile.
- **View & Sequences:** `v_cod_rider_custody_summary` (computing `unremitted_cash_paise`, `pending_verification_paise`, `open_shortage_paise`, and `gl_1120_custody_balance_paise` across `posted` + `reversed` platform journals) and `entity_sequences` seeds for `cod_collections`, `cod_remittances`, `cod_deposit_verifications`, `cod_discrepancies`.
- **Drizzle Schema & Sequences:** [`db/schema.ts`](file:///D:/Dhatree/URMedApp/db/schema.ts), [`lib/sequence.ts`](file:///D:/Dhatree/URMedApp/lib/sequence.ts).

---

## 3. Backend Services & API Routes

### Services
- [`lib/cod-gl.ts`](file:///D:/Dhatree/URMedApp/lib/cod-gl.ts): `assertPlatformPeriodOpen`, `codDepositDebitAccountCode`, `prepareCodUrmedDeliveryGlStatements`, `prepareCodSelfDeliveryGlStatements`, `prepareCodVerificationGlStatements`, `prepareCodDiscrepancyResolutionGlStatements`.
- [`lib/cod-custody.ts`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts): `getCodCustodyPolicy`, `upsertCodCustodyPolicy`, `getDeliveryAgentCodCustodySummary`, `submitCodRemittanceBatch`, `getAdminCodCustodyOverview`, `getAdminCodRemittanceDetail`, `verifyCodRemittanceBatch`, `rejectCodRemittanceBatch`, `resolveCodDiscrepancy`.
- [`lib/sales-gl.ts`](file:///D:/Dhatree/URMedApp/lib/sales-gl.ts): exported `buildOutputGstLinesAndEntry` for reuse by vendor COD revenue/GST posting.
- [`lib/gl-posting.ts`](file:///D:/Dhatree/URMedApp/lib/gl-posting.ts): extended `mapPostingDbError` for COD trigger codes and `cod_deposit_verifications.idempotency_key` conflicts.
- [`lib/sales-returns.ts`](file:///D:/Dhatree/URMedApp/lib/sales-returns.ts): extended `recordOfflineRefundPayout` with strict rider prohibition (`403`), vendor+purpose proof document validation, and delivered online `cod` support.
- [`lib/document-access.ts`](file:///D:/Dhatree/URMedApp/lib/document-access.ts): access policies for `cod_deposit_proof` and `refund_payout_proof`.

### API Endpoints
- [`app/api/orders/[id]/tracking/route.ts`](file:///D:/Dhatree/URMedApp/app/api/orders/%5Bid%5D/tracking/route.ts) — COD confirmation, `urmed` dual-scope GL vs `pharmacy`/`pickup` single-scope GL (`1011`), `cod_collections` creation, legacy `gl_enabled = 0` compatibility.
- [`app/api/delivery/cod-custody/route.ts`](file:///D:/Dhatree/URMedApp/app/api/delivery/cod-custody/route.ts) — Rider COD summary & open collections (`GET`).
- [`app/api/delivery/cod-remittances/route.ts`](file:///D:/Dhatree/URMedApp/app/api/delivery/cod-remittances/route.ts) — Whole-order batch remittance submission (`POST`).
- [`app/api/admin/cod-custody/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/cod-custody/route.ts) — Admin COD overview & custody threshold policy config (`GET`, `POST`).
- [`app/api/admin/cod-remittances/[id]/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/cod-remittances/%5Bid%5D/route.ts) — Remittance batch detail (`GET`).
- [`app/api/admin/cod-remittances/[id]/verify/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/cod-remittances/%5Bid%5D/verify/route.ts) — Admin deposit verification (`POST`).
- [`app/api/admin/cod-remittances/[id]/reject/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/cod-remittances/%5Bid%5D/reject/route.ts) — Admin deposit rejection (`POST`).
- [`app/api/admin/cod-discrepancies/[id]/resolve/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/cod-discrepancies/%5Bid%5D/resolve/route.ts) — Shortage recovery or `5320` write-off (`POST`).
- [`app/api/vendor/sales-returns/[id]/payout/route.ts`](file:///D:/Dhatree/URMedApp/app/api/vendor/sales-returns/%5Bid%5D/payout/route.ts) — Dedicated non-rider `sale.write` refund payout settlement (`POST`).
- [`app/api/documents/route.ts`](file:///D:/Dhatree/URMedApp/app/api/documents/route.ts), [`app/api/vendor/operations/route.ts`](file:///D:/Dhatree/URMedApp/app/api/vendor/operations/route.ts), [`app/api/admin/operations/route.ts`](file:///D:/Dhatree/URMedApp/app/api/admin/operations/route.ts), [`app/api/purchases/route.ts`](file:///D:/Dhatree/URMedApp/app/api/purchases/route.ts) (`istDateString()` timezone alignment).

---

## 4. UI Integration

- [`app/delivery-cod-center.tsx`](file:///D:/Dhatree/URMedApp/app/delivery-cod-center.tsx): Rider COD custody KPIs, breach banner, whole-order remittance batch submission with proof upload (`cod_deposit_proof`), batch/discrepancy history.
- [`app/admin-cod-custody-center.tsx`](file:///D:/Dhatree/URMedApp/app/admin-cod-custody-center.tsx): Admin Finance COD Custody Workbench (1120 & 2200 reconciliation KPIs, breach alerts, configurable policy form, per-rider ledger, verification/rejection workbench with client-side self-verify & excess blocks, shortage recovery / `5320` write-off form).
- [`app/operations-centers.tsx`](file:///D:/Dhatree/URMedApp/app/operations-centers.tsx): Exact COD cash confirmation on `DeliveryOperationsCenter`, `<DeliveryCodCenter />` mount, dispatch custody breach badges on `AdminOperationsCenter`, and `2120` non-rider refund payout form on `VendorOperationsCenter`.
- [`app/vendor-order-queue.tsx`](file:///D:/Dhatree/URMedApp/app/vendor-order-queue.tsx): Exact COD cash collection checkbox & payload for `pickup` / `pharmacy` orders marked `delivered`.
- [`app/requirements-portal.tsx`](file:///D:/Dhatree/URMedApp/app/requirements-portal.tsx): Added `"cod_custody"` (`COD custody & remittance`) admin tab.
