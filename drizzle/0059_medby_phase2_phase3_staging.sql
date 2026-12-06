-- Phase 2 & 3 Staging Extensions:
-- 1) Multi-branch pharmacy architecture (`vendor_branches`, `vendor_branch_pincodes`)
--    plus `branch_id` columns on branch-scoped tables (preserving `vendor_id` tenancy).
-- 2) Multi-ingredient product composition (`product_ingredients`), structured clinical
--    information (`product_clinical_info`), product presentation/equivalence fields
--    (`marketer`, `route_of_administration`, `release_type`, `image_url`, `image_document_id`,
--    `units_per_pack`), and pack-to-unit conversion fields on POs and receipts.
-- 3) Immutable `stock_ledger` enrichment (`branch_id`, `quantity_before`, `batch_number`).

CREATE TABLE IF NOT EXISTS `vendor_branches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`vendor_id` integer NOT NULL,
	`branch_code` text DEFAULT 'MAIN' NOT NULL,
	`name` text NOT NULL,
	`address` text DEFAULT '' NOT NULL,
	`pincode` text DEFAULT '' NOT NULL,
	`latitude` text DEFAULT '' NOT NULL,
	`longitude` text DEFAULT '' NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`pickup_enabled` integer DEFAULT 1 NOT NULL,
	`service_enabled` integer DEFAULT 1 NOT NULL,
	`service_radius_km` integer DEFAULT 5 NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
	CHECK (`status` IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `vendor_branches_vendor_code_uidx` ON `vendor_branches` (`vendor_id`, `branch_code`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `vendor_branches_pincode_idx` ON `vendor_branches` (`pincode`, `status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `vendor_branches_vendor_default_idx` ON `vendor_branches` (`vendor_id`, `is_default`, `status`);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `vendor_branch_pincodes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`vendor_id` integer NOT NULL,
	`branch_id` integer NOT NULL,
	`pincode` text NOT NULL,
	`delivery_enabled` integer DEFAULT 1 NOT NULL,
	`pickup_enabled` integer DEFAULT 1 NOT NULL,
	`estimated_eta_minutes` integer DEFAULT 45 NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`branch_id`) REFERENCES `vendor_branches`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `vendor_branch_pincodes_uidx` ON `vendor_branch_pincodes` (`branch_id`, `pincode`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `vendor_branch_pincodes_pin_idx` ON `vendor_branch_pincodes` (`pincode`, `active`);
--> statement-breakpoint

INSERT INTO `vendor_branches` (
	`vendor_id`, `branch_code`, `name`, `address`, `pincode`, `latitude`, `longitude`,
	`phone`, `pickup_enabled`, `service_enabled`, `service_radius_km`, `is_default`, `status`
)
SELECT
	v.`id`,
	'MAIN',
	COALESCE(NULLIF(trim(v.`business_name`), ''), 'Main Branch'),
	COALESCE(NULLIF(trim(vpl.`address`), ''), v.`address`),
	'',
	COALESCE(vpl.`latitude`, ''),
	COALESCE(vpl.`longitude`, ''),
	'',
	COALESCE(vpl.`pickup_enabled`, 1),
	COALESCE(vpl.`service_enabled`, 1),
	COALESCE(vpl.`service_radius_km`, 5),
	1,
	'active'
FROM `vendors` v
LEFT JOIN `vendor_public_locations` vpl ON vpl.`vendor_id` = v.`id`
WHERE NOT EXISTS (
	SELECT 1 FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = v.`id` AND vb.`is_default` = 1
);
--> statement-breakpoint

ALTER TABLE `vendor_staff` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `vendor_staff_branch_idx` ON `vendor_staff` (`branch_id`, `status`);
--> statement-breakpoint
ALTER TABLE `pharmacy_inventory` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
UPDATE `pharmacy_inventory`
SET `branch_id` = (
	SELECT vb.`id` FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = `pharmacy_inventory`.`vendor_id` AND vb.`is_default` = 1
	LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `pharmacy_inventory_branch_product_idx` ON `pharmacy_inventory` (`branch_id`, `product_id`, `active`);
--> statement-breakpoint

ALTER TABLE `purchase_orders` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `source_document_id` integer REFERENCES `stored_documents`(`id`);
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `ocr_extracted_json` text DEFAULT '' NOT NULL;
--> statement-breakpoint
UPDATE `purchase_orders`
SET `branch_id` = (
	SELECT vb.`id` FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = `purchase_orders`.`vendor_id` AND vb.`is_default` = 1
	LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `purchase_orders_branch_date_idx` ON `purchase_orders` (`branch_id`, `invoice_date`);
--> statement-breakpoint

ALTER TABLE `purchase_order_items` ADD `ordered_pack_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_order_items` ADD `units_per_pack` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_order_items` ADD `received_pack_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_order_items` ADD `pack_label` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_order_items` ADD `discount_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint

