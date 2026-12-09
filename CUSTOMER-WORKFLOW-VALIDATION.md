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
