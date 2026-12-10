# Deployment report (2026-12-10)
- Commit `db8271b` pushed to `origin/main`; remote head confirmed.
- Staging database: `0094_inventory_alert_preferences.sql` was the only pending change; applied and confirmed.
- Deployed to staging.medby.in, Worker version `224c0774-dae4-462e-8363-c30a1ffe72c3`. Production not touched.

## Verified
- `/` and `/vendor` return 200; the new API returns 401 without sign-in.
- From the staging database, the screen should show: 1 near-expiry batch, 0 expired, 1 zero-stock product.

## Pending (needs a signed-in test vendor)
Page, tabs, branch filter, settings, popups, "Check for new alerts", mobile layout, browser console.
Note: staging has no scheduled jobs, so alerts appear there only after "Check for new alerts".
