# Screen 10 – Audit (2026-12-10)

## What existed
- `app/vendor-reports.tsx` + `GET /api/vendor/reports/summary`: a 30-day analytics page. It counts every non-cancelled online order as revenue and has no counter sales, branch or date filters. Left unchanged under the "Reports" menu.
- `lib/admin-reporting.ts` `loadAdminSalesReport`: the authoritative sales rules (completed + invoiced, less completed returns). Screen 10 follows these.
- Counter sale APIs (screen 09) and online order screens (02/03), reused for details.
- CSV export helper (`reportCsv`) and `pdf-lib` (invoices). No Excel export in the application.

## Data mapping
| Metric | Source |
|---|---|
| Total / Offline / Online Sales | `order_items`, `offline_sale_items` line totals of invoiced sales, less `sales_return_items` |
| Total Orders | distinct completed sales (both channels) |
| Items Sold | line quantities less returned quantities |
| Unique Customers | distinct customer account, else phone number; anonymous walk-ins are not counted |
| Sales Trend | the same sales grouped by Indian date |
| Sales by Category | `products.category_id` → `categories` (share of sales amount) |
| Top Sold Medicines | per product, ordered by quantity; manufacturer from `manufacturers` |
| Recent Sales | latest five invoiced sales |

## Finding
Staging demo orders are marked `delivered`, not `completed`, and have no tax invoice, so they are listed in the Online report but do not count as sales.
