# Screen 10 – API
New: `GET /api/vendor/reports/sales` (permission `reports.read`).
Parameters: `view=overview|offline|online`, `from`, `to` (max 366 days), `branchId`, `q`, `payment`, `status`, `page`, `pageSize` (max 50), `format=csv|pdf`.
The vendor comes from the sign-in; the branch is checked against that vendor and staff restriction. Aggregation, filtering and paging happen in the database.
Reused: `GET /api/vendor/pos/sales/[id]` (receipt), the order details screen.
The older `/api/vendor/reports/summary` is unchanged; it answers a different page.
