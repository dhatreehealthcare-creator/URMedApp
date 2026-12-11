# Medby Customer UI — Current State Audit

Scope: customer-facing surface only (vendor/admin/delivery excluded per the redesign brief).

## Stack

- **Framework**: Next.js 16.5.0 (App Router) running through `vinext` 0.0.50 on Cloudflare Workers (Vite 8 + `@cloudflare/vite-plugin`). React 19.2.9.
- **Styling**: Tailwind CSS 4.2.1 is installed and wired via `postcss.config.mjs` (`@tailwindcss/postcss`) and `app/globals.css` starts with `@import "tailwindcss";`, **but it is not actually used** — no component anywhere uses Tailwind utility classes. All UI is hand-written custom CSS in a single 1614-line `app/globals.css`, with BEM-ish class names (`.search-panel`, `.product-card`, `.portal-panel`, etc.) and a handful of CSS Modules (`app/customer-cart.module.css`). There is **no design-token/theme file** — colors are CSS custom properties on `:root` in `globals.css`:
  ```
  --ink:#173044  --muted:#657572  --line:#dfe9e6  --teal:#087f5b  --teal-dark:#076447
  --mint:#e9f7f2  --brand-red:#c83d43  --cream:#fbfaf5  --orange:#f19a55  --white:#ffffff
  ```
  Notably `--teal` already equals the spec's required primary green `#087F5B` exactly, and `--mint` (`#e9f7f2`) is very close to the spec's `#E8F5EF`. `--ink` (`#173044`) is close to but not identical to the spec's navy `#102A43`. There is no page-background token matching `#F6F9F8` (body background is plain white) and no amber/warning token matching `#D97706` (amber-ish colors appear ad hoc, e.g. `#f19a55`, `#92400e`).
- **Typography**: `app/layout.tsx` loads **Manrope** and **Plus Jakarta Sans** via `next/font/google` (`--font-manrope`, `--font-jakarta`). Body font is Manrope; headings mostly use Jakarta. **The spec requires Inter throughout — this is not currently the case anywhere.**
- **Auth**: Supabase (`@supabase/supabase-js`), driven through `app/auth-panel.tsx` (shared by vendor/customer/admin via a `role` prop) — handles register, login, email verification, phone OTP verification, forgot/reset password. Session/role authorization logic lives in `lib/role-access.ts`.
- **Payments**: Razorpay, invoked from `app/live-marketplace.tsx` (`openPayment`, `/api/payments/razorpay/order|verify`).
- **Logo**: Real SVG assets already exist and are used correctly — `public/medby-primary.svg`, `public/medby-on-dark.svg`, `public/medby-reversed-white.svg` are served statically and consumed via `app/brand-logo.tsx` (`next/image`, `unoptimized`). This is **not** a recreated/CSS logo; it is the actual asset. No changes needed here beyond reuse.

## Routing structure (customer-facing)

- `/` — `app/page.tsx` (public homepage: search, categories, product grid, hero).
- `/medicines/:id` — `app/medicines/[id]/page.tsx` (thin, 15 lines) → `app/medicine-detail-client.tsx` (detail, alternatives comparison, add-to-cart).
- `/customer` — `app/customer/page.tsx` (5-line wrapper) → `app/protected-role-route.tsx` (role="customer") → `app/requirements-portal.tsx` (`RequirementsPortal`, role-specific nav + content switch) for account/orders/prescriptions/history/reminders sections.
- `/customer/login`, `/customer/forgot-password`, `/customer/reset-password`, `/customer/sign-out`, `/customer/verification-pending` — all 5-line wrappers around the same `ProtectedRoleRoute`/`AuthPanel` machinery; no separate page-level UI of their own.

All real customer UI lives in a small number of shared, role-aware components rather than per-route files:
- `app/protected-role-route.tsx` (68 lines) — auth gate. As of this session, customers can reach `RequirementsPortal` in a "guest" mode (no session) with login gated per-section/at-checkout; full-page login wall remains for vendor and for customers with a session that fails verification.
- `app/requirements-portal.tsx` (278 lines) — sidebar + header shell (`CustomerPortal`, nav sections: account/orders/prescriptions/history/reminders) shared structurally with the vendor shell (`darkSidebar`/`cleanHeader` flags).
- `app/live-marketplace.tsx` (544 lines) — search, cart, checkout, order list, refill prep; shared between vendor (stock entry) and customer (ordering) via a `role` prop. This is the largest and most functionally dense customer screen.
- `app/auth-panel.tsx` (296 lines) — all registration/login/verification/forgot-password UI for every role.
- `app/prescription-center.tsx` (703 lines) — shared vendor/customer prescription upload + review UI.
- `app/customer-order-history.tsx` (249 lines), `app/customer-address-book.tsx` (130 lines), `app/refill-center.tsx` (78 lines), `app/notification-preferences.tsx` (78 lines), `app/operations-centers.tsx` → `CustomerSafetyCenter` (reminders/consent panel, 158 lines total file shared with admin/vendor sections).

