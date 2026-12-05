# URMedApp — Stage 1B Implementation Report: Financial & Security Correctness

> **Date:** 2026-11-27
> **Stage:** 1B — Financial & Security Correctness (`TF-004`, `TF-005`, `TF-009`, `TF-011`)
> **Preconditions:** Stage 0 (`BASELINE-VERIFICATION-REPORT.md`) and Stage 1A (`STAGE-1A-OUTBOX-IMPLEMENTATION-REPORT.md`) completed and preserved.
> **Constraints:** SQLite / Cloudflare D1 preserved (`0` changes toward PostgreSQL migration); zero dependency upgrades; zero live payment credentials or real external Razorpay calls.

---

## 1. Executive Summary

Stage 1B resolved all four targeted financial and authorization defects against verified code and D1 schema behavior:

1. **`TF-005` (Sales Return Financial Correctness):** Replaced the simplified `quantity * unitPrice` logic in `POST /api/vendor/operations` (`action: "return"`) with a dedicated service (`lib/sales-returns.ts`) that preserves original line discounts, taxable values, CGST, SGST, and IGST from `order_items` / `offline_sale_items`, computes penny-exact cumulative pro-rated partial returns without rounding drift across multiple return events, enforces tenant ownership and order/balance eligibility, posts GST-reversed balanced double-entry ledger lines, and leaves non-saleable (`damaged`/`expired`) stock excluded from sellable quantity.
2. **`TF-004` (Razorpay Partial & Multi-Refund Correctness):** Removed database, service, API, and webhook blockers preventing valid partial and sequential Razorpay refunds. Added migration `drizzle/0049_stage1b_financial_integrity.sql` (and updated `db/schema.ts`), expanded `lib/payment-lifecycle.ts`, `app/api/payments/razorpay/refund/route.ts`, `app/api/webhooks/razorpay/route.ts`, `app/api/customer/orders/[id]/route.ts`, and `app/api/customer/orders/[id]/receipt/route.ts` while preserving full backwards compatibility with customer pre-acceptance full cancellation refunds and idempotency retries.
3. **`TF-011` (RBAC & Route Authorization Guard Ordering):** Enforced fail-closed auth and permission checks *before* any database reads or state mutations in `app/api/payments/razorpay/refund/route.ts`, `app/api/vendor/operations/route.ts`, and `app/api/documents/[id]/route.ts`.
4. **`TF-009` (Atomic Financial ID Allocation):** Eliminated unlocked `SELECT COALESCE(MAX(id),0)+1` queries in `lib/admin-expense.ts` and `lib/category-governance.ts` using write-locked SQLite `entity_sequences` (`lib/sequence.ts`), preserving full single-batch transactional rollback semantics.

---

## 2. Changes Implemented by Area

### 2.1 Sales Return Financial Engine (`TF-005`)
- **`lib/sales-returns.ts`** (new):
  - `calculateSalesReturnComponents`: Uses cumulative BigInt half-up pro-ration `cumulativeProRata(field, priorQty + returnQty, origQty) - cumulativeProRata(field, priorQty, origQty)` across `grossPaise`, `discountPaise`, `taxablePaise`, `cgstPaise`, `sgstPaise`, and `igstPaise`. Guarantees exact sum conservation across arbitrary sequences of partial returns (verified on `1 + 1 + 1` uneven paise splits) with zero penny drift.
  - `processVendorSalesReturn`: Validates `sourceType` (`online` | `offline`), integer bounds, vendor batch ownership (`404`), source sale ownership (`404`), online order state (`delivery_status = 'delivered'`, `payment_status IN ('paid', 'partially_refunded')`, `order_status <> 'cancelled'`), cumulative quantity and monetary caps against remaining refundable balance (`409`), sealed vs quarantined stock restoration, GST-separated double-entry ledger posting (`SALES_RETURNS` + `CGST_PAYABLE`/`SGST_PAYABLE`/`IGST_PAYABLE` for offline sales or `GST_PAYABLE` for online orders, balanced by `CUSTOMER_REFUNDS`), and immutable `audit_events`.
- **`app/api/vendor/operations/route.ts`**: Delegates `action === "return"` cleanly to `processVendorSalesReturn` with `SalesReturnError` status mapping.

### 2.2 Partial & Sequential Razorpay Refunds (`TF-004`)
- **`drizzle/0049_stage1b_financial_integrity.sql`**, **`drizzle/meta/_journal.json`**, **`db/schema.ts`**:
  - Replaced unique 1-to-1 `payment_refunds_order_uidx` with non-unique `payment_refunds_order_idx` and partial unique index `payment_refunds_active_pending_order_uidx (order_id) WHERE status = 'pending'`.
  - Updated `payment_refunds_insert_guard` and `payment_refunds_update_guard` (preserving total trigger count = `3`) to allow multiple partial refunds on `'paid'` or `'partially_refunded'` committed online orders whenever `NEW.amount_paise <= order.total_paise - priorPendingOrProcessedSum`, allow linking `sales_return_id` while `pending`, preserve terminal `'processed'` immutability, and block deletions.
