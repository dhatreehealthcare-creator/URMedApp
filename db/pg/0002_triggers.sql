-- URMedApp PostgreSQL Migration — PG-IMPL-03
-- Step 2: PL/pgSQL Functions & Triggers (150 PG Triggers = 58 Immutability +
--         2 Non-Recursive BEFORE Assignments + 4 AFTER Side-Effects +
--         86 Conditional Guards; combined with 10 CHECK + 1 EXCLUDE in 0001 = 161)
--
-- Also includes fn_acquire_audit_chain_lock(BIGINT) implementing the approved
-- PG-IMPL-01 Section 5 collision-free advisory-lock namespace separation.

-- ===========================================================================
-- SHARED HELPERS
-- ===========================================================================

CREATE OR REPLACE FUNCTION fn_reject_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%', TG_ARGV[0] USING ERRCODE = 'P0001';
END;
$$;

-- Approved collision-free audit hash-chain advisory lock helper (PG-OD-09 #6, #8):
--   - Platform chain (vendor_id IS NULL): 2-arg space (objsubid = 2), key (1096107588 ['AUDT'], 0)
--   - Vendor chain (vendor_id IS NOT NULL): 1-arg space (objsubid = 1), key vendor_id::bigint
-- Distinct pg_locks.objsubid namespaces guarantee zero collision for all 64-bit vendor IDs.
CREATE OR REPLACE FUNCTION fn_acquire_audit_chain_lock(p_vendor_id BIGINT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_vendor_id IS NULL THEN
    PERFORM pg_advisory_xact_lock(1096107588, 0);
  ELSE
    PERFORM pg_advisory_xact_lock(p_vendor_id);
  END IF;
END;
$$;

-- ===========================================================================
-- CATEGORY 1: 58 SHARED IMMUTABILITY TRIGGERS (fn_reject_mutation)
-- ===========================================================================

CREATE TRIGGER accounting_audit_log_no_delete
BEFORE DELETE ON accounting_audit_log
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('accounting_audit_log_immutable');

CREATE TRIGGER accounting_audit_log_no_update
BEFORE UPDATE ON accounting_audit_log
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('accounting_audit_log_immutable');

CREATE TRIGGER accounting_periods_no_delete
BEFORE DELETE ON accounting_periods
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('accounting_periods_immutable');

CREATE TRIGGER audit_events_no_delete
BEFORE DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('Audit events are append-only');

CREATE TRIGGER audit_events_no_update
BEFORE UPDATE ON audit_events
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('Audit events are append-only');

CREATE TRIGGER cod_collections_no_delete
BEFORE DELETE ON cod_collections
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_collection_immutable');

CREATE TRIGGER cod_custody_policies_no_delete
BEFORE DELETE ON cod_custody_policies
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_custody_policy_immutable');

CREATE TRIGGER cod_deposit_verifications_no_delete
BEFORE DELETE ON cod_deposit_verifications
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_audit_record_immutable');

CREATE TRIGGER cod_deposit_verifications_no_update
BEFORE UPDATE ON cod_deposit_verifications
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_audit_record_immutable');

CREATE TRIGGER cod_discrepancies_no_delete
BEFORE DELETE ON cod_discrepancies
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_audit_record_immutable');

CREATE TRIGGER cod_disc_res_no_delete
BEFORE DELETE ON cod_discrepancy_resolutions
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_audit_record_immutable');

CREATE TRIGGER cod_disc_res_no_update
BEFORE UPDATE ON cod_discrepancy_resolutions
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_audit_record_immutable');

CREATE TRIGGER cod_remittance_allocations_no_delete
BEFORE DELETE ON cod_remittance_allocations
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_audit_record_immutable');

CREATE TRIGGER cod_remittances_no_delete
BEFORE DELETE ON cod_remittances
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('cod_audit_record_immutable');

CREATE TRIGGER customer_credit_collections_no_delete
BEFORE DELETE ON customer_credit_collections
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('customer_credit_collections_immutable');

CREATE TRIGGER customer_credit_collections_no_update
BEFORE UPDATE ON customer_credit_collections
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('customer_credit_collections_immutable');

CREATE TRIGGER inventory_adjustments_no_delete
BEFORE DELETE ON inventory_adjustments
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('inventory_adjustments_immutable');

CREATE TRIGGER inventory_adjustments_no_update
BEFORE UPDATE ON inventory_adjustments
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('inventory_adjustments_immutable');

CREATE TRIGGER inventory_count_lines_no_delete
BEFORE DELETE ON inventory_count_lines
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('inventory_count_lines_immutable');

CREATE TRIGGER inventory_count_lines_no_update
BEFORE UPDATE ON inventory_count_lines
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('inventory_count_lines_immutable');

CREATE TRIGGER inventory_count_sessions_no_delete
BEFORE DELETE ON inventory_count_sessions
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('inventory_count_sessions_immutable');

CREATE TRIGGER inventory_count_sessions_no_update
BEFORE UPDATE ON inventory_count_sessions
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('inventory_count_sessions_immutable');

CREATE TRIGGER manufacturer_aliases_no_delete
BEFORE DELETE ON manufacturer_aliases
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('manufacturer_history_immutable');

CREATE TRIGGER manufacturer_state_no_delete
BEFORE DELETE ON manufacturer_canonical_state
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('manufacturer_history_immutable');

CREATE TRIGGER manufacturer_requests_no_delete
BEFORE DELETE ON manufacturer_change_requests
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('manufacturer_history_immutable');

CREATE TRIGGER manufacturer_events_no_delete
BEFORE DELETE ON manufacturer_governance_events
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('manufacturer_history_immutable');

CREATE TRIGGER manufacturer_events_no_update
BEFORE UPDATE ON manufacturer_governance_events
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('manufacturer_history_immutable');

CREATE TRIGGER manufacturer_records_no_delete
BEFORE DELETE ON manufacturers
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('manufacturer_history_immutable');

CREATE TRIGGER offline_prescription_items_no_delete
BEFORE DELETE ON offline_prescription_items
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_prescription_item_immutable');

CREATE TRIGGER offline_prescription_items_no_update
BEFORE UPDATE ON offline_prescription_items
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_prescription_item_immutable');

CREATE TRIGGER offline_prescription_review_items_no_delete
BEFORE DELETE ON offline_prescription_review_items
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_prescription_review_item_immutable');

CREATE TRIGGER offline_prescription_review_items_no_update
BEFORE UPDATE ON offline_prescription_review_items
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_prescription_review_item_immutable');

CREATE TRIGGER offline_prescription_reviews_no_delete
BEFORE DELETE ON offline_prescription_reviews
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_prescription_review_immutable');

CREATE TRIGGER offline_prescription_reviews_no_update
BEFORE UPDATE ON offline_prescription_reviews
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_prescription_review_immutable');

CREATE TRIGGER offline_prescriptions_no_delete
BEFORE DELETE ON offline_prescriptions
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_prescription_immutable');

CREATE TRIGGER offline_sale_events_no_delete
BEFORE DELETE ON offline_sale_events
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_sale_evidence_immutable');

CREATE TRIGGER offline_sale_events_no_update
BEFORE UPDATE ON offline_sale_events
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_sale_evidence_immutable');

CREATE TRIGGER offline_sale_items_no_delete
BEFORE DELETE ON offline_sale_items
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_sale_item_immutable');

CREATE TRIGGER offline_sale_items_no_update
BEFORE UPDATE ON offline_sale_items
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_sale_item_immutable');

CREATE TRIGGER offline_sales_no_delete
BEFORE DELETE ON offline_sales
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_sale_immutable');

CREATE TRIGGER offline_sales_no_update
BEFORE UPDATE ON offline_sales
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('offline_sale_immutable');

CREATE TRIGGER payment_refunds_no_delete
BEFORE DELETE ON payment_refunds
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('payment_refund_delete_forbidden');

CREATE TRIGGER razorpay_settlement_configs_no_delete
BEFORE DELETE ON razorpay_settlement_configs
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('razorpay_settlement_config_immutable');

CREATE TRIGGER razorpay_settlement_exc_no_delete
BEFORE DELETE ON razorpay_settlement_exceptions
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('razorpay_settlement_audit_immutable');

CREATE TRIGGER razorpay_settlement_items_no_delete
BEFORE DELETE ON razorpay_settlement_items
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('razorpay_settlement_audit_immutable');

CREATE TRIGGER razorpay_settlements_no_delete
BEFORE DELETE ON razorpay_settlements
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('razorpay_settlement_audit_immutable');

CREATE TRIGGER refund_payouts_no_delete
BEFORE DELETE ON refund_payouts
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('refund_payouts_immutable');

CREATE TRIGGER refund_payouts_no_update
BEFORE UPDATE ON refund_payouts
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('refund_payouts_immutable');

CREATE TRIGGER statutory_register_no_delete
BEFORE DELETE ON statutory_register_entries
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('Statutory register entries are append-only');

CREATE TRIGGER statutory_register_no_update
BEFORE UPDATE ON statutory_register_entries
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('Statutory register entries are append-only');

CREATE TRIGGER stock_ledger_no_delete
BEFORE DELETE ON stock_ledger
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('Stock ledger entries are append-only');

CREATE TRIGGER stock_ledger_no_update
BEFORE UPDATE ON stock_ledger
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('Stock ledger entries are append-only');

CREATE TRIGGER supplier_payments_no_delete
BEFORE DELETE ON supplier_payments
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('supplier_payments_immutable');

CREATE TRIGGER supplier_payments_no_update
BEFORE UPDATE ON supplier_payments
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('supplier_payments_immutable');

CREATE TRIGGER tax_invoice_lines_no_delete
BEFORE DELETE ON tax_invoice_lines
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('tax invoice lines are immutable');

CREATE TRIGGER tax_invoice_lines_no_update
BEFORE UPDATE ON tax_invoice_lines
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('tax invoice lines are immutable');

CREATE TRIGGER tax_invoices_no_delete
BEFORE DELETE ON tax_invoices
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('tax invoices are immutable');

CREATE TRIGGER tax_invoices_no_update
BEFORE UPDATE ON tax_invoices
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation('tax invoices are immutable');

-- ===========================================================================
-- CATEGORY 5: 2 NON-RECURSIVE BEFORE ASSIGNMENT TRIGGERS (pharmacy_inventory)
-- ===========================================================================

CREATE OR REPLACE FUNCTION fn_pharmacy_inventory_expire_before()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.expiry_date IS NOT NULL
     AND NEW.expiry_date < (NOW() AT TIME ZONE 'Asia/Kolkata')::date THEN
    NEW.quarantine_status := 'expired';
    NEW.active := FALSE;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER quarantine_expired_inventory_insert
BEFORE INSERT ON pharmacy_inventory
FOR EACH ROW EXECUTE FUNCTION fn_pharmacy_inventory_expire_before();

CREATE TRIGGER quarantine_expired_inventory_update
BEFORE UPDATE OF expiry_date ON pharmacy_inventory
FOR EACH ROW EXECUTE FUNCTION fn_pharmacy_inventory_expire_before();

-- ===========================================================================
-- CATEGORY 6: 4 AFTER SIDE-EFFECT TRIGGERS
-- ===========================================================================

CREATE OR REPLACE FUNCTION fn_inventory_reservation_after_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  UPDATE pharmacy_inventory
  SET reserved_quantity = reserved_quantity + NEW.quantity,
      reserved_free_quantity = reserved_free_quantity + NEW.free_quantity,
      updated_at = NOW()
  WHERE id = NEW.inventory_id
    AND vendor_id = NEW.vendor_id
    AND (quantity - reserved_quantity) >= NEW.quantity
    AND (free_quantity - reserved_free_quantity) >= NEW.free_quantity
    AND ((quantity - free_quantity) - (reserved_quantity - reserved_free_quantity)) >= NEW.paid_quantity;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'reservation_stock_unavailable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER inventory_reservation_after_insert
AFTER INSERT ON inventory_reservations
FOR EACH ROW
WHEN (NEW.status = 'active')
EXECUTE FUNCTION fn_inventory_reservation_after_insert();

CREATE OR REPLACE FUNCTION fn_inventory_reservation_after_commit()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  UPDATE pharmacy_inventory
  SET quantity = quantity - OLD.quantity,
      free_quantity = free_quantity - OLD.free_quantity,
      reserved_quantity = reserved_quantity - OLD.quantity,
      reserved_free_quantity = reserved_free_quantity - OLD.free_quantity,
      updated_at = NOW()
  WHERE id = OLD.inventory_id
    AND vendor_id = OLD.vendor_id
    AND quantity >= OLD.quantity
    AND free_quantity >= OLD.free_quantity
    AND reserved_quantity >= OLD.quantity
    AND reserved_free_quantity >= OLD.free_quantity;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'reservation_stock_unavailable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER inventory_reservation_after_commit
AFTER UPDATE OF status ON inventory_reservations
FOR EACH ROW
WHEN (OLD.status = 'active' AND NEW.status = 'committed')
EXECUTE FUNCTION fn_inventory_reservation_after_commit();

CREATE OR REPLACE FUNCTION fn_inventory_reservation_after_release()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  UPDATE pharmacy_inventory
  SET reserved_quantity = reserved_quantity - OLD.quantity,
      reserved_free_quantity = reserved_free_quantity - OLD.free_quantity,
      updated_at = NOW()
  WHERE id = OLD.inventory_id
    AND vendor_id = OLD.vendor_id
    AND reserved_quantity >= OLD.quantity
    AND reserved_free_quantity >= OLD.free_quantity;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'reservation_release_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER inventory_reservation_after_release
AFTER UPDATE OF status ON inventory_reservations
FOR EACH ROW
WHEN (OLD.status = 'active' AND NEW.status IN ('released', 'expired'))
EXECUTE FUNCTION fn_inventory_reservation_after_release();

CREATE OR REPLACE FUNCTION fn_tax_invoices_populate_lines()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.source_type = 'online_order' THEN
    INSERT INTO tax_invoice_lines (
      invoice_id, line_number, source_item_id, product_name, hsn_code, batch_number,
      expiry_date, quantity, unit_price_paise, gross_paise, discount_paise, taxable_paise,
      gst_percent, cgst_paise, sgst_paise, igst_paise, line_total_paise
    )
    SELECT
      NEW.id,
      (SELECT COUNT(*) FROM order_items prior WHERE prior.order_id = item.order_id AND prior.id <= item.id)::integer,
      item.id,
      item.product_name,
      item.hsn_code,
      item.batch_number,
      item.expiry_date,
      item.quantity,
      item.unit_price_paise,
      item.unit_price_paise * item.quantity,
      item.discount_paise,
      item.taxable_paise,
      item.gst_percent,
      item.cgst_paise,
      item.sgst_paise,
      item.igst_paise,
      item.line_total_paise
    FROM order_items item
    WHERE item.order_id = NEW.source_id
    ORDER BY item.id;
  ELSIF NEW.source_type = 'offline_sale' THEN
    INSERT INTO tax_invoice_lines (
      invoice_id, line_number, source_item_id, product_name, hsn_code, batch_number,
      expiry_date, quantity, unit_price_paise, gross_paise, discount_paise, taxable_paise,
      gst_percent, cgst_paise, sgst_paise, igst_paise, line_total_paise
    )
    SELECT
      NEW.id,
      (SELECT COUNT(*) FROM offline_sale_items prior WHERE prior.offline_sale_id = item.offline_sale_id AND prior.id <= item.id)::integer,
      item.id,
      item.product_name,
      item.hsn_code,
      item.batch_number,
      item.expiry_date,
      item.quantity,
      item.unit_price_paise,
      item.unit_price_paise * item.quantity,
      item.discount_paise,
      item.taxable_paise,
      item.gst_percent,
      item.cgst_paise,
      item.sgst_paise,
      item.igst_paise,
      item.line_total_paise
    FROM offline_sale_items item
    WHERE item.offline_sale_id = NEW.source_id
    ORDER BY item.id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER tax_invoices_populate_lines
AFTER INSERT ON tax_invoices
FOR EACH ROW EXECUTE FUNCTION fn_tax_invoices_populate_lines();

-- ===========================================================================
-- CATEGORY 4: 86 CONDITIONAL GUARD TRIGGERS (1..45)
-- ===========================================================================

-- [1] accounting_cutover_configs_insert_guard
CREATE OR REPLACE FUNCTION fn_accounting_cutover_configs_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.gl_enabled = TRUE AND (
    NEW.approved_by_profile_id IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM account_profiles actor
      WHERE actor.id = NEW.approved_by_profile_id
        AND actor.role = 'admin'
        AND actor.status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'cutover_admin_required' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounting_cutover_configs_insert_guard
BEFORE INSERT ON accounting_cutover_configs
FOR EACH ROW EXECUTE FUNCTION fn_accounting_cutover_configs_insert_guard();

-- [2] accounting_cutover_configs_lock_guard
CREATE OR REPLACE FUNCTION fn_accounting_cutover_configs_lock_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.entity_scope <> OLD.entity_scope
     OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
     OR (
       OLD.gl_enabled = TRUE
       AND (NEW.gl_enabled <> TRUE OR NEW.cutover_date IS DISTINCT FROM OLD.cutover_date)
       AND EXISTS (
         SELECT 1 FROM journal_entries je
         WHERE je.entity_scope = OLD.entity_scope
           AND je.vendor_id IS NOT DISTINCT FROM OLD.vendor_id
           AND je.entry_type IN ('system_posting', 'opening_balance')
       )
     ) THEN
    RAISE EXCEPTION 'cutover_config_locked' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounting_cutover_configs_lock_guard
BEFORE UPDATE ON accounting_cutover_configs
FOR EACH ROW EXECUTE FUNCTION fn_accounting_cutover_configs_lock_guard();

-- [3] accounting_cutover_configs_no_delete
CREATE OR REPLACE FUNCTION fn_accounting_cutover_configs_no_delete()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.gl_enabled = TRUE
     AND EXISTS (
       SELECT 1 FROM journal_entries je
       WHERE je.entity_scope = OLD.entity_scope
         AND je.vendor_id IS NOT DISTINCT FROM OLD.vendor_id
         AND je.entry_type IN ('system_posting', 'opening_balance')
     ) THEN
    RAISE EXCEPTION 'cutover_config_locked' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER accounting_cutover_configs_no_delete
BEFORE DELETE ON accounting_cutover_configs
FOR EACH ROW EXECUTE FUNCTION fn_accounting_cutover_configs_no_delete();

-- [4] accounting_cutover_configs_update_admin_guard
CREATE OR REPLACE FUNCTION fn_accounting_cutover_configs_update_admin_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.gl_enabled = TRUE AND (
    NEW.approved_by_profile_id IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM account_profiles actor
      WHERE actor.id = NEW.approved_by_profile_id
        AND actor.role = 'admin'
        AND actor.status = 'active'
    )
  ) THEN
    RAISE EXCEPTION 'cutover_admin_required' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounting_cutover_configs_update_admin_guard
BEFORE UPDATE ON accounting_cutover_configs
FOR EACH ROW EXECUTE FUNCTION fn_accounting_cutover_configs_update_admin_guard();

-- [5] accounting_periods_update_guard
CREATE OR REPLACE FUNCTION fn_accounting_periods_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.entity_scope <> OLD.entity_scope
     OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
     OR NEW.period_code <> OLD.period_code
     OR NEW.fiscal_year <> OLD.fiscal_year
     OR NEW.start_date <> OLD.start_date
     OR NEW.end_date <> OLD.end_date
     OR (
       OLD.status = 'closed'
       AND NEW.status <> 'closed'
       AND (
         length(btrim(NEW.reopen_reason)) < 5
         OR NEW.reopened_by_profile_id IS NULL
         OR NEW.reopened_at IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM account_profiles actor
           WHERE actor.id = NEW.reopened_by_profile_id
             AND actor.role = 'admin'
             AND actor.status = 'active'
         )
       )
     ) THEN
    RAISE EXCEPTION 'accounting_period_update_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER accounting_periods_update_guard
BEFORE UPDATE ON accounting_periods
FOR EACH ROW EXECUTE FUNCTION fn_accounting_periods_update_guard();

-- [6] chart_of_accounts_insert_guard
CREATE OR REPLACE FUNCTION fn_chart_of_accounts_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM chart_of_accounts p
       WHERE p.id = NEW.parent_id
         AND p.is_group = TRUE
         AND p.account_type = NEW.account_type
         AND p.id <> NEW.id
     ) THEN
    RAISE EXCEPTION 'coa_invalid_parent' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER chart_of_accounts_insert_guard
