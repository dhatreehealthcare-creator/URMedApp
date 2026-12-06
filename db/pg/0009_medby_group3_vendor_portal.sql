-- PostgreSQL counterpart for Medby Group 3: Vendor Portal Enhancements
-- Matches drizzle/0062_medby_group3_vendor_portal.sql cleanly.

ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS document_type text NOT NULL DEFAULT 'supplier_invoice';
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS intake_stage text NOT NULL DEFAULT 'draft';
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS po_reference_number text NOT NULL DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS po_date date;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS additional_document_ids_json text NOT NULL DEFAULT '[]';
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS ocr_corrections_json text NOT NULL DEFAULT '{}';
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS ocr_processed_at timestamptz;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS submitted_by_profile_id bigint REFERENCES account_profiles(id);
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS rejected_by_profile_id bigint REFERENCES account_profiles(id);
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS rejected_at timestamptz;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS rejection_reason text NOT NULL DEFAULT '';

UPDATE purchase_orders
SET intake_stage = CASE
  WHEN status = 'posted' THEN 'received'
  WHEN status = 'posting' THEN 'draft'
  ELSE status
END
WHERE intake_stage = 'draft' AND status <> 'draft';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.purchase_orders'::regclass AND conname = 'chk_purchase_orders_document_type'
  ) THEN
    ALTER TABLE purchase_orders
      ADD CONSTRAINT chk_purchase_orders_document_type
      CHECK (document_type IN ('purchase_order', 'supplier_invoice')) NOT VALID;
    ALTER TABLE purchase_orders VALIDATE CONSTRAINT chk_purchase_orders_document_type;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.purchase_orders'::regclass AND conname = 'chk_purchase_orders_intake_stage'
  ) THEN
    ALTER TABLE purchase_orders
      ADD CONSTRAINT chk_purchase_orders_intake_stage
      CHECK (intake_stage IN (
        'uploaded', 'ocr_processing', 'review_required', 'draft',
        'submitted', 'approved', 'partially_received', 'received',
        'rejected', 'cancelled'
      )) NOT VALID;
    ALTER TABLE purchase_orders VALIDATE CONSTRAINT chk_purchase_orders_intake_stage;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS purchase_orders_vendor_stage_idx
  ON purchase_orders (vendor_id, intake_stage, created_at);
