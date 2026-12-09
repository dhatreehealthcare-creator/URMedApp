# Customer module: end-to-end test report

Audit date: 2026-12-10. Environment: staging.medby.in (Cloudflare Worker + D1 + Supabase Auth), signed in as the synthetic test customer. No real customer funds, no real orders.

## Environment status during the audit (important)
At audit time **every database-backed API on staging returned HTTP 500**. Cloudflare reported on a read-only query: *"Your account has exceeded D1's free tier daily row read limit ... wait until tomorrow (midnight UTC)"* (code 7500). Auth (`/api/runtime`, Supabase) still worked. Consequences: the live journey could not be re-run end to end today; results below are labelled by **how** they were obtained and **when**.

Evidence key: **LIVE** = real staging data/APIs during this project (dates in the per-screen validation docs); **MOCK** = browser-only fetch override (nothing written); **STATIC** = code/test inspection; **BLOCKED** = could not be exercised.

## Automated checks (run today)
| Check | Result |
|---|---|
| `tsc --noEmit` | pass, 0 errors |
| `eslint .` (whole project) | **0 errors**, 29 warnings (was 8 errors; 5 pre-existing text-escaping errors and 1 effect rule fixed this audit) |
| `npm run build` + artifact validation | pass |
| Unit/contract tests (`node --test tests/*.test.mjs`) | 439 tests: **427 pass, 11 fail** (1 other) (same 11 as before this project's customer work; see below) |
| Integration tests / local PostgreSQL tests | **BLOCKED**: no PostgreSQL on this machine (`ECONNREFUSED 127.0.0.1:55432`); also staging DB quota exhausted |
| Payment gateway sandbox | **BLOCKED**: Razorpay keys not configured on staging |

The 11 failures: 7 read admin/vendor/auth files that this work did not touch (`admin-authorization`, `protected-role-routes` x2, `manufacturer-governance`, `vendor-registration-status`, `free-staging-preparation`, plus `admin-sales-report-returns` which needs local PostgreSQL). 4 are customer-side source-text contracts that expect copy removed by the earlier customer redesign (`customer-cart` "Pharmacy groups are checked out as separate orders", `medby-group4` `aria-label="Live cart"`, `production-demo-removal` "Choose your saved address at checkout", `stage1c` `location-control`). All 4 also failed on the pre-work baseline commit. They were **not** edited, to avoid weakening them; owner decision needed (D-06).

## Journey results (Steps 1-11)
| Step | What was verified | Evidence | Gaps |
|---|---|---|---|
| 1 Home | Branding (exact SVG logo), header/nav, search box, category tiles, popular categories, featured carousel from `/api/catalog`, all tiles route to `/search` | LIVE (earlier), STATIC | Hero photo/3D art not used |
| 2 Search | Query, results, 4 filter groups + price slider, sort (price/discount/name), grid/list, pagination logic, no-results, error+retry | LIVE (7 real products); STATIC | Pager untestable with <12 products; facets = top 200 matches |
| 3 Details | Real product, category breadcrumb, qty stepper capped at stock, 7 tabs (clinical text only if reviewed), Add to Cart, Buy Now, PIN change | LIVE | No gallery/ratings/variants |
| 4 Alternatives | Real empty state; filters/sort/cards/comparison on mock pairs; Add to Cart adds a separate line, original kept | LIVE (empty) + MOCK (cards) | Needs real governed alternative pairs |
| 5 Cart | Add/qty/remove+confirm, totals, Rx notice, stale item removed by live revalidation, checkout hand-off | LIVE | Coupons/recommendations not supported |
| 6 Prescription upload | Real PNG uploaded, stored, previewed through authenticated route, submitted, withdrawn; validation of type/size/MIME; progress/retry via mock | LIVE + MOCK | PDF/multi-page, replace not exercised |
| 7 Review status | Real "Under Review" + timeline + view/download; other statuses mocked; other customer's ids not found (404) | LIVE + MOCK | Approval path needs pharmacist login |
| 8 Checkout | Address add (validation messages), edit (no duplicate), selection carried, options enabled/disabled with reasons, Rx gate | LIVE | Out-of-radius address, multi-pharmacy |
| 9 Payment | Hand-off, only real methods shown (Online disabled, COD), Rx gate | LIVE | Gateway flows BLOCKED |
| 10 Review & place | Real data, consent unchecked + enforced (UI and server `consent:false` -> 400), server refusal path with state preserved, no duplicate on repeat clicks | LIVE | **Successful placement BLOCKED** |
| 11 Confirmation | Real not-found/ownership; every status and COD vs paid wording on mock; copy, track, accordion, mobile timeline | LIVE (not-found) + MOCK | Real order, invoice PDF, tracking events BLOCKED |

## Cross-screen consistency (Phase C)
Verified in code and in the live hand-offs: customer identity (profile name/phone) is the same on Checkout/Review/Confirmation; cart lines (inventoryId, quantity, price) are one stored structure used by Cart > Checkout > Payment > Review; PIN is one stored value; checkout choices (address id, delivery method, payment method, prescription id, GST state code) travel in one stored object and are cleared only after the server confirms the order; totals use the same helper on Cart/Checkout/Payment/Review and the server prices the order at placement. Not verified live: that the order stored by the server equals the previews to the paisa (needs a successful order).

## Responsive sweep (Phase E)
Method: real viewport emulation + navigation, measuring horizontal overflow (`scrollWidth > clientWidth`). Page states: loading/empty/error and cart with 2 lines (data APIs were down).
| Width | Routes checked | Overflow |
|---|---|---|
| 360 | 12 customer routes | none |
| 390 | 13 | none |
| 768 | 8 | none |
| 1024 | 8 | none |
| 1280, 1440 | spot-checked earlier in the project (checkout, search, detail, cart) | none seen; **not re-swept** (content is width-capped at 1180px) |

Data-driven layouts at 390px were verified earlier with real or mock data on each screen (see per-screen validation docs). Limitation: a full sweep with populated data could not be repeated because the DB is down.

## Link crawl
10 distinct internal links found in the server-rendered HTML of 13 customer routes; all resolve (no 4xx/5xx). Client-rendered links (product cards) were not crawled.

## Screenshots
Screenshots of every screen (desktop and 390px mobile) were captured in the working session and shown in the per-screen messages; they were **not saved as files in the repository** (the browser tool returns images to the session only).