BEFORE INSERT ON chart_of_accounts
FOR EACH ROW EXECUTE FUNCTION fn_chart_of_accounts_insert_guard();

-- [7] chart_of_accounts_no_delete
CREATE OR REPLACE FUNCTION fn_chart_of_accounts_no_delete()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.system_locked = TRUE
     OR EXISTS (SELECT 1 FROM chart_of_accounts c WHERE c.parent_id = OLD.id)
     OR EXISTS (SELECT 1 FROM journal_entry_lines l WHERE l.account_id = OLD.id) THEN
    RAISE EXCEPTION 'coa_delete_blocked' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER chart_of_accounts_no_delete
BEFORE DELETE ON chart_of_accounts
FOR EACH ROW EXECUTE FUNCTION fn_chart_of_accounts_no_delete();

-- [8] chart_of_accounts_update_guard
CREATE OR REPLACE FUNCTION fn_chart_of_accounts_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (
       OLD.system_locked = TRUE
       AND (
         NEW.id <> OLD.id
         OR NEW.code <> OLD.code
         OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
         OR NEW.account_type <> OLD.account_type
         OR NEW.sub_type <> OLD.sub_type
         OR NEW.normal_balance <> OLD.normal_balance
         OR NEW.entity_scope <> OLD.entity_scope
         OR NEW.is_group <> OLD.is_group
         OR NEW.control_subledger <> OLD.control_subledger
         OR NEW.system_locked <> OLD.system_locked
         OR NEW.active = FALSE
       )
     )
     OR (
       NEW.id <> OLD.id
       OR NEW.account_type <> OLD.account_type
       OR NEW.normal_balance <> OLD.normal_balance
       OR NEW.is_group <> OLD.is_group
       OR NEW.entity_scope <> OLD.entity_scope
       OR NEW.control_subledger <> OLD.control_subledger
     )
     OR (
       NEW.parent_id IS NOT NULL
       AND (
         NEW.parent_id = NEW.id
         OR NOT EXISTS (
           SELECT 1 FROM chart_of_accounts p
           WHERE p.id = NEW.parent_id
             AND p.is_group = TRUE
             AND p.account_type = NEW.account_type
         )
       )
     )
     OR (
       NEW.active = FALSE
       AND EXISTS (
         SELECT 1 FROM journal_entry_lines l
         JOIN journal_entries je ON je.id = l.journal_entry_id
         WHERE l.account_id = OLD.id AND je.status = 'draft'
       )
     ) THEN
    RAISE EXCEPTION 'coa_mutation_blocked' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER chart_of_accounts_update_guard
BEFORE UPDATE ON chart_of_accounts
FOR EACH ROW EXECUTE FUNCTION fn_chart_of_accounts_update_guard();

-- [9] cod_collections_insert_guard
CREATE OR REPLACE FUNCTION fn_cod_collections_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM orders o
       WHERE o.id = NEW.order_id
         AND o.vendor_id = NEW.vendor_id
         AND o.payment_method = 'cod'
         AND o.delivery_method = NEW.delivery_method
         AND o.delivery_status = 'delivered'
         AND o.payment_status IN ('paid', 'partially_refunded')
         AND o.order_status <> 'cancelled'
         AND NEW.expected_amount_paise = o.total_paise
         AND NEW.collected_amount_paise = o.total_paise
         AND NEW.collection_shortage_paise = 0
     )
     OR (
       NEW.delivery_method = 'urmed'
       AND NOT EXISTS (
         SELECT 1 FROM delivery_assignments a
         WHERE a.id = NEW.assignment_id
           AND a.order_id = NEW.order_id
           AND a.agent_id = NEW.agent_id
           AND a.status = 'delivered'
       )
     )
     OR (
       NEW.accounting_mode = 'gl' AND NEW.delivery_method = 'urmed' AND (
         NEW.vendor_journal_entry_id IS NULL
         OR NEW.platform_journal_entry_id IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM journal_entries vj
           WHERE vj.id = NEW.vendor_journal_entry_id
             AND vj.entity_scope = 'vendor'
             AND vj.vendor_id = NEW.vendor_id
             AND vj.status = 'posted'
         )
         OR NOT EXISTS (
           SELECT 1 FROM journal_entries pj
           WHERE pj.id = NEW.platform_journal_entry_id
             AND pj.entity_scope = 'platform'
             AND pj.vendor_id IS NULL
             AND pj.status = 'posted'
         )
       )
     )
     OR (
       NEW.accounting_mode = 'gl' AND NEW.delivery_method IN ('pharmacy', 'pickup') AND (
         NEW.vendor_journal_entry_id IS NULL
         OR NEW.platform_journal_entry_id IS NOT NULL
         OR NOT EXISTS (
           SELECT 1 FROM journal_entries vj
           WHERE vj.id = NEW.vendor_journal_entry_id
             AND vj.entity_scope = 'vendor'
             AND vj.vendor_id = NEW.vendor_id
             AND vj.status = 'posted'
         )
       )
     ) THEN
    RAISE EXCEPTION 'cod_collection_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_collections_insert_guard
BEFORE INSERT ON cod_collections
FOR EACH ROW EXECUTE FUNCTION fn_cod_collections_insert_guard();

-- [10] cod_collections_update_guard
CREATE OR REPLACE FUNCTION fn_cod_collections_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.collection_number <> OLD.collection_number
     OR NEW.order_id <> OLD.order_id
     OR NEW.vendor_id <> OLD.vendor_id
     OR NEW.delivery_method <> OLD.delivery_method
     OR NEW.assignment_id IS DISTINCT FROM OLD.assignment_id
     OR NEW.agent_id IS DISTINCT FROM OLD.agent_id
     OR NEW.collected_by_profile_id <> OLD.collected_by_profile_id
     OR NEW.accounting_mode <> OLD.accounting_mode
     OR NEW.collection_date <> OLD.collection_date
     OR NEW.expected_amount_paise <> OLD.expected_amount_paise
     OR NEW.collected_amount_paise <> OLD.collected_amount_paise
     OR NEW.collection_shortage_paise <> OLD.collection_shortage_paise
     OR NEW.vendor_journal_entry_id IS DISTINCT FROM OLD.vendor_journal_entry_id
     OR NEW.platform_journal_entry_id IS DISTINCT FROM OLD.platform_journal_entry_id
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.collected_at <> OLD.collected_at
     OR OLD.status IN ('verified_settled', 'vendor_self_collected', 'cancelled_reversed')
     OR (
       OLD.status = 'settled_with_shortage'
       AND (
         NEW.status <> 'settled_with_shortage'
         OR NEW.remitted_paise <> OLD.remitted_paise
         OR NEW.verified_paise <> OLD.verified_paise
         OR NEW.shortage_resolved_paise <= OLD.shortage_resolved_paise
         OR NEW.verified_paise + NEW.shortage_resolved_paise > OLD.collected_amount_paise
       )
     )
     OR (OLD.status = 'collected_by_rider' AND NEW.status <> 'remitted_pending_verification')
     OR (
       OLD.status = 'remitted_pending_verification'
       AND NEW.status NOT IN ('collected_by_rider', 'verified_settled', 'settled_with_shortage')
     ) THEN
    RAISE EXCEPTION 'cod_collection_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_collections_update_guard
BEFORE UPDATE ON cod_collections
FOR EACH ROW EXECUTE FUNCTION fn_cod_collections_update_guard();

-- [11] cod_deposit_verifications_insert_guard (Tier D: lock cod_remittances FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_cod_deposit_verifications_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_rem RECORD;
BEGIN
  IF NEW.verified_by_profile_id = NEW.submitted_by_profile_id THEN
    RAISE EXCEPTION 'cod_self_verification_forbidden' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.verified_paise > NEW.expected_paise THEN
    RAISE EXCEPTION 'cod_excess_verification_blocked' USING ERRCODE = 'P0001';
  END IF;

  SELECT r.id, r.status, r.submitted_by_profile_id, r.allocated_amount_paise
  INTO v_rem
  FROM cod_remittances r
  WHERE r.id = NEW.remittance_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_rem.status NOT IN ('submitted', 'under_review')
     OR v_rem.submitted_by_profile_id <> NEW.submitted_by_profile_id
     OR NEW.expected_paise <> v_rem.allocated_amount_paise
     OR NOT EXISTS (
       SELECT 1 FROM account_profiles admin_profile
       WHERE admin_profile.id = NEW.verified_by_profile_id
         AND admin_profile.role = 'admin'
         AND admin_profile.status = 'active'
     )
     OR (NEW.decision = 'verified_matched' AND (
       NEW.verified_paise <> NEW.expected_paise
       OR NEW.variance_paise <> 0
       OR NEW.platform_journal_entry_id IS NULL
     ))
     OR (NEW.decision = 'verified_short' AND (
       NEW.verified_paise >= NEW.expected_paise
       OR NEW.verified_paise < 1
       OR NEW.variance_paise <> NEW.verified_paise - NEW.expected_paise
       OR NEW.platform_journal_entry_id IS NULL
       OR length(btrim(NEW.notes)) < 5
     ))
     OR (NEW.decision = 'rejected' AND (
       NEW.verified_paise <> 0
       OR NEW.platform_journal_entry_id IS NOT NULL
       OR length(btrim(NEW.notes)) < 5
     ))
     OR (
       NEW.platform_journal_entry_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM journal_entries je
         WHERE je.id = NEW.platform_journal_entry_id
           AND je.entity_scope = 'platform'
           AND je.vendor_id IS NULL
           AND je.status = 'posted'
       )
     ) THEN
    RAISE EXCEPTION 'cod_verification_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_deposit_verifications_insert_guard
BEFORE INSERT ON cod_deposit_verifications
FOR EACH ROW EXECUTE FUNCTION fn_cod_deposit_verifications_insert_guard();

-- [12] cod_discrepancies_insert_guard (Tier D: lock cod_remittances FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_cod_discrepancies_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_rem RECORD;
BEGIN
  IF NEW.discrepancy_type <> 'shortage'
     OR NEW.resolution_status <> 'open_under_investigation'
     OR NEW.resolved_paise <> 0 THEN
    RAISE EXCEPTION 'cod_discrepancy_invalid' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.remittance_id IS NOT NULL THEN
    PERFORM 1 FROM cod_remittances r WHERE r.id = NEW.remittance_id FOR UPDATE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM delivery_agents da
    JOIN account_profiles admin_profile ON admin_profile.id = NEW.created_by_profile_id
    JOIN cod_remittances r ON r.id = NEW.remittance_id
    WHERE da.id = NEW.agent_id
      AND r.agent_id = da.id
      AND r.status = 'verified_short'
      AND NEW.amount_paise = ABS(r.variance_paise)
      AND admin_profile.role = 'admin'
      AND admin_profile.status = 'active'
      AND admin_profile.id <> da.profile_id
  ) THEN
    RAISE EXCEPTION 'cod_discrepancy_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_discrepancies_insert_guard
BEFORE INSERT ON cod_discrepancies
FOR EACH ROW EXECUTE FUNCTION fn_cod_discrepancies_insert_guard();

-- [13] cod_discrepancies_update_guard
CREATE OR REPLACE FUNCTION fn_cod_discrepancies_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.discrepancy_number <> OLD.discrepancy_number
     OR NEW.agent_id <> OLD.agent_id
     OR NEW.remittance_id IS DISTINCT FROM OLD.remittance_id
     OR NEW.collection_id IS DISTINCT FROM OLD.collection_id
     OR NEW.discrepancy_type <> OLD.discrepancy_type
     OR NEW.amount_paise <> OLD.amount_paise
     OR NEW.created_by_profile_id <> OLD.created_by_profile_id
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.created_at <> OLD.created_at
     OR OLD.resolved_paise >= OLD.amount_paise
     OR NEW.resolved_paise <= OLD.resolved_paise
     OR NEW.resolved_paise > OLD.amount_paise
     OR NEW.resolution_journal_entry_id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM account_profiles admin_profile
       JOIN delivery_agents da ON da.id = OLD.agent_id
       WHERE admin_profile.id = NEW.approved_by_profile_id
         AND admin_profile.role = 'admin'
         AND admin_profile.status = 'active'
         AND admin_profile.id <> da.profile_id
     )
     OR NOT EXISTS (
       SELECT 1 FROM journal_entries je
       WHERE je.id = NEW.resolution_journal_entry_id
         AND je.entity_scope = 'platform'
         AND je.vendor_id IS NULL
         AND je.status = 'posted'
     ) THEN
    RAISE EXCEPTION 'cod_discrepancy_over_resolved' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_discrepancies_update_guard
BEFORE UPDATE ON cod_discrepancies
FOR EACH ROW EXECUTE FUNCTION fn_cod_discrepancies_update_guard();

-- [14] cod_disc_res_insert_guard (Tier D: lock cod_discrepancies FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_cod_disc_res_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_disc RECORD;
BEGIN
  SELECT d.id, d.agent_id, d.amount_paise, d.resolved_paise
  INTO v_disc
  FROM cod_discrepancies d
  WHERE d.id = NEW.discrepancy_id
  FOR UPDATE;

  IF NOT FOUND
     OR (v_disc.resolved_paise + NEW.amount_paise) > v_disc.amount_paise
     OR NEW.journal_entry_id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM delivery_agents da
       JOIN account_profiles admin_profile ON admin_profile.id = NEW.approved_by_profile_id
       WHERE da.id = v_disc.agent_id
         AND admin_profile.role = 'admin'
         AND admin_profile.status = 'active'
         AND admin_profile.id <> da.profile_id
     )
     OR NOT EXISTS (
       SELECT 1 FROM journal_entries je
       WHERE je.id = NEW.journal_entry_id
         AND je.entity_scope = 'platform'
         AND je.vendor_id IS NULL
         AND je.status = 'posted'
     ) THEN
    RAISE EXCEPTION 'cod_discrepancy_resolution_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_disc_res_insert_guard
BEFORE INSERT ON cod_discrepancy_resolutions
FOR EACH ROW EXECUTE FUNCTION fn_cod_disc_res_insert_guard();

-- [15] cod_remittance_allocations_insert_guard (Tier D: cod_remittances FOR SHARE -> cod_collections FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_cod_remittance_allocations_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_col RECORD;
  v_allocated BIGINT;
BEGIN
  IF NEW.status <> 'active' OR NEW.verified_paise <> 0 THEN
    RAISE EXCEPTION 'cod_over_allocation' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM cod_remittances r WHERE r.id = NEW.remittance_id FOR SHARE;
  SELECT c.* INTO v_col FROM cod_collections c WHERE c.id = NEW.collection_id FOR UPDATE;

  IF NOT FOUND
     OR NOT EXISTS (
       SELECT 1 FROM cod_remittances r
       WHERE r.id = NEW.remittance_id
         AND r.status = 'submitted'
         AND r.agent_id = NEW.agent_id
         AND v_col.agent_id = NEW.agent_id
         AND v_col.delivery_method = 'urmed'
         AND v_col.status = 'collected_by_rider'
         AND NEW.allocated_paise = v_col.collected_amount_paise
     ) THEN
    RAISE EXCEPTION 'cod_over_allocation' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(a.allocated_paise), 0)::bigint
  INTO v_allocated
  FROM cod_remittance_allocations a
  WHERE a.collection_id = NEW.collection_id
    AND a.status IN ('active', 'verified');

  IF (v_allocated + NEW.allocated_paise) > v_col.collected_amount_paise THEN
    RAISE EXCEPTION 'cod_over_allocation' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_remittance_allocations_insert_guard
BEFORE INSERT ON cod_remittance_allocations
FOR EACH ROW EXECUTE FUNCTION fn_cod_remittance_allocations_insert_guard();

-- [16] cod_remittance_allocations_update_guard
CREATE OR REPLACE FUNCTION fn_cod_remittance_allocations_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.remittance_id <> OLD.remittance_id
     OR NEW.collection_id <> OLD.collection_id
     OR NEW.agent_id <> OLD.agent_id
     OR NEW.allocated_paise <> OLD.allocated_paise
     OR OLD.status <> 'active'
     OR NEW.status NOT IN ('verified', 'released_rejected') THEN
    RAISE EXCEPTION 'cod_audit_record_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_remittance_allocations_update_guard
BEFORE UPDATE ON cod_remittance_allocations
FOR EACH ROW EXECUTE FUNCTION fn_cod_remittance_allocations_update_guard();

-- [17] cod_remittances_insert_guard
CREATE OR REPLACE FUNCTION fn_cod_remittances_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'submitted'
     OR NEW.verified_amount_paise <> 0
     OR NEW.variance_paise <> 0
     OR NEW.verification_journal_entry_id IS NOT NULL
     OR NEW.verified_at IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM delivery_agents da
       JOIN account_profiles ap ON ap.id = NEW.submitted_by_profile_id
       WHERE da.id = NEW.agent_id
         AND ap.status = 'active'
         AND ap.id = da.profile_id
         AND ap.role = 'delivery'
     )
     OR (
       NEW.proof_document_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM stored_documents sd
         WHERE sd.id = NEW.proof_document_id
           AND sd.owner_profile_id = NEW.submitted_by_profile_id
           AND sd.purpose = 'cod_deposit_proof'
           AND sd.status = 'active'
       )
     ) THEN
    RAISE EXCEPTION 'cod_remittance_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_remittances_insert_guard
