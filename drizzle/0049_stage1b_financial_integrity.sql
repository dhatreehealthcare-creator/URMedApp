DROP INDEX IF EXISTS `payment_refunds_order_uidx`;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payment_refunds_order_idx` ON `payment_refunds` (`order_id`, `id`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `payment_refunds_active_pending_order_uidx` ON `payment_refunds` (`order_id`) WHERE `status` = 'pending';
--> statement-breakpoint
DROP TRIGGER IF EXISTS `payment_refunds_insert_guard`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `payment_refunds_update_guard`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `payment_refunds_no_delete`;
--> statement-breakpoint
CREATE TRIGGER `payment_refunds_insert_guard`
BEFORE INSERT ON `payment_refunds`
WHEN NEW.`amount_paise` <= 0
  OR NEW.`status` <> 'pending'
  OR NEW.`provider_refund_id` IS NOT NULL
  OR length(trim(NEW.`reason`)) < 5
  OR EXISTS (
    SELECT 1 FROM `payment_refunds` active
    WHERE active.`order_id` = NEW.`order_id` AND active.`status` = 'pending'
  )
  OR NOT EXISTS (
    SELECT 1 FROM `orders` current_order
    WHERE current_order.`id` = NEW.`order_id`
      AND current_order.`vendor_id` = NEW.`vendor_id`
      AND current_order.`customer_profile_id` = NEW.`customer_profile_id`
      AND current_order.`payment_method` = 'online'
      AND current_order.`payment_status` IN ('paid', 'partially_refunded')
      AND current_order.`inventory_status` = 'committed'
      AND current_order.`razorpay_payment_id` <> ''
      AND current_order.`razorpay_payment_id` = NEW.`provider_payment_id`
      AND NEW.`amount_paise` <= current_order.`total_paise` - COALESCE((
        SELECT SUM(existing.`amount_paise`)
        FROM `payment_refunds` existing
        WHERE existing.`order_id` = NEW.`order_id`
          AND existing.`status` IN ('pending', 'processed')
      ), 0)
  )
  OR (
    NEW.`sales_return_id` IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM `sales_returns` return_record
      WHERE return_record.`id` = NEW.`sales_return_id`
        AND return_record.`vendor_id` = NEW.`vendor_id`
        AND return_record.`source_type` = 'online'
        AND return_record.`source_id` = NEW.`order_id`
        AND return_record.`refund_paise` = NEW.`amount_paise`
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'payment_refund_order_mismatch');
END;
--> statement-breakpoint
CREATE TRIGGER `payment_refunds_update_guard`
BEFORE UPDATE ON `payment_refunds`
WHEN NEW.`id` <> OLD.`id`
  OR NEW.`order_id` <> OLD.`order_id`
  OR NEW.`vendor_id` <> OLD.`vendor_id`
  OR NEW.`customer_profile_id` <> OLD.`customer_profile_id`
  OR NEW.`provider_payment_id` <> OLD.`provider_payment_id`
  OR NEW.`refund_receipt` <> OLD.`refund_receipt`
  OR NEW.`amount_paise` <> OLD.`amount_paise`
  OR NEW.`requested_by_profile_id` <> OLD.`requested_by_profile_id`
  OR NEW.`initiated_at` <> OLD.`initiated_at`
  OR NEW.`created_at` <> OLD.`created_at`
  OR OLD.`status` = 'processed'
  OR (OLD.`provider_refund_id` IS NOT NULL AND NEW.`provider_refund_id` IS NOT OLD.`provider_refund_id`)
  OR (
    NEW.`sales_return_id` IS NOT OLD.`sales_return_id`
    AND (
      OLD.`sales_return_id` IS NOT NULL
      OR NEW.`sales_return_id` IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM `sales_returns` return_record
        WHERE return_record.`id` = NEW.`sales_return_id`
          AND return_record.`vendor_id` = OLD.`vendor_id`
          AND return_record.`source_type` = 'online'
          AND return_record.`source_id` = OLD.`order_id`
          AND return_record.`refund_paise` = OLD.`amount_paise`
      )
    )
  )
  OR NOT (
    (OLD.`status` = 'pending' AND NEW.`status` = 'pending'
      AND NEW.`processed_at` IS NULL AND NEW.`failed_at` IS NULL
      AND (NEW.`sales_return_id` IS NOT NULL OR NEW.`provider_refund_id` IS NOT NULL))
    OR (OLD.`status` IN ('pending', 'failed') AND NEW.`status` = 'processed'
      AND NEW.`provider_refund_id` IS NOT NULL AND NEW.`processed_at` IS NOT NULL AND NEW.`failure_reason` = '')
    OR (OLD.`status` = 'pending' AND NEW.`status` = 'failed'
      AND length(trim(NEW.`failure_reason`)) >= 3 AND NEW.`failed_at` IS NOT NULL)
    OR (
      OLD.`status` = 'failed' AND NEW.`status` = 'pending'
      AND length(trim(NEW.`failure_reason`)) = 0 AND NEW.`failed_at` IS NULL AND NEW.`processed_at` IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM `payment_refunds` other
        WHERE other.`order_id` = OLD.`order_id` AND other.`id` <> OLD.`id` AND other.`status` = 'pending'
      )
      AND NEW.`amount_paise` <= COALESCE((
        SELECT current_order.`total_paise` FROM `orders` current_order WHERE current_order.`id` = OLD.`order_id`
      ), 0) - COALESCE((
        SELECT SUM(other.`amount_paise`) FROM `payment_refunds` other
        WHERE other.`order_id` = OLD.`order_id` AND other.`id` <> OLD.`id` AND other.`status` IN ('pending', 'processed')
      ), 0)
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'payment_refund_invalid_transition');
END;
--> statement-breakpoint
CREATE TRIGGER `payment_refunds_no_delete`
BEFORE DELETE ON `payment_refunds`
BEGIN
  SELECT RAISE(ABORT, 'payment_refund_delete_forbidden');
END;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `entity_sequences` (
  `entity_name` text PRIMARY KEY NOT NULL,
  `last_value` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT OR IGNORE INTO `entity_sequences` (`entity_name`, `last_value`)
VALUES
  ('expenses', COALESCE((SELECT MAX(`id`) FROM `expenses`), 0)),
  ('categories', COALESCE((SELECT MAX(`id`) FROM `categories`), 0)),
  ('sales_returns', COALESCE((SELECT MAX(`id`) FROM `sales_returns`), 0));
