# Screen 09 – PostgreSQL status
The brief's "~78 remaining D1 call sites" is out of date: the POS routes and services have PostgreSQL paths (with D1 paths kept for staging).

Executed on PostgreSQL 16 (isolated database, `tests/pg/offline-pos-screen-pg.test.mjs`): catalog, sale, receipt, prescription capture and review.
Not executed in this pass: customer lookup, receivables / credit collection.

Prerequisite: all `db/pg` migrations must be applied. `0008` makes the batch-order rule branch-aware; without it, a sale is rejected whenever another branch holds an earlier-expiring batch.

No migration was written or run remotely.
