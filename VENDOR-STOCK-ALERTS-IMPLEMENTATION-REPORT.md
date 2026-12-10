# Implementation report
## Created
`app/vendor-stock-alerts.tsx`, `app/api/vendor/stock-alerts/route.ts`, `lib/vendor-stock-alerts.ts`, `lib/vendor-alert-settings.ts`, `lib/expiry-window.ts`, the two migrations, and tests.
## Modified
`lib/vendor-inventory-alerts.ts`, `lib/notification-preferences.ts`, `app/api/vendor/dashboard/route.ts`, `app/requirements-portal.tsx`, `app/vendor-product-master-screen.tsx` (opens pre-searched), `app/globals.css`, staging migration script.
## Open items
- Staging has no scheduled jobs, so alerts there appear only after "Check for new alerts".
- Zero-stock popups are per product, not per branch.
- The dashboard's zero-stock number still counts empty batches, so it can differ from this screen.
