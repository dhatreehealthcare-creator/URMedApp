# Stage 2C.2D — COD Custody & Remittance UI Design

**UI Architecture Consistency:** Matches existing URMed portal patterns in `app/operations-centers.tsx`, `app/requirements-portal.tsx`, and `app/protected-role-route.tsx` using existing design primitives (`portal-stack`, `portal-panel`, `portal-panel-heading`, `portal-kicker`, `portal-metrics`, `portal-split`, `portal-form-grid`, `portal-field`, `portal-table-wrap`, `portal-table`, `portal-primary`, `portal-outline`, `portal-status`, `history-cards`, `authenticatedFetch`).

---

## 1. Delivery Agent Workspace (`app/delivery/page.tsx` -> `DeliveryOperationsCenter`)

Located inside `DeliveryOperationsCenter` (`app/operations-centers.tsx:85-118`), strictly isolated to the signed-in `'delivery'` user.

### 1.1 COD Cash Custody Summary Bar (`portal-metrics`)
Displayed directly above or below the live GPS banner on `/delivery`:
1. **Unremitted Cash in Hand:** `₹{unremittedPaise}` (`amber` badge if `> 0`; count of open COD orders awaiting deposit).
2. **Pending Admin Verification:** `₹{pendingVerificationPaise}` (`blue`; batches submitted, awaiting Finance review).
3. **Open Cash Variances:** `₹{openShortagePaise}` (`red` if `> 0`; highlights rider shortage obligations).
4. **Verified Deposited (MTD):** `₹{verifiedMonthToDatePaise}` (`green`).

### 1.2 Enhanced COD Delivery Card Action (Inline Collection Confirmation)
Inside the `"My assigned deliveries"` `history-cards` list for any `urmed` order with `paymentMethod === 'cod'` and `nextRiderAction(row.deliveryStatus) === 'delivered'`:
* Shows clear highlighted COD banner: **`Collect Cash: ₹{(row.totalPaise / 100).toFixed(2)}`**.
* Displays read-only amount field (`₹{(row.totalPaise / 100).toFixed(2)}`) and mandatory checkbox:
  * `[ ] I confirm I have collected ₹X.XX cash from the customer`.
* Preserves existing mandatory fresh browser GPS capture (`Capture GPS & mark delivered`) and optional delivery proof file attachment (`Upload proof` -> `proofDocumentId`).
* Client disables submit until checkbox is checked and sends `codConfirmation` payload to `POST /api/orders/[id]/tracking`.

