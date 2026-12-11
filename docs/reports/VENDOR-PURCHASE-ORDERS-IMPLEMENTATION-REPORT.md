# Vendor Screen 06 – Purchase Orders: Implementation Report (2026-12-10)

## Existing implementation (audit)
Tables `purchase_orders` (draft, approved, partially_received, received, cancelled; legacy posted/posting), `purchase_order_items` (ordered and received quantities, free quantities), receipts with idempotency, `suppliers`, `vendor_branches`, `pharmacy_inventory`, stock ledger. Services: `POST /api/purchases` (create draft, validations, duplicate supplier invoice 409), `POST /api/purchases/{id}` (submit/approve/reject/cancel/receive), `POST /api/documents` (private upload), `POST /api/purchases/ocr`. UI: `VendorPurchaseUpload` (capture, preview, extraction, review, post), `PurchaseLifecycleCenter` (view, approve, receive, cancel), `ProcurementCenter` (manual entry, accounts).

## Built
- `app/vendor-purchases-screen.tsx`: listing with tabs All / Draft / Partially Received / Received, search, date range, status filter, pagination, table and mobile cards.
- `app/api/vendor/purchases/list/route.ts` + `lib/vendor-purchases-list.ts`: read-only paginated listing.
- **New Purchase Order**, **View** and **Manual entry & accounts** reuse the existing components, so no purchase or stock logic is duplicated.
- `purchase-lifecycle-center.tsx`: one optional prop `initialSelectedId`.

## Not matching the mockup
The New Purchase Order and detail pages are the existing components with updated text sizes and cards, **not** a rebuild of the mockup layout. The list has an extra "Manual entry & accounts" button. Approved status exists in the system and appears in the status filter and badges.
