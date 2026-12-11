# Vendor Screen 08 – Manufacturers: Implementation Report (2026-12-10)

## Existing findings
`manufacturers` (id, name, normalized_name unique), `manufacturer_canonical_state` (active / merged / inactive, version, dates), `manufacturer_aliases`, `manufacturer_change_requests`. The master is **shared by all pharmacies**: vendors submit new / rename / merge requests (`/api/vendor/manufacturers`) and an administrator approves them. Products reference `products.manufacturer_id`.
Field mapping: Business Name -> manufacturers.name.

## Built
- `app/vendor-manufacturers-screen.tsx`: heading, Add Manufacturer, search, table (#, Business Name, Status, View | Edit), mobile cards, pagination, Add/Edit drawer (Business Name only), View drawer, "Waiting for approval" list with Withdraw, "Merge duplicates" (previous screen).
- `app/api/vendor/manufacturers/list/route.ts` + `lib/vendor-manufacturers-list.ts`: read-only paginated list of active manufacturers.
- `app/requirements-portal.tsx` renders the new screen. Admin governance unchanged.

## Differences from the mockup
- Save/Edit send a request for administrator approval; the list changes after approval.
- No second navigation row (removed at your request).
- Extra: approval list, Merge duplicates button, "Products linked" in View.
