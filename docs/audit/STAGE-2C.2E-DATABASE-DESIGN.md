# URMedApp — Stage 2C.2E Database Design (Draft Pending `RZP-OD-01`..`05` Approval)

**Target Migration:** `drizzle/0057_stage2c2e_razorpay_settlement.sql` (not yet created; awaits open decision approvals)  
**Scope:** Normalized Razorpay settlement subledger, line-level payment/refund reconciliation, exception tracking, and immutable verification guards without touching prior migrations (`0001`–`0056`).

---

## 1. Proposed Schema Objects

### 1.1 `razorpay_settlement_configs`
Configurable platform settlement & GST classification settings (seeded conservatively, GL remains governed by `accounting_cutover_configs.gl_enabled = 0` by default):
- `id` (PK `1` singleton row)
- `platform_state_code` (`TEXT`, default `'36'`) vs `razorpay_gstin_state_code` (`TEXT`, default `'29'` Karnataka — derives `interstate` IGST vs `intrastate` CGST/SGST for MDR GST per `RZP-OD-04`)
- `mdr_gst_account_mode` (`TEXT` CHECK IN `'provisional_152x' | 'eligible_151x' | 'blocked_5910'`) — bound to approved `RZP-OD-04`
- `auto_sync_enabled` (`INTEGER` CHECK IN `(0,1)` DEFAULT `0`)
- `updated_by_profile_id`, `created_at`, `updated_at`

### 1.2 `razorpay_settlements` (Settlement Batch Header)
- `id` (`INTEGER PRIMARY KEY`)
- `settlement_number` (`TEXT UNIQUE`) — sequence `rzp_settlements` (`RZPS-YYYYMMDD-<id>`)
- `provider_settlement_id` (`TEXT UNIQUE NOT NULL`) — e.g. `setl_...` from Razorpay (prevents duplicate settlement imports at DB level)
- `utr` (`TEXT NOT NULL DEFAULT ''`) — bank settlement UTR reference (`UNIQUE` index when `status <> 'rejected'` and `utr <> ''`)
- `settlement_date` (`TEXT` `YYYY-MM-DD`)
- `ingestion_source` (`TEXT` CHECK IN `('webhook', 'api_sync', 'manual_import')`)
- `gross_capture_paise` (`INTEGER >= 0`)
- `refund_deduction_paise` (`INTEGER >= 0`)
- `adjustment_paise` (`INTEGER`) — signed Razorpay adjustments/chargebacks
- `fee_paise` (`INTEGER >= 0`) — actual tax-exclusive MDR / processing fee from Razorpay
- `fee_tax_paise` (`INTEGER >= 0`) — actual GST on MDR from Razorpay
- `net_settlement_paise` (`INTEGER`) — signed actual net payout (`gross_capture - refund_deduction + adjustment - fee - fee_tax`; negative allowed if refund clawback > captures)
- `matched_gross_paise`, `matched_refund_paise` (`INTEGER >= 0`)
- `exception_count` (`INTEGER >= 0`)
- `status` (`TEXT` CHECK IN `('ingested', 'exceptions_open', 'ready_to_verify', 'verified_posted', 'rejected')`)
- `bank_statement_ref` (`TEXT DEFAULT ''`)
- `proof_document_id` (`INTEGER REFERENCES stored_documents(id)`)
- `verified_by_profile_id` (`INTEGER REFERENCES account_profiles(id)`)
- `platform_journal_entry_id` (`INTEGER REFERENCES journal_entries(id)`)
- `idempotency_key` (`TEXT UNIQUE`)
- `payload_hash` (`TEXT NOT NULL`)
- `raw_summary_json` (`TEXT NOT NULL DEFAULT '{}'`)
- `created_by_profile_id`, `created_at`, `verified_at`, `updated_at`

### 1.3 `razorpay_settlement_items` (Line-Level Capture / Refund / Adjustment Recon)
- `id` (`INTEGER PRIMARY KEY AUTOINCREMENT`)
- `settlement_id` (`INTEGER NOT NULL REFERENCES razorpay_settlements(id)`)
- `entity_type` (`TEXT` CHECK IN `('payment', 'refund', 'adjustment', 'transfer_reversal')`)
- `provider_entity_id` (`TEXT NOT NULL`) — `pay_...` or `rfnd_...` or adj ID
- `provider_order_id` (`TEXT DEFAULT ''`)
- `order_id` (`INTEGER REFERENCES orders(id)`)
- `payment_refund_id` (`INTEGER REFERENCES payment_refunds(id)`)
- `vendor_id` (`INTEGER REFERENCES vendors(id)`)
- `gross_amount_paise` (`INTEGER NOT NULL`) — signed (`+` capture, `-` refund/debit adjustment)
- `fee_paise` (`INTEGER >= 0`)
- `tax_paise` (`INTEGER >= 0`)
- `net_paise` (`INTEGER NOT NULL`)
- `recon_status` (`TEXT` CHECK IN `('matched', 'amount_mismatch', 'missing_local_tx', 'duplicate_claimed', 'adjustment_review', 'resolved')`)
- `created_at`
- **Partial Unique Index:** `UNIQUE(entity_type, provider_entity_id)` WHERE `recon_status IN ('matched', 'resolved')` and settlement `status <> 'rejected'` — **guarantees at DB level that the same capture or refund cannot be settled twice across batches**.

### 1.4 `razorpay_settlement_exceptions` (Unresolved Variances & Audit Resolution)
- `id` (`INTEGER PRIMARY KEY`)
- `exception_number` (`TEXT UNIQUE`) — sequence `rzp_exceptions`
- `settlement_id` (`INTEGER NOT NULL REFERENCES razorpay_settlements(id)`)
- `settlement_item_id` (`INTEGER REFERENCES razorpay_settlement_items(id)`)
- `exception_type` (`TEXT` CHECK IN `('missing_local_tx', 'amount_mismatch', 'duplicate_claim', 'unmatched_bank_credit', 'settlement_adjustment', 'rounding_variance')`)
- `amount_paise` (`INTEGER NOT NULL`)
- `status` (`TEXT` CHECK IN `('open_under_investigation', 'matched_manually', 'adjusted_to_5990', 'adjusted_to_4330', 'written_off_rejected')`)
- `resolution_reason` (`TEXT DEFAULT ''`)
- `resolved_by_profile_id` (`INTEGER REFERENCES account_profiles(id)`)
- `resolution_journal_entry_id` (`INTEGER REFERENCES journal_entries(id)`)
- `created_at`, `resolved_at`

### 1.5 `orders` & `payment_refunds` Settlement Link Columns (Optional / Non-Destructive)
- Existing `orders.provider_settlement_ref` updated atomically only when a `verified_posted` settlement clears that payment (preserving legacy immutability while enabling O(1) order settlement lookup).

---

## 2. Database Integrity Triggers & Views
- `razorpay_settlements_update_guard`: blocks mutating core financial amounts or `provider_settlement_id` after ingest, blocks changing `verified_posted` / `rejected` batches, and requires a posted `platform` `journal_entries` row on `verified_posted`.
- `razorpay_settlements_no_delete`, `razorpay_settlement_items_no_delete`, `razorpay_settlement_exceptions_no_delete`: financial audit trail immutability.
- `razorpay_settlement_exceptions_update_guard`: requires active Admin actor (`role = 'admin'`), `length(trim(resolution_reason)) >= 5`, and posted `platform` journal link when financially resolved.
- `v_razorpay_clearing_reconciliation`: compares GL `1110` (`platform` or transitioned scope) balance against `SUM(unsettled captures) - SUM(unsettled processed refunds) + open exceptions`.
