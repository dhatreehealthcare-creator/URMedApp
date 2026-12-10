# PostgreSQL status
Verified on PostgreSQL 16, isolated databases:
- `tests/pg/vendor-stock-alerts-pg.test.mjs`: 14/14 (includes API, roles, concurrent checks).
- Existing `tests/pg/inventory-stock-alerts-pg.test.mjs`: 7/7.
The VIAL advisory lock, dedupe index and lifecycle triggers are unchanged. No remote PostgreSQL migration was run.