BEFORE INSERT ON cod_remittances
FOR EACH ROW EXECUTE FUNCTION fn_cod_remittances_insert_guard();

-- [18] cod_remittances_update_guard
CREATE OR REPLACE FUNCTION fn_cod_remittances_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.remittance_number <> OLD.remittance_number
     OR NEW.agent_id <> OLD.agent_id
     OR NEW.submitted_by_profile_id <> OLD.submitted_by_profile_id
     OR NEW.submitted_date <> OLD.submitted_date
     OR NEW.deposit_mode <> OLD.deposit_mode
     OR NEW.bank_account_code <> OLD.bank_account_code
     OR NEW.deposit_reference <> OLD.deposit_reference
     OR NEW.proof_document_id IS DISTINCT FROM OLD.proof_document_id
     OR NEW.allocated_amount_paise <> OLD.allocated_amount_paise
     OR NEW.claimed_amount_paise <> OLD.claimed_amount_paise
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.request_fingerprint <> OLD.request_fingerprint
     OR NEW.submitted_at <> OLD.submitted_at
     OR OLD.status IN ('verified_matched', 'verified_short', 'rejected')
     OR (OLD.status = 'submitted' AND NEW.status NOT IN ('under_review', 'verified_matched', 'verified_short', 'rejected'))
     OR (OLD.status = 'under_review' AND NEW.status NOT IN ('verified_matched', 'verified_short', 'rejected'))
     OR (NEW.status = 'rejected' AND (
       length(btrim(NEW.rejection_reason)) < 5
       OR NEW.verified_amount_paise <> 0
       OR NEW.verification_journal_entry_id IS NOT NULL
     ))
     OR (NEW.status IN ('verified_matched', 'verified_short') AND NEW.verification_journal_entry_id IS NULL) THEN
    RAISE EXCEPTION 'cod_remittance_finalized' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER cod_remittances_update_guard
BEFORE UPDATE ON cod_remittances
FOR EACH ROW EXECUTE FUNCTION fn_cod_remittances_update_guard();

-- [19] customer_credit_collections_insert_guard (lock offline_sales FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_customer_credit_collections_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_sale RECORD;
  v_offset BIGINT;
  v_collected BIGINT;
BEGIN
  IF NEW.amount_paise <= 0 OR NEW.status <> 'completed' THEN
    RAISE EXCEPTION 'customer_credit_collection_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT sale.* INTO v_sale FROM offline_sales sale WHERE sale.id = NEW.offline_sale_id FOR UPDATE;
  IF NOT FOUND
     OR v_sale.vendor_id <> NEW.vendor_id
     OR v_sale.payment_mode <> 'credit'
     OR v_sale.customer_profile_id IS DISTINCT FROM NEW.customer_profile_id
     OR NOT EXISTS (
       SELECT 1 FROM offline_sale_events event
       WHERE event.offline_sale_id = v_sale.id AND event.event_type = 'completed'
     ) THEN
    RAISE EXCEPTION 'customer_credit_collection_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(sr.receivable_offset_paise), 0)::bigint
  INTO v_offset
  FROM sales_returns sr
  WHERE sr.vendor_id = NEW.vendor_id
    AND sr.source_type = 'offline'
    AND sr.source_id = v_sale.id
    AND sr.status <> 'cancelled';

  SELECT COALESCE(SUM(c.amount_paise), 0)::bigint
  INTO v_collected
  FROM customer_credit_collections c
  WHERE c.offline_sale_id = v_sale.id
    AND c.vendor_id = NEW.vendor_id
    AND c.status = 'completed';

  IF NEW.amount_paise > GREATEST(0::bigint, v_sale.total_paise - v_offset - v_collected) THEN
    RAISE EXCEPTION 'customer_credit_collection_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER customer_credit_collections_insert_guard
BEFORE INSERT ON customer_credit_collections
FOR EACH ROW EXECUTE FUNCTION fn_customer_credit_collections_insert_guard();

-- [20] delivery_assignment_guard (Tier D: delivery_agents FOR UPDATE -> orders FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_delivery_assignment_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_agent RECORD;
  v_order RECORD;
BEGIN
  SELECT agent.id, agent.availability_status, profile.status AS profile_status
  INTO v_agent
  FROM delivery_agents agent
  JOIN account_profiles profile ON profile.id = agent.profile_id
  WHERE agent.id = NEW.agent_id
  FOR UPDATE OF agent;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'delivery_assignment_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order FROM orders WHERE id = NEW.order_id FOR UPDATE;
  IF NOT FOUND
     OR v_order.delivery_method <> 'urmed'
     OR v_order.delivery_status <> 'ready_for_pickup'
     OR v_order.order_status IN ('completed', 'cancelled')
     OR v_agent.availability_status NOT IN ('available', 'online')
     OR v_agent.profile_status <> 'active'
     OR EXISTS (
       SELECT 1 FROM delivery_assignments active_assignment
       WHERE active_assignment.order_id = v_order.id
         AND active_assignment.status NOT IN ('delivered', 'cancelled')
     ) THEN
    RAISE EXCEPTION 'delivery_assignment_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER delivery_assignment_guard
BEFORE INSERT ON delivery_assignments
FOR EACH ROW EXECUTE FUNCTION fn_delivery_assignment_guard();

-- [21] gst_tax_ledger_insert_guard (native DATE enforces YYYY-MM-DD)
CREATE OR REPLACE FUNCTION fn_gst_tax_ledger_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.document_date IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM journal_entries je
       WHERE je.id = NEW.journal_entry_id
         AND je.status = 'draft'
         AND NEW.vendor_id IS NOT DISTINCT FROM je.vendor_id
     ) THEN
    RAISE EXCEPTION 'gst_tax_ledger_not_draft' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER gst_tax_ledger_insert_guard
BEFORE INSERT ON gst_tax_ledger
FOR EACH ROW EXECUTE FUNCTION fn_gst_tax_ledger_insert_guard();

-- [22] gst_tax_ledger_no_delete
CREATE OR REPLACE FUNCTION fn_gst_tax_ledger_no_delete()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM journal_entries je
    WHERE je.id = OLD.journal_entry_id AND je.status <> 'draft'
  ) THEN
    RAISE EXCEPTION 'gst_tax_ledger_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER gst_tax_ledger_no_delete
BEFORE DELETE ON gst_tax_ledger
FOR EACH ROW EXECUTE FUNCTION fn_gst_tax_ledger_no_delete();

-- [23] gst_tax_ledger_no_update
CREATE OR REPLACE FUNCTION fn_gst_tax_ledger_no_update()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM journal_entries je
    WHERE je.id = OLD.journal_entry_id AND je.status <> 'draft'
  ) THEN
    RAISE EXCEPTION 'gst_tax_ledger_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER gst_tax_ledger_no_update
BEFORE UPDATE ON gst_tax_ledger
FOR EACH ROW EXECUTE FUNCTION fn_gst_tax_ledger_no_update();

-- [24] inventory_adjustment_insert_guard (lock pharmacy_inventory FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_inventory_adjustment_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_inv RECORD;
BEGIN
  SELECT vendor_id, quantity, reserved_quantity
  INTO v_inv
  FROM pharmacy_inventory
  WHERE id = NEW.inventory_id
  FOR UPDATE;

  IF NEW.vendor_id <> COALESCE(v_inv.vendor_id, -1)
     OR NEW.expected_quantity <> COALESCE(v_inv.quantity, -1)
     OR NEW.reserved_quantity_snapshot <> COALESCE(v_inv.reserved_quantity, -1)
     OR NEW.balance_after < NEW.reserved_quantity_snapshot
     OR NOT EXISTS (
       SELECT 1 FROM inventory_adjustment_reason_codes reason
       WHERE reason.code = NEW.reason_code
         AND reason.active = TRUE
         AND reason.label = NEW.reason_label
         AND (
           reason.direction = 'both'
           OR (reason.direction = 'increase' AND NEW.quantity_delta > 0)
           OR (reason.direction = 'decrease' AND NEW.quantity_delta < 0)
         )
         AND (reason.requires_notes = FALSE OR length(btrim(NEW.notes)) >= 5)
     )
     OR (NEW.source_type = 'manual' AND NEW.reason_code = 'cycle_count_variance')
     OR (NEW.source_type = 'cycle_count' AND (
       NEW.reason_code <> 'cycle_count_variance'
       OR NEW.source_id IS NULL
       OR NEW.source_id NOT IN (
         SELECT session.id FROM inventory_count_sessions session
         WHERE session.vendor_id = NEW.vendor_id AND session.status = 'completed'
       )
     )) THEN
    RAISE EXCEPTION 'inventory_adjustment_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_adjustment_insert_guard
BEFORE INSERT ON inventory_adjustments
FOR EACH ROW EXECUTE FUNCTION fn_inventory_adjustment_insert_guard();

-- [25] inventory_count_line_insert_guard (lock pharmacy_inventory FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_inventory_count_line_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_inv RECORD;
  v_sess_vendor BIGINT;
BEGIN
  SELECT vendor_id, quantity, reserved_quantity
  INTO v_inv
  FROM pharmacy_inventory
  WHERE id = NEW.inventory_id
  FOR UPDATE;

  SELECT vendor_id INTO v_sess_vendor
  FROM inventory_count_sessions
  WHERE id = NEW.count_session_id;

  IF COALESCE(v_inv.vendor_id, -1) <> COALESCE(v_sess_vendor, -2)
     OR NEW.expected_quantity <> COALESCE(v_inv.quantity, -1)
     OR NEW.reserved_quantity_snapshot <> COALESCE(v_inv.reserved_quantity, -1)
     OR NEW.counted_quantity < NEW.reserved_quantity_snapshot THEN
    RAISE EXCEPTION 'inventory_count_stale' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_count_line_insert_guard
BEFORE INSERT ON inventory_count_lines
FOR EACH ROW EXECUTE FUNCTION fn_inventory_count_line_insert_guard();

-- [26] inventory_reservation_commit_guard
CREATE OR REPLACE FUNCTION fn_inventory_reservation_commit_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'active' AND NEW.status = 'committed' AND (
    OLD.expires_at <= NOW()
    OR NEW.committed_at IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM pharmacy_inventory inventory
      WHERE inventory.id = OLD.inventory_id
        AND inventory.vendor_id = OLD.vendor_id
        AND inventory.quantity >= OLD.quantity
        AND inventory.free_quantity >= OLD.free_quantity
        AND inventory.reserved_quantity >= OLD.quantity
        AND inventory.reserved_free_quantity >= OLD.free_quantity
        AND (inventory.quantity - inventory.free_quantity) >= OLD.paid_quantity
        AND (inventory.reserved_quantity - inventory.reserved_free_quantity) >= OLD.paid_quantity
    )
  ) THEN
    RAISE EXCEPTION 'reservation_expired_or_stock_unavailable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_reservation_commit_guard
BEFORE UPDATE OF status ON inventory_reservations
FOR EACH ROW EXECUTE FUNCTION fn_inventory_reservation_commit_guard();

-- [27] inventory_reservation_identity_guard
CREATE OR REPLACE FUNCTION fn_inventory_reservation_identity_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.order_id <> OLD.order_id
     OR NEW.order_item_id <> OLD.order_item_id
     OR NEW.vendor_id <> OLD.vendor_id
     OR NEW.inventory_id <> OLD.inventory_id
     OR NEW.quantity <> OLD.quantity
     OR NEW.paid_quantity <> OLD.paid_quantity
     OR NEW.free_quantity <> OLD.free_quantity THEN
    RAISE EXCEPTION 'reservation_identity_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_reservation_identity_guard
BEFORE UPDATE ON inventory_reservations
FOR EACH ROW EXECUTE FUNCTION fn_inventory_reservation_identity_guard();

-- [28] inventory_reservation_insert_guard
CREATE OR REPLACE FUNCTION fn_inventory_reservation_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'active'
     OR NEW.quantity < 1
     OR NEW.paid_quantity < 0
     OR NEW.free_quantity < 0
     OR (NEW.paid_quantity + NEW.free_quantity) <> NEW.quantity
     OR NEW.expires_at <= NOW()
     OR NOT EXISTS (
       SELECT 1 FROM orders current_order
       JOIN order_items item ON item.id = NEW.order_item_id AND item.order_id = current_order.id
       JOIN pharmacy_inventory inventory ON inventory.id = item.inventory_id
       WHERE current_order.id = NEW.order_id
         AND current_order.vendor_id = NEW.vendor_id
         AND current_order.payment_method = 'online'
         AND current_order.inventory_status = 'reserved'
         AND current_order.order_status <> 'cancelled'
         AND current_order.reservation_expires_at = NEW.expires_at
         AND item.inventory_id = NEW.inventory_id
         AND item.quantity = NEW.quantity
         AND item.paid_quantity = NEW.paid_quantity
         AND item.free_quantity = NEW.free_quantity
         AND item.cost_paise = NEW.paid_quantity::bigint * COALESCE(inventory.purchase_price_paise, 0)
         AND inventory.vendor_id = NEW.vendor_id
         AND (inventory.quantity - inventory.reserved_quantity) >= NEW.quantity
         AND (inventory.free_quantity - inventory.reserved_free_quantity) >= NEW.free_quantity
         AND ((inventory.quantity - inventory.free_quantity) - (inventory.reserved_quantity - inventory.reserved_free_quantity)) >= NEW.paid_quantity
     ) THEN
    RAISE EXCEPTION 'reservation_stock_unavailable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_reservation_insert_guard
BEFORE INSERT ON inventory_reservations
FOR EACH ROW EXECUTE FUNCTION fn_inventory_reservation_insert_guard();

-- [29] inventory_reservation_transition_guard
CREATE OR REPLACE FUNCTION fn_inventory_reservation_transition_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status
     AND (
       OLD.status <> 'active'
       OR NEW.status NOT IN ('committed', 'released', 'expired')
       OR (NEW.status IN ('released', 'expired') AND NEW.released_at IS NULL)
     ) THEN
    RAISE EXCEPTION 'reservation_invalid_transition' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_reservation_transition_guard
BEFORE UPDATE OF status ON inventory_reservations
FOR EACH ROW EXECUTE FUNCTION fn_inventory_reservation_transition_guard();

-- [30] journal_entries_insert_guard (Tier F: accounting_periods FOR UPDATE -> reverses_journal_id FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_journal_entries_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_period RECORD;
  v_target RECORD;
BEGIN
  IF NEW.status <> 'draft'
     OR NEW.total_debit_paise <> 0
     OR NEW.total_credit_paise <> 0
     OR NEW.posted_by_profile_id IS NOT NULL
     OR NEW.posted_at IS NOT NULL
     OR NEW.reversed_by_journal_id IS NOT NULL THEN
    RAISE EXCEPTION 'journal_entry_draft_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_period FROM accounting_periods p WHERE p.id = NEW.period_id FOR UPDATE;
  IF NOT FOUND
     OR v_period.entity_scope <> NEW.entity_scope
     OR v_period.vendor_id IS DISTINCT FROM NEW.vendor_id
     OR NEW.entry_date < v_period.start_date
     OR NEW.entry_date > v_period.end_date
     OR v_period.status = 'closed'
     OR (v_period.status = 'soft_closed' AND NEW.entry_type = 'system_posting') THEN
    RAISE EXCEPTION 'journal_entry_draft_invalid' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.entry_type = 'reversal' THEN
    IF NEW.reverses_journal_id IS NULL THEN
      RAISE EXCEPTION 'journal_entry_draft_invalid' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_target FROM journal_entries target WHERE target.id = NEW.reverses_journal_id FOR UPDATE;
    IF NOT FOUND
       OR v_target.status <> 'posted'
       OR v_target.reversed_by_journal_id IS NOT NULL
       OR v_target.entity_scope <> NEW.entity_scope
       OR v_target.vendor_id IS DISTINCT FROM NEW.vendor_id THEN
      RAISE EXCEPTION 'journal_entry_draft_invalid' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.reverses_journal_id IS NOT NULL THEN
    RAISE EXCEPTION 'journal_entry_draft_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_entries_insert_guard
BEFORE INSERT ON journal_entries
FOR EACH ROW EXECUTE FUNCTION fn_journal_entries_insert_guard();

-- [31] journal_entries_no_delete
CREATE OR REPLACE FUNCTION fn_journal_entries_no_delete()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'journal_entry_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER journal_entries_no_delete
BEFORE DELETE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION fn_journal_entries_no_delete();

-- [32] journal_entries_no_update
CREATE OR REPLACE FUNCTION fn_journal_entries_no_update()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft'
     AND NOT (
       OLD.status = 'posted'
       AND NEW.status = 'reversed'
       AND OLD.reversed_by_journal_id IS NULL
       AND NEW.reversed_by_journal_id IS NOT NULL
       AND NEW.id = OLD.id
       AND NEW.journal_number = OLD.journal_number
       AND NEW.entity_scope = OLD.entity_scope
       AND NEW.vendor_id IS NOT DISTINCT FROM OLD.vendor_id
       AND NEW.period_id = OLD.period_id
       AND NEW.entry_date = OLD.entry_date
       AND NEW.entry_type = OLD.entry_type
       AND NEW.idempotency_key = OLD.idempotency_key
       AND NEW.request_fingerprint = OLD.request_fingerprint
       AND NEW.narration = OLD.narration
       AND NEW.total_debit_paise = OLD.total_debit_paise
       AND NEW.total_credit_paise = OLD.total_credit_paise
       AND NEW.reverses_journal_id IS NOT DISTINCT FROM OLD.reverses_journal_id
       AND NEW.created_by_profile_id = OLD.created_by_profile_id
       AND NEW.posted_by_profile_id IS NOT DISTINCT FROM OLD.posted_by_profile_id
       AND NEW.posted_at IS NOT DISTINCT FROM OLD.posted_at
       AND NEW.created_at = OLD.created_at
       AND EXISTS (
         SELECT 1 FROM journal_entries rev
         WHERE rev.id = NEW.reversed_by_journal_id
           AND rev.reverses_journal_id = OLD.id
           AND rev.status = 'posted'
           AND rev.entry_type = 'reversal'
       )
     ) THEN
    RAISE EXCEPTION 'journal_entry_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_entries_no_update
BEFORE UPDATE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION fn_journal_entries_no_update();

-- [33] journal_entries_post_guard (Tier F: lock accounting_periods FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_journal_entries_post_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_period RECORD;
  v_line_count BIGINT;
  v_sum_debit BIGINT;
  v_sum_credit BIGINT;
BEGIN
  IF OLD.status = 'draft' AND NEW.status = 'posted' THEN
    IF NEW.id <> OLD.id
       OR NEW.journal_number <> OLD.journal_number
       OR NEW.entity_scope <> OLD.entity_scope
       OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
       OR NEW.entry_type <> OLD.entry_type
       OR NEW.idempotency_key <> OLD.idempotency_key
       OR NEW.reverses_journal_id IS DISTINCT FROM OLD.reverses_journal_id
       OR NEW.reversed_by_journal_id IS NOT NULL
       OR NEW.posted_by_profile_id IS NULL
       OR NEW.posted_at IS NULL
       OR NEW.total_debit_paise <= 0
       OR NEW.total_debit_paise <> NEW.total_credit_paise THEN
      RAISE EXCEPTION 'journal_entry_post_invalid' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_period FROM accounting_periods p WHERE p.id = NEW.period_id FOR UPDATE;
    IF NOT FOUND
       OR v_period.entity_scope <> NEW.entity_scope
       OR v_period.vendor_id IS DISTINCT FROM NEW.vendor_id
       OR NEW.entry_date < v_period.start_date
       OR NEW.entry_date > v_period.end_date
       OR v_period.status = 'closed'
       OR (v_period.status = 'soft_closed' AND NEW.entry_type = 'system_posting') THEN
      RAISE EXCEPTION 'journal_entry_post_invalid' USING ERRCODE = 'P0001';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM journal_entry_sources s WHERE s.journal_entry_id = NEW.id) THEN
      RAISE EXCEPTION 'journal_entry_post_invalid' USING ERRCODE = 'P0001';
    END IF;

    SELECT COUNT(*)::bigint, COALESCE(SUM(l.debit_paise), 0)::bigint, COALESCE(SUM(l.credit_paise), 0)::bigint
    INTO v_line_count, v_sum_debit, v_sum_credit
    FROM journal_entry_lines l
    WHERE l.journal_entry_id = NEW.id;

    IF v_line_count < 2
       OR NEW.total_debit_paise <> v_sum_debit
       OR NEW.total_credit_paise <> v_sum_credit
       OR EXISTS (
         SELECT 1 FROM journal_entry_lines l
         JOIN chart_of_accounts coa ON coa.id = l.account_id
         WHERE l.journal_entry_id = NEW.id
           AND (
             coa.active = FALSE
             OR coa.is_group = TRUE
             OR l.vendor_id IS DISTINCT FROM NEW.vendor_id
             OR l.entry_date <> NEW.entry_date
           )
       ) THEN
      RAISE EXCEPTION 'journal_entry_post_invalid' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_entries_post_guard
BEFORE UPDATE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION fn_journal_entries_post_guard();

-- [34] journal_entry_lines_insert_guard
CREATE OR REPLACE FUNCTION fn_journal_entry_lines_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM journal_entries je
    JOIN chart_of_accounts coa ON coa.id = NEW.account_id
    WHERE je.id = NEW.journal_entry_id
      AND je.status = 'draft'
      AND NEW.vendor_id IS NOT DISTINCT FROM je.vendor_id
      AND NEW.entry_date = je.entry_date
      AND coa.active = TRUE
      AND coa.is_group = FALSE
      AND (
        (je.entity_scope = 'vendor' AND coa.entity_scope IN ('vendor', 'both'))
        OR (je.entity_scope = 'platform' AND coa.entity_scope IN ('platform', 'both'))
      )
      AND (
        coa.control_subledger NOT IN ('customer_ar', 'supplier_ap', 'cod_rider')
        OR (coa.control_subledger = 'customer_ar' AND NEW.party_type = 'customer' AND NEW.party_id IS NOT NULL AND NEW.party_id > 0)
        OR (coa.control_subledger = 'supplier_ap' AND NEW.party_type = 'supplier' AND NEW.party_id IS NOT NULL AND NEW.party_id > 0)
        OR (coa.control_subledger = 'cod_rider' AND NEW.party_type = 'rider' AND NEW.party_id IS NOT NULL AND NEW.party_id > 0)
      )
  ) THEN
    RAISE EXCEPTION 'journal_entry_line_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_entry_lines_insert_guard
BEFORE INSERT ON journal_entry_lines
FOR EACH ROW EXECUTE FUNCTION fn_journal_entry_lines_insert_guard();

-- [35] journal_entry_lines_no_delete
CREATE OR REPLACE FUNCTION fn_journal_entry_lines_no_delete()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM journal_entries je
    WHERE je.id = OLD.journal_entry_id AND je.status <> 'draft'
  ) THEN
    RAISE EXCEPTION 'journal_entry_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER journal_entry_lines_no_delete
