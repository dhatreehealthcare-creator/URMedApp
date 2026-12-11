# Customer UI Parity Gap Report (read-only, 2026-12-10)

Evidence: screenshots taken in the browser pane on staging today.

| Area | Approved Medby design | Actual running app | Gap | Severity |
|---|---|---|---|---|
| `/customer/login` | Branded, Medby logo, mint theme, clear heading, link to register and forgot password | White card, green generic icon tile, no logo, "CUSTOMER ACCOUNT ACCESS" label, technical sentence, oversized heading, sparse | Total mismatch | High |
| `/customer/forgot-password` | Same family as login | Same legacy card, "role-scoped recovery link" copy, outline buttons | Total mismatch | High |
| `/customer/verification-pending` | Same family | Same legacy card | Total mismatch | High |
| Register | Branded, simple | Exists only inside `/customer` panel (acceptable look, wrong container) | Partial | Medium |
| Post-login landing | Storefront Home | Account portal with five-item sidebar | Wrong destination, no storefront header/search/cart | Critical |
| My Account | Profile card, saved addresses, quick links | Legacy panel; guest panel when profile call fails | Not redesigned | High |
| My Purchases | Order cards with status chips, track/reorder buttons | Legacy table/list; no link to tracking | Not redesigned | High |
| My Addresses | Cards with default badge, add/edit sheet | Legacy list and form | Not redesigned | High |
| Pill Reminders | Card list with schedule | Legacy | Not redesigned | Medium |
| Change Password | Branded form with rules | Legacy | Not redesigned | Medium |
| Mobile | Bottom navigation, 44 px targets | Portal sidebar only; no bottom tabs | Missing | High |
| Typography | Plus Jakarta Sans global | Applied globally; auth headings oversized (h1 ~60 px) | Scale mismatch on auth pages | Low |
| Colours/buttons/cards | Mint & Emerald tokens | Storefront screens conform; auth cards use older tokens (`vendor-milestone-*`, `portal-*` classes) | Old class families | Medium |
| Logo | `/medby-primary.svg` | Present on storefront and portal sidebar; **absent on all five standalone auth pages** | Missing | High |

## What blocks full parity

1. The auth pages and portal share CSS and components with the vendor workspace (`vendor-milestone-*`, `portal-*`), so they cannot be restyled without a customer-specific layer.
2. The post-login route points to the portal instead of the storefront.
3. The account area has no shared customer shell (header, search, cart, bottom nav) like the storefront screens.

## Not claimed

Parity for Checkout, Payment, Review and Confirmation was **not re-verified today** (data APIs down); earlier-session parity checks stand.
