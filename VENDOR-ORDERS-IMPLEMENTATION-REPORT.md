# Vendor Screen 02 – Orders: Implementation Report (2026-12-10)

## Built
- `app/vendor-orders-screen.tsx` (new): heading, Create Offline Sale and Export actions, tabs (All Orders / Online Orders / Offline Sales) with live counts, status chips with live counts, search, date range, status dropdown, Reset, desktop table, mobile cards, numbered server-side pagination, loading / empty / error / permission states.
- `app/api/vendor/orders/unified/route.ts` + `lib/vendor-orders-list.ts` (new): read-only listing, CSV export, query parsing and SQL builder (PostgreSQL and D1/SQLite).
- `app/vendor-order-queue.tsx`: three optional props only (`initialSelectedId`, `initialDetailTab`, `onBack`) so View Details opens the **existing** detail panel. No existing behaviour changed.
- `app/requirements-portal.tsx`: `orders` section now renders the new screen; new internal section `orderDetail` renders the existing queue/detail with a "Back to Orders" button; shell keeps Orders highlighted.
- `app/globals.css`: `vo-` classes; fixed legacy `td` 9px text for `vo-` and `vd-` tables.
- Header, navigation, account menu, mobile bottom nav: **reused from Screen 01**, unchanged.

## Reused
VendorPortalShell, design tokens, lucide icons, `authenticatedFetch`, `requireVendorPermission("sale.write")` (same permission as the existing queue), `resolveVendorBranchContext`, `workflowStatusLabels`, the existing order detail panel, the existing Sales (POS) section.

## Deliberate differences from the mockup
- **Row checkboxes omitted**: no bulk action exists, so they would imply unsupported behaviour.
- **Date range** is two native date inputs inside one pill (no calendar popover component exists in the app).
- **Chip "Needs Clarification"** added: clarification_required is a distinct prescription state and is not folded into Rejected or Prescription Review.
- **Chip "Approved"/"Rejected"** refer to the **prescription** status; "Packed/Out for Delivery/Delivered" refer to the **delivery** status; each chip is documented with its field. The status dropdown filters the **order** status.
- **Status column** shows the fulfilment (delivery) state; a separate small badge shows the prescription state when one applies. Order status is filterable and exported.
- Offline rows have no prescription-review or delivery state, so any specific chip (or an order status other than Completed) excludes them.
- Prescription "View (n)": n is 1 when a prescription document is linked; the order model has one current prescription per order. Opens the existing detail's Prescription tab (existing authorized document access).
- Offline sale "View Details" and Create Offline Sale open the existing Sales (POS) section; there is no separate offline sale detail route.
