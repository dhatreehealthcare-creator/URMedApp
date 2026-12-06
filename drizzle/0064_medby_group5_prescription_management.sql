-- Medby Group 5: Prescription Management & Pharmacist Review Workflow
-- Extends canonical prescriptions with branch scoping, assigned pharmacist
-- review-claim metadata, document replacement tracking, and updates the
-- prescription review trigger to permit uploaded -> under_review -> decision.

ALTER TABLE `prescriptions` ADD `branch_id` integer REFERENCES `vendor_branches`(`id`);
--> statement-breakpoint
ALTER TABLE `prescriptions` ADD `assigned_pharmacist_id` integer REFERENCES `pharmacists`(`id`);
--> statement-breakpoint
ALTER TABLE `prescriptions` ADD `review_started_at` text;
--> statement-breakpoint
ALTER TABLE `prescriptions` ADD `replaced_count` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `prescriptions` ADD `previous_document_ids_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `prescriptions` ADD `last_replaced_at` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `prescriptions_vendor_branch_status_idx`
  ON `prescriptions` (`vendor_id`, `branch_id`, `status`, `created_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `prescriptions_assigned_pharmacist_idx`
  ON `prescriptions` (`assigned_pharmacist_id`, `status`);
--> statement-breakpoint
DROP TRIGGER IF EXISTS `prescription_review_single_decision`;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `prescription_review_single_decision`
BEFORE INSERT ON `prescription_reviews`
WHEN NOT EXISTS (
  SELECT 1 FROM `prescriptions`
  WHERE `id` = NEW.`prescription_id` AND `status` IN ('uploaded', 'under_review')
)
BEGIN
  SELECT RAISE(ABORT, 'prescription_already_reviewed');
END;
