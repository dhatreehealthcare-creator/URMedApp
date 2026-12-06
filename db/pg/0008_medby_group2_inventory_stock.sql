-- PostgreSQL counterpart for Medby Group 2: Inventory and Stock Management Engine
-- Matches drizzle/0061_medby_group2_inventory_stock.sql cleanly.

INSERT INTO vendor_branches (
  vendor_id, branch_code, name, address, pincode, latitude, longitude,
  phone, pickup_enabled, service_enabled, service_radius_km, is_default, status
)
SELECT
  v.id,
  'MAIN',
  COALESCE(NULLIF(btrim(v.business_name), ''), 'Main Branch'),
  v.address,
  '',
  '',
  '',
  '',
  TRUE,
  TRUE,
  5,
  TRUE,
  'active'
FROM vendors v
WHERE NOT EXISTS (
  SELECT 1 FROM vendor_branches vb WHERE vb.vendor_id = v.id AND vb.is_default = TRUE
);

UPDATE pharmacy_inventory pi
SET branch_id = vb.id
FROM vendor_branches vb
WHERE pi.branch_id IS NULL AND vb.vendor_id = pi.vendor_id AND vb.is_default = TRUE;

ALTER TABLE pharmacy_inventory ADD COLUMN IF NOT EXISTS damaged_quantity integer NOT NULL DEFAULT 0;
ALTER TABLE pharmacy_inventory ADD COLUMN IF NOT EXISTS expired_quantity integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pharmacy_inventory'::regclass AND conname = 'chk_pharmacy_inventory_non_saleable_bounds'
  ) THEN
    ALTER TABLE pharmacy_inventory
      ADD CONSTRAINT chk_pharmacy_inventory_non_saleable_bounds
      CHECK (damaged_quantity >= 0 AND expired_quantity >= 0) NOT VALID;
    ALTER TABLE pharmacy_inventory VALIDATE CONSTRAINT chk_pharmacy_inventory_non_saleable_bounds;
  END IF;
END $$;

DROP INDEX IF EXISTS pharmacy_inventory_batch_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS pharmacy_inventory_batch_uidx
  ON pharmacy_inventory (vendor_id, branch_id, product_id, batch_number);
CREATE INDEX IF NOT EXISTS pharmacy_inventory_branch_fefo_idx
  ON pharmacy_inventory (vendor_id, branch_id, product_id, active, quarantine_status, expiry_date, id);

-- Branch-isolated atomic stock & FEFO order trigger functions
CREATE OR REPLACE FUNCTION fn_order_items_validate_atomic_stock()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NEW.quantity <= 0 THEN
    RAISE EXCEPTION 'stock_unavailable' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM pharmacy_inventory chosen WHERE chosen.id = NEW.inventory_id FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM pharmacy_inventory chosen
    JOIN orders sale ON sale.id = NEW.order_id
    WHERE chosen.id = NEW.inventory_id
      AND chosen.vendor_id = sale.vendor_id
      AND (sale.branch_id IS NULL OR chosen.branch_id IS NULL OR chosen.branch_id = sale.branch_id)
      AND chosen.product_id = NEW.product_id
      AND chosen.batch_number = NEW.batch_number
      AND chosen.active = TRUE
      AND chosen.quarantine_status = 'available'
      AND chosen.expiry_date IS NOT NULL
      AND chosen.expiry_date >= v_today
      AND (chosen.quantity - chosen.reserved_quantity) >= NEW.quantity
  ) THEN
    RAISE EXCEPTION 'stock_unavailable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION fn_order_items_validate_fefo()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pharmacy_inventory chosen
    JOIN pharmacy_inventory earlier
      ON earlier.vendor_id = chosen.vendor_id
      AND COALESCE(earlier.branch_id, 0) = COALESCE(chosen.branch_id, 0)
      AND earlier.product_id = chosen.product_id
    WHERE chosen.id = NEW.inventory_id
      AND earlier.id <> chosen.id
      AND earlier.active = TRUE
      AND earlier.quarantine_status = 'available'
      AND earlier.expiry_date IS NOT NULL
      AND earlier.expiry_date >= v_today
      AND (earlier.quantity - earlier.reserved_quantity) > 0
      AND (
        earlier.expiry_date < chosen.expiry_date
        OR (earlier.expiry_date = chosen.expiry_date AND earlier.id < chosen.id)
      )
  ) THEN
    RAISE EXCEPTION 'fefo_violation' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

