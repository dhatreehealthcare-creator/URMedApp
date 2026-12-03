# Stage 2C.2D — COD Accounting Posting Matrix

**Canonical CoA Authority:** `lib/chart-of-accounts.ts` (`CANONICAL_COA_ACCOUNTS`)
**Trigger Constraints:** `drizzle/0051_stage2c_gl_foundation.sql`, `drizzle/0052_stage2c2a_gl_hardening.sql` (`1120` requires `party_type = 'rider', party_id = delivery_agents.id > 0`)
**Rounding & Currency:** Strict integer paise (`1 INR = 100 paise`). Every JE must obey $\sum \text{debit\_paise} = \sum \text{credit\_paise} > 0$.

> **Legend for Unapproved Proposed Accounts:** Any account code not currently seeded in `lib/chart-of-accounts.ts` is marked **`[PROPOSED — PENDING CA APPROVAL]`** and cross-referenced to [STAGE-2C.2D-OPEN-DECISIONS.md](file:///d:/Dhatree/URMedApp/docs/audit/STAGE-2C.2D-OPEN-DECISIONS.md).

---

## Canonical & Proposed Accounts Referenced

| Account Code | Canonical Name (`lib/chart-of-accounts.ts`) | Type | Scope | Control Subledger | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`1011`** | Cash on Hand | asset | `both` | `none` | Seeded |
| **`1012`** | Bank Current Account | asset | `both` | `none` | Seeded |
| **`1120`** | COD Cash-in-Transit (Rider Custody Receivable) | asset | `both` | `cod_rider` | Seeded |
| **`1210`** | Customer Receivables | asset | `vendor` | `customer_ar` | Seeded |
| **`1310`** | Inventory Asset (Saleable) | asset | `vendor` | `none` | Seeded |
| **`1320`** | Inventory Quarantine / Damaged / Expired Hold | asset | `vendor` | `none` | Seeded |
| **`2120`** | Customer Refunds Payable | liability | `both` | `none` | Seeded |
| **`2200`** | Inter-Entity Platform / Vendor Settlement Clearing | liability | `both` | `none` | Seeded |
| **`2310` / `2320` / `2330`** | Output CGST / Output SGST / Output IGST Payable | liability | `both` | `none` | Seeded |
| **`4110`** | Online Pharmacy Sales | revenue | `vendor` | `none` | Seeded |
| **`4210`** | Online Sales Returns | revenue | `vendor` | `none` | Seeded |
| **`4310`** | Delivery Fee Income | revenue | `vendor` | `none` | Seeded |
| **`5011`** | Cost of Goods Sold (COGS) | expense | `vendor` | `none` | Seeded |
| **`5110` / `5120`** | Damaged / Expiry Stock Loss | expense | `vendor` | `none` | Seeded |
| **`5320`** | COD Cash Shortage / Unrecoverable Rider Variance | expense | `both` | `none` | Seeded |

*(Per **`COD-OD-01`**, **`COD-OD-04`**, and **`COD-OD-05`** approved decisions, Stage 2C.2D uses **100% existing seeded CoA accounts**; no `[1225]`, `[2140]`, or `[4340]` accounts are added or used.)*

---

## Scenario-by-Scenario Posting Matrix (All 12 Scenarios)

### Scenario 1 — Online COD Order Placement (`paymentMethod = 'cod'`)
* **Trigger / Event:** `POST /api/orders` checkout with `paymentMethod = 'cod'`.
* **Operational Effect:** `orders.payment_status = 'cod_due'`, `inventory_status = 'committed'`, batch quantities deducted immediately (paid-first valuation recorded on `order_items`).
* **GL Posting:** **NONE** (`0` journals). Unpaid undelivered orders cannot recognize revenue (`Ind AS 115`), tax (`gst_tax_ledger`), COGS, or rider cash custody (`1120`) before delivery and physical cash receipt.
* **Validations:** Inventory positive balance & paid/free allocation constraints; vendor accounting mode checked for date consistency if backdated.

---

### Scenario 2 — COD Order Cancellation (Before Delivery)
* **Trigger / Event:** Order cancelled prior to `delivered` (customer cancel, vendor reject, or admin cancel before cash collection).
* **Operational Effect:** Stock restored via `stock_ledger` (`sale_order_cancelled` / `order_rejected`); `orders.order_status = 'cancelled'`, `inventory_status = 'released'`; `delivery_assignments.status = 'cancelled'` if previously assigned.
* **GL Posting:** **NONE** (`0` journals). Because neither payment capture (`2110`) nor delivery revenue/COGS nor rider custody (`1120`) was ever posted, cancellation has zero GL impact.
* **Validations:** Reject cancellation if `orders.delivery_status = 'delivered'` or a `cod_collections` row already exists.

---

### Scenario 3 — COD Delivery Completed & Full Cash Collected by URMed Rider (`deliveryMethod = 'urmed'`)
* **Decision Alignment:** **`COD-OD-06` — APPROVED — Option A** *(gross inter-entity clearing `2200`; vendor keeps `4310`; no platform delivery revenue or platform GST invoicing; commissions/payouts deferred to Stage 2C.2E)*.
* **Trigger / Event:** `POST /api/orders/[id]/tracking` (`status = 'delivered'`, `paymentMethod = 'cod'`, `deliveryMethod = 'urmed'`).
* **Preconditions & Validations:**
  * **Both `vendor` and `platform` `accounting_periods` must be `open` or `soft_closed`** for `entryDate` (IST today), and `entryDate >= vendor.cutoverDate`.
  * Rider confirmation `collectedAmountPaise === order.totalPaise` (mandatory under **`COD-OD-02` Approved Option A**; underpayment, overpayment, and invoice modification at doorstep are prohibited with no override).
  * Active `delivery_assignments` row matches `(order_id, agent_id)`.
  * Fresh GPS proof (`delivery_location`) validated when actor is `delivery`.
* **Atomic `db.batch()` Writes:**
  1. Operational updates: `orders (delivery_status='delivered', order_status='completed', payment_status='paid', delivered_at=NOW)`, `delivery_assignments (status='delivered', delivered_at=NOW)`, `delivery_events`, `cod_collections`.
  2. **JE-A (Vendor Revenue, GST, Delivery Fee, COGS & Gross Inter-Entity Receivable — `entity_scope = 'vendor', vendor_id = order.vendor_id`):**

| Side | Account | Party | Amount Formula (`paise`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Dr** | `2200` Inter-Entity Settlement Clearing | `none` | `order.total_paise` | Gross COD receivable from URMed Platform |
| **Cr** | `4110` Online Pharmacy Sales | `none` | `order.subtotal_paise` | Product revenue (vendor) |
| **Cr** | `2310` Output CGST *(or `2330` IGST)* | `none` | `sum(item.cgst_paise)` / `igst` | Matches `resolveOutputSupplyContext` |
| **Cr** | `2320` Output SGST | `none` | `sum(item.sgst_paise)` | Intrastate only |
| **Cr** | `4310` Delivery Fee Income *(if > 0)* | `none` | `order.delivery_fee_paise` | Delivery fee stays in vendor entity (`COD-OD-06` Option A) |
| **Dr** | `5011` COGS *(if `cost_paise > 0`)* | `none` | `sum(order_items.cost_paise)` | Paid-first units only; free bonus = `0` |
| **Cr** | `1310` Inventory Asset *(if `cost_paise > 0`)* | `none` | `sum(order_items.cost_paise)` | Matches COGS |

  * *GST Subledger:* Insert 1 `gst_tax_ledger` row (`vendor_id` only; **no platform GST invoice**, `direction = 'output'`, `tax_event = 'sale_invoice'`, `document_number = 'GST-' + orderNumber`).
  * *JE-A Source & Idempotency:* `source_table = 'orders', source_id = order.id, posting_event = 'cod_order_delivered_vendor'`; `idempotency_key = 'gl:cod-del-vendor:' + order.id`.
  * *JE-A Balance Proof:* `(total_paise + cost_paise) == (subtotal_paise + cgst + sgst + igst + delivery_fee_paise + cost_paise)`.

  3. **JE-B (Platform Rider Custody & Matching Gross Inter-Entity Payable — `entity_scope = 'platform', vendor_id = NULL`):**

| Side | Account | Party | Amount Formula (`paise`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Dr** | `1120` COD Cash-in-Transit | `party_type = 'rider', party_id = agent.id` | `order.total_paise` | Company cash in rider custody (exact gross COD total) |
| **Cr** | `2200` Inter-Entity Settlement Clearing | `none` | `order.total_paise` | Exact gross COD liability owed to vendor |

  * *JE-B Source & Idempotency:* `source_table = 'cod_collections', source_id = collection.id, posting_event = 'cod_rider_collected'`; `idempotency_key = 'gl:cod-del-platform:' + order.id`.
  * *Gross Inter-Entity Reconciliation Proof:* `JE-A.2200.debit_paise === JE-B.2200.credit_paise === order.total_paise` (commissions & net settlement payouts deferred to Stage 2C.2E).

---

### Scenario 4 — COD Self-Delivery (`deliveryMethod = 'pharmacy'`) or Store Pickup (`deliveryMethod = 'pickup'`)
* **Decision Status:** **`COD-OD-01` — APPROVED — Option A**.
* **Approved Rule (Vendor-Direct Cash, Single `vendor`-Scope JE):**
  * Cash is collected directly in the **vendor** entity (`entity_scope = 'vendor', vendor_id = order.vendor_id`).
  * Must **not** create platform rider-custody entries in account **`1120`**, must **not** create inter-entity clearing entries in account **`2200`**, requires **no** `platform` journal entry or `platform` period, and records `cod_collections` with `agent_id = NULL`, `platform_journal_entry_id = NULL`, `status = 'vendor_self_collected'`.
  * *(URMed fleet deliveries `deliveryMethod = 'urmed'` continue using Scenario 3 platform rider custody on `1120` / `2200`.)*

| Side | Account (`entity_scope = 'vendor'`) | Party | Amount (`paise`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Dr** | `1011` Cash on Hand | `none` | `order.total_paise` | Pharmacy holds cash directly |
| **Cr** | `4110` Online Pharmacy Sales | `none` | `order.subtotal_paise` | Taxable goods value |
| **Cr** | `2310 / 2320 / 2330` Output GST | `none` | `order.tax_paise` | + `gst_tax_ledger` (`sale_invoice`) |
| **Cr** | `4310` Delivery Fee Income *(if > 0)* | `none` | `order.delivery_fee_paise` | Delivery/handling fee |
| **Dr / Cr** | `5011` COGS / `1310` Inventory *(if `cost > 0`)* | `none` | `order.cost_paise` | Paid-first batch cost |

* *Source & Idempotency:* `source_table = 'orders', source_id = order.id, posting_event = 'cod_self_delivered'`; `idempotency_key = 'gl:cod-self-del:' + order.id`.

---

### Scenario 5 — Failed COD Delivery Attempt / Customer Refusal / Undelivered Return
* **Decision Alignment:** Enforces **`COD-OD-02` Approved Option A** (Non-delivery if customer cannot pay exact full `order.total_paise`).
* **Trigger / Event:** Customer unreachable, refuses order/payment, or cannot pay the exact full invoice total; delivery fails before cash handoff, order transitions to failed/undelivered return, and stock is restored at pharmacy without altering locked invoice totals or tax splits.
* **Operational Effect:** Delivery status updated (`delivery_events`), `0` cash collected (`cod_collections` row is NOT created), stock restored atomically when pharmacy accepts returned parcel (`stock_ledger`).
* **GL Posting:** **NONE** (`0` journals — zero sales revenue `4110`, zero output GST `2310`/`2320`/`2330`, zero `gst_tax_ledger`, zero rider custody `1120`, and zero inter-entity clearing `2200`).

---

### Scenario 6 — Partial, Short, or Over-Collection at Doorstep (`PROHIBITED`)
* **Decision Status:** **`COD-OD-02` — APPROVED — Option A (Full collection or non-delivery)**.
* **Binding Policy:** Partial or short collection (and overpayment) at the doorstep is **strictly prohibited** (`HTTP 409 cod_amount_mismatch` whenever `collectedAmountPaise !== order.totalPaise`). **No admin or OTP override exists**, and locked invoice totals/tax splits (`orders` / `order_items`) cannot be edited at delivery.
* **Required Operational Fallback:** If the customer cannot pay exact `order.total_paise`, the rider must treat the order under **Scenario 5 (Failed / Undelivered)** and return the goods to the pharmacy with zero GL postings.

---

### Scenario 7 — Batch Submission of Multiple COD Orders for Deposit (`cod_remittances` `submitted`)
* **Trigger / Event:** `POST /api/delivery/cod-remittances` — Rider selects $N \ge 1$ `collected_by_rider` orders summing to `allocated_amount_paise` and submits deposit reference/slip.
* **Operational Effect:**
  * Creates `cod_remittances` (`status = 'submitted'`) + $N$ `cod_remittance_allocations` (`status = 'active'`).
  * Updates each `cod_collections.remitted_paise += allocated_paise` and `status = 'remitted_pending_verification'`.
  * **`orders.payment_status` (`'paid'`) remains unchanged** (`COD-OD-03` Approved Option A).
* **GL Posting:** **NONE at submission time.** Cash stays in **`1120`** (`party = rider`) until an independent Company Finance Admin verifies actual bank/cash-office receipt. Posting `Dr 1012` upon unverified rider claim would falsely inflate cash/bank balances before confirmation!

---

### Scenario 8 — Admin Deposit Verification — Matched (`verifiedAmount == allocatedAmount`)
* **Decision Alignment:** **`COD-OD-07` — APPROVED — Option A** *(Bank/UPI/NEFT/IMPS -> `1012` with unique reference + `cod_deposit_proof` + bank confirmation; Company Cash Office -> `1011` with physical receipt confirmation; zero `1013` Bank Clearing usage; no GL before authorized verification)*.
* **Trigger / Event:** `POST /api/admin/cod-remittances/[id]/verify` (`decision = 'verified_matched'`).
* **Preconditions:** Active admin profile `!== remittance.submitted_by_profile_id`; `platform` accounting period `open`/`soft_closed` for `verificationDate`; duplicate verification rejected; for bank/UPI/NEFT/IMPS, unique `deposit_reference`, `proof_document_id`, and `bank_statement_ref` verified.
* **Operational Effect:** `cod_deposit_verifications` inserted (preserving verifier identity & timestamp), `cod_remittances.status = 'verified_matched'`, allocations -> `'verified'`, linked `cod_collections.verified_paise = collected_amount_paise` & `status = 'verified_settled'`. **`orders.payment_status` is NOT modified** (remains `'paid'`, or `'partially_refunded'` if returned post-delivery, per `COD-OD-03` Approved Option A).
* **GL Posting (`entity_scope = 'platform', vendor_id = NULL`):**

| Side | Account | Party | Amount (`paise`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Dr** | `1012` Bank Current Account *(or `1011` Cash on Hand for `company_cash_office`; never `1013`)* | `none` | `verified_amount_paise` | Bank statement or physical office receipt verified |
| **Cr** | `1120` COD Cash-in-Transit | `party_type = 'rider', party_id = agent.id` | `verified_amount_paise` | Clears rider custody receivable |

* *Source & Idempotency:* `source_table = 'cod_remittances', source_id = remittance.id, posting_event = 'cod_remittance_verified'`; `idempotency_key = 'gl:cod-verify:' + remittance.id`.
* *Balance Proof:* `verified_amount_paise == verified_amount_paise`.

---

### Scenario 9 — Admin Deposit Verification — Shortage (`verifiedAmount < allocatedAmount`, `shortage = allocated - verified > 0`)
* **Decision Status:** **`COD-OD-04` — APPROVED — Option A** *(Example: ₹10,000 allocated, ₹9,700 verified → ₹9,700 cleared, ₹300 stays open in `1120` under rider custody; no `1225` account created or used)*.
* **Operational Effect:**
  * `cod_remittances` -> `'verified_short'`, `variance_paise = -shortage_paise`.
  * `cod_discrepancies` row inserted (`discrepancy_type = 'shortage'`, `amount_paise = shortage_paise`, `resolution_status = 'open_under_investigation'`).
  * Linked `cod_collections`: updated with verified portion vs remaining open shortage balance so rider custody reconciliation stays exact (`COD-OD-04` Option A).
* **GL Posting (`entity_scope = 'platform', vendor_id = NULL`):**

| Side | Account | Party | Amount (`paise`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Dr** | `1012` / `1011` Bank or Cash | `none` | `verified_amount_paise` | Actual cash verified received (e.g., ₹9,700) |
| **Cr** | `1120` COD Cash-in-Transit | `party_type = 'rider', party_id = agent.id` | `verified_amount_paise` | Clears only verified cash; shortage (e.g., ₹300) remains open in `1120` against responsible rider |

* *Control Invariant:* **`5320` is NOT debited automatically at verification**, and no `1225` account is created or debited. Balance proof: `verified_amount_paise == verified_amount_paise`.

---

### Scenario 10 — Cash Shortage Resolution (Recovery vs Approved `5320` Write-Off)
* **Trigger / Event:** `POST /api/admin/cod-discrepancies/[id]/resolve` on an open `'shortage'` discrepancy (`amount_paise - resolved_paise >= resolveAmountPaise`). Supports full or partial recovery installments.
* **Sub-case 10A — Shortage Recovered from Rider (Cash / UPI Confirmation):**
  * **GL (`platform`):** `Dr 1012` Bank Current Account or `1011` Cash on Hand (`resolveAmountPaise`) / `Cr 1120` COD Cash-in-Transit (`resolveAmountPaise`, `party_type = 'rider', party_id = agent.id`).
* **Sub-case 10B — Authorized Unrecoverable Shortage Write-Off (Explicit Admin Approval Required):**
  * **Governance:** Requires authorized active non-rider Admin (`approved_by_profile_id`), explicit `approval_reason`, `resolved_at` timestamp, and immutable `accounting_audit_log` entry before transferring from `1120` to `5320`.
  * **GL (`platform`):** `Dr 5320` COD Cash Shortage / Unrecoverable Rider Variance (`resolveAmountPaise`) / `Cr 1120` COD Cash-in-Transit (`resolveAmountPaise`, `party_type = 'rider', party_id = agent.id`).
* *Source & Idempotency:* `source_table = 'cod_discrepancies', source_id = discrepancy.id, posting_event = 'cod_discrepancy_resolved_<step>'` (with sequence/step key `gl:cod-disc-res:<discrepancyId>:<resolutionSeq>`).

---

### Scenario 11 — Admin Deposit Verification — Excess Cash Attempt (`verifiedAmount > allocatedAmount`) — **FAIL CLOSED / PROHIBITED**
* **Decision Status:** **`COD-OD-05` — APPROVED — Option B (Reject Excess Verification)**.
* **Binding Rule:**
  1. Do **not** add or use CoA accounts `2140` or `4340` in Stage 2C.2D.
  2. Reject any deposit verification request where `verifiedAmountPaise > allocatedAmountPaise` with **`HTTP 409`** (`cod_excess_verification_blocked`).
  3. Keep the remittance in pending reconciliation (`submitted` / `under_review`) or allow formal batch rejection (`/reject`) with reason; do **not** modify `allocated_amount_paise` or reallocate orders silently during verification.
  4. **GL Posting:** **NONE (`0` journals)**. Unexplained excess cash must never be posted as an unbalanced journal or recognized as revenue/gain (`4330`/`4340`). Record an immutable audit trail event of the blocked attempt and subsequent Finance reconciliation outcome.
  5. Finance must either identify the missing COD order allocation (reject batch so rider resubmits including all matching COD orders) or resolve the excess offline prior to verification.

---

### Scenario 12 — Reversal / Rejection of Remittance & Post-Delivery Order Returns
* **12A Remittance Rejection Before Verification (`submitted -> rejected`):**
  * **GL Posting:** **NONE** (none was posted on submission). Allocations marked `'released_rejected'`; `cod_collections.remitted_paise` decremented back so orders return to `'collected_by_rider'`.
* **12B Reversal of an Erroneously Verified Deposit:**
  * Posted GL journals are immutable. Invoke canonical `reverseJournalEntry` (`lib/gl-posting.ts:1132`) on `verification_journal_entry_id` inside an open `platform` period, recording explicit audit reason and discrepancy/correction workflow rather than mutating historical rows.
* **12C Post-Delivery Customer Return on a Delivered COD Order (`sales_returns`, `COD-OD-08` Approved Option A):**
  * **Compatibility (`COD-OD-03` Approved Option A):** Because `orders.payment_status` flips to `'paid'` immediately upon doorstep delivery & cash collection (without waiting for company remittance verification), existing `sales_returns` eligibility (`paymentStatus IN ('paid', 'partially_refunded')`) works immediately post-delivery even while `cod_collections.status = 'collected_by_rider'` or `'remitted_pending_verification'`.
  * **Return Intake Posting (Vendor Scope — `prepareSalesReturnGlStatements`, existing `lib/sales-gl.ts:575-668`):** `Dr 4210` + `Dr 2310/2320/2330` (`credit_note_sale`) / **`Cr 2120` Customer Refunds Payable**, plus inventory/COGS restoration (`Dr 1310` or `Dr 1320 + 5110/5120` / `Cr 5011`).
  * **Separate Non-Rider Refund Payout (`refund_payouts` / `COD-OD-08` Option A):** Settle `2120` via a separate, explicitly authorized non-rider payout (`Dr 2120 / Cr 1011` Cash on Hand or `Cr 1013`/`1012` Bank/UPI in payout entity scope), preserving payout actor, timestamp, reference, proof, and `accounting_audit_log`.
  * **Critical Isolation Rules:** **DO NOT reduce `1120` (`party = rider`)**, **DO NOT modify or net against `cod_collections` or `cod_remittances`**, and **never allow riders to pay refunds from unremitted COD cash**. Platform/vendor inter-entity `2200` settlement adjustment remains deferred to **Stage 2C.2E**.
