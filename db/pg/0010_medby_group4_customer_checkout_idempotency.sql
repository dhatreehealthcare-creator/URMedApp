-- Medby Group 4: PostgreSQL parity migration for customer order checkout idempotency.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS request_fingerprint text NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS orders_customer_idempotency_uidx
  ON orders (customer_profile_id, idempotency_key)
  WHERE length(idempotency_key) > 0;
