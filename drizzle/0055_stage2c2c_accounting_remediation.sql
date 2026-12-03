ALTER TABLE `pharmacy_inventory` ADD `reserved_free_quantity` integer DEFAULT 0 NOT NULL CHECK (`reserved_free_quantity` >= 0);
--> statement-breakpoint
ALTER TABLE `order_items` ADD `paid_quantity` integer DEFAULT 0 NOT NULL CHECK (`paid_quantity` >= 0);
--> statement-breakpoint
ALTER TABLE `order_items` ADD `free_quantity` integer DEFAULT 0 NOT NULL CHECK (`free_quantity` >= 0);
--> statement-breakpoint
ALTER TABLE `inventory_reservations` ADD `paid_quantity` integer DEFAULT 0 NOT NULL CHECK (`paid_quantity` >= 0);
--> statement-breakpoint
ALTER TABLE `inventory_reservations` ADD `free_quantity` integer DEFAULT 0 NOT NULL CHECK (`free_quantity` >= 0);
--> statement-breakpoint
ALTER TABLE `offline_sale_items` ADD `paid_quantity` integer DEFAULT 0 NOT NULL CHECK (`paid_quantity` >= 0);
--> statement-breakpoint
ALTER TABLE `offline_sale_items` ADD `free_quantity` integer DEFAULT 0 NOT NULL CHECK (`free_quantity` >= 0);
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `paid_quantity` integer DEFAULT 0 NOT NULL CHECK (`paid_quantity` >= 0);
--> statement-breakpoint
ALTER TABLE `sales_return_items` ADD `free_quantity` integer DEFAULT 0 NOT NULL CHECK (`free_quantity` >= 0);
--> statement-breakpoint
UPDATE `order_items`
SET `paid_quantity` = CASE
      WHEN COALESCE((SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `order_items`.`inventory_id`), 0) > 0
        THEN MIN(`quantity`, MAX(0, CAST(ROUND(`cost_paise` * 1.0 / (SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `order_items`.`inventory_id`)) AS INTEGER)))
      ELSE `quantity`
    END,
    `free_quantity` = `quantity` - CASE
      WHEN COALESCE((SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `order_items`.`inventory_id`), 0) > 0
        THEN MIN(`quantity`, MAX(0, CAST(ROUND(`cost_paise` * 1.0 / (SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `order_items`.`inventory_id`)) AS INTEGER)))
      ELSE `quantity`
    END
WHERE `paid_quantity` = 0 AND `free_quantity` = 0 AND `quantity` > 0;
--> statement-breakpoint
UPDATE `inventory_reservations`
SET `paid_quantity` = COALESCE((SELECT item.`paid_quantity` FROM `order_items` item WHERE item.`id` = `inventory_reservations`.`order_item_id`), `quantity`),
    `free_quantity` = COALESCE((SELECT item.`free_quantity` FROM `order_items` item WHERE item.`id` = `inventory_reservations`.`order_item_id`), 0)
WHERE `paid_quantity` = 0 AND `free_quantity` = 0 AND `quantity` > 0;
--> statement-breakpoint
UPDATE `pharmacy_inventory`
SET `reserved_free_quantity` = MIN(
  `free_quantity`,
  MIN(
    `reserved_quantity`,
    COALESCE((
      SELECT SUM(res.`free_quantity`)
      FROM `inventory_reservations` res
      WHERE res.`inventory_id` = `pharmacy_inventory`.`id`
        AND res.`status` = 'active'
    ), 0)
  )
)
WHERE `reserved_quantity` > 0;
--> statement-breakpoint
UPDATE `offline_sale_items`
SET `paid_quantity` = CASE
      WHEN COALESCE((SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `offline_sale_items`.`inventory_id`), 0) > 0
        THEN MIN(`quantity`, MAX(0, CAST(ROUND(`cost_paise` * 1.0 / (SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `offline_sale_items`.`inventory_id`)) AS INTEGER)))
      ELSE `quantity`
    END,
    `free_quantity` = `quantity` - CASE
      WHEN COALESCE((SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `offline_sale_items`.`inventory_id`), 0) > 0
        THEN MIN(`quantity`, MAX(0, CAST(ROUND(`cost_paise` * 1.0 / (SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `offline_sale_items`.`inventory_id`)) AS INTEGER)))
      ELSE `quantity`
    END
