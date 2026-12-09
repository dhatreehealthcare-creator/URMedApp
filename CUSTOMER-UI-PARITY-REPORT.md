# Customer module: UI parity and consistency report

Audit date: 2026-12-10. Method: each screen was compared with its approved mockup during implementation (screenshots in the working session) and re-checked today for global consistency by code inspection plus a width sweep. Per-screen deviations are recorded in `CUSTOMER-SCREEN-PARITY-REPORT.md`; this report summarises them and the cross-screen findings. No pixel-diff tooling was used, so **no screen is claimed pixel-perfect**.

## Global consistency
| Item | Finding |
|---|---|
| Logo | One component (`BrandLogo`) renders the original `/medby-primary.svg` (reversed/on-dark variants for dark surfaces). Never recreated in CSS/text. |
| Header / nav | One shared `SiteHeader` on all 11 screens; mobile uses the same burger + delivery row. Header "Medicines" and "Offers" links fixed today (now `/search`, `/search?sort=discount_desc`). |
| Bottom nav (mobile) | Same 5 items on every screen, but **copy-pasted per page** (about 9 copies); recommend extracting one component (Low). |
| Typography | Plus Jakarta Sans, self-hosted from `/public/fonts` (the mockup spec said Inter; the owner asked for a global font change on 2026-12-09). Loads on staging (verified). One tokenised variable (`--font-app`). |
| Colours | Tokens used: primary `#087F5B`, navy `#102A43`, mint `#E8F5EF`, page `#F6F9F8`, warning `#D97706`. Status tones (green/amber/red/blue) consistent across prescription, payment, order badges. |
| Buttons / cards / radii / shadows | Shared classes (`ct-btn`, `pu-continue`, `co-card`, `sr-card`...). Radius 8-16px, one shadow family. Minor drift: three different primary-CTA class names for visually identical buttons (Low). |
| Icons | `lucide-react` only; no emoji or Unicode glyph icons (grep clean). Rx mark is styled text "Rx". No bespoke SVG icon sprite or central icon map was created (mapping is per file import) - deviation from "centralised icon library" (Low). |
| Progress indicator | One reusable `ProgressSteps` for Prescription (Upload/Review/Continue) and Checkout (Delivery/Payment/Review). |
| Loading / empty / error states | Present on Search, Details, Alternatives, Cart, Prescription Upload/Status, Checkout, Payment, Review, Confirmation (skeleton or message, Retry where relevant). |
| Responsive | No horizontal overflow at 360/390/768/1024 on any customer route (see end-to-end report). Mobile layouts are purpose-built (drawers, accordions, sticky bars, vertical timeline), not shrunken desktop. |
| Accessibility basics | Radio groups use real inputs with visible focus rings; dialogs have `role="dialog"`/`aria-modal`; tabs use `role="tablist"`; accordions use `aria-expanded`. No automated a11y audit (axe) was run. |

## Per-screen summary against the mockups
| Screen | Matches | Intentional differences (capability-driven) |
|---|---|---|
| 01 Home | layout, hero search + upload card, tiles, popular categories, carousel, benefits strip, mobile bottom nav | hero SVG illustration instead of photo; line icons instead of 3D art; benefit copy limited to supported claims (no "free above Rs 499") |
| 02 Search | breadcrumb, filter card, sort, grid/list, pager, mobile list + filter drawer | no ratings/Bestseller; Category = dosage form, Brand = manufacturer; no Popular filter |
| 03 Details | 3-column hero, purchase card, tabs, spec panel, alternatives row | no gallery, wishlist, ratings, second pack tile, delivery date; "GST applies" wording |
| 04 Alternatives | summary card, filters, cards, comparison table, "How alternatives work" | no Popular Brands filter/sort; grid instead of carousel |
| 05 Cart | lines, qty, remove, Rx panel, summary, trust row, mobile | no offers/FBT; delivery charge "At checkout"; mobile controls under price |
| 06 Prescription Upload | dropzone, file list, guidelines, important, safe panels, mobile | 8 MB / one file (real limits); details card + pharmacy picker added (required by backend) |
| 07 Review Status | status card, timeline, details, next steps, order card | no ETA/SLA, no Contact Support button, single file |
| 08 Checkout | address cards, options, summary, Rx notice, sticky mobile CTA | three real delivery methods (no Express), no slots/offers |
| 09 Payment | method cards, method panel, summary, trust row | only Online + COD; no QR/UPI-ID/card/bank/wallet panels |
| 10 Review | address, payment, Rx, items, summary, consent, trust | no Applied Offer; policy names are plain text (no policy pages exist) |
| 11 Confirmation | hero, ID card + Copy, timeline, Rx panel, items, address, payment, summary, actions | Edit address omitted; no Need Help button; Track Order opens recorded updates |

## Findings
- **Cosmetic/Low:** hero illustration and category art differ from the mockups; three CTA class names; bottom nav duplicated.
- **Medium (product):** mockup elements with no backend capability were omitted (ratings, offers, wallet, QR, slots, support). These need product decisions, not UI work (D-09).
- **Verification limit:** staging has no product images and only one pharmacy, so image-heavy layouts (galleries, cards with real pack shots) were not seen with real assets.
