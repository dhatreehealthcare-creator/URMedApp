# URMedApp — Stage 2C General Ledger Database Architecture & Constraints

> **Date:** 2026-11-27
> **Stage:** 2C — General Ledger Architecture & Accounting Design Audit (**Design Only — No Migrations or DB Edits Created**)
> **Compatibility Targets:** Cloudflare D1 (SQLite 3.x) immediately; PostgreSQL (`TF-002`) cleanly on future migration without domain logic rewrites.

---

## 1. Design Evaluation: Core & Companion GL Tables

### Core Required Tables
1. **`chart_of_accounts`** — Master catalog of all accounts (`1000–5999`), account types, normal sides, entity scope, control flags, and GST nature.
2. **`accounting_periods`** — Fiscal months/quarters/years per accounting scope (`vendor_id` or `platform`) with `open | soft_closed | closed` lifecycle and closing journal reference.
3. **`journal_entries`** — Immutable header representing one balanced double-entry accounting event (`draft -> posted -> reversed`), with strict IST `entry_date`, period FK, idempotency key, and self-referencing reversal chain.
4. **`journal_entry_lines`** — Atomic debit/credit leg rows belonging to one `journal_entries.id`, storing party subledger dimensions (`party_type`, `party_id`), GST component metadata (`cgst | sgst | igst | none`), and strict single-sided non-negative integer paise amounts.
5. **`journal_entry_sources`** — Normalized junction/traceability table linking each journal entry to one or more operational documents/subledger rows (e.g., an online order settlement linking both `orders` and `tax_invoices`, or a Razorpay payout batch linking N `orders` + M `payment_refunds`) while preventing duplicate financial posting of the same `(source_table, source_id, posting_event)`.
6. **`accounting_audit_log`** — Immutable append-only accounting event log specifically recording CoA modifications, period status transitions (`open -> soft_closed -> closed -> reopened`), manual journal approvals/reversals, and opening balance cutover locks (complementing operational `audit_events` with accounting-specific before/after states).

### Required Companion Entities (Evaluated)
- **`opening_balances` (Required):** Stage 2A/2B confirmed zero opening equity/asset/liability onboarding mechanism (`A-BAL-01`). Opening balances **must** be tracked explicitly and posted via one verified `journal_entries` document (`entry_type = 'opening_balance'`) so Balance Sheet assets equal liabilities + equity on Day 1.
- **`gst_tax_ledger` (Recommended Structured Tax Subledger):** While `journal_entry_lines` tracks GL balances (`151x`, `231x`), GSTR-1 / GSTR-2B / GSTR-3B reconciliation requires invoice-level GST attributes (`supplier_gstin`, `place_of_supply_state_code`, `hsn_code`, `tax_rate_percent`, `taxable_paise`, `cgst_paise`, `sgst_paise`, `igst_paise`, `itc_eligibility_status`: `eligible | provisional | blocked_17_5 | reversed_rule_42 | reversed_17_5_h`). Keeping tax filing metadata in `gst_tax_ledger` linked to `journal_entry_lines` avoids bloating every non-tax journal row with nullable GST columns.
- **`razorpay_settlements` & `cod_remittances` & `refund_payouts` (Required Operational Clearing Tables before Cash Flow / Clearing Balances Reconcile):**
  - `razorpay_settlements`: Tracks Razorpay payout UTR, gross captured, gross refunded, MDR fee, GST on MDR fee, net bank credit, and `journal_entry_id`.
  - `cod_remittances`: Tracks rider COD cash collected per `orders.id`, physical deposit batch to store cash (`1011`) or bank (`1012`), shortage/variance, and `journal_entry_id` (`SA-002` / `D-15`).
  - `refund_payouts`: Tracks physical counter cash (`1011`) or UPI/bank (`1013`) refund disbursement settling offline `CUSTOMER_REFUNDS` (`2120`).
- **Legacy `ledger_entries` Deprecation Plan:** Retain `ledger_entries` read-only during cutover behind an immutability trigger (`no_insert` post-cutover, or dual-write view compatibility for `/api/vendor/suppliers`) until all callers read from `journal_entry_lines`.

---

## 2. Proposed SQLite / D1 & PostgreSQL-Portable Schema Design

