-- Long-text medicine details from a third-party list, not reviewed by a pharmacist.
CREATE TABLE IF NOT EXISTS `medicine_detail_profiles` (`id` integer PRIMARY KEY NOT NULL, `details_json` text NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `medicine_detail_names` (`name_key` text PRIMARY KEY NOT NULL, `profile_id` integer NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