ALTER TABLE `purchase_receipts` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
ALTER TABLE `purchase_receipts` ADD `source_document_id` integer REFERENCES `stored_documents`(`id`);
--> statement-breakpoint
UPDATE `purchase_receipts`
SET `branch_id` = (
	SELECT vb.`id` FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = `purchase_receipts`.`vendor_id` AND vb.`is_default` = 1
	LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint

ALTER TABLE `purchase_receipt_items` ADD `received_pack_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `units_per_pack` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint

ALTER TABLE `offline_sales` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
UPDATE `offline_sales`
SET `branch_id` = (
	SELECT vb.`id` FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = `offline_sales`.`vendor_id` AND vb.`is_default` = 1
	LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `offline_sales_branch_date_idx` ON `offline_sales` (`branch_id`, `created_at`);
--> statement-breakpoint

ALTER TABLE `orders` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
UPDATE `orders`
SET `branch_id` = (
	SELECT vb.`id` FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = `orders`.`vendor_id` AND vb.`is_default` = 1
	LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `orders_branch_created_idx` ON `orders` (`branch_id`, `created_at`);
--> statement-breakpoint

ALTER TABLE `sales_returns` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
UPDATE `sales_returns`
SET `branch_id` = (
	SELECT vb.`id` FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = `sales_returns`.`vendor_id` AND vb.`is_default` = 1
	LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint

ALTER TABLE `supplier_returns` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
UPDATE `supplier_returns`
SET `branch_id` = (
	SELECT vb.`id` FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = `supplier_returns`.`vendor_id` AND vb.`is_default` = 1
	LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint

-- Append-only `stock_ledger` enforces immutability (`stock_ledger_no_update`), so historical
-- rows derive `quantity_before = balance_after - quantity_delta` cleanly on read while new rows
-- store explicit `branch_id`, `quantity_before`, and `batch_number`.
ALTER TABLE `stock_ledger` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD `quantity_before` integer;
--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD `batch_number` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `stock_ledger_branch_idx` ON `stock_ledger` (`branch_id`, `created_at`);
--> statement-breakpoint

ALTER TABLE `products` ADD `marketer` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD `route_of_administration` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD `release_type` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD `image_url` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD `image_document_id` integer REFERENCES `stored_documents`(`id`);
--> statement-breakpoint
ALTER TABLE `products` ADD `units_per_pack` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `products_normalized_generic_idx` ON `products` (`normalized_generic_name`, `governance_status`, `active`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `products_normalized_trade_idx` ON `products` (`normalized_trade_name`, `governance_status`, `active`);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `product_ingredients` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`product_id` integer NOT NULL,
	`ingredient_name` text NOT NULL,
	`normalized_ingredient_name` text NOT NULL,
	`strength_value` text DEFAULT '' NOT NULL,
	`strength_unit` text DEFAULT '' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `product_ingredients_product_idx` ON `product_ingredients` (`product_id`, `sort_order`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `product_ingredients_match_idx` ON `product_ingredients` (`normalized_ingredient_name`, `strength_value`, `strength_unit`);
--> statement-breakpoint

INSERT INTO `product_ingredients` (
	`product_id`, `ingredient_name`, `normalized_ingredient_name`, `strength_value`, `strength_unit`, `sort_order`
)
SELECT
	p.`id`,
	p.`generic_name`,
	p.`normalized_generic_name`,
	COALESCE(p.`strength_value`, ''),
	COALESCE(p.`strength_unit`, ''),
	0
FROM `products` p
WHERE trim(COALESCE(p.`normalized_generic_name`, '')) <> ''
	AND NOT EXISTS (
		SELECT 1 FROM `product_ingredients` pi WHERE pi.`product_id` = p.`id`
	);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `product_clinical_info` (
	`product_id` integer PRIMARY KEY NOT NULL,
	`plain_description` text DEFAULT '' NOT NULL,
	`approved_uses` text DEFAULT '' NOT NULL,
	`how_it_works` text DEFAULT '' NOT NULL,
	`directions_for_use` text DEFAULT '' NOT NULL,
	`common_side_effects` text DEFAULT '' NOT NULL,
	`important_warnings` text DEFAULT '' NOT NULL,
	`storage_instructions` text DEFAULT '' NOT NULL,
	`faqs_json` text DEFAULT '[]' NOT NULL,
	`clinical_reviewer` text DEFAULT '' NOT NULL,
	`reviewer_credentials` text DEFAULT '' NOT NULL,
	`last_reviewed_at` text,
	`review_status` text DEFAULT 'needs_review' NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CHECK (`review_status` IN ('reviewed', 'needs_review'))
);
