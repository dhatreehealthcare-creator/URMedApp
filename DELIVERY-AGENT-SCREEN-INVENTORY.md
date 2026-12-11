# Delivery Agent screen and component inventory

There is **one route**, `/delivery`. Everything is a section of that single page.

## Rider screens

| # | Screen / section | Component | Calls | Business purpose | Class |
|---|---|---|---|---|---|
| 1 | Sign-in | `app/protected-role-route.tsx` + `app/auth-panel.tsx` | identity provider, `/api/auth/profile` | only active delivery accounts get in | Working; retain |
| 2 | Account card with Sign out | `app/auth-panel.tsx` (signed-in state) | — | identity and sign-out | Working; redesign |
| 3 | Availability and live GPS | `DeliveryOperationsCenter` in `app/operations-centers.tsx` | `POST /api/delivery` | tell dispatch the rider can take work | Working; redesign |
| 4 | My assigned deliveries (also the history) | same | `GET /api/delivery`, `POST /api/orders/[id]/tracking`, `/api/documents` | do the delivery | Partially working; redesign and split |
| 5 | Cash custody summary | `app/delivery-cod-center.tsx` | `GET /api/delivery/cod-custody` | how much cash the rider holds | Partially working |
| 6 | Hand in cash | same | `POST /api/documents`, `POST /api/delivery/cod-remittances` | return cash to the company | Partially working (never verified) |
| 7 | My hand-ins | same | from screen 5 | record of hand-ins | Working |
| 8 | Shortage notices | same | from screen 5 | cash differences | Unreachable today |

There is no order details screen, no separate history screen, no profile screen and no navigation.

## Screens in other modules that belong to the same workflow

| Screen | Component | Role in delivery |
|---|---|---|
| Customer checkout | `app/checkout-delivery-client.tsx` | chooses pickup, pharmacy delivery or Medby delivery |
| Customer purchase details | `app/customer-order-history.tsx` | status timeline, proof download |
| Vendor order details | `app/vendor-order-detail-screen.tsx` | packs, marks ready, sees rider, delivers own-delivery orders |
| Admin → Home Delivery → Assign riders | `AdminOperationsCenter mode="delivery"` in `app/operations-centers.tsx` | assigns a ready order to an available rider |
| Admin → Home Delivery → Delivery Report | `app/admin-home-delivery.tsx` | reporting |
| Admin → COD custody | `app/admin-cod-custody-center.tsx` | verifies hand-ins, resolves shortages |

## Component dependencies

```
app/delivery/page.tsx
└─ app/protected-role-route.tsx
   ├─ app/auth-panel.tsx ─ app/marketplace-client.ts, lib/role-access.ts
   └─ DeliveryOperationsCenter            app/operations-centers.tsx
      ├─ lib/operations-controls.ts       nextRiderAction()
      └─ app/delivery-cod-center.tsx
Styles: app/globals.css (portal-*, history-cards, live-gps-status, delivery-route-main)
```

## Current look

- One long column of cards; about 3,100 px tall on a 390 px phone with three jobs.
- On phones every card heading has a large blank gap: `.portal-panel-heading > div:first-child { flex: 1 1 260px }` becomes 260 px of **height** when the heading turns into a column at 640 px and below.
- Very small text; 12 controls under 40 px tall; the cash table scrolls sideways at 390 and 360 px.
- Accounting and internal codes shown to riders: "GL 1120", "GL 1012", "COD-OD-09", "Finance Admin".
- Does not use the Medby layout of the redesigned portals (no header, logo or navigation inside the workspace).

## Duplicate and unnecessary (assessment only; nothing deleted)

| Item | Finding | Recommendation |
|---|---|---|
| `nextRiderAction` (`lib/operations-controls.ts`) | repeats the transition rules in `lib/order-workflow.ts` (`nextDeliveryStatuses`) | use the one set of rules during the redesign |
| "Selected total" and "Claimed amount" fields | two read-only boxes with the same value | show once |
| Fields returned by `GET /api/delivery` but unused | `customerPhone`, `latitude`, `longitude`, `pickupLatitude`, `pickupLongitude`, `paymentStatus`, `assignmentStatus`, `assignedAt`, `pickedUpAt`, `deliveredAt` | the redesign should use them, or the API should stop sending them |
| Rider screen inside `app/operations-centers.tsx` | one very large file shared by customer, vendor, admin and rider screens | move the rider screen into its own files when redesigned |

No unused rider API or rider component was found.
