# Medby Customer UI — Implementation Tracker

Status values: Not started / In progress / Done / Blocked.

| Page | Component | Status | Files Modified | Functionality Preserved | Tests Executed | Outstanding Issues |
|---|---|---|---|---|---|---|
| Design system | Tokens (color/type/spacing/radius/shadow) | Done | `app/globals.css` `:root` | n/a | tsc, build, visual on staging | `--ink`/`--mint` realigned to spec hex; old token names kept as aliases so untouched CSS elsewhere still resolves |
| Design system | Inter typography swap | Done | `app/layout.tsx` | n/a (visual only) | tsc, build, visual on staging | Kept `--font-manrope`/`--font-jakarta` CSS variable names, both now load Inter, to avoid touching every consumer rule; global effect (incl. vendor/admin) is intentional per user's "same theme everywhere" instruction |
| Design system | Shared `Button`/`Input`/`Card`/`Badge`/`EmptyState`/`ErrorState`/`LoadingState`/`Toast`/`Modal` | Not started | new files under `app/ui/` (TBD) | n/a | — | Deferred to Phase 3+ as those screens are redesigned |
| Design system | `SiteHeader` extraction | Done | `app/site-header.tsx` (new), `app/page.tsx`, `app/medicine-detail-client.tsx` | Must preserve PIN checker, search, nav links, cart badge | tsc, build, visual on staging (homepage + medicine detail) | Standalone "Upload Rx" quick link and literal "Live cart" label removed from medicine-detail page (now generically covered by SiteHeader's Orders/Sign In/Cart icons); Upload Prescription remains reachable via other entry points — recorded as accepted trade-off |
| Homepage `/` | Header | Done | `app/page.tsx`, `app/site-header.tsx`, `app/globals.css` | Search + suggestions + guest add-to-cart (prior session) all unchanged; PIN popover preserved | tsc, build, visual on staging | Mobile burger menu built but not yet screenshot-verified at 390/360px |
| Homepage `/` | Hero | Done | `app/page.tsx`, `app/globals.css` | Search-mode tabs + suggestions + reference-catalog fallback untouched | tsc, build, visual on staging (matches mockup) | — |
| Homepage `/` | Trust section | Done | `app/page.tsx`, `app/globals.css` | n/a (static copy) | tsc, build, visual on staging (matches mockup) | — |
| Homepage `/` | Category section | Done | `app/page.tsx`, `app/globals.css` | Category click → search behavior unchanged | tsc, build, visual on staging (matches mockup) | — |
| Homepage `/` | Product grid/cards | CSS done, visually unverified | `app/page.tsx`, `app/globals.css` | Pricing/discount/availability data unchanged | tsc, build | **Blocked**: staging D1 hit Cloudflare's free-tier daily row-read quota (`D1_ERROR: exceeded daily row read limit`) — `/api/catalog` returns 500 regardless of this redesign; resets at 00:00 UTC. Re-verify product card visuals once it resets. |
| Homepage `/` | How Medby Works | Done | `app/page.tsx`, `app/globals.css` | n/a (static copy) | tsc, build, visual on staging (matches mockup copy; light-mint restyle replaces old dark-navy band to match brief's "avoid dark backgrounds") | — |
| Homepage `/` | Local pharmacies section | Not started | `app/page.tsx` | Link to live marketplace | — | Still on old visual style; copy preserved |
| Medicine detail `/medicines/:id` | Header | Done | `app/medicine-detail-client.tsx` | PIN check, cart link | tsc, build, visual on staging | Shares `SiteHeader` with homepage now; see trade-off noted in Design system row above |
| Medicine detail `/medicines/:id` | Detail layout | Not started | `app/medicine-detail-client.tsx` | Add-to-cart (guest, this session) | — | — |
| Medicine detail `/medicines/:id` | Alternatives table → responsive | Not started | `app/medicine-detail-client.tsx`, `app/globals.css` | Verified/unverified alternative logic unchanged | — | — |
| Prescriptions `/customer?section=prescriptions` | Upload UI (drag-drop, preview, progress) | Not started | `app/prescription-center.tsx` (customer path only) | Pharmacist approval workflow unchanged | — | — |
| Cart/Checkout `/customer?section=orders` | Cart line cards | Not started | `app/live-marketplace.tsx` | Cart/reconciliation logic unchanged | — | — |
| Cart/Checkout `/customer?section=orders` | Checkout step grouping | Not started | `app/live-marketplace.tsx` | Field set, validation, submit payload unchanged | — | — |
| Cart/Checkout `/customer?section=orders` | Payment status states | Not started | `app/live-marketplace.tsx` | Razorpay integration unchanged | — | — |
| Account — Auth | Register/Login/Forgot/Reset/Verify forms | Not started | `app/auth-panel.tsx` | Supabase calls, validation rules unchanged | — | — |
| Account — Dashboard | Sidebar/header/nav | Not started | `app/requirements-portal.tsx` | Guest mode behavior (this session) unchanged | — | — |
| Account — History | Order history list | Not started | `app/customer-order-history.tsx` | Reorder flow unchanged | — | — |
| Account — Addresses | Address book | Not started | `app/customer-address-book.tsx` | CRUD + default-address logic unchanged | — | — |
| Account — Reminders | Refill reminders + safety/consent | Not started | `app/refill-center.tsx`, `app/operations-centers.tsx` | Reminder prep + consent toggles unchanged | — | — |
| Account — Notifications | Notification preferences | Not started | `app/notification-preferences.tsx` | Preference save unchanged | — | — |
| Responsive | 1440/1280/1024/768/390/360 pass | Not started | TBD (CSS only) | n/a | — | Needs screenshot comparison once Phase 2+ lands |
| Validation | tsc / lint / unit / integration / build | Not started | n/a | n/a | — | Run after each phase, not only at the end |

**Legend for "Functionality Preserved"**: this column records what must be re-verified after each row's redesign lands, not a claim that it has been verified yet.
