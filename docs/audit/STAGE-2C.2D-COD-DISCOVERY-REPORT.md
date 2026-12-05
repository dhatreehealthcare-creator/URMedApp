# Stage 2C.2D — COD Workflow & Accounting Discovery Report

**Document Status:** Phase 1 Read-Only Discovery (no source code, schema, or configuration modified)
**Baseline Verification:** Stage 2C.2C Final Independent Approval Audit passed (`APPROVE STAGE 2C.2D`). GL cutover remains disabled by default (`gl_enabled = 0`).

---

## 1. Executive Summary

URMedApp currently supports Cash on Delivery (`payment_method = 'cod'`) for online marketplace orders across order creation, dispatch assignment, delivery tracking, and legacy vendor ledger posting. However, **all rider cash custody, bank/office remittance, deposit verification, and shortage/excess reconciliation are completely absent**:

1. **Legacy Mode (`mode === 'legacy'`):** On delivery completion, `app/api/orders/[id]/tracking/route.ts` immediately marks `orders.payment_status = 'paid'` and posts the full `total_paise` directly to the vendor's legacy `CASH_BANK` ledger account, pretending cash immediately landed in the pharmacy's bank/till even when collected by a company URMed rider.
2. **GL Mode (`mode === 'gl'`):** `app/api/orders/[id]/tracking/route.ts:169-176` explicitly **fails closed with HTTP `409`**:
   > `"Online COD delivery accounting in GL mode awaits Stage 2C.2D COD custody and self-delivery approval (OD-02)"`
3. **Database & CoA Foundations Already Prepared in Prior Stages:**
   * Canonical Chart of Accounts (`lib/chart-of-accounts.ts`) already defines **`1120`** (*COD Cash-in-Transit (Rider Custody Receivable)*, `entityScope: "both"`, `controlSubledger: "cod_rider"`), **`2200`** (*Inter-Entity Platform / Vendor Settlement Clearing*, `entityScope: "both"`), and **`5320`** (*COD Cash Shortage / Unrecoverable Rider Variance*, `entityScope: "both"`).
   * Migration `0052_stage2c2a_gl_hardening.sql` already enforces at the SQLite trigger level (`journal_entry_lines_insert_guard` and `opening_balances_insert_guard`) that any line referencing a `'cod_rider'` control account **must** carry `party_type = 'rider'` and `party_id > 0` (matching `delivery_agents.id`).
   * Remaining missing CoA accounts identified during discovery: no **Excess Cash / Rider Overage Payable** suspense liability account (`[2140]`) or dedicated **COD Unclaimed Overage Gain** (`[4340]`), nor a separate **Rider Shortage Receivable** (`[1225]`) if shortages are reclassified out of `1120` prior to recovery/write-off (documented in [STAGE-2C.2D-OPEN-DECISIONS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C.2D-OPEN-DECISIONS.md)).

---

## 2. Current End-to-End COD Workflow Trace

### 2.1 Checkout & Inventory Commitment (`app/api/orders/route.ts`)
* When a customer places an online order with `paymentMethod = 'cod'`:
  * `orders.payment_method = 'cod'`, `orders.payment_status = 'cod_due'`, `orders.inventory_status = 'committed'`.
  * Unlike unpaid Razorpay online orders (which use `inventory_status = 'reserved'` + `inventory_reservations`), COD orders deduct `pharmacy_inventory.quantity` and record `stock_ledger` (`sale_online_order`) immediately at order creation.
  * Stock valuation (`cost_paise`) uses Stage 2C.2C paid-first batch costing (`paid_quantity` vs `free_quantity`), stored on `order_items (paid_quantity, free_quantity, unit_cost_paise, cost_paise)`.
  * **GL Posting at Checkout:** None (`0` journal entries). Only `payment_status = 'cod_due'` is recorded until actual physical delivery.