*(Note: No migration file is generated in Stage 2C. All columns remain integer minor units `paise` -> PostgreSQL `BIGINT`; timestamps remain UTC `CURRENT_TIMESTAMP` -> PostgreSQL `TIMESTAMPTZ`; accounting dates remain ISO `YYYY-MM-DD` IST -> PostgreSQL `DATE`.)*

### 2.1 `chart_of_accounts`
```sql
CREATE TABLE chart_of_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  parent_id INTEGER REFERENCES chart_of_accounts(id),
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  sub_type TEXT NOT NULL,
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
  entity_scope TEXT NOT NULL CHECK (entity_scope IN ('vendor', 'platform', 'both')),
  is_group INTEGER NOT NULL DEFAULT 0 CHECK (is_group IN (0, 1)),
  control_subledger TEXT NOT NULL DEFAULT '' CHECK (control_subledger IN ('', 'customer_ar', 'supplier_ap', 'inventory', 'razorpay', 'cod_rider', 'gst_output', 'gst_input')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  system_locked INTEGER NOT NULL DEFAULT 1 CHECK (system_locked IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX chart_of_accounts_code_uidx ON chart_of_accounts (code);
CREATE INDEX chart_of_accounts_type_idx ON chart_of_accounts (account_type, sub_type, active);
```

### 2.2 `accounting_periods`
```sql
CREATE TABLE accounting_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor_id INTEGER REFERENCES vendors(id), -- NULL = platform entity scope
  scope_key TEXT GENERATED ALWAYS AS (COALESCE(CAST(vendor_id AS TEXT), 'platform')) VIRTUAL, -- or stored normalized column in SQLite/PG
  fiscal_year TEXT NOT NULL,               -- e.g. 'FY2026-27'
  period_code TEXT NOT NULL,               -- e.g. '2026-11'
  start_date TEXT NOT NULL,                -- IST YYYY-MM-DD
  end_date TEXT NOT NULL,                  -- IST YYYY-MM-DD
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'soft_closed', 'closed')),
  closed_at TEXT,
  closed_by_profile_id INTEGER REFERENCES account_profiles(id),
  closing_journal_entry_id INTEGER,        -- FK set when period close JE posts
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CHECK (end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CHECK (start_date <= end_date)
);
-- Note on SQLite nullable vendor_id uniqueness: store explicit entity_scope ('vendor'|'platform') + scope_vendor_id (0 for platform) OR partial unique indexes:
CREATE UNIQUE INDEX accounting_periods_vendor_code_uidx
  ON accounting_periods (vendor_id, period_code) WHERE vendor_id IS NOT NULL;
CREATE UNIQUE INDEX accounting_periods_platform_code_uidx
  ON accounting_periods (period_code) WHERE vendor_id IS NULL;
CREATE INDEX accounting_periods_date_idx ON accounting_periods (vendor_id, start_date, end_date, status);
```

*(Note on `vendor_id NULL` uniqueness in SQLite & PostgreSQL: SQL `UNIQUE(vendor_id, period_code)` treats distinct `NULL`s as unequal, so either store explicit `entity_scope ('vendor'|'platform')` + partial unique indexes `WHERE vendor_id IS NULL` / `WHERE vendor_id IS NOT NULL`, or enforce non-overlapping date ranges via trigger `BEFORE INSERT/UPDATE ON accounting_periods`.)*

