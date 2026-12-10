# Vendor Order Details – Test Results (2026-12-10)
## Executed
- tsc clean; ESLint 0 errors on changed files; full unit suite 448/459 (same 10 pre-existing stale failures); `medby-group5-prescription-management` 5/5.
- Real local PostgreSQL order (DEMO-ORD-0111, vendor 22) through a temporary no-auth route running the unchanged detail handler: customer, items (batch, Rx flag, price), amounts, payment/delivery status all rendered correctly. Items now include `composition` and `prescriptionRequired`.
- UI flow with a **mocked** prescription layer (not real data): documents load through the authenticated-fetch path and render an image with zoom controls, Start Review -> under_review with assigned pharmacist and timestamp, notes under 5 characters disable clarification/rejection, character counter, confirmation dialog (cancel closes, confirm submits), approval -> final state with no further actions, Activity tab lists upload and approval with actor and notes.
- Mobile 375 px: no horizontal overflow, bottom nav with Orders active.
## Not executed
Real prescription data (local DB has no prescription orders, no R2 document), PDF preview, real review API calls (409 conflict, 403 unverified/expired pharmacist, branch isolation), document cross-access denial, concurrent decisions, rejection side effects (stock release), fulfilment hold, vendor isolation of the detail endpoint via a live vendor login, D1 branch of the item query, 360/430/768/1280/1440 widths. No automated UI tests were added for this screen.
