# Vendor Dashboard – API Integration Report (2026-12-10)

## Endpoint: `GET /api/vendor/dashboard?days=7|14|30`
Authorization: `requireVendorPermission(request, "reports.read")` – the vendor id comes from the authenticated session on the server; the browser never supplies it. Every query is filtered by `vendor_id = $1`. Response header `Cache-Control: private, no-store`.

### Additive changes (no schema change, no migration)
| Field | Source | Notes |
|---|---|---|
| `kpis.yesterdaysOrders`, `kpis.yesterdaysRevenuePaise` | `orders` | Same rules as today's counters, previous UTC day. Used for "vs yesterday". |
| `recentOrders[].orderType` | `orders.order_type` | Recent orders now include offline orders (previously online only), limit 8, UI shows 5. |
| `expiryAlerts[]` (max 5) | `pharmacy_inventory` joined `products` | Batch rows: active, quantity > 0, expiry within the next 90 days, soonest first. Fields: productName, batchNumber, expiryDate, quantity. |
| `store` | `vendors.business_name`, `vendors.address` | Real store identity for header and heading. |
| `days` | query param | Allow-list 7/14/30 (anything else becomes 7). Integer interpolated only after allow-list check. Changes the two trend series only. |
Both the PostgreSQL branch and the D1 branch were updated identically.

### Existing fields reused as-is
todaysOrders, todaysRevenuePaise, pendingReview, lowStockAlerts, zeroStock, inventoryItems, totalProducts, nearExpiry, dailyTrend.

## Other endpoints used
- `/api/vendor/notifications?limit=1` – `unreadCount` for the bell (permission `inventory.read`).

## Definitions (unchanged business rules)
- **Today's Orders**: online orders created today (UTC date).
- **Today's Revenue**: sum of `orders.total_paise` for the vendor today with `order_status <> 'cancelled'`, online and offline. This is the existing definition: it includes tax-inclusive totals and COD orders at order value; refunds and sales returns are **not** netted here. Not changed.
- **Pending Prescription Reviews**: online orders with `prescription_status = 'pending_review'` (approved and rejected are not counted).
- **Low Stock**: batch rows with `quantity > 0 AND quantity <= reorder_level` (existing per-row threshold).
- **Zero Stock**: batch rows with `quantity = 0`. **In Stock** on the donut = rows with quantity > 0 minus Low Stock. Counts are inventory (batch) rows, not distinct products.
- **Sales Trend**: per-day sum of non-cancelled order totals for the last N days (UTC date grouping).
- **Expiry Alerts**: 90-day window (existing near-expiry rule); no stock is modified.

## Gaps
1. No global search API (header search not wired).
2. No "pending orders" count API.
3. Revenue does not net refunds/returns (existing rule, flagged for a product decision).
4. No per-order vendor detail route.
5. "Pending Prescription Reviews" counts orders, not prescription documents.

## Database impact
None. No tables, columns, indexes or migrations added. The new queries are scoped, limited reads; the expiry query may benefit from an index on `(vendor_id, expiry_date)` if volume grows (not added).
