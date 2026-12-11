# Final cross-module integration — 11 December 2026

Evidence: `tests/pg/cross-module-end-to-end-pg.test.mjs` — the real API handlers on a fresh PostgreSQL database, with one administrator, two pharmacies, two customers and a rider. Result: **17 of 17 passed**. Identity-provider calls are simulated. Screens are not driven by this test.

| Journey | What was checked, in the database and in each portal's API | Result |
|---|---|---|
| 1 Vendor onboarding | sign-up → blocked → licence, pharmacist, bank → administrator verifies → operational | Pass |
| 2 Product and inventory | vendor submits → hidden from customers → administrator approves → purchase adds stock → visible; a switched-off category cannot be used | Pass |
| 3 Customer purchase | sign-up → address → order → pharmacy queue → handover → customer history | Pass |
| 4 Prescription order | refused without prescription; cannot be accepted before review; approval proceeds; rejection cancels the order and stock is unchanged | Pass |
| 5 Home delivery | pack → administrator assigns → rider cannot act before assignment → pickup → transit → delivered; customer, pharmacy and administrator all show it | Pass |
| 6 Stock reporting | administrator medicine-wise = manufacturer-wise = pharmacy stock = stock ledger | Pass |
| 7 Sales reporting | online + counter sales; date-wise = medicine-wise = pharmacy report = source sale lines; a return restocks and lowers both | Pass |
| 8 Expense reporting | administrator expense appears date-wise and head-wise. The document specifies no vendor expense entry | Pass |
| 9 Registration visibility | customer and pharmacy appear in administrator lists; no full bank number shown | Pass |
| 10 Store governance | store appears in the administrator view; the private address never reaches the public catalogue; nothing posts to another store's ledger | Pass |
| Isolation | another pharmacy, another customer and an unassigned rider cannot reach the orders | Pass |

## Delivery agent

Assignment, authorisation, location-stamped progression, customer tracking, reporting, cash record and history work. Two gaps:

- There is **no screen or API that creates a rider**. Riders can only be added directly in the database.
- There is **no "failed delivery" outcome**. A delivery can be completed, or cancelled before pickup. The document does not ask for one.

## Cash on delivery

On PostgreSQL, completing a cash order requires the deliverer to confirm the exact total, and a `cod_collections` record is written (rider cash stays unverified until remitted). On the D1 path used by staging, the confirmation is optional. Payment behaviour was not changed.
