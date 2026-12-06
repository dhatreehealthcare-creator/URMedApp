-- Medby Group 3: Vendor Portal Enhancements
-- Extends purchase_orders for distinct document types, multi-page document links,
-- explicit intake/OCR review stages, submission/rejection timestamps, and OCR correction auditability.

ALTER TABLE `purchase_orders` ADD `document_type` text DEFAULT 'supplier_invoice' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `intake_stage` text DEFAULT 'draft' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `po_reference_number` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `po_date` text;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `additional_document_ids_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `ocr_corrections_json` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `ocr_processed_at` text;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `submitted_by_profile_id` integer REFERENCES `account_profiles`(`id`);
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `submitted_at` text;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `rejected_by_profile_id` integer REFERENCES `account_profiles`(`id`);
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `rejected_at` text;
--> statement-breakpoint
ALTER TABLE `purchase_orders` ADD `rejection_reason` text DEFAULT '' NOT NULL;
--> statement-breakpoint

UPDATE `purchase_orders`
SET `intake_stage` = CASE
  WHEN `status` = 'posted' THEN 'received'
  WHEN `status` = 'posting' THEN 'draft'
  ELSE `status`
END
WHERE `intake_stage` = 'draft' AND `status` <> 'draft';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS `purchase_orders_vendor_stage_idx` ON `purchase_orders` (`vendor_id`, `intake_stage`, `created_at`);
--> statement-breakpoint

CREATE TRIGGER IF NOT EXISTS `purchase_orders_intake_stage_insert_guard`
BEFORE INSERT ON `purchase_orders`
WHEN NEW.`document_type` NOT IN ('purchase_order', 'supplier_invoice')
  OR NEW.`intake_stage` NOT IN (
    'uploaded', 'ocr_processing', 'review_required', 'draft',
    'submitted', 'approved', 'partially_received', 'received',
    'rejected', 'cancelled'
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid purchase workflow intake stage or document type');
END;
--> statement-breakpoint

CREATE TRIGGER IF NOT EXISTS `purchase_orders_intake_stage_update_guard`
BEFORE UPDATE OF `document_type`, `intake_stage` ON `purchase_orders`
WHEN NEW.`document_type` NOT IN ('purchase_order', 'supplier_invoice')
  OR NEW.`intake_stage` NOT IN (
    'uploaded', 'ocr_processing', 'review_required', 'draft',
    'submitted', 'approved', 'partially_received', 'received',
    'rejected', 'cancelled'
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid purchase workflow intake stage or document type');
END;
