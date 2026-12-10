# Inventory API Report (Screen 04)
New: `GET /api/vendor/inventory/list` — params `tab` (current|low|expiry|zero), `q` (product, trade or generic name, batch, numeric product id), `batch`, `manufacturerId`, `categoryId`, `page`, `pageSize` (5-50), `facets=1`, `format=csv`. Response: `rows`, `tabCounts`, `kpis`, `facets`, `pagination`. Authorization `inventory.read`; vendor scoped; staff branch restriction applied; `Cache-Control: private, no-store`; no N+1 (3 queries in parallel + optional facets).
Reused unchanged: `POST /api/inventory`, `GET /api/inventory/ledger`, `GET /api/vendor/products`.
Not used: `GET /api/inventory?scope=mine` (unpaginated, 200-row cap) and `/api/vendor/inventory/summary` (counts units, not rows).
