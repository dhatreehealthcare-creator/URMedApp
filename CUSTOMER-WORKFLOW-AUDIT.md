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
