# Customer workflow validation

## Screen 02 — Search & Results (staging.medby.in, 2026-12-09)
Verified live (scripted in the browser against the real `/api/catalog`):
- Search term in URL -> heading + real total; empty term lists all medicines (7 on staging).
- Category (dosage form) filter: 7 -> 5 results, URL updated (`?dosageForm=Tablet`).
- Category + Prescription together: 1 result (AND across groups).
- Clear All resets results and URL. Availability "Out of Stock" -> 1 result, button disabled "Out of stock".
- Sort: price low-high (₹7, ₹11, ₹13.50) and high-low (Ref ₹120, ₹88, ₹60) change real order.
- Grid/List toggle, no-results state, Add to Cart (cart count 2 -> 3, toast with View cart link), mobile Filters drawer (5 sections, "Show N results", closes), no horizontal overflow at 390px.
Not verified live: pagination controls (needs >12 results), PIN-filtered results, error/Retry state (UI code only), 360px.

## Screen 03 — Medicine Details (staging.medby.in, 2026-12-09)
Verified live on `/medicines/4`: payload (category "Synthetic Testing", stock 420), qty +/- (1->3->2, reset 1), all 7 tabs select and show reviewed content or the not-reviewed message, Add to Cart (cart 3 -> 4, toast, label "Added to Cart"), Buy Now (adds qty, navigates to `/customer?section=orders`, cart 4 -> 5), PIN shown with Change popover, delivery line from real branch data ("Delivery available from Dhatree Staging Pharmacy · about 45 min"), unknown id -> API 404 / "Medicine not found" state, no horizontal overflow at 390px.
Not verified live: alternative cards with data (all demo products return 0 exact matches; 6 non-equivalent shown), out-of-stock and PIN-unserviceable detail states, error/Retry UI, Rx-required product purchase flow.

## Screen 04 — Medicine Alternatives (staging.medby.in, 2026-12-09)
Real data: `/medicines/4/alternatives` loads (breadcrumb with category, composition/dosage tiles); staging has 0 exact-match alternatives, so the real empty state ("No exact-match alternatives yet", back button) and the "6 similar-looking medicines excluded" note were verified.
Mock-fed (in-browser fetch override, nothing written to staging): All (4)/Lower Price (2) counts from backend `percentVsBaseline`; Lower Price shows only the 2 cheaper; sort low-high / high-low / A-Z reorder cards; out-of-stock card disabled; link-review-pending label; comparison table includes the selected medicine + shown alternatives with price and price-per-unit; Add to Cart adds a separate cart line and keeps the original product (cart 1 -> 2 lines); mobile 390px layout, no overflow.
Not verified: real alternatives from the DB, Rx-required alternative checkout, error/Retry UI, 360px, other widths.
