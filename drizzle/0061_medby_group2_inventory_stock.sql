-- Medby Group 2: Inventory and Stock Management Engine (D1 / SQLite)
-- 1) Branch-scoped batch uniqueness (`vendor_id, branch_id, product_id, batch_number`)
-- 2) Non-saleable return quantity separation (`damaged_quantity`, `expired_quantity`)
-- 3) Database-enforced Available = Physical - Reserved >= 0 invariant on `pharmacy_inventory`
-- 4) Branch-isolated FEFO and atomic stock triggers (`order_items`, `offline_sale_items`)
-- 5) Branch scoping columns on `inventory_adjustments` and `inventory_count_sessions`
-- 6) Full 3-axis audit trail columns (`physical_*`, `reserved_*`, `available_*`, `product_id`) on `stock_ledger`

INSERT INTO `vendor_branches` (
	`vendor_id`, `branch_code`, `name`, `address`, `pincode`, `latitude`, `longitude`,
	`phone`, `pickup_enabled`, `service_enabled`, `service_radius_km`, `is_default`, `status`
)
SELECT
	v.`id`,
	'MAIN',
	COALESCE(NULLIF(trim(v.`business_name`), ''), 'Main Branch'),
	v.`address`,
	'',
	'',
	'',
	'',
	1,
	1,
	5,
	1,
	'active'
FROM `vendors` v
WHERE NOT EXISTS (
	SELECT 1 FROM `vendor_branches` vb WHERE vb.`vendor_id` = v.`id` AND vb.`is_default` = 1
);
--> statement-breakpoint

