# Medby Customer UI — Decisions & Blockers

Running log of judgment calls made during the redesign and any external blockers hit. See `MEDBY-UI-IMPLEMENTATION-TRACKER.md` for per-row status.

## Decisions

1. **Alternatives table responsiveness — horizontal scroll, not card rewrite.**
   `app/medicine-detail-client.tsx`'s alternates table (`.alternatives-table-wrap` / `.alternatives-table`, `app/globals.css:1438-1442`) already wraps the table in an `overflow-x: auto` container with `min-width: 620px` on the table itself. This satisfies the brief's "no horizontal overflow/clipping/overlap" requirement — the table scrolls horizontally within its own card rather than breaking the page layout or overlapping adjacent content. Decided to keep this pattern rather than rewrite the table as stacked cards on narrow viewports, since the existing approach already meets the stated requirement and a full rewrite would touch the verified/unverified-alternative rendering logic without functional benefit.

2. **Medicine detail page header — dropped standalone "Upload Rx" quick link and literal "Live cart" label.**
   Replacing `medicine-detail-client.tsx`'s independent `<header>` with the shared `SiteHeader` component (for design-system consistency with the homepage) removed a page-specific "Upload Rx" quick-access link and a literally-labeled "Live cart" button. These are now covered generically by `SiteHeader`'s Orders / Sign In / Cart icons. Upload Prescription remains reachable via other existing entry points (prescription center / customer dashboard), so no functionality was removed — only a redundant shortcut. Accepted as a reasonable trade-off for header consistency across pages.

3. **Global theme application (Inter font, color tokens) intentionally affects vendor/admin/delivery pages too.**
   Per the user's explicit mid-session instruction ("make sure all our application now use the same theme and layouts exactly same"), and because the font (`app/layout.tsx`) and color tokens (`app/globals.css` `:root`) live in shared root files, updating them for the customer redesign unavoidably (and intentionally) changes typography/colors everywhere, including vendor and admin surfaces. Vendor/admin page **layouts** are explicitly NOT being restructured, per the original brief's exclusion — only the shared tokens/typography are inherited.

3. **`.portal-panel-heading` mobile layout gap — pre-existing, not touched this session.**
   At narrow viewports (checked at 375px on `/customer` registration view), the heading icon (e.g. the `ShieldCheck` in the account panel) wraps onto its own line with a large empty gap above it. This is caused by `.portal-panel-heading`'s existing `flex-wrap: wrap` + `justify-content: space-between` rule (`app/globals.css`, not modified in this session) — pre-dates all redesign work here. Flagged for a future responsive-polish pass; out of scope for the customer-page token/structure work done in Phases 1-6 since this class is shared with vendor/admin headers too.

## Blockers

1. **Cloudflare D1 free-tier daily row-read quota exhaustion (external, not a code regression).**
   Staging's D1 database (`urmed-staging-db`) hit Cloudflare's free-tier daily row-read limit during this session, causing `/api/catalog` (and dependent product-detail fetches) to return 500 ("...temporarily unavailable" / "Medicine not found"). Confirmed via `wrangler tail` that this is a quota error, not a regression from the redesign — `/api/runtime` and other non-D1-heavy endpoints continue to return 200. Resets at 00:00 UTC daily. Re-verify product grid and medicine-detail-page data rendering visually once the quota resets; the header/layout changes themselves do not depend on catalog data and have been verified independently.
