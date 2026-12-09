# Vendor Screen 01 – Dashboard: Implementation Report (2026-12-10)

Status: **implemented, not yet verified against real vendor data** (see Test Results and Blockers).

## What was built
- `app/vendor-portal-shell.tsx` (new): global vendor header and navigation using the exact `BrandLogo` (`/medby-primary.svg`).
  - Header: logo, store name and address from the authenticated vendor record, search field, notification bell with real unread count, account dropdown.
  - Primary navigation: Vendor Portal, Dashboard, Orders, Prescriptions (pending badge from real data), Sales, Inventory (dropdown), Reports.
  - Inventory dropdown: Stock Entry, Product Master, Purchase Orders, Suppliers (Stockist), Manufacturers, Branches & Stock Ledger, Stock Alerts.
  - Account dropdown: My Profile, Pharmacy Details, Bank Details, Change Password, Log out. **Help & Support omitted: the application has no support feature to link to.**
  - Mobile (<= 860 px): hamburger, logo, bell, avatar, store line, bottom navigation (Home, Orders, Prescriptions, Inventory, More) and a More sheet exposing every other vendor module and account page.
- `app/vendor-dashboard.tsx` (rewritten): welcome heading with real pharmacy name, date range selector (7/14/30 days), four KPI cards, Quick Actions, Sales Trend bar chart, Inventory Overview donut, Recent Orders, Expiry Alerts. Each section loads, errors and empties independently.
- `app/requirements-portal.tsx`: vendor role now renders inside the new shell; every existing vendor section content component is unchanged and still reachable. Customer and admin shells untouched.
- `app/api/vendor/dashboard/route.ts`: additive fields (see API report).
- `app/globals.css`: `vs-` (shell) and `vd-` (dashboard) classes using the shared tokens.

## Reused
BrandLogo, design tokens, Plus Jakarta Sans, lucide icon family, recharts, `authenticatedFetch`, `/api/vendor/dashboard`, `/api/vendor/notifications`, all existing section components.

## Not reused / old styling retired for this screen
`vendor-dashboard.module.css` is no longer imported by the dashboard (file left in place, unused). The old dark vendor sidebar is no longer rendered for the vendor role.

## Not done (by design or missing capability)
- Global search is a visible field that shows an honest "not connected yet" note on submit. No cross-entity vendor search API exists.
- Orders KPI/nav badge: no reliable "pending orders" count exists, so none is shown.
- Row clicks open the Orders section, not a per-order detail page, because the Orders module is a queue view without a standalone detail route.
- Store selector: not shown (single store per vendor account; branches exist but are managed in Branches & Stock Ledger).
- Online/offline status and "verified" badge on mobile: not shown (no supported source).
- Vendor role label "Store Owner" is static; the profile has no staff-role field exposed to this component.
