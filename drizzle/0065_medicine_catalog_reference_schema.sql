CREATE TABLE IF NOT EXISTS `catalog_manufacturers` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `normalized_name` text NOT NULL,
  `product_count` integer DEFAULT 0 NOT NULL,
  `main_category` text DEFAULT '' NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `catalog_manufacturers_normalized_name_uidx` ON `catalog_manufacturers` (`normalized_name`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `catalog_medicines` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `source_product_id` text NOT NULL,
  `name` text NOT NULL,
  `normalized_name` text NOT NULL,
  `brand` text DEFAULT '' NOT NULL,
  `normalized_brand` text DEFAULT '' NOT NULL,
  `brand_family` text DEFAULT '' NOT NULL,
  `manufacturer_name` text DEFAULT '' NOT NULL,
  `composition` text DEFAULT '' NOT NULL,
  `category` text DEFAULT '' NOT NULL,
  `pack_type` text DEFAULT '' NOT NULL,
  `packaging` text DEFAULT '' NOT NULL,
  `schedule` text DEFAULT '' NOT NULL,
  `mrp_paise` integer,
  `gst_percent` integer,
  `hsn_code` text DEFAULT '' NOT NULL,
  `india_status` text DEFAULT '' NOT NULL,
  `status_detail` text DEFAULT '' NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `catalog_medicines_source_product_id_uidx` ON `catalog_medicines` (`source_product_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_catalog_medicines_normalized_name` ON `catalog_medicines` (`normalized_name`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_catalog_medicines_normalized_brand` ON `catalog_medicines` (`normalized_brand`);
--> statement-breakpoint
