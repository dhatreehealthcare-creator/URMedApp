# Screen 10 – Deployment report (2026-12-10)
- Commit `20eebab` (`feat(vendor): implement sales reports dashboard`), pushed to `origin/main`; remote head confirmed.
- Deployed to staging.medby.in with the project's staging script. Worker version `7635171e-d442-456f-b209-5f8de16f6d58`.
- Production not touched. No remote migration.

## Verified on staging (signed-in test vendor)
- Overview: total ₹18.00, 1 order, 2 items – matches the one counter sale in the database.
- Offline report: that sale; its receipt opens.
- Online report: 5 orders listed, 0 completed (demo orders are not completed or invoiced); order details open.
- Branch filter; CSV and PDF export responses.
- 390 px: no horizontal overflow on all three tabs.

## Not verified
- Server logs were not inspected.
- Category chart with several categories, and percentage comparisons: staging has too little sales data. Both are covered by tests.
