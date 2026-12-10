# Deployment report (2026-12-10)
- Commit `db8271b` pushed to `origin/main`; remote head confirmed.
- Staging database: `0094_inventory_alert_preferences.sql` was the only pending change; applied and confirmed.
- Deployed to staging.medby.in, Worker version `224c0774-dae4-462e-8363-c30a1ffe72c3`. Production not touched.

## Verified
- `/` and `/vendor` return 200; the new API returns 401 without sign-in.
- From the staging database, the screen should show: 1 near-expiry batch, 0 expired, 1 zero-stock product.

## Verified signed in (test vendor, 2026-12-10)
- Counts match the database: 1 near-expiry batch, 0 expired, 1 zero-stock product (60 affected units).
- "Check for new alerts" created 2 alerts; a second run created none.
- Near Expiry popup, Dismiss (stays dismissed after reload), then Zero Stock popup; Review Products opens the Zero Stock tab.
- Zero-stock switch off persisted after reload and hid its popup; turned back on.
- Batch details, branch filter, Expired view (empty), View Product (opens Product Master searched for the medicine).
- 390 px: no horizontal overflow on both tabs.
- Server logs: no exceptions; three requests canceled by the browser on tab changes. Browser console: one 400 from a page load before sign-in completed.
- A browser tab opened before the deployment showed the old page until reloaded.

Note: staging has no scheduled jobs, so alerts appear there only after "Check for new alerts".
