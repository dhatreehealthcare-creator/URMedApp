# Delivery Agent redesign plan (proposal)

Redesign the existing module; no new module. Same theme as the other portals (green `#087F5B`, navy `#102A43`, mint `#E8F5EF`, background `#F6F9F8`). **Design for a phone first** (390 px), then widen.

## Before any redesign (small fix, no mockup needed)

1. DA-01: stop showing customer details for cancelled orders, and close the assignment. **Done.**

## Page by page

Proposed navigation: a bottom bar with **Deliveries · History · Cash · Account**.

| Order | Page | Contains (existing functions only) | Also fixes | Data already available? |
|---|---|---|---|---|
| 1 | **My Deliveries** (home) | availability switch, live-location switch, active jobs as cards: order, pharmacy, area, amount, cash or paid, current step | DA-10, DA-14, DA-15 | Yes |
| 2 | **Delivery Details** | pickup and drop addresses with **Call** and **Directions**; payment; one large button for the next step; cash confirmation; proof photo; status history | DA-07, DA-08, DA-12, DA-17 | Yes (history from the tracking API) |
| 3 | **History** | completed jobs with date and amount; customer details hidden as now | DA-12 | Yes |
| 4 | **Cash** | cash in hand, hand in, past hand-ins, shortages, in plain words | DA-13, DA-15, DA-16 | Yes. "Waiting for verification" must be shown honestly until DA-04 is decided |
| 5 | **Account and sign-in** | sign-in, name, vehicle, sign out | DA-15 | Yes |

Do the mockups in this order; **My Deliveries** first.

## What the mockups should not include unless approved

Earnings or pay, ratings, route optimisation, chat, order accept/decline, "delivery failed" or return buttons, one-time codes at the door, signatures. None exists today and none is in `urmed.docx`.

## Decisions needed (they affect what pages 1, 2 and 4 show)

1. **Failed delivery**: what should happen when the customer is absent or refuses? (DA-03)
2. **Reassigning**: may the administrator move a job to another rider? (DA-06)
3. **Adding riders**: do you want an admin screen for it? (DA-05)
4. **Cash verification** while accounting is off. (DA-04)
5. May customers see the rider's name and live position? (DA-02)
6. Should riders see the medicine names in an order? (DA-12)

## Admin side

"Assign riders" still has the old look. It is part of the admin module and can be redesigned after the rider pages, once decisions 2 and 3 are made.

## Build approach

- New rider files (not inside `app/operations-centers.tsx`), reusing the existing APIs.
- One source for allowed next steps (`lib/order-workflow.ts`).
- No schema, COD, payment or accounting changes.
- Tests to add with the first page: cancelled assignment hides customer details; phone-width layout.

## Page 1, My Deliveries — implemented 11 December 2026, awaiting review

**Files:** `app/delivery-workspace.tsx` and `.module.css` (new; the rider screen moved out of `app/operations-centers.tsx`), `app/protected-role-route.tsx` (account card shows on the Account tab), `app/globals.css` (three rules for that), `app/api/delivery/route.ts`, `app/api/orders/route.ts`, `app/api/orders/[id]/tracking/route.ts`, `lib/document-access.ts` (cancelled orders).

**APIs and tables used:** `GET`/`POST /api/delivery` (`delivery_agents`, `delivery_assignments`, `orders`, `vendors`, `vendor_public_locations`), `POST /api/orders/[id]/tracking`, `/api/documents`; the Cash tab still uses `/api/delivery/cod-custody`. No schema change.

List query: assignments of the signed-in rider where `assignment.status <> 'cancelled'`, `orders.order_status <> 'cancelled'` and `orders.delivery_status <> 'cancelled'`, newest 100. Active = delivery status not `delivered`; Completed = `delivered`.

**Cancelled-order privacy:** the order is refused by the delivery list, the shared order list, the status history and the delivery photo, on PostgreSQL and D1. Evidence: `tests/pg/cross-module-end-to-end-pg.test.mjs`, `tests/integration/phase0-api.integration.test.mjs`, `tests/delivery-my-deliveries.test.mjs`.

**Differences from the mockup:** no notification bell, "Issues" card, "Upcoming" tab, photo, phone/WhatsApp, failed or reassign actions (no data or workflow behind them). Tapping a card opens the existing actions in place until Delivery Details is designed. History opens the Completed list. The filter works on the loaded list; the API has no filter parameters. Font stays Plus Jakarta Sans, as elsewhere in the app.

**Results:** unit 602 passed, 1 skipped; PostgreSQL 307 passed; D1 integration, type check and build passed; lint 0 errors, 31 existing warnings. Browser at 360, 390, 430, 768, 1024, 1280, 1440 px: no overflow, no control under 40 px, no text under 12 px.

**Staging:** commit `67ea104`, version `ec7a0f3b-6b1e-4156-850a-c5067b9387fe`, approved and deployed 11 December 2026. `/delivery` loads without errors at 1440 and 390 px; rider APIs refuse signed-out requests (401). The signed-in rider screen has **not** been checked on staging (needs a rider sign-in; staging has no assigned deliveries).

## Page 2, Delivery Details — implemented 11 December 2026, awaiting review

**Files:** `app/delivery-details.tsx` and `.module.css` (new; replaces the expanding card), `app/delivery-workspace.tsx` and `.module.css` (a card opens Details; repeat taps blocked), `app/api/delivery/route.ts` (single-delivery response). Tests: `tests/delivery-details.test.mjs`, `tests/pg/delivery-details-pg.test.mjs`, additions to the D1 integration suite.

**Wiring:** `GET /api/delivery?orderId=` applies the same ownership and cancellation filter as the list, then adds the pharmacy phone (`vendor_branches.phone`, else `vendors.phone`), item names and quantities (`order_items`) and step times (`delivery_events`, status and time only). Another rider's, an unassigned, cancelled or unknown order answers 404. After delivery the customer's name, phone, address, map point and items are not returned. Status changes still go to `POST /api/orders/[id]/tracking`; photos to `POST /api/documents`. No schema change.

**Differences from the mockup:** no Notes (the database has no delivery-instructions field), no WhatsApp (not supported), no status sheet or "Failed" (only one next step exists, shown as the main button).

**Results:** type check, production build and D1 integration passed; lint 0 errors, 31 existing warnings; the Delivery Details PostgreSQL test 11 of 11. Browser at 360, 390, 430, 768, 1024, 1440 px: no overflow, no control under 40 px, no text under 12 px; call and directions links, items, photo upload, cash confirmation, repeat taps, loading, error, retry and cancelled-while-open worked.

**Full run, after Docker was restarted:** unit 608 passed, 1 skipped; PostgreSQL all 40 files passed. One email-queue test (`transactional-email-outbox-pg`, not touched by this work) failed once in the full run and passed twice on its own.

**Staging (Delivery Details):** commit `c967b9a`, version `1bc8e12e-39ae-4cbf-9e9b-751ddcb1f8cf`, approved and deployed 11 December 2026. `/delivery` loads without errors at 1440 and 390 px; the delivery and detail APIs refuse signed-out requests (401). The signed-in screens have **not** been checked on staging.
