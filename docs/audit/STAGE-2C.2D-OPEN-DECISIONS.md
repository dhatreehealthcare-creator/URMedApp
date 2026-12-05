# Stage 2C.2D — Open Business & Accounting Decisions (`COD`)

**Document Status:** Planning Phase (Phase 1 — Discovery & Architecture)
**Target Scope:** Stage 2C.2D COD Rider Custody & Remittance Accounting
**Current Codebase Mode:** `gl_enabled = 0` (legacy default preserved; GL-mode online COD delivery currently fails closed at `app/api/orders/[id]/tracking/route.ts` with HTTP `409`).

---

## Decision Summary Register

| ID | Decision Topic | Category | Status / Phase 2 Blocker? | Approving Authority |
| :--- | :--- | :--- | :--- | :--- |
| **COD-OD-01** | Self-Delivery (`pharmacy`) and Store Pickup (`pickup`) Cash Custody Scope | Accounting / Legal Entity | **APPROVED — Option A** (Blocker Cleared) | Owner/Admin + Chartered Accountant (CA) |
| **COD-OD-02** | Partial / Short Cash Collection at Customer Doorstep | Operational / Accounting | **APPROVED — Option A** (Blocker Cleared) | Owner/Admin + CA |
| **COD-OD-03** | `orders.payment_status` Semantics (`cod_collected` vs `paid`) & Post-Delivery Return Eligibility | Operational / State Machine | **APPROVED — Option A** (Blocker Cleared) | Owner/Admin + Engineering Lead |
| **COD-OD-04** | Shortage Accounting Timing & Rider Liability Recovery Account (`1120` Custody Retention vs `5320` Approved Write-Off) | GL / CoA / HR-Payroll | **APPROVED — Option A** (Blocker Cleared) | Chartered Accountant (CA) + Owner/Admin |
| **COD-OD-05** | Excess Cash Deposit Verification & Overage Handling (`verifiedAmountPaise > allocatedAmountPaise`) | GL / CoA / Treasury Control | **APPROVED — Option B** (Blocker Cleared) | Chartered Accountant (CA) |
| **COD-OD-06** | Inter-Entity Clearing (`2200`), Delivery Fee Attribution (`4310`), & Platform Commission Deferral | Tax / GST / Inter-Entity | **APPROVED — Option A** (Blocker Cleared) | Chartered Accountant (CA) + Owner/Admin |
| **COD-OD-07** | Mandatory Deposit Proof & Bank/Cash Account Routing (`1012` / `1011`; No `1013`) | Treasury / Audit Control | **APPROVED — Option A** (Blocker Cleared) | Chartered Accountant (CA) + Finance Admin |
| **COD-OD-08** | Post-Delivery Cash Refund Settlement for Delivered COD Orders (`sales_returns` -> `2120`) | Customer Refunds / Operations | **APPROVED — Option A** (Blocker Cleared) | Owner/Admin + CA |
| **COD-OD-09** | Rider Custody Ceilings, Remittance SLA Windows, & Whole-Order Allocation | Risk / Treasury Control | **APPROVED — Option A** (All Decisions Complete) | Owner/Admin |

---

## Approved & Unresolved Decisions

### COD-OD-01 — Self-Delivery (`delivery_method = 'pharmacy'`) and Store Pickup (`delivery_method = 'pickup'`) Cash Handling *(extends prior `OD-02`)* — **APPROVED — Option A**

* **Resolution Status:** **APPROVED — Option A** (Recorded in planning governance; removed from unresolved Phase 2 blockers).
* **Binding Business Rule:**
  1. Pharmacy self-delivery COD (`delivery_method = 'pharmacy'`) and store counter-pickup COD (`delivery_method = 'pickup'`) are accounted for **directly in the vendor entity** (`entity_scope = 'vendor'`, `Dr 1011` Cash on Hand / `Cr 4110, 2310-2330, 4310` + `Dr 5011 / Cr 1310`).
  2. These transactions **must not** create platform rider-custody entries in account **`1120`** (`COD Cash-in-Transit`).
  3. These transactions **must not** create inter-entity clearing entries in account **`2200`** (`Inter-Entity Platform / Vendor Settlement Clearing`), and require no `platform` accounting period or `delivery_agents` remittance workflow (`cod_collections.agent_id = NULL`, `delivery_method IN ('pharmacy','pickup')`, `status = 'vendor_self_collected'`).
  4. URMed fleet delivery-agent COD (`delivery_method = 'urmed'`) continues to use the **platform rider-custody workflow** (`Dr 2200` vendor / `Dr 1120 [party=rider]` + `Cr 2200` platform).