### 2.3 `journal_entries`
```sql
CREATE TABLE journal_entries (
  id INTEGER PRIMARY KEY,                  -- allocated via entity_sequences('journal_entries') (PG: BIGINT GENERATED ALWAYS AS IDENTITY)
  journal_number TEXT NOT NULL,            -- e.g. 'JE-202611-000001'
  entity_scope TEXT NOT NULL CHECK (entity_scope IN ('vendor', 'platform')),
  vendor_id INTEGER REFERENCES vendors(id),
  period_id INTEGER NOT NULL REFERENCES accounting_periods(id),
  entry_date TEXT NOT NULL,                -- IST YYYY-MM-DD
  entry_type TEXT NOT NULL CHECK (entry_type IN (
    'system_posting', 'opening_balance', 'manual_adjustment', 'reversal', 'period_close'
  )),
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL DEFAULT '',
  narration TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'reversed')),
  total_debit_paise INTEGER NOT NULL DEFAULT 0 CHECK (total_debit_paise >= 0),
  total_credit_paise INTEGER NOT NULL DEFAULT 0 CHECK (total_credit_paise >= 0),
  reverses_journal_id INTEGER REFERENCES journal_entries(id),
  reversed_by_journal_id INTEGER REFERENCES journal_entries(id),
  created_by_profile_id INTEGER REFERENCES account_profiles(id),
  posted_by_profile_id INTEGER REFERENCES account_profiles(id),
  posted_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((entity_scope = 'vendor' AND vendor_id IS NOT NULL) OR (entity_scope = 'platform' AND vendor_id IS NULL)),
  CHECK (entry_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CHECK (length(trim(narration)) >= 3),
  CHECK (status = 'draft' OR (total_debit_paise > 0 AND total_debit_paise = total_credit_paise))
);
CREATE UNIQUE INDEX journal_entries_number_uidx ON journal_entries (journal_number);
CREATE UNIQUE INDEX journal_entries_vendor_idemp_uidx
  ON journal_entries (entity_scope, COALESCE(vendor_id, 0), idempotency_key);
CREATE UNIQUE INDEX journal_entries_reverses_uidx
  ON journal_entries (reverses_journal_id) WHERE reverses_journal_id IS NOT NULL;
CREATE INDEX journal_entries_period_date_idx ON journal_entries (vendor_id, period_id, entry_date, status);
```

### 2.4 `journal_entry_lines`
```sql
CREATE TABLE journal_entry_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  line_number INTEGER NOT NULL CHECK (line_number >= 1),
  account_id INTEGER NOT NULL REFERENCES chart_of_accounts(id),
  vendor_id INTEGER REFERENCES vendors(id), -- denormalized for fast store GL/Trial Balance scans; trigger ensures equality with header.vendor_id
  entry_date TEXT NOT NULL,                 -- denormalized IST YYYY-MM-DD matching header
  debit_paise INTEGER NOT NULL DEFAULT 0 CHECK (debit_paise >= 0),
  credit_paise INTEGER NOT NULL DEFAULT 0 CHECK (credit_paise >= 0),
  party_type TEXT NOT NULL DEFAULT '' CHECK (party_type IN ('', 'customer', 'supplier', 'rider', 'platform')),
  party_id INTEGER,
  tax_component TEXT NOT NULL DEFAULT 'none' CHECK (tax_component IN ('none', 'cgst_output', 'sgst_output', 'igst_output', 'cgst_input', 'sgst_input', 'igst_input')),
  line_memo TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((debit_paise > 0 AND credit_paise = 0) OR (credit_paise > 0 AND debit_paise = 0))
);
CREATE UNIQUE INDEX journal_entry_lines_line_uidx ON journal_entry_lines (journal_entry_id, line_number);
CREATE INDEX journal_entry_lines_acct_date_idx ON journal_entry_lines (vendor_id, account_id, entry_date);
CREATE INDEX journal_entry_lines_party_idx ON journal_entry_lines (party_type, party_id, account_id) WHERE party_id IS NOT NULL;
```

### 2.5 `journal_entry_sources`
```sql
CREATE TABLE journal_entry_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  source_table TEXT NOT NULL,              -- e.g. 'orders', 'offline_sales', 'sales_returns', 'payment_refunds', 'purchase_receipts', 'supplier_returns', 'supplier_payments', 'customer_credit_collections', 'inventory_adjustments', 'expenses', 'razorpay_settlements', 'cod_remittances'
  source_id INTEGER NOT NULL,
  posting_event TEXT NOT NULL,             -- e.g. 'payment_capture', 'order_delivered', 'cogs_recognition', 'return_credit_note', 'refund_settlement'
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Prevents double-posting the exact same business sub-event on the same source row!
CREATE UNIQUE INDEX journal_entry_sources_event_uidx
  ON journal_entry_sources (source_table, source_id, posting_event);
CREATE INDEX journal_entry_sources_je_idx ON journal_entry_sources (journal_entry_id);
```