WHERE `paid_quantity` = 0 AND `free_quantity` = 0 AND `quantity` > 0;
--> statement-breakpoint
UPDATE `sales_return_items`
SET `paid_quantity` = CASE
      WHEN COALESCE((SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `sales_return_items`.`inventory_id`), 0) > 0
        THEN MIN(`quantity`, MAX(0, CAST(ROUND(`cost_paise` * 1.0 / (SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `sales_return_items`.`inventory_id`)) AS INTEGER)))
      ELSE `quantity`
    END,
    `free_quantity` = `quantity` - CASE
      WHEN COALESCE((SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `sales_return_items`.`inventory_id`), 0) > 0
        THEN MIN(`quantity`, MAX(0, CAST(ROUND(`cost_paise` * 1.0 / (SELECT p.`purchase_price_paise` FROM `pharmacy_inventory` p WHERE p.`id` = `sales_return_items`.`inventory_id`)) AS INTEGER)))
      ELSE `quantity`
    END
WHERE `paid_quantity` = 0 AND `free_quantity` = 0 AND `quantity` > 0;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `pharmacy_inventory_allocation_bounds_guard`
BEFORE UPDATE OF `quantity`, `free_quantity`, `reserved_quantity`, `reserved_free_quantity` ON `pharmacy_inventory`
WHEN NEW.`quantity` < 0
  OR NEW.`free_quantity` < 0
  OR NEW.`reserved_quantity` < 0
  OR NEW.`reserved_free_quantity` < 0
  OR NEW.`free_quantity` > NEW.`quantity`
  OR NEW.`reserved_quantity` > NEW.`quantity`
  OR NEW.`reserved_free_quantity` > NEW.`free_quantity`
  OR NEW.`reserved_free_quantity` > NEW.`reserved_quantity`
  OR (NEW.`reserved_quantity` - NEW.`reserved_free_quantity`) > (NEW.`quantity` - NEW.`free_quantity`)
BEGIN
  SELECT RAISE(ABORT, 'inventory_allocation_bounds_invalid');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `inventory_reservation_insert_guard`;
--> statement-breakpoint
CREATE TRIGGER `inventory_reservation_insert_guard`
BEFORE INSERT ON `inventory_reservations`
WHEN NEW.`status` <> 'active'
  OR NEW.`quantity` < 1
  OR NEW.`paid_quantity` < 0
  OR NEW.`free_quantity` < 0
  OR (NEW.`paid_quantity` + NEW.`free_quantity`) <> NEW.`quantity`
  OR datetime(NEW.`expires_at`) <= datetime('now')
  OR NOT EXISTS (
    SELECT 1 FROM `orders` current_order
    JOIN `order_items` item ON item.`id` = NEW.`order_item_id` AND item.`order_id` = current_order.`id`
    JOIN `pharmacy_inventory` inventory ON inventory.`id` = item.`inventory_id`
    WHERE current_order.`id` = NEW.`order_id`
      AND current_order.`vendor_id` = NEW.`vendor_id`
      AND current_order.`payment_method` = 'online'
      AND current_order.`inventory_status` = 'reserved'
      AND current_order.`order_status` <> 'cancelled'
      AND current_order.`reservation_expires_at` = NEW.`expires_at`
      AND item.`inventory_id` = NEW.`inventory_id`
      AND item.`quantity` = NEW.`quantity`
      AND item.`paid_quantity` = NEW.`paid_quantity`
      AND item.`free_quantity` = NEW.`free_quantity`
      AND item.`cost_paise` = NEW.`paid_quantity` * COALESCE(inventory.`purchase_price_paise`, 0)
      AND inventory.`vendor_id` = NEW.`vendor_id`
      AND (inventory.`quantity` - inventory.`reserved_quantity`) >= NEW.`quantity`
      AND (inventory.`free_quantity` - inventory.`reserved_free_quantity`) >= NEW.`free_quantity`
      AND ((inventory.`quantity` - inventory.`free_quantity`) - (inventory.`reserved_quantity` - inventory.`reserved_free_quantity`)) >= NEW.`paid_quantity`
  )
BEGIN
  SELECT RAISE(ABORT, 'reservation_stock_unavailable');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `inventory_reservation_after_insert`;