BEFORE DELETE ON journal_entry_lines
FOR EACH ROW EXECUTE FUNCTION fn_journal_entry_lines_no_delete();

-- [36] journal_entry_lines_no_update
CREATE OR REPLACE FUNCTION fn_journal_entry_lines_no_update()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM journal_entries je
    WHERE je.id = OLD.journal_entry_id AND je.status <> 'draft'
  ) THEN
    RAISE EXCEPTION 'journal_entry_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_entry_lines_no_update
BEFORE UPDATE ON journal_entry_lines
FOR EACH ROW EXECUTE FUNCTION fn_journal_entry_lines_no_update();

-- [37] journal_entry_sources_insert_guard
CREATE OR REPLACE FUNCTION fn_journal_entry_sources_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM journal_entries je
    WHERE je.id = NEW.journal_entry_id AND je.status = 'draft'
  ) THEN
    RAISE EXCEPTION 'journal_entry_source_not_draft' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_entry_sources_insert_guard
BEFORE INSERT ON journal_entry_sources
FOR EACH ROW EXECUTE FUNCTION fn_journal_entry_sources_insert_guard();

-- [38] journal_entry_sources_no_delete
CREATE OR REPLACE FUNCTION fn_journal_entry_sources_no_delete()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM journal_entries je
    WHERE je.id = OLD.journal_entry_id AND je.status <> 'draft'
  ) THEN
    RAISE EXCEPTION 'journal_entry_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER journal_entry_sources_no_delete
BEFORE DELETE ON journal_entry_sources
FOR EACH ROW EXECUTE FUNCTION fn_journal_entry_sources_no_delete();

-- [39] journal_entry_sources_no_update
CREATE OR REPLACE FUNCTION fn_journal_entry_sources_no_update()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM journal_entries je
    WHERE je.id = OLD.journal_entry_id AND je.status <> 'draft'
  ) THEN
    RAISE EXCEPTION 'journal_entry_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_entry_sources_no_update
BEFORE UPDATE ON journal_entry_sources
FOR EACH ROW EXECUTE FUNCTION fn_journal_entry_sources_no_update();

-- [40] manufacturer_aliases_insert_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_aliases_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(NEW.alias_name)) < 2
     OR length(btrim(NEW.normalized_alias)) < 2
     OR NEW.provenance NOT IN ('governed_creation', 'rename', 'merge')
     OR NOT EXISTS (
       SELECT 1 FROM manufacturer_canonical_state state
       WHERE state.manufacturer_id = NEW.manufacturer_id AND state.status = 'active'
     )
     OR (NEW.provenance = 'governed_creation' AND (
       NEW.source_manufacturer_id IS NOT NULL OR NOT EXISTS (
         SELECT 1 FROM manufacturer_change_requests request
         JOIN manufacturers manufacturer ON manufacturer.normalized_name = request.normalized_proposed_name
         WHERE request.request_type = 'new' AND request.status = 'approved'
           AND manufacturer.id = NEW.manufacturer_id
           AND manufacturer.name = NEW.alias_name
           AND manufacturer.normalized_name = NEW.normalized_alias
           AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
       )
     ))
     OR (NEW.provenance = 'rename' AND (
       NEW.source_manufacturer_id IS DISTINCT FROM NEW.manufacturer_id OR NOT EXISTS (
         SELECT 1 FROM manufacturer_change_requests request
         WHERE request.request_type = 'rename' AND request.status = 'approved'
           AND request.manufacturer_id = NEW.manufacturer_id
           AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
       )
     ))
     OR (NEW.provenance = 'merge' AND (
       NEW.source_manufacturer_id IS NULL OR NEW.source_manufacturer_id = NEW.manufacturer_id
       OR NOT EXISTS (
         SELECT 1 FROM manufacturer_change_requests request
         WHERE request.request_type = 'merge' AND request.status = 'approved'
           AND request.manufacturer_id = NEW.source_manufacturer_id
           AND request.target_manufacturer_id = NEW.manufacturer_id
           AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
       )
     )) THEN
    RAISE EXCEPTION 'manufacturer_alias_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_aliases_insert_guard
BEFORE INSERT ON manufacturer_aliases
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_aliases_insert_guard();

-- [41] manufacturer_aliases_update_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_aliases_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.alias_name <> OLD.alias_name
     OR NEW.normalized_alias <> OLD.normalized_alias
     OR NEW.provenance <> OLD.provenance
     OR NEW.created_by_profile_id IS DISTINCT FROM OLD.created_by_profile_id
     OR NEW.created_at <> OLD.created_at
     OR NEW.manufacturer_id = OLD.manufacturer_id
     OR NOT EXISTS (
       SELECT 1 FROM manufacturer_canonical_state state
       WHERE state.manufacturer_id = NEW.manufacturer_id AND state.status = 'active'
     )
     OR NOT EXISTS (
       SELECT 1 FROM manufacturer_change_requests request
       WHERE request.request_type = 'merge' AND request.status = 'approved'
         AND request.manufacturer_id = OLD.manufacturer_id
         AND request.target_manufacturer_id = NEW.manufacturer_id
         AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
     )
     OR COALESCE(NEW.source_manufacturer_id, -1) <> COALESCE(OLD.source_manufacturer_id, OLD.manufacturer_id) THEN
    RAISE EXCEPTION 'manufacturer_alias_redirect_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_aliases_update_guard
BEFORE UPDATE ON manufacturer_aliases
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_aliases_update_guard();

-- [42] manufacturer_state_insert_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_state_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'active'
     OR NEW.merged_into_manufacturer_id IS NOT NULL
     OR NEW.version <> 1
     OR NEW.source <> 'governed_creation'
     OR NOT EXISTS (
       SELECT 1 FROM manufacturer_change_requests request
       JOIN manufacturers manufacturer ON manufacturer.normalized_name = request.normalized_proposed_name
       WHERE request.request_type = 'new' AND request.status = 'approved'
         AND request.manufacturer_id IS NULL AND manufacturer.id = NEW.manufacturer_id
         AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
     ) THEN
    RAISE EXCEPTION 'manufacturer_state_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_state_insert_guard
BEFORE INSERT ON manufacturer_canonical_state
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_state_insert_guard();

-- [43] manufacturer_state_update_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_state_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.manufacturer_id <> OLD.manufacturer_id
     OR NEW.source <> OLD.source
     OR NEW.version <> OLD.version + 1
     OR NOT (
       (OLD.status = 'active' AND NEW.status = 'active' AND NEW.merged_into_manufacturer_id IS NULL
         AND EXISTS (
           SELECT 1 FROM manufacturer_change_requests request
           WHERE request.request_type = 'rename' AND request.status = 'approved'
             AND request.manufacturer_id = OLD.manufacturer_id
             AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
             AND request.proposed_name = (SELECT manufacturer.name FROM manufacturers manufacturer WHERE manufacturer.id = OLD.manufacturer_id)
             AND request.normalized_proposed_name = (SELECT manufacturer.normalized_name FROM manufacturers manufacturer WHERE manufacturer.id = OLD.manufacturer_id)
         ))
       OR (OLD.status = 'active' AND NEW.status = 'merged'
         AND NEW.merged_into_manufacturer_id IS NOT NULL
         AND NEW.merged_into_manufacturer_id <> NEW.manufacturer_id
         AND EXISTS (
           SELECT 1 FROM manufacturer_canonical_state target
           WHERE target.manufacturer_id = NEW.merged_into_manufacturer_id AND target.status = 'active'
         )
         AND EXISTS (
           SELECT 1 FROM manufacturer_change_requests request
           WHERE request.request_type = 'merge' AND request.status = 'approved'
             AND request.manufacturer_id = OLD.manufacturer_id
             AND request.target_manufacturer_id = NEW.merged_into_manufacturer_id
             AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
         ))
       OR (OLD.status = 'merged' AND NEW.status = 'merged'
         AND NEW.merged_into_manufacturer_id IS NOT NULL
         AND NEW.merged_into_manufacturer_id <> NEW.manufacturer_id
         AND EXISTS (
           SELECT 1 FROM manufacturer_canonical_state target
           WHERE target.manufacturer_id = NEW.merged_into_manufacturer_id AND target.status = 'active'
         )
         AND EXISTS (
           SELECT 1 FROM manufacturer_change_requests request
           WHERE request.request_type = 'merge' AND request.status = 'approved'
             AND request.manufacturer_id = OLD.merged_into_manufacturer_id
             AND request.target_manufacturer_id = NEW.merged_into_manufacturer_id
             AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
         ))
     ) THEN
    RAISE EXCEPTION 'manufacturer_state_transition_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_state_update_guard
BEFORE UPDATE ON manufacturer_canonical_state
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_state_update_guard();

-- [44] manufacturer_requests_insert_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_requests_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'pending'
     OR NEW.reviewed_by_profile_id IS NOT NULL
     OR NEW.reviewed_at IS NOT NULL
     OR btrim(NEW.review_reason) <> ''
     OR NEW.version <> 1
     OR NEW.request_type NOT IN ('new', 'rename', 'merge')
     OR (NEW.request_type = 'new' AND (
       NEW.manufacturer_id IS NOT NULL OR NEW.target_manufacturer_id IS NOT NULL
       OR length(btrim(NEW.proposed_name)) < 2 OR length(btrim(NEW.normalized_proposed_name)) < 2
     ))
     OR (NEW.request_type = 'rename' AND (
       NEW.manufacturer_id IS NULL OR NEW.target_manufacturer_id IS NOT NULL
       OR length(btrim(NEW.proposed_name)) < 2 OR length(btrim(NEW.normalized_proposed_name)) < 2
       OR NOT EXISTS (
         SELECT 1 FROM manufacturer_canonical_state state
         WHERE state.manufacturer_id = NEW.manufacturer_id AND state.status = 'active'
       )
     ))
     OR (NEW.request_type = 'merge' AND (
       NEW.manufacturer_id IS NULL OR NEW.target_manufacturer_id IS NULL
       OR NEW.manufacturer_id = NEW.target_manufacturer_id
       OR btrim(NEW.proposed_name) <> '' OR btrim(NEW.normalized_proposed_name) <> ''
       OR NOT EXISTS (
         SELECT 1 FROM manufacturer_canonical_state source
         WHERE source.manufacturer_id = NEW.manufacturer_id AND source.status = 'active'
       )
       OR NOT EXISTS (
         SELECT 1 FROM manufacturer_canonical_state target
         WHERE target.manufacturer_id = NEW.target_manufacturer_id AND target.status = 'active'
       )
     )) THEN
    RAISE EXCEPTION 'manufacturer_request_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_requests_insert_guard
BEFORE INSERT ON manufacturer_change_requests
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_requests_insert_guard();

-- [45] manufacturer_requests_update_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_requests_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.request_type <> OLD.request_type
     OR NEW.submitted_vendor_id <> OLD.submitted_vendor_id
     OR NEW.created_by_profile_id <> OLD.created_by_profile_id
     OR NEW.manufacturer_id IS DISTINCT FROM OLD.manufacturer_id
     OR NEW.target_manufacturer_id IS DISTINCT FROM OLD.target_manufacturer_id
     OR NEW.proposed_name <> OLD.proposed_name
     OR NEW.normalized_proposed_name <> OLD.normalized_proposed_name
     OR OLD.status <> 'pending'
     OR NEW.status NOT IN ('approved', 'rejected', 'withdrawn')
     OR NEW.version <> OLD.version + 1
     OR NEW.reviewed_by_profile_id IS NULL
     OR NEW.reviewed_at IS NULL
     OR length(btrim(NEW.review_reason)) < 5
     OR (NEW.status IN ('approved', 'rejected') AND NOT EXISTS (
       SELECT 1 FROM account_profiles reviewer
       WHERE reviewer.id = NEW.reviewed_by_profile_id
         AND reviewer.role = 'admin'
         AND reviewer.status = 'active'
     ))
     OR (NEW.status = 'withdrawn' AND NOT EXISTS (
       SELECT 1 FROM vendors vendor
       JOIN account_profiles reviewer ON reviewer.id = NEW.reviewed_by_profile_id
       WHERE vendor.id = NEW.submitted_vendor_id
         AND reviewer.status = 'active'
         AND (
           vendor.profile_id = NEW.reviewed_by_profile_id
           OR EXISTS (
             SELECT 1 FROM vendor_staff staff
             WHERE staff.vendor_id = vendor.id
               AND staff.profile_id = NEW.reviewed_by_profile_id
               AND staff.status = 'active'
           )
         )
     ))
     OR (NEW.status = 'approved' AND NEW.request_type = 'new' AND (
       EXISTS (SELECT 1 FROM manufacturers manufacturer WHERE manufacturer.normalized_name = NEW.normalized_proposed_name)
       OR EXISTS (SELECT 1 FROM manufacturer_aliases alias WHERE alias.normalized_alias = NEW.normalized_proposed_name)
     ))
     OR (NEW.status = 'approved' AND NEW.request_type = 'rename' AND (
       EXISTS (
         SELECT 1 FROM manufacturers manufacturer
         WHERE manufacturer.normalized_name = NEW.normalized_proposed_name
           AND manufacturer.id <> NEW.manufacturer_id
       )
       OR EXISTS (
         SELECT 1 FROM manufacturer_aliases alias
         WHERE alias.normalized_alias = NEW.normalized_proposed_name
           AND alias.manufacturer_id <> NEW.manufacturer_id
       )
     ))
     OR (NEW.status = 'approved' AND NEW.request_type IN ('rename', 'merge') AND NOT EXISTS (
       SELECT 1 FROM manufacturer_canonical_state source
       WHERE source.manufacturer_id = NEW.manufacturer_id AND source.status = 'active'
     ))
     OR (NEW.status = 'approved' AND NEW.request_type = 'merge' AND NOT EXISTS (
       SELECT 1 FROM manufacturer_canonical_state target
       WHERE target.manufacturer_id = NEW.target_manufacturer_id AND target.status = 'active'
     )) THEN
    RAISE EXCEPTION 'manufacturer_request_lifecycle_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_requests_update_guard
BEFORE UPDATE ON manufacturer_change_requests
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_requests_update_guard();

-- ===========================================================================
-- CATEGORY 4: 86 CONDITIONAL GUARD TRIGGERS (46..86)
-- ===========================================================================