### 2.2 Pharmacy Preparation & Dispatch (`lib/order-workflow.ts`, `app/api/admin/operations/route.ts`)
Three distinct `delivery_method` workflows exist in `lib/order-workflow.ts`:

| Delivery Method | Status Transitions | Actor Roles Permitted | Delivery Agent Involved? |
| :--- | :--- | :--- | :--- |
| **`urmed`** (Fleet) | `awaiting_confirmation -> confirmed -> packed -> ready_for_pickup -> assigned -> picked_up -> out_for_delivery -> delivered` | Admin (`assign_delivery`), Delivery Agent (`picked_up`, `out_for_delivery`, `delivered`), Admin (tracking) | **Yes** (`delivery_assignments` + `delivery_agents`) |
| **`pharmacy`** (Self-Delivery) | `awaiting_confirmation -> confirmed -> packed -> out_for_delivery -> delivered` | Vendor, Admin | **No** (no `delivery_assignments` row) |
| **`pickup`** (Counter Pickup) | `awaiting_confirmation -> confirmed -> packed -> ready_for_pickup -> delivered` | Vendor, Admin | **No** (no `delivery_assignments` row) |

* **Dispatch Integrity (`drizzle/0030_harden_runtime_integrity.sql`):** Trigger `delivery_assignment_invalid` (`BEFORE INSERT ON delivery_assignments`) enforces that `orders.delivery_method = 'urmed'`, `orders.delivery_status = 'ready_for_pickup'`, `agent.availability_status IN ('available', 'online')`, and no duplicate active assignment exists for that `order_id`.

### 2.3 Delivery Completion & Current Accounting Gap (`app/api/orders/[id]/tracking/route.ts`)
* **Authorization & Evidence:**
  * For `'urmed'`, only the assigned `'delivery'` profile (`delivery_assignments` active for that order + agent) or `'admin'` may transition `assigned -> picked_up -> out_for_delivery -> delivered`.
  * `'delivery'` role requests must supply a fresh browser GPS proof (`validateDeliveryLocationProof` via `lib/delivery-location.ts`), stored in `delivery_events`. Optional `proofDocumentId` (`stored_documents` with `purpose = 'delivery_proof'`) can be linked to `delivery_assignments.proof_document_id`.
* **Legacy Mode Execution (`mode === 'legacy'`):**
  * On `status = 'delivered'` for COD (`order.paymentMethod === 'cod'`):
    * Sets `orders.payment_status = 'paid'`, `orders.delivered_at = CURRENT_TIMESTAMP`, `delivery_assignments.status = 'delivered'`, `delivery_assignments.delivered_at = CURRENT_TIMESTAMP`.
    * Inserts `ledger_entries` against the **vendor** (`Dr CASH_BANK = totalPaise`, `Cr SALES = subtotalPaise`, `Cr GST_PAYABLE = taxPaise`, `Cr DELIVERY_INCOME = deliveryFeePaise`).
    * **Gaps in Legacy Mode:** No rider custody subledger exists; no cash collection confirmation amount is captured; if a rider keeps or mislays cash, the pharmacy ledger still claims cash is already in `CASH_BANK`; no bank deposit, verification, or shortage tracking exists.
* **GL Mode Execution (`mode === 'gl'`):**
  * Prepaid online orders invoke `prepareOnlineOrderDeliveryGlStatements` (`lib/sales-gl.ts:414-525`):
    * `Dr 2110` Customer Advances (`totalPaise`)
    * `Cr 4110` Online Pharmacy Sales (`subtotalPaise`), `Cr 2310/2320/2330` Output GST + `gst_tax_ledger`, `Cr 4310` Delivery Fee Income (`deliveryFeePaise`)
    * `Dr 5011` COGS / `Cr 1310` Saleable Inventory (`costPaise` paid-first; free units = `0`)
  * COD orders hit lines `169-176` of `app/api/orders/[id]/tracking/route.ts` and abort with HTTP `409` (`OD-02`), preventing silent wrong `CASH_BANK` posting or hanging advances.

