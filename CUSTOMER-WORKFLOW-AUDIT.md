# Customer workflow audit

## Journey verified on PostgreSQL

Sign-up → phone verification (ordering locked until then) → duplicate phone refused → address with map point → search → details → availability → order (stock reserved once, even if submitted twice) → prescription medicine refused without a prescription → upload → pharmacy cannot accept → pharmacist approves → pharmacy completes the order → purchase history and tracking → cancel returns stock → a second customer sees nothing → pill reminder created, consented, delivered once, deleted.

All 12 steps pass. Email verification itself is simulated at the identity provider.

## Order states

received → accepted → packed → ready for pickup / out for delivery → delivered; cancelled by the customer only before the pharmacy accepts. A prescription order stays in review until a verified pharmacist approves it (`lib/order-workflow.ts`).

## Defects found and fixed

| # | Defect | Effect on the customer | Fix |
|---|---|---|---|
| 1 | Header "Orders", "My Orders" and "Pill Reminders" links ignored their section | always landed on My Account | the address bar now selects the section |
| 2 | "Forgot Password" on the main sign-in sent the reset link to the sign-in page | password could not be reset from there | link opens the reset page |
| 3 | `/customer/login` with an unverified email sent no link | contrary to the requirement | link is sent |
| 4 | Pill reminder form threw an error after saving | form not cleared | fixed |
| 5 | Reminders need consent **and** a notification switch, both off by default, with no notice | reminders never arrived | notice with "Turn on notifications" |
| 6 | "Replace with clearer copy" ignored which prescription to replace | a second prescription was created | the upload page selects it |
| 7 | An old all-in-one shop was still reachable beside the new cart and checkout | two different ways to buy | removed |

## Security checks

Another customer gets 404 for orders and prescription files, cannot cancel an order, cannot use another's address, and signed-out requests get 401. Pharmacy cost prices are not in public responses. No consent or prescription rule was loosened.

## Staging verification (11 December 2026)

Commit `f60119a`, version `810252a6-5bc8-4d23-9f70-b3b90ef14607`, https://staging.medby.in.

| Check (signed out) | Result |
|---|---|
| 14 pages at 6 widths | no layout problem or script error |
| Search "paracetamol", medicine details | results shown; no cost price exposed |
| Add to cart → cart → checkout | item in cart; checkout asks to sign in |
| My Purchases, Pill Reminders, My Addresses, Change Password links | each opens its section |
| Old `?section=orders` / `prescriptions` links | redirect to cart / prescription status |
| 7 private APIs without sign-in | all 401 |
| Server log, 358 requests | 0 exceptions |

Not checked on staging: anything that needs a customer sign-in (placing an order, uploading a prescription, reminders). Covered by the PostgreSQL journey test.
