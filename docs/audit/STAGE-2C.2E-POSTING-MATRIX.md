# URMedApp — Stage 2C.2E Transaction Posting Matrix (Draft Pending `RZP-OD-03`, `04`, `05`)

All entries use **verified existing Chart of Accounts codes only**. No new CoA accounts are introduced without explicit CA/Owner approval.

---

## 1. Accounting Flow (Assuming Approved Recommendations `RZP-OD-03A`, `04A`, `05A`)

| # | Event | Entity Scope | Debit Account(s) | Credit Account(s) | Pre-Condition / Safeguard |
| :-: | :--- | :--- | :--- | :--- | :--- |
| **1A** | **Online Payment Capture** *(Pending `RZP-OD-03A`)* | **Platform** | `1110` Razorpay Payment Gateway Clearing (`total_paise`) | `2200` Inter-Entity Settlement Clearing (`total_paise`) | Vendor & Platform periods `open`; idempotent by `(orders, orderId, rzp_cap_platform)` |
| **1B** | **Online Payment Capture** *(Vendor Leg)* | **Vendor** | `2200` Inter-Entity Settlement Clearing (`total_paise`) | `2110` Customer Advances (`total_paise`) | Atomic in same `db.batch()` as `1A` |
| **2** | **Online Order Delivery** *(Unchanged from Stage 2C.2C)* | **Vendor** | `2110` Customer Advances (`total_paise`) <br>`5011` COGS (`cost_paise`) | `4110` Online Sales (`subtotal_paise`) <br>`2310/2320/2330` Output GST <br>`4310` Delivery Fee Income <br>`1310` Inventory (`cost_paise`) | Existing `prepareOnlineOrderDeliveryGlStatements` unchanged |
| **3** | **Razorpay Settlement Ingest** (`ingested` / `ready_to_verify`) | — | **ZERO GL** | **ZERO GL** | Ingestion & auto-matching never post to GL (`RZP-OD-02A`) |
| **4A** | **Razorpay Settlement Verified — Positive Net Payout** | **Platform** | `1012` Bank Current Account (`net_paise`) <br>`5310` Razorpay MDR Fees (`fee_paise`) <br>`1523` IGST Input Provisional *(or `1521+1522`)* (`fee_tax_paise`) <br>`1110` Razorpay Clearing (`refund_deduction_paise` if net credit model used — see net clearing below*) | `1110` Razorpay Payment Gateway Clearing (`gross_capture_paise - refund_deduction_paise`) | `*Equivalently:` if refund deductions already credited `1110` at refund time (`#5A`), settlement credits `1110` for `matched_gross_paise - matched_refund_paise = net_paise + fee_paise + fee_tax_paise`. Requires confirmed `bank_statement_ref` & open Platform period |
| **4B** | **Razorpay Settlement Verified — Negative Net Payout** *(Refunds + MDR > Captures, debited from Bank)* | **Platform** | `5310` Razorpay MDR Fees (`fee_paise`) <br>`1523` *(or `1521+1522`)* Fee GST (`fee_tax_paise`) <br>`1110` Razorpay Clearing (`ABS(net_excess_paise)`) *(when net refunds settled exceed captures)* | `1012` Bank Current Account (`ABS(net_settlement_paise)`) <br>`1110` *(only if positive captures offset part)* | Exact algebraic sum: `Dr (fee + fee_tax + net_refunds_settled) === Cr (bank_debit + gross_captures_settled)` |
| **5A** | **Pre-Delivery Cancellation Refund Processed** *(Pending `RZP-OD-03A`)* | **Vendor** + **Platform** | **Vendor:** `2110` Customer Advances (`amount_paise`) <br>**Platform:** `2200` Inter-Entity Clearing (`amount_paise`) | **Vendor:** `2200` Inter-Entity Clearing (`amount_paise`) <br>**Platform:** `1110` Razorpay Clearing (`amount_paise`) | Atomic on `refund.processed` webhook or sync API (`reconcileProviderRefund`) |
| **5B** | **Post-Delivery Linked Sales Return Refund Processed** *(Pending `RZP-OD-03A`)* | **Vendor** + **Platform** | **Vendor:** `2120` Customer Refunds Payable (`amount_paise`) <br>**Platform:** `2200` Inter-Entity Clearing (`amount_paise`) | **Vendor:** `2200` Inter-Entity Clearing (`amount_paise`) <br>**Platform:** `1110` Razorpay Clearing (`amount_paise`) | Preserves exact `sales_returns` `Cr 2120` return entry; consistent with Stage 2C.2C |
| **6** | **Exception Resolution — Explicit Rounding / Minor Variance** *(Admin Approved Only)* | **Platform** | **Shortfall (`Dr < Cr`):** `5990` Penny Rounding & Variance (`variance_paise`) <br>**Excess:** `1110` (`variance_paise`) | **Shortfall:** `1110` (`variance_paise`) <br>**Excess:** `4330` Rounding / Other Gain (`variance_paise`) | Explicit Admin approval + audit reason >= 5 chars; unexplained variances remain blocked in `open_under_investigation` |

---

## 2. Balance Check Proof on Full End-to-End Prepaid Order Lifecycle (`₹1,000` Order, `₹20` MDR, `₹3.60` GST on MDR)
1. **Capture (`₹1,000`):** Platform `Dr 1110 1000 / Cr 2200 1000`; Vendor `Dr 2200 1000 / Cr 2110 1000`.
2. **Delivery (`₹1,000`):** Vendor `Dr 2110 1000 / Cr 4110+2310+2320+4310 1000` (+ COGS `5011/1310`).
3. **Settlement Verified (`Gross 1000 - MDR 20 - GST 3.60 = Net 976.40`):**  
   Platform `Dr 1012 976.40 + Dr 5310 20.00 + Dr 1523 3.60 / Cr 1110 1000.00`.
4. **Net Ledger State:**  
   - Platform `1110 = 0`, `1012 = +976.40`, `5310 = +20.00`, `1523 = +3.60`, `2200 = -1000.00` (payable to vendor, untouched for Stage 2C.2F payout/commission).
   - Vendor `2110 = 0`, `2200 = +1000.00` (receivable from platform), Revenue/GST recognized accurately.
   - Company net assets (`1012 + 1523 = 980.00`) + MDR Expense (`20.00`) = `1000.00` = Inter-Entity Clearing `2200` (`Vendor Dr 1000 === Platform Cr 1000`).
