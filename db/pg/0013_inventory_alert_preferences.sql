-- Screen 11: two pharmacy reminder switches stored in the existing preference table.
ALTER TABLE notification_preferences
  DROP CONSTRAINT IF EXISTS chk_notification_preferences_valid,
  ADD CONSTRAINT chk_notification_preferences_valid CHECK (
    category IN ('transactional', 'safety', 'reminder', 'marketing', 'inventory_near_expiry', 'inventory_zero_stock')
    AND (category NOT IN ('transactional', 'safety') OR in_app_enabled = TRUE)
    AND sms_enabled = FALSE
    AND version >= 0
    AND length(btrim(time_zone)) >= 3
    AND length(time_zone) <= 64
  );
