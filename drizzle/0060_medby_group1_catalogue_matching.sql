-- Group 1: Medicine Catalogue and Deterministic Matching Engine
-- 1) Catalogue reference pricing, explicit pack description, and extended-release classification.
-- 2) Alternative relationship verification status, matching evidence, source, and active flag.
-- 3) Performance indexes for case-insensitive search and formulation/ingredient matching.

ALTER TABLE `products` ADD `reference_mrp_paise` integer;
--> statement-breakpoint
ALTER TABLE `products` ADD `reference_sale_price_paise` integer;
--> statement-breakpoint
ALTER TABLE `products` ADD `pack_description` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD `is_extended_release` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint

UPDATE `products`
SET `pack_description` = COALESCE(NULLIF(trim(`packaging`), ''), '')
WHERE trim(`pack_description`) = '' AND trim(COALESCE(`packaging`, '')) <> '';
--> statement-breakpoint

UPDATE `products`
SET `is_extended_release` = 1
WHERE lower(trim(COALESCE(`release_type`, ''))) IN (
	'extended_release', 'extended release', 'sustained_release', 'sustained release',
	'controlled_release', 'controlled release', 'modified_release', 'modified release',
	'xr', 'er', 'sr', 'cr', 'xl', 'pr'
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS `products_release_route_form_idx`
	ON `products` (`dosage_form_id`, `release_type`, `route_of_administration`, `governance_status`, `active`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `product_ingredients_prod_norm_idx`
	ON `product_ingredients` (`product_id`, `normalized_ingredient_name`, `strength_value`, `strength_unit`);
--> statement-breakpoint

ALTER TABLE `product_alternates` ADD `matching_evidence_json` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `product_alternates` ADD `verification_status` text DEFAULT 'unverified' NOT NULL CHECK (`verification_status` IN ('unverified', 'pharmacist_verified', 'clinical_verified', 'rejected'));
--> statement-breakpoint
ALTER TABLE `product_alternates` ADD `alternate_source` text DEFAULT 'vendor_proposal' NOT NULL;
--> statement-breakpoint
ALTER TABLE `product_alternates` ADD `active` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint

UPDATE `product_alternates`
SET
	`verification_status` = CASE `governance_status`
		WHEN 'approved' THEN 'clinical_verified'
		WHEN 'rejected' THEN 'rejected'
		ELSE 'unverified'
	END,
	`alternate_source` = CASE WHEN `submitted_vendor_id` IS NULL THEN 'admin_governance' ELSE 'vendor_proposal' END,
	`active` = CASE WHEN `governance_status` IN ('pending', 'approved') THEN 1 ELSE 0 END;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS `product_alternates_active_verif_idx`
	ON `product_alternates` (`active`, `governance_status`, `verification_status`, `product_id`, `alternate_product_id`);
--> statement-breakpoint

DROP TRIGGER IF EXISTS `product_alternates_insert_guard`;
--> statement-breakpoint
CREATE TRIGGER `product_alternates_insert_guard`
BEFORE INSERT ON `product_alternates`
WHEN NEW.`governance_status` <> 'pending'
	OR NEW.`submitted_vendor_id` IS NULL
	OR NEW.`created_by_profile_id` IS NULL
	OR NEW.`reviewed_by_profile_id` IS NOT NULL
	OR NEW.`reviewed_at` IS NOT NULL
	OR NOT EXISTS (
		SELECT 1 FROM `products` product, `products` alternate
		WHERE product.`id` = NEW.`product_id`
			AND alternate.`id` = NEW.`alternate_product_id`
			AND product.`active` = 1 AND product.`governance_status` = 'approved'
			AND alternate.`active` = 1 AND alternate.`governance_status` = 'approved'
			AND product.`dosage_form_id` = alternate.`dosage_form_id`
			AND lower(trim(COALESCE(product.`route_of_administration`, ''))) = lower(trim(COALESCE(alternate.`route_of_administration`, '')))
			AND lower(trim(COALESCE(product.`release_type`, ''))) = lower(trim(COALESCE(alternate.`release_type`, '')))
			AND product.`is_extended_release` = alternate.`is_extended_release`
			AND (
				(
					trim(product.`normalized_generic_name`) <> ''
					AND product.`normalized_generic_name` = alternate.`normalized_generic_name`
					AND product.`strength_value` = alternate.`strength_value`
					AND product.`strength_unit` = alternate.`strength_unit`
				)
				OR (
					(SELECT COUNT(*) FROM `product_ingredients` pi1 WHERE pi1.`product_id` = product.`id`) > 0
					AND (SELECT COUNT(*) FROM `product_ingredients` pi1 WHERE pi1.`product_id` = product.`id`)
						= (SELECT COUNT(*) FROM `product_ingredients` pi2 WHERE pi2.`product_id` = alternate.`id`)
					AND NOT EXISTS (
						SELECT 1 FROM `product_ingredients` pi1
						WHERE pi1.`product_id` = product.`id`
							AND NOT EXISTS (
								SELECT 1 FROM `product_ingredients` pi2
								WHERE pi2.`product_id` = alternate.`id`
									AND pi2.`normalized_ingredient_name` = pi1.`normalized_ingredient_name`
									AND (
										(pi2.`strength_value` = pi1.`strength_value` AND lower(trim(pi2.`strength_unit`)) = lower(trim(pi1.`strength_unit`)))
										OR (
											lower(trim(pi1.`strength_unit`)) IN ('g', 'gm', 'gms', 'mg', 'mcg', 'ug')
											AND lower(trim(pi2.`strength_unit`)) IN ('g', 'gm', 'gms', 'mg', 'mcg', 'ug')
											AND ROUND(
												CASE
													WHEN lower(trim(pi1.`strength_unit`)) IN ('g', 'gm', 'gms') THEN CAST(pi1.`strength_value` AS REAL) * 1000.0
													WHEN lower(trim(pi1.`strength_unit`)) IN ('mcg', 'ug') THEN CAST(pi1.`strength_value` AS REAL) / 1000.0
													ELSE CAST(pi1.`strength_value` AS REAL)
												END,
												6
											) = ROUND(
												CASE
													WHEN lower(trim(pi2.`strength_unit`)) IN ('g', 'gm', 'gms') THEN CAST(pi2.`strength_value` AS REAL) * 1000.0
													WHEN lower(trim(pi2.`strength_unit`)) IN ('mcg', 'ug') THEN CAST(pi2.`strength_value` AS REAL) / 1000.0
													ELSE CAST(pi2.`strength_value` AS REAL)
												END,
												6
											)
										)
									)
							)
					)
				)
			)
	)
BEGIN
	SELECT RAISE(ABORT, 'invalid alternate proposal');
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `product_alternates_update_guard`;
--> statement-breakpoint
CREATE TRIGGER `product_alternates_update_guard`
BEFORE UPDATE ON `product_alternates`
WHEN NEW.`product_id` <> OLD.`product_id`
	OR NEW.`alternate_product_id` <> OLD.`alternate_product_id`
	OR NEW.`governance_status` NOT IN ('pending', 'approved', 'rejected', 'inactive', 'withdrawn')
	OR NOT (
		(OLD.`governance_status` = NEW.`governance_status`)
		OR (OLD.`governance_status` = 'pending' AND NEW.`governance_status` IN ('approved', 'rejected', 'withdrawn'))
		OR (OLD.`governance_status` IN ('rejected', 'inactive', 'withdrawn') AND NEW.`governance_status` = 'pending')
		OR (OLD.`governance_status` = 'approved' AND NEW.`governance_status` = 'inactive')
	)
	OR (
		NEW.`governance_status` = 'pending'
		AND (NEW.`submitted_vendor_id` IS NULL OR NEW.`created_by_profile_id` IS NULL
			OR NEW.`reviewed_by_profile_id` IS NOT NULL OR NEW.`reviewed_at` IS NOT NULL
			OR trim(NEW.`review_reason`) <> '')
	)
	OR (
		NEW.`governance_status` IN ('approved', 'rejected', 'inactive', 'withdrawn')
		AND (NEW.`reviewed_by_profile_id` IS NULL OR NEW.`reviewed_at` IS NULL)
	)
	OR (NEW.`governance_status` IN ('rejected', 'inactive') AND length(trim(NEW.`review_reason`)) < 5)
	OR (
		NEW.`governance_status` IN ('pending', 'approved')
		AND NOT EXISTS (
			SELECT 1 FROM `products` product, `products` alternate
			WHERE product.`id` = NEW.`product_id`
				AND alternate.`id` = NEW.`alternate_product_id`
				AND product.`active` = 1 AND product.`governance_status` = 'approved'
				AND alternate.`active` = 1 AND alternate.`governance_status` = 'approved'
				AND product.`dosage_form_id` = alternate.`dosage_form_id`
				AND lower(trim(COALESCE(product.`route_of_administration`, ''))) = lower(trim(COALESCE(alternate.`route_of_administration`, '')))
				AND lower(trim(COALESCE(product.`release_type`, ''))) = lower(trim(COALESCE(alternate.`release_type`, '')))
				AND product.`is_extended_release` = alternate.`is_extended_release`
				AND (
					(
						trim(product.`normalized_generic_name`) <> ''
						AND product.`normalized_generic_name` = alternate.`normalized_generic_name`
						AND product.`strength_value` = alternate.`strength_value`
						AND product.`strength_unit` = alternate.`strength_unit`
					)
					OR (
						(SELECT COUNT(*) FROM `product_ingredients` pi1 WHERE pi1.`product_id` = product.`id`) > 0
						AND (SELECT COUNT(*) FROM `product_ingredients` pi1 WHERE pi1.`product_id` = product.`id`)
							= (SELECT COUNT(*) FROM `product_ingredients` pi2 WHERE pi2.`product_id` = alternate.`id`)
						AND NOT EXISTS (
							SELECT 1 FROM `product_ingredients` pi1
							WHERE pi1.`product_id` = product.`id`
								AND NOT EXISTS (
									SELECT 1 FROM `product_ingredients` pi2
									WHERE pi2.`product_id` = alternate.`id`
										AND pi2.`normalized_ingredient_name` = pi1.`normalized_ingredient_name`
										AND (
											(pi2.`strength_value` = pi1.`strength_value` AND lower(trim(pi2.`strength_unit`)) = lower(trim(pi1.`strength_unit`)))
											OR (
												lower(trim(pi1.`strength_unit`)) IN ('g', 'gm', 'gms', 'mg', 'mcg', 'ug')
												AND lower(trim(pi2.`strength_unit`)) IN ('g', 'gm', 'gms', 'mg', 'mcg', 'ug')
												AND ROUND(
													CASE
														WHEN lower(trim(pi1.`strength_unit`)) IN ('g', 'gm', 'gms') THEN CAST(pi1.`strength_value` AS REAL) * 1000.0
														WHEN lower(trim(pi1.`strength_unit`)) IN ('mcg', 'ug') THEN CAST(pi1.`strength_value` AS REAL) / 1000.0
														ELSE CAST(pi1.`strength_value` AS REAL)
													END,
													6
												) = ROUND(
													CASE
														WHEN lower(trim(pi2.`strength_unit`)) IN ('g', 'gm', 'gms') THEN CAST(pi2.`strength_value` AS REAL) * 1000.0
														WHEN lower(trim(pi2.`strength_unit`)) IN ('mcg', 'ug') THEN CAST(pi2.`strength_value` AS REAL) / 1000.0
														ELSE CAST(pi2.`strength_value` AS REAL)
													END,
													6
												)
											)
										)
								)
						)
					)
				)
		)
	)
BEGIN
	SELECT RAISE(ABORT, 'invalid alternate lifecycle');
END;