* **Context in Existing Code:** In `app/api/orders/[id]/tracking/route.ts` and `lib/order-workflow.ts`, online orders support `'urmed'` (fleet rider), `'pharmacy'` (vendor self-delivery), and `'pickup'` (counter pickup). The prior Stage 2C.2C `OD-02` HTTP `409` fail-closed gate will be replaced in Phase 2 using this approved split routing (`'urmed'` -> platform rider custody; `'pharmacy'`/`'pickup'` -> vendor-direct `1011`).
* **Approved Alternative:** **Option A** (Direct vendor `1011` cash recognition on delivery completion; Options B and C rejected).
* **Blocks Phase 2 Implementation?** **No (Cleared).**

---

### COD-OD-02 — Partial or Short Cash Collection at Customer Doorstep — **APPROVED — Option A**

* **Resolution Status:** **APPROVED — Option A** (Recorded in planning governance; removed from unresolved decisions/blockers).
* **Binding Business Rules:**
  1. Doorstep COD collection must equal the **exact order total**: `collectedAmountPaise === order.totalPaise`.
  2. Partial or short collection is strictly **prohibited**. **No admin or OTP override** is permitted.
  3. If the customer cannot pay the exact full amount, the rider must mark the delivery **failed / undelivered** and return the goods to the pharmacy.
  4. Failed / undelivered COD orders **must not** create sales revenue (`4110`), output GST (`2310`/`2320`/`2330`), rider custody (`1120`), or inter-entity clearing (`2200`) postings (`0` GL entries, `0` `cod_collections`).
  5. Locked invoice totals (`orders.subtotal_paise`, `tax_paise`, `delivery_fee_paise`, `total_paise`) and item tax splits **must never** be modified at the doorstep.
* **Approved Alternative:** **Option A — Full collection or non-delivery** (Option B partial collection / override rejected).
* **Blocks Phase 2 Implementation?** **No (Cleared).**

---

### COD-OD-03 — `orders.payment_status` Lifecycle (`cod_collected` vs `paid`) & Post-Delivery Returns Eligibility — **APPROVED — Option A**

* **Resolution Status:** **APPROVED — Option A** (Recorded in planning governance; removed from unresolved decisions/blockers).
* **Binding Business Rules:**
  1. When delivery completes and the exact full COD amount is collected (`COD-OD-02`), immediately set **`orders.payment_status = 'paid'`** inside the atomic delivery batch.
  2. The customer's payment obligation is legally and operationally **settled at doorstep collection**.
  3. **Do not wait** for company/admin bank-deposit verification before marking the order `paid`.
  4. Track company cash custody, pending remittance, verification, and shortage/excess states strictly in **`cod_collections.status`** (`collected_by_rider` → `remitted_pending_verification` → `verified_settled` / `settled_with_shortage`, or `vendor_self_collected`).
  5. Preserve 100% compatibility with existing post-delivery sales-return eligibility in `lib/sales-returns.ts:282` (`order.deliveryStatus === 'delivered' && ['paid', 'partially_refunded'].includes(order.paymentStatus)`).
  6. Subsequent remittance submission, admin verification, rejection, or discrepancy resolution **must never mutate `orders.payment_status`**.
* **Context in Existing Code:** Checkout sets `orders.payment_status = 'cod_due'`; `lib/sales-returns.ts:282` already requires `paymentStatus IN ('paid', 'partially_refunded')`. Option A avoids introducing `'cod_collected'` and cleanly separates customer payment settlement (`orders.payment_status`) from internal rider cash custody (`cod_collections.status`).
* **Approved Alternative:** **Option A** (Option B `'cod_collected'` intermediate status rejected).
* **Blocks Phase 2 Implementation?** **No (Cleared).**

