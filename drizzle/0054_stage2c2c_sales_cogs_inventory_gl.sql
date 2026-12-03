ALTER TABLE `sales_returns` ADD `return_category` text DEFAULT 'post_delivery_return' NOT NULL CHECK (`return_category` IN ('post_delivery_return', 'pre_delivery_cancel'));
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `receivable_offset_paise` integer DEFAULT 0 NOT NULL CHECK (`receivable_offset_paise` >= 0);
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `idempotency_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `sales_returns` ADD `request_fingerprint` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `sales_returns_vendor_idempotency_uidx`
  ON `sales_returns` (`vendor_id`, `idempotency_key`) WHERE `idempotency_key` <> '';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `refund_payouts` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `payout_number` text NOT NULL,
  `vendor_id` integer NOT NULL,
  `sales_return_id` integer NOT NULL,
  `idempotency_key` text NOT NULL,
  `request_fingerprint` text DEFAULT '' NOT NULL,
  `payment_mode` text NOT NULL,
  `amount_paise` integer NOT NULL,
  `reference_number` text DEFAULT '' NOT NULL,
  `payout_date` text NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `status` text DEFAULT 'completed' NOT NULL,
  `created_by_profile_id` integer NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`vendor_id`) REFERENCES `vendors`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`sales_return_id`) REFERENCES `sales_returns`(`id`) ON UPDATE no action ON DELETE no action,
  FOREIGN KEY (`created_by_profile_id`) REFERENCES `account_profiles`(`id`) ON UPDATE no action ON DELETE no action,
  CONSTRAINT "refund_payouts_mode_check" CHECK(`payment_mode` IN ('cash', 'upi', 'card', 'bank_transfer')),
  CONSTRAINT "refund_payouts_amount_check" CHECK(`amount_paise` > 0),
  CONSTRAINT "refund_payouts_date_check" CHECK(`payout_date` GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  CONSTRAINT "refund_payouts_status_check" CHECK(`status` IN ('completed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `refund_payouts_number_uidx` ON `refund_payouts` (`payout_number`);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `refund_payouts_vendor_key_uidx` ON `refund_payouts` (`vendor_id`, `idempotency_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `refund_payouts_return_idx` ON `refund_payouts` (`sales_return_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `refund_payouts_vendor_date_idx` ON `refund_payouts` (`vendor_id`, `payout_date`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `refund_payouts_insert_guard`
BEFORE INSERT ON `refund_payouts`
WHEN NOT EXISTS (
  SELECT 1 FROM `sales_returns` sr
  WHERE sr.`id` = NEW.`sales_return_id`
    AND sr.`vendor_id` = NEW.`vendor_id`
    AND sr.`status` = 'completed'
    AND sr.`source_type` = 'offline'
    AND sr.`return_category` = 'post_delivery_return'
    AND NEW.`amount_paise` <= MAX(0, sr.`refund_paise` - sr.`receivable_offset_paise`)
      - COALESCE((
        SELECT SUM(rp.`amount_paise`)
        FROM `refund_payouts` rp
        WHERE rp.`sales_return_id` = sr.`id`
          AND rp.`vendor_id` = NEW.`vendor_id`
          AND rp.`status` = 'completed'
      ), 0)
)
BEGIN
  SELECT RAISE(ABORT, 'refund_payout_invalid');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `refund_payouts_no_update`
BEFORE UPDATE ON `refund_payouts`
BEGIN
  SELECT RAISE(ABORT, 'refund_payouts_immutable');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `refund_payouts_no_delete`
BEFORE DELETE ON `refund_payouts`
BEGIN
  SELECT RAISE(ABORT, 'refund_payouts_immutable');
END;
--> statement-breakpoint
INSERT OR IGNORE INTO `entity_sequences` (`entity_name`, `last_value`)
VALUES
  ('offline_sales', COALESCE((SELECT MAX(`id`) FROM `offline_sales`), 0)),
  ('inventory_adjustments', COALESCE((SELECT MAX(`id`) FROM `inventory_adjustments`), 0)),
  ('refund_payouts', COALESCE((SELECT MAX(`id`) FROM `refund_payouts`), 0));
--> statement-breakpoint
DROP TRIGGER IF EXISTS `offline_sale_events_completed_guard`;
--> statement-breakpoint
CREATE TRIGGER `offline_sale_events_completed_guard`
BEFORE INSERT ON `offline_sale_events`
WHEN NEW.`event_type` <> 'completed' OR NOT EXISTS (
  SELECT 1 FROM `offline_sales` sale
  WHERE sale.`id` = NEW.`offline_sale_id` AND sale.`vendor_id` = NEW.`vendor_id`
    AND sale.`request_fingerprint` = NEW.`request_fingerprint`
    AND EXISTS (SELECT 1 FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`)
    AND sale.`gross_paise` = (SELECT sum(item.`unit_price_paise` * item.`quantity`) FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`)
    AND sale.`discount_paise` = (SELECT sum(item.`discount_paise`) FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`)
    AND sale.`subtotal_paise` = (SELECT sum(item.`taxable_paise`) FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`)
    AND sale.`tax_paise` = (SELECT sum(item.`tax_paise`) FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`)
    AND sale.`total_paise` = (SELECT sum(item.`line_total_paise`) FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`)
    AND EXISTS (SELECT 1 FROM `tax_invoices` invoice WHERE invoice.`source_type` = 'offline_sale'
      AND invoice.`source_id` = sale.`id` AND invoice.`vendor_id` = sale.`vendor_id`
      AND invoice.`gross_paise` = sale.`gross_paise` AND invoice.`discount_paise` = sale.`discount_paise`
      AND invoice.`subtotal_paise` = sale.`subtotal_paise` AND invoice.`cgst_paise` = sale.`cgst_paise`
      AND invoice.`sgst_paise` = sale.`sgst_paise` AND invoice.`igst_paise` = sale.`igst_paise`
      AND invoice.`total_paise` = sale.`total_paise`
      AND (SELECT count(*) FROM `tax_invoice_lines` line WHERE line.`invoice_id`=invoice.`id`)
        = (SELECT count(*) FROM `offline_sale_items` item WHERE item.`offline_sale_id`=sale.`id`)
      AND (SELECT sum(line.`line_total_paise`) FROM `tax_invoice_lines` line WHERE line.`invoice_id`=invoice.`id`) = sale.`total_paise`)
    AND (
      (
        NOT EXISTS (
          SELECT 1 FROM `accounting_cutover_configs` cfg
          WHERE cfg.`entity_scope` = 'vendor' AND cfg.`vendor_id` = sale.`vendor_id` AND cfg.`gl_enabled` = 1
        )
        AND (SELECT COALESCE(sum(ledger.`debit_paise`),0) FROM `ledger_entries` ledger
          WHERE ledger.`reference_type` = 'offline_sale' AND ledger.`reference_id` = sale.`id`) = sale.`total_paise`
        AND (SELECT COALESCE(sum(ledger.`credit_paise`),0) FROM `ledger_entries` ledger
          WHERE ledger.`reference_type` = 'offline_sale' AND ledger.`reference_id` = sale.`id`) = sale.`total_paise`
        AND NOT EXISTS (
          SELECT 1 FROM `journal_entry_sources` src
          WHERE src.`source_table` = 'offline_sales' AND src.`source_id` = sale.`id`
        )
      )
      OR (
        EXISTS (
          SELECT 1 FROM `accounting_cutover_configs` cfg
          WHERE cfg.`entity_scope` = 'vendor' AND cfg.`vendor_id` = sale.`vendor_id` AND cfg.`gl_enabled` = 1
        )
        AND NOT EXISTS (
          SELECT 1 FROM `ledger_entries` ledger
          WHERE ledger.`reference_type` = 'offline_sale' AND ledger.`reference_id` = sale.`id`
        )
        AND EXISTS (
          SELECT 1 FROM `journal_entry_sources` src
          JOIN `journal_entries` je ON je.`id` = src.`journal_entry_id`
          WHERE src.`source_table` = 'offline_sales'
            AND src.`source_id` = sale.`id`
            AND src.`posting_event` = 'offline_sale_completed'
            AND je.`entity_scope` = 'vendor'
            AND je.`vendor_id` = sale.`vendor_id`
            AND je.`status` = 'posted'
            AND je.`total_debit_paise` = je.`total_credit_paise`
            AND je.`total_debit_paise` >= sale.`total_paise`
        )
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`
        AND NOT EXISTS (SELECT 1 FROM `stock_ledger` stock WHERE stock.`reference_type` = 'offline_sale'
          AND stock.`reference_id` = sale.`id` AND stock.`inventory_id` = item.`inventory_id`
          AND stock.`quantity_delta` = -item.`quantity`)
    )
    AND NOT EXISTS (
      SELECT 1 FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`
        AND (item.`prescription_required` = 1 OR item.`drug_schedule` IN ('H','H1','X','NDPS'))
        AND (sale.`offline_prescription_id` IS NULL OR NOT EXISTS (
          SELECT 1 FROM `offline_prescription_reviews` review
          JOIN `offline_prescription_review_items` approved ON approved.`review_id` = review.`id`
          WHERE review.`offline_prescription_id` = sale.`offline_prescription_id`
            AND review.`decision` = 'approved' AND approved.`product_id` = item.`product_id`
          GROUP BY approved.`product_id`
          HAVING sum(approved.`quantity_approved`) >= (SELECT sum(required.`quantity`) FROM `offline_sale_items` required
            WHERE required.`offline_sale_id` = sale.`id` AND required.`product_id` = item.`product_id`)
        ))
    )
    AND NOT EXISTS (
      SELECT 1 FROM `offline_sale_items` item WHERE item.`offline_sale_id` = sale.`id`
        AND (item.`prescription_required` = 1 OR item.`drug_schedule` IN ('H','H1','X','NDPS'))
        AND NOT EXISTS (SELECT 1 FROM `statutory_register_entries` register_entry
          WHERE register_entry.`source_type` = 'offline_sale' AND register_entry.`source_id` = sale.`id`
            AND register_entry.`product_id` = item.`product_id` AND register_entry.`batch_number` = item.`batch_number`
            AND register_entry.`quantity_supplied` = item.`quantity`)
    )
)
BEGIN SELECT RAISE(ABORT, 'offline_sale_evidence_invalid'); END;