-- [46] manufacturer_events_insert_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_events_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM manufacturer_change_requests request
    WHERE request.id = NEW.request_id
      AND request.reviewed_by_profile_id = NEW.actor_profile_id
      AND (
        (NEW.event_type = 'approved_new' AND request.request_type = 'new' AND request.status = 'approved'
          AND NEW.manufacturer_id = (
            SELECT manufacturer.id FROM manufacturers manufacturer
            WHERE manufacturer.normalized_name = request.normalized_proposed_name
          )
          AND NEW.target_manufacturer_id IS NULL)
        OR (NEW.event_type = 'approved_rename' AND request.request_type = 'rename' AND request.status = 'approved'
          AND NEW.manufacturer_id = request.manufacturer_id
          AND NEW.target_manufacturer_id IS NULL)
        OR (NEW.event_type = 'approved_merge' AND request.request_type = 'merge' AND request.status = 'approved'
          AND NEW.manufacturer_id = request.manufacturer_id
          AND NEW.target_manufacturer_id = request.target_manufacturer_id)
        OR (NEW.event_type = 'rejected' AND request.status = 'rejected')
        OR (NEW.event_type = 'withdrawn' AND request.status = 'withdrawn')
      )
  ) THEN
    RAISE EXCEPTION 'manufacturer_event_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_events_insert_guard
BEFORE INSERT ON manufacturer_governance_events
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_events_insert_guard();

-- [47] manufacturer_insert_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM manufacturer_change_requests request
    WHERE request.request_type = 'new' AND request.status = 'approved'
      AND request.reviewed_by_profile_id IS NOT NULL
      AND request.proposed_name = NEW.name
      AND request.normalized_proposed_name = NEW.normalized_name
      AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
  ) THEN
    RAISE EXCEPTION 'manufacturer_governance_required' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_insert_guard
BEFORE INSERT ON manufacturers
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_insert_guard();

-- [48] manufacturer_update_guard
CREATE OR REPLACE FUNCTION fn_manufacturer_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id OR NOT EXISTS (
    SELECT 1 FROM manufacturer_change_requests request
    WHERE request.request_type = 'rename' AND request.status = 'approved'
      AND request.reviewed_by_profile_id IS NOT NULL
      AND request.manufacturer_id = OLD.id
      AND request.proposed_name = NEW.name
      AND request.normalized_proposed_name = NEW.normalized_name
      AND NOT EXISTS (SELECT 1 FROM manufacturer_governance_events event WHERE event.request_id = request.id)
  ) THEN
    RAISE EXCEPTION 'manufacturer_governance_required' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER manufacturer_update_guard
BEFORE UPDATE ON manufacturers
FOR EACH ROW EXECUTE FUNCTION fn_manufacturer_update_guard();

-- [49] notification_preferences_update_guard
CREATE OR REPLACE FUNCTION fn_notification_preferences_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.profile_id <> OLD.profile_id
     OR NEW.category <> OLD.category
     OR (NEW.category IN ('transactional', 'safety') AND NEW.in_app_enabled <> TRUE)
     OR NEW.sms_enabled <> FALSE
     OR NEW.version <> OLD.version + 1
     OR length(btrim(NEW.time_zone)) < 3
     OR length(NEW.time_zone) > 64 THEN
    RAISE EXCEPTION 'invalid notification preference transition' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notification_preferences_update_guard
BEFORE UPDATE ON notification_preferences
FOR EACH ROW EXECUTE FUNCTION fn_notification_preferences_update_guard();

-- [50] notifications_lifecycle_update_guard
CREATE OR REPLACE FUNCTION fn_notifications_lifecycle_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.lifecycle_status NOT IN ('unread', 'read', 'acknowledged', 'snoozed', 'resolved')
     OR NEW.lifecycle_version <> OLD.lifecycle_version + 1
     OR NOT (
       (OLD.lifecycle_status = 'unread' AND NEW.lifecycle_status IN ('read', 'acknowledged', 'snoozed', 'resolved'))
       OR (OLD.lifecycle_status = 'read' AND NEW.lifecycle_status IN ('acknowledged', 'snoozed', 'resolved'))
       OR (OLD.lifecycle_status = 'acknowledged' AND NEW.lifecycle_status IN ('snoozed', 'resolved'))
       OR (OLD.lifecycle_status = 'snoozed' AND NEW.lifecycle_status IN ('snoozed', 'acknowledged', 'resolved'))
     )
     OR (OLD.lifecycle_status = 'resolved' AND (
       NEW.lifecycle_status <> OLD.lifecycle_status
       OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at
       OR NEW.resolution_reason <> OLD.resolution_reason
     ))
     OR (NEW.lifecycle_status = 'snoozed' AND NEW.snoozed_until IS NULL)
     OR (NEW.lifecycle_status = 'resolved' AND (NEW.resolved_at IS NULL OR length(btrim(NEW.resolution_reason)) < 5))
     OR (NEW.lifecycle_status <> 'resolved' AND (NEW.resolved_at IS NOT NULL OR length(btrim(NEW.resolution_reason)) > 0)) THEN
    RAISE EXCEPTION 'invalid notification lifecycle transition' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER notifications_lifecycle_update_guard
BEFORE UPDATE OF lifecycle_status, acknowledged_at, snoozed_until, resolved_at, resolution_reason, lifecycle_version ON notifications
FOR EACH ROW EXECUTE FUNCTION fn_notifications_lifecycle_update_guard();

-- [51] offline_prescription_items_guard
CREATE OR REPLACE FUNCTION fn_offline_prescription_items_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quantity_requested <= 0 OR NOT EXISTS (
    SELECT 1 FROM offline_prescriptions capture
    JOIN products product ON product.id = NEW.product_id
    WHERE capture.id = NEW.offline_prescription_id
      AND capture.status = 'uploaded'
      AND product.active = TRUE
      AND product.governance_status = 'approved'
      AND product.drug_schedule <> 'UNCLASSIFIED'
  ) THEN
    RAISE EXCEPTION 'offline_prescription_item_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER offline_prescription_items_guard
BEFORE INSERT ON offline_prescription_items
FOR EACH ROW EXECUTE FUNCTION fn_offline_prescription_items_guard();

-- [52] offline_prescription_review_items_guard
CREATE OR REPLACE FUNCTION fn_offline_prescription_review_items_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quantity_approved <= 0 OR NOT EXISTS (
    SELECT 1 FROM offline_prescription_reviews review
    JOIN offline_prescription_items requested
      ON requested.offline_prescription_id = review.offline_prescription_id
      AND requested.product_id = NEW.product_id
    WHERE review.id = NEW.review_id
      AND review.decision = 'approved'
      AND NEW.quantity_approved <= requested.quantity_requested
  ) THEN
    RAISE EXCEPTION 'offline_prescription_review_item_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER offline_prescription_review_items_guard
BEFORE INSERT ON offline_prescription_review_items
FOR EACH ROW EXECUTE FUNCTION fn_offline_prescription_review_items_guard();

-- [53] offline_prescription_reviews_guard
CREATE OR REPLACE FUNCTION fn_offline_prescription_reviews_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NEW.decision NOT IN ('approved', 'rejected', 'clarification_required')
     OR (NEW.decision <> 'approved' AND length(btrim(NEW.notes)) < 5)
     OR NOT EXISTS (
       SELECT 1 FROM offline_prescriptions capture
       JOIN pharmacists pharmacist ON pharmacist.id = NEW.pharmacist_id
       JOIN account_profiles pharmacist_profile ON pharmacist_profile.id = pharmacist.profile_id
       WHERE capture.id = NEW.offline_prescription_id
         AND capture.status = 'uploaded'
         AND pharmacist.vendor_id = capture.vendor_id
         AND pharmacist.active = TRUE
         AND pharmacist.verification_status = 'verified'
         AND pharmacist_profile.role = 'vendor'
         AND pharmacist_profile.status = 'active'
         AND pharmacist_profile.email_verified = TRUE
         AND pharmacist_profile.phone_verified = TRUE
         AND (pharmacist.valid_from IS NULL OR pharmacist.valid_from <= v_today)
         AND (pharmacist.valid_until IS NULL OR pharmacist.valid_until >= v_today)
     ) THEN
    RAISE EXCEPTION 'offline_prescription_review_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER offline_prescription_reviews_guard
BEFORE INSERT ON offline_prescription_reviews
FOR EACH ROW EXECUTE FUNCTION fn_offline_prescription_reviews_guard();

-- [54] offline_prescriptions_insert_guard
CREATE OR REPLACE FUNCTION fn_offline_prescriptions_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NEW.status <> 'uploaded'
     OR length(btrim(NEW.patient_name)) < 2
     OR length(btrim(NEW.patient_address)) < 5
     OR length(btrim(NEW.prescriber_name)) < 2
     OR length(btrim(NEW.prescriber_address)) < 5
     OR NEW.prescribed_on IS NULL
     OR NEW.prescribed_on > v_today
     OR NOT EXISTS (
       SELECT 1 FROM stored_documents document
       WHERE document.id = NEW.document_id
         AND document.purpose = 'offline_prescription'
         AND document.vendor_id = NEW.vendor_id
         AND document.owner_profile_id = NEW.captured_by_profile_id
         AND document.status = 'active'
         AND document.malware_status = 'content_validated'
     )
     OR (NEW.customer_profile_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM account_profiles customer
       WHERE customer.id = NEW.customer_profile_id
         AND customer.role = 'customer'
         AND customer.status = 'active'
         AND customer.email_verified = TRUE
         AND customer.phone_verified = TRUE
     ))
     OR NOT EXISTS (
       SELECT 1 FROM account_profiles actor
       WHERE actor.id = NEW.captured_by_profile_id
         AND actor.role = 'vendor'
         AND actor.status = 'active'
         AND actor.email_verified = TRUE
         AND actor.phone_verified = TRUE
         AND (
           EXISTS (SELECT 1 FROM vendors owner WHERE owner.id = NEW.vendor_id AND owner.profile_id = actor.id)
           OR EXISTS (
             SELECT 1 FROM vendor_staff staff
             WHERE staff.vendor_id = NEW.vendor_id AND staff.profile_id = actor.id AND staff.status = 'active'
           )
         )
     ) THEN
    RAISE EXCEPTION 'offline_prescription_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER offline_prescriptions_insert_guard
BEFORE INSERT ON offline_prescriptions
FOR EACH ROW EXECUTE FUNCTION fn_offline_prescriptions_insert_guard();

-- [55] offline_prescriptions_no_update
CREATE OR REPLACE FUNCTION fn_offline_prescriptions_no_update()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.capture_number <> OLD.capture_number
     OR NEW.vendor_id <> OLD.vendor_id
     OR NEW.customer_profile_id IS DISTINCT FROM OLD.customer_profile_id
     OR NEW.document_id <> OLD.document_id
     OR NEW.patient_name <> OLD.patient_name
     OR NEW.patient_address <> OLD.patient_address
     OR NEW.prescriber_name <> OLD.prescriber_name
     OR NEW.prescriber_address <> OLD.prescriber_address
     OR NEW.prescribed_on <> OLD.prescribed_on
     OR NEW.serial_number <> OLD.serial_number
     OR NEW.captured_by_profile_id <> OLD.captured_by_profile_id
     OR NEW.created_at <> OLD.created_at
     OR OLD.status <> 'uploaded'
     OR NEW.status NOT IN ('approved', 'rejected', 'clarification_required')
     OR NEW.reviewed_at IS NULL
     OR (NEW.status = 'approved' AND btrim(NEW.rejection_reason) <> '')
     OR (NEW.status <> 'approved' AND length(btrim(NEW.rejection_reason)) < 5)
     OR NOT EXISTS (
       SELECT 1 FROM offline_prescription_reviews review
       WHERE review.offline_prescription_id = OLD.id AND review.decision = NEW.status
     ) THEN
    RAISE EXCEPTION 'offline_prescription_transition_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER offline_prescriptions_no_update
BEFORE UPDATE ON offline_prescriptions
FOR EACH ROW EXECUTE FUNCTION fn_offline_prescriptions_no_update();

-- [56] offline_sale_events_completed_guard
CREATE OR REPLACE FUNCTION fn_offline_sale_events_completed_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.event_type <> 'completed' OR NOT EXISTS (
    SELECT 1 FROM offline_sales sale
    WHERE sale.id = NEW.offline_sale_id
      AND sale.vendor_id = NEW.vendor_id
      AND sale.request_fingerprint = NEW.request_fingerprint
      AND EXISTS (SELECT 1 FROM offline_sale_items item WHERE item.offline_sale_id = sale.id)
      AND sale.gross_paise = (SELECT COALESCE(SUM(item.unit_price_paise * item.quantity::bigint), 0)::bigint FROM offline_sale_items item WHERE item.offline_sale_id = sale.id)
      AND sale.discount_paise = (SELECT COALESCE(SUM(item.discount_paise), 0)::bigint FROM offline_sale_items item WHERE item.offline_sale_id = sale.id)
      AND sale.subtotal_paise = (SELECT COALESCE(SUM(item.taxable_paise), 0)::bigint FROM offline_sale_items item WHERE item.offline_sale_id = sale.id)
      AND sale.tax_paise = (SELECT COALESCE(SUM(item.tax_paise), 0)::bigint FROM offline_sale_items item WHERE item.offline_sale_id = sale.id)
      AND sale.total_paise = (SELECT COALESCE(SUM(item.line_total_paise), 0)::bigint FROM offline_sale_items item WHERE item.offline_sale_id = sale.id)
      AND EXISTS (
        SELECT 1 FROM tax_invoices invoice
        WHERE invoice.source_type = 'offline_sale'
          AND invoice.source_id = sale.id
          AND invoice.vendor_id = sale.vendor_id
          AND invoice.gross_paise = sale.gross_paise
          AND invoice.discount_paise = sale.discount_paise
          AND invoice.subtotal_paise = sale.subtotal_paise
          AND invoice.cgst_paise = sale.cgst_paise
          AND invoice.sgst_paise = sale.sgst_paise
          AND invoice.igst_paise = sale.igst_paise
          AND invoice.total_paise = sale.total_paise
          AND (SELECT COUNT(*) FROM tax_invoice_lines line WHERE line.invoice_id = invoice.id)
            = (SELECT COUNT(*) FROM offline_sale_items item WHERE item.offline_sale_id = sale.id)
          AND (SELECT COALESCE(SUM(line.line_total_paise), 0)::bigint FROM tax_invoice_lines line WHERE line.invoice_id = invoice.id) = sale.total_paise
      )
      AND (
        (
          NOT EXISTS (
            SELECT 1 FROM accounting_cutover_configs cfg
            WHERE cfg.entity_scope = 'vendor' AND cfg.vendor_id = sale.vendor_id AND cfg.gl_enabled = TRUE
          )
          AND (SELECT COALESCE(SUM(ledger.debit_paise), 0)::bigint FROM ledger_entries ledger WHERE ledger.reference_type = 'offline_sale' AND ledger.reference_id = sale.id) = sale.total_paise
          AND (SELECT COALESCE(SUM(ledger.credit_paise), 0)::bigint FROM ledger_entries ledger WHERE ledger.reference_type = 'offline_sale' AND ledger.reference_id = sale.id) = sale.total_paise
          AND NOT EXISTS (SELECT 1 FROM journal_entry_sources src WHERE src.source_table = 'offline_sales' AND src.source_id = sale.id)
        )
        OR (
          EXISTS (
            SELECT 1 FROM accounting_cutover_configs cfg
            WHERE cfg.entity_scope = 'vendor' AND cfg.vendor_id = sale.vendor_id AND cfg.gl_enabled = TRUE
          )
          AND NOT EXISTS (SELECT 1 FROM ledger_entries ledger WHERE ledger.reference_type = 'offline_sale' AND ledger.reference_id = sale.id)
          AND EXISTS (
            SELECT 1 FROM journal_entry_sources src
            JOIN journal_entries je ON je.id = src.journal_entry_id
            WHERE src.source_table = 'offline_sales'
              AND src.source_id = sale.id
              AND src.posting_event = 'offline_sale_completed'
              AND je.entity_scope = 'vendor'
              AND je.vendor_id = sale.vendor_id
              AND je.status = 'posted'
              AND je.total_debit_paise = je.total_credit_paise
              AND je.total_debit_paise >= sale.total_paise
          )
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM offline_sale_items item
        WHERE item.offline_sale_id = sale.id
          AND NOT EXISTS (
            SELECT 1 FROM stock_ledger stock
            WHERE stock.reference_type = 'offline_sale'
              AND stock.reference_id = sale.id
              AND stock.inventory_id = item.inventory_id
              AND stock.quantity_delta = -item.quantity
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM offline_sale_items item
        WHERE item.offline_sale_id = sale.id
          AND (item.prescription_required = TRUE OR item.drug_schedule IN ('H', 'H1', 'X', 'NDPS'))
          AND (sale.offline_prescription_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM offline_prescription_reviews review
            JOIN offline_prescription_review_items approved ON approved.review_id = review.id
            WHERE review.offline_prescription_id = sale.offline_prescription_id
              AND review.decision = 'approved'
              AND approved.product_id = item.product_id
            GROUP BY approved.product_id
            HAVING SUM(approved.quantity_approved) >= (
              SELECT SUM(required.quantity) FROM offline_sale_items required
              WHERE required.offline_sale_id = sale.id AND required.product_id = item.product_id
            )
          ))
      )
      AND NOT EXISTS (
        SELECT 1 FROM offline_sale_items item
        WHERE item.offline_sale_id = sale.id
          AND (item.prescription_required = TRUE OR item.drug_schedule IN ('H', 'H1', 'X', 'NDPS'))
          AND NOT EXISTS (
            SELECT 1 FROM statutory_register_entries register_entry
            WHERE register_entry.source_type = 'offline_sale'
              AND register_entry.source_id = sale.id
              AND register_entry.product_id = item.product_id
              AND register_entry.batch_number = item.batch_number
              AND register_entry.quantity_supplied = item.quantity
          )
      )
  ) THEN
    RAISE EXCEPTION 'offline_sale_evidence_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER offline_sale_events_completed_guard
BEFORE INSERT ON offline_sale_events
FOR EACH ROW EXECUTE FUNCTION fn_offline_sale_events_completed_guard();

-- [57] offline_sale_stock_guard (Tier B: lock pharmacy_inventory FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_offline_sale_stock_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NEW.quantity <= 0
     OR NEW.taxable_paise <> NEW.unit_price_paise * NEW.quantity::bigint - NEW.discount_paise
     OR NEW.tax_paise <> NEW.cgst_paise + NEW.sgst_paise + NEW.igst_paise
     OR NEW.line_total_paise <> NEW.taxable_paise + NEW.tax_paise
     OR NEW.tax_paise <> (NEW.taxable_paise * NEW.gst_percent::bigint + 50) / 100 THEN
    RAISE EXCEPTION 'offline_sale_stock_invalid' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM pharmacy_inventory inv WHERE inv.id = NEW.inventory_id FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM offline_sales sale
    JOIN pharmacy_inventory inventory ON inventory.id = NEW.inventory_id
    JOIN products product ON product.id = inventory.product_id
    JOIN vendors vendor ON vendor.id = sale.vendor_id
    WHERE sale.id = NEW.offline_sale_id
      AND inventory.vendor_id = sale.vendor_id
      AND inventory.product_id = NEW.product_id
      AND inventory.batch_number = NEW.batch_number
      AND inventory.expiry_date = NEW.expiry_date
      AND inventory.sale_price_paise = NEW.unit_price_paise
      AND inventory.gst_percent = NEW.gst_percent
      AND inventory.mrp_paise = NEW.mrp_paise
      AND product.name = NEW.product_name
      AND product.hsn_code = NEW.hsn_code
      AND product.prescription_required = NEW.prescription_required
      AND product.drug_schedule = NEW.drug_schedule
      AND product.active = TRUE
      AND product.governance_status = 'approved'
      AND product.drug_schedule <> 'UNCLASSIFIED'
      AND inventory.active = TRUE
      AND inventory.quarantine_status = 'available'
      AND inventory.cold_chain_status IN ('not_applicable', 'within_range')
      AND inventory.expiry_date >= v_today
      AND (inventory.quantity - inventory.reserved_quantity) >= NEW.quantity
      AND vendor.registration_status = 'submitted'
      AND vendor.approval_status = 'approved'
      AND vendor.compliance_status = 'verified'
      AND vendor.suspended_at IS NULL
      AND EXISTS (
        SELECT 1 FROM vendor_licences current_licence
        WHERE current_licence.vendor_id = vendor.id
          AND current_licence.verification_status = 'verified'
          AND current_licence.suspended_at IS NULL
          AND current_licence.valid_from <= v_today
          AND current_licence.valid_until >= v_today
      )
      AND EXISTS (
        SELECT 1 FROM pharmacists current_pharmacist
        WHERE current_pharmacist.vendor_id = vendor.id
          AND current_pharmacist.verification_status = 'verified'
          AND current_pharmacist.active = TRUE
          AND (current_pharmacist.valid_from IS NULL OR current_pharmacist.valid_from <= v_today)
          AND (current_pharmacist.valid_until IS NULL OR current_pharmacist.valid_until >= v_today)
      )
      AND (
        NEW.gst_percent = 0
        OR (length(vendor.gst_number) = 15 AND substr(vendor.gst_number, 1, 2) ~ '\A[0-9]{2}\Z')
      )
      AND (
        (substr(vendor.gst_number, 1, 2) = sale.place_of_supply_state_code
          AND NEW.igst_paise = 0
          AND NEW.cgst_paise = NEW.tax_paise / 2
          AND NEW.sgst_paise = NEW.tax_paise - (NEW.tax_paise / 2))
        OR (substr(vendor.gst_number, 1, 2) <> sale.place_of_supply_state_code
          AND NEW.cgst_paise = 0
          AND NEW.sgst_paise = 0
          AND NEW.igst_paise = NEW.tax_paise)
        OR (NEW.gst_percent = 0 AND NEW.cgst_paise = 0 AND NEW.sgst_paise = 0 AND NEW.igst_paise = 0)
      )
      AND inventory.id = (
        SELECT first.id FROM pharmacy_inventory first
        WHERE first.vendor_id = inventory.vendor_id
          AND first.product_id = inventory.product_id
          AND first.active = TRUE
          AND first.quarantine_status = 'available'
          AND first.cold_chain_status IN ('not_applicable', 'within_range')
          AND first.expiry_date IS NOT NULL
          AND first.expiry_date >= v_today
          AND (first.quantity - first.reserved_quantity) > 0
        ORDER BY first.expiry_date, first.id
        LIMIT 1
      )
  ) THEN
    RAISE EXCEPTION 'offline_sale_stock_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER offline_sale_stock_guard
BEFORE INSERT ON offline_sale_items
FOR EACH ROW EXECUTE FUNCTION fn_offline_sale_stock_guard();

-- [58] offline_sales_insert_guard
CREATE OR REPLACE FUNCTION fn_offline_sales_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(NEW.idempotency_key)) < 8
     OR length(NEW.request_fingerprint) <> 64
     OR NEW.gross_paise <= 0
     OR NEW.discount_paise < 0
     OR NEW.discount_paise >= NEW.gross_paise
     OR NEW.subtotal_paise <> NEW.gross_paise - NEW.discount_paise
     OR NEW.tax_paise <> NEW.cgst_paise + NEW.sgst_paise + NEW.igst_paise
     OR NEW.total_paise <> NEW.subtotal_paise + NEW.tax_paise
     OR NEW.place_of_supply_state_code !~ '\A[0-9]{2}\Z'
     OR (NEW.payment_mode = 'credit' AND NEW.customer_profile_id IS NULL)
     OR (NEW.customer_profile_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM account_profiles customer
       WHERE customer.id = NEW.customer_profile_id
         AND customer.role = 'customer'
         AND customer.status = 'active'
         AND customer.email_verified = TRUE
         AND customer.phone_verified = TRUE
         AND customer.name = NEW.customer_name
         AND customer.phone = NEW.customer_phone
     ))
     OR (NEW.offline_prescription_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM offline_prescriptions capture
       WHERE capture.id = NEW.offline_prescription_id
         AND capture.vendor_id = NEW.vendor_id
         AND capture.status = 'approved'
     ))
     OR NOT EXISTS (
       SELECT 1 FROM account_profiles actor
       WHERE actor.id = NEW.created_by_profile_id
         AND actor.role = 'vendor'
         AND actor.status = 'active'
         AND actor.email_verified = TRUE
         AND actor.phone_verified = TRUE
         AND (
           EXISTS (SELECT 1 FROM vendors owner WHERE owner.id = NEW.vendor_id AND owner.profile_id = actor.id)
           OR EXISTS (
             SELECT 1 FROM vendor_staff staff
             WHERE staff.vendor_id = NEW.vendor_id AND staff.profile_id = actor.id AND staff.status = 'active'
           )
         )
     ) THEN
    RAISE EXCEPTION 'offline_sale_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER offline_sales_insert_guard
