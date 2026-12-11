# Customer screen check: module audit, 11 December 2026

No approved screen was redesigned. Changes visible to customers: the account links now open the right section, the old in-account shop is gone, and Pill Reminders shows whether notifications are on.

All pages load without layout problems at six widths (`CUSTOMER-RESPONSIVE-VALIDATION.md`). The pages were **not** re-compared pixel by pixel with the mockups in this audit; the earlier comparison below still applies.

---

# Earlier report

# CUSTOMER-SCREEN-PARITY-REPORT.md

Gap audit comparing the three new customer mockup boards (shopping/registration board, 17-panel journey board, detail-screens board) against the ACTUAL current implementation. This supersedes nothing from the prior `MEDBY-UI-*` retokening pass (see `MEDBY-UI-SESSION-HANDOFF.md`) — that pass applied color/spacing tokens to the existing structure but did not build the step-indicator registration/OTP/checkout flows or the account sidebar shown in these new mockups. No code has been changed in this pass.

| Screen | Mockup ref | Current component/route | Current structure (brief) | Gap | Notes |
|---|---|---|---|---|---|
| Homepage desktop | Board1/Board2 panel1/Board3 | `app/page.tsx` + `app/site-header.tsx` | Logo, "Deliver to" pill, search, Orders/Cart/Sign In, `All Categories` bar, hero, trust row, category tiles, product grid — already retokened to mint/emerald | Cosmetic | Closest to parity already. No "Sign In" dropdown menu (Sign In/Register/My Account/My Orders/Pill Reminders) exists — header "Sign In" is a static link, not a menu. |
| Homepage mobile | Board1/Board2 panel2/Board3 | same, responsive CSS | Hamburger nav exists per tracker but "not yet screenshot-verified at 390/360px" | Cosmetic | Needs mobile screenshot verification; "Shop by Category" 3-tile mobile row not confirmed present. |
| Register – combined form | Board1 panel2, Board2 panels 3+5 (2-step: phone+OTP, then email+password+confirm) | `app/auth-panel.tsx` (`mode==="register"`) | ONE single form: Name, 10-digit Phone, Email, Password, Confirm Password, single "Register and verify email" submit. Supabase `signUp` creates the account immediately from this one form. Phone OTP is a SEPARATE post-signup step gated behind email verification (see `verifyOtp`/`sendCustomerPhoneVerification`, which requires `profile.emailVerified` first). | **Structural — and a real backend-order mismatch** | The mockups show phone+OTP verified BEFORE email/password is collected. The real app requires the opposite order: account created via email+password first, email verified, THEN phone OTP. Visually restyling into "steps" is fine; re-ordering the steps to match the mockup would invert an actual enforced business rule. See Decisions doc #1. |
| OTP verification (6-box input, resend countdown) | Board1 panel3, Board2 panel4 | `app/auth-panel.tsx` (`verifyOtp`/`confirmCustomerPhoneVerification`) | Plain single `<input maxLength={6}>` text box, no 6-box split UI, no visible resend countdown timer (resend is just "Send OTP" button again, no cooldown) | Structural (visual only — the underlying call is real) | Safe, UI-only rebuild: 6 separate boxes bound to one OTP string, add a client-side resend cooldown display. No API change needed. |
| Registration success screen | Board2 panel6 | none — `auth-panel.tsx` just shows `SAFE_EMAIL_REGISTRATION_NOTICE` message inline, no dedicated success screen/route | Structural | Missing screen. Can be added as a presentational state (no new API) shown after `signUp` returns without a session. |
| Login | Board1 panel4, Board2 panel7 | `app/auth-panel.tsx` (`mode==="login"`) and the dedicated `app/customer/login` → `AccountAccessPage` | Email + Password + submit; email-not-confirmed case resends verification and redirects to a dedicated `/customer/verification-pending` page (not an inline side panel) | Cosmetic–Structural | Verified-email gate logic is real and must stay; mockup's inline "Email Verification Required" side panel vs the real separate route is a presentation choice, not a capability gap — can be reproduced as a conditional panel without touching the redirect logic. |
| Forgot / Reset password | Board1/Board2 (implied by "Forgot Password?" link) | `app/customer/forgot-password`, `app/customer/reset-password` → `AccountAccessPage` | Real, working, dedicated pages already exist (`requestRecovery`, `resetPassword`) | Cosmetic | Already functionally correct; just needs the visual pass. |
| Search & listing (desktop/mobile) | Board2 panel8, Board3 search panels | `app/page.tsx` search results + `app/medicine-detail-client.tsx` | Real catalog search exists; filters (category/brand checkboxes) not confirmed present in current search UI | Needs verification | Did not find a dedicated filter sidebar component in the files reviewed — flag for implementation-phase code read before assuming it's missing. |
| Product details | Board2 panel9, Board3 | `app/medicine-detail-client.tsx` | Real composition/manufacturer/dosage/alternatives data, already retokened | Cosmetic | Close to parity. |
| Prescription upload | Board2 panel10, Board3 | `app/prescription-center.tsx` | Real upload/camera/preview/pharmacist-review workflow; tracker confirms "tokens aligned, structure preserved" — JSX not rebuilt into the mockup's drag-drop dashed-box + file-row-with-eye/trash layout | Structural (visual only) | Safe UI-only rebuild: wrap existing upload handler in the mockup's drop-zone visual, keep all validation/limits/review logic untouched. |
| Cart desktop/mobile | Board2 panel11, Board3 | `app/live-marketplace.tsx` + `app/customer-cart.module.css` | Real cart lines, already card-based per tracker; table-style desktop layout (Item/Price/Quantity/Total columns) from Board3 not confirmed built | Cosmetic | Close; may need a desktop-specific table variant. |
| Checkout — Address/Details step | Board1 "Address" step, Board2 panel12 | `app/live-marketplace.tsx` `.checkout-step` #1 → `CustomerAddressBook` | Real Name/Phone/Address/Latitude/Longitude fields exist inside the address book component; no map-preview panel or "Use Current Location" button confirmed | Structural (visual) + 1 functional question | Need to check `customer-address-book.tsx` for existing geolocation capture (browser `navigator.geolocation`) before claiming "Use Current Location" needs to be built new vs already exists. |
| Checkout — Delivery step | Board1 "Delivery" step, Board2 panel13 | `app/live-marketplace.tsx` `.checkout-step` #2 (combined with Payment) | Real delivery options are **three**: `pickup` / `pharmacy` / `urmed` (home delivery via Medby logistics), not the mockup's binary Home Delivery vs Pharmacy Pickup | **Structural — real business rule gap** | Do not collapse to 2 options to match the mockup; this would hide a real fulfilment mode. See Decisions doc #2. Also current code groups Delivery+Payment into ONE step, not two separate steps/screens like the mockups. |
| Checkout — Payment step | Board1 "Delivery" step (bottom), Board2 panel14 | same `.checkout-step` #2 | Real payment options: `online` / `cod` — matches mockup's "Online Payment / Cash on Delivery" conceptually | Cosmetic | Can visually split into its own step card without backend change. |
| Order confirmation | Board1, Board2 panel15 | real order creation response exists (`placeOrder`) but no dedicated success screen/route found yet — likely rendered inline as a message, not a distinct "Order Placed Successfully!" screen | Needs verification | Confirm in implementation phase whether a confirmation state already exists in `live-marketplace.tsx` before building new. |
| Purchase history | Board1 ("My Purchases" w/ left sidebar + Order ID/Date/Items/Amount/Fulfilment/Status/Action table + "All Orders / Prescription Orders" tabs), Board2 panel16 (card list + "All/Completed/In Progress" tabs) | `app/customer-order-history.tsx` + `.module.css` | Real data: search, status/payment/delivery filters, pagination, per-order `prescriptionStatus` field, cancel/refund/invoice download — already card-based per tracker | Cosmetic for the table/card itself; **structural for the surrounding shell** | The filter set is richer than the mockup (status+payment+delivery vs the mockup's simple All/Completed/In-Progress tabs) — do not remove existing filters to match the simpler mockup tab set; add the tabs as a convenience view on top of real filters. No distinct "Prescription Orders" tab exists but `prescriptionStatus` data is available to build one from. |
| Pill reminders | Board1 (left-sidebar layout, Drug Name/Reminder Date/Action table, manual "+ Add Reminder", pencil+trash), Board2 panel17 (list rows, "+ Add Reminder", pencil+trash) | `app/refill-center.tsx` | **Real system is an auto-generated REFILL reminder tied to actual past orders** (`medicineName`, `dueDate` computed from `daysSupply` + `sourceOrderNumber`), with `confirm` / `snooze` / `cancel` actions only. There is NO freeform "create a reminder for any drug name + any date" capability, and NO edit (pencil) action — only confirm/snooze/cancel. | **Structural — real business-rule gap, not just visual** | The mockup's manual "+Add Reminder" with arbitrary drug name and a pencil-edit action does not exist in the real system and must NOT be fabricated (explicit brief restriction: "do not invent recurrence, notification schedules... automatically substitute medicines" and general "preserve reminder processing"). See Decisions doc #3 — this needs a product decision before implementation. |
| Account shell (left sidebar: My Account/My Purchases/My Addresses/Pill Reminders/Change Password/Logout) | Board1 (both desktop panels), implied in Board2 | `app/requirements-portal.tsx` `CustomerPortal`, flat nav array `customer: [account, orders, prescriptions, history, reminders]` | Flat 5-item nav (no icon-only sidebar avatar header, no separate "My Addresses" section, no separate "Change Password" section — vendor has `changePassword` as its own `VendorSection`, customer does not) | **Structural** | This is the single biggest shell-level gap. The existing `.requirements-sidebar`/`.vendor-main-header` shell is explicitly SHARED 1:1 with the vendor portal (`darkSidebar`/`cleanHeader` both true for both roles per the prior session's decision #3) — any structural sidebar change here risks the vendor portal the user explicitly told us not to touch again. See Decisions doc #4. |
| Address book | not a distinct mockup panel but referenced via "My Addresses" nav item | `app/customer-address-book.tsx` | Real CRUD + default-address logic, already card-grid structured | Cosmetic | Needs to be exposed as its own account-sidebar entry if the sidebar is restructured (see shell gap above). |

## Summary of gap severity

- **Cosmetic only (safe, straightforward)**: homepage, product details, cart, login form fields, forgot/reset password, payment step fields, purchase-history table/cards, address book fields.
- **Structural but UI-only (safe to rebuild, no backend risk)**: OTP 6-box input + resend timer, prescription upload drop-zone visual, registration success screen, checkout step count/grouping (as long as the real field set and validation order are preserved), splitting delivery/payment into separate step cards.
- **Structural with a real backend/business-rule constraint (requires a documented decision, not guessing)**: registration step ORDER (email-first vs phone-first), delivery method count (3 real options vs mockup's 2), pill reminders (auto-generated refill system vs mockup's manual CRUD), and the account sidebar shell (shared with vendor portal).

## Screen 02 — Search & Results parity (2026-12-09)

Matches mockup: breadcrumb (home icon > Search Results), "Search Results for “term” (N products found)" with backend total, 228px filter card (Category, Brand, Price Range dual slider, Availability, Prescription, Clear All, collapsible), sort select, grid/list toggle, 4-column card grid, round numeric pager with ellipsis, mobile list rows with "Add", Filters/Sort/view row, bottom nav.

Remaining differences:
- Product images: staging catalogue has no image URLs, so a pill-icon placeholder shows instead of pack shots (cards render `imageUrl` when present).
- No star ratings and no "Bestseller" badge: no such data exists, intentionally omitted.
- "Category" facet = dosage form (Tablet/Syrup...), "Brand" facet = manufacturer; real fields, mockup shows brand names such as Crocin.
- Header search button is still the text "Search" button shared with Screen 01 (mockup shows icon only).
- Product info line shows pack only; strength is part of product name in current data.

## Screen 03 — Medicine Details parity (2026-12-09)
Matches: breadcrumb (Home > Medicines > Category > Product), 3-column hero (image / info / purchase card), tags, feature tiles, purchase card (price, MRP, discount, pack tile, qty stepper, Add to Cart, Buy Now, deliver-to + Change), 7-tab bar with accessible tablist, "About this Medicine" + mint spec panel, Alternative Medicines (Same Composition) card row, mobile stacked layout.
Intentional differences (no backing data / rules):
- No thumbnails/gallery dots, wishlist heart: one image URL per product.
- No star rating, review count or "100K+ bought": no data.
- No second pack-size tile: no pack-variant relationship exists; only the real current pack is shown.
- No "Get it by Tomorrow" date, no "Free delivery above ₹499": no ETA-date or threshold in backend; real ETA minutes shown when mapped.
- Tax line reads "GST x% applies as per product" instead of "Inclusive of all taxes" (inclusivity not stated by the backend).
- Feature tiles: Prescription status (real), Licensed Pharmacy, Clinical review status (real) replace "Genuine / Pharmacist Reviewed".
- "View All Alternatives" omitted: Screen 04 route not built.
- Tab content uses only reviewed clinical fields; unreviewed sections show an explicit "not yet reviewed" message (no generated medical text).

## Screen 04 — Alternatives parity (2026-12-09)
Matches: breadcrumb to "Alternatives", selected-medicine card with composition/dosage tiles, "Alternative Medicines (Same Composition)" heading + description, filter chips with counts, sort select, 4-column card grid (rows on mobile), Quick Comparison table (selected column highlighted) and mint "How Alternatives Work?" panel.
Intentional differences:
- **Popular Brands filter and Popularity sort omitted**: no popularity/ranking data exists.
- No star ratings, review counts or image gallery (no data).
- Carousel arrows/dots omitted; cards wrap in a grid instead (no truncation of valid alternatives).
- Info icon next to heading omitted; explanation is in the description and the panel.
- "Learn more about generic & branded medicines" link omitted (no content page).
- Table row "Price per Tablet" is labelled "Price per Unit" (units can be tablets, ml, etc.).

## Screen 05 — Cart parity (2026-12-09)
Matches: breadcrumb, "My Cart (N items)", line cards (image, name, OTC/Rx tag, manufacturer, composition | form, pack, price, MRP, % OFF, stock, stepper, trash), Prescription Required panel with upload action, Order Summary card with mint payable row, Proceed to Checkout, deliver-to card with Change, trust row, mobile bottom nav with Cart tab.
Intentional differences:
- **Available Offers / coupon panel omitted** and **Frequently Bought Together omitted**: no coupon or recommendation capability exists in the app. Nothing faked.
- **Delivery Charges shows "At checkout"; "Estimated delivery 1-2 days" omitted:** the charge depends on the delivery method chosen at checkout and is set server-side; no ETA data in the cart.
- **Summary adds a "GST (estimated)" row and the total is labelled "Estimated Amount"**: the backend adds GST on top of the sale price, so the cart shows it instead of an unqualified "Payable Amount".
- Mobile quantity/remove controls sit on a row under the price (the mockup's side placement left the name column ~130px wide).
- Product images appear only for lines added after this release (older stored lines show a pill icon).
- "Secure Payments / Reliable Delivery / Genuine Medicines" copy rewritten to statements the app can back up.

## Screen 06 — Prescription Upload parity (2026-12-09)
Matches: breadcrumb (Home > Cart > Prescription Upload), Rx mark + heading + subtitle, 3-step progress (Upload active; Review becomes active after submit), dashed drag-and-drop area with Browse Files and supported-format line, "Uploaded Files (N)" cards with file-type icon, name, status badge, preview eye and delete, Guidelines / Important / Your Data is Safe panels, Back to Cart and "Review Prescription & Continue", mobile "Tap to upload", collapsible guidelines and stacked CTA with Cart tab nav.
Differences (all driven by real rules):
- **Limits shown are the real ones: 8 MB per file, JPG/PNG/PDF, one document per prescription** (mockup showed 10 MB and 5 files). The backend stores one document per prescription record; there is no multi-file attachment model.
- **A "Prescription details" card and a pharmacy selector were added** under the file list: the backend requires pharmacy, patient name/address, doctor name and prescription date to create a prescription. They appear only after a file is added.
- File size is not stored per prescription, so submitted prescriptions show number, pharmacy and date instead of size/"Uploaded just now".
- "Your Data is Safe" text states only what is enforced: owner/pharmacist-only access and logged access. No encryption claim is made.
- Status shown is the real backend status (Pending review / Under review / Clearer copy required / Approved / Rejected); "Uploaded" badge appears only after storage confirms.

## Screen 07 — Prescription Review Status parity (2026-12-09)
Matches: breadcrumb (Home > Orders > Prescription Review), Rx heading and subtitle, status card with hourglass/check/cross/help icon and tone, 3-step timeline, Prescription Details card (thumbnail, ID, uploaded on, files, View Files, Download), What Happens Next, review-time panel, Related Order, Need Help, Back to Cart and Continue Shopping/Continue to Checkout, mobile accordions and Cart-tab bottom nav.
Differences (driven by real data/rules):
- **No "Estimated Review Time: 30 minutes – 4 hours"**: no review SLA exists in the backend. The panel (shown only while a decision is pending) says it is awaiting pharmacist review and that Medby does not promise a time.
- **No "Contact Support" button**: the app has no support channel or contact configuration; the Need Help panel shows pharmacy context and the prescription number to quote. Needs a product decision (support phone/email/chat).
- **Files = 1 file**: backend model is one document per prescription; "View Files" navigation between attachments is therefore a single file. Earlier replaced copies are not retrievable.
- **Timeline uses only real timestamps**: uploaded (`createdAt`), review start (`reviewStartedAt` when present), decision (`reviewedAt`). The backend labels both `uploaded` and `under_review` as "Under Review"; the step subtitle distinguishes "Waiting for pharmacist" from "In progress".
- Clarification and rejected show the real pharmacist message/reason; clarification offers the existing replace flow, rejected offers a new upload (the existing workflow has no re-open of a rejected record).
- Related Order shows order number, status, items and payable amount from `/api/orders`, or a clear "no order linked yet" state.

## Screen 08 — Checkout parity (2026-12-09)
Matches: breadcrumb (Home > Cart > Checkout), lock icon heading + subtitle, 3-step progress (Delivery active), Delivery Address card with radio cards, Default tag, Edit and Add New Address, Delivery Options cards with fees, Order Summary with View Items and mint payable row, Important/prescription notice, trust row, Back to Cart, Continue to Payment, mobile sticky payable + CTA and Cart-tab nav.
Differences (driven by real rules):
- **Delivery options are the three real ones** (Medby Delivery ₹39, Pharmacy Delivery ₹25, Pharmacy Pickup free), not Standard/Express. There is no express delivery and no "1–2 days" estimate in the backend. Options the selected pharmacy cannot offer are shown disabled with the reason.
- **Preferred Delivery Slot omitted**: no slot capability exists in the backend. **Available Offers omitted**: no coupon/offer support exists. Neither is faked.
- **Addresses have a label, one free-text address and a map pin** (latitude/longitude) plus a default flag; there is no per-address name, phone or PIN field. The recipient phone shown is the account phone. Add/Edit form therefore uses label, address and map pin (GPS or coordinates), matching the existing address contract.
- Summary shows "GST (estimated)" and "Estimated Amount" (GST is added on top; final totals are computed by the order API). Delivery charge shown is the same function the order API charges.
- Trust copy limited to supported statements.

## Screen 09 — Payment parity (2026-12-09)
Matches: breadcrumb (Home > Cart > Checkout > Payment), wallet-icon heading + subtitle, progress (Delivery done, Payment active), Select Payment Method radio cards, selected-method panel, order summary with mint payable row, Prescription Order notice, trust row, Back to Delivery and pay button, mobile collapsible summary + sticky pay bar and Cart-tab nav.
Differences (driven by real capability):
- **Only two methods are shown, Online Payment and COD.** Razorpay's secure page offers UPI, cards, net banking and wallets; Medby does not render its own UPI/QR/card/bank forms and has no Medby Wallet. No fake QR, UPI ID box, card form, bank list or ₹500 wallet balance.
- **Online Payment is disabled with a reason** when the Razorpay integration is not enabled (as on staging).
- **No Applied Offers panel**: no coupon system exists.
- **Trust row rewritten to supported statements** (server-verified payments, card details only on Razorpay's page, repeat clicks reuse the same order). No PCI-DSS or "instant confirmation" claim.
- **Order is created when the customer pays/places** (existing architecture reserves stock first); "Review & Place Order" (step 3) is not a separate screen yet: the button label is "Pay ₹X & Continue" (online) or "Place Order · ₹X" (COD). Screen 10 not built.
- A "GST state code" field remains (existing order API requires place of supply).

## Screen 10 — Review & Place Order parity (2026-12-10)
Matches: breadcrumb (Home > Cart > Checkout > Review & Place Order), heading + subtitle, 3-step progress (two done, Review active), Delivery Address card with Edit, Payment Method card with Edit, Prescription card with status and View (only for prescription carts), Order Items (image slot, name, Rx tag, manufacturer/pack, qty, line price), Order Summary with mint total row, prescription-order notice, consent checkbox (unchecked), trust row, Back to Payment, Place Order, mobile accordions + sticky Place Order bar.
Differences:
- **No Applied Offer card**: no coupon system. **Payment card shows only Online Payment or COD** (no UPI/Google Pay line: Razorpay's page decides the instrument).
- **Policy links are plain text**: the app has no Terms, Privacy or Refund policy pages; none were invented. A visible note says so.
- Item rows show the manufacturer when the cart line has it (lines added before the cart redesign have none).
- Summary shows "GST (estimated)" and "Estimated Amount"; the order API's totals are authoritative.
- Trust row uses supported statements (no 24x7-support claim: no support channel exists).

## Screen 11 — Order Confirmation & Tracking parity (2026-12-10)
Matches: breadcrumb (Home > Orders > Order Confirmation), check icon + "Order Placed Successfully!" + message, Order ID card with Copy and placed date/time, Order Status & Tracking 5-step timeline with Prescription Verification panel and View Prescription, Order Items, Delivery Details, Payment Details with status badge, Order Summary with mint total row, Continue Shopping / Download Invoice / Track Order, mobile vertical timeline and Orders-tab nav.
Differences (driven by real capability):
- **"Order Placed Successfully!" appears only right after placement** (`?placed=1`, after the server confirmed). Opening an older order shows "Order Details"; a cancelled order shows "Order Cancelled" with an exception panel instead of the normal timeline.
- **Timeline uses the real status model:** Processing carries "(Pharmacist review)" only while the prescription review is pending; timestamps appear only where `delivery_events` has them (otherwise "Completed"). Pickup orders say Ready for Pickup / Collected.
- **Edit on Delivery Details omitted:** there is no order-address-edit capability, so the address is read-only.
- **"Need Help?" shows guidance without a button:** no support channel exists (no phone/email/chat/ticket integration), so no non-functional button.
- **Track Order opens the recorded status updates**; no courier/live tracking integration exists.
- **Download Invoice** uses the existing GST invoice download; disabled with "Invoice not ready" until the pharmacy issues it.
- **Total label:** "Total Paid" only when verified paid; COD shows "Amount Payable".
- Items show name, batch, unit price, GST and line total from the stored snapshot; product images are not stored on order items, so an icon is shown.
