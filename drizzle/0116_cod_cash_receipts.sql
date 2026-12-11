-- Cash a rider handed in, confirmed by an administrator while accounting is switched off.
-- It records receipt only: no journal entry, and the accounting tables are not touched.
CREATE TABLE IF NOT EXISTS `cod_cash_receipts` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `remittance_id` integer NOT NULL,
  `expected_paise` integer NOT NULL,
  `received_paise` integer NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `received_by_profile_id` integer NOT NULL,
  `received_date` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`remittance_id`) REFERENCES `cod_remittances`(`id`),
  FOREIGN KEY (`received_by_profile_id`) REFERENCES `account_profiles`(`id`),
  CONSTRAINT "cod_cash_receipts_amount_check" CHECK(`received_paise` > 0 AND `received_paise` <= `expected_paise`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `cod_cash_receipts_remittance_uidx` ON `cod_cash_receipts` (`remittance_id`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_cash_receipts_no_update`
BEFORE UPDATE ON `cod_cash_receipts`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `cod_cash_receipts_no_delete`
BEFORE DELETE ON `cod_cash_receipts`
BEGIN
  SELECT RAISE(ABORT, 'cod_audit_record_immutable');
END;
