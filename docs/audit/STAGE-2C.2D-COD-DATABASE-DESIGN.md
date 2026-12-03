# Stage 2C.2D — COD Custody & Remittance Database Design

**Target Migration:** `drizzle/0056_stage2c2d_cod_custody_remittance.sql` *(latest existing migration is `0055_stage2c2c_accounting_remediation.sql`)*
**Schema Mirror:** `db/schema.ts` (Drizzle SQLite definitions synchronized with `0056`)
**ID Allocator Registration:** `lib/sequence.ts` (`SEQUENCE_TABLES`) + `entity_sequences` seed rows.

---

## 1. Design Principles & Non-Duplication Invariant

1. **Canonical GL as Financial Source of Truth:** Account `1120` (*COD Cash-in-Transit*) in `journal_entry_lines` (scoped `platform`, `party_type = 'rider'`, `party_id = delivery_agents.id`) is the authoritative financial ledger for rider cash custody. **Do not create a separate mutable balance ledger table that duplicates GL debits/credits.**
2. **Normalized Operational & Audit Subledger (`cod_*`):** Operational tables store only physical workflow facts (cash collected at doorstep, bank deposit batch metadata, slip/UTR references, per-order allocation, admin verification decision, discrepancy investigation/resolution) and **foreign keys to `journal_entries.id`** (`vendor_journal_entry_id`, `platform_journal_entry_id`, `resolution_journal_entry_id`).
3. **Database-Enforced Integrity:** Every financial invariant—single collection per order, no over-allocation across batches, no over-verification without discrepancy routing, **non-self-verification (`verified_by_profile_id <> submitted_by_profile_id`)**, and immutability of posted rows—is enforced by SQLite `CHECK` constraints, `UNIQUE` indexes, and `BEFORE INSERT/UPDATE/DELETE` triggers, not just application code.
4. **D1 Batch Atomicity Ready:** Parent keys for `cod_collections`, `cod_remittances`, `cod_deposit_verifications`, and `cod_discrepancies` are pre-allocated via `allocateEntityId` (`entity_sequences`) so subledger rows, `orders` status updates, two-phase GL postings, and `accounting_audit_log` commit inside a single atomic `db.batch()`.

---

## 2. Entity Relationship Summary

```text
orders (1) ────────── (0..1) cod_collections ────── (0..N) cod_remittance_allocations (N..1) cod_remittances
   │                              │                                                               │
   │                              │ (1..0..N)                                                     │ (1..0..N)
   ▼                              ▼                                                               ▼
delivery_assignments ────► cod_discrepancies                                          cod_deposit_verifications
(agent_id -> delivery_agents.id)                                                      (verified_by <> submitted_by)
```

* Derived Read Model View: `v_cod_rider_custody_summary` aggregates open collections, pending verification batches, open discrepancies, and compares directly against `1120` GL net balance per `delivery_agents.id`.

---

## 3. Sequence Registrations (`entity_sequences`)

Add the following sequence rows in `0056` and `lib/sequence.ts` (`SEQUENCE_TABLES`):
* `cod_collections` (receipt format: `CODC-YYYYMMDD-<id>`)
* `cod_remittances` (batch format: `CODR-YYYYMMDD-<id>`)
* `cod_deposit_verifications`
* `cod_discrepancies` (discrepancy format: `CODD-YYYYMMDD-<id>`)

*(Existing `journal_entries` sequence continues generating `JE-YYYYMMDD-<id>`.)*

---

## 4. Table Definitions & Constraints

### 4.1 `cod_collections` — Per-Order Cash Collection Record
Records the physical collection event at COD delivery completion. One row per delivered COD order.

