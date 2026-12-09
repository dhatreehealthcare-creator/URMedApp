# Customer Post-Login Route Audit (read-only, 2026-12-10)

## Actual trace

Login (`/customer/login`) -> Supabase `signInWithPassword` -> `GET /api/auth/profile` -> `postLoginPath` -> `window.location.assign("/customer")`.

`/customer` -> `ProtectedRoleRoute role=customer` -> `RequirementsPortal` (legacy portal shell, `app/requirements-portal.tsx`).

- Default landing: **/customer (account portal)**, section "My Account". Not `/` (Home).
- Layout: left account sidebar (My Account, My Purchases, My Addresses, Pill Reminders, Change Password), top bar with Notifications and Login/Sign up or user menu. No storefront header, no search, no cart, no category navigation, no bottom navigation on mobile for the customer.
- Guard: no redirect guard. Unauthorised or failed-profile state renders guest mode on the same route.
- Persistence: Supabase localStorage session survives navigation; storefront header shows the user.

## Why the approved experience is not seen after login

1. The redesigned screens (Home, Search, Details, Alternatives, Cart, Rx Upload, Rx Status, Checkout, Payment, Review, Confirmation) are **storefront routes**. Login never sends the user to them; it sends them to the legacy portal.
2. The only way from the portal to the storefront is the logo / "Medby home" button and the Home link; the portal sidebar has no shopping entry.
3. The portal's own tabs (account, purchases, addresses, reminders, password) were never redesigned. They are the part you are seeing as "not good".

## Account tabs (all on `/customer?section=...`)

| Tab | Section key | Component | State |
|---|---|---|---|
| My Account | account | `CustomerPortal` (guest panel or profile card) | Legacy styling |
| My Purchases | history | `customer-order-history.tsx` | Legacy; links to `/payment` for retry; no link to the new `/order-confirmation/[id]` tracking page |
| My Addresses | addresses | `customer-address-book.tsx` | Legacy list/form (checkout reuses it for selection) |
| Pill Reminders | reminders | reminders component | Legacy |
| Change Password | changePassword | change-password component | Legacy |

Deep links `?section=orders` and `?section=prescriptions` still exist but are no longer in the sidebar; the legacy order form (`live-marketplace.tsx`) is still reachable through them.

## Broken / missing / legacy items

| # | Severity | Item |
|---|---|---|
| R1 | Critical | Post-login destination is the unredesigned portal; the approved storefront is never the first thing a logged-in customer sees. |
| R2 | High | Account tabs do not use the approved Medby design system (headers, cards, typography, icons). |
| R3 | High | My Purchases does not link to Order Confirmation & Tracking (Screen 11). |
| R4 | High | Portal has no storefront header/search/cart and no mobile bottom navigation. |
| R5 | Medium | Legacy order form still reachable via `?section=orders`. |
| R6 | Medium | No dedicated customer routes for tabs (`/customer/orders`, `/customer/addresses` ...); they are query-string states. |
| R7 | Medium | Failed profile call shown as guest page (see authentication audit A3). |
