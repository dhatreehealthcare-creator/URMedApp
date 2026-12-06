-- Group 1 PostgreSQL Parity: Medicine Catalogue & Deterministic Matching Engine

ALTER TABLE products ADD COLUMN IF NOT EXISTS reference_mrp_paise BIGINT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS reference_sale_price_paise BIGINT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS pack_description TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_extended_release BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE products
SET pack_description = COALESCE(NULLIF(BTRIM(packaging), ''), '')
WHERE BTRIM(pack_description) = '' AND BTRIM(COALESCE(packaging, '')) <> '';

UPDATE products
SET is_extended_release = TRUE
WHERE lower(BTRIM(COALESCE(release_type, ''))) IN (
  'extended_release', 'extended release', 'sustained_release', 'sustained release',
  'controlled_release', 'controlled release', 'modified_release', 'modified release',
  'xr', 'er', 'sr', 'cr', 'xl', 'pr'
);

CREATE INDEX IF NOT EXISTS products_release_route_form_idx
  ON products (dosage_form_id, release_type, route_of_administration, governance_status, active);

CREATE INDEX IF NOT EXISTS product_ingredients_prod_norm_idx
  ON product_ingredients (product_id, normalized_ingredient_name, strength_value, strength_unit);

ALTER TABLE product_alternates ADD COLUMN IF NOT EXISTS matching_evidence_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE product_alternates ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'unverified';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'product_alternates_verification_status_chk'
  ) THEN
    ALTER TABLE product_alternates
      ADD CONSTRAINT product_alternates_verification_status_chk
      CHECK (verification_status IN ('unverified', 'pharmacist_verified', 'clinical_verified', 'rejected'));
  END IF;
END $$;
ALTER TABLE product_alternates ADD COLUMN IF NOT EXISTS alternate_source TEXT NOT NULL DEFAULT 'vendor_proposal';
ALTER TABLE product_alternates ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE product_alternates
SET
  verification_status = CASE governance_status
    WHEN 'approved' THEN 'clinical_verified'
    WHEN 'rejected' THEN 'rejected'
    ELSE 'unverified'
  END,
  alternate_source = CASE WHEN submitted_vendor_id IS NULL THEN 'admin_governance' ELSE 'vendor_proposal' END,
  active = CASE WHEN governance_status IN ('pending', 'approved') THEN TRUE ELSE FALSE END;

CREATE INDEX IF NOT EXISTS product_alternates_active_verif_idx
  ON product_alternates (active, governance_status, verification_status, product_id, alternate_product_id);