| Column | SQLite Type & Constraints | Description / Invariant |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY` | Pre-allocated via `entity_sequences` (`cod_collections`) |
| `collection_number` | `TEXT NOT NULL UNIQUE` | Format `CODC-YYYYMMDD-<id>` |
| `order_id` | `INTEGER NOT NULL UNIQUE REFERENCES orders(id)` | Guarantees **at most one** COD collection per order |
| `vendor_id` | `INTEGER NOT NULL REFERENCES vendors(id)` | Dispensing pharmacy (`orders.vendor_id`) |
| `delivery_method` | `TEXT NOT NULL CHECK (delivery_method IN ('urmed','pharmacy','pickup'))` | Must match `orders.delivery_method` |
| `assignment_id` | `INTEGER REFERENCES delivery_assignments(id)` | Required when `delivery_method = 'urmed'` |
| `agent_id` | `INTEGER REFERENCES delivery_agents(id)` | Required when `delivery_method = 'urmed'`; `NULL` for `'pharmacy'`/`'pickup'` (`COD-OD-01` Approved Option A) |
| `collected_by_profile_id` | `INTEGER NOT NULL REFERENCES account_profiles(id)` | Rider, vendor operator, or admin who completed delivery |
| `accounting_mode` | `TEXT NOT NULL CHECK (accounting_mode IN ('legacy','gl'))` | Records mode active at delivery for audit clarity |
| `collection_date` | `TEXT NOT NULL` | Strict ISO `YYYY-MM-DD` (IST business date matching JE `entry_date`) |
| `expected_amount_paise` | `INTEGER NOT NULL CHECK (expected_amount_paise >= 0)` | Snapshot of locked `orders.total_paise` |
| `collected_amount_paise` | `INTEGER NOT NULL CHECK (collected_amount_paise > 0 AND collected_amount_paise = expected_amount_paise)` | **DB invariant (`COD-OD-02` Approved Option A):** must strictly equal `expected_amount_paise` (prohibits underpayment & overpayment) |
| `collection_shortage_paise` | `INTEGER NOT NULL DEFAULT 0 CHECK (collection_shortage_paise = 0)` | Always `0`; partial doorstep collection is prohibited (`COD-OD-02` Option A) |
| `remitted_paise` | `INTEGER NOT NULL DEFAULT 0 CHECK (remitted_paise >= 0)` | Cash allocated in active (`submitted`/`under_review`/`verified_*`) remittances |
| `verified_paise` | `INTEGER NOT NULL DEFAULT 0 CHECK (verified_paise >= 0)` | Cash confirmed deposited by company verification |
| `shortage_resolved_paise` | `INTEGER NOT NULL DEFAULT 0 CHECK (shortage_resolved_paise >= 0)` | Discrepancy shortfall settled (recovered or written off) |
| `status` | `TEXT NOT NULL CHECK (status IN ('collected_by_rider','remitted_pending_verification','partially_remitted','verified_settled','settled_with_shortage','vendor_self_collected','cancelled_reversed'))` | State machine enforced by triggers (`'vendor_self_collected'` terminal for `'pharmacy'`/`'pickup'` per `COD-OD-01` Option A) |
| `proof_document_id` | `INTEGER REFERENCES stored_documents(id)` | Optional doorstep delivery proof |
| `vendor_journal_entry_id` | `INTEGER REFERENCES journal_entries(id)` | Vendor JE (`Dr 2200 / Cr 4110, 2310-2330, 4310 + 5011/1310` for `'urmed'` per `COD-OD-06` Option A; or `Dr 1011` cash for `'pharmacy'`/`'pickup'` per `COD-OD-01` Option A) |
| `platform_journal_entry_id` | `INTEGER REFERENCES journal_entries(id)` | Platform custody `Dr 1120 [party=rider] / Cr 2200` for same gross COD total (strictly `NOT NULL` when `gl` + `urmed`; strictly `NULL` when `pharmacy`/`pickup`) |
| `idempotency_key` | `TEXT NOT NULL UNIQUE` | `cod:collect:<order_id>` |
| `collected_at` | `TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP` | Immutable UTC timestamp |
| `created_at` | `TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP` | Audit timestamp |
| `updated_at` | `TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP` | Last status transition |

**Key Constraints & Indexes:**
* `CHECK ((delivery_method = 'urmed' AND agent_id IS NOT NULL AND assignment_id IS NOT NULL AND status <> 'vendor_self_collected') OR (delivery_method IN ('pharmacy','pickup') AND agent_id IS NULL AND platform_journal_entry_id IS NULL AND status = 'vendor_self_collected'))`
* `CHECK (remitted_paise + shortage_resolved_paise <= collected_amount_paise)`
* `CHECK (verified_paise + shortage_resolved_paise <= collected_amount_paise)`
* Indexes: `(agent_id, status, collection_date)`, `(vendor_id, status, collection_date)`, `(status, collected_at)`.

---

### 4.2 `cod_remittances` — Rider Cash Deposit / Remittance Batch
Represents a physical bank/CDM/UPI/office cash deposit submitted by a delivery agent covering 1 or more `cod_collections`.

| Column | SQLite Type & Constraints | Description / Invariant |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY` | Pre-allocated via `entity_sequences` (`cod_remittances`) |
| `remittance_number` | `TEXT NOT NULL UNIQUE` | Format `CODR-YYYYMMDD-<id>` |
| `agent_id` | `INTEGER NOT NULL REFERENCES delivery_agents(id)` | Owning rider; all allocations must belong to same `agent_id` |
| `submitted_by_profile_id` | `INTEGER NOT NULL REFERENCES account_profiles(id)` | Must equal `delivery_agents.profile_id` (or admin submitting on behalf — still enforces non-self-verification) |
| `submitted_date` | `TEXT NOT NULL` | Strict ISO `YYYY-MM-DD` (IST) |
| `deposit_mode` | `TEXT NOT NULL CHECK (deposit_mode IN ('bank_deposit','upi_transfer','neft_imps','company_cash_office'))` | Channel used to remit cash |
| `bank_account_code` | `TEXT NOT NULL CHECK (bank_account_code IN ('1011','1012'))` | Derived GL debit account (`1012` for bank/UPI/NEFT/IMPS, `1011` for `company_cash_office`; **`1013` Bank Clearing prohibited** per `COD-OD-07` Approved Option A) |
| `deposit_reference` | `TEXT NOT NULL DEFAULT ''` | Unique UTR / bank slip number (required for non-cash-office); office receipt ref for cash office |
| `deposit_timestamp` | `TEXT` | Rider-entered bank/UPI slip timestamp |
| `proof_document_id` | `INTEGER REFERENCES stored_documents(id)` | Uploaded deposit slip / UPI screenshot (`purpose = 'cod_deposit_proof'`; mandatory for bank/UPI/NEFT/IMPS; upload never posts GL) |
| `allocated_amount_paise` | `INTEGER NOT NULL CHECK (allocated_amount_paise > 0)` | Exact sum of linked `cod_remittance_allocations.allocated_paise` |
| `claimed_amount_paise` | `INTEGER NOT NULL CHECK (claimed_amount_paise > 0)` | Cash rider states they deposited (normally equals `allocated_amount_paise`) |
| `verified_amount_paise` | `INTEGER NOT NULL DEFAULT 0 CHECK (verified_amount_paise >= 0 AND verified_amount_paise <= allocated_amount_paise)` | Actual cash confirmed received (`verified <= allocated` enforced per `COD-OD-05` Approved Option B) |
| `variance_paise` | `INTEGER NOT NULL DEFAULT 0 CHECK (variance_paise <= 0)` | `verified_amount_paise - allocated_amount_paise` (`0` matched or negative shortage; positive excess rejected per `COD-OD-05` Option B) |
| `status` | `TEXT NOT NULL CHECK (status IN ('submitted','under_review','verified_matched','verified_short','rejected'))` | Lifecycle state (excess verification blocked in Stage 2C.2D per `COD-OD-05` Option B) |
| `rejection_reason` | `TEXT NOT NULL DEFAULT ''` | Required (>= 5 chars) when `status = 'rejected'` |
| `verification_journal_entry_id` | `INTEGER REFERENCES journal_entries(id)` | Posted platform deposit JE (`Dr 1012/1011 / Cr 1120 ...`) |
| `idempotency_key` | `TEXT NOT NULL` | Scoped unique with `(agent_id, idempotency_key)` |
| `request_fingerprint` | `TEXT NOT NULL` | SHA-256 canonical payload hash for safe idempotent replay |
| `submitted_at` | `TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP` | Immutable submission timestamp |
| `verified_at` | `TEXT` | Set once on verification/rejection |
| `updated_at` | `TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP` | Last update |