---

### COD-OD-04 — Rider Cash Shortage Accounting (`1120` Retention + Approved `5320` Write-Off) — **APPROVED — Option A**

* **Resolution Status:** **APPROVED — Option A** (Recorded in planning governance; removed from unresolved blockers).
* **Binding Business Rules (Illustrative Example: ₹10,000 custody, ₹9,700 verified, ₹300 shortage):**
  1. **Clear Only Verified Cash at Deposit Verification:** Post `Dr 1012` Bank / `1011` Cash Office (`₹9,700`) / `Cr 1120` COD Cash-in-Transit (`₹9,700`, `party_type = 'rider', party_id = agent.id`). Do **not** automatically expense the shortage at verification.
  2. **Retain Open Shortage in `1120`:** Keep the unresolved shortage (`₹300`) outstanding in account **`1120`** against the responsible rider (`party_type = 'rider', party_id = agent.id`), preserving exact rider-level custody reconciliation and the `1120` balance identity (`GL 1120 === unremitted + pending_verification + open_shortage`).
  3. **Discrepancy Tracking:** Insert `cod_discrepancies` (`discrepancy_type = 'shortage'`, `amount_paise = 30000`, `resolution_status = 'open_under_investigation'`).
  4. **Rider Shortage Recovery:** When the rider pays back/recovers cash (`resolved_paise` up to open amount), post `Dr 1012/1011 / Cr 1120` (`party_type = 'rider', party_id = agent.id`).
  5. **Authorized `5320` Write-Off Only After Explicit Approval:** Transfer to expense account **`5320`** (*COD Cash Shortage / Unrecoverable Rider Variance*) **only** after explicit authorized Admin write-off approval (`Dr 5320 / Cr 1120`, `party_type = 'rider'`), recording `approved_by_profile_id` (non-rider active Admin), `approval_reason`, `resolved_at`, `resolution_journal_entry_id`, and an immutable `accounting_audit_log` entry.
  6. **Prohibition on `1225`:** Do **not** create or use a separate `1225` Rider Shortage Receivable CoA account.
* **Approved Alternative:** **Option A** (Options B `[1225]` reclassification and C immediate unapproved `5320` write-off rejected).
* **Blocks Phase 2 Implementation?** **No (Cleared).**

---

### COD-OD-05 — Excess Rider Remittance (`verifiedAmountPaise > allocatedAmountPaise`) — **APPROVED — Option B**

* **Resolution Status:** **APPROVED — Option B** (Recorded in planning governance; removed from unresolved blockers).
* **Binding Business Rules:**
  1. **No Unapproved CoA Accounts:** Do **not** add CoA accounts **`2140`** or **`4340`** in Stage 2C.2D without explicit CA approval.
  2. **Strict `HTTP 409` Rejection on Excess:** Remittance verification **must fail closed with `HTTP 409`** (`cod_excess_verification_blocked`) whenever `verifiedAmountPaise > allocatedAmountPaise`. DB `CHECK` constraints and triggers enforce `verified_paise <= expected_paise`.
  3. **Zero Unsupported GL Postings:** Keep the remittance pending reconciliation (`submitted` / `under_review`) or let Admin reject it cleanly via `/reject`. Never post an unbalanced, guessed, or unsupported journal entry.
  4. **No Revenue / Gain Recognition:** Never recognize unexplained excess cash as revenue or gain (`4330`, `4340`, etc.).
  5. **Offline / Allocation Resolution Before Verification:** Finance must identify the missing COD order allocation (by rejecting the remittance so the rider resubmits with all matching orders included) or resolve the physical excess offline before verifying.
  6. **Preserve Complete Audit Trail:** Log blocked excess verification attempts and explicit rejection/reconciliation outcomes in `accounting_audit_log` (and `cod_deposit_verifications` when formally rejected).
  7. **Immutable Batch Allocations:** Do **not** silently reduce, reallocate, or modify `allocated_amount_paise` or `cod_remittance_allocations` during verification.
* **Approved Alternative:** **Option B — Fail-Closed Excess Guard** (Option A proposing unapproved `2140`/`4340` accounts deferred/not approved for Stage 2C.2D).
* **Blocks Phase 2 Implementation?** **No (Cleared).**

