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

## Screen 05 — Shopping Cart (staging.medby.in, 2026-12-09)
Verified live: heading count equals header badge (units); stepper min 1 (decrease disabled), increase and totals recalculate and persist to storage; remove opens confirmation, "Keep it" keeps the line, "Remove" deletes, Rx notice disappears when the last Rx line is removed, header badge and heading update; last removal shows the empty state with Browse/Upload actions; stale line (fake inventory id from an earlier mock test) was automatically removed with "No longer available and removed: Calpol 650 mg Tablet"; Rx notice lists the Rx item and links to `/customer?section=prescriptions`; summary rows (MRP, Discount, Item Total, GST estimated, At checkout, Estimated Amount) match the sums from existing `groupCustomerCart`; Proceed to Checkout opens `/customer?section=orders` with the cart intact (existing checkout enforces address, prescription selection, server-side price/stock/GST/delivery); no overflow at 390px.
Not verified: multi-pharmacy cart (per-pharmacy summaries and reordering for checkout), price-change notice, PIN change effects on a non-serviceable branch, placing an order from the redesigned entry, 360px.

## Screen 06 — Prescription Upload (staging.medby.in, 2026-12-09)
**Audit result:** upload is two real calls: `POST /api/documents` (purpose=prescription; 8 MB; extension+MIME+magic-byte checks; stored in R2; quota 100 docs/profile; audit event; status content_validated) then `POST /api/prescriptions` (needs vendorId, documentId, patientName, patientAddress, prescriberName, prescribedOn; optional branch, serial, prescriber address, replacePrescriptionId). Prescription statuses: uploaded > under_review > approved / rejected / clarification_required (pharmacist review in `/api/prescriptions/[id]/review`); replace allowed before review or on clarification; withdraw only while "uploaded". Customer documents are fetched only through `GET /api/documents/[id]` (owner or the linked pharmacy's authorised reviewer; private, no-store, CSP sandbox, download audited). Prescriptions attach to a pharmacy (vendor) and are chosen per pharmacy order at checkout; they are not stored on the cart.
**Verified live:** signed-out gate; a forged session is rejected by the server ("sign-in session is invalid or expired").
**Verified in browser with mocked network (UI logic only):** unsupported type, 9 MB file and MIME-mismatch are blocked before upload; drag highlight; second dropped file ignored with explanation; details validation messages; local preview; upload failure shows Failed + Retry; progress bar; success shows "not approved yet", step 2 active, links to status and cart; no overflow at 390px; camera button and collapsible guidelines on mobile.
**Not verified live (needs a signed-in customer):** real upload to storage, stored-file preview (PDF/image), multi-page PDF, replace, withdraw, prescription-to-pharmacy association, pharmacist status transitions, another customer's document access attempt (code path reviewed: owner check in `lib/document-access.ts`), Review & Continue to checkout with an existing approved prescription.

### Screen 06 — real signed-in run (staging, 2026-12-09, test customer `dhatree-customer@dhatree.com`)
Passed live against real storage and APIs: sign-in; page loads with the real pharmacy (Dhatree Staging Pharmacy); drop of a real PNG; details form; Review Prescription & Continue uploaded the file (`/api/documents`) and created the prescription (`/api/prescriptions`); record number returned, status shown as "Under Review" (not approved), step 2 active; stored file previewed through the authenticated document route; another document id (not owned) returned 404; withdraw with confirmation removed the record and the list returned to 0 files (test data cleaned up).
Still unverified: PDF and multi-page PDF preview, replace flow, pharmacist review transitions (needs a pharmacist session), checkout with an approved prescription, 1280/1024/768/360px.
