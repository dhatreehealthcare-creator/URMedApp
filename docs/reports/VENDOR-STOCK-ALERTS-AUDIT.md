# Screen 11 – Audit (2026-12-10)
| Area | Found | Used / changed |
|---|---|---|
| Alert generator `generateVendorInventoryAlerts` | PostgreSQL + D1, advisory lock, dedupe | Reused; 3-month rule, per-pharmacy run, preferences, auto-close of ended stock alerts |
| Notification service and `/api/vendor/notifications` | list, read, acknowledge, snooze, resolve, version checks, audit | Reused unchanged |
| Scheduled worker | daily `30 0 * * *` | Unchanged. **Staging has no scheduled jobs.** |
| Preferences | `notification_preferences`, four categories only | Two categories added |
| Stock Alerts page `app/vendor-alerts.tsx` | three counts, no lists | Replaced by `app/vendor-stock-alerts.tsx` (old file kept, unused) |
| Near-expiry window | generator and dashboard 90 days; Inventory screen 3 months | Generator and dashboard now 3 months |
| SKU | no SKU field exists | The product code is shown |
