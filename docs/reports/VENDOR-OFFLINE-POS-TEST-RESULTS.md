# Screen 09 – Test results (2026-12-10)
- `tests/vendor-pos-cart.test.mjs`: 4/4 (batch order, preview equals server totals across GST rates and discounts, blocked inputs, cash change).
- `PG_POS_TEST=1 node --experimental-strip-types --test tests/pg/offline-pos-screen-pg.test.mjs`: 9/9.
- Full unit suite: 487 tests, 476 pass, 10 fail (the same older failures as before this screen), 1 skip.
- TypeScript and ESLint clean on changed files.
- New batch query checked against SQLite.
- Browser (sample data): add, quantity, short cash blocked, change due, Rx block, confirm, double click sends one request, receipt shown.
Not tested: live staging, a real signed-in vendor, invoice print/download, credit collection, sales returns after a sale from this screen.
