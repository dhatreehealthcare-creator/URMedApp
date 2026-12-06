-- Medby Group 5: PostgreSQL parity migration for Prescription Management.

ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS branch_id bigint REFERENCES vendor_branches(id);
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS assigned_pharmacist_id bigint REFERENCES pharmacists(id);
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS review_started_at timestamptz;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS replaced_count integer NOT NULL DEFAULT 0;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS previous_document_ids_json text NOT NULL DEFAULT '[]';
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS last_replaced_at timestamptz;

CREATE INDEX IF NOT EXISTS prescriptions_vendor_branch_status_idx
  ON prescriptions (vendor_id, branch_id, status, created_at);

CREATE INDEX IF NOT EXISTS prescriptions_assigned_pharmacist_idx
  ON prescriptions (assigned_pharmacist_id, status);

CREATE OR REPLACE FUNCTION fn_prescription_review_single_decision()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT status INTO v_status FROM prescriptions WHERE id = NEW.prescription_id FOR UPDATE;
  IF NOT FOUND OR v_status NOT IN ('uploaded', 'under_review') THEN
    RAISE EXCEPTION 'prescription_already_reviewed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