BEFORE INSERT ON offline_sales
FOR EACH ROW EXECUTE FUNCTION fn_offline_sales_insert_guard();

-- [59] opening_balances_insert_guard
CREATE OR REPLACE FUNCTION fn_opening_balances_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'draft'
     OR NEW.journal_entry_id IS NOT NULL
     OR NEW.effective_date IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM chart_of_accounts coa
       WHERE coa.id = NEW.account_id
         AND coa.active = TRUE
         AND coa.is_group = FALSE
         AND (
           (NEW.entity_scope = 'vendor' AND coa.entity_scope IN ('vendor', 'both'))
           OR (NEW.entity_scope = 'platform' AND coa.entity_scope IN ('platform', 'both'))
         )
         AND (
           coa.control_subledger NOT IN ('customer_ar', 'supplier_ap', 'cod_rider')
           OR (coa.control_subledger = 'customer_ar' AND NEW.party_type = 'customer' AND NEW.party_id IS NOT NULL AND NEW.party_id > 0)
           OR (coa.control_subledger = 'supplier_ap' AND NEW.party_type = 'supplier' AND NEW.party_id IS NOT NULL AND NEW.party_id > 0)
           OR (coa.control_subledger = 'cod_rider' AND NEW.party_type = 'rider' AND NEW.party_id IS NOT NULL AND NEW.party_id > 0)
         )
     ) THEN
    RAISE EXCEPTION 'opening_balance_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER opening_balances_insert_guard
BEFORE INSERT ON opening_balances
FOR EACH ROW EXECUTE FUNCTION fn_opening_balances_insert_guard();

-- [60] opening_balances_no_delete
CREATE OR REPLACE FUNCTION fn_opening_balances_no_delete()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'opening_balances_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER opening_balances_no_delete
BEFORE DELETE ON opening_balances
FOR EACH ROW EXECUTE FUNCTION fn_opening_balances_no_delete();

-- [61] opening_balances_no_update
CREATE OR REPLACE FUNCTION fn_opening_balances_no_update()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'opening_balances_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER opening_balances_no_update
BEFORE UPDATE ON opening_balances
FOR EACH ROW EXECUTE FUNCTION fn_opening_balances_no_update();

-- [62] opening_balances_post_guard
CREATE OR REPLACE FUNCTION fn_opening_balances_post_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'draft' AND NEW.status = 'posted' AND (
    NEW.id <> OLD.id
    OR NEW.entity_scope <> OLD.entity_scope
    OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
    OR NEW.effective_date <> OLD.effective_date
    OR NEW.account_id <> OLD.account_id
    OR NEW.party_type <> OLD.party_type
    OR NEW.party_id IS DISTINCT FROM OLD.party_id
    OR NEW.debit_paise <> OLD.debit_paise
    OR NEW.credit_paise <> OLD.credit_paise
    OR NEW.created_by_profile_id <> OLD.created_by_profile_id
    OR NEW.journal_entry_id IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM journal_entries je
      WHERE je.id = NEW.journal_entry_id
        AND je.entry_type = 'opening_balance'
        AND je.status = 'posted'
        AND je.entity_scope = NEW.entity_scope
        AND je.vendor_id IS NOT DISTINCT FROM NEW.vendor_id
    )
  ) THEN
    RAISE EXCEPTION 'opening_balances_post_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER opening_balances_post_guard
BEFORE UPDATE ON opening_balances
FOR EACH ROW EXECUTE FUNCTION fn_opening_balances_post_guard();

-- [63] order_items_validate_atomic_stock (Tier A: lock pharmacy_inventory FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_order_items_validate_atomic_stock()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NEW.quantity <= 0 THEN
    RAISE EXCEPTION 'stock_unavailable' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM pharmacy_inventory chosen WHERE chosen.id = NEW.inventory_id FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM pharmacy_inventory chosen
    JOIN orders sale ON sale.id = NEW.order_id
    WHERE chosen.id = NEW.inventory_id
      AND chosen.vendor_id = sale.vendor_id
      AND chosen.product_id = NEW.product_id
      AND chosen.batch_number = NEW.batch_number
      AND chosen.active = TRUE
      AND chosen.quarantine_status = 'available'
      AND chosen.expiry_date IS NOT NULL
      AND chosen.expiry_date >= v_today
      AND (chosen.quantity - chosen.reserved_quantity) >= NEW.quantity
  ) THEN
    RAISE EXCEPTION 'stock_unavailable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER order_items_validate_atomic_stock
BEFORE INSERT ON order_items
FOR EACH ROW EXECUTE FUNCTION fn_order_items_validate_atomic_stock();

-- [64] order_items_validate_fefo
CREATE OR REPLACE FUNCTION fn_order_items_validate_fefo()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pharmacy_inventory chosen
    JOIN pharmacy_inventory earlier
      ON earlier.vendor_id = chosen.vendor_id
      AND earlier.product_id = chosen.product_id
    WHERE chosen.id = NEW.inventory_id
      AND earlier.id <> chosen.id
      AND earlier.active = TRUE
      AND earlier.quarantine_status = 'available'
      AND earlier.expiry_date IS NOT NULL
      AND earlier.expiry_date >= v_today
      AND (earlier.quantity - earlier.reserved_quantity) > 0
      AND (
        earlier.expiry_date < chosen.expiry_date
        OR (earlier.expiry_date = chosen.expiry_date AND earlier.id < chosen.id)
      )
  ) THEN
    RAISE EXCEPTION 'fefo_violation' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER order_items_validate_fefo
BEFORE INSERT ON order_items
FOR EACH ROW EXECUTE FUNCTION fn_order_items_validate_fefo();

-- [65] order_inventory_commit_guard
CREATE OR REPLACE FUNCTION fn_order_inventory_commit_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.inventory_status = 'reserved'
     AND NEW.inventory_status = 'committed'
     AND (
       OLD.reservation_expires_at <= NOW()
       OR (SELECT COUNT(*) FROM inventory_reservations reservation WHERE reservation.order_id = OLD.id)
         <> (SELECT COUNT(*) FROM order_items item WHERE item.order_id = OLD.id)
       OR EXISTS (
         SELECT 1 FROM inventory_reservations reservation
         WHERE reservation.order_id = OLD.id AND reservation.status <> 'committed'
       )
     ) THEN
    RAISE EXCEPTION 'reservation_commit_incomplete' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER order_inventory_commit_guard
BEFORE UPDATE OF inventory_status ON orders
FOR EACH ROW EXECUTE FUNCTION fn_order_inventory_commit_guard();

-- [66] order_paid_inventory_guard
CREATE OR REPLACE FUNCTION fn_order_paid_inventory_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.payment_status <> 'paid'
     AND NEW.payment_status = 'paid'
     AND OLD.inventory_status = 'reserved'
     AND NEW.inventory_status <> 'committed' THEN
    RAISE EXCEPTION 'reservation_commit_incomplete' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER order_paid_inventory_guard
BEFORE UPDATE OF payment_status ON orders
FOR EACH ROW EXECUTE FUNCTION fn_order_paid_inventory_guard();

-- [67] payment_refunds_insert_guard (Tier E: lock orders FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_payment_refunds_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_order RECORD;
  v_existing BIGINT;
BEGIN
  IF NEW.amount_paise <= 0
     OR NEW.status <> 'pending'
     OR NEW.provider_refund_id IS NOT NULL
     OR length(btrim(NEW.reason)) < 5 THEN
    RAISE EXCEPTION 'payment_refund_order_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order FROM orders current_order WHERE current_order.id = NEW.order_id FOR UPDATE;

  IF NOT FOUND
     OR EXISTS (
       SELECT 1 FROM payment_refunds active
       WHERE active.order_id = NEW.order_id AND active.status = 'pending'
     )
     OR v_order.vendor_id <> NEW.vendor_id
     OR v_order.customer_profile_id IS DISTINCT FROM NEW.customer_profile_id
     OR v_order.payment_method <> 'online'
     OR v_order.payment_status NOT IN ('paid', 'partially_refunded')
     OR v_order.inventory_status <> 'committed'
     OR v_order.razorpay_payment_id = ''
     OR v_order.razorpay_payment_id <> NEW.provider_payment_id THEN
    RAISE EXCEPTION 'payment_refund_order_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(existing.amount_paise), 0)::bigint
  INTO v_existing
  FROM payment_refunds existing
  WHERE existing.order_id = NEW.order_id
    AND existing.status IN ('pending', 'processed');

  IF NEW.amount_paise > (v_order.total_paise - v_existing)
     OR (NEW.sales_return_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM sales_returns return_record
       WHERE return_record.id = NEW.sales_return_id
         AND return_record.vendor_id = NEW.vendor_id
         AND return_record.source_type = 'online'
         AND return_record.source_id = NEW.order_id
         AND return_record.refund_paise = NEW.amount_paise
     )) THEN
    RAISE EXCEPTION 'payment_refund_order_mismatch' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_refunds_insert_guard
BEFORE INSERT ON payment_refunds
FOR EACH ROW EXECUTE FUNCTION fn_payment_refunds_insert_guard();

-- [68] payment_refunds_update_guard
CREATE OR REPLACE FUNCTION fn_payment_refunds_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_order_total BIGINT;
  v_other_sum BIGINT;
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.order_id <> OLD.order_id
     OR NEW.vendor_id <> OLD.vendor_id
     OR NEW.customer_profile_id <> OLD.customer_profile_id
     OR NEW.provider_payment_id <> OLD.provider_payment_id
     OR NEW.refund_receipt <> OLD.refund_receipt
     OR NEW.amount_paise <> OLD.amount_paise
     OR NEW.requested_by_profile_id <> OLD.requested_by_profile_id
     OR NEW.initiated_at <> OLD.initiated_at
     OR NEW.created_at <> OLD.created_at
     OR OLD.status = 'processed'
     OR (OLD.provider_refund_id IS NOT NULL AND NEW.provider_refund_id IS DISTINCT FROM OLD.provider_refund_id)
     OR (
       NEW.sales_return_id IS DISTINCT FROM OLD.sales_return_id
       AND (
         OLD.sales_return_id IS NOT NULL
         OR NEW.sales_return_id IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM sales_returns return_record
           WHERE return_record.id = NEW.sales_return_id
             AND return_record.vendor_id = OLD.vendor_id
             AND return_record.source_type = 'online'
             AND return_record.source_id = OLD.order_id
             AND return_record.refund_paise = OLD.amount_paise
         )
       )
     ) THEN
    RAISE EXCEPTION 'payment_refund_invalid_transition' USING ERRCODE = 'P0001';
  END IF;

  IF OLD.status = 'pending' AND NEW.status = 'pending' THEN
    IF NEW.processed_at IS NOT NULL OR NEW.failed_at IS NOT NULL
       OR (NEW.sales_return_id IS NULL AND NEW.provider_refund_id IS NULL) THEN
      RAISE EXCEPTION 'payment_refund_invalid_transition' USING ERRCODE = 'P0001';
    END IF;
  ELSIF OLD.status IN ('pending', 'failed') AND NEW.status = 'processed' THEN
    IF NEW.provider_refund_id IS NULL OR NEW.processed_at IS NULL OR NEW.failure_reason <> '' THEN
      RAISE EXCEPTION 'payment_refund_invalid_transition' USING ERRCODE = 'P0001';
    END IF;
  ELSIF OLD.status = 'pending' AND NEW.status = 'failed' THEN
    IF length(btrim(NEW.failure_reason)) < 3 OR NEW.failed_at IS NULL THEN
      RAISE EXCEPTION 'payment_refund_invalid_transition' USING ERRCODE = 'P0001';
    END IF;
  ELSIF OLD.status = 'failed' AND NEW.status = 'pending' THEN
    IF length(btrim(NEW.failure_reason)) <> 0
       OR NEW.failed_at IS NOT NULL
       OR NEW.processed_at IS NOT NULL THEN
      RAISE EXCEPTION 'payment_refund_invalid_transition' USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(current_order.total_paise, 0) INTO v_order_total
    FROM orders current_order WHERE current_order.id = OLD.order_id FOR UPDATE;

    SELECT COALESCE(SUM(other.amount_paise), 0)::bigint INTO v_other_sum
    FROM payment_refunds other
    WHERE other.order_id = OLD.order_id
      AND other.id <> OLD.id
      AND other.status IN ('pending', 'processed');

    IF EXISTS (
      SELECT 1 FROM payment_refunds other
      WHERE other.order_id = OLD.order_id AND other.id <> OLD.id AND other.status = 'pending'
    ) OR NEW.amount_paise > (COALESCE(v_order_total, 0) - v_other_sum) THEN
      RAISE EXCEPTION 'payment_refund_invalid_transition' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    RAISE EXCEPTION 'payment_refund_invalid_transition' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_refunds_update_guard
BEFORE UPDATE ON payment_refunds
FOR EACH ROW EXECUTE FUNCTION fn_payment_refunds_update_guard();

