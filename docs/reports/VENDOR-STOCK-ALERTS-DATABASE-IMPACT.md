# Database impact
One small change, needed because the preference table accepts only four categories:
- D1: `drizzle/0094_inventory_alert_preferences.sql` recreates the insert-guard trigger with two more categories.
- PostgreSQL: `db/pg/0013_inventory_alert_preferences.sql` widens the same check constraint.
No table, column or row is changed or removed. The account preference screens filter to the original four.
