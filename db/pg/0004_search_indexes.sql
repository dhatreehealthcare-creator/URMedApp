-- URMedApp PostgreSQL Migration — PG-IMPL-03
-- Step 4: Post-Load Search DDL (PG-OD-12)
--
-- Prerequisites: pg_trgm extension enabled (created in 0001_extensions_and_constraints.sql
-- and ensured idempotently here). In PG-4 ETL, execute AFTER bulk data load.
--
-- Index selection rationale (PG-OD-12 Conditions 2–5, avoiding blanket indexing):
--   1. products (100,041 rows — high-cardinality catalog):
--      - GIN pg_trgm on normalized_name, normalized_generic_name, normalized_trade_name,
--        and composition (supports parameterized ILIKE substring searches across
--        /api/catalog, /api/inventory, product-master, and product-alternates;
--        pg_trgm gin_trgm_ops natively accelerates case-insensitive ILIKE).
--      - Evaluated B-tree text_pattern_ops on products(normalized_name text_pattern_ops):
--        accelerates /api/catalog prefix predicates (p.normalized_name ILIKE/LIKE 'q%')
--        and ordering priority, including 1–2 character terms where pg_trgm extracts < 3 trigrams.
--      - Explicitly OMITTED: products.name, products.generic_name, products.trade_name
--        are omitted from GIN trigram indexing to avoid duplicate 100k-row GIN write
--        amplification; public/master searches target normalized_* columns while
--        /api/vendor/pos/catalog pre-filters by pharmacy_inventory.vendor_id before PK join.
--   2. manufacturers & manufacturer_aliases (canonical & alias substring lookups):
--      - GIN pg_trgm on manufacturers.normalized_name and manufacturer_aliases.normalized_alias.
--   3. suppliers (vendor procurement directory):
--      - GIN pg_trgm on suppliers.business_name.
--   4. orders / customers remain separate per PG-OD-12 Condition 6 and are not blanket-indexed.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Products (100k+ catalog): GIN trigram substring indexes + evaluated prefix B-tree
CREATE INDEX IF NOT EXISTS idx_products_normalized_name_trgm
  ON products USING gin (normalized_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_products_normalized_generic_name_trgm
  ON products USING gin (normalized_generic_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_products_normalized_trade_name_trgm
  ON products USING gin (normalized_trade_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_products_composition_trgm
  ON products USING gin (composition gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_products_normalized_name_prefix
  ON products (normalized_name text_pattern_ops);

-- Manufacturers & aliases: GIN trigram substring indexes
CREATE INDEX IF NOT EXISTS idx_manufacturers_normalized_name_trgm
  ON manufacturers USING gin (normalized_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_manufacturer_aliases_normalized_alias_trgm
  ON manufacturer_aliases USING gin (normalized_alias gin_trgm_ops);

-- Suppliers: GIN trigram substring index on verified target column
CREATE INDEX IF NOT EXISTS idx_suppliers_business_name_trgm
  ON suppliers USING gin (business_name gin_trgm_ops);