--> statement-breakpoint
CREATE TRIGGER `inventory_reservation_after_insert`
AFTER INSERT ON `inventory_reservations`
WHEN NEW.`status` = 'active'
BEGIN
  UPDATE `pharmacy_inventory`
  SET `reserved_quantity` = `reserved_quantity` + NEW.`quantity`,
      `reserved_free_quantity` = `reserved_free_quantity` + NEW.`free_quantity`,
      `updated_at` = CURRENT_TIMESTAMP
  WHERE `id` = NEW.`inventory_id`
    AND `vendor_id` = NEW.`vendor_id`
    AND (`quantity` - `reserved_quantity`) >= NEW.`quantity`
    AND (`free_quantity` - `reserved_free_quantity`) >= NEW.`free_quantity`
    AND ((`quantity` - `free_quantity`) - (`reserved_quantity` - `reserved_free_quantity`)) >= NEW.`paid_quantity`;
  SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'reservation_stock_unavailable') END;
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `inventory_reservation_identity_guard`;
--> statement-breakpoint
CREATE TRIGGER `inventory_reservation_identity_guard`
BEFORE UPDATE ON `inventory_reservations`
WHEN NEW.`order_id` <> OLD.`order_id`
  OR NEW.`order_item_id` <> OLD.`order_item_id`
  OR NEW.`vendor_id` <> OLD.`vendor_id`
  OR NEW.`inventory_id` <> OLD.`inventory_id`
  OR NEW.`quantity` <> OLD.`quantity`
  OR NEW.`paid_quantity` <> OLD.`paid_quantity`
  OR NEW.`free_quantity` <> OLD.`free_quantity`
BEGIN
  SELECT RAISE(ABORT, 'reservation_identity_immutable');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `inventory_reservation_commit_guard`;
--> statement-breakpoint
CREATE TRIGGER `inventory_reservation_commit_guard`
BEFORE UPDATE OF `status` ON `inventory_reservations`
WHEN OLD.`status` = 'active' AND NEW.`status` = 'committed'
  AND (
    datetime(OLD.`expires_at`) <= datetime('now')
    OR NEW.`committed_at` IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM `pharmacy_inventory` inventory
      WHERE inventory.`id` = OLD.`inventory_id`
        AND inventory.`vendor_id` = OLD.`vendor_id`
        AND inventory.`quantity` >= OLD.`quantity`
        AND inventory.`free_quantity` >= OLD.`free_quantity`
        AND inventory.`reserved_quantity` >= OLD.`quantity`
        AND inventory.`reserved_free_quantity` >= OLD.`free_quantity`
        AND (inventory.`quantity` - inventory.`free_quantity`) >= OLD.`paid_quantity`
        AND (inventory.`reserved_quantity` - inventory.`reserved_free_quantity`) >= OLD.`paid_quantity`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'reservation_expired_or_stock_unavailable');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `inventory_reservation_after_commit`;