-- [69] prescription_review_single_decision (lock prescriptions FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_prescription_review_single_decision()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status FROM prescriptions WHERE id = NEW.prescription_id FOR UPDATE;
  IF NOT FOUND OR v_status <> 'uploaded' THEN
    RAISE EXCEPTION 'prescription_already_reviewed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER prescription_review_single_decision
BEFORE INSERT ON prescription_reviews
FOR EACH ROW EXECUTE FUNCTION fn_prescription_review_single_decision();

-- [70] product_alternates_insert_guard
CREATE OR REPLACE FUNCTION fn_product_alternates_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.governance_status <> 'pending'
     OR NEW.submitted_vendor_id IS NULL
     OR NEW.created_by_profile_id IS NULL
     OR NEW.reviewed_by_profile_id IS NOT NULL
     OR NEW.reviewed_at IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM products product, products alternate
       WHERE product.id = NEW.product_id
         AND alternate.id = NEW.alternate_product_id
         AND product.active = TRUE AND product.governance_status = 'approved'
         AND alternate.active = TRUE AND alternate.governance_status = 'approved'
         AND btrim(product.normalized_generic_name) <> ''
         AND product.normalized_generic_name = alternate.normalized_generic_name
         AND product.dosage_form_id = alternate.dosage_form_id
         AND product.strength_value = alternate.strength_value
         AND product.strength_unit = alternate.strength_unit
     ) THEN
    RAISE EXCEPTION 'invalid alternate proposal' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER product_alternates_insert_guard
BEFORE INSERT ON product_alternates
FOR EACH ROW EXECUTE FUNCTION fn_product_alternates_insert_guard();

-- [71] product_alternates_update_guard
CREATE OR REPLACE FUNCTION fn_product_alternates_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.product_id <> OLD.product_id
     OR NEW.alternate_product_id <> OLD.alternate_product_id
     OR NEW.governance_status NOT IN ('pending', 'approved', 'rejected', 'inactive', 'withdrawn')
     OR NOT (
       (OLD.governance_status = NEW.governance_status)
       OR (OLD.governance_status = 'pending' AND NEW.governance_status IN ('approved', 'rejected', 'withdrawn'))
       OR (OLD.governance_status IN ('rejected', 'inactive', 'withdrawn') AND NEW.governance_status = 'pending')
       OR (OLD.governance_status = 'approved' AND NEW.governance_status = 'inactive')
     )
     OR (
       NEW.governance_status = 'pending'
       AND (
         NEW.submitted_vendor_id IS NULL OR NEW.created_by_profile_id IS NULL
         OR NEW.reviewed_by_profile_id IS NOT NULL OR NEW.reviewed_at IS NOT NULL
         OR btrim(NEW.review_reason) <> ''
       )
     )
     OR (
       NEW.governance_status IN ('approved', 'rejected', 'inactive', 'withdrawn')
       AND (NEW.reviewed_by_profile_id IS NULL OR NEW.reviewed_at IS NULL)
     )
     OR (NEW.governance_status IN ('rejected', 'inactive') AND length(btrim(NEW.review_reason)) < 5)
     OR (
       NEW.governance_status IN ('pending', 'approved')
       AND NOT EXISTS (
         SELECT 1 FROM products product, products alternate
         WHERE product.id = NEW.product_id
           AND alternate.id = NEW.alternate_product_id
           AND product.active = TRUE AND product.governance_status = 'approved'
           AND alternate.active = TRUE AND alternate.governance_status = 'approved'
           AND btrim(product.normalized_generic_name) <> ''
           AND product.normalized_generic_name = alternate.normalized_generic_name
           AND product.dosage_form_id = alternate.dosage_form_id
           AND product.strength_value = alternate.strength_value
           AND product.strength_unit = alternate.strength_unit
       )
     ) THEN
    RAISE EXCEPTION 'invalid alternate lifecycle' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER product_alternates_update_guard
BEFORE UPDATE ON product_alternates
FOR EACH ROW EXECUTE FUNCTION fn_product_alternates_update_guard();

-- [72] purchase_receipt_item_scope_guard (Tier C: lock purchase_order_items FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_purchase_receipt_item_scope_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_po_item RECORD;
  v_prior_qty BIGINT;
  v_prior_free BIGINT;
BEGIN
  IF NEW.quantity < 0 OR NEW.free_quantity < 0 OR (NEW.quantity + NEW.free_quantity) < 1 THEN
    RAISE EXCEPTION 'purchase receipt item scope invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT item.* INTO v_po_item FROM purchase_order_items item WHERE item.id = NEW.purchase_order_item_id FOR UPDATE;
  IF NOT FOUND
     OR NOT EXISTS (
       SELECT 1 FROM purchase_receipts receipt
       WHERE receipt.id = NEW.purchase_receipt_id
         AND receipt.purchase_order_id = v_po_item.purchase_order_id
     )
     OR NEW.inventory_id <> COALESCE(v_po_item.inventory_id, -1) THEN
    RAISE EXCEPTION 'purchase receipt item scope invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(quantity), 0)::bigint, COALESCE(SUM(free_quantity), 0)::bigint
  INTO v_prior_qty, v_prior_free
  FROM purchase_receipt_items
  WHERE purchase_order_item_id = NEW.purchase_order_item_id;

  IF NEW.quantity > (COALESCE(v_po_item.received_quantity, 0) - v_prior_qty)
     OR NEW.free_quantity > (COALESCE(v_po_item.received_free_quantity, 0) - v_prior_free) THEN
    RAISE EXCEPTION 'purchase receipt item scope invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER purchase_receipt_item_scope_guard
BEFORE INSERT ON purchase_receipt_items
FOR EACH ROW EXECUTE FUNCTION fn_purchase_receipt_item_scope_guard();

-- [73] purchase_receipt_vendor_guard (Tier C: lock purchase_orders FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_purchase_receipt_vendor_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_po RECORD;
BEGIN
  SELECT vendor_id, status INTO v_po FROM purchase_orders WHERE id = NEW.purchase_order_id FOR UPDATE;
  IF NEW.vendor_id <> COALESCE(v_po.vendor_id, -1)
     OR COALESCE(v_po.status, '') NOT IN ('approved', 'partially_received') THEN
    RAISE EXCEPTION 'purchase receipt scope invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER purchase_receipt_vendor_guard
BEFORE INSERT ON purchase_receipts
FOR EACH ROW EXECUTE FUNCTION fn_purchase_receipt_vendor_guard();

-- [74] razorpay_settlement_exc_update_guard
CREATE OR REPLACE FUNCTION fn_razorpay_settlement_exc_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.exception_number <> OLD.exception_number
     OR NEW.settlement_id <> OLD.settlement_id
     OR NEW.settlement_item_id IS DISTINCT FROM OLD.settlement_item_id
     OR NEW.exception_type <> OLD.exception_type
     OR NEW.amount_paise <> OLD.amount_paise
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.created_at <> OLD.created_at
     OR OLD.status <> 'open_under_investigation'
     OR NEW.status = 'open_under_investigation'
     OR length(btrim(NEW.resolution_reason)) < 5
     OR NOT EXISTS (
       SELECT 1 FROM account_profiles admin_profile
       WHERE admin_profile.id = NEW.resolved_by_profile_id
         AND admin_profile.role = 'admin'
         AND admin_profile.status = 'active'
     )
     OR (
       NEW.status IN ('adjusted_to_5990', 'adjusted_to_4330')
       AND (
         NEW.resolution_journal_entry_id IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM journal_entries je
           WHERE je.id = NEW.resolution_journal_entry_id
             AND je.entity_scope = 'platform'
             AND je.vendor_id IS NULL
             AND je.status = 'posted'
         )
       )
     ) THEN
    RAISE EXCEPTION 'razorpay_settlement_exception_invalid_transition' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER razorpay_settlement_exc_update_guard
BEFORE UPDATE ON razorpay_settlement_exceptions
FOR EACH ROW EXECUTE FUNCTION fn_razorpay_settlement_exc_update_guard();

-- [75] razorpay_settlement_items_update_guard (Tier E: lock razorpay_settlements FOR SHARE)
CREATE OR REPLACE FUNCTION fn_razorpay_settlement_items_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT s.status INTO v_status FROM razorpay_settlements s WHERE s.id = OLD.settlement_id FOR SHARE;
  IF v_status IN ('verified_posted', 'verified_legacy', 'rejected') THEN
    RAISE EXCEPTION 'razorpay_settlement_audit_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER razorpay_settlement_items_update_guard
BEFORE UPDATE ON razorpay_settlement_items
FOR EACH ROW EXECUTE FUNCTION fn_razorpay_settlement_items_update_guard();

-- [76] razorpay_settlements_insert_guard
CREATE OR REPLACE FUNCTION fn_razorpay_settlements_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('verified_posted', 'verified_legacy', 'rejected')
     OR NEW.platform_journal_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'razorpay_settlement_direct_final_insert_forbidden' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER razorpay_settlements_insert_guard
BEFORE INSERT ON razorpay_settlements
FOR EACH ROW EXECUTE FUNCTION fn_razorpay_settlements_insert_guard();

-- [77] razorpay_settlements_update_guard
CREATE OR REPLACE FUNCTION fn_razorpay_settlements_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id
     OR NEW.settlement_number <> OLD.settlement_number
     OR NEW.provider_settlement_id <> OLD.provider_settlement_id
     OR NEW.utr <> OLD.utr
     OR NEW.settlement_date <> OLD.settlement_date
     OR NEW.ingestion_source <> OLD.ingestion_source
     OR NEW.accounting_mode <> OLD.accounting_mode
     OR NEW.gross_capture_paise <> OLD.gross_capture_paise
     OR NEW.refund_deduction_paise <> OLD.refund_deduction_paise
     OR NEW.adjustment_paise <> OLD.adjustment_paise
     OR NEW.fee_paise <> OLD.fee_paise
     OR NEW.fee_tax_paise <> OLD.fee_tax_paise
     OR NEW.net_settlement_paise <> OLD.net_settlement_paise
     OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.payload_hash <> OLD.payload_hash
     OR NEW.created_at <> OLD.created_at
     OR OLD.status = 'rejected'
     OR (
       OLD.status IN ('verified_posted', 'verified_legacy')
       AND (
         NEW.status <> OLD.status
         OR NEW.matched_gross_paise <> OLD.matched_gross_paise
         OR NEW.matched_refund_paise <> OLD.matched_refund_paise
         OR NEW.exception_count <> OLD.exception_count
         OR NEW.supplier_gstin <> OLD.supplier_gstin
         OR NEW.supplier_state_code <> OLD.supplier_state_code
         OR NEW.gst_supply_type <> OLD.gst_supply_type
         OR NEW.gst_tax_mode <> OLD.gst_tax_mode
         OR NEW.cgst_fee_paise <> OLD.cgst_fee_paise
         OR NEW.sgst_fee_paise <> OLD.sgst_fee_paise
         OR NEW.igst_fee_paise <> OLD.igst_fee_paise
         OR NEW.bank_statement_ref <> OLD.bank_statement_ref
         OR NEW.verification_date IS DISTINCT FROM OLD.verification_date
         OR NEW.verified_by_profile_id IS DISTINCT FROM OLD.verified_by_profile_id
         OR NEW.platform_journal_entry_id IS DISTINCT FROM OLD.platform_journal_entry_id
         OR NEW.rejection_reason <> OLD.rejection_reason
       )
     )
     OR (
       NEW.status = 'verified_posted'
       AND (
         NEW.platform_journal_entry_id IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM journal_entries je
           WHERE je.id = NEW.platform_journal_entry_id
             AND je.entity_scope = 'platform'
             AND je.vendor_id IS NULL
             AND je.status = 'posted'
         )
         OR NOT EXISTS (
           SELECT 1 FROM account_profiles admin_profile
           WHERE admin_profile.id = NEW.verified_by_profile_id
             AND admin_profile.role = 'admin'
             AND admin_profile.status = 'active'
         )
       )
     )
     OR (
       NEW.status = 'verified_legacy'
       AND (
         NEW.platform_journal_entry_id IS NOT NULL
         OR NOT EXISTS (
           SELECT 1 FROM account_profiles admin_profile
           WHERE admin_profile.id = NEW.verified_by_profile_id
             AND admin_profile.role = 'admin'
             AND admin_profile.status = 'active'
         )
       )
     )
     OR (
       NEW.status = 'rejected'
       AND (
         length(btrim(NEW.rejection_reason)) < 5
         OR NOT EXISTS (
           SELECT 1 FROM account_profiles admin_profile
           WHERE admin_profile.id = NEW.verified_by_profile_id
             AND admin_profile.role = 'admin'
             AND admin_profile.status = 'active'
         )
       )
     ) THEN
    RAISE EXCEPTION 'razorpay_settlement_immutable_or_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER razorpay_settlements_update_guard
BEFORE UPDATE ON razorpay_settlements
FOR EACH ROW EXECUTE FUNCTION fn_razorpay_settlements_update_guard();

