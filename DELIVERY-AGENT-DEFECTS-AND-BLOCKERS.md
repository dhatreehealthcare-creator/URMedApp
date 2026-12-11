# Delivery Agent defects and blockers

11 December 2026. **DA-01 was fixed after the audit, with the owner's approval.** Everything else is unchanged.

## Security

| ID | Severity | Finding | Evidence | Fix | Needs a decision? |
|---|---|---|---|---|---|
| DA-01 | ~~High~~ **Fixed** | Was: after an assigned order is cancelled, the rider keeps seeing the customer's name, phone, address and coordinates, indefinitely | scenario run; `app/api/delivery/route.ts` hides only when delivered; assignment never closed (`tracking/route.ts` ~528 and ~1377) | Done: details are withheld for cancelled orders (`app/api/delivery/route.ts`) and cancelling closes the assignment (`tracking/route.ts`, both databases). Tests: `tests/pg/cross-module-end-to-end-pg.test.mjs`, D1 integration suite. No schema change. A cancelled order now shows no rider in the pharmacy and admin views | Done |
| DA-02 | Medium | The customer receives the rider's name and exact GPS position for every step | `GET /api/orders/[id]/tracking` | send only what the customer should see | Yes: should customers see rider location? |

## Stuck states (broken)

| ID | Severity | Finding | Fix | Needs a decision? |
|---|---|---|---|---|
| DA-03 | **High** | No failed delivery. After pickup the order can only be "delivered"; if the customer is absent or refuses, it stays in transit permanently and cannot be cancelled by anyone | a failure/return outcome | **Yes**: what happens to the stock, the money and the order? |
| DA-04 | **High** | Cash handed in can never be verified while the ledger is off (`gl_enabled=0`); it stays "pending" and shortages cannot be recorded | a way to confirm hand-ins without the ledger, or switch accounting on | **Yes** (accounting). Not to be changed in the redesign |
| DA-05 | **High** | Riders cannot be created or managed in the application | a rider screen for administrators | **Yes** (new work) |
| DA-06 | **High** | A job cannot be reassigned or released; if the rider cannot do it, the only way out is to cancel the customer's order | unassign / reassign | **Yes** |

## Incomplete

| ID | Severity | Finding | Fix | Decision? |
|---|---|---|---|---|
| DA-07 | Medium | Customer phone is sent to the screen but not shown; the rider cannot call | show a call button | No |
| DA-08 | Medium | No directions to pharmacy or customer although coordinates are sent | open-in-maps links | No |
| DA-09 | Medium | Rider is not notified of a new job; the list does not refresh | refresh automatically; notification | Notification channel: yes |
| DA-10 | Medium | If the pharmacy has no published pickup point the rider sees "Published pickup point unavailable", not even the pharmacy's name | always show the pharmacy name | No |
| DA-11 | Low | Rider can go offline while holding a job | warn or block | Yes |
| DA-12 | Low | No order details view; history mixed with active jobs; payment status not shown | part of the redesign | Whether riders see medicine names: yes (privacy) |
| DA-13 | Medium | If the cash API fails, the whole cash section silently disappears | show the error and a retry | No |

## Interface

| ID | Severity | Finding | Decision? |
|---|---|---|---|
| DA-14 | Medium | Large blank gaps in every card on phones (CSS flex-basis becomes height) | No |
| DA-15 | Medium | Tiny text, controls under 40 px, sideways-scrolling table, accounting codes shown to riders | No |
| DA-16 | Low | Two identical amount fields in the hand-in form | No |

## Maintainability

| ID | Finding |
|---|---|
| DA-17 | Transition rules duplicated (`nextRiderAction` and `nextDeliveryStatuses`) |
| DA-18 | Rider screen lives in the shared `app/operations-centers.tsx` |

## Already recorded elsewhere

- Cash confirmation is required on PostgreSQL but optional on D1, which staging uses (`docs/audit/FINAL-SECURITY-AND-AUTHORIZATION.md` S-1, original finding SA-002). COD rules are not to be changed here.
- No email service on staging, so customer status emails are queued but not sent.

## Database changes

**None required** for the redesign or for DA-01, DA-07 to DA-18.

If approved later: DA-03 would need new delivery and assignment status values, and a review of the database triggers and reports that list the allowed values. DA-06 needs a change of rules (the existing `delivery_assignment_guard` trigger only accepts orders at "ready for pickup") but probably no new table. DA-05 uses the existing `account_profiles` and `delivery_agents` tables.

## After the My Deliveries redesign (11 December 2026)

- Fixed on this screen: DA-10 (pharmacy name always shown), DA-14, DA-15 (this screen only; the Cash tab is unchanged), DA-18.
- **DA-19, fixed** (was Medium): `GET /api/orders` still returns the customer's name, delivery address and items to a rider **after delivery** (cancelled orders are now refused). The rider screen does not use it. Fix needs approval.
- DA-13 is now more visible: if the cash API fails, the Cash tab is blank. The delivery list is not affected.
- **DA-20, fixed** (was Low): `GET /api/orders/[id]/tracking` gives the rider the customer's name on the "order placed" event. Found while validating Delivery Details; see `DELIVERY-AGENT-TEST-REPORT.md`.