--> statement-breakpoint
CREATE TRIGGER `inventory_reservation_after_commit`
AFTER UPDATE OF `status` ON `inventory_reservations`
WHEN OLD.`status` = 'active' AND NEW.`status` = 'committed'
BEGIN
  UPDATE `pharmacy_inventory`
  SET `quantity` = `quantity` - OLD.`quantity`,
      `free_quantity` = `free_quantity` - OLD.`free_quantity`,
      `reserved_quantity` = `reserved_quantity` - OLD.`quantity`,
      `reserved_free_quantity` = `reserved_free_quantity` - OLD.`free_quantity`,
      `updated_at` = CURRENT_TIMESTAMP
  WHERE `id` = OLD.`inventory_id`
    AND `vendor_id` = OLD.`vendor_id`
    AND `quantity` >= OLD.`quantity`
    AND `free_quantity` >= OLD.`free_quantity`
    AND `reserved_quantity` >= OLD.`quantity`
    AND `reserved_free_quantity` >= OLD.`free_quantity`;
  SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'reservation_stock_unavailable') END;
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `inventory_reservation_after_release`;
--> statement-breakpoint
CREATE TRIGGER `inventory_reservation_after_release`
AFTER UPDATE OF `status` ON `inventory_reservations`
WHEN OLD.`status` = 'active' AND NEW.`status` IN ('released', 'expired')
BEGIN
  UPDATE `pharmacy_inventory`
  SET `reserved_quantity` = `reserved_quantity` - OLD.`quantity`,
      `reserved_free_quantity` = `reserved_free_quantity` - OLD.`free_quantity`,
      `updated_at` = CURRENT_TIMESTAMP
  WHERE `id` = OLD.`inventory_id`
    AND `vendor_id` = OLD.`vendor_id`
    AND `reserved_quantity` >= OLD.`quantity`
    AND `reserved_free_quantity` >= OLD.`free_quantity`;
  SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'reservation_release_invalid') END;
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `sales_return_quantity_guard`;
--> statement-breakpoint
CREATE TRIGGER `sales_return_quantity_guard`
BEFORE INSERT ON `sales_return_items`
WHEN NEW.`quantity` <= 0
  OR NEW.`paid_quantity` < 0
  OR NEW.`free_quantity` < 0
  OR (NEW.`paid_quantity` + NEW.`free_quantity`) <> NEW.`quantity`
  OR NOT EXISTS (
    SELECT 1 FROM `sales_returns` current_return
    JOIN `pharmacy_inventory` inventory ON inventory.`id` = NEW.`inventory_id`
    WHERE current_return.`id` = NEW.`sales_return_id`
      AND current_return.`status` <> 'cancelled'
      AND inventory.`vendor_id` = current_return.`vendor_id`
      AND NEW.`quantity` <= (
        CASE current_return.`source_type`
          WHEN 'online' THEN COALESCE((SELECT SUM(item.`quantity`) FROM `order_items` item JOIN `orders` sale ON sale.`id` = item.`order_id` WHERE sale.`id` = current_return.`source_id` AND sale.`vendor_id` = current_return.`vendor_id` AND item.`inventory_id` = NEW.`inventory_id`), 0)
          WHEN 'offline' THEN COALESCE((SELECT SUM(item.`quantity`) FROM `offline_sale_items` item JOIN `offline_sales` sale ON sale.`id` = item.`offline_sale_id` WHERE sale.`id` = current_return.`source_id` AND sale.`vendor_id` = current_return.`vendor_id` AND item.`inventory_id` = NEW.`inventory_id`), 0)
          ELSE 0
        END
        - COALESCE((SELECT SUM(prior_item.`quantity`) FROM `sales_return_items` prior_item JOIN `sales_returns` prior_return ON prior_return.`id` = prior_item.`sales_return_id` WHERE prior_return.`vendor_id` = current_return.`vendor_id` AND prior_return.`source_type` = current_return.`source_type` AND prior_return.`source_id` = current_return.`source_id` AND prior_return.`status` <> 'cancelled' AND prior_item.`inventory_id` = NEW.`inventory_id`), 0)
      )
      AND NEW.`paid_quantity` <= (
        CASE current_return.`source_type`
          WHEN 'online' THEN COALESCE((SELECT SUM(item.`paid_quantity`) FROM `order_items` item JOIN `orders` sale ON sale.`id` = item.`order_id` WHERE sale.`id` = current_return.`source_id` AND sale.`vendor_id` = current_return.`vendor_id` AND item.`inventory_id` = NEW.`inventory_id`), 0)
          WHEN 'offline' THEN COALESCE((SELECT SUM(item.`paid_quantity`) FROM `offline_sale_items` item JOIN `offline_sales` sale ON sale.`id` = item.`offline_sale_id` WHERE sale.`id` = current_return.`source_id` AND sale.`vendor_id` = current_return.`vendor_id` AND item.`inventory_id` = NEW.`inventory_id`), 0)
          ELSE 0
        END
        - COALESCE((SELECT SUM(prior_item.`paid_quantity`) FROM `sales_return_items` prior_item JOIN `sales_returns` prior_return ON prior_return.`id` = prior_item.`sales_return_id` WHERE prior_return.`vendor_id` = current_return.`vendor_id` AND prior_return.`source_type` = current_return.`source_type` AND prior_return.`source_id` = current_return.`source_id` AND prior_return.`status` <> 'cancelled' AND prior_item.`inventory_id` = NEW.`inventory_id`), 0)
      )
      AND NEW.`free_quantity` <= (
        CASE current_return.`source_type`
          WHEN 'online' THEN COALESCE((SELECT SUM(item.`free_quantity`) FROM `order_items` item JOIN `orders` sale ON sale.`id` = item.`order_id` WHERE sale.`id` = current_return.`source_id` AND sale.`vendor_id` = current_return.`vendor_id` AND item.`inventory_id` = NEW.`inventory_id`), 0)
          WHEN 'offline' THEN COALESCE((SELECT SUM(item.`free_quantity`) FROM `offline_sale_items` item JOIN `offline_sales` sale ON sale.`id` = item.`offline_sale_id` WHERE sale.`id` = current_return.`source_id` AND sale.`vendor_id` = current_return.`vendor_id` AND item.`inventory_id` = NEW.`inventory_id`), 0)
          ELSE 0
        END
        - COALESCE((SELECT SUM(prior_item.`free_quantity`) FROM `sales_return_items` prior_item JOIN `sales_returns` prior_return ON prior_return.`id` = prior_item.`sales_return_id` WHERE prior_return.`vendor_id` = current_return.`vendor_id` AND prior_return.`source_type` = current_return.`source_type` AND prior_return.`source_id` = current_return.`source_id` AND prior_return.`status` <> 'cancelled' AND prior_item.`inventory_id` = NEW.`inventory_id`), 0)
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'sales_return_quantity_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `sales_returns_receivable_offset_guard`
BEFORE INSERT ON `sales_returns`
WHEN NEW.`receivable_offset_paise` < 0
  OR NEW.`receivable_offset_paise` > NEW.`refund_paise`
  OR (
    (NEW.`source_type` <> 'offline' OR NEW.`return_category` <> 'post_delivery_return')
    AND NEW.`receivable_offset_paise` <> 0
  )
  OR (
    NEW.`source_type` = 'offline'
    AND NEW.`return_category` = 'post_delivery_return'
    AND EXISTS (
      SELECT 1 FROM `offline_sales` sale
      WHERE sale.`id` = NEW.`source_id`
        AND sale.`vendor_id` = NEW.`vendor_id`
        AND sale.`payment_mode` <> 'credit'
    )
    AND NEW.`receivable_offset_paise` <> 0
  )
  OR (
    NEW.`source_type` = 'offline'
    AND NEW.`return_category` = 'post_delivery_return'
    AND EXISTS (
      SELECT 1 FROM `offline_sales` sale
      WHERE sale.`id` = NEW.`source_id`
        AND sale.`vendor_id` = NEW.`vendor_id`
        AND sale.`payment_mode` = 'credit'
    )
    AND NEW.`receivable_offset_paise` <> MIN(
      NEW.`refund_paise`,
      MAX(0, COALESCE((
        SELECT sale.`total_paise`
        FROM `offline_sales` sale
        WHERE sale.`id` = NEW.`source_id`
          AND sale.`vendor_id` = NEW.`vendor_id`
      ), 0)
      - COALESCE((
        SELECT SUM(prior.`receivable_offset_paise`)
        FROM `sales_returns` prior
        WHERE prior.`vendor_id` = NEW.`vendor_id`
          AND prior.`source_type` = 'offline'
          AND prior.`source_id` = NEW.`source_id`
          AND prior.`status` <> 'cancelled'
      ), 0)
      - COALESCE((
        SELECT SUM(col.`amount_paise`)
        FROM `customer_credit_collections` col
        WHERE col.`vendor_id` = NEW.`vendor_id`
          AND col.`offline_sale_id` = NEW.`source_id`
          AND col.`status` = 'completed'
      ), 0))
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'sales_return_receivable_offset_invalid');
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `customer_credit_collections_insert_guard`;
--> statement-breakpoint
CREATE TRIGGER `customer_credit_collections_insert_guard`
BEFORE INSERT ON `customer_credit_collections`
WHEN NEW.`amount_paise` <= 0
  OR NEW.`status` <> 'completed'
  OR NOT EXISTS (
    SELECT 1
    FROM `offline_sales` sale
    JOIN `offline_sale_events` event ON event.`offline_sale_id` = sale.`id` AND event.`event_type` = 'completed'
    WHERE sale.`id` = NEW.`offline_sale_id`
      AND sale.`vendor_id` = NEW.`vendor_id`
      AND sale.`payment_mode` = 'credit'
      AND sale.`customer_profile_id` = NEW.`customer_profile_id`
      AND NEW.`amount_paise` <= MAX(0, sale.`total_paise`
        - COALESCE((
          SELECT SUM(sr.`receivable_offset_paise`)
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
        ), 0))
  )
BEGIN
  SELECT RAISE(ABORT, 'customer_credit_collection_invalid');
END;
