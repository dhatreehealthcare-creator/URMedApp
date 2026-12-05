CREATE TABLE IF NOT EXISTS `chart_of_accounts` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `code` text NOT NULL,
  `parent_id` integer,
  `name` text NOT NULL,
  `account_type` text NOT NULL,
  `sub_type` text NOT NULL,
  `normal_balance` text NOT NULL,
  `entity_scope` text NOT NULL,
  `is_group` integer DEFAULT 0 NOT NULL,
  `control_subledger` text DEFAULT '' NOT NULL,
  `active` integer DEFAULT 1 NOT NULL,
  `system_locked` integer DEFAULT 1 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`parent_id`) REFERENCES `chart_of_accounts`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "chart_of_accounts_code_check" CHECK(length(trim(`code`)) >= 2),
  CONSTRAINT "chart_of_accounts_name_check" CHECK(length(trim(`name`)) >= 2),
  CONSTRAINT "chart_of_accounts_type_check" CHECK(`account_type` IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  CONSTRAINT "chart_of_accounts_normal_balance_check" CHECK(`normal_balance` IN ('debit', 'credit')),
  CONSTRAINT "chart_of_accounts_entity_scope_check" CHECK(`entity_scope` IN ('vendor', 'platform', 'both')),
  CONSTRAINT "chart_of_accounts_is_group_check" CHECK(`is_group` IN (0, 1)),
  CONSTRAINT "chart_of_accounts_control_subledger_check" CHECK(`control_subledger` IN ('', 'customer_ar', 'supplier_ap', 'inventory', 'razorpay', 'cod_rider', 'gst_output', 'gst_input')),
  CONSTRAINT "chart_of_accounts_active_check" CHECK(`active` IN (0, 1)),
  CONSTRAINT "chart_of_accounts_system_locked_check" CHECK(`system_locked` IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `chart_of_accounts_code_uidx` ON `chart_of_accounts` (`code`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `chart_of_accounts_parent_idx` ON `chart_of_accounts` (`parent_id`, `code`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `chart_of_accounts_type_idx` ON `chart_of_accounts` (`account_type`, `sub_type`, `active`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `chart_of_accounts_insert_guard`
BEFORE INSERT ON `chart_of_accounts`
WHEN NEW.`parent_id` IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM `chart_of_accounts` p
    WHERE p.`id` = NEW.`parent_id`
      AND p.`is_group` = 1
      AND p.`account_type` = NEW.`account_type`
      AND p.`id` <> NEW.`id`
  )
BEGIN
  SELECT RAISE(ABORT, 'coa_invalid_parent');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `chart_of_accounts_update_guard`
BEFORE UPDATE ON `chart_of_accounts`
WHEN (
    OLD.`system_locked` = 1
    AND (
      NEW.`id` <> OLD.`id`
      OR NEW.`code` <> OLD.`code`
      OR NEW.`parent_id` IS NOT OLD.`parent_id`
      OR NEW.`account_type` <> OLD.`account_type`
      OR NEW.`sub_type` <> OLD.`sub_type`
      OR NEW.`normal_balance` <> OLD.`normal_balance`
      OR NEW.`entity_scope` <> OLD.`entity_scope`
      OR NEW.`is_group` <> OLD.`is_group`
      OR NEW.`control_subledger` <> OLD.`control_subledger`
      OR NEW.`system_locked` <> OLD.`system_locked`
      OR NEW.`active` = 0
    )
  )
  OR (
    NEW.`id` <> OLD.`id`
    OR NEW.`account_type` <> OLD.`account_type`
    OR NEW.`normal_balance` <> OLD.`normal_balance`
    OR NEW.`is_group` <> OLD.`is_group`
    OR NEW.`entity_scope` <> OLD.`entity_scope`
    OR NEW.`control_subledger` <> OLD.`control_subledger`
  )
  OR (
    NEW.`parent_id` IS NOT NULL
    AND (
      NEW.`parent_id` = NEW.`id`
      OR NOT EXISTS (
        SELECT 1 FROM `chart_of_accounts` p
        WHERE p.`id` = NEW.`parent_id`
          AND p.`is_group` = 1
          AND p.`account_type` = NEW.`account_type`
      )
    )
  )
  OR (
    NEW.`active` = 0
    AND EXISTS (
      SELECT 1 FROM `journal_entry_lines` l
      JOIN `journal_entries` je ON je.`id` = l.`journal_entry_id`
      WHERE l.`account_id` = OLD.`id` AND je.`status` = 'draft'
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'coa_mutation_blocked');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `chart_of_accounts_no_delete`
BEFORE DELETE ON `chart_of_accounts`
WHEN OLD.`system_locked` = 1
  OR EXISTS (SELECT 1 FROM `chart_of_accounts` c WHERE c.`parent_id` = OLD.`id`)
  OR EXISTS (SELECT 1 FROM `journal_entry_lines` l WHERE l.`account_id` = OLD.`id`)
BEGIN
  SELECT RAISE(ABORT, 'coa_delete_blocked');
END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `accounting_periods` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `entity_scope` text NOT NULL,
  `vendor_id` integer,
  `fiscal_year` text NOT NULL,
  `period_code` text NOT NULL,
  `start_date` text NOT NULL,
  `end_date` text NOT NULL,
  `status` text DEFAULT 'open' NOT NULL,
  `soft_closed_at` text,
  `soft_closed_by_profile_id` integer,
  `closed_at` text,
  `closed_by_profile_id` integer,
  `reopened_at` text,
  `reopened_by_profile_id` integer,
  `reopen_reason` text DEFAULT '' NOT NULL,
  `closing_journal_entry_id` integer,
  `created_by_profile_id` integer,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`soft_closed_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`closed_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`reopened_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "accounting_periods_scope_check" CHECK((`entity_scope` = 'vendor' AND `vendor_id` IS NOT NULL) OR (`entity_scope` = 'platform' AND `vendor_id` IS NULL)),
  CONSTRAINT "accounting_periods_fy_check" CHECK(`fiscal_year` GLOB 'FY[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "accounting_periods_code_check" CHECK(`period_code` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "accounting_periods_start_check" CHECK(`start_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "accounting_periods_end_check" CHECK(`end_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "accounting_periods_range_check" CHECK(`start_date` <= `end_date`),
  CONSTRAINT "accounting_periods_status_check" CHECK(`status` IN ('open', 'soft_closed', 'closed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `accounting_periods_vendor_code_uidx`
  ON `accounting_periods` (`vendor_id`, `period_code`) WHERE `entity_scope` = 'vendor';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `accounting_periods_platform_code_uidx`
  ON `accounting_periods` (`period_code`) WHERE `entity_scope` = 'platform';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `accounting_periods_date_idx`
  ON `accounting_periods` (`entity_scope`, `vendor_id`, `start_date`, `end_date`, `status`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_periods_no_overlap_insert`
BEFORE INSERT ON `accounting_periods`
WHEN EXISTS (
  SELECT 1 FROM `accounting_periods` existing
  WHERE existing.`entity_scope` = NEW.`entity_scope`
    AND existing.`vendor_id` IS NEW.`vendor_id`
    AND NOT (NEW.`end_date` < existing.`start_date` OR NEW.`start_date` > existing.`end_date`)
)
BEGIN
  SELECT RAISE(ABORT, 'accounting_period_overlap');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_periods_update_guard`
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
    AND (length(trim(NEW.`reopen_reason`)) < 5 OR NEW.`reopened_by_profile_id` IS NULL)
  )
BEGIN
  SELECT RAISE(ABORT, 'accounting_period_update_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_periods_no_delete`
BEFORE DELETE ON `accounting_periods`
BEGIN
  SELECT RAISE(ABORT, 'accounting_periods_immutable');
END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `journal_entries` (
  `id` integer PRIMARY KEY NOT NULL,
  `journal_number` text NOT NULL,
  `entity_scope` text NOT NULL,
  `vendor_id` integer,
  `period_id` integer NOT NULL,
  `entry_date` text NOT NULL,
  `entry_type` text NOT NULL,
  `idempotency_key` text NOT NULL,
  `request_fingerprint` text DEFAULT '' NOT NULL,
  `narration` text NOT NULL,
  `status` text DEFAULT 'draft' NOT NULL,
  `total_debit_paise` integer DEFAULT 0 NOT NULL,
  `total_credit_paise` integer DEFAULT 0 NOT NULL,
  `reverses_journal_id` integer,
  `reversed_by_journal_id` integer,
  `created_by_profile_id` integer NOT NULL,
  `posted_by_profile_id` integer,
  `posted_at` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`period_id`) REFERENCES `accounting_periods`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`reverses_journal_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`reversed_by_journal_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`posted_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "journal_entries_scope_check" CHECK((`entity_scope` = 'vendor' AND `vendor_id` IS NOT NULL) OR (`entity_scope` = 'platform' AND `vendor_id` IS NULL)),
  CONSTRAINT "journal_entries_type_check" CHECK(`entry_type` IN ('system_posting', 'opening_balance', 'manual_adjustment', 'reversal', 'period_close')),
  CONSTRAINT "journal_entries_date_check" CHECK(`entry_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "journal_entries_idemp_check" CHECK(length(trim(`idempotency_key`)) >= 8),
  CONSTRAINT "journal_entries_narration_check" CHECK(length(trim(`narration`)) >= 3),
  CONSTRAINT "journal_entries_status_check" CHECK(`status` IN ('draft', 'posted', 'reversed')),
  CONSTRAINT "journal_entries_totals_check" CHECK(`total_debit_paise` >= 0 AND `total_credit_paise` >= 0 AND (`status` = 'draft' OR (`total_debit_paise` > 0 AND `total_debit_paise` = `total_credit_paise`)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `journal_entries_number_uidx` ON `journal_entries` (`journal_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `journal_entries_vendor_idemp_uidx`
  ON `journal_entries` (`vendor_id`, `idempotency_key`) WHERE `entity_scope` = 'vendor';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `journal_entries_platform_idemp_uidx`
  ON `journal_entries` (`idempotency_key`) WHERE `entity_scope` = 'platform';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `journal_entries_reverses_uidx`
  ON `journal_entries` (`reverses_journal_id`) WHERE `reverses_journal_id` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `journal_entries_period_date_idx`
  ON `journal_entries` (`entity_scope`, `vendor_id`, `period_id`, `entry_date`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `journal_entry_lines` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `journal_entry_id` integer NOT NULL,
  `line_number` integer NOT NULL,
  `account_id` integer NOT NULL,
  `vendor_id` integer,
  `entry_date` text NOT NULL,
  `debit_paise` integer DEFAULT 0 NOT NULL,
  `credit_paise` integer DEFAULT 0 NOT NULL,
  `party_type` text DEFAULT '' NOT NULL,
  `party_id` integer,
  `tax_component` text DEFAULT 'none' NOT NULL,
  `line_memo` text DEFAULT '' NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`account_id`) REFERENCES `chart_of_accounts`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "journal_entry_lines_number_check" CHECK(`line_number` >= 1),
  CONSTRAINT "journal_entry_lines_amounts_check" CHECK((`debit_paise` > 0 AND `credit_paise` = 0) OR (`credit_paise` > 0 AND `debit_paise` = 0)),
  CONSTRAINT "journal_entry_lines_party_type_check" CHECK(`party_type` IN ('', 'customer', 'supplier', 'rider', 'platform')),
  CONSTRAINT "journal_entry_lines_tax_comp_check" CHECK(`tax_component` IN ('none', 'cgst_output', 'sgst_output', 'igst_output', 'cgst_input', 'sgst_input', 'igst_input'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `journal_entry_lines_line_uidx` ON `journal_entry_lines` (`journal_entry_id`, `line_number`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `journal_entry_lines_acct_date_idx` ON `journal_entry_lines` (`vendor_id`, `account_id`, `entry_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `journal_entry_lines_party_idx`
  ON `journal_entry_lines` (`party_type`, `party_id`, `account_id`) WHERE `party_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `journal_entry_sources` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `journal_entry_id` integer NOT NULL,
  `source_table` text NOT NULL,
  `source_id` integer NOT NULL,
  `posting_event` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "journal_entry_sources_table_check" CHECK(length(trim(`source_table`)) >= 2),
  CONSTRAINT "journal_entry_sources_id_check" CHECK(`source_id` >= 1),
  CONSTRAINT "journal_entry_sources_event_check" CHECK(length(trim(`posting_event`)) >= 2)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `journal_entry_sources_event_uidx`
  ON `journal_entry_sources` (`source_table`, `source_id`, `posting_event`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `journal_entry_sources_je_idx` ON `journal_entry_sources` (`journal_entry_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `accounting_audit_log` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `entity_scope` text NOT NULL,
  `vendor_id` integer,
  `actor_profile_id` integer NOT NULL,
  `action` text NOT NULL,
  `target_table` text NOT NULL,
  `target_id` integer NOT NULL,
  `before_json` text DEFAULT '{}' NOT NULL,
  `after_json` text DEFAULT '{}' NOT NULL,
  `reason` text DEFAULT '' NOT NULL,
  `request_id` text DEFAULT '' NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`actor_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "accounting_audit_log_scope_check" CHECK((`entity_scope` = 'vendor' AND `vendor_id` IS NOT NULL) OR (`entity_scope` = 'platform' AND `vendor_id` IS NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `accounting_audit_log_scope_idx`
  ON `accounting_audit_log` (`entity_scope`, `vendor_id`, `created_at`, `id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `opening_balances` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `entity_scope` text NOT NULL,
  `vendor_id` integer,
  `effective_date` text NOT NULL,
  `account_id` integer NOT NULL,
  `party_type` text DEFAULT '' NOT NULL,
  `party_id` integer,
  `debit_paise` integer DEFAULT 0 NOT NULL,
  `credit_paise` integer DEFAULT 0 NOT NULL,
  `source_note` text DEFAULT '' NOT NULL,
  `journal_entry_id` integer,
  `status` text DEFAULT 'draft' NOT NULL,
  `created_by_profile_id` integer NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`account_id`) REFERENCES `chart_of_accounts`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "opening_balances_scope_check" CHECK((`entity_scope` = 'vendor' AND `vendor_id` IS NOT NULL) OR (`entity_scope` = 'platform' AND `vendor_id` IS NULL)),
  CONSTRAINT "opening_balances_amounts_check" CHECK((`debit_paise` > 0 AND `credit_paise` = 0) OR (`credit_paise` > 0 AND `debit_paise` = 0)),
  CONSTRAINT "opening_balances_status_check" CHECK(`status` IN ('draft', 'posted'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `opening_balances_scope_idx`
  ON `opening_balances` (`entity_scope`, `vendor_id`, `effective_date`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `gst_tax_ledger` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `journal_entry_id` integer NOT NULL,
  `vendor_id` integer,
  `direction` text NOT NULL,
  `tax_event` text NOT NULL,
  `document_number` text NOT NULL,
  `document_date` text NOT NULL,
  `counterparty_gstin` text DEFAULT '' NOT NULL,
  `place_of_supply_state_code` text DEFAULT '' NOT NULL,
  `supply_type` text NOT NULL,
  `taxable_paise` integer DEFAULT 0 NOT NULL,
  `cgst_paise` integer DEFAULT 0 NOT NULL,
  `sgst_paise` integer DEFAULT 0 NOT NULL,
  `igst_paise` integer DEFAULT 0 NOT NULL,
  `itc_eligibility` text DEFAULT 'not_applicable' NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "gst_tax_ledger_direction_check" CHECK(`direction` IN ('output', 'input')),
  CONSTRAINT "gst_tax_ledger_event_check" CHECK(`tax_event` IN ('sale_invoice', 'credit_note_sale', 'purchase_receipt', 'debit_note_purchase', 'expense_itc', 'itc_reversal', 'gstr3b_settlement')),
  CONSTRAINT "gst_tax_ledger_supply_check" CHECK(`supply_type` IN ('intrastate', 'interstate')),
  CONSTRAINT "gst_tax_ledger_itc_check" CHECK(`itc_eligibility` IN ('not_applicable', 'eligible', 'provisional', 'blocked_17_5', 'reversed_rule_42', 'reversed_17_5_h', 'reversed_rule_37'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `gst_tax_ledger_je_idx` ON `gst_tax_ledger` (`journal_entry_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `gst_tax_ledger_vendor_date_idx` ON `gst_tax_ledger` (`vendor_id`, `document_date`, `direction`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entries_insert_guard`
BEFORE INSERT ON `journal_entries`
WHEN NEW.`status` <> 'draft'
  OR NEW.`total_debit_paise` <> 0
  OR NEW.`total_credit_paise` <> 0
  OR NEW.`posted_by_profile_id` IS NOT NULL
  OR NEW.`posted_at` IS NOT NULL
  OR NEW.`reversed_by_journal_id` IS NOT NULL
  OR NOT EXISTS (
    SELECT 1 FROM `accounting_periods` p
    WHERE p.`id` = NEW.`period_id`
      AND p.`entity_scope` = NEW.`entity_scope`
      AND p.`vendor_id` IS NEW.`vendor_id`
      AND NEW.`entry_date` BETWEEN p.`start_date` AND p.`end_date`
      AND p.`status` <> 'closed'
      AND NOT (p.`status` = 'soft_closed' AND NEW.`entry_type` = 'system_posting')
  )
  OR (
    NEW.`entry_type` = 'reversal'
    AND (
      NEW.`reverses_journal_id` IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM `journal_entries` target
        WHERE target.`id` = NEW.`reverses_journal_id`
          AND target.`status` = 'posted'
          AND target.`reversed_by_journal_id` IS NULL
          AND target.`entity_scope` = NEW.`entity_scope`
          AND target.`vendor_id` IS NEW.`vendor_id`
      )
    )
  )
  OR (NEW.`entry_type` <> 'reversal' AND NEW.`reverses_journal_id` IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_draft_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entry_lines_insert_guard`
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
      coa.`control_subledger` NOT IN ('customer_ar', 'supplier_ap')
      OR (coa.`control_subledger` = 'customer_ar' AND NEW.`party_type` = 'customer' AND NEW.`party_id` IS NOT NULL AND NEW.`party_id` > 0)
      OR (coa.`control_subledger` = 'supplier_ap' AND NEW.`party_type` = 'supplier' AND NEW.`party_id` IS NOT NULL AND NEW.`party_id` > 0)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_line_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entry_lines_no_update`
BEFORE UPDATE ON `journal_entry_lines`
WHEN EXISTS (
  SELECT 1 FROM `journal_entries` je
  WHERE je.`id` = OLD.`journal_entry_id` AND je.`status` <> 'draft'
)
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entry_lines_no_delete`
BEFORE DELETE ON `journal_entry_lines`
WHEN EXISTS (
  SELECT 1 FROM `journal_entries` je
  WHERE je.`id` = OLD.`journal_entry_id` AND je.`status` <> 'draft'
)
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entry_sources_insert_guard`
BEFORE INSERT ON `journal_entry_sources`
WHEN NOT EXISTS (
  SELECT 1 FROM `journal_entries` je
  WHERE je.`id` = NEW.`journal_entry_id` AND je.`status` = 'draft'
)
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_source_not_draft');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entry_sources_no_update`
BEFORE UPDATE ON `journal_entry_sources`
WHEN EXISTS (
  SELECT 1 FROM `journal_entries` je
  WHERE je.`id` = OLD.`journal_entry_id` AND je.`status` <> 'draft'
)
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entry_sources_no_delete`
BEFORE DELETE ON `journal_entry_sources`
WHEN EXISTS (
  SELECT 1 FROM `journal_entries` je
  WHERE je.`id` = OLD.`journal_entry_id` AND je.`status` <> 'draft'
)
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entries_post_guard`
BEFORE UPDATE ON `journal_entries`
WHEN OLD.`status` = 'draft'
  AND NEW.`status` = 'posted'
  AND (
    NEW.`id` <> OLD.`id`
    OR NEW.`journal_number` <> OLD.`journal_number`
    OR NEW.`entity_scope` <> OLD.`entity_scope`
    OR NEW.`vendor_id` IS NOT OLD.`vendor_id`
    OR NEW.`entry_type` <> OLD.`entry_type`
    OR NEW.`idempotency_key` <> OLD.`idempotency_key`
    OR NEW.`reverses_journal_id` IS NOT OLD.`reverses_journal_id`
    OR NEW.`reversed_by_journal_id` IS NOT NULL
    OR NEW.`posted_by_profile_id` IS NULL
    OR NEW.`posted_at` IS NULL
    OR NEW.`total_debit_paise` <= 0
    OR NEW.`total_debit_paise` <> NEW.`total_credit_paise`
    OR NOT EXISTS (
      SELECT 1 FROM `accounting_periods` p
      WHERE p.`id` = NEW.`period_id`
        AND p.`entity_scope` = NEW.`entity_scope`
        AND p.`vendor_id` IS NEW.`vendor_id`
        AND NEW.`entry_date` BETWEEN p.`start_date` AND p.`end_date`
        AND p.`status` <> 'closed'
        AND NOT (p.`status` = 'soft_closed' AND NEW.`entry_type` = 'system_posting')
    )
    OR NOT EXISTS (SELECT 1 FROM `journal_entry_sources` s WHERE s.`journal_entry_id` = NEW.`id`)
    OR (SELECT COUNT(*) FROM `journal_entry_lines` l WHERE l.`journal_entry_id` = NEW.`id`) < 2
    OR NEW.`total_debit_paise` <> (SELECT COALESCE(SUM(l.`debit_paise`), 0) FROM `journal_entry_lines` l WHERE l.`journal_entry_id` = NEW.`id`)
    OR NEW.`total_credit_paise` <> (SELECT COALESCE(SUM(l.`credit_paise`), 0) FROM `journal_entry_lines` l WHERE l.`journal_entry_id` = NEW.`id`)
    OR EXISTS (
      SELECT 1 FROM `journal_entry_lines` l
      JOIN `chart_of_accounts` coa ON coa.`id` = l.`account_id`
      WHERE l.`journal_entry_id` = NEW.`id`
        AND (
          coa.`active` = 0
          OR coa.`is_group` = 1
          OR l.`vendor_id` IS NOT NEW.`vendor_id`
          OR l.`entry_date` <> NEW.`entry_date`
        )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_post_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entries_no_update`
BEFORE UPDATE ON `journal_entries`
WHEN OLD.`status` <> 'draft'
  AND NOT (
    OLD.`status` = 'posted'
    AND NEW.`status` = 'reversed'
    AND OLD.`reversed_by_journal_id` IS NULL
    AND NEW.`reversed_by_journal_id` IS NOT NULL
    AND NEW.`id` = OLD.`id`
    AND NEW.`journal_number` = OLD.`journal_number`
    AND NEW.`entity_scope` = OLD.`entity_scope`
    AND NEW.`vendor_id` IS OLD.`vendor_id`
    AND NEW.`period_id` = OLD.`period_id`
    AND NEW.`entry_date` = OLD.`entry_date`
    AND NEW.`entry_type` = OLD.`entry_type`
    AND NEW.`idempotency_key` = OLD.`idempotency_key`
    AND NEW.`request_fingerprint` = OLD.`request_fingerprint`
    AND NEW.`narration` = OLD.`narration`
    AND NEW.`total_debit_paise` = OLD.`total_debit_paise`
    AND NEW.`total_credit_paise` = OLD.`total_credit_paise`
    AND NEW.`reverses_journal_id` IS OLD.`reverses_journal_id`
    AND NEW.`created_by_profile_id` = OLD.`created_by_profile_id`
    AND NEW.`posted_by_profile_id` IS OLD.`posted_by_profile_id`
    AND NEW.`posted_at` IS OLD.`posted_at`
    AND NEW.`created_at` = OLD.`created_at`
    AND EXISTS (
      SELECT 1 FROM `journal_entries` rev
      WHERE rev.`id` = NEW.`reversed_by_journal_id`
        AND rev.`reverses_journal_id` = OLD.`id`
        AND rev.`status` = 'posted'
        AND rev.`entry_type` = 'reversal'
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `journal_entries_no_delete`
BEFORE DELETE ON `journal_entries`
WHEN OLD.`status` <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'journal_entry_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_audit_log_no_update`
BEFORE UPDATE ON `accounting_audit_log`
BEGIN
  SELECT RAISE(ABORT, 'accounting_audit_log_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_audit_log_no_delete`
BEFORE DELETE ON `accounting_audit_log`
BEGIN
  SELECT RAISE(ABORT, 'accounting_audit_log_immutable');
END;
--> statement-breakpoint
INSERT OR IGNORE INTO `entity_sequences` (`entity_name`, `last_value`)
VALUES ('journal_entries', COALESCE((SELECT MAX(`id`) FROM `journal_entries`), 0));
--> statement-breakpoint
INSERT OR IGNORE INTO `chart_of_accounts`
  (`code`, `parent_id`, `name`, `account_type`, `sub_type`, `normal_balance`, `entity_scope`, `is_group`, `control_subledger`, `active`, `system_locked`)
VALUES
  ('1000', NULL, 'Assets', 'asset', 'header', 'debit', 'both', 1, '', 1, 1),
  ('2000', NULL, 'Liabilities', 'liability', 'header', 'credit', 'both', 1, '', 1, 1),
  ('3000', NULL, 'Equity', 'equity', 'header', 'credit', 'both', 1, '', 1, 1),
  ('4000', NULL, 'Revenue', 'revenue', 'header', 'credit', 'both', 1, '', 1, 1),
  ('5000', NULL, 'Direct Costs & Expenses', 'expense', 'header', 'debit', 'both', 1, '', 1, 1);
--> statement-breakpoint
INSERT OR IGNORE INTO `chart_of_accounts`
  (`code`, `parent_id`, `name`, `account_type`, `sub_type`, `normal_balance`, `entity_scope`, `is_group`, `control_subledger`, `active`, `system_locked`)
VALUES
  ('1010', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1000'), 'Cash and Bank Balances', 'asset', 'cash_group', 'debit', 'both', 1, '', 1, 1),
  ('1100', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1000'), 'Payment & Delivery Clearing Assets', 'asset', 'clearing_group', 'debit', 'both', 1, '', 1, 1),
  ('1200', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1000'), 'Receivables', 'asset', 'ar_group', 'debit', 'vendor', 1, '', 1, 1),
  ('1300', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1000'), 'Merchandise Inventory', 'asset', 'inventory_group', 'debit', 'vendor', 1, '', 1, 1),
  ('1500', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1000'), 'GST Input Tax Credit & Indirect Tax Assets', 'asset', 'gst_input_group', 'debit', 'both', 1, '', 1, 1),
  ('2010', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2000'), 'Trade & Operating Payables', 'liability', 'ap_group', 'credit', 'both', 1, '', 1, 1),
  ('2100', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2000'), 'Customer Liabilities & Unearned Revenue', 'liability', 'customer_liability_group', 'credit', 'vendor', 1, '', 1, 1),
  ('2200', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2000'), 'Inter-Entity Platform / Vendor Settlement Clearing', 'liability', 'settlement_clearing', 'credit', 'both', 0, '', 1, 1),
  ('2300', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2000'), 'GST Output Tax Liabilities', 'liability', 'gst_output_group', 'credit', 'both', 1, '', 1, 1),
  ('2400', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2000'), 'Statutory & Payroll Deductions Payable (TDS / GST TDS)', 'liability', 'statutory_payable', 'credit', 'both', 0, '', 1, 1),
  ('3010', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '3000'), 'Owner''s Capital / Share Capital', 'equity', 'capital', 'credit', 'both', 0, '', 1, 1),
  ('3020', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '3000'), 'Opening Balance Equity (Cutover Clearing Account)', 'equity', 'opening_balance_equity', 'credit', 'both', 0, '', 1, 1),
  ('3030', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '3000'), 'Retained Earnings (Prior Closed Periods)', 'equity', 'retained_earnings', 'credit', 'both', 0, '', 1, 1),
  ('3090', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '3000'), 'Owner Drawings / Distributions', 'equity', 'drawings', 'debit', 'vendor', 0, '', 1, 1),
  ('4100', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4000'), 'Pharmaceutical Sales Revenue (Tax-Exclusive)', 'revenue', 'sales_group', 'credit', 'vendor', 1, '', 1, 1),
  ('4200', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4000'), 'Sales Returns & Allowances (Contra-Revenue, Tax-Exclusive)', 'revenue', 'sales_returns_group', 'debit', 'vendor', 1, '', 1, 1),
  ('4300', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4000'), 'Other Operating Income', 'revenue', 'other_income_group', 'credit', 'both', 1, '', 1, 1),
  ('5010', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5000'), 'Cost of Goods Sold (COGS)', 'expense', 'cogs_group', 'debit', 'vendor', 1, '', 1, 1),
  ('5100', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5000'), 'Inventory Shrinkage, Expiry & Write-Offs', 'expense', 'shrinkage_group', 'debit', 'vendor', 1, '', 1, 1),
  ('5200', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5000'), 'Operating & Administrative Expenses', 'expense', 'opex_group', 'debit', 'both', 1, '', 1, 1),
  ('5300', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5000'), 'Payment Gateway & Banking Charges', 'expense', 'finance_group', 'debit', 'both', 1, '', 1, 1),
  ('5900', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5000'), 'Other Non-Creditable / Non-Operating Expenses', 'expense', 'other_expense_group', 'debit', 'both', 1, '', 1, 1);
--> statement-breakpoint
INSERT OR IGNORE INTO `chart_of_accounts`
  (`code`, `parent_id`, `name`, `account_type`, `sub_type`, `normal_balance`, `entity_scope`, `is_group`, `control_subledger`, `active`, `system_locked`)
VALUES
  ('1011', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1010'), 'Cash on Hand (Store Counter / Petty Cash)', 'asset', 'cash', 'debit', 'both', 0, '', 1, 1),
  ('1012', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1010'), 'Bank Current Account (Settled Funds)', 'asset', 'bank', 'debit', 'both', 0, '', 1, 1),
  ('1013', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1010'), 'Bank Clearing (UPI / Card / NEFT / Cheque In-Transit)', 'asset', 'bank_clearing', 'debit', 'both', 0, '', 1, 1),
  ('1110', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1100'), 'Razorpay Payment Gateway Clearing', 'asset', 'gateway_clearing', 'debit', 'both', 0, 'razorpay', 1, 1),
  ('1120', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1100'), 'COD Cash-in-Transit (Rider Custody Receivable)', 'asset', 'cod_clearing', 'debit', 'both', 0, 'cod_rider', 1, 1),
  ('1210', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1200'), 'Accounts Receivable — Customer POS Credit', 'asset', 'accounts_receivable', 'debit', 'vendor', 0, 'customer_ar', 1, 1),
  ('1220', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1200'), 'Supplier Debit / Overpayment Receivable', 'asset', 'supplier_receivable', 'debit', 'vendor', 0, '', 1, 1),
  ('1310', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1300'), 'Inventory — Saleable Pharmacy Stock (At Paid Cost)', 'asset', 'inventory', 'debit', 'vendor', 0, 'inventory', 1, 1),
  ('1320', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1300'), 'Inventory — Quarantined / Damaged / Expired Stock (Pending Disposition)', 'asset', 'inventory_quarantine', 'debit', 'vendor', 0, 'inventory', 1, 1),
  ('1390', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1300'), 'Allowance for Expired & Damaged Stock Impairment', 'asset', 'inventory_reserve', 'credit', 'vendor', 0, '', 1, 1),
  ('1510', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1500'), 'Eligible GST Input Tax Credit (Claimable ITC)', 'asset', 'gst_input_eligible', 'debit', 'both', 1, '', 1, 1),
  ('1520', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1500'), 'Provisional / Unmatched Input GST (Pending GSTR-2B / 180-Day Validation)', 'asset', 'gst_input_provisional', 'debit', 'both', 1, '', 1, 1),
  ('1590', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1500'), 'Electronic Cash Ledger Balance (GST Portal Deposit)', 'asset', 'gst_cash_ledger', 'debit', 'both', 0, '', 1, 1),
  ('2011', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2010'), 'Accounts Payable — Trade Suppliers', 'liability', 'accounts_payable', 'credit', 'vendor', 0, 'supplier_ap', 1, 1),
  ('2012', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2010'), 'Accrued Expenses & Service Vendors Payable', 'liability', 'expense_payable', 'credit', 'both', 0, '', 1, 1),
  ('2110', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2100'), 'Customer Advances & Prepaid Order Deposits', 'liability', 'customer_advances', 'credit', 'vendor', 0, '', 1, 1),
  ('2120', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2100'), 'Customer Refunds Payable (Approved Return Pending Cash/Gateway Payout)', 'liability', 'customer_refunds', 'credit', 'vendor', 0, '', 1, 1),
  ('2310', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2300'), 'CGST Output Liability', 'liability', 'cgst_output', 'credit', 'both', 0, 'gst_output', 1, 1),
  ('2320', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2300'), 'SGST Output Liability', 'liability', 'sgst_output', 'credit', 'both', 0, 'gst_output', 1, 1),
  ('2330', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2300'), 'IGST Output Liability', 'liability', 'igst_output', 'credit', 'both', 0, 'gst_output', 1, 1),
  ('2390', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '2300'), 'GST Net Liability Settled / GSTR-3B Offset Clearing', 'liability', 'gst_settlement', 'credit', 'both', 0, '', 1, 1),
  ('4110', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4100'), 'Online Pharmacy Sales', 'revenue', 'sales_online', 'credit', 'vendor', 0, '', 1, 1),
  ('4120', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4100'), 'Counter POS Retail Sales', 'revenue', 'sales_offline', 'credit', 'vendor', 0, '', 1, 1),
  ('4210', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4200'), 'Sales Returns — Online Delivered Orders', 'revenue', 'sales_returns_online', 'debit', 'vendor', 0, '', 1, 1),
  ('4220', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4200'), 'Sales Returns — Counter POS Sales', 'revenue', 'sales_returns_offline', 'debit', 'vendor', 0, '', 1, 1),
  ('4310', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4300'), 'Delivery Fee Income (Tax-Exclusive)', 'revenue', 'delivery_income', 'credit', 'vendor', 0, '', 1, 1),
  ('4320', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4300'), 'Purchase Cash Discounts / Supplier Rebates', 'revenue', 'purchase_discounts', 'credit', 'vendor', 0, '', 1, 1),
  ('4330', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '4300'), 'Inventory Cycle-Count Gain / Rounding Gain', 'revenue', 'other_gain', 'credit', 'both', 0, '', 1, 1),
  ('5011', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5010'), 'COGS — Medicines & Healthcare Products', 'expense', 'cogs', 'debit', 'vendor', 0, '', 1, 1),
  ('5019', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5010'), 'Legacy Periodic Purchases Clearing (Stage 2B Transition Only)', 'expense', 'purchases_legacy', 'debit', 'vendor', 0, '', 1, 1),
  ('5110', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5100'), 'Inventory Shrinkage & Damaged Stock Loss', 'expense', 'shrinkage_loss', 'debit', 'vendor', 0, '', 1, 1),
  ('5120', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5100'), 'Inventory Expiry & Quarantine Write-Off', 'expense', 'expiry_loss', 'debit', 'vendor', 0, '', 1, 1),
  ('5130', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5100'), 'Reversed ITC Expense on Written-Off Goods (Section 17(5)(h))', 'expense', 'itc_reversal_loss', 'debit', 'vendor', 0, '', 1, 1),
  ('5210', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5200'), 'Store Rent & Utilities', 'expense', 'rent_utilities', 'debit', 'both', 0, '', 1, 1),
  ('5220', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5200'), 'Salaries, Pharmacist Stipends & Staff Costs', 'expense', 'payroll', 'debit', 'both', 0, '', 1, 1),
  ('5230', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5200'), 'Logistics, Delivery & Packaging Expense', 'expense', 'logistics_expense', 'debit', 'both', 0, '', 1, 1),
  ('5240', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5200'), 'Software, Cloud & Infrastructure Hosting', 'expense', 'tech_expense', 'debit', 'both', 0, '', 1, 1),
  ('5250', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5200'), 'General Administrative & Miscellaneous Operating Expense', 'expense', 'admin_expense', 'debit', 'both', 0, '', 1, 1),
  ('5310', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5300'), 'Razorpay Payment Gateway MDR & Transaction Fees', 'expense', 'gateway_fees', 'debit', 'both', 0, '', 1, 1),
  ('5320', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5300'), 'COD Cash Shortage / Unrecoverable Rider Variance', 'expense', 'cash_variance', 'debit', 'both', 0, '', 1, 1),
  ('5910', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5900'), 'Ineligible / Blocked GST Input Tax (Section 17(5) / Rule 42-43)', 'expense', 'blocked_itc_expense', 'debit', 'both', 0, '', 1, 1),
  ('5920', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5900'), 'GST Interest, Late Fees & Penalties', 'expense', 'tax_penalties', 'debit', 'both', 0, '', 1, 1),
  ('5990', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '5900'), 'Penny Rounding & Tax Allocation Variance', 'expense', 'rounding', 'debit', 'both', 0, '', 1, 1);
--> statement-breakpoint
INSERT OR IGNORE INTO `chart_of_accounts`
  (`code`, `parent_id`, `name`, `account_type`, `sub_type`, `normal_balance`, `entity_scope`, `is_group`, `control_subledger`, `active`, `system_locked`)
VALUES
  ('1511', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1510'), 'CGST Input Tax Credit Receivable', 'asset', 'cgst_input', 'debit', 'both', 0, 'gst_input', 1, 1),
  ('1512', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1510'), 'SGST Input Tax Credit Receivable', 'asset', 'sgst_input', 'debit', 'both', 0, 'gst_input', 1, 1),
  ('1513', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1510'), 'IGST Input Tax Credit Receivable', 'asset', 'igst_input', 'debit', 'both', 0, 'gst_input', 1, 1),
  ('1521', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1520'), 'CGST Input Provisional', 'asset', 'cgst_input_provisional', 'debit', 'both', 0, 'gst_input', 1, 1),
  ('1522', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1520'), 'SGST Input Provisional', 'asset', 'sgst_input_provisional', 'debit', 'both', 0, 'gst_input', 1, 1),
  ('1523', (SELECT `id` FROM `chart_of_accounts` WHERE `code` = '1520'), 'IGST Input Provisional', 'asset', 'igst_input_provisional', 'debit', 'both', 0, 'gst_input', 1, 1);