---

### COD-OD-06 — Inter-Entity Clearing (`2200`), Delivery Fee Attribution (`4310`), & Platform Commission Deferral — **APPROVED — Option A**

* **Resolution Status:** **APPROVED — Option A** (Recorded in planning governance; removed from unresolved blockers).
* **Binding Business & Accounting Rules (URMed Fleet COD `delivery_method = 'urmed'`):**
  1. **Vendor Entity (`entity_scope = 'vendor', vendor_id = order.vendor_id`):**
     * Debit **`2200`** (*Inter-Entity Platform / Vendor Settlement Clearing*) for the **gross COD order amount** (`order.total_paise`).
     * Credit **`4110`** (*Online Pharmacy Sales*, `subtotal_paise`), **`2310`/`2320`/`2330`** (*Output GST*, `cgst/sgst/igst_paise` + `gst_tax_ledger`), and **`4310`** (*Delivery Fee Income*, `delivery_fee_paise` if `> 0`), plus paid-first COGS (`Dr 5011 / Cr 1310`).
  2. **Platform Entity (`entity_scope = 'platform', vendor_id = NULL`):**
     * Debit **`1120`** (*COD Cash-in-Transit*) with mandatory rider control identification (`party_type = 'rider', party_id = agent.id`) for the gross COD amount (`collected_amount_paise === order.total_paise`).
     * Credit **`2200`** (*Inter-Entity Platform / Vendor Settlement Clearing*) for the **exact same gross COD amount**.
  3. **Exact Inter-Entity Reconciliation:** Vendor `2200` Debit and Platform `2200` Credit must match identically (`vendor 2200 Dr === platform 2200 Cr`).
  4. **Dual Period Requirement:** Both `vendor` and `platform` `accounting_periods` must be **`open` or `soft_closed`** for the delivery date (and `entryDate >= vendor.cutoverDate`).
  5. **Atomic Single-Batch Commit:** Vendor JE, Platform JE, and all operational updates (`orders`, `delivery_assignments`, `delivery_events`, `cod_collections`) must commit inside a single atomic D1 `db.batch()`.
  6. **Delivery Fee Scope:** Delivery fee income (`4310`) remains exclusively in the **vendor** entity (symmetric with Stage 2C.2C prepaid delivery accounting). Do **not** introduce platform delivery-fee revenue or platform GST invoicing.
  7. **Commission & Payout Deferral:** Platform commission deductions and net vendor payout settlements remain deferred to **Stage 2C.2E**.
* **Approved Alternative:** **Option A** (Option B platform `4310` split rejected).
* **Blocks Phase 2 Implementation?** **No (Cleared).**

---

### COD-OD-07 — Deposit Accounting Account Selection (`1012` / `1011`; No `1013`) & Mandatory Slip/UTR Proof — **APPROVED — Option A**

* **Resolution Status:** **APPROVED — Option A** (Recorded in planning governance; removed from unresolved decisions/blockers).
* **Binding Business & Control Rules:**
  1. **Bank CDM/Branch & UPI/NEFT/IMPS Transfers (`bank_deposit`, `upi_transfer`, `neft_imps`):**
     * Debit **`1012` — Bank Current Account**.
     * Require a **unique** deposit reference (`deposit_reference` UTR / bank slip number).
     * Require uploaded **`cod_deposit_proof`** (`stored_documents`).
     * Finance Admin must independently verify actual receipt against the bank statement or confirmed transaction receipt (`bank_statement_ref`).
  2. **Cash Handed to Company Office (`company_cash_office`):**
     * Debit **`1011` — Cash on Hand**.
     * Require confirmation of physical cash receipt by an authorized company employee (active non-rider Admin, `verified_by_profile_id !== submitted_by_profile_id`).
  3. **Proof Upload Separation:** Uploading `cod_deposit_proof` (`POST /api/documents`) alone **must never** trigger any GL posting.
  4. **Zero Pre-Verification GL Movement:** No GL entries post at upload or remittance submission—cash stays in `1120` until authorized verification completes.
  5. **Anti-Duplication:** Reject duplicate non-office deposit references (across active/verified batches) and duplicate verification decisions on the same remittance.
  6. **Immutable Audit Lineage:** Preserve proof document FK (`proof_document_id`), verifier identity (`verified_by_profile_id`), timestamp (`verified_at`), and immutable `accounting_audit_log` history.
  7. **Prohibition on `1013`:** Do **not** use **`1013` — Bank Clearing** anywhere in the COD remittance workflow.