UPDATE `pharmacy_inventory`
SET `branch_id` = (
	SELECT vb.`id` FROM `vendor_branches` vb
	WHERE vb.`vendor_id` = `pharmacy_inventory`.`vendor_id` AND vb.`is_default` = 1
	LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint

ALTER TABLE `pharmacy_inventory` ADD `damaged_quantity` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `pharmacy_inventory` ADD `expired_quantity` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint

DROP INDEX IF EXISTS `pharmacy_inventory_batch_uidx`;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `pharmacy_inventory_batch_uidx` ON `pharmacy_inventory` (`vendor_id`, `branch_id`, `product_id`, `batch_number`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `pharmacy_inventory_branch_fefo_idx` ON `pharmacy_inventory` (`vendor_id`, `branch_id`, `product_id`, `active`, `quarantine_status`, `expiry_date`, `id`);
--> statement-breakpoint

CREATE TRIGGER IF NOT EXISTS `pharmacy_inventory_bounds_insert_guard`
BEFORE INSERT ON `pharmacy_inventory`
WHEN NEW.quantity < 0
	OR NEW.reserved_quantity < 0
	OR (NEW.quantity - NEW.reserved_quantity) < 0
	OR NEW.damaged_quantity < 0
	OR NEW.expired_quantity < 0
BEGIN
	SELECT RAISE(ABORT, 'inventory_allocation_bounds_invalid');
END;
--> statement-breakpoint

CREATE TRIGGER IF NOT EXISTS `pharmacy_inventory_bounds_update_guard`
BEFORE UPDATE ON `pharmacy_inventory`
WHEN NEW.quantity < 0
	OR NEW.reserved_quantity < 0
	OR (NEW.quantity - NEW.reserved_quantity) < 0
	OR NEW.damaged_quantity < 0
	OR NEW.expired_quantity < 0
BEGIN
	SELECT RAISE(ABORT, 'inventory_allocation_bounds_invalid');
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `order_items_validate_atomic_stock`;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `order_items_validate_atomic_stock`
BEFORE INSERT ON `order_items`
WHEN NEW.quantity <= 0 OR NOT EXISTS (
	SELECT 1
	FROM pharmacy_inventory chosen
	JOIN orders sale ON sale.id = NEW.order_id
	WHERE chosen.id = NEW.inventory_id
		AND chosen.vendor_id = sale.vendor_id
		AND (sale.branch_id IS NULL OR chosen.branch_id IS NULL OR chosen.branch_id = sale.branch_id)
		AND chosen.product_id = NEW.product_id
		AND chosen.batch_number = NEW.batch_number
		AND chosen.active = 1
		AND chosen.quarantine_status = 'available'
		AND chosen.expiry_date IS NOT NULL
		AND date(chosen.expiry_date) >= date('now')
		AND (chosen.quantity - chosen.reserved_quantity) >= NEW.quantity
)
BEGIN
	SELECT RAISE(ABORT, 'stock_unavailable');
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `order_items_validate_fefo`;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `order_items_validate_fefo`
BEFORE INSERT ON `order_items`
WHEN EXISTS (
	SELECT 1
	FROM pharmacy_inventory chosen
	JOIN pharmacy_inventory earlier
		ON earlier.vendor_id = chosen.vendor_id
		AND COALESCE(earlier.branch_id, 0) = COALESCE(chosen.branch_id, 0)
		AND earlier.product_id = chosen.product_id
	WHERE chosen.id = NEW.inventory_id
		AND earlier.id <> chosen.id
		AND earlier.active = 1
		AND earlier.quarantine_status = 'available'
		AND earlier.expiry_date IS NOT NULL
		AND date(earlier.expiry_date) >= date('now')
		AND (earlier.quantity - earlier.reserved_quantity) > 0
		AND (date(earlier.expiry_date) < date(chosen.expiry_date)
			OR (date(earlier.expiry_date) = date(chosen.expiry_date) AND earlier.id < chosen.id))
)
BEGIN
	SELECT RAISE(ABORT, 'fefo_violation');
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `offline_sale_stock_guard`;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `offline_sale_stock_guard`
BEFORE INSERT ON `offline_sale_items`
WHEN NEW.quantity <= 0 OR NOT EXISTS (
	SELECT 1 FROM offline_sales sale
	JOIN pharmacy_inventory inventory ON inventory.id = NEW.inventory_id
	JOIN products product ON product.id = inventory.product_id
	JOIN vendors vendor ON vendor.id = sale.vendor_id
	WHERE sale.id = NEW.offline_sale_id
		AND inventory.vendor_id = sale.vendor_id
		AND (sale.branch_id IS NULL OR inventory.branch_id IS NULL OR inventory.branch_id = sale.branch_id)
		AND inventory.product_id = NEW.product_id
		AND inventory.batch_number = NEW.batch_number
		AND inventory.expiry_date = NEW.expiry_date
		AND inventory.sale_price_paise = NEW.unit_price_paise
		AND inventory.gst_percent = NEW.gst_percent
		AND inventory.active = 1 AND product.active = 1
		AND inventory.quarantine_status = 'available'
		AND inventory.cold_chain_status IN ('not_applicable','within_range')
		AND date(inventory.expiry_date) >= date('now')
		AND (inventory.quantity - inventory.reserved_quantity) >= NEW.quantity
		AND vendor.approval_status = 'approved' AND vendor.compliance_status = 'verified' AND vendor.suspended_at IS NULL
		AND inventory.id = (
			SELECT first.id FROM pharmacy_inventory first
			WHERE first.vendor_id = inventory.vendor_id
				AND COALESCE(first.branch_id, 0) = COALESCE(inventory.branch_id, 0)
				AND first.product_id = inventory.product_id
				AND first.active = 1 AND first.quarantine_status = 'available'
				AND first.cold_chain_status IN ('not_applicable','within_range')
				AND date(first.expiry_date) >= date('now') AND (first.quantity - first.reserved_quantity) > 0
			ORDER BY date(first.expiry_date), first.id LIMIT 1
		)
)
BEGIN
	SELECT RAISE(ABORT, 'offline_sale_stock_invalid');
END;
--> statement-breakpoint

ALTER TABLE `inventory_count_sessions` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
ALTER TABLE `inventory_adjustments` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
UPDATE `inventory_adjustments`
SET `branch_id` = (
	SELECT inv.`branch_id` FROM `pharmacy_inventory` inv WHERE inv.`id` = `inventory_adjustments`.`inventory_id` LIMIT 1
)
WHERE `branch_id` IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `inventory_adjustments_branch_idx` ON `inventory_adjustments` (`vendor_id`, `branch_id`, `id`);
--> statement-breakpoint

ALTER TABLE `stock_ledger` ADD `product_id` integer REFERENCES `products`(`id`);
--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD `physical_before` integer;
--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD `physical_after` integer;
--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD `reserved_before` integer;
--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD `reserved_after` integer;
--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD `available_before` integer;
--> statement-breakpoint
ALTER TABLE `stock_ledger` ADD `available_after` integer;
--> statement-breakpoint
UPDATE `stock_ledger`
SET `product_id` = COALESCE(`product_id`, (SELECT inv.`product_id` FROM `pharmacy_inventory` inv WHERE inv.`id` = `stock_ledger`.`inventory_id` LIMIT 1)),
	`physical_before` = COALESCE(`physical_before`, `quantity_before`, `balance_after` - `quantity_delta`),
	`physical_after` = COALESCE(`physical_after`, `balance_after`)
WHERE `product_id` IS NULL OR `physical_before` IS NULL OR `physical_after` IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `stock_ledger_vendor_product_idx` ON `stock_ledger` (`vendor_id`, `product_id`, `id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `stock_ledger_vendor_branch_prod_idx` ON `stock_ledger` (`vendor_id`, `branch_id`, `product_id`, `id`);
