# URMedApp — Stage 2C.2E API & UI Design (Draft Pending `RZP-OD-01`, `02`, `05` Approval)

---

## 1. Planned Service Modules (`lib/`)
- **`lib/razorpay.ts`** (extend existing provider client):
  - `fetchRazorpaySettlement(settlementId)` (`GET /v1/settlements/:id`)
  - `fetchRazorpaySettlementRecon({ year, month, day?, count?, skip? })` (`GET /v1/settlements/recon/combined`)
  - Mock/integration override seam matching existing `RAZORPAY_KEY_ID` / `RAZORPAY_WEBHOOK_SECRET` test pattern (never using live credentials in tests).
- **`lib/razorpay-settlement.ts`** (new reconciliation & posting service):
  - `ingestRazorpaySettlementBatch(...)`: idempotent ingest by `providerSettlementId`, line-level matching against `orders` (`razorpay_payment_id` / `razorpay_order_id`) and `payment_refunds` (`provider_refund_id`), duplicate-claim prevention, classification (`matched` vs exceptions), zero GL posted.
  - `verifyAndPostRazorpaySettlement(...)`: verifies all exceptions resolved or excluded cleanly, checks bank statement reference + open platform accounting period, posts `1012` + `5310` + Fee GST (`152x`/`151x`) vs `1110` atomically, stamps `orders.provider_settlement_ref` for settled captures.
  - `resolveRazorpaySettlementException(...)`: links manual transaction matches or posts Admin-approved rounding/variance adjustments (`5990`/`4330`) with immutable audit trail.
  - `getAdminRazorpaySettlementOverview(...)` & `getAdminRazorpaySettlementDetail(...)`: clearing `1110` vs subledger reconciliation + per-vendor `2200` read-only summary (`RZP-OD-06A`).
- **`lib/razorpay-settlement-gl.ts`** (new GL preparation helpers):
  - `prepareRazorpaySettlementGlStatements(...)` (positive net payout, zero/negative net payout, MDR + dynamic GST split).
  - `prepareRazorpayExceptionAdjustmentGlStatements(...)`.

---

## 2. Planned API Routes
All Admin settlement routes strictly enforce `requireAdminProfile(request)` and `private, no-store` headers:
- `GET /api/admin/razorpay-settlements` — Overview: GL `1110` vs unsettled captures/refunds summary, `2200` inter-entity summary, config, settlement batches, and open exceptions.
- `POST /api/admin/razorpay-settlements/sync` — Pull settlement + recon lines from Razorpay API (or accept signed/admin manual import batch JSON), run `ingestRazorpaySettlementBatch` (no GL posted).
- `GET /api/admin/razorpay-settlements/[id]` — Full batch detail, line-by-line items (`payment` / `refund` / `adjustment`), and linked exceptions.
- `POST /api/admin/razorpay-settlements/[id]/verify` — Finance Admin confirms bank receipt (`bankStatementRef`, `verificationDate`, `idempotencyKey`), posting `1012` + `5310` + Fee GST / `1110`.
- `POST /api/admin/razorpay-settlements/[id]/reject` — Mark an ingested draft/mismatched import `rejected` (zero GL, unlocks items for clean re-import).
- `POST /api/admin/razorpay-settlements/exceptions/[id]/resolve` — Resolve open exception (`matched_manually` or Admin-approved `5990`/`4330` variance with mandatory reason).
- `POST /api/admin/razorpay-settlements/config` — Configure platform GST state code, MDR GST account mode (`RZP-OD-04`), and sync settings.
- Extend `POST /api/webhooks/razorpay` (`settlement.processed`) — Ingest settlement batch idempotently on webhook event (zero GL until Finance verifies per `RZP-OD-02A`).

---

## 3. Planned Admin Portal UI (`app/admin-razorpay-settlement-center.tsx`)
Integrated cleanly into [`app/requirements-portal.tsx`](file:///D:/Dhatree/URMedApp/app/requirements-portal.tsx) as an Admin navigation tab (`"razorpay_settlements"`, **"Razorpay settlements & MDR"**) using existing `portal-*` CSS primitives:
- **Top KPI Cards (`portal-metrics`):**
  1. `GL 1110 Clearing` vs Unsettled Captures/Refunds (`Matched` / `Mismatch`)
  2. `Settled Net to Bank (1012)`
  3. `MDR Fees (5310)` & `Fee GST (152x)`
  4. `Open Recon Exceptions`
- **Sync / Import Panel (`portal-form-grid`):** Fetch Razorpay settlements by date/settlement ID OR import exported settlement JSON/CSV rows.
- **Settlement Batches Table (`portal-table`):** Settlement #, Razorpay `setl_...` ID, UTR, Date, Gross, Refunds, MDR Fee, Fee GST, Net Payout, Recon Status, Actions (`Inspect`).
- **Batch Verification & Exception Workbench:**
  - Line-item recon breakdown (Order #, Payment/Refund ID, Gross, MDR, GST, Net, Match status).
  - Verify & Post Bank Settlement form (`bankStatementRef`, `verificationDate`) blocked automatically if unresolved exceptions exist.
  - Exception Queue with audited resolution controls (`reason` >= 5 chars, actor/timestamp logged).
- **Read-Only Inter-Entity `2200` Summary Panel (`RZP-OD-06A`):** Shows `Vendor Dr 2200` vs `Platform Cr 2200` balances clearly marked *"Vendor disbursement scheduling deferred to Stage 2C.2F"*.