* **Approved Alternative:** **Option A** (Option B `1013` two-step clearing rejected).
* **Blocks Phase 2 Implementation?** **No (Cleared).**

---

### COD-OD-08 — Post-Delivery Customer Sales Returns & Cash Refunds on COD Orders — **APPROVED — Option A**

* **Resolution Status:** **APPROVED — Option A** (Recorded in planning governance; removed from unresolved blockers).
* **Binding Business & Accounting Rules:**
  1. **Return Eligibility Preserved:** Delivered COD orders (`orders.payment_status IN ('paid', 'partially_refunded')`, `COD-OD-03`) remain eligible for post-delivery `sales_returns` under existing return rules (`lib/sales-returns.ts`).
  2. **Vendor Credit Note (`2120`):** Vendor GL sales-return posting (`lib/sales-gl.ts`) creates **`Cr 2120 — Customer Refunds Payable`** (with `Dr 4210`, `Dr 2310/2320/2330` `credit_note_sale`, and COGS/inventory restoration).
  3. **Separate Audited Non-Rider Payout:** Settle the `2120` liability **only** through a separate, explicitly authorized, and audited non-rider refund payout (`Dr 2120 / Cr applicable cash or bank account`, e.g., `1011` Cash on Hand, `1013` Bank Clearing, or `1012` Bank Current Account).
  4. **Zero Impact on `1120`:** Customer sales returns and refund payouts **must never reduce rider custody account `1120`** (`party_type = 'rider'`).
  5. **Zero Mutation of COD Custody Tables:** Customer refunds **must never modify or net against `cod_collections` or `cod_remittances`** (gross collected cash remains 100% payable by the rider).
  6. **Strict Ban on Rider Cash Float Refunds:** Never permit a delivery agent / rider to pay customer refunds out of unremitted COD cash.
  7. **Inter-Entity Coordination Deferred:** Company/platform settlement adjustment for refunded COD orders (`2200` netting/chargeback where platform initially held COD cash) remains deferred to **Stage 2C.2E**.
  8. **Full Payout Auditability:** Preserve payout authorization (`sale.write` / authorized vendor or admin), actor (`paid_by_profile_id`), timestamp, payment mode & reference, optional `proof_document_id`, and immutable `accounting_audit_log` lineage.
* **Approved Alternative:** **Option A** (Option B paying refunds from unremitted rider COD float rejected).
* **Blocks Phase 2 Implementation?** **No (Cleared).**

---

### COD-OD-09 — Rider Exposure Limits, Remittance SLA Windows, & Whole-Order Allocation — **APPROVED — Option A**

* **Resolution Status:** **APPROVED — Option A** (All Stage 2C.2D decisions `COD-OD-01` through `COD-OD-09` are now approved).
* **Binding Business & Operational Rules:**
  1. **Maximum Rider COD Custody Threshold:** **₹25,000** (`2500000` paise) default, **configurable** per platform/rider configuration (`max_cod_custody_paise`).
  2. **Remittance Deadline (SLA):** **48 hours** from COD collection timestamp (`collected_at`) by default, **configurable** (`max_remittance_age_hours`).
  3. **Whole-Order Allocation Only:** Riders must allocate complete unremitted `cod_collections` orders (`allocated_paise === collection.collected_amount_paise`); arbitrary partial-paise order splitting at submission is prohibited.
  4. **Admin Visibility & Alerts:** Admin custody dashboard and dispatch views clearly highlight riders/collections breaching custody amount or remittance-age thresholds.
  5. **No Automatic Dispatch Lock by Default:** Threshold breaches trigger Admin alerts/warnings without automatically blocking dispatch (`auto_block_dispatch = 0` by default).
* **Blocks Phase 2 Implementation?** **No (Cleared).**
