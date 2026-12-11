# Delivery Agent integration report

Workflow: **Customer order → Vendor prepares → Admin assigns → Rider delivers → Customer, Vendor, Admin see the result.**

Note: the **administrator** assigns riders. The pharmacy only marks the order ready; it cannot assign.

## Scenario results (real API handlers, scratch PostgreSQL database)

| Scenario | Result |
|---|---|
| Admin assigns a ready order | accepted |
| Rider is told about it | **no**: 0 in-app and 0 email notifications for the rider |
| Another rider looks or tries to act | sees nothing; action refused (403) |
| Admin moves the job to another rider | **refused** (409 "Only ready-for-pickup Medby orders can be assigned") |
| Rider declines | **not possible** (409) |
| Rider goes offline while holding the job | allowed (200) |
| Pharmacy cancels the assigned order | accepted; assignment row **stays "assigned"** |
| Rider reloads after that cancellation | **still sees customer name, phone, address and coordinates** |
| COD delivery without confirming cash | refused (400) |
| COD delivery with the wrong amount | refused (409) |
| Record "customer not home" | **not possible** (400) |
| COD delivery with exact cash | accepted; cash record created |
| Rider reloads after delivery | customer name, phone and address blank |
| Customer reads tracking | receives each event with the **rider's name and GPS position** |
| Customer order details | no rider name or phone |
| Pharmacy order details | shows the rider's name |
| Rider hands in the cash | accepted, status "submitted" |
| Admin verifies the hand-in | **refused** (409 "Platform General Ledger is disabled") |
| Rider cash summary after that | stays "pending verification" |
| Suspended rider | refused (403) |
| Audit history | assignment, every status change, cancellation and availability recorded |

## By module

| Check | Status |
|---|---|
| Order assignment | Working; no reassignment |
| Rider access to assigned orders only | Working |
| Order and customer details to rider | Partially working (no phone, items or map) |
| Pickup and delivery updates | Working |
| Customer tracking updates | Working |
| Vendor visibility | Working |
| Admin report visibility | Working (`tests/pg/admin-home-delivery-pg.test.mjs`) |
| Payment and COD consistency | Consistent for delivery; hand-in verification blocked; D1 does not require cash confirmation |
| Failed delivery | Missing |
| Audit history | Working |

## Existing test evidence

| Test | Covers |
|---|---|
| `tests/pg/cross-module-end-to-end-pg.test.mjs` (journey 5) | assign → pickup → transit → delivered; all three portals agree |
| `tests/pg/cod-settlement-bank-refill-pg.test.mjs` | cash custody and settlement (with the ledger switched on in the test) |
| `tests/pg/documents-pg.test.mjs` | proof upload and access |
| `tests/pg/authorization-sweep-pg.test.mjs` | rider APIs refuse every other role |
| `tests/pg/admin-home-delivery-pg.test.mjs` | report, privacy |
| `tests/protected-role-routes.test.mjs`, `location-privacy`, `operations-controls`, `stage2c2d-cod-custody` | route protection, location privacy, cash rules |

No existing test covers cancellation of an assigned order, which is why DA-01 was not caught.