- **`lib/payment-lifecycle.ts`**:
  - Added `getOrderRefundSummary`, `canRequestPartialRefund`, and `beginOrderRefund` (keeping `beginFullOrderRefund` and `canRequestFullRefund` intact).
  - Restricts customers to pre-acceptance full cancellation (`403` for partial requests), permits authorized vendors (`sale.write`) and admins to initiate partial or remaining-balance refunds (`amountPaise`), validates optional linked `salesReturnId`, enforces per-receipt idempotency, retries `failed` refunds cleanly (`failed -> pending`), and reconciles `refund.created` / `refund.processed` / `refund.failed` events using an atomic SQL `CASE` expression updating `orders.payment_status` to `'refunded'`, `'partially_refunded'`, `'refund_pending'`, or `'paid'`.
- **`app/api/payments/razorpay/refund/route.ts` & `app/api/webhooks/razorpay/route.ts`**:
  - Refund endpoint parses optional `amountPaise`, `salesReturnId`, and `idempotencyKey`.
  - Webhook handler resolves refunds by `provider_refund_id`, then `refund_receipt`, then `(provider_payment_id, amount_paise)` preferring `'pending' -> 'failed'`, and validates `refund.amount` against matched `payment_refunds.amountPaise` and `order.totalPaise` instead of rejecting non-full amounts with `409`.
- **`app/api/customer/orders/[id]/route.ts` & `app/api/customer/orders/[id]/receipt/route.ts`**:
  - Returns ordered `refund` (latest) plus `refunds`, `totalRefundedPaise`, and `refundableRemainingPaise` and formats cumulative refunded totals in HTML receipts.

### 2.3 RBAC & Authorization Hardening (`TF-011`)
- **`app/api/payments/razorpay/refund/route.ts`**: Executes `requireLocalProfile` followed immediately by `requireVendorPermission(request, "sale.write", authenticated)` for vendor actors *before* querying `orders`, and compares `order.vendorId === vendorAccess.vendorId`.
- **`app/api/vendor/operations/route.ts`**: Executes `requireVendorPermission(request, "inventory.read")` first in `GET`, and `requireVendorPermission(request, permissionForOperation(action))` *before* calling `releaseExpiredReservations(db)` in `POST`.
- **`app/api/documents/[id]/route.ts`**: Moved `requireLocalProfile` ahead of `stored_documents` ID lookup so unauthenticated requests receive `401` rather than leaking existence via `404`.

### 2.4 Atomic Sequential Identifiers (`TF-009`)
- **`lib/sequence.ts`** (new) & **`entity_sequences`** table (`0049`): Atomically allocates IDs via `UPDATE entity_sequences SET last_value = MAX(last_value, COALESCE((SELECT MAX(id) FROM <table>), 0)) + 1 WHERE entity_name = ? RETURNING last_value AS id` using D1 `.prepare()` calls cleanly without `MAX(id)+1` race windows.
- **`lib/admin-expense.ts` & `lib/category-governance.ts` & `lib/sales-returns.ts`**: Consume `allocateEntityId`; `lib/category-governance.ts` also performs duplicate name pre-check and maps SQLite `UNIQUE` race failures to `409`.

---

## 3. Verification Results

Executed cleanly after all Stage 1B code, migration, test, and documentation edits under Node `v22.23.5` and Git Bash:

| Validation | Command | Result | Details |
| --- | --- | --- | --- |
| **TypeScript** | `npx tsc --noEmit` | **PASS** (`exit 0`) | Zero diagnostics |
| **ESLint** | `npm run lint` | **PASS** (`exit 0`) | Zero warnings/errors |
| **Migration Check** | `node scripts/validate-local-migrations.mjs` | **PASS** (`exit 0`) | `50` migrations applied cleanly (`0` pending on repeat) |
| **Unit Tests** | `npm run test:unit` | **PASS** (`exit 0`) | **`313 / 313`** passed across `69` test files (`0` fail, `0` skipped), including `tests/sales-returns.test.mjs`, `tests/stage1b-authorization.test.mjs`, expanded `tests/payment-lifecycle.test.mjs`, `tests/admin-expense-atomicity.test.mjs`, and `tests/category-governance.test.mjs` |
| **Production Build** | `npm run build` | **PASS** (`exit 0`) | All 5 Vinext build environments built cleanly |
| **Artifact Validation** | `npm run validate:artifact` | **PASS** (`exit 0`) | Verified Worker bundles, cron triggers, R2, ASSETS, and all 50 migrations (`0000`–`0049`) |
| **Integration Tests** | `npm run test:integration` | **PASS** (`exit 0`) | **`22 / 22`** Miniflare D1/R2 scenarios passed, including new Stage 1B scenario (`discounted POS partial returns`, `online partial Razorpay refunds + webhooks`, `RBAC 401/403/404`, and `concurrent admin expenses & categories`) |
