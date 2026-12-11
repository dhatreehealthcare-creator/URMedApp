# Inventory Test Results (2026-12-10)
Local PostgreSQL, vendor 22 (12 active batches) via a temporary no-auth route running the same handler (deleted):
- KPIs 12 total / 7 in stock / 3 low / 2 zero; tab counts Current 10, Low 3, Near Expiry 2, Zero 2 (counts match direct SQL).
- Tab contents, search ("metformin" -> 1 batch), manufacturer filter (2 rows), Reset (back to 10 items), CSV export (header + rows, formula-safe), batch view drawer with the real ledger endpoint shape.
- Stock Entry drawer: missing product error, past expiry rejected, mfg after expiry rejected, GST default from product, preview 5,760.00 + 691.20 = 6,451.20, request body correct. **The POST itself was mocked**, so persistence, ledger and 409 were not exercised.
- Mobile 375 px: no horizontal overflow, bottom nav Inventory active.
Automated: `tests/vendor-inventory-list.test.mjs` 7/7; tsc clean; eslint 0 errors; full suite 455/466 (same 10 known failures).
Not tested: real vendor login and authorization, branch isolation with a branch-bound staff user, D1 branch, concurrent entries, 360/390/430/768/1280/1440 widths, customer/POS/online integration after a stock entry.
