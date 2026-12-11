# Final dead code cleanup — 11 December 2026

Method: an import graph from every page, API route, worker and script, plus a search for run-time and test references.

## Removed

| Item | Why safe |
|---|---|
| `app/chatgpt-auth.ts` | template leftover; imported by nothing |
| `app/vendor-dashboard.module.css` | imported by nothing |
| `examples/` (D1 sample app) | not part of the build; referenced by nothing |
| `public/file.svg`, `globe.svg`, `window.svg` | template images; referenced by nothing |
| `GET /api/vendor/inventory/summary` | no screen, test or job; superseded by `/api/vendor/inventory/list` |
| 721 rules (245 classes) in `app/globals.css`, 76 KB (20%) | no source file mentions the class, including run-time built names. 156 page views before and after had identical computed styles on every element |
| Four summary cards in "Returns & stock tools" | duplicated, with different definitions, figures shown correctly elsewhere |
| A second stored-time parser (`storedInstant`) | merged into `lib/india-time.ts` |

## Kept on purpose

| Item | Why |
|---|---|
| Accounting (GL) code and APIs | needed when accounting is switched on; not to be changed now |
| `GET /api/vendor/reports/summary`, analytics page code | vendor decision D4 is still open |
| `GET /api/vendor/orders`, catalogue `composition`/`pack`/`alternatives`, `customer/receivables` | tests depend on them |
| `db/d1-compat.ts`, `db/index.ts`, `lib/dosage-forms.ts` | used by tests and database tooling |
| Small unused exports and constants (for example in `lib/vendor-inventory-alerts.ts`, `lib/procurement-gst.ts`, `db/pg-types.ts`) | harmless; several sit in payment or tax code |
| `pg-cloudflare` package | not imported directly, but required by `pg` on Cloudflare |
| All migrations, data, audit and compliance records | never in scope |
| Older audit documents in the root and `docs/audit/` | history; the `FINAL-*` documents supersede them where they differ |