-- Branch-isolated offline POS stock + FEFO trigger function
CREATE OR REPLACE FUNCTION fn_offline_sale_stock_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (NOW() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NEW.quantity <= 0 THEN
    RAISE EXCEPTION 'offline_sale_stock_invalid' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM offline_sales sale
    JOIN pharmacy_inventory inventory ON inventory.id = NEW.inventory_id
    JOIN products product ON product.id = inventory.product_id
    JOIN vendors vendor ON vendor.id = sale.vendor_id
    WHERE sale.id = NEW.offline_sale_id
      AND inventory.vendor_id = sale.vendor_id
      AND (sale.branch_id IS NULL OR inventory.branch_id IS NULL OR inventory.branch_id = sale.branch_id)
      AND inventory.product_id = NEW.product_id
      AND inventory.batch_number = NEW.batch_number
      AND inventory.expiry_date = NEW.expiry_date
      AND inventory.sale_price_paise = NEW.unit_price_paise
      AND inventory.gst_percent = NEW.gst_percent
      AND product.active = TRUE
      AND product.governance_status = 'approved'
      AND product.drug_schedule <> 'UNCLASSIFIED'
      AND inventory.active = TRUE
      AND inventory.quarantine_status = 'available'
      AND inventory.cold_chain_status IN ('not_applicable', 'within_range')
      AND inventory.expiry_date >= v_today
      AND (inventory.quantity - inventory.reserved_quantity) >= NEW.quantity
      AND vendor.registration_status = 'submitted'
      AND vendor.approval_status = 'approved'
      AND vendor.compliance_status = 'verified'
      AND vendor.suspended_at IS NULL
      AND EXISTS (
        SELECT 1 FROM vendor_licences current_licence
        WHERE current_licence.vendor_id = vendor.id
          AND current_licence.verification_status = 'verified'
          AND current_licence.suspended_at IS NULL
          AND current_licence.valid_from <= v_today
          AND current_licence.valid_until >= v_today
      )
      AND EXISTS (
        SELECT 1 FROM pharmacists current_pharmacist
        WHERE current_pharmacist.vendor_id = vendor.id
          AND current_pharmacist.verification_status = 'verified'
          AND current_pharmacist.active = TRUE
          AND (current_pharmacist.valid_from IS NULL OR current_pharmacist.valid_from <= v_today)
          AND (current_pharmacist.valid_until IS NULL OR current_pharmacist.valid_until >= v_today)
      )
      AND (
        NEW.gst_percent = 0
        OR (length(vendor.gst_number) = 15 AND substr(vendor.gst_number, 1, 2) ~ '\A[0-9]{2}\Z')
      )
      AND (
        (substr(vendor.gst_number, 1, 2) = sale.place_of_supply_state_code
          AND NEW.igst_paise = 0
          AND NEW.cgst_paise = NEW.tax_paise / 2
          AND NEW.sgst_paise = NEW.tax_paise - (NEW.tax_paise / 2))
        OR (substr(vendor.gst_number, 1, 2) <> sale.place_of_supply_state_code
          AND NEW.cgst_paise = 0
          AND NEW.sgst_paise = 0
          AND NEW.igst_paise = NEW.tax_paise)
        OR (NEW.gst_percent = 0 AND NEW.cgst_paise = 0 AND NEW.sgst_paise = 0 AND NEW.igst_paise = 0)
      )
      AND inventory.id = (
        SELECT first.id FROM pharmacy_inventory first
        WHERE first.vendor_id = inventory.vendor_id
          AND COALESCE(first.branch_id, 0) = COALESCE(inventory.branch_id, 0)
          AND first.product_id = inventory.product_id
          AND first.active = TRUE
          AND first.quarantine_status = 'available'
          AND first.cold_chain_status IN ('not_applicable', 'within_range')
          AND first.expiry_date IS NOT NULL
          AND first.expiry_date >= v_today
          AND (first.quantity - first.reserved_quantity) > 0
        ORDER BY first.expiry_date, first.id
        LIMIT 1
      )
  ) THEN
    RAISE EXCEPTION 'offline_sale_stock_invalid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE inventory_count_sessions ADD COLUMN IF NOT EXISTS branch_id bigint REFERENCES vendor_branches(id);
ALTER TABLE inventory_adjustments ADD COLUMN IF NOT EXISTS branch_id bigint REFERENCES vendor_branches(id);
UPDATE inventory_adjustments ia
SET branch_id = pi.branch_id
FROM pharmacy_inventory pi
WHERE ia.branch_id IS NULL AND pi.id = ia.inventory_id;
CREATE INDEX IF NOT EXISTS inventory_adjustments_branch_idx ON inventory_adjustments (vendor_id, branch_id, id);

ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS product_id bigint REFERENCES products(id);
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS physical_before integer;
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS physical_after integer;
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS reserved_before integer;
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS reserved_after integer;
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS available_before integer;
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS available_after integer;

UPDATE stock_ledger sl
SET product_id = COALESCE(sl.product_id, inv.product_id),
    physical_before = COALESCE(sl.physical_before, sl.quantity_before, sl.balance_after - sl.quantity_delta),
    physical_after = COALESCE(sl.physical_after, sl.balance_after)
FROM pharmacy_inventory inv
WHERE inv.id = sl.inventory_id AND (sl.product_id IS NULL OR sl.physical_before IS NULL OR sl.physical_after IS NULL);

CREATE INDEX IF NOT EXISTS stock_ledger_vendor_product_idx ON stock_ledger (vendor_id, product_id, id);
CREATE INDEX IF NOT EXISTS stock_ledger_vendor_branch_prod_idx ON stock_ledger (vendor_id, branch_id, product_id, id);