## Shared components relevant to redesign

- `app/brand-logo.tsx` — logo, already correct, reuse as-is.
- `app/catalog-autocomplete.tsx` — medicine/manufacturer name autocomplete (used mainly on vendor side; homepage has its own inline suggestion dropdown in `app/page.tsx`, **not** this shared component — duplication).
- No shared `Button`, `Input`, `Card`, `Badge`, `Modal`, `Drawer`, `Toast`, or empty/error/loading-state components exist. Each screen hand-rolls its own markup/classes (`.portal-primary`, `.portal-outline`, `.portal-secondary` button classes are reused by convention via class name only, not as components).
- `app/loading.tsx`, `app/error.tsx`, `app/not-found.tsx` are minimal Next.js route-level fallbacks, not design-system components.

## Search implementation

Two independent, non-shared implementations:
1. Homepage (`app/page.tsx`) — full-featured: search-mode tabs (all/brand/generic/composition), live suggestion dropdown with brand/generic/composition match badges plus a "reference catalogue" fallback section, debounced `/api/catalog/suggest` + `/api/catalog` calls, PIN-code filter, pagination. Also has a lightweight non-suggesting search box duplicated in the header (added this session) that scrolls to the same results grid.
2. `app/medicine-detail-client.tsx` header — a plain text input that navigates to `/?q=...` (no live suggestions of its own).
3. `app/live-marketplace.tsx` — a separate "Search stocked medicine" box scoped to live inventory only (no suggestions, select-driven).

Backend: `lib/customer-catalog.ts` (1594 lines) — `searchCatalogPaginated`, `suggestCatalogMedicines`, `getProductCatalogDetail`; dual Postgres/D1 SQL. This session added a `vendorId` column to the catalog row so the storefront can add-to-cart without a redirect.

## Cart / checkout

- Guest-capable localStorage cart added this session: `lib/customer-cart.ts` (232 lines) — `CustomerCartLine`/`CustomerCartGroup`, add/update/group/reconcile helpers, PIN persistence.
- `app/live-marketplace.tsx` renders the cart, address book (`app/customer-address-book.tsx`), delivery/payment method selection, prescription requirement gating (`app/prescription-center.tsx`), and order placement (`POST /api/orders`), plus Razorpay payment flow and an order/delivery timeline.
- Checkout is now login-gated only at the final step (guest sees a "Login to place order" prompt instead of a full wall) — implemented this session.

## Prescription upload

`app/prescription-center.tsx` — upload (file input, not drag-and-drop today), listing, status, vendor-side review in the same file via `role` prop. No preview/progress UI beyond basic states.

## Customer account

`app/requirements-portal.tsx`'s `CustomerPortal` (account tab) + `app/notification-preferences.tsx` + `app/operations-centers.tsx`'s `CustomerSafetyCenter` (reminders/consent) + `app/customer-order-history.tsx` (order history) + `app/customer-address-book.tsx` (addresses). Registration/login/password-reset UI is entirely `app/auth-panel.tsx`.

## Delivery / location

PIN-code based serviceability only (no live map-based delivery radius shown to customers beyond a text pill); `app/geo-location-picker.tsx` is used for saving addresses (optional GPS/lat-long), not for live delivery tracking on the customer side.

## Responsive implementation

`app/globals.css` has real `@media` breakpoints at `1180px`, `1120px`, `980px`, `820px`, `640px` (see bottom of file) covering the homepage header/hero/grid and portal shell. Coverage is uneven: some newer elements (this session's header search bar) were retrofitted with breakpoint rules; `medicine-detail-client.tsx` and the prescription/cart screens have not been explicitly audited screen-by-screen for all five target widths in the brief (1440/1280/1024/768/390/360).

## Tests

`tests/*.test.mjs`, run via `node --experimental-strip-types --test` (no React Testing Library — these are logic/API-level tests, not component/UI tests). Customer-relevant: `customer-addresses.test.mjs`, `customer-cart.test.mjs`, `customer-identity-source.test.mjs`, `customer-order-history.test.mjs`, `customer-registration.test.mjs`, plus many admin/vendor ones out of scope here. **There are no visual/UI regression tests** — a redesign cannot be "tested" by the existing suite beyond confirming business logic still passes; visual conformance must be checked manually (screenshots) as the brief requires.

## Open item

The brief references an **attached reference mockup image that was not actually received** in this conversation. The audit and subsequent phases will use the brief's own highly detailed text spec (exact hex colors, copy, section list, component list) as the design source of truth. If/when the actual mockup image is shared, later phases should be re-checked against it for pixel-level layout details the text doesn't fully specify (exact spacing, imagery style, card proportions).
