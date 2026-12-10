# API
New `GET /api/vendor/stock-alerts` (`inventory.read`): `view=near|zero|reminders`, `period=3m|expired|all`, `branchId`, `q`, `batch`, `page`, `pageSize` (max 50). Server-side filtering and paging.
New `POST /api/vendor/stock-alerts` (`inventory.write`): `{action:"setting"}` or `{action:"check"}`.
Reused: `/api/vendor/notifications`, `/api/inventory/ledger`.
Changed: `/api/vendor/dashboard` near-expiry count and list use the three-month rule and count only batches with stock.
