# URMedApp — Stage 2C.2E Razorpay Settlement & MDR Discovery Report

**Date:** 2026-11-30  
**Scope:** Read-only code, migration, Chart of Accounts, and Stage 2C.2D prerequisite inspection prior to Stage 2C.2E design/implementation.  
**Predecessor Baseline:** Stage 2C.2D (`COD-OD-01`..`COD-OD-09`) approved for release (`0` Critical, `0` High, `0` open Medium; `353/353` unit tests and `29/29` built Worker integration scenarios passing).

---

## 1. Existing Razorpay & Payment Implementation Inventory

### 1.1 Checkout Order Creation (`POST /api/payments/razorpay/order`)
- **File:** [`app/api/payments/razorpay/order/route.ts`](file:///D:/Dhatree/URMedApp/app/api/payments/razorpay/order/route.ts)
- Customer-scoped (`requireLocalProfile(request, ["customer"])`).
- Validates `payment_method = 'online'`, prescription approval (`not_required` or `approved`), and active stock reservation via [`ensureOnlineReservationPayable`](file:///D:/Dhatree/URMedApp/lib/inventory-reservations.ts#L159-L178).
- Calls `https://api.razorpay.com/v1/orders` with `Basic btoa(RAZORPAY_KEY_ID:RAZORPAY_KEY_SECRET)`, stores `orders.razorpay_order_id`, and avoids duplicate Razorpay orders if `razorpay_order_id` is already set.

### 1.2 Client Payment Verification & Capture (`POST /api/payments/razorpay/verify`)
- **File:** [`app/api/payments/razorpay/verify/route.ts`](file:///D:/Dhatree/URMedApp/app/api/payments/razorpay/verify/route.ts)
- Verifies HMAC-SHA256 signature (`razorpay_order_id|razorpay_payment_id`) with constant-time compare.
- Calls [`fetchRazorpayPayment`](file:///D:/Dhatree/URMedApp/lib/razorpay.ts#L55-L64) (`GET /v1/payments/:id`), confirming `order_id`, exact integer `amount === order.totalPaise`, `currency === "INR"`, and `status === "captured"`.
- Note: [`RazorpayPayment`](file:///D:/Dhatree/URMedApp/lib/razorpay.ts#L9-L15) currently models only `id, order_id, amount, currency, status` (it does **not** yet fetch/store `fee`, `tax`, or `method` from Razorpay payment/settlement recon payloads).
- Delegates atomic commit + accounting to [`captureOnlineOrderPayment`](file:///D:/Dhatree/URMedApp/lib/inventory-reservations.ts#L180-L332).

### 1.3 Razorpay Webhook Handler (`POST /api/webhooks/razorpay`)
- **File:** [`app/api/webhooks/razorpay/route.ts`](file:///D:/Dhatree/URMedApp/app/api/webhooks/razorpay/route.ts)
- Bounded payload read (`RAZORPAY_WEBHOOK_MAX_BYTES` = 256 KiB) + constant-time `x-razorpay-signature` verification via `RAZORPAY_WEBHOOK_SECRET`.
- Idempotent deduplication via `payment_events` (`provider_event_id` unique index [`drizzle/0024_public_lilith.sql`](file:///D:/Dhatree/URMedApp/drizzle/0024_public_lilith.sql#L290-L300)), deleting the `payment_events` row if downstream processing throws so Razorpay retries succeed.
- Currently handles **only**:
  - `payment.captured` -> `captureOnlineOrderPayment`
  - `payment.failed` -> release stock reservations & mark `payment_status = 'failed'`
  - `refund.created`, `refund.processed`, `refund.failed` -> [`reconcileProviderRefund`](file:///D:/Dhatree/URMedApp/lib/payment-lifecycle.ts#L515-L700)
- **Gap identified:** Does **not** handle `settlement.processed` webhooks, nor does [`lib/razorpay.ts`](file:///D:/Dhatree/URMedApp/lib/razorpay.ts) have Razorpay Settlements / Settlement Recon API helpers yet.

### 1.4 Refund & Partial Refund Lifecycle
- **Route:** [`app/api/payments/razorpay/refund/route.ts`](file:///D:/Dhatree/URMedApp/app/api/payments/razorpay/refund/route.ts)
- **Service:** [`lib/payment-lifecycle.ts`](file:///D:/Dhatree/URMedApp/lib/payment-lifecycle.ts) (`beginFullOrderRefund`, `beginOrderRefund`, `reconcileProviderRefund`) + [`createRazorpayRefund`](file:///D:/Dhatree/URMedApp/lib/razorpay.ts#L66-L94).
- Enforces idempotency receipts (`X-Refund-Idempotency`), single concurrent pending refund per order, capped cumulative processed refunds (`<= order.totalPaise`), and in GL mode (`OD-06`) requires a linked `sales_return_id` (`status = 'completed'`, `return_category = 'post_delivery_return'`) for delivered orders while allowing pre-delivery cancellations cleanly.

---

## 2. Existing GL, CoA & Entity-Boundary Findings

### 2.1 Existing CoA Accounts Relevant to Stage 2C.2E
Verified in [`lib/chart-of-accounts.ts`](file:///D:/Dhatree/URMedApp/lib/chart-of-accounts.ts#L98-L149) and [`drizzle/0051_stage2c_gl_foundation.sql`](file:///D:/Dhatree/URMedApp/drizzle/0051_stage2c_gl_foundation.sql#L610-L665):
- **`1012`** — Bank Current Account (Settled Funds) (`asset`, `entity_scope = 'both'`)
- **`1013`** — Bank Clearing (`asset`, `entity_scope = 'both'`) — used for POS UPI/Card/Bank and offline/COD vendor bank refund payouts (`posPaymentAssetAccountCode`)
- **`1110`** — Razorpay Payment Gateway Clearing (`asset`, `entity_scope = 'both'`, `control_subledger = 'razorpay'`)
- **`2110`** — Customer Advances & Prepaid Order Deposits (`liability`, `entity_scope = 'vendor'`)
- **`2120`** — Customer Refunds Payable (`liability`, `entity_scope = 'vendor'`)
- **`2200`** — Inter-Entity Platform / Vendor Settlement Clearing (`liability`, `entity_scope = 'both'`)
- **`5310`** — Razorpay Payment Gateway MDR & Transaction Fees (`expense`, `entity_scope = 'both'`)
- **`1511 / 1512 / 1513`** — Eligible GST Input Tax Credit Receivable (CGST/SGST/IGST, `entity_scope = 'both'`, `control_subledger = 'gst_input'`)
- **`1521 / 1522 / 1523`** — Provisional / Unmatched Input GST (`entity_scope = 'both'`, `control_subledger = 'gst_input'`)
- **`5910`** — Ineligible / Blocked GST Input Tax (`entity_scope = 'both'`)
- **`5990`** — Penny Rounding & Tax Allocation Variance (`entity_scope = 'both'`) and **`4330`** Rounding / Other Gain (`entity_scope = 'both'`)

> **Critical DB Constraint Finding:** Neither `drizzle/0051` nor `drizzle/0052` currently restricts `control_subledger = 'razorpay'` (`1110`) to a specific `party_type` (unlike `'customer_ar'`, `'supplier_ap'`, and `'cod_rider'`), nor does `lib/gl-posting.ts` force `party_id` on `1110`. Cross-entity lines in a single journal remain strictly blocked ([`lib/gl-posting.ts:330`](file:///D:/Dhatree/URMedApp/lib/gl-posting.ts#L330)).

### 2.2 Critical Entity-Boundary Finding in Current GL Code (`lib/sales-gl.ts`)
- In Stage 2C.2C ([`lib/sales-gl.ts:351-405`](file:///D:/Dhatree/URMedApp/lib/sales-gl.ts#L351-L405) & [`769-830`](file:///D:/Dhatree/URMedApp/lib/sales-gl.ts#L769-L830)):
  - `prepareOnlinePaymentCaptureGlStatements` currently posts `Dr 1110 / Cr 2110` inside **`entityScope = "vendor"`**.
  - `prepareOnlineProviderRefundGlStatements` currently posts `Dr 2110|2120 / Cr 1110` inside **`entityScope = "vendor"`**.
- However, [`STAGE-2C-OPEN-DECISIONS.md` (`OD-03`)](file:///D:/Dhatree/URMedApp/docs/audit/STAGE-2C-OPEN-DECISIONS.md#L96-L129) and Stage 2C.2E Business Rules #1 & #2 confirm **the company (`platform`) receives Razorpay payments into its company bank (`1012`) and bears MDR (`5310`) + MDR GST**, whereas the **pharmacy (`vendor`) owns customer advance (`2110`), sales (`4110`), GST output (`23xx`), and returns (`2120`)**.
- Therefore, when Stage 2C.2E settlement is active for GL-enabled transactions, `1110` clearing **must reside in `platform` scope** paired via `2200` Inter-Entity Settlement Clearing (`Platform Dr 1110 / Cr 2200`; `Vendor Dr 2200 / Cr 2110`), matching the exact dual-entity pattern proven in Stage 2C.2D (`COD-OD-06`). See `RZP-OD-03` in `STAGE-2C.2E-OPEN-DECISIONS.md`.

### 2.3 Existing Tables, Defaults & Scheduled Workers
- `orders.provider_settlement_ref` exists ([`db/schema.ts:442`](file:///D:/Dhatree/URMedApp/db/schema.ts#L442)), currently empty/unused (`""`).
- No Razorpay settlement batch, line item, or reconciliation exception tables exist yet.
- `accounting_cutover_configs.gl_enabled` defaults to `0` (`false`) everywhere ([`drizzle/0053_stage2c2b_procurement_gst_gl.sql:6`](file:///D:/Dhatree/URMedApp/drizzle/0053_stage2c2b_procurement_gst_gl.sql#L6), [`db/schema.ts:1690`](file:///D:/Dhatree/URMedApp/db/schema.ts#L1690)).
- Scheduled Worker crons live in [`worker/index.ts`](file:///D:/Dhatree/URMedApp/worker/index.ts) + [`lib/scheduled-job-config.ts`](file:///D:/Dhatree/URMedApp/lib/scheduled-job-config.ts) (`reservation_recovery`, `reminders`, `email_outbox`, `inventory_alerts`). Adding a scheduled settlement sync would require Wrangler cron configuration and an explicit policy approval (`RZP-OD-01`).
- **Admin UI:** [`app/requirements-portal.tsx`](file:///D:/Dhatree/URMedApp/app/requirements-portal.tsx#L49-L63) uses left-tab portal navigation (`overview`, `architecture`, `registrations`, `categories`, `accounts`, `cod_custody`, `reports`). A sibling tab (`razorpay_settlements`) aligns naturally with `AdminCodCustodyCenter`.