### 2.4 Cancellation, Failed Delivery, & Post-Delivery Returns (`lib/payment-lifecycle.ts`, `lib/sales-returns.ts`, `lib/sales-gl.ts`)
* **Pre-Delivery Cancellation:** Handled by vendor/customer/admin order cancellation flows which restore stock (`stock_ledger`) and release/cancel order and active assignments. Since no GL revenue/capture was ever posted for COD (`cod_due`), no GL reversal is needed.
* **Post-Delivery Returns (`lib/sales-returns.ts:262-284`):**
  * `sales_returns` permits manual returns on online orders **only when `order.deliveryStatus === 'delivered'` and `order.paymentStatus IN ('paid', 'partially_refunded')`**.
  * In GL mode (`lib/sales-gl.ts:575-668`), an online return posts in **vendor** scope: `Dr 4210` Sales Returns & `Dr 2310/2320/2330` Output GST (`credit_note_sale` in `gst_tax_ledger`) / `Cr 2120` Customer Refunds Payable, plus COGS reversal (`Dr 1310` or `Dr 1320 + 5110/5120` / `Cr 5011`).
  * **Discovery Gap:** `lib/payment-lifecycle.ts` (`processProviderRefund`) only supports `paymentMethod === 'online'` with Razorpay `providerPaymentId`, and `recordOfflineRefundPayout` (`lib/sales-returns.ts:786`) only queries `offline_sales` returns (`SOURCE_TYPE = 'offline'`). Thus, once COD is enabled in GL mode, a post-delivery return creates a legitimate `2120` Customer Refunds Payable liability for an online COD order that currently lacks an online-COD payout path (flagged in `COD-OD-08`).
* **Customer Credit Collections vs COD:** POS customer credit (`1210`, `customer_credit_collections`) is exclusively vendor-scoped offline POS credit (`party_type = 'customer'`). COD rider custody (`1120`, `party_type = 'rider'`) is distinct and must never reuse `1210` or POS `receivables`.

---

## 3. Database, CoA, & Accounting Scope Analysis

