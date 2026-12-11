# Customer module: defect tracker

Audit date: 2026-12-10. Severity: Critical (blocks any real use) / High / Medium / Low / Cosmetic. Status: Open, Fixed (in this audit), Needs decision, Blocked.

| ID | Sev | Area | Defect / gap | Status | Next step |
|---|---|---|---|---|---|
| D-01 | **High** | Operations | Staging D1 hit the free-tier **daily row-read limit**; every DB-backed API returned 500 (Cloudflare code 7500). Search/home/cart/checkout calls multiply row reads; exact per-endpoint cost not measured. | Open (mitigated: 30 s search candidate cache, cart revalidation throttle) | Resets at midnight UTC. Measure `rows_read` per endpoint, add indexes/avoid scans, and use a paid D1 plan or Postgres for production |
| D-02 | **High** | Order placement | Real orders cannot be placed on staging: the demo pharmacy has no valid GSTIN and the server (correctly) refuses GST-rated stock. | Blocked (data/config) | Owner to supply a pharmacy GSTIN or approve setting one |
| D-03 | **High** | Payments | Razorpay is not configured on staging (`payments:false`, no webhook secret): online payment, verification, webhook, failure/cancel/expiry, refund and reconciliation are **untested**. | Blocked (config) | Owner to add Razorpay TEST keys + webhook secret |
| D-04 | **High** | Legal | No Terms & Conditions, Privacy Policy or Refund & Return Policy pages/documents exist; the consent checkbox cannot link to them and no policy version is stored. | Needs decision | Owner to supply documents/URLs; then add policy-version consent table |
| D-05 | Medium | Checkout | Legacy order form at `/customer?section=orders` is still reachable and places orders without consent and without the Payment/Review steps. | Needs decision | Retire or redirect it to `/checkout` |
| D-06 | Medium | Tests | 11 unit/contract tests fail. 7 are in admin/vendor/auth/PG/migration areas untouched here; 4 are customer-side source-text contracts for copy removed by the earlier redesign (also failing on the baseline commit). Not edited to avoid weakening. | Needs decision | Owner to approve updating the 4 stale contracts; provide PostgreSQL for the PG test |
| D-07 | Medium | Support | No support channel (phone/email/chat/ticket) exists, so Screen 07 and 11 have no Contact Support button. | Needs decision | Decide channel; then wire order/prescription ids |
| D-08 | Medium | Orders | Order item snapshots have no image/composition/manufacturer; Confirmation shows icons. | Needs decision | Migration proposal in the DB report |
| D-09 | Medium | Product | Mockup elements with no backend capability were omitted: ratings, gallery, pack variants, coupons/offers, Frequently Bought Together, delivery slots, Express delivery, Medby Wallet, UPI QR/UPI-ID panels, Popular Brands, address edit after placement, ETA/SLA. | Needs decision | Prioritise any that are wanted |
| D-10 | Medium | Search | Filter/sort/facet results cover the top 200 relevance matches only (UI notes it). | Open | Move filters into SQL if full-catalogue filtering is needed |
| D-11 | Low | Navigation | Header "Medicines" went to the homepage anchor; "Offers" went to the homepage though no offers exist. | **Fixed** | "Medicines" -> `/search`; "Offers" -> `/search?sort=discount_desc` |
| D-12 | Low | Cart | Items added from the Home carousel lacked image/manufacturer/composition and Home cards showed no product image. | **Fixed** | Home now stores and shows them |
| D-13 | Low | Code quality | 8 ESLint errors (unescaped quotes, an effect rule) across 5 files. | **Fixed** | Project lint now 0 errors, 29 warnings |
| D-14 | Low | Bug | Lost backslash made the GST state-code pattern reject all values (found in Screen 10 testing). | **Fixed** earlier, regression test added | none |
| D-15 | Low | Webhook | `POST /api/webhooks/razorpay` returns 500 instead of an explicit 401/503 when its secret is missing. | Open | Return explicit status |
| D-16 | Low | Checkout | GST place-of-supply defaults to "36" (editable), inherited from the legacy flow. | Open | Derive from the delivery address state when addresses carry a state |
| D-17 | Low | UI | `<img>` used instead of an optimised image component (12 lint warnings); acceptable with unoptimised static hosting. | Open | Optional |
| D-18 | Low | Code reuse | Session/auth effect copied across ~9 screens; mobile bottom nav copied per page; live revalidation duplicated in Cart/Review; legacy `live-marketplace.tsx` keeps its own cart-line code. | Open | Extract shared hook/component |
| D-19 | Low | Orders | New confirmation screen has no Cancel action (exists in the legacy order history; API returns `canCancel`). | Open | Decide whether to expose |
| D-20 | Low | Security | No malware scan on prescription uploads (type/signature validation only). | Needs decision | Decide scanner |
| D-21 | Medium | Architecture | Cart is browser-local only (no sync across devices, no server record before ordering). | Needs decision | Server cart only if required |
| D-22 | Medium | Security | Customer-vs-vendor/admin API authorization could not be re-verified today (DB outage). | Blocked | Re-run after quota reset |
| D-23 | Cosmetic | UI | Home hero SVG illustration (not photo); category tiles use line icons (not 3D art). | Open | Provide assets |
| D-24 | Low | Test coverage | Responsive sweep covered 360/390/768/1024 on 13 routes with data APIs down; 1280/1440 not re-swept; link crawl covers server-rendered links only; screenshots not saved as files. | Open | Re-run with data after reset; add Playwright suite |

Counts: Critical 0, High 4 (D-01 to D-04), Medium 8, Low 11, Cosmetic 1 (24 total). Fixed: D-11, D-12, D-13 in this audit and D-14 earlier.