-- [78] refund_payouts_insert_guard (Tier E: lock sales_returns FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_refund_payouts_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_sr RECORD;
  v_paid BIGINT;
BEGIN
  SELECT * INTO v_sr FROM sales_returns sr WHERE sr.id = NEW.sales_return_id FOR UPDATE;
  IF NOT FOUND
     OR v_sr.vendor_id <> NEW.vendor_id
     OR v_sr.status <> 'completed'
     OR v_sr.return_category <> 'post_delivery_return'
     OR NOT (
       v_sr.source_type = 'offline'
       OR (
         v_sr.source_type = 'online'
         AND EXISTS (
           SELECT 1 FROM orders o
           WHERE o.id = v_sr.source_id
             AND o.vendor_id = v_sr.vendor_id
             AND o.payment_method = 'cod'
             AND o.delivery_status = 'delivered'
         )
       )
     ) THEN
    RAISE EXCEPTION 'refund_payout_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(rp.amount_paise), 0)::bigint
  INTO v_paid
  FROM refund_payouts rp
  WHERE rp.sales_return_id = v_sr.id
    AND rp.vendor_id = NEW.vendor_id
    AND rp.status = 'completed';

  IF NEW.amount_paise > (GREATEST(0::bigint, v_sr.refund_paise - v_sr.receivable_offset_paise) - v_paid)
     OR NOT EXISTS (
       SELECT 1 FROM account_profiles actor
       WHERE actor.id = NEW.created_by_profile_id
         AND actor.status = 'active'
         AND actor.role IN ('vendor', 'admin')
         AND NOT EXISTS (SELECT 1 FROM delivery_agents da WHERE da.profile_id = actor.id)
     ) THEN
    RAISE EXCEPTION 'refund_payout_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refund_payouts_insert_guard
BEFORE INSERT ON refund_payouts
FOR EACH ROW EXECUTE FUNCTION fn_refund_payouts_insert_guard();

-- [79] sales_return_quantity_guard (Tier E: lock sales_returns FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_sales_return_quantity_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_sr RECORD;
  v_sold_total BIGINT := 0;
  v_sold_paid BIGINT := 0;
  v_sold_free BIGINT := 0;
  v_ret_total BIGINT := 0;
  v_ret_paid BIGINT := 0;
  v_ret_free BIGINT := 0;
BEGIN
  IF NEW.quantity <= 0
     OR NEW.paid_quantity < 0
     OR NEW.free_quantity < 0
     OR (NEW.paid_quantity + NEW.free_quantity) <> NEW.quantity THEN
    RAISE EXCEPTION 'sales_return_quantity_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT current_return.* INTO v_sr
  FROM sales_returns current_return
  JOIN pharmacy_inventory inventory ON inventory.id = NEW.inventory_id
  WHERE current_return.id = NEW.sales_return_id
    AND current_return.status <> 'cancelled'
    AND inventory.vendor_id = current_return.vendor_id
  FOR UPDATE OF current_return;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'sales_return_quantity_invalid' USING ERRCODE = 'P0001';
  END IF;

  IF v_sr.source_type = 'online' THEN
    SELECT COALESCE(SUM(item.quantity), 0)::bigint,
           COALESCE(SUM(item.paid_quantity), 0)::bigint,
           COALESCE(SUM(item.free_quantity), 0)::bigint
    INTO v_sold_total, v_sold_paid, v_sold_free
    FROM order_items item
    JOIN orders sale ON sale.id = item.order_id
    WHERE sale.id = v_sr.source_id
      AND sale.vendor_id = v_sr.vendor_id
      AND item.inventory_id = NEW.inventory_id;
  ELSIF v_sr.source_type = 'offline' THEN
    SELECT COALESCE(SUM(item.quantity), 0)::bigint,
           COALESCE(SUM(item.paid_quantity), 0)::bigint,
           COALESCE(SUM(item.free_quantity), 0)::bigint
    INTO v_sold_total, v_sold_paid, v_sold_free
    FROM offline_sale_items item
    JOIN offline_sales sale ON sale.id = item.offline_sale_id
    WHERE sale.id = v_sr.source_id
      AND sale.vendor_id = v_sr.vendor_id
      AND item.inventory_id = NEW.inventory_id;
  END IF;

  SELECT COALESCE(SUM(prior_item.quantity), 0)::bigint,
         COALESCE(SUM(prior_item.paid_quantity), 0)::bigint,
         COALESCE(SUM(prior_item.free_quantity), 0)::bigint
  INTO v_ret_total, v_ret_paid, v_ret_free
  FROM sales_return_items prior_item
  JOIN sales_returns prior_return ON prior_return.id = prior_item.sales_return_id
  WHERE prior_return.vendor_id = v_sr.vendor_id
    AND prior_return.source_type = v_sr.source_type
    AND prior_return.source_id = v_sr.source_id
    AND prior_return.status <> 'cancelled'
    AND prior_item.inventory_id = NEW.inventory_id;

  IF NEW.quantity > (v_sold_total - v_ret_total)
     OR NEW.paid_quantity > (v_sold_paid - v_ret_paid)
     OR NEW.free_quantity > (v_sold_free - v_ret_free) THEN
    RAISE EXCEPTION 'sales_return_quantity_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sales_return_quantity_guard
BEFORE INSERT ON sales_return_items
FOR EACH ROW EXECUTE FUNCTION fn_sales_return_quantity_guard();

-- [80] sales_returns_receivable_offset_guard (Tier E: lock parent orders / offline_sales FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_sales_returns_receivable_offset_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_sale RECORD;
  v_prior_offset BIGINT;
  v_collected BIGINT;
BEGIN
  IF NEW.receivable_offset_paise < 0
     OR NEW.receivable_offset_paise > NEW.refund_paise
     OR ((NEW.source_type <> 'offline' OR NEW.return_category <> 'post_delivery_return')
       AND NEW.receivable_offset_paise <> 0) THEN
    RAISE EXCEPTION 'sales_return_receivable_offset_invalid' USING ERRCODE = 'P0001';
  END IF;

  IF NEW.source_type = 'online' THEN
    PERFORM 1 FROM orders o WHERE o.id = NEW.source_id AND o.vendor_id = NEW.vendor_id FOR UPDATE;
  ELSIF NEW.source_type = 'offline' THEN
    SELECT sale.* INTO v_sale FROM offline_sales sale
    WHERE sale.id = NEW.source_id AND sale.vendor_id = NEW.vendor_id FOR UPDATE;

    IF NEW.return_category = 'post_delivery_return' AND FOUND THEN
      IF v_sale.payment_mode <> 'credit' THEN
        IF NEW.receivable_offset_paise <> 0 THEN
          RAISE EXCEPTION 'sales_return_receivable_offset_invalid' USING ERRCODE = 'P0001';
        END IF;
      ELSE
        SELECT COALESCE(SUM(prior.receivable_offset_paise), 0)::bigint
        INTO v_prior_offset
        FROM sales_returns prior
        WHERE prior.vendor_id = NEW.vendor_id
          AND prior.source_type = 'offline'
          AND prior.source_id = NEW.source_id
          AND prior.status <> 'cancelled';

        SELECT COALESCE(SUM(col.amount_paise), 0)::bigint
        INTO v_collected
        FROM customer_credit_collections col
        WHERE col.vendor_id = NEW.vendor_id
          AND col.offline_sale_id = NEW.source_id
          AND col.status = 'completed';

        IF NEW.receivable_offset_paise <> LEAST(
          NEW.refund_paise,
          GREATEST(0::bigint, v_sale.total_paise - v_prior_offset - v_collected)
        ) THEN
          RAISE EXCEPTION 'sales_return_receivable_offset_invalid' USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sales_returns_receivable_offset_guard
BEFORE INSERT ON sales_returns
FOR EACH ROW EXECUTE FUNCTION fn_sales_returns_receivable_offset_guard();

-- [81] supplier_payments_insert_guard (Tier C: lock purchase_orders FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_supplier_payments_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_po RECORD;
  v_received_liability BIGINT;
  v_returned BIGINT;
  v_paid BIGINT;
BEGIN
  IF NEW.amount_paise <= 0
     OR NEW.status <> 'completed'
     OR length(btrim(NEW.idempotency_key)) < 8
     OR NEW.payment_date IS NULL THEN
    RAISE EXCEPTION 'supplier_payment_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_po FROM purchase_orders po
  WHERE po.id = NEW.purchase_order_id
    AND po.vendor_id = NEW.vendor_id
    AND po.supplier_id = NEW.supplier_id
    AND po.status IN ('partially_received', 'received', 'posted')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'supplier_payment_invalid' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM purchase_receipts pr
    WHERE pr.purchase_order_id = v_po.id AND pr.vendor_id = NEW.vendor_id
  ) THEN
    SELECT COALESCE(SUM(
      CASE
        WHEN pr.total_paise > 0 THEN pr.total_paise
        ELSE COALESCE((
          SELECT SUM(pri.line_total_paise)::bigint
          FROM purchase_receipt_items pri
          WHERE pri.purchase_receipt_id = pr.id
        ), 0::bigint)
      END
    ), 0)::bigint
    INTO v_received_liability
    FROM purchase_receipts pr
    WHERE pr.purchase_order_id = v_po.id AND pr.vendor_id = NEW.vendor_id;
  ELSIF v_po.status IN ('received', 'posted') THEN
    v_received_liability := v_po.total_paise;
  ELSE
    v_received_liability := 0;
  END IF;

  SELECT COALESCE(SUM(sr.total_paise), 0)::bigint
  INTO v_returned
  FROM supplier_returns sr
  WHERE sr.purchase_order_id = v_po.id
    AND sr.vendor_id = NEW.vendor_id
    AND sr.status = 'completed';

  SELECT COALESCE(SUM(sp.amount_paise), 0)::bigint
  INTO v_paid
  FROM supplier_payments sp
  WHERE sp.purchase_order_id = v_po.id
    AND sp.vendor_id = NEW.vendor_id
    AND sp.status = 'completed';

  IF NEW.amount_paise > (LEAST(v_po.total_paise, v_received_liability) - v_returned - v_paid) THEN
    RAISE EXCEPTION 'supplier_payment_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER supplier_payments_insert_guard
BEFORE INSERT ON supplier_payments
FOR EACH ROW EXECUTE FUNCTION fn_supplier_payments_insert_guard();

-- [82] supplier_return_quantity_guard (Tier C: purchase_order_items FOR UPDATE -> pharmacy_inventory FOR UPDATE)
CREATE OR REPLACE FUNCTION fn_supplier_return_quantity_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_po_item RECORD;
  v_inv RECORD;
  v_ret_vendor BIGINT;
  v_prior_paid BIGINT;
  v_prior_free BIGINT;
BEGIN
  IF NEW.quantity < 0 OR NEW.free_quantity < 0 OR (NEW.quantity + NEW.free_quantity) < 1 THEN
    RAISE EXCEPTION 'supplier_return_quantity_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_po_item FROM purchase_order_items WHERE id = NEW.purchase_order_item_id FOR UPDATE;
  SELECT * INTO v_inv FROM pharmacy_inventory WHERE id = NEW.inventory_id FOR UPDATE;
  SELECT vendor_id INTO v_ret_vendor FROM supplier_returns WHERE id = NEW.supplier_return_id;

  IF COALESCE(v_inv.vendor_id, -1) <> COALESCE(v_ret_vendor, -2)
     OR NEW.inventory_id <> COALESCE(v_po_item.inventory_id, -1)
     OR (NEW.quantity + NEW.free_quantity) > COALESCE(v_inv.quantity, 0)
     OR NEW.free_quantity > COALESCE(v_inv.free_quantity, 0) THEN
    RAISE EXCEPTION 'supplier_return_quantity_invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT COALESCE(SUM(items.quantity), 0)::bigint, COALESCE(SUM(items.free_quantity), 0)::bigint
  INTO v_prior_paid, v_prior_free
  FROM supplier_return_items items
  JOIN supplier_returns ret ON ret.id = items.supplier_return_id
  WHERE items.purchase_order_item_id = NEW.purchase_order_item_id
    AND ret.status <> 'cancelled';

  IF NEW.quantity > (COALESCE(v_po_item.received_quantity, 0) - v_prior_paid)
     OR NEW.free_quantity > (COALESCE(v_po_item.received_free_quantity, 0) - v_prior_free) THEN
    RAISE EXCEPTION 'supplier_return_quantity_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER supplier_return_quantity_guard
BEFORE INSERT ON supplier_return_items
FOR EACH ROW EXECUTE FUNCTION fn_supplier_return_quantity_guard();

-- [83] tax_invoice_lines_no_insert (preserves nullable DATE expiry_date via IS NOT DISTINCT FROM)
CREATE OR REPLACE FUNCTION fn_tax_invoice_lines_no_insert()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (
    EXISTS (
      SELECT 1 FROM tax_invoices invoice
      JOIN order_items item
        ON invoice.source_type = 'online_order' AND item.order_id = invoice.source_id
      WHERE invoice.id = NEW.invoice_id
        AND item.id = NEW.source_item_id
        AND NEW.line_number = (SELECT COUNT(*) FROM order_items prior WHERE prior.order_id = item.order_id AND prior.id <= item.id)
        AND NEW.product_name = item.product_name
        AND NEW.hsn_code = item.hsn_code
        AND NEW.batch_number = item.batch_number
        AND NEW.expiry_date IS NOT DISTINCT FROM item.expiry_date
        AND NEW.quantity = item.quantity
        AND NEW.unit_price_paise = item.unit_price_paise
        AND NEW.gross_paise = item.unit_price_paise * item.quantity::bigint
        AND NEW.discount_paise = item.discount_paise
        AND NEW.taxable_paise = item.taxable_paise
        AND NEW.gst_percent = item.gst_percent
        AND NEW.cgst_paise = item.cgst_paise
        AND NEW.sgst_paise = item.sgst_paise
        AND NEW.igst_paise = item.igst_paise
        AND NEW.line_total_paise = item.line_total_paise
    )
    OR EXISTS (
      SELECT 1 FROM tax_invoices invoice
      JOIN offline_sale_items item
        ON invoice.source_type = 'offline_sale' AND item.offline_sale_id = invoice.source_id
      WHERE invoice.id = NEW.invoice_id
        AND item.id = NEW.source_item_id
        AND NEW.line_number = (SELECT COUNT(*) FROM offline_sale_items prior WHERE prior.offline_sale_id = item.offline_sale_id AND prior.id <= item.id)
        AND NEW.product_name = item.product_name
        AND NEW.hsn_code = item.hsn_code
        AND NEW.batch_number = item.batch_number
        AND NEW.expiry_date IS NOT DISTINCT FROM item.expiry_date
        AND NEW.quantity = item.quantity
        AND NEW.unit_price_paise = item.unit_price_paise
        AND NEW.gross_paise = item.unit_price_paise * item.quantity::bigint
        AND NEW.discount_paise = item.discount_paise
        AND NEW.taxable_paise = item.taxable_paise
        AND NEW.gst_percent = item.gst_percent
        AND NEW.cgst_paise = item.cgst_paise
        AND NEW.sgst_paise = item.sgst_paise
        AND NEW.igst_paise = item.igst_paise
        AND NEW.line_total_paise = item.line_total_paise
    )
  ) THEN
    RAISE EXCEPTION 'invalid tax invoice line' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tax_invoice_lines_no_insert
BEFORE INSERT ON tax_invoice_lines
FOR EACH ROW EXECUTE FUNCTION fn_tax_invoice_lines_no_insert();

-- [84] tax_invoices_insert_guard
CREATE OR REPLACE FUNCTION fn_tax_invoices_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (
    (NEW.source_type = 'online_order' AND EXISTS (
      SELECT 1 FROM orders source
      JOIN vendors vendor ON vendor.id = source.vendor_id
      WHERE source.id = NEW.source_id
        AND source.vendor_id = NEW.vendor_id
        AND source.delivery_status = 'delivered'
        AND source.payment_status IN ('paid', 'partially_refunded')
        AND NEW.invoice_number = 'GST-' || source.order_number
        AND NEW.source_number = source.order_number
        AND NEW.seller_name = COALESCE(NULLIF(btrim(vendor.business_name), ''), 'Registered pharmacy')
        AND NEW.seller_address = COALESCE(NULLIF(btrim(vendor.address), ''), 'Registered pharmacy address unavailable')
        AND NEW.seller_email = COALESCE(vendor.email, '')
        AND NEW.seller_gstin = vendor.gst_number
        AND NEW.buyer_name = source.customer_name
        AND NEW.buyer_address = source.delivery_address
        AND NEW.buyer_gstin = ''
        AND NEW.place_of_supply_state_code = source.place_of_supply_state_code
        AND NEW.payment_mode = source.payment_method
        AND NEW.currency = 'INR'
        AND NEW.snapshot_version = 1
        AND NEW.gross_paise = (SELECT COALESCE(SUM(item.unit_price_paise * item.quantity::bigint), 0)::bigint FROM order_items item WHERE item.order_id = source.id)
        AND NEW.discount_paise = (SELECT COALESCE(SUM(item.discount_paise), 0)::bigint FROM order_items item WHERE item.order_id = source.id)
        AND NEW.subtotal_paise = source.subtotal_paise
        AND NEW.cgst_paise = (SELECT COALESCE(SUM(item.cgst_paise), 0)::bigint FROM order_items item WHERE item.order_id = source.id)
        AND NEW.sgst_paise = (SELECT COALESCE(SUM(item.sgst_paise), 0)::bigint FROM order_items item WHERE item.order_id = source.id)
        AND NEW.igst_paise = (SELECT COALESCE(SUM(item.igst_paise), 0)::bigint FROM order_items item WHERE item.order_id = source.id)
        AND NEW.delivery_fee_paise = source.delivery_fee_paise
        AND NEW.total_paise = source.total_paise
    ))
    OR
    (NEW.source_type = 'offline_sale' AND EXISTS (
      SELECT 1 FROM offline_sales source
      JOIN vendors vendor ON vendor.id = source.vendor_id
      WHERE source.id = NEW.source_id
        AND source.vendor_id = NEW.vendor_id
        AND NEW.invoice_number = 'GST-' || source.sale_number
        AND NEW.source_number = source.sale_number
        AND NEW.seller_name = COALESCE(NULLIF(btrim(vendor.business_name), ''), 'Registered pharmacy')
        AND NEW.seller_address = COALESCE(NULLIF(btrim(vendor.address), ''), 'Registered pharmacy address unavailable')
        AND NEW.seller_email = COALESCE(vendor.email, '')
        AND NEW.seller_gstin = vendor.gst_number
        AND NEW.buyer_name = source.customer_name
        AND NEW.buyer_address = ''
        AND NEW.buyer_gstin = source.buyer_gstin
        AND NEW.place_of_supply_state_code = source.place_of_supply_state_code
        AND NEW.payment_mode = source.payment_mode
        AND NEW.currency = 'INR'
        AND NEW.snapshot_version = 1
        AND NEW.gross_paise = source.gross_paise
        AND NEW.discount_paise = source.discount_paise
        AND NEW.subtotal_paise = source.subtotal_paise
        AND NEW.cgst_paise = source.cgst_paise
        AND NEW.sgst_paise = source.sgst_paise
        AND NEW.igst_paise = source.igst_paise
        AND NEW.delivery_fee_paise = 0
        AND NEW.total_paise = source.total_paise
    ))
  ) THEN
    RAISE EXCEPTION 'invalid immutable tax invoice snapshot' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER tax_invoices_insert_guard
BEFORE INSERT ON tax_invoices
FOR EACH ROW EXECUTE FUNCTION fn_tax_invoices_insert_guard();

-- [85] transactional_email_outbox_insert_guard
CREATE OR REPLACE FUNCTION fn_transactional_email_outbox_insert_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'queued'
     OR NEW.attempt_count <> 0
     OR NEW.lease_owner <> ''
     OR NEW.lease_expires_at IS NOT NULL
     OR NEW.provider_message_id <> ''
     OR NEW.last_error_code <> ''
     OR NEW.last_error_reason <> ''
     OR NEW.sent_at IS NOT NULL
     OR NEW.dead_lettered_at IS NOT NULL
     OR NEW.cancelled_at IS NOT NULL
     OR NEW.recipient_email <> lower(btrim(NEW.recipient_email))
     OR length(NEW.recipient_email) < 3
     OR length(NEW.recipient_email) > 320
     OR strpos(NEW.recipient_email, ' ') > 0
     OR strpos(NEW.recipient_email, '@') < 2
     OR NEW.category NOT IN ('transactional', 'safety', 'reminder')
     OR NEW.event_type NOT IN ('order_placed', 'order_status_changed', 'prescription_reviewed', 'refill_due', 'pill_due')
     OR (NEW.event_type IN ('order_placed', 'order_status_changed') AND NEW.category <> 'transactional')
     OR (NEW.event_type = 'prescription_reviewed' AND NEW.category <> 'safety')
     OR (NEW.event_type IN ('refill_due', 'pill_due') AND NEW.category <> 'reminder')
     OR length(NEW.dedupe_key) < 3
     OR length(NEW.dedupe_key) > 200
     OR NEW.dedupe_key <> btrim(NEW.dedupe_key)
     OR NEW.dedupe_key !~ '\A[A-Za-z0-9:._-]+\Z'
     OR jsonb_typeof(NEW.payload_json) IS DISTINCT FROM 'object'
     OR octet_length(NEW.payload_json::text) < 2
     OR octet_length(NEW.payload_json::text) > 4000
     OR NEW.next_attempt_at IS NULL THEN
    RAISE EXCEPTION 'invalid transactional email outbox item' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER transactional_email_outbox_insert_guard
BEFORE INSERT ON transactional_email_outbox
FOR EACH ROW EXECUTE FUNCTION fn_transactional_email_outbox_insert_guard();

-- [86] transactional_email_outbox_update_guard
CREATE OR REPLACE FUNCTION fn_transactional_email_outbox_update_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.profile_id <> OLD.profile_id
     OR NEW.recipient_email <> OLD.recipient_email
     OR NEW.category <> OLD.category
     OR NEW.event_type <> OLD.event_type
     OR NEW.payload_json IS DISTINCT FROM OLD.payload_json
     OR NEW.dedupe_key <> OLD.dedupe_key
     OR NEW.max_attempts <> OLD.max_attempts
     OR NEW.created_at <> OLD.created_at
     OR NEW.status NOT IN ('queued', 'processing', 'sent', 'retry_wait', 'dead_letter', 'cancelled')
     OR NOT (
       (OLD.status IN ('queued', 'retry_wait') AND NEW.status IN ('processing', 'cancelled'))
       OR (OLD.status = 'processing' AND NEW.status IN ('sent', 'retry_wait', 'dead_letter', 'cancelled'))
       OR (OLD.status = 'dead_letter' AND NEW.status = 'retry_wait')
     )
     OR (NEW.status = 'processing' AND (
       OLD.status NOT IN ('queued', 'retry_wait')
       OR NEW.attempt_count <> OLD.attempt_count + 1
       OR length(NEW.lease_owner) < 3
       OR length(NEW.lease_owner) > 160
       OR NEW.lease_expires_at IS NULL
     ))
     OR (NEW.status <> 'processing' AND (NEW.lease_owner <> '' OR NEW.lease_expires_at IS NOT NULL))
     OR (OLD.status = 'processing' AND NEW.status <> 'processing' AND NEW.attempt_count <> OLD.attempt_count)
     OR (OLD.status IN ('queued', 'retry_wait') AND NEW.status = 'cancelled' AND NEW.attempt_count <> OLD.attempt_count)
     OR (OLD.status = 'dead_letter' AND (NEW.attempt_count <> 0 OR NEW.last_error_code <> '' OR NEW.last_error_reason <> ''))
     OR (NEW.status = 'sent' AND (NEW.sent_at IS NULL OR length(NEW.provider_message_id) < 1))
     OR (NEW.status <> 'sent' AND (NEW.sent_at IS NOT NULL OR NEW.provider_message_id <> ''))
     OR (NEW.status = 'dead_letter' AND (NEW.dead_lettered_at IS NULL OR length(NEW.last_error_code) < 1))
     OR (NEW.status <> 'dead_letter' AND NEW.dead_lettered_at IS NOT NULL)
     OR (NEW.status = 'cancelled' AND NEW.cancelled_at IS NULL)
     OR (NEW.status <> 'cancelled' AND NEW.cancelled_at IS NOT NULL)
     OR length(NEW.provider_message_id) > 200
     OR length(NEW.last_error_code) > 80
     OR length(NEW.last_error_reason) > 240
     OR NEW.next_attempt_at IS NULL THEN
    RAISE EXCEPTION 'invalid transactional email outbox transition' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER transactional_email_outbox_update_guard
BEFORE UPDATE ON transactional_email_outbox
FOR EACH ROW EXECUTE FUNCTION fn_transactional_email_outbox_update_guard();