### 1.3 New Panel: `"Submit Cash Deposit / Remittance"` (`portal-panel`)
* **Order Selection List (`portal-table`):** Lists `openCollections` (`status = 'collected_by_rider'`) with checkbox, `collectionNumber`, `orderNumber`, `collectionDate`, and `collectedAmountPaise`. Includes `"Select all unremitted"` helper and live **Selected Total (`₹...`)** display.
* **Deposit Details Form (`portal-form-grid`):**
  * `Deposit mode` `<select>`: Bank CDM / Branch Deposit (`bank_deposit`), UPI Transfer (`upi_transfer`), NEFT / IMPS (`neft_imps`), Company Cash Office (`company_cash_office`).
  * `UTR / Slip Reference *` `<input>` (required unless `company_cash_office`).
  * `Deposit Date & Time` `<input type="datetime-local">` (defaults to now).
  * `Claimed Amount ₹` (auto-filled to selected orders' total; verified `=== allocatedAmountPaise`).
  * `Upload Deposit Slip / Screenshot *` `<input type="file" accept=".jpg,.jpeg,.png,.pdf">` (uploads via `POST /api/documents` `purpose = 'cod_deposit_proof'`, disabled submit until uploaded for bank/UPI/NEFT/IMPS modes; note clearly states *"Uploading proof or submitting batch does not settle cash until Finance verifies receipt"* per `COD-OD-07` Approved Option A).
  * `Notes` `<textarea>` (optional rider remarks).
* **Submission Behavior:** Generates deterministic or per-click `idempotencyKey`, disables button while submitting, refreshes `GET /api/delivery/cod-custody`, and shows status banner.

### 1.4 Remittance & Discrepancy History (`portal-panel` + `portal-table`)
* Table columns: `Remittance #`, `Date`, `Mode / UTR Ref`, `Orders Count`, `Claimed ₹`, `Verified ₹`, `Status` (`amber` Submitted, `green` Verified Matched, `red` Verified Short / Rejected), `Proof` (download link via `GET /api/documents/[id]`), and admin note/rejection reason (allowing immediate re-selection of released orders when `rejected`, e.g., when Finance rejects a batch so missing COD orders can be added).

---

## 2. Admin COD Reconciliation & Custody Workbench (`/admin`)

Integrated cleanly into `RequirementsPortal` (`app/requirements-portal.tsx:49,60-63,171-178`):
* Add Admin sidebar navigation entry `["cod_custody", "COD custody & remittance", ReceiptIndianRupee]` (or integrate under `AdminOperationsCenter` + dedicated `<AdminCodCustodyCenter />` component).

### 2.1 Platform Custody KPI Strip (`portal-metrics`)
1. **GL `1120` Total Custody Balance:** Sum across all active riders (with live reconciliation badge `GL == Subledger ✓` or `⚠ Mismatch` if discrepancy detected).
2. **Awaiting Verification:** Count + `₹` amount of `submitted` / `under_review` remittances (plus count `> 24h` SLA warning).
3. **Open Rider Shortages:** Total unresolved shortage `₹` requiring recovery or write-off approval.
4. **Verified Settled (MTD):** Total `₹` confirmed cleared from `1120` to `1012`/`1011` this month. *(Excess variance card omitted per `COD-OD-05` Approved Option B.)*

### 2.2 Rider Custody Ledger Table (`portal-table`)
Backed by `GET /api/admin/cod-custody` (`v_cod_rider_custody_summary`):
* Columns: `Agent Name & Vehicle`, `Unremitted Cash (1120)`, `Pending Verification`, `Open Shortage`, `Total 1120 GL Balance`, `Oldest Unremitted Age`, `SLA Flag` (`green` Within SLA / `amber` >24h / `red` >48h or Over Cap), `Filter Orders` action.

### 2.3 Pending Deposit Verification Queue & Review Modal/Panel (`portal-split`)
* **Left Column — Remittance Queue:** Filterable list of `submitted` remittances sorted oldest-first so FIFO backlog is cleared cleanly. Clicking a row opens its verification workbench.
* **Right Column — Verification Workbench:**
  * Displays Rider Name, `remittanceNumber`, `depositMode`, `depositReference`, `submittedDate`, **Submitted By**, and preview/download button for uploaded bank slip (`proofDocumentId`).
  * Displays breakdown table of allocated `cod_collections` (`collectionNumber`, `orderNumber`, Pharmacy `businessName`, `collectedAmountPaise`).
  * **Segregation Warning Banner:** If `currentAdmin.id === remittance.submittedByProfileId`, disables Verify/Reject buttons and displays: *"Self-verification blocked: another active administrator must verify this deposit."*
  * **Verification Form:**
    * `Verified Amount Received (₹)` (pre-filled with `allocatedAmountPaise`, editable for exact variance testing/entry).
    * Computed live diff indicator:
      * Diff = `₹0.00` -> `Matched (Full Settlement -> Dr 1012/1011, Cr 1120)`
      * Diff < `0` -> `Shortage ₹X.XX (Will open Shortage Discrepancy record)`
      * Diff > `0` -> **Blocked (`COD-OD-05` Option B):** *Excess deposit blocked: verified amount cannot exceed allocated COD batch total. Reject remittance so rider includes missing orders or resolve excess offline before verifying.* (Disables `Confirm Receipt & Post GL`; server also rejects `HTTP 409`.)
    * `Verification Posting Date` (`YYYY-MM-DD`, defaults to IST today; validated against open `platform` period).
    * **Confirmation Evidence (`COD-OD-07` Approved Option A):** For bank/UPI/NEFT/IMPS (`1012`), displays mandatory `Bank Statement / Receipt Confirmation Ref *` `<input>` and checkbox *`I verified actual receipt in the bank statement / confirmed payment portal (1012)`*; for `company_cash_office` (`1011`), displays checkbox *`Physical cash received & counted at company office (1011)`*. (`1013` clearing is never exposed.)
    * `Verification / Rejection Notes` `<textarea>` (required for variances & rejections).
    * Actions: `Confirm Receipt & Post GL` (`portal-primary`) and `Reject Submission` (`portal-outline` danger style).

### 2.4 Discrepancy Investigation & Resolution Panel
Lists shortage `cod_discrepancies` filterable by `open_under_investigation` / `partially_resolved` / closed:
* Shows `Discrepancy #`, `Agent`, `Type` (`shortage`), `Remittance #`, `Original Shortage`, `Resolved So Far`, `Remaining Open`.
* Inline **Resolve Variance** action for active non-rider Admin (`COD-OD-04` Approved Option A):
  * Displays note: *Shortage remains in rider custody (`1120`) until recovered or explicitly approved for `5320` write-off.*
  * Select Resolution Path:
    * `Shortage — Cash/UPI Recovered from Rider` (requires deposit mode, reference, amount, date; posts `Dr 1012/1011 / Cr 1120`)
    * `Shortage — Approve Unrecoverable Write-Off (5320)` (requires explicit justification reason, Admin approval confirmation, logs actor & timestamp to audit log; posts `Dr 5320 / Cr 1120`)
  * Shows linked resolution GL journal number (`JE-...`) once resolved.

---

## 3. Vendor Portal Read-Only Constraint

* On `VendorOrderQueue` (`app/vendor/page.tsx`): Show only high-level order settlement label on the vendor's own COD orders (e.g., `Paid (COD collected — Gross Inter-Entity Clearing 2200; delivery fee 4310 recognized in vendor)` or `Paid (Self-Delivery Cash 1011)`), noting net payout/commission settlement occurs in Stage 2C.2E.
* **Explicitly Omitted from Vendor UI:** Platform `1120` balance, rider name/batch remittance slip, other vendors' orders in the same deposit batch, or shortage/write-off controls.
* **Customer & Return Eligibility Alignment (`COD-OD-03` & `COD-OD-08` Approved Options A):** Customer order history and Vendor order/return screens continue showing `paid` (or `partially_refunded`) immediately after doorstep COD delivery completion, preserving full sales-return eligibility without exposing internal rider remittance verification states (`collected_by_rider` / `remitted_pending_verification`). Admin custody UI reads pending/verified status strictly from `cod_collections.status` / `cod_remittances.status`.
* **COD Return `2120` Refund Payout Action (Vendor Portal Only — Never Rider UI):** On `VendorOperationsCenter` (Returns panel), delivered online COD returns showing unpaid `2120` liability expose a dedicated `"Settle Refund Payout (2120)"` control (`amount`, `paymentMode`, `referenceNumber`, optional `proof`, `payoutDate`) calling the audited non-rider payout API. The Delivery agent UI (`/delivery`) **never** displays or allows customer refund disbursements from unremitted COD cash.
