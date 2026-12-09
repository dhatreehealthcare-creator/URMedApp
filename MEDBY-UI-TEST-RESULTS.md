# Medby Customer UI — Test Results

All results are from this redesign session, verified on staging (`https://staging.medby.in/`). See `MEDBY-UI-IMPLEMENTATION-TRACKER.md` for per-row status and `MEDBY-UI-DECISIONS-AND-BLOCKERS.md` for judgment calls and the D1 quota blocker.

## Static checks

| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` | Clean on every commit in this session (no type errors introduced) |
| `npm run build` | Succeeded on every commit in this session |
| Manual unused-import grep (post JSX removal in `app/page.tsx`) | Confirmed clean (`ChevronDown`, `ShoppingCart`, `Clock3` removed) |

## Responsive overflow check

Checked via `document.documentElement.scrollWidth` vs `clientWidth` (equal = no horizontal overflow) at all 6 required breakpoints, on staging:

| Page | 1440px | 1280px | 1024px | 768px | 390px | 360px |
|---|---|---|---|---|---|---|
| Homepage `/` | ✅ no overflow | ✅ no overflow | ✅ no overflow | ✅ no overflow | ✅ no overflow | ✅ no overflow |
| Medicine detail `/medicines/:id` | ✅ no overflow | — (not re-checked, same layout primitives as homepage header) | ✅ no overflow | ✅ no overflow | ✅ no overflow | ✅ no overflow |
| Customer account `/customer` | ✅ no overflow | — (not re-checked) | ✅ no overflow | ✅ no overflow | ✅ no overflow | ✅ no overflow |

No horizontal scrollbars, clipped content, or overlapping elements were detected at any checked width on any checked page.

## Visual verification (live screenshots on staging)

- Homepage header/hero/trust-strip/categories/how-it-works: confirmed matching the approved mockup (desktop screenshot).
- Medicine detail page: confirmed shared `SiteHeader` renders identically to the homepage header (same logo, delivery pill, search bar, category nav, Orders/Sign In/Cart icons).
- Customer registration/login (`/customer`): confirmed card-based layout, Inter typography, and brand tokens render correctly on both desktop and 375px mobile widths.

## Known visual issue found during testing (pre-existing, not introduced this session)

- `.portal-panel-heading` (shared by vendor/admin/customer panel headers) leaves a large empty gap before the heading icon wraps onto its own line at narrow (~375px) widths. Confirmed this rule was not touched in this session — pre-existing behavior. See `MEDBY-UI-DECISIONS-AND-BLOCKERS.md` #3.

## Update — re-verified after D1 quota reset (2026-12-09, ~00:00 UTC)

The Cloudflare D1 free-tier daily row-read quota reset as expected. Re-checked `GET /api/catalog` → now returns 200 (previously 500). Re-verified on staging:

- **Product grid cards (homepage)**: ✅ confirmed — real catalog data now renders (e.g. "DEMO Paracetamol 500mg", "DEMO Azithromycin 500mg", etc.), with correct pricing, pack info, and card styling (radius/shadow tokens, "Compare & details" / "Stock unavailable" buttons) matching the design system.
- **Medicine detail page** (`/medicines/2001`): ✅ confirmed — real product data renders (name, composition, pack size, pricing, alternatives comparison, clinical info section), with the shared `SiteHeader` and updated card tokens (`--radius-lg`, `--shadow-card`) all correct.

### New finding: cart/checkout, order history, and refill reminders remain unverifiable — different root cause than the D1 quota

Rechecked `GET /api/inventory` → returns `{"inventory":[]}`. **Staging has no live vendor inventory seeded at all** — the demo catalog items are reference-only data (`Stock unavailable` / `Currently out of stock in live pharmacies`), not purchasable live stock. Separately, `GET /api/runtime` reports `localTestAuth: false`, so there is no test-login shortcut available in this environment — only real Supabase email/OTP signup works, and no test credentials exist in this session.

Because of this, regardless of the D1 quota:
- **Populated, signed-in cart/checkout (3-step layout)** cannot be exercised — there is no in-stock item to add to a cart with, and no way to sign in as a customer in this session.
- **Order history with real orders** and **refill reminders with real data** cannot be exercised — both require a signed-in customer with at least one past order, neither of which can be created here.

The structural changes themselves remain low-risk (no state, handlers, or field names were altered in the checkout step-grouping or cart card styling — `tsc`/`build` are clean on every commit). What's missing is **test data and credentials**, not something that resolves on its own. To close this out, one of the following is needed:
1. Seed staging with at least one live vendor + in-stock inventory row, and provide (or create) a test customer account, or
2. Enable `localTestAuth` on staging temporarily for verification, or
3. Verify this flow locally against the Postgres dev database instead of staging D1, if local seed data includes live inventory.

## Scope boundaries respected

- Vendor Portal and Admin Portal page **layouts** were not redesigned, per the brief. Their JSX is unchanged.
- Shared base classes (`.portal-panel`, `.portal-field`, `.portal-primary`, `.auth-*`) were retokenized (radius/shadow/color only) because they are used by vendor/admin/customer alike and the user explicitly asked for one consistent theme app-wide. No shared component's JSX structure was changed — only customer-exclusive components (`CustomerAddressBook`, `CustomerOrderHistory`, `NotificationPreferences`, `LiveMarketplace`'s customer branch) received structural/markup changes.
- No backend/API/business logic, payment integration, or database schema changes were made anywhere in this session.
