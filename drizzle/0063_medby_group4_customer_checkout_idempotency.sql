-- Medby Group 4: Customer Website Enhancements
-- Adds customer checkout idempotency key and request fingerprint on online orders
-- to prevent duplicate order submissions across double-clicks and retries.

ALTER TABLE `orders` ADD `idempotency_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `orders` ADD `request_fingerprint` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `orders_customer_idempotency_uidx`
  ON `orders` (`customer_profile_id`, `idempotency_key`)
  WHERE length(`idempotency_key`) > 0;
