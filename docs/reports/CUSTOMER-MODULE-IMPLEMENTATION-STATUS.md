# Customer module: implementation status (Screens 01-11)

Audit date: 2026-12-10. Build under test: staging version `ffd5efb6-c9d3-4ef9-b2a1-37d5e49b62ba` (commit `c67a298`).
Legend: **Done** = implemented and exercised; **Partial** = implemented, but a part could not be exercised; **Gap** = element in the approved mockup not implemented because the app has no backing capability.

## Screen-by-screen

| # | Screen | Route | Desktop | Mobile | API integration | DB integration | Functional test | Visual parity | Open items |
|---|---|---|---|---|---|---|---|---|---|
| 01 | Home | `/` | Done | Done | `/api/catalog` (featured), `/api/catalog/suggest` | existing | Done (earlier, real data) | Partial: hero illustration is an SVG, not the photo; category tiles use line icons, not 3D art | D-17 |
| 02 | Search & Results | `/search` | Done | Done | `/api/catalog` (new refine mode: filters/sort/facets) | existing, no migration | Done (real staging data, 7 products) | Done (narrow-pane desktop shot) | Popular Brands filter gap; facets cover top-200 matches (D-10) |
| 03 | Medicine Details | `/medicines/[id]` | Done | Done | `/api/catalog/[id]` (+`categoryName`) | existing | Done | Partial: no gallery/ratings/pack variants (no data) | D-09 |
| 04 | Alternatives | `/medicines/[id]/alternatives` | Done | Done | `/api/catalog/[id]` | existing resolver | Partial: real data has 0 alternatives; cards verified with browser-only mock | Partial | Popular Brands filter gap; needs real alternative pairs |
| 05 | Cart | `/cart` | Done | Done | `/api/inventory` (revalidation) | none (client-side cart) | Done | Done | Coupons / Frequently Bought Together gap (D-09); cart is browser-local (D-21) |
| 06 | Prescription Upload | `/prescription-upload` | Done | Done | `/api/documents`, `/api/prescriptions` | existing | Done (real upload, preview, withdraw) | Done | One file per prescription (backend model); no antivirus scan |
| 07 | Prescription Review Status | `/prescription-status[/id]` | Done | Done | `/api/prescriptions`, `/api/orders`, `/api/documents/[id]` | existing | Partial: real "Under Review" verified; approved/rejected/clarification via mock | Done | No SLA estimate, no support button (D-07) |
| 08 | Checkout & Delivery | `/checkout` | Done | Done | `/api/customer/addresses`, cart location data | existing | Done (real address add/edit) | Done | No slots/express/offers (D-09) |
| 09 | Payment | `/payment` | Done | Done | none new (records choice) | none | Partial: Online disabled on staging (keys off); COD selectable | Partial | Only Online + COD exist; no wallet/QR/UPI-ID |
| 10 | Review & Place Order | `/review` | Done | Done | `/api/orders`, Razorpay order/verify | existing; consent in audit event | Partial: gates and server refusal verified; **no order could be created** | Partial | D-02, D-03, D-04 |
| 11 | Order Confirmation & Tracking | `/order-confirmation/[id]` | Done | Done | `/api/customer/orders/[id]`, invoice, prescriptions | existing | Partial: real not-found verified; all statuses via mock | Partial | D-07, D-08 |

## Inventory of placeholders, dummy data, hardcoding and broken items
- **Placeholders:** Home hero uses an SVG illustration where the mockup has a photo; items without `imageUrl` show a pill icon (staging catalogue has no images).
- **Dummy data:** none shipped. Test data used only inside the audit (browser-only fetch overrides, clearly labelled in the reports).
- **Hardcoded values:** GST place-of-supply default `"36"` (editable) inherited from the legacy checkout (D-16); delivery fees come from one shared function (`lib/delivery-fees.ts`) that the order API also uses; no hardcoded city/PIN/prices in customer screens (grep clean).
- **Non-functional buttons:** none left. Mockup buttons without a capability were omitted rather than faked (Contact Support, Apply coupon, Express delivery, Edit address after placement).
- **Broken navigation:** none. All 10 internal links found in server-rendered customer pages resolve; header "Medicines" and "Offers" now go to real pages (fixed in this audit).
- **Missing screens:** none of the 11. Screens reachable in one flow: Home > Search > Details > Alternatives > Cart > (Prescription Upload > Status) > Checkout > Payment > Review > Confirmation.

## Not exercised end to end (see CUSTOMER-END-TO-END-TEST-REPORT.md)
Placing a real order, payment capture, webhook processing, invoice PDF, pharmacist/rider status changes, local PostgreSQL tests. Reasons: staging pharmacy has no GSTIN (server refuses orders), Razorpay keys off, **staging D1 free-tier daily read limit exhausted on 2026-12-10**, no pharmacist/rider logins, no local PostgreSQL (`ECONNREFUSED 127.0.0.1:55432`).
