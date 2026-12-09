# VENDOR-RESPONSIVE-VALIDATION.md

Responsive validation plan and current-state baseline. Required breakpoints per the brief: **1440, 1280, 1024, 768, 390, 360** CSS px. No screenshots or live testing were performed in this Phase 0 pass (docs-only audit); this records what exists today and what the authoritative mockups (`04_Complete_Reference_Boards` + `05_Mobile_References`) require, to validate against in the implementation phase.

## 1. Current responsive behaviour (from `app/globals.css`)

| Breakpoint tier | What changes today |
|---|---|
| Default (desktop) | `.requirements-shell` grid: 270px sidebar + fluid content (`:616`) |
| Mid tier (exact max-width not re-extracted this pass — recorded as unverified) | Sidebar narrows to 225px; `.requirements-main` padding reduced; `.vendor-main-header` margin/padding reduced (`:1190-1192`) |
| Mobile tier (exact max-width not re-extracted this pass — recorded as unverified) | `.requirements-shell` collapses to single column; sidebar becomes a horizontal, non-sticky bar with nav items wrapping as pill buttons; brand logo and nav share a row; "back to marketplace" and role card are hidden (`:1294-1304`) |

**Gap:** the exact pixel values of these two breakpoints were not re-extracted in this pass and must be confirmed before validating against the brief's specific required widths (1440/1280/1024/768/390/360) — it is not yet known whether the existing breakpoints land on or near these exact values.

## 2. What the authoritative mobile reference requires

From `05_Mobile_References` (all 3 images reviewed):

- **Bottom tab bar** (Dashboard / Orders / Prescriptions / Inventory / More) — a materially different pattern from the current horizontal-scrolling top nav. This is a navigation-pattern decision, not a CSS tweak, and should be logged as such (see [[VENDOR-DECISIONS-AND-BLOCKERS]]).
- **2×2 KPI grid** on mobile dashboard (vs. the current 5-across KPI row, which would need to reflow).
- **Hamburger menu** icon present alongside the bottom tab bar, suggesting a secondary/overflow menu exists beyond the 5 primary tabs — exact contents not legible/confirmed.
- **Full-width stacked cards** for Recent Orders, Low Stock Alert, Urgent Prescription Review banners — single-column stacking, consistent with the current mobile collapse-to-one-column pattern for content (but not for the nav, which still differs as above).
- **Inline per-row action buttons** (e.g. "Dispatch," "Track") directly in the Recent Orders list rows on mobile — current `VendorOrderQueue` row-level mobile behaviour not confirmed.

## 3. What the authoritative desktop boards imply at narrower desktop widths

The `04_Complete_Reference_Boards` composites are full-desktop renditions (sidebar + multi-column content); they do not show an explicit tablet (768–1024px) treatment. This is a **legibility gap** in the authoritative source per the narrowed scope — the composite boards do not make tablet-width behaviour visible, so it is not sourced from the now-superseded standalone images either. Tablet behaviour (1024px, 768px) must be designed against the brief's general responsive requirements (no overflow, no clipped text, usable tables, accessible touch targets) rather than a specific mockup, and documented as a judgment call once implemented.

## 4. Validation checklist (to run once implementation begins)

For each of the 24 required screens in [[VENDOR-SCREEN-PARITY-TRACKER]], at each of 1440/1280/1024/768/390/360px:

