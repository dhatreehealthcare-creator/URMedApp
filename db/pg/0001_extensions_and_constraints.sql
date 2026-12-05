-- URMedApp PostgreSQL Migration — PG-IMPL-03
-- Step 1: PostgreSQL Extensions, 10 Single-Row Invariant CHECK Constraints
--         (PG-OD-07), and 1 Accounting-Period Exclusion Constraint
--         (accounting_periods_no_overlap_insert).
--
-- Prerequisites: Base Drizzle DDL exported from db/schema.ts (PG-IMPL-02).
-- Note on PG-4 bulk loading: These extensions and single-row/exclusion constraints
-- match validated historical rows cleanly; in PG-4 production ETL they are applied
-- after schema creation / pre-clean validation (with triggers & pg_trgm indexes
-- attached post-load).

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------------
-- 1. inventory_count_session_insert_guard -> CHECK constraint (1/10)
--    Table is append-only (no_update/no_delete triggers in 0002_triggers.sql).
-- ---------------------------------------------------------------------------
ALTER TABLE inventory_count_sessions
  DROP CONSTRAINT IF EXISTS chk_inventory_count_sessions_valid,
  ADD CONSTRAINT chk_inventory_count_sessions_valid CHECK (
    status = 'completed'
    AND length(btrim(scope_label)) >= 3
    AND length(btrim(idempotency_key)) >= 8
  );

-- ---------------------------------------------------------------------------
-- 2. notification_preferences_insert_guard -> CHECK constraint (2/10)
--    Preserves all single-row invariants across INSERT and UPDATE.
-- ---------------------------------------------------------------------------
ALTER TABLE notification_preferences
  DROP CONSTRAINT IF EXISTS chk_notification_preferences_valid,
  ADD CONSTRAINT chk_notification_preferences_valid CHECK (
    category IN ('transactional', 'safety', 'reminder', 'marketing')
    AND (category NOT IN ('transactional', 'safety') OR in_app_enabled = TRUE)
    AND sms_enabled = FALSE
    AND version >= 0
    AND length(btrim(time_zone)) >= 3
    AND length(time_zone) <= 64
  );

