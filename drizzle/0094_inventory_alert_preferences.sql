-- Screen 11: two pharmacy reminder switches stored in the existing preference table.
-- Only the insert guard changes; no table or row is modified.
DROP TRIGGER IF EXISTS `notification_preferences_insert_guard`;--> statement-breakpoint
CREATE TRIGGER `notification_preferences_insert_guard`
BEFORE INSERT ON `notification_preferences`
WHEN NEW.`category` NOT IN ('transactional','safety','reminder','marketing','inventory_near_expiry','inventory_zero_stock')
	OR (NEW.`category` IN ('transactional','safety') AND NEW.`in_app_enabled`<>1)
	OR NEW.`in_app_enabled` NOT IN (0,1) OR NEW.`email_enabled` NOT IN (0,1)
	OR NEW.`sms_enabled`<>0 OR NEW.`version`<0
	OR length(trim(NEW.`time_zone`))<3 OR length(NEW.`time_zone`)>64
BEGIN
	SELECT RAISE(ABORT,'invalid notification preference');
END;