**Key Indexes & Uniqueness:**
* `CHECK ((deposit_mode = 'company_cash_office' AND bank_account_code = '1011') OR (deposit_mode IN ('bank_deposit','upi_transfer','neft_imps') AND bank_account_code = '1012' AND proof_document_id IS NOT NULL AND LENGTH(TRIM(deposit_reference)) >= 4))` (**`COD-OD-07` Approved Option A**; forbids `1013` and enforces slip proof + reference for bank/UPI/NEFT/IMPS)
* `UNIQUE(agent_id, idempotency_key)`
* **Partial Unique Deposit Reference Guard:** `CREATE UNIQUE INDEX cod_remittances_bank_ref_uidx ON cod_remittances(deposit_mode, UPPER(TRIM(deposit_reference))) WHERE deposit_mode <> 'company_cash_office' AND TRIM(deposit_reference) <> '' AND status <> 'rejected'` — **prevents two riders or duplicate batches from reusing the same UTR/bank CDM transaction ID** while allowing resubmission if an earlier draft/submission was rejected!
* Indexes: `(status, submitted_date)`, `(agent_id, status, submitted_at)`.

---

### 4.3 `cod_remittance_allocations` — Batch-to-Collection Bridge
Normalized mapping enabling N `cod_collections` in 1 `cod_remittances` batch, with full concurrency/over-allocation protection.

