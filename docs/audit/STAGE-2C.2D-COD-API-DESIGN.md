# Stage 2C.2D — COD Custody & Remittance API Design

**Auth Conventions:**
* Delivery endpoints: `requireLocalProfile(request, ["delivery"])` -> strictly scoped to `delivery_agents.profile_id = profile.id`.
* Admin endpoints: `requireAdminProfile(request)` -> strictly active `account_profiles.role = 'admin'`.
* Tracking endpoint: existing `POST /api/orders/[id]/tracking` extended seamlessly for COD delivery confirmation + GL/subledger posting.
* Document upload endpoint: existing `POST /api/documents` (`stored_documents`) extended with `purpose = 'cod_deposit_proof'`.
* **Security Header:** All private responses set `Cache-Control: private, no-store`.

---

## 1. Existing Endpoints Extended

### 1.1 `POST /api/orders/[id]/tracking` (Delivery Completion & Collection)
* **Purpose:** Completes delivery (`status = 'delivered'`). For `payment_method = 'cod'`, captures cash collection evidence, **immediately sets `orders.payment_status = 'paid'` (`COD-OD-03` Approved Option A)** regardless of pending company bank-deposit verification, creates `cod_collections` (custody tracked via `cod_collections.status`), and posts GL journals when vendor `accountingMode === 'gl'`. Preserves `lib/sales-returns.ts` eligibility (`'paid'` / `'partially_refunded'`).
* **Request Additions (Backward-Compatible for Prepaid & Legacy):**
  ```json
  {
    "status": "delivered",
    "latitude": "17.412345",
    "longitude": "78.456789",
    "accuracy": 12.4,
    "capturedAt": "2026-12-01T10:15:00.000Z",
    "proofDocumentId": 42,
    "codConfirmation": {
      "collectedAmountPaise": 125000,
      "confirmedCollected": true,
      "notes": "Cash collected at doorstep"
    }
  }
  ```
* **Validation Rules:**
  * When `order.paymentMethod === 'cod'` and `status === 'delivered'` in `gl` mode (or across both modes once Phase 2 UI sends `codConfirmation`):
    * `confirmedCollected` must be `true`.
    * **`COD-OD-02` Approved Option A (Exact Full Collection Only):** `collectedAmountPaise` must be an integer strictly equal to locked `order.totalPaise` (`collectedAmountPaise === order.totalPaise`). Any underpayment (`< order.totalPaise`) or overpayment (`> order.totalPaise`) is rejected with **`HTTP 409`** (`cod_amount_mismatch`) — no admin/OTP override exists, and locked invoice totals/tax splits cannot be modified at delivery. If full cash is unavailable, the actor must record failed/undelivered delivery instead (creating `0` `cod_collections` and `0` GL postings).
    * For `urmed` (**`COD-OD-06` Approved Option A**): verify active `delivery_assignments` belongs to the caller's `delivery_agents.id` (when role is `delivery`), fresh browser GPS proof present (`lib/delivery-location.ts`), **both `vendor` and `platform` `accounting_periods` are `open` or `soft_closed`** for IST today, and `entryDate >= vendor.cutoverDate`. Inside **one atomic `db.batch()`**, update order/assignment/events, insert `cod_collections (status = 'collected_by_rider')`, post Vendor JE (`Dr 2200` gross total / `Cr 4110, 2310-2330, 4310` keeping delivery fee in vendor scope + `Dr 5011 / Cr 1310`, **no platform GST invoicing**), and post Platform JE (`Dr 1120 [party=rider] / Cr 2200` for the exact same gross COD total). Platform commission & payouts remain deferred to Stage 2C.2E.
    * For `pharmacy`/`pickup` in `gl` mode (**`COD-OD-01` Approved Option A**): requires open `vendor` `accounting_period` only (`platform` period not required); posts single `vendor`-scope JE (`Dr 1011` Cash on Hand / `Cr 4110, 2310-2330, 4310` + `Dr 5011 / Cr 1310`) with **zero `1120` or `2200` lines**, and inserts `cod_collections (agent_id = NULL, platform_journal_entry_id = NULL, status = 'vendor_self_collected')`.
  * **Legacy Mode Preservation:** If `accountingMode === 'legacy'`, preserve existing `ledger_entries` behavior cleanly (never dual-post GL + legacy!). Optionally record `cod_collections (accounting_mode='legacy')` only if Phase 2 enables unified custody tracking without breaking existing integration assertions.
