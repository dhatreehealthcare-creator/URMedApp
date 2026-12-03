ALTER TABLE `pharmacy_inventory` ADD `free_quantity` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `inventory_adjustments` ADD `unit_cost_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `inventory_adjustments` ADD `cost_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `inventory_adjustments` ADD `free_quantity_delta` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD `captured_at` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `delivered_at` text;
--> statement-breakpoint
ALTER TABLE `orders` ADD `provider_settlement_ref` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `order_items` ADD `unit_cost_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `order_items` ADD `cost_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `offline_sale_items` ADD `unit_cost_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `offline_sale_items` ADD `cost_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `paid_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `purchase_price_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `gst_percent` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `taxable_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `tax_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_receipt_items` ADD `line_total_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `taxable_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_returns` ADD `tax_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_return_items` ADD `taxable_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_return_items` ADD `tax_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_return_items` ADD `gst_percent` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `supplier_return_items` ADD `free_quantity` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `gross_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `discount_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `taxable_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `cgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `sgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `igst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `tax_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `gross_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `discount_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `taxable_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `cgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `sgst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `igst_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `tax_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `cost_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `supplier_payments` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `payment_number` text NOT NULL,
  `vendor_id` integer NOT NULL,
  `supplier_id` integer NOT NULL,
  `purchase_order_id` integer NOT NULL,
  `idempotency_key` text NOT NULL,
  `request_fingerprint` text DEFAULT '' NOT NULL,
  `amount_paise` integer NOT NULL,
  `payment_mode` text NOT NULL,
  `reference_number` text DEFAULT '' NOT NULL,
  `payment_date` text NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `status` text DEFAULT 'completed' NOT NULL,
  `created_by_profile_id` integer NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`purchase_order_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "supplier_payments_amount_check" CHECK(`amount_paise` > 0),
  CONSTRAINT "supplier_payments_mode_check" CHECK(`payment_mode` IN ('bank_transfer', 'upi', 'cash', 'cheque', 'card')),
  CONSTRAINT "supplier_payments_status_check" CHECK(`status` IN ('completed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `supplier_payments_number_uidx` ON `supplier_payments` (`payment_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `supplier_payments_vendor_key_uidx` ON `supplier_payments` (`vendor_id`, `idempotency_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `supplier_payments_po_idx` ON `supplier_payments` (`purchase_order_id`, `id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `supplier_payments_vendor_supplier_idx` ON `supplier_payments` (`vendor_id`, `supplier_id`, `payment_date`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `supplier_payments_insert_guard`
BEFORE INSERT ON `supplier_payments`
WHEN NEW.`amount_paise` <= 0
  OR NEW.`status` <> 'completed'
  OR length(trim(NEW.`idempotency_key`)) < 8
  OR NEW.`payment_date` NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  OR NOT EXISTS (
    SELECT 1 FROM `purchase_orders` po
    WHERE po.`id` = NEW.`purchase_order_id`
      AND po.`vendor_id` = NEW.`vendor_id`
      AND po.`supplier_id` = NEW.`supplier_id`
      AND po.`status` IN ('partially_received', 'received', 'posted')
      AND NEW.`amount_paise` <= po.`total_paise`
        - COALESCE((
          SELECT SUM(sr.`total_paise`)
          FROM `supplier_returns` sr
          WHERE sr.`purchase_order_id` = po.`id`
            AND sr.`vendor_id` = NEW.`vendor_id`
            AND sr.`status` = 'completed'
        ), 0)
        - COALESCE((
          SELECT SUM(sp.`amount_paise`)
          FROM `supplier_payments` sp
          WHERE sp.`purchase_order_id` = po.`id`
            AND sp.`vendor_id` = NEW.`vendor_id`
            AND sp.`status` = 'completed'
        ), 0)
  )
BEGIN
  SELECT RAISE(ABORT, 'supplier_payment_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `supplier_payments_no_update`
BEFORE UPDATE ON `supplier_payments`
BEGIN
  SELECT RAISE(ABORT, 'supplier_payments_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `supplier_payments_no_delete`
BEFORE DELETE ON `supplier_payments`
BEGIN
  SELECT RAISE(ABORT, 'supplier_payments_immutable');
END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `customer_credit_collections` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `collection_number` text NOT NULL,
  `vendor_id` integer NOT NULL,
  `offline_sale_id` integer NOT NULL,
  `customer_profile_id` integer NOT NULL,
  `idempotency_key` text NOT NULL,
  `request_fingerprint` text DEFAULT '' NOT NULL,
  `amount_paise` integer NOT NULL,
  `payment_mode` text NOT NULL,
  `reference_number` text DEFAULT '' NOT NULL,
  `collection_date` text NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `status` text DEFAULT 'completed' NOT NULL,
  `created_by_profile_id` integer NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`offline_sale_id`) REFERENCES `offline_sales`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`customer_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "customer_credit_collections_amount_check" CHECK(`amount_paise` > 0),
  CONSTRAINT "customer_credit_collections_mode_check" CHECK(`payment_mode` IN ('cash', 'upi', 'card', 'bank_transfer')),
  CONSTRAINT "customer_credit_collections_status_check" CHECK(`status` IN ('completed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `customer_credit_collections_number_uidx` ON `customer_credit_collections` (`collection_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `customer_credit_collections_vendor_key_uidx` ON `customer_credit_collections` (`vendor_id`, `idempotency_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `customer_credit_collections_sale_idx` ON `customer_credit_collections` (`offline_sale_id`, `id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `customer_credit_collections_customer_idx` ON `customer_credit_collections` (`customer_profile_id`, `collection_date`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `customer_credit_collections_insert_guard`
BEFORE INSERT ON `customer_credit_collections`
WHEN NEW.`amount_paise` <= 0
  OR NEW.`status` <> 'completed'
  OR length(trim(NEW.`idempotency_key`)) < 8
  OR NEW.`collection_date` NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  OR NOT EXISTS (
    SELECT 1 FROM `offline_sales` sale
    JOIN `offline_sale_events` event ON event.`offline_sale_id` = sale.`id` AND event.`event_type` = 'completed'
    WHERE sale.`id` = NEW.`offline_sale_id`
      AND sale.`vendor_id` = NEW.`vendor_id`
      AND sale.`customer_profile_id` = NEW.`customer_profile_id`
      AND sale.`payment_mode` = 'credit'
      AND NEW.`amount_paise` <= sale.`total_paise`
        - COALESCE((
          SELECT SUM(sr.`refund_paise`)
          FROM `sales_returns` sr
          WHERE sr.`vendor_id` = NEW.`vendor_id`
            AND sr.`source_type` = 'offline'
            AND sr.`source_id` = sale.`id`
            AND sr.`status` <> 'cancelled'
        ), 0)
        - COALESCE((
          SELECT SUM(c.`amount_paise`)
          FROM `customer_credit_collections` c
          WHERE c.`offline_sale_id` = sale.`id`
            AND c.`vendor_id` = NEW.`vendor_id`
            AND c.`status` = 'completed'
        ), 0)
  )
BEGIN
  SELECT RAISE(ABORT, 'customer_credit_collection_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `customer_credit_collections_no_update`
BEFORE UPDATE ON `customer_credit_collections`
BEGIN
  SELECT RAISE(ABORT, 'customer_credit_collections_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `customer_credit_collections_no_delete`
BEFORE DELETE ON `customer_credit_collections`
BEGIN
  SELECT RAISE(ABORT, 'customer_credit_collections_immutable');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `tax_invoices_insert_guard`;
--> statement-breakpoint
CREATE TRIGGER `tax_invoices_insert_guard`
BEFORE INSERT ON `tax_invoices`
WHEN NOT (
	(NEW.`source_type`='online_order' AND EXISTS (
		SELECT 1 FROM `orders` source JOIN `vendors` vendor ON vendor.`id`=source.`vendor_id`
		WHERE source.`id`=NEW.`source_id` AND source.`vendor_id`=NEW.`vendor_id`
			AND source.`delivery_status`='delivered' AND source.`payment_status` IN ('paid', 'partially_refunded')
			AND NEW.`invoice_number`='GST-'||source.`order_number` AND NEW.`source_number`=source.`order_number`
			AND NEW.`seller_name`=COALESCE(NULLIF(trim(vendor.`business_name`),''),'Registered pharmacy')
			AND NEW.`seller_address`=COALESCE(NULLIF(trim(vendor.`address`),''),'Registered pharmacy address unavailable')
			AND NEW.`seller_email`=COALESCE(vendor.`email`,'') AND NEW.`seller_gstin`=vendor.`gst_number`
			AND NEW.`buyer_name`=source.`customer_name` AND NEW.`buyer_address`=source.`delivery_address` AND NEW.`buyer_gstin`=''
			AND NEW.`place_of_supply_state_code`=source.`place_of_supply_state_code` AND NEW.`payment_mode`=source.`payment_method`
			AND NEW.`currency`='INR' AND NEW.`snapshot_version`=1
			AND NEW.`gross_paise`=(SELECT SUM(item.`unit_price_paise`*item.`quantity`) FROM `order_items` item WHERE item.`order_id`=source.`id`)
			AND NEW.`discount_paise`=(SELECT SUM(item.`discount_paise`) FROM `order_items` item WHERE item.`order_id`=source.`id`)
			AND NEW.`subtotal_paise`=source.`subtotal_paise`
			AND NEW.`cgst_paise`=(SELECT SUM(item.`cgst_paise`) FROM `order_items` item WHERE item.`order_id`=source.`id`)
			AND NEW.`sgst_paise`=(SELECT SUM(item.`sgst_paise`) FROM `order_items` item WHERE item.`order_id`=source.`id`)
			AND NEW.`igst_paise`=(SELECT SUM(item.`igst_paise`) FROM `order_items` item WHERE item.`order_id`=source.`id`)
			AND NEW.`delivery_fee_paise`=source.`delivery_fee_paise` AND NEW.`total_paise`=source.`total_paise`
	)) OR
	(NEW.`source_type`='offline_sale' AND EXISTS (
		SELECT 1 FROM `offline_sales` source JOIN `vendors` vendor ON vendor.`id`=source.`vendor_id`
		WHERE source.`id`=NEW.`source_id` AND source.`vendor_id`=NEW.`vendor_id`
			AND NEW.`invoice_number`='GST-'||source.`sale_number` AND NEW.`source_number`=source.`sale_number`
			AND NEW.`seller_name`=COALESCE(NULLIF(trim(vendor.`business_name`),''),'Registered pharmacy')
			AND NEW.`seller_address`=COALESCE(NULLIF(trim(vendor.`address`),''),'Registered pharmacy address unavailable')
			AND NEW.`seller_email`=COALESCE(vendor.`email`,'') AND NEW.`seller_gstin`=vendor.`gst_number`
			AND NEW.`buyer_name`=source.`customer_name` AND NEW.`buyer_address`='' AND NEW.`buyer_gstin`=source.`buyer_gstin`
			AND NEW.`place_of_supply_state_code`=source.`place_of_supply_state_code` AND NEW.`payment_mode`=source.`payment_mode`
			AND NEW.`currency`='INR' AND NEW.`snapshot_version`=1
			AND NEW.`gross_paise`=source.`gross_paise` AND NEW.`discount_paise`=source.`discount_paise`
			AND NEW.`subtotal_paise`=source.`subtotal_paise` AND NEW.`cgst_paise`=source.`cgst_paise`
			AND NEW.`sgst_paise`=source.`sgst_paise` AND NEW.`igst_paise`=source.`igst_paise`
			AND NEW.`delivery_fee_paise`=0 AND NEW.`total_paise`=source.`total_paise`
	))
)
BEGIN SELECT RAISE(ABORT,'invalid immutable tax invoice snapshot'); END;
--> statement-breakpoint
INSERT OR IGNORE INTO `entity_sequences` (`entity_name`, `last_value`)
VALUES
  ('supplier_payments', COALESCE((SELECT MAX(`id`) FROM `supplier_payments`), 0)),
  ('customer_credit_collections', COALESCE((SELECT MAX(`id`) FROM `customer_credit_collections`), 0));
