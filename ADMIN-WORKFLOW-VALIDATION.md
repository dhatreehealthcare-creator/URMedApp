# Admin workflow validation: Page 01 Dashboard

API: `GET /api/admin/dashboard?range=7d|30d|month&date=YYYY-MM-DD` (administrators only, not cached). No schema change. `gl_enabled` stays 0.

## Definitions

"Today" is the Indian calendar day. The date selector moves the day-based figures; totals are always current.

| Figure | Definition | Same code as |
|---|---|---|
| Total Registrations | all accounts, every role | Registrations |
| + today | accounts created that day | |
| Registered Stores | all pharmacies | Registered Stores |
| + in 7 days | pharmacies created in the 7 days ending that day | |
| Total Stock Units | physical quantity of active batches | Stock Reports |
| available to sell | unreserved, unexpired, not quarantined | Stock Reports |
| Today's Sales | completed sales less completed returns, online and counter | Sales Reports (net) |
| % vs yesterday | change from the day before; hidden if that day had no sales | |
| Home Delivery Orders | pharmacy and Medby deliveries created in the 30 days ending that day | Home Delivery report |
| Sales trend | the Sales figure, per day | Sales Reports |
| New Vendor Registrations | submitted, not suspended, not rejected, not yet both approved and verified | |
| New Product Approvals | products with status "pending" | Product Categories |
| Prescription Reviews | prescriptions with status "uploaded", all pharmacies | |
| Low Stock Alerts | medicines with at least one batch at or below its reorder level | Stock Reports, "low" |
| Recent Registrations | latest 5 accounts; location is only the town from the address | |
| Recent Orders | latest 5 online orders (counter sales are not orders) | |

## Tables read

`account_profiles`, `vendors`, `vendor_public_locations`, `customer_addresses`, `pharmacy_inventory`, `products`, `orders`, `order_items`, `offline_sales`, `offline_sale_items`, `offline_sale_events`, `sales_returns`, `sales_return_items`, `tax_invoices`, `delivery_assignments`, `prescriptions`.

## Controls

| Control | Result |
|---|---|
| KPI cards | open Registrations, Registered Stores, Stock Reports, Sales Reports, Home Delivery |
| 7 Days / 30 Days / This Month, date | reload the figures |
| Pending: vendors / products / low stock | Vendor approvals / Product Categories / Stock Reports filtered to low |
| View All / Delivery orders | Registrations / Home Delivery |
| Search (Ctrl+K) | Registrations, Stores, Products or Delivery orders, filtered by the term |
| Bell | pending vendors, products and low stock |
| Profile menu | Back to marketplace, Log out |
