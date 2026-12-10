# Screen 10 – PostgreSQL status
Verified on PostgreSQL 16 in an isolated database built from the schema and all `db/pg` migrations: 13/13 (`PG_SALES_TEST=1`, `tests/pg/vendor-sales-report-pg.test.mjs`).
The same scenario passes on SQLite built from the `drizzle` (D1) migrations, which staging uses.
No remote PostgreSQL migration was run.