| Column | SQLite Type & Constraints | Description / Invariant |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Row ID |
| `remittance_id` | `INTEGER NOT NULL REFERENCES cod_remittances(id)` | Batch reference |
| `collection_id` | `INTEGER NOT NULL REFERENCES cod_collections(id)` | Order COD collection reference |
| `agent_id` | `INTEGER NOT NULL REFERENCES delivery_agents(id)` | Denormalized check column ensuring same `agent_id` as parent collection & remittance |
| `allocated_paise` | `INTEGER NOT NULL CHECK (allocated_paise > 0)` | Amount allocated (equals `collection.collected_amount_paise` under `COD-OD-09`) |
| `verified_paise` | `INTEGER NOT NULL DEFAULT 0 CHECK (verified_paise >= 0)` | Portion cleared upon batch verification |
| `status` | `TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','verified','released_rejected'))` | Updated atomically on batch verification or rejection |
| `created_at` | `TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP` | Audit timestamp |

**Key Constraints & Indexes:**
* `UNIQUE(remittance_id, collection_id)`
* **Prevent Dual Active Submissions of Same Order:** `CREATE UNIQUE INDEX cod_alloc_active_collection_uidx ON cod_remittance_allocations(collection_id) WHERE status = 'active'` *(when whole-order allocation is used; guarantees concurrently submitted batches for the same COD order cannot both succeed — the loser fails atomically on unique index / trigger!)*

---

### 4.4 `cod_deposit_verifications` — Immutable Admin Verification Decision Record
Separates verification actors and treasury bank confirmation evidence from submission.