### 3.1 Dual Legal-Entity Boundary (`vendor` vs `platform`)
Inspections of `drizzle/0051_stage2c_gl_foundation.sql`, `lib/chart-of-accounts.ts`, and `lib/gl-shared.ts` establish a strict scoping model:
* **`journal_entries` & `accounting_periods` scope constraint:** Every journal header carries `entity_scope IN ('vendor', 'platform')` and `vendor_id` (`NOT NULL` for `'vendor'`; `NULL` for `'platform'`). `prepareBalancedJournalPosting` (`lib/gl-posting.ts:883`) validates that every line's CoA account permits the header's `entity_scope` (`isCoaAccountAllowedForScope`).
* **Why COD Requires Dual-Scope Accounting for `'urmed'` Fleet Deliveries:**
  1. The pharmacy (`vendor`) is the GST-registered seller of record for medicines (`4110` Revenue, `2310–2330` Output GST + `gst_tax_ledger`, `5011` COGS, `1310` Inventory — all `vendor`-scoped).
  2. The delivery agent (`delivery_agents`) is an **URMed company/platform agent**, NOT an employee of an individual pharmacy (and can deliver orders across multiple pharmacies in the same shift and batch deposits into URMed's corporate bank account). Therefore, **`1120` COD Cash-in-Transit (`party_type = 'rider', party_id = agent.id`), corporate bank deposits (`1012`/`1011`), and rider variances (`5320`) belong in `entity_scope = 'platform', vendor_id = NULL`**.
  3. Account **`2200`** (*Inter-Entity Platform / Vendor Settlement Clearing*, `entityScope: "both"`) is already seeded specifically to link these two scopes symmetrically:
     * **Vendor scope delivery JE:** `Dr 2200 (vendor) / Cr 4110, 2310-2330, 4310 (+ Dr 5011 / Cr 1310)`
     * **Platform scope custody JE:** `Dr 1120 (platform, party=rider) / Cr 2200 (platform)`
     * **System-wide elimination check:** `SUM(2200 Dr across vendors) == SUM(2200 Cr on platform)` at every point prior to Stage 2C.2E vendor settlement payout.

### 3.2 Platform Period & Cutover Prerequisite Discovery
* `accounting_periods` exists for `'platform'` (`vendor_id IS NULL`), manageable via `app/api/admin/gl/periods/route.ts`.
* **Critical Finding:** `lib/gl-cutover.ts` (`getVendorCutoverConfig`, `resolveVendorAccountingMode`) currently only configures `gl_enabled` per **vendor** (`entity_scope = 'vendor'`). If a vendor is enabled for GL mode and delivers a `'urmed'` COD order, the platform JE in `db.batch()` will fail with `accounting_period_closed` / missing period unless an `open` `'platform'` `accounting_periods` row exists for `entryDate`! Stage 2C.2D must validate BOTH `vendor` and `platform` periods (and enforce `entryDate >= cutoverDate`) before preparing delivery statements.

### 3.3 `sequence.ts` & Trigger Compatibility
* `lib/sequence.ts` (`SEQUENCE_TABLES`) currently pre-allocates IDs for `journal_entries` and 10 other tables. Because Cloudflare D1 `db.batch()` does not support interactive multi-statement transactions with `last_insert_rowid()` across application reads, **all new Stage 2C.2D operational/subledger tables (`cod_collections`, `cod_remittances`, `cod_deposit_verifications`, `cod_discrepancies`) must be added to `entity_sequences` and `SEQUENCE_TABLES`** so parent IDs can be pre-allocated and bound across atomic `db.batch()` arrays containing `cod_*` rows + two-phase `journal_entries` (`draft` -> `lines` -> `sources` -> `gst_tax_ledger` -> `posted` -> `audit`).

---

## 4. Existing UI & Security Posture Findings

### 4.1 Delivery Agent Portal (`app/delivery/page.tsx` -> `app/operations-centers.tsx:85-118`)
* Protected by `<ProtectedRoleRoute role="delivery" />` (`requireLocalProfile(request, ["delivery"])` on `GET`/`POST /api/delivery`).
* Currently renders: rider GPS sharing toggle, availability controls, assigned order list, delivery proof upload, and GPS-gated status advancement (`picked_up` -> `out_for_delivery` -> `delivered`).
* **Missing UI:** COD collection confirmation widget on delivery, live "Cash in My Custody (`1120`)" KPI, batch remittance selection & bank/UPI slip submission form, and verification/discrepancy status history.

### 4.2 Admin Portal (`app/admin/page.tsx` -> `app/requirements-portal.tsx` & `app/operations-centers.tsx:66-81`)
* Protected by `requireAdminProfile(request)` (`account_profiles.role = 'admin'`, `status = 'active'`).
* Currently `AdminOperationsCenter` handles dispatch assignment, expenses, email outbox, categories, and operational metrics; GL backend routes exist under `app/api/admin/gl/{accounts,periods,journals,audit}/route.ts`.
* **Missing UI & Segregation Controls:** No COD rider custody dashboard, no pending deposit verification workbench, no self-verification check (`submitted_by_profile_id <> verified_by_profile_id`), and no discrepancy recovery/write-off workflow.

### 4.3 Vendor Isolation Check (`lib/vendor-access.ts`)
* Vendors authenticate under `role = 'vendor'` / `vendor_staff` with tenant-scoped `vendor_id` permissions (`sale.write`, `accounts.read`, `accounts.write`, `accounts.reverse`, etc.).
* **Security Requirement Confirmed:** Vendors must **never** view platform-scope `1120` rider custody balances, other pharmacies' COD orders inside a multi-vendor rider deposit batch, or approve platform deposit verifications/write-offs. Vendors should only see read-only order-level settlement status (`vendor_settlement_clearing` `2200` for their own `order_id`s).
