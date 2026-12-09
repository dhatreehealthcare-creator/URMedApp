# CUSTOMER-UI-IMPLEMENTATION-TRACKER.md

New structural-parity pass against the three detailed mockup boards (shopping/registration board, 17-panel journey board, detail-screens board). See `CUSTOMER-SCREEN-PARITY-REPORT.md` for the original gap analysis and `CUSTOMER-UI-DECISIONS-AND-BLOCKERS.md` for resolved decisions (B1-B7, including the B3 correction found during live verification).

Status values: `Not Started` / `In Progress` / `Passed` / `Failed` / `Blocked`.

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Homepage desktop | Passed | Passed | Passed | **Passed** | Live-verified on staging: header, nav, hero, Sign In dropdown (Sign In/Register/My Account/My Orders/Pill Reminders) all render and work |
| Homepage mobile (375px) | Passed | Passed | Passed | **Passed** | Live-verified at 375px; found and fixed a real bug — the new chevron icon broke the icon-only mobile header (wrapped to its own row) — fixed and redeployed, confirmed clean afterward |
| Registration (account-creation form) | In Progress | Passed (existing, order unchanged per B1) | Not Started | In Progress | Cosmetic restyle only; real combined-form order preserved, no fake step indicator — code-reviewed only, not live-verified (would require a brand-new account to exercise) |
| OTP verification (6-box + resend) | In Progress | Passed (same `otp` string/handlers, resend re-invokes real send function; no fabricated countdown) | Not Started | In Progress | Code-reviewed only — not live-verified (requires triggering a real phone-OTP step) |
| Registration success screen | In Progress | Passed (uses real `SAFE_EMAIL_REGISTRATION_NOTICE` copy) | Not Started | In Progress | Code-reviewed only — not live-verified (requires a new signup) |
| Login | Passed | Passed | Not Started | In Progress | Live-verified sign-in with real credentials works end to end; the email-verification-required side panel itself not exercised live (test account's email was already verified) |
| Forgot / reset password | Not Started | Passed (existing) | Not Started | Not Started | Already functionally complete, visual pass only, not in this round's scope |
| Search & listing desktop/mobile | Not Started | Passed (existing) | Not Started | Not Started | Not touched this round — out of scope per audit (already close to parity) |
| Product details | Not Started | Passed (existing) | Not Started | Not Started | Not touched this round — already close to parity |
| Prescription upload desktop/mobile | Passed | Passed | Not Started | **Passed (desktop)** | Live-verified: real dashed drag-and-drop zone, correct real 8 MB / JPG,PNG,PDF copy (not the mockup's invented 10 MB), gated behind real sign-in. Mobile breakpoint not separately screenshotted. |
| Cart desktop/mobile | In Progress | Passed (existing) | Not Started | In Progress | Live-verified the cart step renders ("Your cart is empty" state, search-and-add flow); did not have in-stock inventory on staging to test a populated cart |
| Checkout — Address/Details step | Passed | Passed | Not Started | In Progress | Live-verified: numbered step card, saved-address form, real "Use my GPS" button (B6 confirmed real, not fabricated) |
| Checkout — Delivery step | Passed | Passed | Not Started | In Progress | Live-verified: all 3 real delivery modes render as separate cards — "Medby Delivery", "Pharmacy Delivery", "Pharmacy Pickup" — exact real labels, no hiding or merging (B2 confirmed) |
| Checkout — Payment step | Passed | Passed | Not Started | In Progress | Live-verified: "Online Payment" (Razorpay) and "Cash on Delivery" render as separate cards, both real, nothing added or removed |
| Order confirmation | In Progress | Passed (new, additive) | Not Started | In Progress | Code-reviewed only — not live-verified (staging had no in-stock inventory to complete a real order and trigger this screen) |
| Purchase history | Passed | Passed | Not Started | In Progress | Live-verified: quick-filter tabs (All Orders/Prescription Orders/Completed/In Progress) render correctly alongside the full existing filter form; test account had 0 orders so filtering itself wasn't exercised against real rows |
| Pill reminders | Passed | Passed | Not Started | **Passed** | Live-verified, and a real second finding corrected mid-session: a genuine manual "Medicine schedule" Add/Edit/Delete reminder system existed that the original audit missed. Restyled its actions with pencil/trash/pause icons (additive CSS + icon swap only, same handlers) and confirmed the "+ Add reminder" button renders correctly live |
| Account shell (sidebar: My Account/Shop Medicines/Prescriptions/Purchases/Addresses/Reminders/Change Password/Logout) | Passed | Passed | Not Started | **Passed** | Live-verified as both guest and signed-in: all 8 nav entries render, route correctly, and the additive `.customer-portal-shell` styling applies only to the customer role — vendor portal independently re-verified unaffected |
| Address book | Passed | Passed | Not Started | **Passed** | Live-verified: "My Addresses" entry renders the real address form with a genuine "Use my GPS" button |
| Change password (new sidebar entry) | Passed | Passed | Not Started | **Passed** | Live-verified: entry renders and links to the real `/customer/forgot-password` flow (no standalone logged-in change-password API exists for customers, so this is the correct real capability, not fabricated) |

## Decisions resolved (2026-12-09)

1. **B1** — user chose "Flag for backend change": registration keeps its real order (combined form → email verify → phone OTP); no step-indicator UI implying the mockup's reversed order was built. Logged as a follow-up backend/product request, not implemented this pass.
2. **B2** — user chose "Show all 3 as separate cards": delivery step shows pickup/pharmacy/urmed as three real cards, never hidden or merged. **Live-verified.**
3. **B3** — user chose "Restyle real confirm/snooze/cancel list" — **superseded mid-session** after live verification found a second, fully-real manual "Medicine schedule" reminder system the original audit missed. Revised decision: "surface the real Add Reminder feature" — implemented and live-verified.
4. **B4** — user approved the additive CSS-modifier pattern — implemented and live-verified, vendor portal independently re-confirmed unaffected.

## What remains unverified live (not a known defect — just untested due to staging data limits)

- Registration form / OTP box / registration-success screen: require creating a brand-new account, which would pollute the shared staging Supabase project — deferred, code-reviewed only.
- Order confirmation screen: requires completing a real order, which requires in-stock inventory that staging does not currently have seeded.
- Cart with populated line items, and purchase-history rows: same in-stock-inventory limitation.
- Full 360/390/768/1024/1280/1440px screenshot matrix: only 1440-ish desktop and 375px mobile were captured this pass; intermediate breakpoints not separately verified.

## Known, pre-existing (not introduced by this pass), out of scope

- The guest "My delivery timeline" panel on the Shop Medicines screen displays shared DEMO-STG order data — this predates this session and is unrelated to the current redesign; not investigated further as it's outside this UI assignment's scope.

## Screen 02 — Medicine Search & Results (2026-12-09)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Search & Results desktop (`/search`) | Passed (staging screenshots, 1440 layout) | Passed | 1440 + narrow-pane only | **Awaiting approval** | Filters, sort, grid/list, chips, no-results, error+retry, Add to Cart verified live on staging |
| Search & Results mobile (390px) | Passed | Passed | 390 only | **Awaiting approval** | List rows, Filters bottom-sheet drawer, sort, bottom nav; no horizontal overflow |

Components: `app/search/page.tsx` (page, filter panel, drawer, cards, pager), `lib/catalog-refine.ts` (filter/sort/facets), refine branch in `app/api/catalog/route.ts`. Homepage search, category tiles, Popular Categories and "See All Medicines" now route to `/search`.
Not yet validated: 1280/1024/768/360px matrix; pagination UI against live data (staging has only 7 products, page size 12 -> pager hidden).

## Screen 03 — Medicine Details (2026-12-09)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Medicine details desktop (`/medicines/[id]`) | Passed (staging, 1440 + narrow-pane) | Passed | 1440 only | **Awaiting approval** | Hero, purchase card, qty, Add to Cart, Buy Now, 7 tabs, specs, alternatives section, delivery/PIN change verified live |
| Medicine details mobile (390px) | Passed | Passed | 390 only | **Awaiting approval** | Stacked layout, scrollable tabs, bottom nav, no overflow |

Components: `app/medicine-detail-client.tsx` (rewritten UI, same route/props), `getCatalogCategoryName` in `lib/customer-catalog.ts`, `categoryName` added to `/api/catalog/[id]` payload.
Not validated: 1280/1024/768/360px; alternative cards with real data (staging has 0 exact-match alternatives); multi-image gallery (single image per product in data model).

## Screen 04 — Medicine Alternatives (2026-12-09)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Alternatives desktop (`/medicines/[id]/alternatives`) | Passed (1440; live empty state + mock-fed layout) | Passed | 1440 only | **Awaiting approval** | Summary card, filters (All / Lower Price), sort, cards, Quick Comparison, How Alternatives Work |
| Alternatives mobile (390px) | Passed | Passed | 390 only | **Awaiting approval** | Row cards with "Add", scrollable comparison, bottom nav, no overflow |

Components: `app/medicine-alternatives-client.tsx`, `app/medicines/[id]/alternatives/page.tsx`, `lib/storefront-cart-actions.ts`; detail page now links "View All Alternatives".
Note: the registration/verification mockups attached to the Screen 04 message were NOT implemented (assignment text is Alternatives only); they need their own approved assignment.
Not validated: 1280/1024/768/360px; alternative cards with real DB data (staging has none; layout verified by feeding mock data in the browser only).

## Screen 05 — Shopping Cart (2026-12-09)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Cart desktop (`/cart`) | Passed (staging, 3-item cart) | Passed | 1440 only | **Awaiting approval** | Lines, qty, remove+confirm, stock, Rx notice, summary, deliver-to + Change, checkout handoff |
| Cart mobile (390px) | Passed after one layout fix | Passed | 390 only | **Awaiting approval** | Row cards, controls under price, bottom nav (Home/Categories/Orders/Cart/Account) |

Components: `app/customer-cart-client.tsx`, `app/cart/page.tsx`; optional display fields `imageUrl/manufacturer/composition` on `CustomerCartLine` (backward compatible), populated by `lib/storefront-cart-actions.ts`; header Cart link and "View cart" toasts now point to `/cart`. Search and detail pages now share the same add-to-cart helper.
The brief was cut off mid-sentence at the end of the mobile section; everything before it was implemented. Not validated: 1280/1024/768/360px, a cart spanning several pharmacies (staging has one), real images in lines (older stored lines have none).

## Screen 06 — Prescription Upload (2026-12-09)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Prescription upload desktop (`/prescription-upload`) | Passed (staging, fake-session render) | Partial: client-side flows verified with mocked network; real upload not yet run | 1440 only | **Awaiting approval** | Real signed-in upload/submit needs a signed-in customer in the pane |
| Prescription upload mobile (390px) | Passed | Partial (same) | 390 only | **Awaiting approval** | Tap-to-upload, camera button, collapsible guidelines, stacked CTA |

Components: `app/prescription-upload-client.tsx`, `app/prescription-upload/page.tsx`, reusable `app/progress-steps.tsx` (3-step indicator); server hardening in `app/api/documents/route.ts`; all "Upload prescription" entry points (home, search, detail, alternatives, cart) now go to `/prescription-upload`.
New test: `tests/prescription-upload-screen.test.mjs`. Not validated live: real file upload to storage, real PDF/image preview from storage, replace, withdraw, ownership/unauthorized access, 1280/1024/768/360px.

## Screen 07 — Prescription Review Status (2026-12-09)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Review status desktop (`/prescription-status/[id]`, list at `/prescription-status`) | Passed (real session on staging) | Passed (real "Under Review"; other statuses via browser-only mock) | 1440 only | **Awaiting approval** | Status card, 3-step timeline from real timestamps, details, view/download, What Happens Next, review-time note, related order, need help, navigation |
| Review status mobile (390px) | Passed after thumbnail fix | Passed | 390 only | **Awaiting approval** | Accordions for What Happens Next / Review Time, stacked cards, no overflow |

Components: `app/prescription-status-client.tsx`, `app/prescription-status/page.tsx`, `app/prescription-status/[id]/page.tsx`. The Screen 06 success screen now links to the matching status page. No new API or migration (uses `GET /api/prescriptions`, `GET /api/orders`, `GET /api/documents/[id]`).
Not validated: real approved / rejected / clarification records (needs a pharmacist session; rendered with a browser-only mock), multi-page PDF viewer, 1280/1024/768/360px.

## Screen 08 — Checkout & Delivery Address (2026-12-09)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Checkout desktop (`/checkout`) | Passed (real session, pane 800px so single-column layout) | Passed | Wide 2-column layout not screenshotted | **Awaiting approval** | Address select/add/edit, delivery options, summary, Rx notice, Continue to Payment |
| Checkout mobile (390px) | Passed | Passed | 390 only | **Awaiting approval** | Sticky payable amount + Continue to Payment bar |

Components: `app/checkout-delivery-client.tsx`, `app/checkout/page.tsx`; reusable `ProgressSteps` (Delivery / Payment / Review & Place Order); `lib/delivery-fees.ts` (single source for fees, now used by `app/api/orders/route.ts`, the existing checkout preview and this screen); `lib/checkout-prefs.ts` (address + method carried to the existing payment step). Cart "Proceed to Checkout", detail "Buy Now" and the prescription page's continue now go to `/checkout`.
Payment, place-order and prescription selection stay in the existing checkout (`/customer?section=orders`): that is Screen 09 and was not redesigned.
Not validated: 1280/1024/768/360px, pharmacy delivery/pickup selectable states (staging pharmacy offers only Medby Delivery), out-of-radius address, multi-pharmacy cart, a prescription already approved.

## Screen 09 — Payment (2026-12-09)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Payment desktop (`/payment`) | Partial: staging screenshot taken in a narrow pane; wide 3-column layout not captured | Partial: gate, method rules, server error path verified; successful order/payment not completed on staging | 1440 only | **Awaiting approval** | Staging blockers: demo pharmacy has no GSTIN (server refuses orders), Razorpay keys off |
| Payment mobile (390px) | Passed | Partial (same) | 390 only | **Awaiting approval** | Collapsible summary, sticky pay bar |

Components: `app/payment-client.tsx`, `app/payment/page.tsx`; `ProgressSteps` reused (Delivery done, Payment active). Checkout "Continue to Payment" now opens `/payment`. No payment gateway code changed; existing `/api/orders`, `/api/payments/razorpay/{order,verify}` and the Razorpay webhook are reused unchanged.
Supported methods (real): Online Payment via Razorpay hosted checkout (UPI/cards/net banking/wallets are chosen inside Razorpay), and Cash on Delivery. NOT supported and therefore not shown: separate UPI QR / UPI-ID panels, Medby Wallet, coupons/applied offers, PCI-DSS/"instant confirmation" claims.

## Screen 10 — Order Review & Place Order (2026-12-10)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Review desktop (`/review`) | Partial: staging screenshots in a narrow pane (wide 3-column layout not captured) | Partial: review data, consent gate, server refusal, edit links verified; a successful placement could not be run | 1440 only | **Awaiting approval** | Staging blockers: pharmacy has no GSTIN, no policy documents, Razorpay keys off |
| Review mobile (390px) | Passed | Partial (same) | 390 only | **Awaiting approval** | Collapsible Order Items / Summary, sticky Place Order bar |

Flow restructured: **Payment** (`/payment`) now only records the chosen method (+ prescription, GST state code) and goes to **Review** (`/review`), which places the order. Order placement + Razorpay opening moved from `/payment` to `/review`; the same checks, idempotency key and server APIs are used. Reusable `ProgressSteps` shows Delivery/Payment done, Review active.
Files: `app/review-client.tsx`, `app/review/page.tsx`, `app/payment-client.tsx` (simplified), `lib/checkout-prefs.ts` (payment fields), `app/api/orders/route.ts` (optional `consent` recorded in the `order.placed` audit event), `tests/order-review-screen.test.mjs`.
Bug found and fixed during testing: a lost backslash made the GST-state-code pattern reject every value (regression test added).

## Screen 11 — Order Confirmation & Tracking (2026-12-10)

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Confirmation desktop (`/order-confirmation/[id]`) | Partial: layout verified with browser-only mock data (no real orders can be created on staging) | Partial: real not-found/ownership path verified live; all statuses via mock | 1440 only | **Awaiting approval** | Real order placement blocked by staging data (pharmacy GSTIN) |
| Confirmation mobile (390px) | Passed (mock data) | Passed (copy, track, accordion) | 390 only | **Awaiting approval** | Vertical timeline, collapsible tracking card |

Components: `app/order-confirmation-client.tsx`, `app/order-confirmation/[id]/page.tsx`; review step now redirects to `/order-confirmation/{id}?placed=1` only after the server returns the order. Reuses `GET /api/customer/orders/[id]` (stored item snapshots, totals, delivery events, invoice reference, refunds), `GET /api/customer/invoices/[id]` (existing PDF download), `GET /api/prescriptions`, `GET /api/documents/[id]`. No new API, no migration.
Test: `tests/order-confirmation-screen.test.mjs`. Not validated: real order end to end, real invoice PDF, 1280/1024/768/360px.