- [ ] No horizontal overflow or clipped text
- [ ] No overlapping controls
- [ ] Tables remain usable (horizontal scroll, column priority, or card-collapse — pattern to be chosen per the brief's "do not merely shrink desktop" instruction)
- [ ] Touch targets ≥ 44×44px on 390/360
- [ ] Drawers/modals (e.g. prescription image viewer, Add Product form) remain fully operable and dismissible on mobile
- [ ] Sidebar/nav pattern matches the chosen desktop-vs-mobile navigation decision (grouped sidebar vs. flat list vs. bottom tab bar — see [[VENDOR-DECISIONS-AND-BLOCKERS]])

This checklist is currently **Not Started** for all screens — no screenshots exist yet to record evidence against it.

## 5. Phase 9 update — code-review pass (no live screenshots taken)

This environment had no running local dev server and no local Postgres instance available (Docker Desktop not running, and starting+migrating+seeding it was judged out of proportion to a styling-validation pass), and staging has no vendor test-login. So this phase is a **CSS-rules read-through**, not a live visual pass. Every row below is "Verified-by-code-review" or "Needs live verification" — none is marked "Passed", per the standing instruction not to claim parity without evidence.

**Mobile nav fixed (closes B14):** the vendor sidebar now uses its own `.vendor-portal-shell` rules at the existing 640px breakpoint, gated so customer/admin's generic wrapped-top-bar behavior (same breakpoint, `.requirements-sidebar`/`.requirements-nav` base rules) is untouched. Below 640px the vendor shell becomes a fixed bottom tab bar showing Dashboard/Orders/Prescription Review/Stock Entry + a "More" button (`app/requirements-portal.tsx`'s `vendorMobilePrimarySections`); tapping "More" opens an overlay sheet above the bar listing the remaining 9 nav rows. `.vendor-portal-main` adds 80px of bottom padding so the fixed bar doesn't cover page content. The brand logo, hidden in the bottom bar, is now also rendered in the header (`.vendor-portal-header-brand`), hidden on desktop and shown only inside this same breakpoint. **Verified-by-code-review**: CSS specificity checked by hand (the `.vendor-portal-shell`-scoped selectors have equal-or-higher specificity than the generic rules they override, so override order is correct regardless of source position). **Needs live verification**: actual rendering, tap-target sizing, and the "More" sheet's scroll/overflow behavior on a real 390/360px viewport.

**Per-screen KPI grids / tables — verified-by-code-review, already degrade correctly:**
- Dashboard (`vendor-dashboard.module.css`): 5-tile and 4-tile KPI rows collapse to 3/2 at 1100px and 2/2 at 680px; chart grid stacks to 1 column at 1100px. Fixed one real gap this phase: the Recent Orders table had no horizontal-scroll fallback (`.tablePanel` was `overflow: hidden`) — added `overflow-x: auto` + a `min-width` on `.table` at ≤680px so narrow names/amounts scroll instead of clipping.
- Orders/Prescription Review (`vendor-order-queue.module.css`): summary pills, filters, detail grid, and split layout all have explicit 1050px/720px collapse rules; the orders table already has an `overflow-x: auto` wrapper.
- Stock Entry (`vendor-inventory.module.css`): KPI grid collapses at 900px; filters/field rows collapse at 720px; table already has an `overflow-x: auto` wrapper with an explicit `min-width`.
- Reports (`vendor-reports.module.css`): KPI grid collapses at 900px; 2/3-column chart grids collapse to 1 column at 1100px.
- Product Master / Manufacturer Master / Suppliers (shared `.product-master-list`, `.portal-form-grid`, `.portal-split` in `globals.css`): these are pre-existing shared classes with their own mobile overrides already in the generic ≤760px block (`.product-master-list > article` row layout collapses to 1 column; `.portal-form-grid`/`.portal-split` collapse to 1 column) — unaffected by this redesign's field-label changes, confirmed still present.
- Alerts (`vendor-alerts.tsx`): reuses `.portal-metrics`, which already collapses to 2 columns at 640px.

**Still outstanding / needs live verification, not fixed this phase:**
- Tablet widths (1024/768px) have no authoritative mockup source (per B9) — current behavior at those widths is whatever the existing intermediate breakpoint (~1100px tier) produces; this is a judgment call, not mockup-verified.
- The exact 1440/1280/1024/768/390/360px checklist in §4 above has not been run with real screenshots against any screen — that requires either a working local Postgres+auth setup or staging vendor credentials, neither available in this pass.
- Touch-target sizing (≥44×44px) on the new bottom tab bar and "More" sheet buttons was sized by eye in CSS (`min-height: 50px`/`48px`) but not confirmed on a real device/emulator.