| Column | SQLite Type & Constraints | Description / Invariant |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY` | Pre-allocated via `entity_sequences` |
| `remittance_id` | `INTEGER NOT NULL UNIQUE REFERENCES cod_remittances(id)` | One finalized verification/rejection decision per remittance |
| `decision` | `TEXT NOT NULL CHECK (decision IN ('verified_matched','verified_short','rejected'))` | Admin outcome (`verified_excess` disallowed under `COD-OD-05` Approved Option B) |
| `verified_by_profile_id` | `INTEGER NOT NULL REFERENCES account_profiles(id)` | Active `admin` profile executing verification |
| `submitted_by_profile_id` | `INTEGER NOT NULL REFERENCES account_profiles(id)` | Snapshot for self-verification DB check: `CHECK (verified_by_profile_id <> submitted_by_profile_id)` |
| `expected_paise` | `INTEGER NOT NULL CHECK (expected_paise > 0)` | Snapshot of `cod_remittances.allocated_amount_paise` |
| `verified_paise` | `INTEGER NOT NULL CHECK (verified_paise >= 0 AND verified_paise <= expected_paise)` | Confirmed bank/office receipt amount (`0` if rejected; excess prohibited by `COD-OD-05` Option B) |
| `variance_paise` | `INTEGER NOT NULL CHECK (variance_paise <= 0)` | `verified_paise - expected_paise` (`0` on rejection/`verified_matched`, negative on `verified_short`) |
| `bank_statement_ref` | `TEXT NOT NULL DEFAULT ''` | Verified bank/ledger reference |
| `verification_date` | `TEXT NOT NULL` | Strict ISO `YYYY-MM-DD` (IST GL posting date) |
| `notes` | `TEXT NOT NULL DEFAULT ''` | Mandatory when `decision <> 'verified_matched'` |
| `platform_journal_entry_id` | `INTEGER REFERENCES journal_entries(id)` | Posted platform JE ID (NULL if `rejected`) |
| `idempotency_key` | `TEXT NOT NULL UNIQUE` | `cod:verify:<remittance_id>` |
| `verified_at` | `TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP` | Immutable decision timestamp |

---

### 4.5 `cod_discrepancies` — Shortage Variance Investigation & Resolution
Tracks deposit shortage variances (`verified < allocated`) with full investigation, rider recovery, and authorized `5320` write-off lineage. *(Excess remittances are blocked from verification at gate per `COD-OD-05` Option B.)*

| Column | SQLite Type & Constraints | Description / Invariant |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY` | Pre-allocated via `entity_sequences` |
| `discrepancy_number` | `TEXT NOT NULL UNIQUE` | Format `CODD-YYYYMMDD-<id>` |
| `agent_id` | `INTEGER NOT NULL REFERENCES delivery_agents(id)` | Responsible rider |
| `remittance_id` | `INTEGER REFERENCES cod_remittances(id)` | Triggering deposit batch (for verification variances) |
| `collection_id` | `INTEGER REFERENCES cod_collections(id)` | Triggering collection (if order-specific) |
| `discrepancy_type` | `TEXT NOT NULL CHECK (discrepancy_type = 'shortage')` | Shortage (`verified < allocated`) |
| `amount_paise` | `INTEGER NOT NULL CHECK (amount_paise > 0)` | Absolute shortage amount |
| `resolved_paise` | `INTEGER NOT NULL DEFAULT 0 CHECK (resolved_paise >= 0 AND resolved_paise <= amount_paise)` | Cumulative resolved amount |
| `resolution_status` | `TEXT NOT NULL CHECK (resolution_status IN ('open_under_investigation','partially_resolved','recovered_from_rider','approved_shortage_writeoff'))` | Explicit closure classification (`COD-OD-04` Option A) |
| `recovery_reference` | `TEXT NOT NULL DEFAULT ''` | Receipt / UTR when rider pays back shortage |
| `approval_reason` | `TEXT NOT NULL DEFAULT ''` | Mandatory explanation (>= 5 chars) when closing approved `5320` write-off (`COD-OD-04` Option A) |
| `created_by_profile_id` | `INTEGER NOT NULL REFERENCES account_profiles(id)` | Admin creating variance |
| `approved_by_profile_id` | `INTEGER REFERENCES account_profiles(id)` | Authorized non-rider Admin approving closure/write-off (required when `resolved_paise > 0` / `approved_shortage_writeoff`) |
| `initial_journal_entry_id` | `INTEGER REFERENCES journal_entries(id)` | Platform verification JE (`Dr 1012/1011, Cr 1120` for verified portion only; no `1225` / no auto-`5320` under `COD-OD-04` Option A) |
| `resolution_journal_entry_id` | `INTEGER REFERENCES journal_entries(id)` | JE posted when shortage recovered (`Dr 1012/1011, Cr 1120`) or approved written off (`Dr 5320, Cr 1120`) |
| `idempotency_key` | `TEXT NOT NULL UNIQUE` | `cod:disc:<source>:<id>` |
| `created_at` | `TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP` | Creation timestamp |
| `resolved_at` | `TEXT` | Timestamp when `resolved_paise = amount_paise` |

---

## 5. SQLite Triggers & Concurrency Controls (`0056`)

