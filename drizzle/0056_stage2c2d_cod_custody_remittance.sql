CREATE TABLE IF NOT EXISTS `cod_custody_policies` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `agent_id` integer,
  `max_cod_custody_paise` integer DEFAULT 2500000 NOT NULL,
  `max_remittance_age_hours` integer DEFAULT 48 NOT NULL,
  `auto_block_dispatch` integer DEFAULT 0 NOT NULL,
  `updated_by_profile_id` integer,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`agent_id`) REFERENCES `delivery_agents`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`updated_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "cod_custody_policies_cap_check" CHECK(`max_cod_custody_paise` >= 0),
  CONSTRAINT "cod_custody_policies_sla_check" CHECK(`max_remittance_age_hours` >= 1 AND `max_remittance_age_hours` <= 720),
  CONSTRAINT "cod_custody_policies_block_check" CHECK(`auto_block_dispatch` IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_custody_policies_default_uidx`
  ON `cod_custody_policies` ((1)) WHERE `agent_id` IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_custody_policies_agent_uidx`
  ON `cod_custody_policies` (`agent_id`) WHERE `agent_id` IS NOT NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO `cod_custody_policies` (
  `id`, `agent_id`, `max_cod_custody_paise`, `max_remittance_age_hours`, `auto_block_dispatch`
)
VALUES (1, NULL, 2500000, 48, 0);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_custody_policies_no_delete`
BEFORE DELETE ON `cod_custody_policies`
BEGIN
  SELECT RAISE(ABORT, 'cod_custody_policy_immutable');
