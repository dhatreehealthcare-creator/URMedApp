CREATE TABLE IF NOT EXISTS `accounting_cutover_configs` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `entity_scope` text NOT NULL,
  `vendor_id` integer,
  `cutover_date` text,
  `gl_enabled` integer DEFAULT 0 NOT NULL,
  `approved_by_profile_id` integer,
  `approval_note` text DEFAULT '' NOT NULL,
  `activated_at` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`approved_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "accounting_cutover_configs_scope_check" CHECK((`entity_scope` = 'vendor' AND `vendor_id` IS NOT NULL) OR (`entity_scope` = 'platform' AND `vendor_id` IS NULL)),
  CONSTRAINT "accounting_cutover_configs_enabled_check" CHECK(`gl_enabled` IN (0, 1)),
  CONSTRAINT "accounting_cutover_configs_state_check" CHECK((`gl_enabled` = 0 AND `cutover_date` IS NULL) OR (`gl_enabled` = 1 AND `cutover_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `accounting_cutover_configs_vendor_uidx`
  ON `accounting_cutover_configs` (`vendor_id`) WHERE `entity_scope` = 'vendor';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `accounting_cutover_configs_platform_uidx`
  ON `accounting_cutover_configs` (`entity_scope`) WHERE `entity_scope` = 'platform';
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_cutover_configs_insert_guard`
BEFORE INSERT ON `accounting_cutover_configs`
WHEN (
  NEW.`gl_enabled` = 1
  AND (
    NEW.`approved_by_profile_id` IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM `account_profiles` actor
      WHERE actor.`id` = NEW.`approved_by_profile_id`
        AND actor.`role` = 'admin'
        AND actor.`status` = 'active'
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'cutover_admin_required');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_cutover_configs_lock_guard`
BEFORE UPDATE ON `accounting_cutover_configs`
WHEN (
    NEW.`id` <> OLD.`id`
    OR NEW.`entity_scope` <> OLD.`entity_scope`
    OR NEW.`vendor_id` IS NOT OLD.`vendor_id`
  )
  OR (
    OLD.`gl_enabled` = 1
    AND (NEW.`gl_enabled` <> 1 OR NEW.`cutover_date` IS NOT OLD.`cutover_date`)
    AND EXISTS (
      SELECT 1 FROM `journal_entries` je
      WHERE je.`entity_scope` = OLD.`entity_scope`
        AND je.`vendor_id` IS OLD.`vendor_id`
        AND je.`entry_type` IN ('system_posting', 'opening_balance')
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'cutover_config_locked');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_cutover_configs_update_admin_guard`
BEFORE UPDATE ON `accounting_cutover_configs`
WHEN (
  NEW.`gl_enabled` = 1
  AND (
    NEW.`approved_by_profile_id` IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM `account_profiles` actor
      WHERE actor.`id` = NEW.`approved_by_profile_id`
        AND actor.`role` = 'admin'
        AND actor.`status` = 'active'
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'cutover_admin_required');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `accounting_cutover_configs_no_delete`
BEFORE DELETE ON `accounting_cutover_configs`
WHEN OLD.`gl_enabled` = 1
  AND EXISTS (
    SELECT 1 FROM `journal_entries` je
    WHERE je.`entity_scope` = OLD.`entity_scope`
      AND je.`vendor_id` IS OLD.`vendor_id`
      AND je.`entry_type` IN ('system_posting', 'opening_balance')
  )
BEGIN
  SELECT RAISE(ABORT, 'cutover_config_locked');
END;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `supplier_gstin` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `place_of_supply_state_code` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `supply_type` text DEFAULT '' NOT NULL CHECK (`supply_type` IN ('', 'intrastate', 'interstate'));
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `cgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `sgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `igst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_order_items` ADD `cgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_order_items` ADD `sgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_order_items` ADD `igst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `idempotency_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `request_fingerprint` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `supplier_gstin` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `place_of_supply_state_code` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `supply_type` text DEFAULT '' NOT NULL CHECK (`supply_type` IN ('', 'intrastate', 'interstate'));
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `subtotal_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `cgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `sgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `igst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `tax_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `total_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `purchase_receipts_vendor_idemp_uidx`
  ON `purchase_receipts` (`vendor_id`, `idempotency_key`) WHERE `idempotency_key` <> '';
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `cgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `sgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `igst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `idempotency_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `request_fingerprint` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `supplier_gstin` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `place_of_supply_state_code` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `supply_type` text DEFAULT '' NOT NULL CHECK (`supply_type` IN ('', 'intrastate', 'interstate'));
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `cgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `sgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `igst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `supplier_returns_vendor_idemp_uidx`
  ON `supplier_returns` (`vendor_id`, `idempotency_key`) WHERE `idempotency_key` <> '';
--> statement-breakpoint
ALTER TABLE `supplier_return_items` ADD `cgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_return_items` ADD `sgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_return_items` ADD `igst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO `entity_sequences` (`entity_name`, `last_value`)
VALUES
  ('purchase_receipts', COALESCE((SELECT MAX(`id`) FROM `purchase_receipts`), 0)),
  ('supplier_returns', COALESCE((SELECT MAX(`id`) FROM `supplier_returns`), 0));
--> statement-breakpoint
DROP TRIGGER IF EXISTS `supplier_return_quantity_guard`;
--> statement-breakpoint
CREATE TRIGGER `supplier_return_quantity_guard`
BEFORE INSERT ON `supplier_return_items`
WHEN NEW.`quantity` < 0
  OR NEW.`free_quantity` < 0
  OR (NEW.`quantity` + NEW.`free_quantity`) < 1
  OR COALESCE((SELECT `vendor_id` FROM `pharmacy_inventory` WHERE `id` = NEW.`inventory_id`), -1) <> COALESCE((SELECT `vendor_id` FROM `supplier_returns` WHERE `id` = NEW.`supplier_return_id`), -2)
  OR NEW.`inventory_id` <> COALESCE((SELECT `inventory_id` FROM `purchase_order_items` WHERE `id` = NEW.`purchase_order_item_id`), -1)
  OR (NEW.`quantity` + NEW.`free_quantity`) > COALESCE((SELECT `quantity` FROM `pharmacy_inventory` WHERE `id` = NEW.`inventory_id`), 0)
  OR NEW.`free_quantity` > COALESCE((SELECT COALESCE(`free_quantity`, 0) FROM `pharmacy_inventory` WHERE `id` = NEW.`inventory_id`), 0)
  OR NEW.`quantity` > (
    COALESCE((SELECT `received_quantity` FROM `purchase_order_items` WHERE `id` = NEW.`purchase_order_item_id`), 0)
    - COALESCE((SELECT SUM(items.`quantity`) FROM `supplier_return_items` items JOIN `supplier_returns` ret ON ret.`id` = items.`supplier_return_id` WHERE items.`purchase_order_item_id` = NEW.`purchase_order_item_id` AND ret.`status` <> 'cancelled'), 0)
  )
  OR NEW.`free_quantity` > (
    COALESCE((SELECT `received_free_quantity` FROM `purchase_order_items` WHERE `id` = NEW.`purchase_order_item_id`), 0)
    - COALESCE((SELECT SUM(items.`free_quantity`) FROM `supplier_return_items` items JOIN `supplier_returns` ret ON ret.`id` = items.`supplier_return_id` WHERE items.`purchase_order_item_id` = NEW.`purchase_order_item_id` AND ret.`status` <> 'cancelled'), 0)
  )
BEGIN
  SELECT RAISE(ABORT, 'supplier_return_quantity_invalid');
END;
