# Medby Customer UI — Redesign Plan

**Out of scope (explicit, per brief):** vendor portal, admin portal, delivery portal; any backend/API/business-logic change; any database schema change; any financial/accounting logic (`gl_enabled` stays `0`); removal of any existing feature not shown in the spec.

**Design source of truth for now:** the brief's own text spec (hex colors, copy, section structure). No reference mockup image was received — see audit's open item. Text spec colors are close to, but not identical to, current tokens; this plan treats the spec's hex values as authoritative and updates tokens to match exactly.

## Phase 1 — Design system & shared components

1. **Tokens** (`app/globals.css` `:root`): add/align
   - `--brand-green: #087F5B` (already `--teal`, keep both names or alias)
   - `--brand-navy: #102A43` (new; update `--ink` usage gradually or add alongside)
   - `--mint: #E8F5EF` (align from `#E9F7F2`)
   - `--page-bg: #F6F9F8` (new)
   - `--surface: #FFFFFF`
   - `--warning-amber: #D97706` (new, replace ad hoc amber hexes in customer-facing files only)
   - Spacing scale, radius scale, shadow tokens as new custom properties (e.g. `--radius-sm/md/lg`, `--shadow-card`), applied without rewriting every existing rule (additive, used by new/updated components).
2. **Typography**: replace `Manrope`/`Plus Jakarta Sans` with `Inter` (`next/font/google`) in `app/layout.tsx`. This changes a shared root file — low risk (font swap only, no layout/API impact) but touches every page, so verify visually across homepage, detail, and portal after the change.
3. **Shared components** (new files under `app/ui/` or similar, consumed by customer screens only to start): `Button`, `Input`/`Field`, `Card`, `Badge`, `EmptyState`, `ErrorState`, `LoadingState`, `Toast`, `Modal`/`Drawer`. Implemented as plain React + CSS (matching existing architecture — **no new UI library**, Tailwind utility classes are available but optional since the codebase convention is hand-written CSS).
4. **`SiteHeader`**: extract the homepage header (logo, location/PIN, search, nav, cart) into a shared component; reuse in `app/page.tsx` and `app/medicine-detail-client.tsx`, replacing their independent header markup. No route or data-flow changes — purely a presentational extraction with props for the bits that differ (PIN checker vs. none, active nav state).

## Phase 2 — Homepage (`app/page.tsx`)

- Swap header for `SiteHeader`.
- Hero: mint background (`--mint`), spec headline/subhead/supporting copy, keep existing search+suggestions logic untouched (functional code stays, only markup/classes change), add the three indicator chips (genuine medicines / pharmacist-reviewed / fast delivery) as copy-only additions.
- Trust section: restyle existing trust row into the spec's 4-item set (Licensed Pharmacies, Pharmacist-Reviewed, Transparent Unit Pricing, PIN-Checked Delivery) — copy/icon changes only, no new data source (these are static trust claims, not API-backed).
- Category section: restyle existing `categories` array/cards; keep all current categories (do not delete any), apply new card component.
- Product grid: restyle `product-card` to new visual language using the new `Card`/`Badge` components; **no change to what data is fetched or how matches are computed** — purely presentational.
- "How Medby Works": the `how-section` already exists with 3 steps matching the spec's Search/Upload Rx/Delivery — restyle only.
- Local pharmacies section: restyle existing `pharmacy-section`, preserve the "open live marketplace" link and copy semantics.

## Phase 3 — Product discovery (`app/medicine-detail-client.tsx` + homepage grid)

- Apply `SiteHeader`, `Card`, `Badge` to the detail page and alternatives comparison table.
- Make the alternatives table responsive (card list below a breakpoint instead of a wide table) — CSS-only change, same data/columns.
- No change to search ranking, alternative-matching logic, or prescription-requirement rules (owned by `lib/customer-catalog.ts` — untouched).

## Phase 4 — Prescription experience (`app/prescription-center.tsx`, customer render path only)

- Add drag-and-drop zone and file preview (image/PDF thumbnail) around the existing file `<input>` — additive UI, same upload handler/endpoint.
- Add upload-progress indicator using existing upload promise (no new API needed — wrap existing fetch with progress UI state).
- Restyle status badges with the new `Badge` component; no change to status values or pharmacist-approval workflow.
- Vendor-side rendering path in the same file is explicitly left alone (out of scope).

## Phase 5 — Cart & checkout (`app/live-marketplace.tsx`, customer role only)

- Restyle cart line items as cards with the new `Card`/quantity-control pattern.
- Group checkout into visually distinct sections (Address → Delivery & Payment → Review & Place Order) using existing state/fields — no change to field set, validation rules, or submit payload.
- Keep guest-checkout prompt (added this session) and prescription-gating logic exactly as-is; restyle only.
- Payment-pending/failure states: style existing `auth-message`/order status strings with the new `Toast`/`Badge` components; no change to Razorpay integration or webhook handling.
- Vendor-side rendering path in the same file is explicitly left alone.

## Phase 6 — Customer account (`requirements-portal.tsx` CustomerPortal, `auth-panel.tsx`, `customer-order-history.tsx`, `customer-address-book.tsx`, `notification-preferences.tsx`, reminders panel)

- Apply shared `Input`/`Button`/`Card` to all auth-panel forms (register/login/forgot/reset/verify) — same validation and Supabase calls.
- Restyle customer dashboard nav/header consistent with the new design system (keep guest-mode behavior from this session intact).
- Order history, addresses, reminders, notification prefs: card-based list restyle, same data/endpoints.

## Responsive validation

Check 1440/1280/1024/768/390/360px on: homepage, medicine detail, customer dashboard (orders/account/prescriptions/history/reminders), auth forms. Fix overflow/clipping/overlap issues found; extend `@media` rules in `globals.css` (or component-scoped CSS) as needed — no JS/behavior changes required for responsiveness beyond CSS.

## Risk notes / explicit guardrails

- Font swap (Phase 1.2) touches `app/layout.tsx`, a file shared by every route including vendor/admin/delivery. The **visual** effect (font family) will be global, which is unavoidable since there is one root layout; this is a presentational side-effect, not a functional one, and is the one place this plan necessarily touches something outside "customer-facing" in file terms. Flagging per the brief's "stop only for... material architectural risk" rule — proceeding is low-risk (font-only) but noted here for visibility.
- Any `app/live-marketplace.tsx` or `app/prescription-center.tsx` edit must preserve the `role==="vendor"` branches byte-for-byte in behavior (same component is shared); redesign work will touch only the `role==="customer"` branches' JSX/classNames.
- No changes to `lib/customer-catalog.ts`, `lib/customer-cart.ts` business logic, API routes, or DB schema.
