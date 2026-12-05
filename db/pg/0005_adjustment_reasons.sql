-- PostgreSQL counterpart of the canonical reference rows in
-- drizzle/0041_inventory_reconciliation.sql. Existing governance rows are preserved.
INSERT INTO inventory_adjustment_reason_codes
  (code, label, direction, requires_notes, active, sort_order)
VALUES
  ('damage', 'Damaged stock', 'decrease', TRUE, TRUE, 10),
  ('expiry_write_off', 'Expired stock write-off', 'decrease', TRUE, TRUE, 20),
  ('theft_loss', 'Theft or unexplained loss', 'decrease', TRUE, TRUE, 30),
  ('breakage', 'Breakage or spillage', 'decrease', TRUE, TRUE, 40),
  ('found_stock', 'Found stock', 'increase', TRUE, TRUE, 50),
  ('supplier_overage', 'Supplier delivery overage', 'increase', TRUE, TRUE, 60),
  ('data_correction', 'Audited data correction', 'both', TRUE, TRUE, 70),
  ('cycle_count_variance', 'Cycle-count variance', 'both', FALSE, TRUE, 100)
ON CONFLICT (code) DO NOTHING;