1. **Pre-Insert Collection Validation (`cod_collections_insert_guard`):**
   * Verify `order.payment_method = 'cod'`, `order.delivery_status = 'delivered'`, `order.payment_status IN ('paid','partially_refunded')` (flipped atomically to `'paid'` at doorstep collection per **`COD-OD-03` Approved Option A**; never introduces `'cod_collected'`), `order.order_status <> 'cancelled'`, and `order.vendor_id = NEW.vendor_id`, `order.delivery_method = NEW.delivery_method`.
   * Enforce `NEW.expected_amount_paise = order.total_paise AND NEW.collected_amount_paise = order.total_paise AND NEW.collection_shortage_paise = 0` (`RAISE(ABORT, 'cod_amount_mismatch')`) per **`COD-OD-02` Approved Option A**.
   * If `delivery_method = 'urmed'`, verify `delivery_assignments` row `NEW.assignment_id` matches `(order_id = NEW.order_id, agent_id = NEW.agent_id, status = 'delivered')`.
   * **Payment Status Decoupling Invariant (`COD-OD-03` Option A):** `cod_remittances`, `cod_deposit_verifications`, and `cod_discrepancies` transitions operate exclusively on `cod_*` tables and platform GL entries—they **must never update `orders.payment_status`**.
2. **Collection Immutability Guard (`cod_collections_update_guard` & `cod_collections_delete_guard`):**
   * `BEFORE DELETE`: unconditionally `RAISE(ABORT, 'cod_collection_immutable')`.
   * `BEFORE UPDATE`: block modifications to `order_id`, `vendor_id`, `delivery_method`, `agent_id`, `expected_amount_paise`, `collected_amount_paise`, `collection_date`, `accounting_mode`, or historical `vendor_journal_entry_id`/`platform_journal_entry_id` once set (`IS NOT NULL`). Block state transitions out of terminal states (`verified_settled`, `settled_with_shortage`, `vendor_self_collected`, `cancelled_reversed`).
3. **Remittance Allocation Integrity (`cod_remittance_allocations_insert_guard`):**
   * Verify parent `cod_collections` belongs to the **same `agent_id`** (`collection.agent_id = NEW.agent_id`) and same `agent_id` as `cod_remittances`.
   * Verify `collection.delivery_method = 'urmed'`.
   * Verify `(SELECT COALESCE(SUM(a.allocated_paise), 0) FROM cod_remittance_allocations a WHERE a.collection_id = NEW.collection_id AND a.status IN ('active','verified')) + NEW.allocated_paise <= collection.collected_amount_paise` — prevents concurrent double-remittance even if app preflight was stale (`RAISE(ABORT, 'cod_over_allocation')`).
   * Verify `cod_remittances.status = 'submitted'` (cannot inject allocations into already-verified/rejected batches!).
4. **Remittance State Transition & Self-Verification Guard (`cod_remittances_update_guard`, `cod_deposit_verifications_insert_guard`):**
   * `BEFORE DELETE` on `cod_remittances`, `cod_remittance_allocations`, `cod_deposit_verifications`, `cod_discrepancies`: unconditionally `RAISE(ABORT, 'cod_audit_record_immutable')`.
   * `cod_deposit_verifications_insert_guard`:
     * Require `NEW.verified_by_profile_id <> remittance.submitted_by_profile_id` (`RAISE(ABORT, 'cod_self_verification_forbidden')`).
     * Require `verified_by` profile has `role = 'admin' AND status = 'active'` (`RAISE(ABORT, 'cod_admin_required')`).
     * Require parent remittance is in `'submitted'` or `'under_review'` (`RAISE(ABORT, 'cod_remittance_already_finalized')`).
     * Verify `NEW.expected_paise = remittance.allocated_amount_paise` and `NEW.verified_paise <= NEW.expected_paise` (`RAISE(ABORT, 'cod_excess_verification_blocked')` per **`COD-OD-05` Approved Option B**).
   * `cod_remittances_update_guard`: Forbid mutating `allocated_amount_paise` or `claimed_amount_paise` after submission; once `status IN ('verified_matched','verified_short','rejected')`, forbid any subsequent state change (`RAISE(ABORT, 'cod_remittance_finalized')`).
5. **Discrepancy Resolution Guard (`cod_discrepancies_update_guard`):**
   * `resolved_paise` is strictly non-decreasing and cannot exceed `amount_paise` (`RAISE(ABORT, 'cod_discrepancy_over_resolved')`).
   * `approved_by_profile_id` must be an active `'admin'` and cannot match the rider's `delivery_agents.profile_id`.