END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cod_collections` (
  `id` integer PRIMARY KEY NOT NULL,
  `collection_number` text NOT NULL,
  `order_id` integer NOT NULL,
  `vendor_id` integer NOT NULL,
  `delivery_method` text NOT NULL,
  `assignment_id` integer,
  `agent_id` integer,
  `collected_by_profile_id` integer NOT NULL,
  `accounting_mode` text NOT NULL,
  `collection_date` text NOT NULL,
  `expected_amount_paise` integer NOT NULL,
  `collected_amount_paise` integer NOT NULL,
  `collection_shortage_paise` integer DEFAULT 0 NOT NULL,
  `remitted_paise` integer DEFAULT 0 NOT NULL,
  `verified_paise` integer DEFAULT 0 NOT NULL,
  `shortage_resolved_paise` integer DEFAULT 0 NOT NULL,
  `status` text NOT NULL,
  `proof_document_id` integer,
  `vendor_journal_entry_id` integer,
  `platform_journal_entry_id` integer,
  `idempotency_key` text NOT NULL,
  `collected_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`assignment_id`) REFERENCES `delivery_assignments`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`agent_id`) REFERENCES `delivery_agents`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`collected_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`proof_document_id`) REFERENCES `stored_documents`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`vendor_journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`platform_journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "cod_collections_method_check" CHECK(`delivery_method` IN ('urmed', 'pharmacy', 'pickup')),
  CONSTRAINT "cod_collections_mode_check" CHECK(`accounting_mode` IN ('legacy', 'gl')),
  CONSTRAINT "cod_collections_date_check" CHECK(`collection_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "cod_collections_amounts_check" CHECK(
    `expected_amount_paise` >= 0
    AND `collected_amount_paise` >= 0
    AND `collected_amount_paise` = `expected_amount_paise`
    AND `collection_shortage_paise` = 0
    AND `remitted_paise` >= 0
    AND `verified_paise` >= 0
    AND `shortage_resolved_paise` >= 0
    AND `remitted_paise` <= `collected_amount_paise`
    AND `verified_paise` + `shortage_resolved_paise` <= `collected_amount_paise`
  ),
  CONSTRAINT "cod_collections_status_check" CHECK(
    `status` IN (
      'collected_by_rider',
      'remitted_pending_verification',
      'verified_settled',
      'settled_with_shortage',
      'vendor_self_collected',
      'cancelled_reversed'
    )
  ),
  CONSTRAINT "cod_collections_entity_scope_check" CHECK(
    (`delivery_method` = 'urmed' AND `agent_id` IS NOT NULL AND `assignment_id` IS NOT NULL AND `status` <> 'vendor_self_collected')
    OR (`delivery_method` IN ('pharmacy', 'pickup') AND `agent_id` IS NULL AND `platform_journal_entry_id` IS NULL AND `status` = 'vendor_self_collected')
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_collections_number_uidx` ON `cod_collections` (`collection_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_collections_order_uidx` ON `cod_collections` (`order_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_collections_idemp_uidx` ON `cod_collections` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cod_collections_agent_status_idx` ON `cod_collections` (`agent_id`, `status`, `collection_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cod_collections_vendor_status_idx` ON `cod_collections` (`vendor_id`, `status`, `collection_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cod_collections_status_collected_idx` ON `cod_collections` (`status`, `collected_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cod_remittances` (
  `id` integer PRIMARY KEY NOT NULL,
  `remittance_number` text NOT NULL,
  `agent_id` integer NOT NULL,
  `submitted_by_profile_id` integer NOT NULL,
  `submitted_date` text NOT NULL,
  `deposit_mode` text NOT NULL,
  `bank_account_code` text NOT NULL,
  `deposit_reference` text DEFAULT '' NOT NULL,
  `deposit_timestamp` text,
  `proof_document_id` integer,
  `allocated_amount_paise` integer NOT NULL,
  `claimed_amount_paise` integer NOT NULL,
  `verified_amount_paise` integer DEFAULT 0 NOT NULL,
  `variance_paise` integer DEFAULT 0 NOT NULL,
  `status` text DEFAULT 'submitted' NOT NULL,
  `rejection_reason` text DEFAULT '' NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `verification_journal_entry_id` integer,
  `idempotency_key` text NOT NULL,
  `request_fingerprint` text NOT NULL,
  `submitted_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `verified_at` text,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`agent_id`) REFERENCES `delivery_agents`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`submitted_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`proof_document_id`) REFERENCES `stored_documents`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`verification_journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "cod_remittances_date_check" CHECK(`submitted_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "cod_remittances_mode_check" CHECK(`deposit_mode` IN ('bank_deposit', 'upi_transfer', 'neft_imps', 'company_cash_office')),
  CONSTRAINT "cod_remittances_account_check" CHECK(`bank_account_code` IN ('1011', '1012')),
  CONSTRAINT "cod_remittances_proof_rule_check" CHECK(
    (`deposit_mode` = 'company_cash_office' AND `bank_account_code` = '1011')
    OR (`deposit_mode` IN ('bank_deposit', 'upi_transfer', 'neft_imps') AND `bank_account_code` = '1012' AND `proof_document_id` IS NOT NULL AND length(trim(`deposit_reference`)) >= 4)
  ),
  CONSTRAINT "cod_remittances_amounts_check" CHECK(
    `allocated_amount_paise` > 0
    AND `claimed_amount_paise` = `allocated_amount_paise`
    AND `verified_amount_paise` >= 0
    AND `verified_amount_paise` <= `allocated_amount_paise`
    AND `variance_paise` <= 0
  ),
  CONSTRAINT "cod_remittances_status_check" CHECK(`status` IN ('submitted', 'under_review', 'verified_matched', 'verified_short', 'rejected'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_remittances_number_uidx` ON `cod_remittances` (`remittance_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_remittances_agent_idemp_uidx` ON `cod_remittances` (`agent_id`, `idempotency_key`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_remittances_bank_ref_uidx`
  ON `cod_remittances` (`deposit_mode`, upper(trim(`deposit_reference`)))
  WHERE `deposit_mode` <> 'company_cash_office' AND trim(`deposit_reference`) <> '' AND `status` <> 'rejected';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cod_remittances_status_date_idx` ON `cod_remittances` (`status`, `submitted_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cod_remittances_agent_status_idx` ON `cod_remittances` (`agent_id`, `status`, `submitted_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cod_remittance_allocations` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `remittance_id` integer NOT NULL,
  `collection_id` integer NOT NULL,
  `agent_id` integer NOT NULL,
  `allocated_paise` integer NOT NULL,
  `verified_paise` integer DEFAULT 0 NOT NULL,
  `status` text DEFAULT 'active' NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`remittance_id`) REFERENCES `cod_remittances`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`collection_id`) REFERENCES `cod_collections`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`agent_id`) REFERENCES `delivery_agents`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "cod_alloc_amount_check" CHECK(`allocated_paise` > 0 AND `verified_paise` >= 0 AND `verified_paise` <= `allocated_paise`),
  CONSTRAINT "cod_alloc_status_check" CHECK(`status` IN ('active', 'verified', 'released_rejected'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_alloc_remittance_collection_uidx` ON `cod_remittance_allocations` (`remittance_id`, `collection_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_alloc_active_collection_uidx`
  ON `cod_remittance_allocations` (`collection_id`) WHERE `status` IN ('active', 'verified');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cod_alloc_agent_idx` ON `cod_remittance_allocations` (`agent_id`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cod_deposit_verifications` (
  `id` integer PRIMARY KEY NOT NULL,
  `remittance_id` integer NOT NULL,
  `decision` text NOT NULL,
  `verified_by_profile_id` integer NOT NULL,
  `submitted_by_profile_id` integer NOT NULL,
  `expected_paise` integer NOT NULL,
  `verified_paise` integer NOT NULL,
  `variance_paise` integer NOT NULL,
  `bank_statement_ref` text DEFAULT '' NOT NULL,
  `verification_date` text NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `platform_journal_entry_id` integer,
  `idempotency_key` text NOT NULL,
  `verified_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`remittance_id`) REFERENCES `cod_remittances`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`verified_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`submitted_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`platform_journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "cod_verifications_decision_check" CHECK(`decision` IN ('verified_matched', 'verified_short', 'rejected')),
  CONSTRAINT "cod_verifications_non_self_check" CHECK(`verified_by_profile_id` <> `submitted_by_profile_id`),
  CONSTRAINT "cod_verifications_amounts_check" CHECK(
    `expected_paise` > 0
    AND `verified_paise` >= 0
    AND `verified_paise` <= `expected_paise`
    AND `variance_paise` <= 0
  ),
  CONSTRAINT "cod_verifications_date_check" CHECK(`verification_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_deposit_verifications_remittance_uidx` ON `cod_deposit_verifications` (`remittance_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_deposit_verifications_idemp_uidx` ON `cod_deposit_verifications` (`idempotency_key`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cod_discrepancies` (
  `id` integer PRIMARY KEY NOT NULL,
  `discrepancy_number` text NOT NULL,
  `agent_id` integer NOT NULL,
  `remittance_id` integer,
  `collection_id` integer,
  `discrepancy_type` text NOT NULL,
  `amount_paise` integer NOT NULL,
  `resolved_paise` integer DEFAULT 0 NOT NULL,
  `resolution_status` text DEFAULT 'open_under_investigation' NOT NULL,
  `recovery_reference` text DEFAULT '' NOT NULL,
  `approval_reason` text DEFAULT '' NOT NULL,
  `created_by_profile_id` integer NOT NULL,
  `approved_by_profile_id` integer,
  `initial_journal_entry_id` integer,
  `resolution_journal_entry_id` integer,
  `idempotency_key` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `resolved_at` text,
  FOREIGN KEY (`agent_id`) REFERENCES `delivery_agents`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`remittance_id`) REFERENCES `cod_remittances`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`collection_id`) REFERENCES `cod_collections`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`approved_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`initial_journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`resolution_journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "cod_discrepancies_type_check" CHECK(`discrepancy_type` = 'shortage'),
  CONSTRAINT "cod_discrepancies_amounts_check" CHECK(`amount_paise` > 0 AND `resolved_paise` >= 0 AND `resolved_paise` <= `amount_paise`),
  CONSTRAINT "cod_discrepancies_status_check" CHECK(`resolution_status` IN ('open_under_investigation', 'partially_resolved', 'recovered_from_rider', 'approved_shortage_writeoff'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_discrepancies_number_uidx` ON `cod_discrepancies` (`discrepancy_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_discrepancies_idemp_uidx` ON `cod_discrepancies` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cod_discrepancies_agent_status_idx` ON `cod_discrepancies` (`agent_id`, `resolution_status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cod_discrepancy_resolutions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `discrepancy_id` integer NOT NULL,
  `resolution_number` text NOT NULL,
  `resolution_type` text NOT NULL,
  `amount_paise` integer NOT NULL,
  `resolution_date` text NOT NULL,
  `deposit_mode` text DEFAULT '' NOT NULL,
  `reference_number` text DEFAULT '' NOT NULL,
  `reason` text NOT NULL,
  `approved_by_profile_id` integer NOT NULL,
  `journal_entry_id` integer,
  `idempotency_key` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`discrepancy_id`) REFERENCES `cod_discrepancies`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`approved_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "cod_disc_res_type_check" CHECK(`resolution_type` IN ('recovered_from_rider', 'approved_shortage_writeoff')),
  CONSTRAINT "cod_disc_res_amount_check" CHECK(`amount_paise` > 0),
  CONSTRAINT "cod_disc_res_date_check" CHECK(`resolution_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "cod_disc_res_reason_check" CHECK(length(trim(`reason`)) >= 5)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_disc_res_number_uidx` ON `cod_discrepancy_resolutions` (`resolution_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_disc_res_idemp_uidx` ON `cod_discrepancy_resolutions` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cod_disc_res_parent_idx` ON `cod_discrepancy_resolutions` (`discrepancy_id`, `id`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_collections_insert_guard`
BEFORE INSERT ON `cod_collections`
WHEN NOT EXISTS (
  SELECT 1 FROM `orders` o
  WHERE o.`id` = NEW.`order_id`
    AND o.`vendor_id` = NEW.`vendor_id`
    AND o.`payment_method` = 'cod'
    AND o.`delivery_method` = NEW.`delivery_method`
    AND o.`delivery_status` = 'delivered'
    AND o.`payment_status` IN ('paid', 'partially_refunded')
    AND o.`order_status` <> 'cancelled'
    AND NEW.`expected_amount_paise` = o.`total_paise`
    AND NEW.`collected_amount_paise` = o.`total_paise`
    AND NEW.`collection_shortage_paise` = 0
)
OR (
  NEW.`delivery_method` = 'urmed'
  AND NOT EXISTS (
    SELECT 1 FROM `delivery_assignments` a
    WHERE a.`id` = NEW.`assignment_id`
      AND a.`order_id` = NEW.`order_id`
      AND a.`agent_id` = NEW.`agent_id`
      AND a.`status` = 'delivered'
  )
)
OR (
  NEW.`accounting_mode` = 'gl' AND NEW.`delivery_method` = 'urmed' AND (
    NEW.`vendor_journal_entry_id` IS NULL
    OR NEW.`platform_journal_entry_id` IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM `journal_entries` vj
      WHERE vj.`id` = NEW.`vendor_journal_entry_id`
        AND vj.`entity_scope` = 'vendor'
        AND vj.`vendor_id` = NEW.`vendor_id`
        AND vj.`status` = 'posted'
    )
    OR NOT EXISTS (
      SELECT 1 FROM `journal_entries` pj
      WHERE pj.`id` = NEW.`platform_journal_entry_id`
        AND pj.`entity_scope` = 'platform'
        AND pj.`vendor_id` IS NULL
        AND pj.`status` = 'posted'
    )
  )
)
OR (
  NEW.`accounting_mode` = 'gl' AND NEW.`delivery_method` IN ('pharmacy', 'pickup') AND (
    NEW.`vendor_journal_entry_id` IS NULL
    OR NEW.`platform_journal_entry_id` IS NOT NULL
    OR NOT EXISTS (
      SELECT 1 FROM `journal_entries` vj
      WHERE vj.`id` = NEW.`vendor_journal_entry_id`
        AND vj.`entity_scope` = 'vendor'
        AND vj.`vendor_id` = NEW.`vendor_id`
        AND vj.`status` = 'posted'
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'cod_collection_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_collections_update_guard`
BEFORE UPDATE ON `cod_collections`
WHEN NEW.`id` <> OLD.`id`
  OR NEW.`collection_number` <> OLD.`collection_number`
  OR NEW.`order_id` <> OLD.`order_id`
  OR NEW.`vendor_id` <> OLD.`vendor_id`
  OR NEW.`delivery_method` <> OLD.`delivery_method`
  OR NEW.`assignment_id` IS NOT OLD.`assignment_id`
  OR NEW.`agent_id` IS NOT OLD.`agent_id`
  OR NEW.`collected_by_profile_id` <> OLD.`collected_by_profile_id`
  OR NEW.`accounting_mode` <> OLD.`accounting_mode`
  OR NEW.`collection_date` <> OLD.`collection_date`
  OR NEW.`expected_amount_paise` <> OLD.`expected_amount_paise`
  OR NEW.`collected_amount_paise` <> OLD.`collected_amount_paise`
  OR NEW.`collection_shortage_paise` <> OLD.`collection_shortage_paise`
  OR NEW.`vendor_journal_entry_id` IS NOT OLD.`vendor_journal_entry_id`
  OR NEW.`platform_journal_entry_id` IS NOT OLD.`platform_journal_entry_id`
  OR NEW.`idempotency_key` <> OLD.`idempotency_key`
  OR NEW.`collected_at` <> OLD.`collected_at`
  OR OLD.`status` IN ('verified_settled', 'vendor_self_collected', 'cancelled_reversed')
  OR (
    OLD.`status` = 'settled_with_shortage'
    AND (
      NEW.`status` <> 'settled_with_shortage'
      OR NEW.`remitted_paise` <> OLD.`remitted_paise`
      OR NEW.`verified_paise` <> OLD.`verified_paise`
      OR NEW.`shortage_resolved_paise` <= OLD.`shortage_resolved_paise`
      OR NEW.`verified_paise` + NEW.`shortage_resolved_paise` > OLD.`collected_amount_paise`
    )
  )
  OR (OLD.`status` = 'collected_by_rider' AND NEW.`status` <> 'remitted_pending_verification')
  OR (
    OLD.`status` = 'remitted_pending_verification'
    AND NEW.`status` NOT IN ('collected_by_rider', 'verified_settled', 'settled_with_shortage')
  )
BEGIN
  SELECT RAISE(ABORT, 'cod_collection_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_collections_no_delete`
BEFORE DELETE ON `cod_collections`
BEGIN
  SELECT RAISE(ABORT, 'cod_collection_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_remittances_insert_guard`
BEFORE INSERT ON `cod_remittances`
WHEN NEW.`status` <> 'submitted'
  OR NEW.`verified_amount_paise` <> 0
  OR NEW.`variance_paise` <> 0
  OR NEW.`verification_journal_entry_id` IS NOT NULL
  OR NEW.`verified_at` IS NOT NULL
  OR NOT EXISTS (
    SELECT 1 FROM `delivery_agents` da
    JOIN `account_profiles` ap ON ap.`id` = NEW.`submitted_by_profile_id`
    WHERE da.`id` = NEW.`agent_id`
      AND ap.`status` = 'active'
      AND (ap.`id` = da.`profile_id` AND ap.`role` = 'delivery')
  )
  OR (
    NEW.`proof_document_id` IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM `stored_documents` sd
      WHERE sd.`id` = NEW.`proof_document_id`
        AND sd.`owner_profile_id` = NEW.`submitted_by_profile_id`
        AND sd.`purpose` = 'cod_deposit_proof'
        AND sd.`status` = 'active'
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'cod_remittance_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_remittances_update_guard`
BEFORE UPDATE ON `cod_remittances`
WHEN NEW.`id` <> OLD.`id`
  OR NEW.`remittance_number` <> OLD.`remittance_number`
  OR NEW.`agent_id` <> OLD.`agent_id`
  OR NEW.`submitted_by_profile_id` <> OLD.`submitted_by_profile_id`
  OR NEW.`submitted_date` <> OLD.`submitted_date`
  OR NEW.`deposit_mode` <> OLD.`deposit_mode`
  OR NEW.`bank_account_code` <> OLD.`bank_account_code`
  OR NEW.`deposit_reference` <> OLD.`deposit_reference`
  OR NEW.`proof_document_id` IS NOT OLD.`proof_document_id`
  OR NEW.`allocated_amount_paise` <> OLD.`allocated_amount_paise`
  OR NEW.`claimed_amount_paise` <> OLD.`claimed_amount_paise`
  OR NEW.`idempotency_key` <> OLD.`idempotency_key`
  OR NEW.`request_fingerprint` <> OLD.`request_fingerprint`
  OR NEW.`submitted_at` <> OLD.`submitted_at`
  OR OLD.`status` IN ('verified_matched', 'verified_short', 'rejected')
  OR (OLD.`status` = 'submitted' AND NEW.`status` NOT IN ('under_review', 'verified_matched', 'verified_short', 'rejected'))
  OR (OLD.`status` = 'under_review' AND NEW.`status` NOT IN ('verified_matched', 'verified_short', 'rejected'))
  OR (NEW.`status` = 'rejected' AND (length(trim(NEW.`rejection_reason`)) < 5 OR NEW.`verified_amount_paise` <> 0 OR NEW.`verification_journal_entry_id` IS NOT NULL))
  OR (NEW.`status` IN ('verified_matched', 'verified_short') AND NEW.`verification_journal_entry_id` IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'cod_remittance_finalized');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_remittances_no_delete`
BEFORE DELETE ON `cod_remittances`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_remittance_allocations_insert_guard`
BEFORE INSERT ON `cod_remittance_allocations`
WHEN NEW.`status` <> 'active'
  OR NEW.`verified_paise` <> 0
  OR NOT EXISTS (
    SELECT 1 FROM `cod_remittances` r
    JOIN `cod_collections` c ON c.`id` = NEW.`collection_id`
    WHERE r.`id` = NEW.`remittance_id`
      AND r.`status` = 'submitted'
      AND r.`agent_id` = NEW.`agent_id`
      AND c.`agent_id` = NEW.`agent_id`
      AND c.`delivery_method` = 'urmed'
      AND c.`status` = 'collected_by_rider'
      AND NEW.`allocated_paise` = c.`collected_amount_paise`
  )
  OR (
    SELECT COALESCE(SUM(a.`allocated_paise`), 0)
    FROM `cod_remittance_allocations` a
    WHERE a.`collection_id` = NEW.`collection_id` AND a.`status` IN ('active', 'verified')
  ) + NEW.`allocated_paise` > (
    SELECT c2.`collected_amount_paise` FROM `cod_collections` c2 WHERE c2.`id` = NEW.`collection_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'cod_over_allocation');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_remittance_allocations_update_guard`
BEFORE UPDATE ON `cod_remittance_allocations`
WHEN NEW.`id` <> OLD.`id`
  OR NEW.`remittance_id` <> OLD.`remittance_id`
  OR NEW.`collection_id` <> OLD.`collection_id`
  OR NEW.`agent_id` <> OLD.`agent_id`
  OR NEW.`allocated_paise` <> OLD.`allocated_paise`
  OR OLD.`status` <> 'active'
  OR NEW.`status` NOT IN ('verified', 'released_rejected')
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_remittance_allocations_no_delete`
BEFORE DELETE ON `cod_remittance_allocations`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_deposit_verifications_insert_guard`
BEFORE INSERT ON `cod_deposit_verifications`
WHEN NOT EXISTS (
  SELECT 1 FROM `cod_remittances` r
  JOIN `account_profiles` admin_profile ON admin_profile.`id` = NEW.`verified_by_profile_id`
  WHERE r.`id` = NEW.`remittance_id`
    AND r.`status` IN ('submitted', 'under_review')
    AND r.`submitted_by_profile_id` = NEW.`submitted_by_profile_id`
    AND admin_profile.`role` = 'admin'
    AND admin_profile.`status` = 'active'
    AND NEW.`expected_paise` = r.`allocated_amount_paise`
)
OR NEW.`verified_by_profile_id` = NEW.`submitted_by_profile_id`
OR NEW.`verified_paise` > NEW.`expected_paise`
OR (NEW.`decision` = 'verified_matched' AND (NEW.`verified_paise` <> NEW.`expected_paise` OR NEW.`variance_paise` <> 0 OR NEW.`platform_journal_entry_id` IS NULL))
OR (NEW.`decision` = 'verified_short' AND (NEW.`verified_paise` >= NEW.`expected_paise` OR NEW.`verified_paise` < 1 OR NEW.`variance_paise` <> NEW.`verified_paise` - NEW.`expected_paise` OR NEW.`platform_journal_entry_id` IS NULL OR length(trim(NEW.`notes`)) < 5))
OR (NEW.`decision` = 'rejected' AND (NEW.`verified_paise` <> 0 OR NEW.`platform_journal_entry_id` IS NOT NULL OR length(trim(NEW.`notes`)) < 5))
OR (
  NEW.`platform_journal_entry_id` IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM `journal_entries` je
    WHERE je.`id` = NEW.`platform_journal_entry_id`
      AND je.`entity_scope` = 'platform'
      AND je.`vendor_id` IS NULL
      AND je.`status` = 'posted'
  )
)
BEGIN
  SELECT RAISE(ABORT, CASE
    WHEN NEW.`verified_by_profile_id` = NEW.`submitted_by_profile_id` THEN 'cod_self_verification_forbidden'
    WHEN NEW.`verified_paise` > NEW.`expected_paise` THEN 'cod_excess_verification_blocked'
    ELSE 'cod_verification_invalid'
  END);
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_deposit_verifications_no_update`
BEFORE UPDATE ON `cod_deposit_verifications`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_deposit_verifications_no_delete`
BEFORE DELETE ON `cod_deposit_verifications`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_discrepancies_insert_guard`
BEFORE INSERT ON `cod_discrepancies`
WHEN NEW.`discrepancy_type` <> 'shortage'
  OR NEW.`resolution_status` <> 'open_under_investigation'
  OR NEW.`resolved_paise` <> 0
  OR NOT EXISTS (
    SELECT 1 FROM `delivery_agents` da
    JOIN `account_profiles` admin_profile ON admin_profile.`id` = NEW.`created_by_profile_id`
    JOIN `cod_remittances` r ON r.`id` = NEW.`remittance_id`
    WHERE da.`id` = NEW.`agent_id`
      AND r.`agent_id` = da.`id`
      AND r.`status` = 'verified_short'
      AND NEW.`amount_paise` = ABS(r.`variance_paise`)
      AND admin_profile.`role` = 'admin'
      AND admin_profile.`status` = 'active'
      AND admin_profile.`id` <> da.`profile_id`
  )
BEGIN
  SELECT RAISE(ABORT, 'cod_discrepancy_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_discrepancies_update_guard`
BEFORE UPDATE ON `cod_discrepancies`
WHEN NEW.`id` <> OLD.`id`
  OR NEW.`discrepancy_number` <> OLD.`discrepancy_number`
  OR NEW.`agent_id` <> OLD.`agent_id`
  OR NEW.`remittance_id` IS NOT OLD.`remittance_id`
  OR NEW.`collection_id` IS NOT OLD.`collection_id`
  OR NEW.`discrepancy_type` <> OLD.`discrepancy_type`
  OR NEW.`amount_paise` <> OLD.`amount_paise`
  OR NEW.`created_by_profile_id` <> OLD.`created_by_profile_id`
  OR NEW.`idempotency_key` <> OLD.`idempotency_key`
  OR NEW.`created_at` <> OLD.`created_at`
  OR OLD.`resolved_paise` >= OLD.`amount_paise`
  OR NEW.`resolved_paise` <= OLD.`resolved_paise`
  OR NEW.`resolved_paise` > OLD.`amount_paise`
  OR NEW.`resolution_journal_entry_id` IS NULL
  OR NOT EXISTS (
    SELECT 1 FROM `account_profiles` admin_profile
    JOIN `delivery_agents` da ON da.`id` = OLD.`agent_id`
    WHERE admin_profile.`id` = NEW.`approved_by_profile_id`
      AND admin_profile.`role` = 'admin'
      AND admin_profile.`status` = 'active'
      AND admin_profile.`id` <> da.`profile_id`
  )
  OR NOT EXISTS (
    SELECT 1 FROM `journal_entries` je
    WHERE je.`id` = NEW.`resolution_journal_entry_id`
      AND je.`entity_scope` = 'platform'
      AND je.`vendor_id` IS NULL
      AND je.`status` = 'posted'
  )
BEGIN
  SELECT RAISE(ABORT, 'cod_discrepancy_over_resolved');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_discrepancies_no_delete`
BEFORE DELETE ON `cod_discrepancies`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_disc_res_insert_guard`
BEFORE INSERT ON `cod_discrepancy_resolutions`
WHEN NOT EXISTS (
  SELECT 1 FROM `cod_discrepancies` d
  JOIN `delivery_agents` da ON da.`id` = d.`agent_id`
  JOIN `account_profiles` admin_profile ON admin_profile.`id` = NEW.`approved_by_profile_id`
  WHERE d.`id` = NEW.`discrepancy_id`
    AND d.`resolved_paise` + NEW.`amount_paise` <= d.`amount_paise`
    AND admin_profile.`role` = 'admin'
    AND admin_profile.`status` = 'active'
    AND admin_profile.`id` <> da.`profile_id`
)
OR NEW.`journal_entry_id` IS NULL
OR NOT EXISTS (
  SELECT 1 FROM `journal_entries` je
  WHERE je.`id` = NEW.`journal_entry_id`
    AND je.`entity_scope` = 'platform'
    AND je.`vendor_id` IS NULL
    AND je.`status` = 'posted'
)
BEGIN
  SELECT RAISE(ABORT, 'cod_discrepancy_resolution_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_disc_res_no_update`
BEFORE UPDATE ON `cod_discrepancy_resolutions`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_disc_res_no_delete`
BEFORE DELETE ON `cod_discrepancy_resolutions`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
ALTER TABLE `refund_payouts` ADD `proof_document_id` integer REFERENCES `stored_documents`(`id`);
--> statement-breakpoint
DROP TRIGGER IF EXISTS `refund_payouts_insert_guard`;
--> statement-breakpoint
CREATE TRIGGER `refund_payouts_insert_guard`
BEFORE INSERT ON `refund_payouts`
WHEN NOT EXISTS (
  SELECT 1 FROM `sales_returns` sr
  WHERE sr.`id` = NEW.`sales_return_id`
    AND sr.`vendor_id` = NEW.`vendor_id`
    AND sr.`status` = 'completed'
    AND sr.`return_category` = 'post_delivery_return'
    AND (
      sr.`source_type` = 'offline'
      OR (
        sr.`source_type` = 'online'
        AND EXISTS (
          SELECT 1 FROM `orders` o
          WHERE o.`id` = sr.`source_id`
            AND o.`vendor_id` = sr.`vendor_id`
            AND o.`payment_method` = 'cod'
            AND o.`delivery_status` = 'delivered'
        )
      )
    )
    AND NEW.`amount_paise` <= MAX(0, sr.`refund_paise` - sr.`receivable_offset_paise`)
      - COALESCE((
        SELECT SUM(rp.`amount_paise`)
        FROM `refund_payouts` rp
        WHERE rp.`sales_return_id` = sr.`id`
          AND rp.`vendor_id` = NEW.`vendor_id`
          AND rp.`status` = 'completed'
      ), 0)
)
OR NOT EXISTS (
  SELECT 1 FROM `account_profiles` actor
  WHERE actor.`id` = NEW.`created_by_profile_id`
    AND actor.`status` = 'active'
    AND actor.`role` IN ('vendor', 'admin')
    AND NOT EXISTS (
      SELECT 1 FROM `delivery_agents` da WHERE da.`profile_id` = actor.`id`
    )
)
BEGIN
  SELECT RAISE(ABORT, 'refund_payout_invalid');
END;
--> statement-breakpoint
CREATE VIEW IF NOT EXISTS `v_cod_rider_custody_summary` AS
SELECT
  da.`id` AS `agent_id`,
  ap.`name` AS `agent_name`,
  COALESCE(SUM(CASE WHEN c.`delivery_method` = 'urmed' THEN c.`collected_amount_paise` ELSE 0 END), 0) AS `total_collected_paise`,
  COALESCE(SUM(CASE WHEN c.`status` = 'collected_by_rider' THEN c.`collected_amount_paise` - c.`remitted_paise` - c.`shortage_resolved_paise` ELSE 0 END), 0) AS `unremitted_cash_paise`,
  COALESCE(SUM(CASE WHEN c.`status` = 'remitted_pending_verification' THEN c.`remitted_paise` - c.`verified_paise` ELSE 0 END), 0) AS `pending_verification_paise`,
  COALESCE((
    SELECT COALESCE(SUM(d.`amount_paise` - d.`resolved_paise`), 0)
    FROM `cod_discrepancies` d
    WHERE d.`agent_id` = da.`id` AND d.`discrepancy_type` = 'shortage'
  ), 0) AS `open_shortage_paise`,
  COALESCE((
    SELECT COALESCE(SUM(jel.`debit_paise` - jel.`credit_paise`), 0)
    FROM `journal_entry_lines` jel
    JOIN `journal_entries` je ON je.`id` = jel.`journal_entry_id`
    JOIN `chart_of_accounts` coa ON coa.`id` = jel.`account_id`
    WHERE coa.`code` = '1120'
      AND je.`entity_scope` = 'platform'
      AND je.`status` IN ('posted', 'reversed')
      AND jel.`party_type` = 'rider'
      AND jel.`party_id` = da.`id`
  ), 0) AS `gl_1120_custody_balance_paise`,
  MIN(CASE WHEN c.`status` = 'collected_by_rider' THEN c.`collected_at` ELSE NULL END) AS `oldest_unremitted_collected_at`
FROM `delivery_agents` da
JOIN `account_profiles` ap ON ap.`id` = da.`profile_id`
LEFT JOIN `cod_collections` c ON c.`agent_id` = da.`id` AND c.`accounting_mode` = 'gl'
GROUP BY da.`id`, ap.`name`;
--> statement-breakpoint
INSERT OR IGNORE INTO `entity_sequences` (`entity_name`, `last_value`)
VALUES
  ('cod_collections', COALESCE((SELECT MAX(`id`) FROM `cod_collections`), 0)),
  ('cod_remittances', COALESCE((SELECT MAX(`id`) FROM `cod_remittances`), 0)),
  ('cod_deposit_verifications', COALESCE((SELECT MAX(`id`) FROM `cod_deposit_verifications`), 0)),
  ('cod_discrepancies', COALESCE((SELECT MAX(`id`) FROM `cod_discrepancies`), 0));
