# URMedApp — Stage 2C.2E Open Decisions & Tracker

**Stage:** 2C.2E — Razorpay Settlement & MDR Accounting  
**Last Updated:** 2026-11-30 IST  
**Status:** **ALL SIX DECISIONS (`RZP-OD-01`..`RZP-OD-06`) APPROVED (Option A) — Platform GST State: Telangana (`36`).**

---

## 1. Stage 2C.2E Implementation Tracker

| Workstream | Status | Dependency / Notes |
| :--- | :--- | :--- |
| Repository & Razorpay Discovery (`STAGE-2C.2E-SETTLEMENT-DISCOVERY-REPORT.md`) | **Complete** | Inspected checkout, webhook, refund, CoA (`1110`/`5310`/`152x`), entity boundaries, crons, and tests |
| Decision Register (`STAGE-2C.2E-OPEN-DECISIONS.md`) | **Approved (Option A)** | `RZP-OD-01`..`RZP-OD-06` approved; Platform GST = Telangana (`36`) |
| Architecture & Design Docs (`DATABASE`, `POSTING-MATRIX`, `API-AND-UI`) | **Approved Baseline** | Aligned with strict GST evidence validation (no fabricated split/GSTIN) |
| Database Migration (`0057_stage2c2e_razorpay_settlement.sql`) | **Complete** | Applied cleanly & repeatably (`db/schema.ts`, `drizzle/meta/_journal.json`, `lib/sequence.ts`) |
| Razorpay Settlement & Dual-Scope Capture/Refund Services | **Complete** | `lib/sales-gl.ts`, `lib/razorpay.ts`, `lib/razorpay-settlement-gst.ts`, `lib/razorpay-settlement-gl.ts`, `lib/razorpay-settlement.ts` |
| Admin Settlement Reconciliation API & UI | **Complete** | 6 Admin API routes, `settlement.processed` webhook, `app/admin-razorpay-settlement-center.tsx`, `app/requirements-portal.tsx` |
| Unit, Trigger, Concurrency & Integration Tests | **Complete** | `357/357` unit tests and `30/30` built Worker integration scenarios passed |
| Read-Only Independent Approval Audit | **Approved (`APPROVE`)** | [`STAGE-2C.2E-FINAL-INDEPENDENT-APPROVAL-AUDIT.md`](file:///D:/Dhatree/URMedApp/docs/audit/STAGE-2C.2E-FINAL-INDEPENDENT-APPROVAL-AUDIT.md) |

---

## 2. Approved Business Decisions (Locked Baseline)
1. **Company receives Razorpay payments** into platform company bank (`1012`).
2. **Company bears Razorpay MDR / processing fees and applicable GST** (`5310` + provisional fee GST ITC).
3. **Razorpay clearing (`1110`) resides in Platform scope** and reconciles against actual settlement amounts and verified captures/refunds via `2200` Inter-Entity Settlement Clearing (`RZP-OD-03` Option A).
4. **Refunds remain consistent with existing refund and sales-return accounting** (`2110` pre-delivery cancel, `2120` post-delivery linked sales return, bridged cleanly through `2200` to Platform `1110`).
5. **No historical transaction backfill** and no rewriting of historical posted journals.
6. **GL remains disabled by default (`gl_enabled = 0`)**.
7. **Balanced-journal and accounting-period controls cannot be bypassed**.
8. **Platform GST Registration = Telangana (`36`)**; supplier GSTIN & tax split must come from authoritative invoice/provider evidence — never fabricated when missing.

---

## 3. Decision Register (`RZP-OD-01` through `RZP-OD-06`) — ALL APPROVED (Option A)

### `RZP-OD-01` — Settlement Ingestion Method & Schedule *(APPROVED — Option A)*
- **Approved Rule:** Support Razorpay Settlement & Recon API sync (`GET /v1/settlements`, `GET /v1/settlements/recon/combined`), signed `settlement.processed` webhook ingestion, and Admin manual CSV/JSON import fallback. Scheduled background cron sync (`auto_sync_enabled`) remains disabled (`0`) by default.
- **Unblocked:** Yes.

### `RZP-OD-02` — Settlement Batching & Reconciliation Workflow *(APPROVED — Option A)*
- **Approved Rule:** Strictly two-stage workflow:
  1. Ingestion/webhook/upload/matching posts **ZERO GL** (`status` becomes `ready_to_verify` or `exceptions_open`).
  2. Finance Admin reviews exceptions, confirms actual bank credit reference (`bank_statement_ref`), and explicitly verifies to post the Platform GL journal (`1012` / `5310` / Fee GST / `1110`).
- **Unblocked:** Yes.

### `RZP-OD-03` — Entity Boundary Transition for Account `1110` *(APPROVED — Option A)*
- **Approved Rule:** Platform owns account `1110`. For **new GL-enabled online captures** (`vendor` GL enabled): Platform posts `Dr 1110 / Cr 2200` and Vendor posts `Dr 2200 / Cr 2110` atomically in the same batch while validating both Platform and Vendor periods. For **new GL-enabled online refunds**: Vendor posts `Dr 2110|2120 / Cr 2200` and Platform posts `Dr 2200 / Cr 1110` atomically while validating both periods. Existing historical journals and legacy XOR mode remain untouched.
- **Unblocked:** Yes.

### `RZP-OD-04` — MDR Fee GST Input Account Treatment *(APPROVED — Option A)*
- **Approved Rule:** Provisional ITC only (`gst_tax_ledger.itc_eligibility = 'provisional'`, `tax_event = 'expense_itc'`); never recognize provisional GST as confirmed eligible ITC (`151x`) in Stage 2C.2E, and retain visible GSTR-2B / tax-invoice status (`pending_gstr2b` / `matched_gstr2b` / `mismatch_gstr2b`). Platform state is **Telangana (`36`)**:
  - Verify Razorpay supplier GSTIN from authoritative invoice/provider/config evidence.
  - Supplier GSTIN in **Karnataka (`29`)** -> **IGST (`1523`)** provisional ITC.
  - Supplier GSTIN in **Telangana (`36`)** -> **CGST/SGST (`1521`/`1522`)** provisional ITC using verified breakdown.
  - **Fail Closed:** If supplier GSTIN or tax breakdown is unavailable/inconsistent when `fee_tax_paise > 0`, retain an explicit tax exception (`missing_gst_evidence` / `tax_classification_unavailable`) and block GL posting; never fabricate a tax amount or classification.
- **Unblocked:** Yes.

### `RZP-OD-05` — Unresolved Settlement Variances, Holdbacks & Negative Net Settlements *(APPROVED — Option A)*
- **Approved Rule:** Use verified existing CoA codes only (`1012`, `1110`, `5310`, `1521/1522/1523`, `2200`, `4330`, `5990`). Holdbacks and unmatched captures remain visible in `1110` and `razorpay_settlement_exceptions`. Unexplained surpluses (`settled > matched`) are rejected (`HTTP 409`). Negative net settlements post `Cr 1012` bank debit balanced cleanly. Explicit Admin-approved minor variance resolution with mandatory actor, timestamp, and reason posts to `5990` or `4330`.
- **Unblocked:** Yes.

### `RZP-OD-06` — Vendor Disbursement Schedule & Platform Commission *(APPROVED — Option A)*
- **Approved Rule:** Vendor payouts, platform commission, and statutory TDS (`194-O`) / TCS (`Sec 52`) calculations remain excluded and deferred to Stage 2C.2F. Admin Settlement UI surfaces read-only inter-entity `2200` net balances by vendor across Stage 2C.2D (COD) and Stage 2C.2E (Razorpay).
- **Unblocked:** Yes.