6. **Orders & Returns Isolation Guard (`COD-OD-08` Approved Option A):**
   * `BEFORE INSERT` / `BEFORE UPDATE` on `cod_collections`, `cod_remittances`, and `cod_remittance_allocations` never reference or net against `sales_returns` or `refund_payouts`; existing `cod_collections_update_guard` rejects any downward adjustment to `collected_amount_paise` after a customer sales return (`cod_collection_immutable`).
   * **Separate `2120` COD Refund Payout Lineage:** Extend `refund_payouts` (existing `entity_sequences` key `refund_payouts`) or introduce non-rider refund payout support for `sales_returns.source_type = 'online'` COD orders storing `sales_return_id`, `amount_paise`, `payment_mode` (`'cash' | 'upi' | 'card' | 'bank_transfer'`), `reference_number`, `proof_document_id`, `paid_by_profile_id` (trigger/check forbidding `'delivery'` role / rider payout!), `payout_date`, `journal_entry_id` (`Dr 2120 / Cr 1011|1012|1013`), `idempotency_key`, and immutable `accounting_audit_log`.
7. **Orders GL Guard Update (`0056` companion note):** Keep `0051`/`0052` `journal_entry_lines_insert_guard` unchanged (`1120` still mandates `party_type = 'rider'` and `party_id > 0`).

---

## 6. Derived Reconciliation View (`v_cod_rider_custody_summary`)

Read-only SQL view correlating operational custody with GL Account `1120`:

```sql
CREATE VIEW v_cod_rider_custody_summary AS
SELECT
  da.id AS agent_id,
  ap.name AS agent_name,
  COALESCE(SUM(CASE WHEN c.delivery_method = 'urmed' THEN c.collected_amount_paise ELSE 0 END), 0) AS total_collected_paise,
  COALESCE(SUM(CASE WHEN c.status = 'collected_by_rider' THEN c.collected_amount_paise - c.remitted_paise - c.shortage_resolved_paise ELSE 0 END), 0) AS unremitted_cash_paise,
  COALESCE(SUM(CASE WHEN c.status IN ('remitted_pending_verification','partially_remitted') THEN c.remitted_paise - c.verified_paise ELSE 0 END), 0) AS pending_verification_paise,
  COALESCE((
    SELECT COALESCE(SUM(CASE WHEN d.discrepancy_type = 'shortage' THEN d.amount_paise - d.resolved_paise ELSE 0 END), 0)
    FROM cod_discrepancies d
    WHERE d.agent_id = da.id
  ), 0) AS open_shortage_paise,
  COALESCE((
    SELECT COALESCE(SUM(jel.debit_paise - jel.credit_paise), 0)
    FROM journal_entry_lines jel
    JOIN journal_entries je ON je.id = jel.journal_entry_id
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code = '1120'
      AND je.entity_scope = 'platform'
      AND je.status = 'posted'
      AND jel.party_type = 'rider'
      AND jel.party_id = da.id
  ), 0) AS gl_1120_custody_balance_paise
FROM delivery_agents da
JOIN account_profiles ap ON ap.id = da.profile_id
LEFT JOIN cod_collections c ON c.agent_id = da.id AND c.accounting_mode = 'gl'
GROUP BY da.id, ap.name;
```

**Mathematical Reconciliation Invariants (`COD-OD-04` & `COD-OD-06` Approved Options A — Checked by Tests & Admin Audit):**
1. **Rider Custody Identity (`1120`):** With shortages retained in `1120` until explicitly recovered or approved for `5320` write-off (and no `1225` account), for every rider in GL mode:
   $$\text{gl\_1120\_custody\_balance\_paise} \equiv \text{unremitted\_cash\_paise} + \text{pending\_verification\_paise} + \text{open\_shortage\_paise}$$
2. **Gross Inter-Entity Clearing Equality (`2200`, `COD-OD-06` Option A):** For every `'urmed'` GL-mode `cod_collections` row (`vendor_journal_entry_id`, `platform_journal_entry_id`), the vendor JE `2200` Debit (`total_debit` on `2200`) must equal the platform JE `2200` Credit (`total_credit` on `2200`) and equal `expected_amount_paise` (and both JEs must commit in the same atomic `db.batch()` with active `open`/`soft_closed` vendor and platform periods).
*(Any mismatch signals an integrity defect and alerts immediately in reconciliation checks.)*