-- ---------------------------------------------------------------------------
-- 3. notifications_lifecycle_insert_guard -> CHECK constraint (3/10)
--    Preserves all single-row lifecycle & inventory alert invariants on INSERT/UPDATE.
-- ---------------------------------------------------------------------------
ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS chk_notifications_lifecycle_valid,
  ADD CONSTRAINT chk_notifications_lifecycle_valid CHECK (
    lifecycle_status IN ('unread', 'read', 'acknowledged', 'snoozed', 'resolved')
    AND lifecycle_version >= 0
    AND (lifecycle_status <> 'snoozed' OR snoozed_until IS NOT NULL)
    AND (
      lifecycle_status <> 'resolved'
      OR (resolved_at IS NOT NULL AND length(btrim(resolution_reason)) >= 5)
    )
    AND (
      notification_type NOT IN ('inventory_near_expiry', 'inventory_low_stock', 'inventory_zero_stock')
      OR (
        vendor_id IS NOT NULL
        AND profile_id IS NULL
        AND reference_id IS NOT NULL
        AND reference_type IN ('inventory_batch', 'inventory_reorder_product')
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 4. pharmacy_inventory_allocation_bounds_guard -> CHECK constraint (4/10)
--    Enforces non-negative stock & paid/free/reserved allocation bounds on both
--    INSERT and UPDATE (mapped to inventory_allocation_bounds_invalid in PG-IMPL-06).
-- ---------------------------------------------------------------------------
ALTER TABLE pharmacy_inventory
  DROP CONSTRAINT IF EXISTS chk_pharmacy_inventory_allocation_bounds,
  ADD CONSTRAINT chk_pharmacy_inventory_allocation_bounds CHECK (
    quantity >= 0
    AND free_quantity >= 0
    AND reserved_quantity >= 0
    AND reserved_free_quantity >= 0
    AND free_quantity <= quantity
    AND reserved_quantity <= quantity
    AND reserved_free_quantity <= free_quantity
    AND reserved_free_quantity <= reserved_quantity
    AND (reserved_quantity - reserved_free_quantity) <= (quantity - free_quantity)
  );

-- ---------------------------------------------------------------------------
-- 5 & 6. products_structured_insert_guard & products_structured_update_guard -> CHECK (5-6/10)
--    Uses pure POSIX regex (\A...\Z with no ::numeric cast) so malformed strings
--    such as '10mg', '.5', '5.', or '0' cleanly raise 23514 check_violation rather than 22P02.
-- ---------------------------------------------------------------------------
ALTER TABLE products
  DROP CONSTRAINT IF EXISTS chk_products_structured_variant,
  ADD CONSTRAINT chk_products_structured_variant CHECK (
    ((strength_value IS NULL) = (strength_unit IS NULL))
    AND (
      strength_value IS NULL
      OR (
        (
          strength_value ~ '\A0*[1-9][0-9]*(?:\.[0-9]+)?\Z'
          OR strength_value ~ '\A0+\.0*[1-9][0-9]*\Z'
        )
        AND length(btrim(strength_unit)) BETWEEN 1 AND 40
      )
    )
    AND ((pack_size_value IS NULL) = (pack_size_unit IS NULL))
    AND (
      pack_size_value IS NULL
      OR (
        (
          pack_size_value ~ '\A0*[1-9][0-9]*(?:\.[0-9]+)?\Z'
          OR pack_size_value ~ '\A0+\.0*[1-9][0-9]*\Z'
        )
        AND length(btrim(pack_size_unit)) BETWEEN 1 AND 40
      )
    )
    AND gst_percent IN (0, 5, 12, 18, 28)
    AND governance_status IN ('pending', 'approved', 'rejected', 'inactive')
    AND (governance_status = 'approved' OR active = FALSE)
  );

-- ---------------------------------------------------------------------------
-- 7 & 8. purchase_order_item_received_quantity_insert_guard & _update_guard -> CHECK (7-8/10)
-- ---------------------------------------------------------------------------
ALTER TABLE purchase_order_items
  DROP CONSTRAINT IF EXISTS chk_purchase_order_items_received_bounds,
  ADD CONSTRAINT chk_purchase_order_items_received_bounds CHECK (
    received_quantity >= 0
    AND received_free_quantity >= 0
    AND received_quantity <= quantity
    AND received_free_quantity <= free_quantity
  );

-- ---------------------------------------------------------------------------
-- 9 & 10. purchase_orders_status_insert_guard & _update_guard -> CHECK (9-10/10)
-- ---------------------------------------------------------------------------
ALTER TABLE purchase_orders
  DROP CONSTRAINT IF EXISTS chk_purchase_orders_status,
  ADD CONSTRAINT chk_purchase_orders_status CHECK (
    status IN ('draft', 'approved', 'partially_received', 'received', 'cancelled')
  );

-- ---------------------------------------------------------------------------
-- 11. accounting_periods_no_overlap_insert -> EXCLUDE USING gist (1/1)
--    entity_scope partitions 'platform' (vendor_id IS NULL) from 'vendor'
--    rows, so (entity_scope, COALESCE(vendor_id, -1::bigint)) is collision-free
--    regardless of vendor_id sign.
--    Inclusive range '[]' preserves exact boundary overlap semantics atomically.
--    (23P01 exclusion_violation maps to accounting_period_overlap in PG-IMPL-06.)
-- ---------------------------------------------------------------------------
ALTER TABLE accounting_periods
  DROP CONSTRAINT IF EXISTS accounting_periods_no_overlap_excl,
  ADD CONSTRAINT accounting_periods_no_overlap_excl
  EXCLUDE USING gist (
    entity_scope WITH =,
    COALESCE(vendor_id, (-1)::bigint) WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  );
