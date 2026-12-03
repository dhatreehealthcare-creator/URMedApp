CREATE TABLE IF NOT EXISTS `razorpay_settlement_configs` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `platform_state_code` text DEFAULT '36' NOT NULL,
  `razorpay_supplier_gstin` text DEFAULT '' NOT NULL,
  `mdr_gst_account_mode` text DEFAULT 'provisional_152x' NOT NULL,
  `auto_sync_enabled` integer DEFAULT 0 NOT NULL,
  `updated_by_profile_id` integer,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`updated_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "razorpay_settlement_configs_state_check" CHECK(`platform_state_code` GLOB '[0-9][0-9]'),
  CONSTRAINT "razorpay_settlement_configs_gstin_check" CHECK(`razorpay_supplier_gstin` = '' OR (length(`razorpay_supplier_gstin`) = 15 AND substr(`razorpay_supplier_gstin`, 1, 2) GLOB '[0-9][0-9]')),
  CONSTRAINT "razorpay_settlement_configs_mode_check" CHECK(`mdr_gst_account_mode` = 'provisional_152x'),
  CONSTRAINT "razorpay_settlement_configs_sync_check" CHECK(`auto_sync_enabled` IN (0, 1))
);
--> statement-breakpoint
INSERT OR IGNORE INTO `razorpay_settlement_configs` (
  `id`, `platform_state_code`, `razorpay_supplier_gstin`, `mdr_gst_account_mode`, `auto_sync_enabled`
)
VALUES (1, '36', '', 'provisional_152x', 0);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `razorpay_settlement_configs_no_delete`
BEFORE DELETE ON `razorpay_settlement_configs`
BEGIN
  SELECT RAISE(ABORT, 'razorpay_settlement_config_immutable');
END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `razorpay_settlements` (
  `id` integer PRIMARY KEY NOT NULL,
  `settlement_number` text NOT NULL,
  `provider_settlement_id` text NOT NULL,
  `utr` text DEFAULT '' NOT NULL,
  `settlement_date` text NOT NULL,
  `ingestion_source` text NOT NULL,
  `accounting_mode` text NOT NULL,
  `gross_capture_paise` integer NOT NULL,
  `refund_deduction_paise` integer NOT NULL,
  `adjustment_paise` integer DEFAULT 0 NOT NULL,
  `fee_paise` integer NOT NULL,
  `fee_tax_paise` integer NOT NULL,
  `cgst_fee_paise` integer DEFAULT 0 NOT NULL,
  `sgst_fee_paise` integer DEFAULT 0 NOT NULL,
  `igst_fee_paise` integer DEFAULT 0 NOT NULL,
  `net_settlement_paise` integer NOT NULL,
  `matched_gross_paise` integer DEFAULT 0 NOT NULL,
  `matched_refund_paise` integer DEFAULT 0 NOT NULL,
  `exception_count` integer DEFAULT 0 NOT NULL,
  `supplier_gstin` text DEFAULT '' NOT NULL,
  `supplier_state_code` text DEFAULT '' NOT NULL,
  `gst_supply_type` text DEFAULT '' NOT NULL,
  `gst_tax_mode` text DEFAULT 'none' NOT NULL,
  `tax_invoice_number` text DEFAULT '' NOT NULL,
  `tax_invoice_date` text,
  `gstr2b_status` text DEFAULT 'not_applicable' NOT NULL,
  `status` text NOT NULL,
  `bank_statement_ref` text DEFAULT '' NOT NULL,
  `verification_date` text,
  `rejection_reason` text DEFAULT '' NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `proof_document_id` integer,
  `verified_by_profile_id` integer,
  `platform_journal_entry_id` integer,
  `idempotency_key` text NOT NULL,
  `payload_hash` text NOT NULL,
  `raw_summary_json` text DEFAULT '{}' NOT NULL,
  `created_by_profile_id` integer,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `verified_at` text,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`proof_document_id`) REFERENCES `stored_documents`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`verified_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`platform_journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "razorpay_settlements_date_check" CHECK(`settlement_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "razorpay_settlements_source_check" CHECK(`ingestion_source` IN ('webhook', 'api_sync', 'manual_csv', 'manual_json')),
  CONSTRAINT "razorpay_settlements_mode_check" CHECK(`accounting_mode` IN ('legacy', 'gl')),
  CONSTRAINT "razorpay_settlements_amounts_check" CHECK(
    `gross_capture_paise` >= 0
    AND `refund_deduction_paise` >= 0
    AND `fee_paise` >= 0
    AND `fee_tax_paise` >= 0
    AND `cgst_fee_paise` >= 0
    AND `sgst_fee_paise` >= 0
    AND `igst_fee_paise` >= 0
    AND `matched_gross_paise` >= 0
    AND `matched_refund_paise` >= 0
    AND `exception_count` >= 0
    AND `net_settlement_paise` = `gross_capture_paise` - `refund_deduction_paise` + `adjustment_paise` - `fee_paise` - `fee_tax_paise`
  ),
  CONSTRAINT "razorpay_settlements_supply_check" CHECK(`gst_supply_type` IN ('', 'intrastate', 'interstate')),
  CONSTRAINT "razorpay_settlements_gst_mode_check" CHECK(`gst_tax_mode` IN ('none', 'unknown', 'provisional_igst_1523', 'provisional_cgst_sgst_1521_1522')),
  CONSTRAINT "razorpay_settlements_gst_split_check" CHECK(
    (`gst_tax_mode` IN ('none', 'unknown') AND `cgst_fee_paise` = 0 AND `sgst_fee_paise` = 0 AND `igst_fee_paise` = 0)
    OR (`gst_tax_mode` = 'provisional_igst_1523' AND `gst_supply_type` = 'interstate' AND `cgst_fee_paise` = 0 AND `sgst_fee_paise` = 0 AND `igst_fee_paise` = `fee_tax_paise` AND `fee_tax_paise` > 0)
    OR (`gst_tax_mode` = 'provisional_cgst_sgst_1521_1522' AND `gst_supply_type` = 'intrastate' AND `igst_fee_paise` = 0 AND `cgst_fee_paise` + `sgst_fee_paise` = `fee_tax_paise` AND `fee_tax_paise` > 0)
  ),
  CONSTRAINT "razorpay_settlements_gstr2b_check" CHECK(`gstr2b_status` IN ('not_applicable', 'pending_gstr2b', 'matched_gstr2b', 'mismatch_gstr2b')),
  CONSTRAINT "razorpay_settlements_status_check" CHECK(`status` IN ('ingested', 'exceptions_open', 'ready_to_verify', 'verified_posted', 'verified_legacy', 'rejected')),
  CONSTRAINT "razorpay_settlements_verified_check" CHECK(
    (`status` NOT IN ('verified_posted', 'verified_legacy'))
    OR (
      `exception_count` = 0
      AND length(trim(`bank_statement_ref`)) >= 4
      AND `verified_by_profile_id` IS NOT NULL
      AND `verification_date` IS NOT NULL
      AND `verification_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND (
        (`status` = 'verified_posted' AND `accounting_mode` = 'gl' AND `platform_journal_entry_id` IS NOT NULL AND (`fee_tax_paise` = 0 OR `gst_tax_mode` IN ('provisional_igst_1523', 'provisional_cgst_sgst_1521_1522')))
        OR (`status` = 'verified_legacy' AND `accounting_mode` = 'legacy' AND `platform_journal_entry_id` IS NULL)
      )
    )
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `razorpay_settlements_number_uidx` ON `razorpay_settlements` (`settlement_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `razorpay_settlements_provider_id_uidx`
  ON `razorpay_settlements` (`provider_settlement_id`)
  WHERE `status` <> 'rejected';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `razorpay_settlements_idemp_uidx` ON `razorpay_settlements` (`idempotency_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `razorpay_settlements_utr_uidx`
  ON `razorpay_settlements` (upper(trim(`utr`)))
  WHERE trim(`utr`) <> '' AND `status` <> 'rejected';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `razorpay_settlements_status_date_idx` ON `razorpay_settlements` (`status`, `settlement_date`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `razorpay_settlement_items` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `settlement_id` integer NOT NULL,
  `entity_type` text NOT NULL,
  `provider_entity_id` text NOT NULL,
  `provider_order_id` text DEFAULT '' NOT NULL,
  `order_id` integer,
  `payment_refund_id` integer,
  `vendor_id` integer,
  `accounting_mode` text DEFAULT 'legacy' NOT NULL,
  `gross_amount_paise` integer NOT NULL,
  `fee_paise` integer DEFAULT 0 NOT NULL,
  `tax_paise` integer DEFAULT 0 NOT NULL,
  `net_paise` integer NOT NULL,
  `recon_status` text NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`settlement_id`) REFERENCES `razorpay_settlements`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`payment_refund_id`) REFERENCES `payment_refunds`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "razorpay_settlement_items_type_check" CHECK(`entity_type` IN ('payment', 'refund', 'adjustment')),
  CONSTRAINT "razorpay_settlement_items_mode_check" CHECK(`accounting_mode` IN ('legacy', 'gl')),
  CONSTRAINT "razorpay_settlement_items_fee_check" CHECK(`fee_paise` >= 0 AND `tax_paise` >= 0),
  CONSTRAINT "razorpay_settlement_items_status_check" CHECK(`recon_status` IN ('matched', 'amount_mismatch', 'missing_local_tx', 'duplicate_claimed', 'adjustment_review', 'resolved', 'rejected_released'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `razorpay_settlement_items_batch_entity_uidx`
  ON `razorpay_settlement_items` (`settlement_id`, `entity_type`, `provider_entity_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `razorpay_settlement_items_active_claim_uidx`
  ON `razorpay_settlement_items` (`entity_type`, `provider_entity_id`)
  WHERE `recon_status` IN ('matched', 'resolved') AND `entity_type` IN ('payment', 'refund');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `razorpay_settlement_items_order_idx` ON `razorpay_settlement_items` (`order_id`, `recon_status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `razorpay_settlement_items_refund_idx` ON `razorpay_settlement_items` (`payment_refund_id`, `recon_status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `razorpay_settlement_exceptions` (
  `id` integer PRIMARY KEY NOT NULL,
  `exception_number` text NOT NULL,
  `settlement_id` integer NOT NULL,
  `settlement_item_id` integer,
  `exception_type` text NOT NULL,
  `amount_paise` integer NOT NULL,
  `status` text DEFAULT 'open_under_investigation' NOT NULL,
  `resolution_reason` text DEFAULT '' NOT NULL,
  `resolved_by_profile_id` integer,
  `resolution_journal_entry_id` integer,
  `idempotency_key` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `resolved_at` text,
  FOREIGN KEY (`settlement_id`) REFERENCES `razorpay_settlements`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`settlement_item_id`) REFERENCES `razorpay_settlement_items`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`resolved_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`resolution_journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "razorpay_settlement_exc_type_check" CHECK(
    `exception_type` IN (
      'missing_local_tx',
      'amount_mismatch',
      'duplicate_claim',
      'unmatched_bank_credit',
      'settlement_adjustment',
      'rounding_variance',
      'missing_gst_evidence',
      'tax_classification_unavailable'
    )
  ),
  CONSTRAINT "razorpay_settlement_exc_status_check" CHECK(
    `status` IN (
      'open_under_investigation',
      'matched_manually',
      'adjusted_to_5990',
      'adjusted_to_4330',
      'gst_evidence_verified',
      'dismissed_rejected'
    )
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `razorpay_settlement_exc_number_uidx` ON `razorpay_settlement_exceptions` (`exception_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `razorpay_settlement_exc_idemp_uidx` ON `razorpay_settlement_exceptions` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `razorpay_settlement_exc_settlement_idx` ON `razorpay_settlement_exceptions` (`settlement_id`, `status`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `razorpay_settlements_insert_guard`
BEFORE INSERT ON `razorpay_settlements`
WHEN NEW.`status` IN ('verified_posted', 'verified_legacy', 'rejected')
  OR NEW.`platform_journal_entry_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'razorpay_settlement_direct_final_insert_forbidden');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `razorpay_settlements_update_guard`
BEFORE UPDATE ON `razorpay_settlements`
WHEN NEW.`id` <> OLD.`id`
  OR NEW.`settlement_number` <> OLD.`settlement_number`
  OR NEW.`provider_settlement_id` <> OLD.`provider_settlement_id`
  OR NEW.`utr` <> OLD.`utr`
  OR NEW.`settlement_date` <> OLD.`settlement_date`
  OR NEW.`ingestion_source` <> OLD.`ingestion_source`
  OR NEW.`accounting_mode` <> OLD.`accounting_mode`
  OR NEW.`gross_capture_paise` <> OLD.`gross_capture_paise`
  OR NEW.`refund_deduction_paise` <> OLD.`refund_deduction_paise`
  OR NEW.`adjustment_paise` <> OLD.`adjustment_paise`
  OR NEW.`fee_paise` <> OLD.`fee_paise`
  OR NEW.`fee_tax_paise` <> OLD.`fee_tax_paise`
  OR NEW.`net_settlement_paise` <> OLD.`net_settlement_paise`
  OR NEW.`idempotency_key` <> OLD.`idempotency_key`
  OR NEW.`payload_hash` <> OLD.`payload_hash`
  OR NEW.`created_at` <> OLD.`created_at`
  OR OLD.`status` = 'rejected'
  OR (
    OLD.`status` IN ('verified_posted', 'verified_legacy')
    AND (
      NEW.`status` <> OLD.`status`
      OR NEW.`matched_gross_paise` <> OLD.`matched_gross_paise`
      OR NEW.`matched_refund_paise` <> OLD.`matched_refund_paise`
      OR NEW.`exception_count` <> OLD.`exception_count`
      OR NEW.`supplier_gstin` <> OLD.`supplier_gstin`
      OR NEW.`supplier_state_code` <> OLD.`supplier_state_code`
      OR NEW.`gst_supply_type` <> OLD.`gst_supply_type`
      OR NEW.`gst_tax_mode` <> OLD.`gst_tax_mode`
      OR NEW.`cgst_fee_paise` <> OLD.`cgst_fee_paise`
      OR NEW.`sgst_fee_paise` <> OLD.`sgst_fee_paise`
      OR NEW.`igst_fee_paise` <> OLD.`igst_fee_paise`
      OR NEW.`bank_statement_ref` <> OLD.`bank_statement_ref`
      OR NEW.`verification_date` IS NOT OLD.`verification_date`
      OR NEW.`verified_by_profile_id` IS NOT OLD.`verified_by_profile_id`
      OR NEW.`platform_journal_entry_id` IS NOT OLD.`platform_journal_entry_id`
      OR NEW.`rejection_reason` <> OLD.`rejection_reason`
    )
  )
  OR (
    NEW.`status` = 'verified_posted'
    AND (
      NEW.`platform_journal_entry_id` IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM `journal_entries` je
        WHERE je.`id` = NEW.`platform_journal_entry_id`
          AND je.`entity_scope` = 'platform'
          AND je.`vendor_id` IS NULL
          AND je.`status` = 'posted'
      )
      OR NOT EXISTS (
        SELECT 1 FROM `account_profiles` admin_profile
        WHERE admin_profile.`id` = NEW.`verified_by_profile_id`
          AND admin_profile.`role` = 'admin'
          AND admin_profile.`status` = 'active'
      )
    )
  )
  OR (
    NEW.`status` = 'verified_legacy'
    AND (
      NEW.`platform_journal_entry_id` IS NOT NULL
      OR NOT EXISTS (
        SELECT 1 FROM `account_profiles` admin_profile
        WHERE admin_profile.`id` = NEW.`verified_by_profile_id`
          AND admin_profile.`role` = 'admin'
          AND admin_profile.`status` = 'active'
      )
    )
  )
  OR (
    NEW.`status` = 'rejected'
    AND (
      length(trim(NEW.`rejection_reason`)) < 5
      OR NOT EXISTS (
        SELECT 1 FROM `account_profiles` admin_profile
        WHERE admin_profile.`id` = NEW.`verified_by_profile_id`
          AND admin_profile.`role` = 'admin'
          AND admin_profile.`status` = 'active'
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'razorpay_settlement_immutable_or_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `razorpay_settlements_no_delete`
BEFORE DELETE ON `razorpay_settlements`
BEGIN
  SELECT RAISE(ABORT, 'razorpay_settlement_audit_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `razorpay_settlement_items_no_delete`
BEFORE DELETE ON `razorpay_settlement_items`
BEGIN
  SELECT RAISE(ABORT, 'razorpay_settlement_audit_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `razorpay_settlement_items_update_guard`
BEFORE UPDATE ON `razorpay_settlement_items`
WHEN EXISTS (
  SELECT 1 FROM `razorpay_settlements` s
  WHERE s.`id` = OLD.`settlement_id`
    AND s.`status` IN ('verified_posted', 'verified_legacy', 'rejected')
)
BEGIN
  SELECT RAISE(ABORT, 'razorpay_settlement_audit_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `razorpay_settlement_exc_update_guard`
BEFORE UPDATE ON `razorpay_settlement_exceptions`
WHEN NEW.`id` <> OLD.`id`
  OR NEW.`exception_number` <> OLD.`exception_number`
  OR NEW.`settlement_id` <> OLD.`settlement_id`
  OR NEW.`settlement_item_id` IS NOT OLD.`settlement_item_id`
  OR NEW.`exception_type` <> OLD.`exception_type`
  OR NEW.`amount_paise` <> OLD.`amount_paise`
  OR NEW.`idempotency_key` <> OLD.`idempotency_key`
  OR NEW.`created_at` <> OLD.`created_at`
  OR OLD.`status` <> 'open_under_investigation'
  OR NEW.`status` = 'open_under_investigation'
  OR length(trim(NEW.`resolution_reason`)) < 5
  OR NOT EXISTS (
    SELECT 1 FROM `account_profiles` admin_profile
    WHERE admin_profile.`id` = NEW.`resolved_by_profile_id`
      AND admin_profile.`role` = 'admin'
      AND admin_profile.`status` = 'active'
  )
  OR (
    NEW.`status` IN ('adjusted_to_5990', 'adjusted_to_4330')
    AND (
      NEW.`resolution_journal_entry_id` IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM `journal_entries` je
        WHERE je.`id` = NEW.`resolution_journal_entry_id`
          AND je.`entity_scope` = 'platform'
          AND je.`vendor_id` IS NULL
          AND je.`status` = 'posted'
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'razorpay_settlement_exception_invalid_transition');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `razorpay_settlement_exc_no_delete`
BEFORE DELETE ON `razorpay_settlement_exceptions`
BEGIN
  SELECT RAISE(ABORT, 'razorpay_settlement_audit_immutable');
END;
--> statement-breakpoint
CREATE VIEW IF NOT EXISTS `v_razorpay_clearing_reconciliation` AS
SELECT
  COALESCE((
    SELECT SUM(jel.`debit_paise` - jel.`credit_paise`)
    FROM `journal_entry_lines` jel
    JOIN `journal_entries` je ON je.`id` = jel.`journal_entry_id`
    JOIN `chart_of_accounts` coa ON coa.`id` = jel.`account_id`
    WHERE coa.`code` = '1110'
      AND je.`entity_scope` = 'platform'
      AND je.`status` IN ('posted', 'reversed')
  ), 0) AS `gl_1110_platform_balance_paise`,
  COALESCE((
    SELECT SUM(jel.`debit_paise` - jel.`credit_paise`)
    FROM `journal_entry_lines` jel
    JOIN `journal_entries` je ON je.`id` = jel.`journal_entry_id`
    JOIN `chart_of_accounts` coa ON coa.`id` = jel.`account_id`
    WHERE coa.`code` = '1110'
      AND je.`entity_scope` = 'vendor'
      AND je.`status` IN ('posted', 'reversed')
  ), 0) AS `gl_1110_legacy_vendor_balance_paise`,
  COALESCE((
    SELECT SUM(rs.`net_settlement_paise`)
    FROM `razorpay_settlements` rs
    WHERE rs.`status` = 'verified_posted'
  ), 0) AS `settled_net_bank_paise`,
  COALESCE((
    SELECT SUM(rs.`fee_paise`)
    FROM `razorpay_settlements` rs
    WHERE rs.`status` = 'verified_posted'
  ), 0) AS `settled_mdr_fee_paise`,
  COALESCE((
    SELECT SUM(rs.`fee_tax_paise`)
    FROM `razorpay_settlements` rs
    WHERE rs.`status` = 'verified_posted'
  ), 0) AS `settled_fee_gst_paise`,
  COALESCE((
    SELECT COUNT(*)
    FROM `razorpay_settlement_exceptions` exc
    WHERE exc.`status` = 'open_under_investigation'
  ), 0) AS `open_exception_count`;
--> statement-breakpoint
INSERT OR IGNORE INTO `entity_sequences` (`entity_name`, `last_value`)
VALUES
  ('razorpay_settlements', COALESCE((SELECT MAX(`id`) FROM `razorpay_settlements`), 0)),
  ('razorpay_settlement_exceptions', COALESCE((SELECT MAX(`id`) FROM `razorpay_settlement_exceptions`), 0));