### 2.6 `accounting_audit_log`
```sql
CREATE TABLE accounting_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_scope TEXT NOT NULL CHECK (entity_scope IN ('vendor', 'platform')),
  vendor_id INTEGER REFERENCES vendors(id),
  actor_profile_id INTEGER NOT NULL REFERENCES account_profiles(id),
  action TEXT NOT NULL,                    -- 'coa.created', 'period.soft_closed', 'period.closed', 'period.reopened', 'journal.posted', 'journal.reversed', 'opening_balance.locked'
  target_table TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  before_json TEXT NOT NULL DEFAULT '{}',
  after_json TEXT NOT NULL DEFAULT '{}',
  reason TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX accounting_audit_log_scope_idx ON accounting_audit_log (entity_scope, vendor_id, created_at);
```

### 2.7 Companion Tables (`opening_balances`, `gst_tax_ledger`)
```sql
CREATE TABLE opening_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_scope TEXT NOT NULL CHECK (entity_scope IN ('vendor', 'platform')),
  vendor_id INTEGER REFERENCES vendors(id),
  effective_date TEXT NOT NULL,            -- Cutover IST YYYY-MM-DD (day 1 of first GL period)
  account_id INTEGER NOT NULL REFERENCES chart_of_accounts(id),
  party_type TEXT NOT NULL DEFAULT '',
  party_id INTEGER,
  debit_paise INTEGER NOT NULL DEFAULT 0 CHECK (debit_paise >= 0),
  credit_paise INTEGER NOT NULL DEFAULT 0 CHECK (credit_paise >= 0),
  source_note TEXT NOT NULL DEFAULT '',
  journal_entry_id INTEGER REFERENCES journal_entries(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
  created_by_profile_id INTEGER NOT NULL REFERENCES account_profiles(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((debit_paise > 0 AND credit_paise = 0) OR (credit_paise > 0 AND debit_paise = 0))
);

CREATE TABLE gst_tax_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  journal_entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  vendor_id INTEGER REFERENCES vendors(id),
  direction TEXT NOT NULL CHECK (direction IN ('output', 'input')),
  tax_event TEXT NOT NULL CHECK (tax_event IN ('sale_invoice', 'credit_note_sale', 'purchase_receipt', 'debit_note_purchase', 'expense_itc', 'itc_reversal', 'gstr3b_settlement')),
  document_number TEXT NOT NULL,
  document_date TEXT NOT NULL,             -- IST YYYY-MM-DD
  counterparty_gstin TEXT NOT NULL DEFAULT '',
  place_of_supply_state_code TEXT NOT NULL DEFAULT '',
  supply_type TEXT NOT NULL CHECK (supply_type IN ('intrastate', 'interstate')),
  taxable_paise INTEGER NOT NULL DEFAULT 0,
  cgst_paise INTEGER NOT NULL DEFAULT 0,
  sgst_paise INTEGER NOT NULL DEFAULT 0,
  igst_paise INTEGER NOT NULL DEFAULT 0,
  itc_eligibility TEXT NOT NULL DEFAULT 'not_applicable' CHECK (itc_eligibility IN ('not_applicable', 'eligible', 'provisional', 'blocked_17_5', 'reversed_rule_42', 'reversed_17_5_h', 'reversed_rule_37')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

---

## 3. DB Triggers & Structural Invariants (D1 SQLite Commit-Time Strategy)

Because SQLite lacks PostgreSQL's `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` (which validates multi-row balance at `COMMIT`), SQLite cannot enforce `SUM(debit) = SUM(credit)` on `journal_entry_lines` `AFTER INSERT` of line #1 before line #2 is inserted. **Stage 2C solves this cleanly using the `draft -> posted` two-phase commit inside a single `db.batch()`:**

1. **Insert Header as `status = 'draft'`** (`journal_entries` row inserted with `total_debit_paise = 0`, `total_credit_paise = 0`).
2. **Validate Period & Non-Group Account on `journal_entry_lines` Insert (`BEFORE INSERT`)**:
   - Reject (`RAISE(ABORT, 'je_not_draft')`) if parent `journal_entries.status <> 'draft'`.
   - Reject (`RAISE(ABORT, 'coa_group_or_inactive')`) if `account.is_group = 1 OR account.active = 0`.
   - Reject (`RAISE(ABORT, 'coa_scope_mismatch')`) if `header.entity_scope = 'vendor' AND account.entity_scope = 'platform'` (or vice versa).
   - Reject (`RAISE(ABORT, 'control_party_required')`) if `account.control_subledger IN ('customer_ar', 'supplier_ap') AND (NEW.party_id IS NULL OR NEW.party_type = '')`.
   - Reject (`RAISE(ABORT, 'line_header_mismatch')`) if `NEW.vendor_id IS NOT header.vendor_id OR NEW.entry_date <> header.entry_date`.
3. **Commit Header (`UPDATE journal_entries SET status = 'posted', ...` inside the SAME `db.batch()`)** protected by `journal_entries_post_guard`:
   - Verifies parent `accounting_periods` row matches `(header.vendor_id, header.entry_date BETWEEN start_date AND end_date)`:
     - `period.status = 'closed'` -> **ALWAYS ABORT** (`'accounting_period_closed'`).
     - `period.status = 'soft_closed'` AND `entry_type = 'system_posting'` -> **ABORT** (`'accounting_period_soft_closed'`; only `manual_adjustment`, `reversal`, or `period_close` by authorized accountant/admin allowed).
   - Verifies at least `2` lines exist, `SUM(debit_paise) = SUM(credit_paise) > 0`, and `NEW.total_debit_paise = SUM(debit_paise)` and `NEW.total_credit_paise = SUM(credit_paise)`.
   - On `status = 'draft' -> 'posted'`, if ANY operational error or imbalance triggers `ABORT`, SQLite rolls back the entire `db.batch()` — **zero unbalanced or orphan draft journals can ever commit!**
4. **Post-Commit Immutability Triggers (`BEFORE UPDATE` / `BEFORE DELETE`)**:
   - `journal_entries_no_update`: Blocks any modification to `posted` or `reversed` headers **except** setting `status = 'reversed'` and `reversed_by_journal_id` cleanly when a valid balanced reversal journal (`reverses_journal_id = OLD.id`) is simultaneously posted.
   - `journal_entries_no_delete`: Unconditionally blocks `DELETE` on `posted` / `reversed` journals (`'journal_entry_immutable'`).
   - `journal_entry_lines_no_update` & `journal_entry_lines_no_delete`: Unconditionally blocks modification or deletion once parent `journal_entries.status <> 'draft'`.
   - `accounting_audit_log_no_update` & `accounting_audit_log_no_delete`: Append-only.

### Reversal & Correction Workflows
- **Zero In-Place Edits:** Posted journals (`expenses`, `inventory_adjustments`, `manual_adjustment`, etc.) cannot be edited or deleted.
- **Reversal Entry:** Calling `reverseJournalEntry({ journalEntryId, reversalDate, reason, actorProfileId })` validates `reversalDate` falls in an `open` period (or `soft_closed` for admin adjustments), allocates a new `journal_entries` row (`entry_type = 'reversal'`, `reverses_journal_id = target.id`), copies every line of `target` with `debit_paise <-> credit_paise` swapped (keeping exact `account_id`, `party_type`, `party_id`, `tax_component`), commits as `'posted'`, and flips `target.status = 'reversed', target.reversed_by_journal_id = reversal.id` atomically. Unique partial index `journal_entries_reverses_uidx` guarantees a journal can only be reversed **once**.
- **Correction Workflow:** Reversal + new adjusted journal entry cleanly preserves full audit trail and period separation if the error occurred in an already-closed month.

### PostgreSQL Migration Portability (`TF-002`)
- Every SQLite `CHECK`, `FOREIGN KEY`, partial `UNIQUE INDEX`, and `BEFORE UPDATE` trigger translates 1-to-1 to PostgreSQL (`BIGINT GENERATED BY DEFAULT AS IDENTITY`, `TIMESTAMPTZ`, `DATE`, PL/pgSQL trigger functions), with PostgreSQL able to additionally enforce `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` directly on `journal_entry_lines` as a belt-and-suspenders DB guarantee alongside the `draft -> posted` header lock.
