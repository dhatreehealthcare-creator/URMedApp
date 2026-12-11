# Vendor Orders – API Integration Report (2026-12-10)

## `GET /api/vendor/orders/unified` (new, read-only)
Params: `type` (all|online|offline), `filter` (chip), `orderStatus`, `q`, `from`, `to` (YYYY-MM-DD, validated, swapped if reversed), `page`, `pageSize` (5-50, default 20), `format=csv`.
Authorization: `requireVendorPermission(request, "sale.write")` (same as the existing queue). Vendor id is taken from the session; every branch of the query filters on it. Staff assigned to a branch only see that branch's counter sales (existing `resolveVendorBranchContext`).
Response: `rows`, `counts {all, online, offline}`, `chips {...}`, `pagination`, `filters`. `Cache-Control: private, no-store`.

## Data sources (no new tables, no migration)
| Rows | Table | Notes |
|---|---|---|
| Online orders | `orders` where `order_type = 'online'` | order_status, delivery_status, prescription_status, payment_status kept as separate fields |
| Offline sales | `offline_sales` with a `completed` `offline_sale_events` row | separate table; presented side by side with `kind = 'offline'`, never merged or rewritten |
Presentation union (`UNION ALL`) only; counts for tabs and chips come from aggregate queries, not from fetching all rows. Three queries run in parallel (page, tab counts, chip counts); no N+1.

## Filters
- Search: order/sale number, customer name, phone (partial, case-insensitive, `%`/`_`/`\` escaped).
- Dates: UTC calendar day of `created_at` (same convention as the dashboard).
- Chips: rx_pending = `pending_review`; rx_clarification = `clarification_required`; rx_approved; rx_rejected; packed / out_for_delivery / delivered = `delivery_status`.
- Order status: `awaiting_payment, placed, confirmed, accepted, processing, completed, cancelled` (values found in the data and workflow code).
- All filters combine; the tab count shows the result of the other filters; chip counts follow search and dates.

## Export
Same endpoint with `format=csv`: honours the active tab, chips, search, dates and status; max 5,000 rows; UTF-8 BOM; cells starting with `= + - @` are prefixed to neutralise spreadsheet formulas; authorized the same way as the list.

## Existing APIs reused
`/api/vendor/orders/[id]` and the tracking/review/document endpoints through the existing detail panel. `/api/vendor/orders` (old queue) untouched.

## Database impact
None (no schema change). Possible future index: `orders (vendor_id, created_at)` and `offline_sales (vendor_id, created_at)` already exist for offline; check orders if volume grows.

## Gaps
No phone search normalisation (+91 prefixes), no per-offline-sale detail route, order status labels for `confirmed` vs `accepted` come from the data as-is.
