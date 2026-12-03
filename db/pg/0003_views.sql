-- URMedApp PostgreSQL Migration — PG-IMPL-03
-- Step 3: All 5 Active Views + P0-AUD-02 Opening-Balance Reversal Fix
--
-- Semantics preserved:
--   - Business-date calculations use Asia/Kolkata ((NOW() AT TIME ZONE 'Asia/Kolkata')::date),
--     never DB server UTC CURRENT_DATE (PG-OD-06).
--   - Native BOOLEAN flags (TRUE/FALSE) replace SQLite 1/0 integers (PG-OD-06).
--   - Bounded SUM(BIGINT) and COUNT(*) outputs are cast explicitly to ::bigint (PG-OD-05 #1).
--   - P0-AUD-02 fixed in v_cod_rider_custody_summary.opening_balance_1120_paise.

-- ---------------------------------------------------------------------------
-- 1. inventory_alerts (from drizzle/0024_public_lilith.sql)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW inventory_alerts AS
SELECT
  i.id AS inventory_id,
  i.vendor_id,
  i.product_id,
  p.name AS product_name,
  i.batch_number,
  i.expiry_date,
  i.quantity,
  i.reserved_quantity,
  i.reorder_level,
  CASE
    WHEN i.expiry_date IS NOT NULL
      AND i.expiry_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date THEN 'expired'
    WHEN i.expiry_date IS NOT NULL
      AND i.expiry_date <= ((NOW() AT TIME ZONE 'Asia/Kolkata')::date + 90) THEN 'near_expiry'
    WHEN (i.quantity - i.reserved_quantity) <= 0 THEN 'zero_stock'
    WHEN (i.quantity - i.reserved_quantity) <= i.reorder_level THEN 'low_stock'
  END AS alert_type
FROM pharmacy_inventory i
JOIN products p ON p.id = i.product_id
WHERE i.active = TRUE
  AND (
    (i.expiry_date IS NOT NULL AND i.expiry_date <= ((NOW() AT TIME ZONE 'Asia/Kolkata')::date + 90))
    OR (i.quantity - i.reserved_quantity) <= i.reorder_level
  );

-- ---------------------------------------------------------------------------
-- 2. sellable_inventory (from drizzle/0030_harden_runtime_integrity.sql)
--    Preserves intentional system-prefix LIKE 'test:%' exclusion (PG-OD-12 #8).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW sellable_inventory AS
SELECT i.*
FROM pharmacy_inventory i
JOIN products p ON p.id = i.product_id
JOIN vendors v ON v.id = i.vendor_id
JOIN account_profiles owner ON owner.id = v.profile_id
WHERE i.active = TRUE
  AND i.quarantine_status = 'available'
  AND i.cold_chain_status IN ('not_applicable', 'within_range')
  AND i.expiry_date IS NOT NULL
  AND i.expiry_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
  AND (i.quantity - i.reserved_quantity) > 0
  AND p.active = TRUE
  AND v.approval_status = 'approved'
  AND v.compliance_status = 'verified'
  AND v.suspended_at IS NULL
  AND (
    owner.auth_user_id LIKE 'test:%'
    OR (
      EXISTS (
        SELECT 1 FROM vendor_licences licence
        WHERE licence.vendor_id = v.id
          AND licence.verification_status = 'verified'
          AND licence.valid_until >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          AND licence.suspended_at IS NULL
      )
      AND EXISTS (
        SELECT 1 FROM pharmacists pharmacist
        WHERE pharmacist.vendor_id = v.id
          AND pharmacist.verification_status = 'verified'
          AND pharmacist.active = TRUE
          AND (
            pharmacist.valid_until IS NULL
            OR pharmacist.valid_until >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 3. vendor_compliance_summary (from drizzle/0024_public_lilith.sql)
--    Uses native PG BOOLEAN for has_valid_licence & has_verified_pharmacist.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW vendor_compliance_summary AS
SELECT
  v.id AS vendor_id,
  EXISTS (
    SELECT 1 FROM vendor_licences l
    WHERE l.vendor_id = v.id
      AND l.verification_status = 'verified'
      AND l.valid_until >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
      AND l.suspended_at IS NULL
  ) AS has_valid_licence,
  EXISTS (
    SELECT 1 FROM pharmacists p
    WHERE p.vendor_id = v.id
      AND p.verification_status = 'verified'
      AND p.active = TRUE
      AND (
        p.valid_until IS NULL
        OR p.valid_until >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
      )
  ) AS has_verified_pharmacist,
  v.compliance_status,
  v.suspended_at
FROM vendors v;

-- ---------------------------------------------------------------------------
-- 4. v_cod_rider_custody_summary (from drizzle/0058 + P0-AUD-02 fix)
--    P0-AUD-02 fix: opening_balance_1120_paise restricts je.status = 'posted'
--    for opening_balance journals so reversed opening_balance 1120 journals
--    net cleanly to 0 alongside gl_1120_custody_balance_paise.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_cod_rider_custody_summary AS
SELECT
  da.id AS agent_id,
  ap.name AS agent_name,
  COALESCE(SUM(CASE WHEN c.delivery_method = 'urmed' THEN c.collected_amount_paise ELSE 0 END), 0)::bigint AS total_collected_paise,
  COALESCE(SUM(CASE WHEN c.status = 'collected_by_rider' THEN c.collected_amount_paise - c.remitted_paise - c.shortage_resolved_paise ELSE 0 END), 0)::bigint AS unremitted_cash_paise,
  COALESCE(SUM(CASE WHEN c.status = 'remitted_pending_verification' THEN c.remitted_paise - c.verified_paise ELSE 0 END), 0)::bigint AS pending_verification_paise,
  COALESCE((
    SELECT COALESCE(SUM(d.amount_paise - d.resolved_paise), 0)
    FROM cod_discrepancies d
    WHERE d.agent_id = da.id
      AND d.discrepancy_type = 'shortage'
  ), 0)::bigint AS open_shortage_paise,
  COALESCE((
    SELECT COALESCE(SUM(jel.debit_paise - jel.credit_paise), 0)
    FROM journal_entry_lines jel
    JOIN journal_entries je ON je.id = jel.journal_entry_id
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code = '1120'
      AND je.entity_scope = 'platform'
      AND je.entry_type = 'opening_balance'
      AND je.status = 'posted'
      AND jel.party_type = 'rider'
      AND jel.party_id = da.id
  ), 0)::bigint AS opening_balance_1120_paise,
  COALESCE((
    SELECT COALESCE(SUM(jel.debit_paise - jel.credit_paise), 0)
    FROM journal_entry_lines jel
    JOIN journal_entries je ON je.id = jel.journal_entry_id
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code = '1120'
      AND je.entity_scope = 'platform'
      AND je.status IN ('posted', 'reversed')
      AND jel.party_type = 'rider'
      AND jel.party_id = da.id
  ), 0)::bigint AS gl_1120_custody_balance_paise,
  COALESCE((
    SELECT COALESCE(SUM(lc.collected_amount_paise), 0)
    FROM cod_collections lc
    WHERE lc.agent_id = da.id
      AND lc.accounting_mode = 'legacy'
      AND lc.delivery_method = 'urmed'
      AND lc.status IN ('verified_settled', 'settled_with_shortage')
      AND EXISTS (
        SELECT 1
        FROM cod_remittance_allocations a
        JOIN cod_remittances r ON r.id = a.remittance_id
        WHERE a.collection_id = lc.id
          AND a.status = 'verified'
          AND r.verification_journal_entry_id IS NOT NULL
      )
  ), 0)::bigint AS settled_legacy_collection_paise,
  MIN(CASE WHEN c.status = 'collected_by_rider' THEN c.collected_at ELSE NULL END) AS oldest_unremitted_collected_at
FROM delivery_agents da
JOIN account_profiles ap ON ap.id = da.profile_id
LEFT JOIN cod_collections c ON c.agent_id = da.id AND c.accounting_mode = 'gl'
GROUP BY da.id, ap.name;

-- ---------------------------------------------------------------------------
-- 5. v_razorpay_clearing_reconciliation (from drizzle/0057)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW v_razorpay_clearing_reconciliation AS
SELECT
  COALESCE((
    SELECT SUM(jel.debit_paise - jel.credit_paise)
    FROM journal_entry_lines jel
    JOIN journal_entries je ON je.id = jel.journal_entry_id
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code = '1110'
      AND je.entity_scope = 'platform'
      AND je.status IN ('posted', 'reversed')
  ), 0)::bigint AS gl_1110_platform_balance_paise,
  COALESCE((
    SELECT SUM(jel.debit_paise - jel.credit_paise)
    FROM journal_entry_lines jel
    JOIN journal_entries je ON je.id = jel.journal_entry_id
    JOIN chart_of_accounts coa ON coa.id = jel.account_id
    WHERE coa.code = '1110'
      AND je.entity_scope = 'vendor'
      AND je.status IN ('posted', 'reversed')
  ), 0)::bigint AS gl_1110_legacy_vendor_balance_paise,
  COALESCE((
    SELECT SUM(rs.net_settlement_paise)
    FROM razorpay_settlements rs
    WHERE rs.status = 'verified_posted'
  ), 0)::bigint AS settled_net_bank_paise,
  COALESCE((
    SELECT SUM(rs.fee_paise)
    FROM razorpay_settlements rs
    WHERE rs.status = 'verified_posted'
  ), 0)::bigint AS settled_mdr_fee_paise,
  COALESCE((
    SELECT SUM(rs.fee_tax_paise)
    FROM razorpay_settlements rs
    WHERE rs.status = 'verified_posted'
  ), 0)::bigint AS settled_fee_gst_paise,
  COALESCE((
    SELECT COUNT(*)
    FROM razorpay_settlement_exceptions exc
    WHERE exc.status = 'open_under_investigation'
  ), 0)::bigint AS open_exception_count;