* **Idempotency & Concurrency:**
  * Guarded by `UPDATE orders SET delivery_status='delivered' ... WHERE id=? AND delivery_status=?` AND `UNIQUE(order_id)` on `cod_collections` + `UNIQUE` `journal_entries` idempotency keys (`gl:cod-del-vendor:<orderId>`, `gl:cod-del-platform:<orderId>`).
  * Duplicate retry of already-delivered COD order -> `HTTP 409` (`Delivery transition invalid` or explicit idempotency replay if caller-supplied key).
* **Response (`200 OK`):**
  ```json
  {
    "orderId": 101,
    "deliveryStatus": "delivered",
    "paymentStatus": "paid",
    "codCollection": {
      "id": 55,
      "collectionNumber": "CODC-20261201-55",
      "expectedAmountPaise": 125000,
      "collectedAmountPaise": 125000,
      "status": "collected_by_rider"
    }
  }
  ```

### 1.2 `POST /api/documents` (Deposit Slip Upload)
* **Extension:** Add `'cod_deposit_proof'` to allowed `stored_documents.purpose` values.
* **No-GL Invariant (`COD-OD-07` Approved Option A):** Uploading `cod_deposit_proof` stores only the encrypted/validated file record and returns `document.id`; **uploading proof alone must never trigger any GL journal posting or `1120` reduction.**
* **Auth:** Delivery agent (`delivery` role) uploading their own remittance slip, or `admin`. Size & MIME limits (`jpg`, `png`, `pdf`) match existing `delivery_proof` rules.
* **Read Authorization (`GET /api/documents/[id]`):** Strictly accessible only to the uploading delivery agent (`profile_id`) or active `admin` (`vendor` cannot access other pharmacies' consolidated deposit proofs!).

---

## 2. Delivery Agent COD Endpoints (`/api/delivery/cod-*`)

### 2.1 `GET /api/delivery/cod-custody`
* **Role:** `delivery` (`requireLocalProfile(request, ["delivery"])`).
* **Query Params:** `?status=open|all&limit=50`
* **Purpose:** Loads rider's custody KPIs, open unremitted `cod_collections` ready to batch, submitted/verified `cod_remittances`, and open `cod_discrepancies`.
* **Response (`200 OK`):**
  ```json
  {
    "agent": { "id": 7, "name": "Ravi Kumar", "vehicleNumber": "TS09AB1234" },
    "summary": {
      "unremittedPaise": 245000,
      "pendingVerificationPaise": 150000,
      "openShortagePaise": 0,
      "verifiedMonthToDatePaise": 1200000,
      "gl1120BalancePaise": 395000
    },
    "openCollections": [
      {
        "id": 55,
        "collectionNumber": "CODC-20261201-55",
        "orderId": 101,
        "orderNumber": "ORD-20261201-0101",
        "collectionDate": "2026-12-01",
        "collectedAmountPaise": 125000,
        "remittedPaise": 0,
        "status": "collected_by_rider"
      }
    ],
    "remittances": [],
    "discrepancies": []
  }
  ```
  *(Note: Per existing privacy hardening in `app/api/delivery/route.ts:38-42`, delivered customer PII — phone, street address, lat/long — is NOT exposed in `openCollections`!)*

### 2.2 `POST /api/delivery/cod-remittances`
* **Role:** `delivery` (cannot verify their own deposit — submission only!).
* **Purpose:** Submits a cash/bank deposit batch allocating $1..N$ open `cod_collections` owned by the authenticated rider.
* **Request Body:**
  ```json
  {
    "idempotencyKey": "remit-7-20261201-001",
    "collectionIds": [55, 58],
    "claimedAmountPaise": 245000,
    "depositMode": "bank_deposit",
    "depositReference": "CDM-99881122",
    "depositTimestamp": "2026-12-01T17:30:00.000Z",
    "proofDocumentId": 88,
    "notes": "Deposited at HDFC Madhapur CDM"
  }
  ```
* **Validation Rules:**
  * `idempotencyKey` required (`8–128` chars `[A-Za-z0-9._:-]`). Replays matching fingerprint with `200`; mismatched payload -> `409` (`idempotency_conflict`).
  * `collectionIds` non-empty array of unique positive integers. Every collection must belong to caller's `agent_id`, have `delivery_method = 'urmed'`, and `status = 'collected_by_rider'`.
  * `allocatedAmountPaise = sum(collection.collectedAmountPaise)`.
  * Under strict whole-batch matching on submit: `claimedAmountPaise` must be a positive integer equal to `allocatedAmountPaise` (physical shortfalls on bank/office receipt are recorded later at Admin verification; excess deposits are blocked per `COD-OD-05` Option B).
  * `depositMode` in `['bank_deposit','upi_transfer','neft_imps','company_cash_office']` (**`COD-OD-07` Approved Option A**):
    * For `bank_deposit` / `upi_transfer` / `neft_imps`: unique `depositReference` (UTR/slip no., >= 4 chars) and uploaded `proofDocumentId` (`purpose = 'cod_deposit_proof'`, owned by caller) are **mandatory**. Duplicate `depositReference` against non-rejected batches returns **`HTTP 409`** (`duplicate_deposit_reference`).
    * For `company_cash_office`: targets cash handover awaiting physical receipt confirmation by an authorized non-rider company employee.
    * `bankAccountCode` derived strictly server-side (`company_cash_office -> '1011'`, bank/UPI/NEFT/IMPS -> `'1012'`; **`1013` Bank Clearing is prohibited** and clients cannot override GL account codes). No GL entry posts on submission (`1120` remains intact until Admin verification).
* **Atomic `db.batch()`:**
  * Insert `cod_remittances (status='submitted')` + $N$ `cod_remittance_allocations (status='active')` + guarded `UPDATE cod_collections SET remitted_paise = collected_amount_paise, status = 'remitted_pending_verification' WHERE id = ? AND status = 'collected_by_rider' AND remitted_paise = 0` + `accounting_audit_log`.
  * Concurrent batching race on the same `collectionId` fails cleanly via `cod_alloc_active_collection_uidx` / `WHERE status = 'collected_by_rider'` -> `HTTP 409`.
* **Responses:** `201 Created` (or `200 OK` on idempotent replay), `400`, `403`, `409`.

---

## 3. Admin COD Custody, Verification & Discrepancy Endpoints (`/api/admin/cod-*`)

All endpoints require `requireAdminProfile(request)`.

### 3.1 `GET /api/admin/cod-custody`
* **Purpose:** Returns platform-wide custody overview from `v_cod_rider_custody_summary`, per-agent custody metrics, GL `1120` reconciliation delta, pending remittances queue (`submitted` / `under_review`), open discrepancies, and SLA overdue alerts.
* **Query Params:** `?agentId=&status=&fromDate=&toDate=&page=1`

### 3.2 `GET /api/admin/cod-remittances/[id]`
* **Purpose:** Loads full deposit batch details: rider identity, allocated orders (`orderNumber`, vendor `businessName`, `collectionDate`, `collectedAmountPaise`), uploaded deposit proof metadata, verification decision (if completed), discrepancies, and linked `platform` GL journal (`1012`/`1120`).

### 3.3 `POST /api/admin/cod-remittances/[id]/verify`
* **Purpose:** Company Finance Admin confirms bank/cash receipt for matched or short deposits, inserts immutable `cod_deposit_verifications`, updates remittance & `cod_collections.status`, creates shortage `cod_discrepancies` if `verifiedAmountPaise < allocatedAmountPaise`, and posts `platform`-scope GL journal atomically. Fails closed (`HTTP 409`) if `verifiedAmountPaise > allocatedAmountPaise` (**`COD-OD-05` Approved Option B**). **Must never modify `orders.payment_status` (`COD-OD-03` Approved Option A) or alter `allocatedAmountPaise`.**
* **Request Body:**
  ```json
  {
    "idempotencyKey": "verify-rem-12-attempt1",
    "verifiedAmountPaise": 240000,
    "verificationDate": "2026-12-01",
    "bankStatementRef": "HDFC-STMT-20261201-771",
    "notes": "Bank credited 2400.00; 50.00 short per CDM slip"
  }
  ```
* **Validation & Guardrails:**
  * **Segregation & Verification Prerequisites (`COD-OD-07` Approved Option A):**
    * `if (remittance.submittedByProfileId === adminProfile.id)` -> **`HTTP 403`** (`cod_self_verification_forbidden`) — mirrored by DB trigger!
    * **Duplicate Verification Guard:** Remittance must be in `'submitted'` or `'under_review'`; finalized remittances reject duplicate verification attempts with **`HTTP 409`** (`cod_remittance_already_finalized`) unless identical idempotency key + fingerprint replays `200`.
    * **Confirmation Evidence:** For bank/UPI/NEFT/IMPS (`1012`), requires `bankStatementRef` confirming independent reconciliation against bank statement or confirmed receipt (plus valid linked `proofDocumentId` and unique `depositReference`). For `company_cash_office` (`1011`), requires authorized Admin confirmation of physical cash receipt. Never uses `1013`.
    * Preserves `proof_document_id`, `verified_by_profile_id`, `verified_at`, and appends immutable `accounting_audit_log`.
  * `verifiedAmountPaise` integer `>= 1` (use `/reject` if zero / completely fraudulent slip).
  * `verificationDate` strict `YYYY-MM-DD`, not in future, `>= remittance.submittedDate`; `platform` `accounting_periods` must be `open` or `soft_closed`.
  * Variance rules:
    * `verifiedAmountPaise === allocatedAmountPaise` -> `decision = 'verified_matched'`.
    * `verifiedAmountPaise < allocatedAmountPaise` -> `decision = 'verified_short'`, `notes` required (>= 5 chars), clears **only** `verifiedAmountPaise` (`Dr 1012/1011, Cr 1120` `party=rider`), retains the shortage balance inside `1120` against that rider, and creates `cod_discrepancies (type='shortage', resolution_status='open_under_investigation', amount_paise = allocated - verified)` (**`COD-OD-04` Approved Option A** — never auto-debits `5320`, never uses `1225`).
    * `verifiedAmountPaise > allocatedAmountPaise` -> **Reject with `HTTP 409` (`cod_excess_verification_blocked`)** per **`COD-OD-05` Approved Option B**. Leave remittance pending reconciliation (`submitted`/`under_review`), do **not** silently alter/reallocate `allocatedAmountPaise`, post **zero** GL entries, do **not** recognize revenue/gain, and write an immutable `accounting_audit_log` record of the rejected excess verification attempt (`before`/`after` amounts + reason). Finance must reject the batch via `/reject` so missing orders are included, or resolve the excess offline prior to verification.
* **Response (`200 OK`):** Returns updated remittance, verification record, any created `codDiscrepancy`, and posted `platform` `journalEntry`.

### 3.4 `POST /api/admin/cod-remittances/[id]/reject`
* **Purpose:** Rejects an invalid/unverifiable `submitted` remittance (e.g., illegible slip, wrong UTR, bank not received) with **zero GL effect**, releasing linked `cod_collections` back to `collected_by_rider`.
* **Request Body:**
  ```json
  {
    "idempotencyKey": "reject-rem-12-attempt1",
    "reason": "UTR CDM-99881122 not found in HDFC statement; slip image cropped"
  }
  ```
* **Validation:** `reason` >= 5 chars; admin `!== submitted_by_profile_id` (recommended even for rejection audit); only valid when remittance `status IN ('submitted', 'under_review')`.

### 3.5 `POST /api/admin/cod-discrepancies/[id]/resolve`
* **Purpose:** Resolves an open shortage `cod_discrepancies` item (rider recovery `Dr 1012/1011 / Cr 1120` or explicit Admin-approved write-off `Dr 5320 / Cr 1120`).
* **Request Body:**
  ```json
  {
    "idempotencyKey": "disc-res-9-step1",
    "resolutionType": "recovered_from_rider",
    "amountPaise": 5000,
    "resolutionDate": "2026-12-02",
    "depositMode": "upi_transfer",
    "referenceNumber": "UPI-44112233",
    "reason": "Rider paid balance ₹50 via company UPI"
  }
  ```
* **Supported `resolutionType` Values (`COD-OD-04` Approved Option A):**
  * `'recovered_from_rider'` -> posts `Dr 1012/1011` (`amountPaise`) / `Cr 1120` (`party_type = 'rider', party_id = agent.id`), reducing rider's `1120` open custody balance.
  * `'approved_shortage_writeoff'` -> requires explicit authorized Admin approval (`approved_by_profile_id !== agent.profileId`), mandatory `reason` (>= 5 chars), `resolved_at` timestamp, and `accounting_audit_log` before posting `Dr 5320 / Cr 1120` (`party_type = 'rider'`). Neither path creates or uses `1225`, and excess discrepancy resolution is disabled under `COD-OD-05` Option B.
* **Validation & RBAC:** Active `admin` whose `profile.id !== agent.profileId`; `platform` period open for `resolutionDate`; non-empty `reason` (>= 5 chars); atomic `db.batch()` updates `cod_discrepancies` (`resolved_paise`, `resolution_status`), updates affected `cod_collections` if fully cleared, posts `platform` GL JE, and logs `accounting_audit_log`.

---

## 4. Vendor Read-Only Visibility (Optional Non-Privileged Extension)

* Vendors must **NOT** access `/api/admin/cod-*` or `/api/delivery/cod-*` (`HTTP 403`).
* Existing `GET /api/vendor/orders` / `GET /api/vendor/orders/[id]` may display only the vendor's own order's settlement status (`codCollected: boolean`, `vendorJournalEntryId`, `interEntityClearingStatus: 'pending_vendor_settlement' | 'direct_cash_1011'`) without exposing rider identity, bank UTRs, or multi-vendor deposit batches.

### 4.1 Post-Delivery COD Return `2120` Refund Payout (`POST /api/vendor/sales-returns/[id]/payout` — `COD-OD-08` Approved Option A)
* **Purpose:** Provides a dedicated, audited **non-rider** settlement path for `Cr 2120 Customer Refunds Payable` created by `sales_returns` on delivered COD online orders (matching `recordOfflineRefundPayout` semantics without using Razorpay `processProviderRefund` or touching `1120`/`cod_*`).
* **Authorization:** Requires authorized non-rider operator (`requireVendorPermission(request, "sale.write")` for vendor-paid refund; delivery role / riders blocked **`HTTP 403`**).
* **Request Body:** `{ idempotencyKey, amountPaise, paymentMode ('cash'|'upi'|'card'|'bank_transfer'), referenceNumber, payoutDate, proofDocumentId?, notes }`.
* **Rules:**
  * Verifies `sales_returns` belongs to caller's `vendor_id` (`source_type = 'online'`, `payment_method = 'cod'`) and `amountPaise <= remainingUnpaid2120Paise`.
  * Requires non-empty `referenceNumber` (>= 3 chars) for non-cash payouts and optional `proofDocumentId`.
  * Posts `Dr 2120` Customer Refunds Payable / `Cr 1011` (`cash`) or `1013`/`1012` (`upi`/`card`/`bank_transfer`) atomically with `refund_payouts` and `accounting_audit_log` (capturing actor, timestamp, reference, proof).
  * **Strictly Forbidden:** Never queries, debits, credits, or updates `1120`, `cod_collections`, or `cod_remittances`. Stage 2C.2E handles inter-entity `2200` settlement reconciliation separately.
