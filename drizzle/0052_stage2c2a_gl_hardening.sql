DROP TRIGGER IF EXISTS `accounting_periods_update_guard`;
--> statement-breakpoint
CREATE TRIGGER `accounting_periods_update_guard`
BEFORE UPDATE ON `accounting_periods`
WHEN NEW.`id` <> OLD.`id`
  OR NEW.`entity_scope` <> OLD.`entity_scope`
  OR NEW.`vendor_id` IS NOT OLD.`vendor_id`
  OR NEW.`period_code` <> OLD.`period_code`
  OR NEW.`fiscal_year` <> OLD.`fiscal_year`
  OR NEW.`start_date` <> OLD.`start_date`
  OR NEW.`end_date` <> OLD.`end_date`
  OR (
    OLD.`status` = 'closed'
    AND NEW.`status` <> 'closed'
    AND (
      length(trim(NEW.`reopen_reason`)) < 5
      OR NEW.`reopened_by_profile_id` IS NULL
      OR NEW.`reopened_at` IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM `account_profiles` actor
        WHERE actor.`id` = NEW.`reopened_by_profile_id`
          AND actor.`role` = 'admin'
          AND actor.`status` = 'active'
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'accounting_period_update_invalid');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `journal_entry_lines_insert_guard`;
--> statement-breakpoint
CREATE TRIGGER `journal_entry_lines_insert_guard`
BEFORE INSERT ON `journal_entry_lines`
WHEN NOT EXISTS (
  SELECT 1
  FROM `journal_entries` je
  JOIN `chart_of_accounts` coa ON coa.`id` = NEW.`account_id`
  WHERE je.`id` = NEW.`journal_entry_id`
    AND je.`status` = 'draft'
    AND NEW.`vendor_id` IS je.`vendor_id`
    AND NEW.`entry_date` = je.`entry_date`
    AND coa.`active` = 1
    AND coa.`is_group` = 0
    AND (
      (je.`entity_scope` = 'vendor' AND coa.`entity_scope` IN ('vendor', 'both'))
      OR (je.`entity_scope` = 'platform' AND coa.`entity_scope` IN ('platform', 'both'))
    )
    AND (
      coa.`control_subledger` NOT IN ('customer_ar', 'supplier_ap', 'cod_rider')
      OR (coa.`control_subledger` = 'customer_ar' AND NEW.`party_type` = 'customer' AND NEW.`party_id` IS NOT NULL AND NEW.`party_id` > 0)
      OR (coa.`control_subledger` = 'supplier_ap' AND NEW.`party_type` = 'supplier' AND NEW.`party_id` IS NOT NULL AND NEW.`party_id` > 0)
      OR (coa.`control_subledger` = 'cod_rider' AND NEW.`party_type` = 'rider' AND NEW.`party_id` IS NOT NULL AND NEW.`party_id` > 0)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_line_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `opening_balances_insert_guard`
BEFORE INSERT ON `opening_balances`
WHEN NEW.`status` <> 'draft'
  OR NEW.`journal_entry_id` IS NOT NULL
  OR NEW.`effective_date` NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  OR NOT EXISTS (
    SELECT 1 FROM `chart_of_accounts` coa
    WHERE coa.`id` = NEW.`account_id`
      AND coa.`active` = 1
      AND coa.`is_group` = 0
      AND (
        (NEW.`entity_scope` = 'vendor' AND coa.`entity_scope` IN ('vendor', 'both'))
        OR (NEW.`entity_scope` = 'platform' AND coa.`entity_scope` IN ('platform', 'both'))
      )
      AND (
        coa.`control_subledger` NOT IN ('customer_ar', 'supplier_ap', 'cod_rider')
        OR (coa.`control_subledger` = 'customer_ar' AND NEW.`party_type` = 'customer' AND NEW.`party_id` IS NOT NULL AND NEW.`party_id` > 0)
        OR (coa.`control_subledger` = 'supplier_ap' AND NEW.`party_type` = 'supplier' AND NEW.`party_id` IS NOT NULL AND NEW.`party_id` > 0)
        OR (coa.`control_subledger` = 'cod_rider' AND NEW.`party_type` = 'rider' AND NEW.`party_id` IS NOT NULL AND NEW.`party_id` > 0)
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'opening_balance_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `opening_balances_post_guard`
BEFORE UPDATE ON `opening_balances`
WHEN OLD.`status` = 'draft'
  AND NEW.`status` = 'posted'
  AND (
    NEW.`id` <> OLD.`id`
    OR NEW.`entity_scope` <> OLD.`entity_scope`
    OR NEW.`vendor_id` IS NOT OLD.`vendor_id`
    OR NEW.`effective_date` <> OLD.`effective_date`
    OR NEW.`account_id` <> OLD.`account_id`
    OR NEW.`party_type` <> OLD.`party_type`
    OR NEW.`party_id` IS NOT OLD.`party_id`
    OR NEW.`debit_paise` <> OLD.`debit_paise`
    OR NEW.`credit_paise` <> OLD.`credit_paise`
    OR NEW.`created_by_profile_id` <> OLD.`created_by_profile_id`
    OR NEW.`journal_entry_id` IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM `journal_entries` je
      WHERE je.`id` = NEW.`journal_entry_id`
        AND je.`entry_type` = 'opening_balance'
        AND je.`status` = 'posted'
        AND je.`entity_scope` = NEW.`entity_scope`
        AND je.`vendor_id` IS NEW.`vendor_id`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'opening_balances_post_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `opening_balances_no_update`
BEFORE UPDATE ON `opening_balances`
WHEN OLD.`status` = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'opening_balances_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `opening_balances_no_delete`
BEFORE DELETE ON `opening_balances`
WHEN OLD.`status` = 'posted'
BEGIN
  SELECT RAISE(ABORT, 'opening_balances_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `gst_tax_ledger_insert_guard`
BEFORE INSERT ON `gst_tax_ledger`
WHEN NEW.`document_date` NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  OR NOT EXISTS (
    SELECT 1 FROM `journal_entries` je
    WHERE je.`id` = NEW.`journal_entry_id`
      AND je.`status` = 'draft'
      AND NEW.`vendor_id` IS je.`vendor_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'gst_tax_ledger_not_draft');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `gst_tax_ledger_no_update`
BEFORE UPDATE ON `gst_tax_ledger`
WHEN EXISTS (
  SELECT 1 FROM `journal_entries` je
  WHERE je.`id` = OLD.`journal_entry_id` AND je.`status` <> 'draft'
)
BEGIN
  SELECT RAISE(ABORT, 'gst_tax_ledger_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `gst_tax_ledger_no_delete`
BEFORE DELETE ON `gst_tax_ledger`
WHEN EXISTS (
  SELECT 1 FROM `journal_entries` je
  WHERE je.`id` = OLD.`journal_entry_id` AND je.`status` <> 'draft'
)
BEGIN
  SELECT RAISE(ABORT, 'gst_tax_ledger_immutable');
END;
