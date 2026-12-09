# CUSTOMER-UI-DECISIONS-AND-BLOCKERS.md

Decisions and open blockers for the new customer UI/UX pass (mockup boards: shopping/registration board, 17-panel journey board, detail-screens board), found by reading the actual code — not guessed. Each item states what the code does today and the safest interpretation per the brief's explicit restriction: never invent recurrence, notification schedules, verification rules, fees or medicine data; never fabricate missing backend capability.

## B1 — Registration step order: phone-OTP-first (mockup) vs email-first (real app)

**Found in code** (`app/auth-panel.tsx`): registration is one combined form (Name, 10-digit Phone, Email, Password, Confirm Password) submitted together via Supabase `signUp`. Phone OTP verification (`sendCustomerPhoneVerification` / `confirmCustomerPhoneVerification`) is a SEPARATE step that only becomes available AFTER email verification completes (`if (profile?.role !== "customer" || !profile.emailVerified) throw new Error(...)`). This is an enforced server-side/provider-side order, not a UI choice.

The mockups show the opposite order: Step 1 collects phone and sends/verifies an OTP, Step 2 (afterward) collects email/password.

**Decision needed**: Re-ordering the visible steps to match the mockup would require moving phone verification before email verification, which contradicts the enforced rule above and would need either a backend change (out of scope for a UI assignment and explicitly restricted — "do not add or change... business logic merely to achieve a visual match") or silently hiding/disabling the real verified-email gate.

**User decision (2026-12-09): "Flag for backend change."** Do not build a step-indicator UI that implies the mockup's phone-first order — that would misrepresent the real sequence. This pass applies cosmetic/visual-token restyling only to the existing combined registration form (Name, Phone, Email, Password, Confirm) and the existing separate email-verification and phone-OTP steps, in their real order. Reordering registration to phone-OTP-first is OUT OF SCOPE for this UI task and is logged here as a follow-up backend/product request, not implemented.

## B2 — Delivery method: 2 options (mockup) vs 3 options (real app)

**Found in code** (`app/live-marketplace.tsx`): `deliveryMethod` state is typed `"pickup" | "pharmacy" | "urmed"` — three real fulfilment modes (customer pickup at the registered pharmacy, "pharmacy"-arranged delivery, and Medby's own logistics/"urmed" delivery), each with different fee/serviceability logic (`previewDeliveryPaise` differs per mode; `selectedDeliveryOptionAvailable` has distinct pickup vs delivery branches).

The mockups show a simple binary choice: "Home Delivery" vs "Pharmacy Pickup".

**Decision needed**: Collapsing to 2 visible options would hide a real, working fulfilment mode and could confuse customers who are actually being served by Medby's own delivery versus the pharmacy's own delivery.

**User decision (2026-12-09): "Show all 3 as separate cards."** Keep all three real fulfilment modes visible as selectable cards/rows with their real labels — no hiding or merging.

## B3 — Pill reminders: manual CRUD (mockup) vs auto-generated refill tracking (real app)

**Found in code** (`app/refill-center.tsx`, `app/api/refills`): reminders are NOT freeform user-created rows. Each reminder is derived from a real past order (`medicineName`, `originalQuantity`, `daysSupply`, `dueDate`, `sourceOrderNumber`, `businessName` all come from the order/refill-schedule system). The only user actions are `confirm` (accept the computed due date), `snooze` (push 7 days), and `cancel`. There is no "create a reminder for any drug name on any date" capability, and no edit/pencil action — only confirm/snooze/cancel exist.

The mockups show manual CRUD: a "+ Add Reminder" button that creates an arbitrary Drug Name + Reminder Date row, plus a pencil (edit) and trash (delete) action per row.

**Decision needed**: Building a manual "+Add Reminder" form with freeform drug name entry would fabricate a feature the backend does not support (no API accepts an arbitrary drug name / date pair unconnected to an order), and would risk creating reminders disconnected from real prescriptions — exactly what the brief prohibits ("do not invent... notification schedules").

**User decision (2026-12-09, original): "Restyle real confirm/snooze/cancel list."** Match the mockup's visual table/list layout (Drug Name | Due Date | Action columns) but keep the real action set (confirm/snooze/cancel). No "+ Add Reminder" button, no fabricated manual CRUD.

**CORRECTED (2026-12-09, live verification):** The Phase 4 implementation's audit was incomplete. Live staging verification found a SECOND, separate, fully-real reminder system — a "Medicine schedule" panel (component serving the `/customer?section=reminders` route alongside `RefillCenter`) with a working form: Medicine\*, Dosage instructions, Reminder time\*, Start date\*, End date, Repeat (Daily/Weekdays/Weekly), a real "Add reminder" submit button, and purpose-specific consent toggles (Order fulfilment / Prescription processing / Health reminders / Marketing messages, policy `URMED-DPDP-2026.1`). This means manual reminder creation is NOT fabricated — it's a real, already-shipped capability the original audit simply didn't find.

**Revised user decision: "Yes, surface the real Add Reminder feature."** Restyle this real "Medicine schedule" panel into the mockup's simpler Drug Name + Date visual (map "Medicine" → Drug Name, "Reminder time" → the mockup's "Reminder Date" slot), keep Repeat/consent as secondary/expandable detail (do not remove real fields, only de-emphasize them visually), and present the existing "Add reminder" button as the mockup's "+ Add Reminder" affordance. Wire it to the exact same existing submit handler — no new backend capability needed, this is a pure visual pass over a real feature.

## B4 — Account shell: dedicated left sidebar (mockup) vs flat nav shared with vendor (real app)

**Found in code** (`app/requirements-portal.tsx`): the customer portal nav is a flat 5-item array (`account`, `orders`, `prescriptions`, `history`, `reminders`) rendered through the SAME `.requirements-sidebar` / `.vendor-main-header` shell components used by the vendor portal (`darkSidebar`/`cleanHeader` both `true` for both roles — confirmed in the prior session's `MEDBY-UI-DECISIONS-AND-BLOCKERS.md` #3 from the earlier retokening pass, and reconfirmed by re-reading the component now).

The mockups show a customer-specific left sidebar: avatar/name header, then "My Account / My Purchases / My Addresses / Pill Reminders / Change Password / Logout" — a different information architecture (adds a dedicated "My Addresses" entry and a dedicated "Change Password" entry, neither of which exist as separate customer sections today; "Change Password" currently only exists as a `VendorSection`).

**Decision needed**: The user's explicit, repeated instruction (both in this new brief and the just-completed vendor task) is **not to touch the vendor portal**. Since the sidebar shell is shared code, restructuring it for the customer mockup risks regressing the vendor portal that was just finished and verified live.

**User decision (2026-12-09): "Yes, add additively like vendor."** Add `.customer-portal-shell` / `.customer-portal-header` scoped CSS modifier classes (additive only, applied only when `role === "customer"`), and add two new `CustomerSection` values (`"addresses"` exposing the existing `customer-address-book.tsx` component, and `"changePassword"` exposing the existing change-password flow) to the flat nav array — without touching the shared base `.requirements-sidebar`/`.vendor-main-header` classes, exactly as was done for the vendor redesign.

## B5 — Search filters sidebar (category/brand checkboxes) — needs code verification, not yet confirmed missing

**Found so far**: no dedicated filter-sidebar component was located in the files reviewed during this audit pass (homepage, medicine-detail). This audit did not do an exhaustive grep of all search-related components.

**Action**: before claiming this is missing, the implementation-phase agent must grep for existing filter/facet logic (category, brand, price-range filters) in the search results rendering path before building anything new. Do not duplicate filtering logic that already exists; do not fabricate category/brand counts not backed by real catalog aggregation.

## B6 — "Use Current Location" button and map preview on the address/checkout step

**Found so far**: not yet confirmed whether `customer-address-book.tsx` already calls the browser Geolocation API (`navigator.geolocation.getCurrentPosition`) to populate latitude/longitude, or whether lat/long are purely manual text entry today.

**Action**: implementation-phase must read `customer-address-book.tsx` in full before deciding whether "Use Current Location" is a new capability (needs product sign-off per the brief's "do not add... business logic... without approval") or purely a UI affordance for an existing capability (safe to add).

## B7 — Order confirmation screen — needs code verification

**Found so far**: a `placeOrder` handler exists and produces an order, but no dedicated "Order Placed Successfully!" screen/route was confirmed in this audit pass — the current UX may render a success message inline rather than a full dedicated confirmation screen.

**Action**: implementation-phase must read the post-`placeOrder` render path in `live-marketplace.tsx` before building a new confirmation screen from scratch (which could duplicate existing logic) versus restyling what's already there.

## Already resolved / no decision needed

- **Logo**: `public/medby-primary.svg` already matches the live `staging.medby.in/medby-primary.svg` asset exactly (verified byte-identical during the vendor portal redesign session). No re-verification needed — reuse that asset as-is.
- **Forgot/reset password**: fully real, working, dedicated routes already exist (`app/customer/forgot-password`, `app/customer/reset-password`). Pure visual-parity work, no business-logic question.
- **Design tokens**: `#087F5B` / `#102A43` / `#E8F5EF` / `#F6F9F8` / `#FFFFFF` / `#D97706` are already the live `:root` tokens in `app/globals.css` (applied in the prior customer retokening session) — reuse, do not reintroduce.
- **Vendor/Admin portals**: out of scope; confirmed untouched by this audit (no files under vendor/admin-specific paths were modified — this pass is read-only).

## Screen 02 decisions (2026-12-09)
- **S2-1 No migration, no new tables.** Existing `products`, `dosage_forms`, `manufacturers`, `pharmacy_inventory` data already carries dosage form, manufacturer, Rx flag, price, stock.
- **S2-2 Refinement is post-ranking, bounded.** The relevance search is untouched. When filters/sort/facets are requested, `/api/catalog` takes the top 200 relevance-ranked matches (4 x 50), then filters, sorts, counts facets and paginates them. Facet counts and totals are therefore over those top 200 (UI shows a note when truncated). Default (no refine) behaviour of the API is unchanged and the homepage still works.
- **S2-3 Sort options offered:** Relevance, Price low/high, Discount, Name A-Z — only those computable from real data. Unpriced (reference-only) items sort last for price-ascending.
- **S2-4 Ratings / Bestseller omitted** (no data), per brief.
- **Blocker:** catalogue images absent in staging data; pagination can't be exercised with 7 products.
- **Open question:** if full-catalogue (not top-200) filtering is required at scale, filters should move into the SQL in `lib/customer-catalog.ts` (needs approval; both Postgres and D1 branches).

## Screen 03 decisions (2026-12-09)
- **S3-1 No migration.** Existing `products`, `product_clinical_info`, `categories`, `pharmacy_inventory`, alternates logic suffice. Only addition: read-only category-name lookup (`categories.name`) returned as `categoryName`.
- **S3-2 Alternatives reuse the existing governed exact-match logic** (salt, strength, form, route, release type); no new equivalence algorithm. Cards never auto-substitute; customer opens or adds explicitly. Verified and "link review pending" matches are labelled.
- **S3-3 Buy Now = add selected qty to existing cart + open existing checkout** (`/customer?section=orders`); auth, Rx and stock rules run there.
- **S3-4 Quantity max = available stock** shown by API; final stock/price re-validated server-side at checkout as before.
- **Blockers / data gaps:** one image per product (no gallery), no ratings, no pack variants, no delivery-date/charge data, staging lacks alternatives and clinical content. Product requests, not UI work.

## Screen 04 decisions (2026-12-09)
- **S4-1 No migration, no new API.** Reuses `/api/catalog/[id]` (existing governed resolver: ingredient signature, strength, dosage form, route, release type, active/approved, link governance). The page does no matching of its own.
- **S4-2 Filters limited to what data supports:** All Alternatives; Lower Price = backend `percentVsBaseline < 0` (unit price vs the selected medicine). Popular Brands not built (no popularity source) — needs a product decision on what "popular" means.
- **S4-3 Sorting on actual sale (else reference) price, or brand name.**
- **S4-4 Cart:** alternative added as its own line; original product never replaced.
- **S4-5 "How Alternatives Work" lists only rules the backend enforces** (see `MISMATCH_LABELS`).
- **Blocker:** staging DB has no governed alternative pairs, so real-card rendering needs seed data (e.g. a Crocin/Calpol-style pair) — approval needed before touching shared staging data.
- **Open:** registration/verification mockups arrived with this message; awaiting instruction on which approved screen number they map to.

## Screen 05 decisions (2026-12-09)
- **S5-1 No migration, no new API.** The cart is client-side (`medby_customer_cart_v1`) with server-side validation at order time; this screen reuses it, `reconcileCustomerCartWithOffers` and `/api/inventory`.
- **S5-2 One pharmacy per order is a real rule**, so a multi-pharmacy cart is grouped by pharmacy with its own summary and checkout button; "Proceed" moves that pharmacy's lines first so the existing checkout opens on it.
- **S5-3 Totals use the existing estimate helpers and are labelled estimates.** Delivery fee (pickup 0 / pharmacy / Medby delivery) is fixed in `app/api/orders/route.ts` and not exposed to the cart; no quote endpoint exists.
- **S5-4 Coupons: not supported anywhere in code/DB** -> panel omitted. **Recommendations: not supported** -> section omitted.
- **Product decisions needed:** (a) build a coupon system? (b) expose a delivery-fee/ETA quote endpoint so the cart can show real delivery charges? (c) server-side cart (sync across devices) is out of scope unless approved.
- **Input incomplete:** the Screen 05 brief ended mid-sentence in the mobile section (after "If the desktop layout uses a side-by-side cart and"). Remaining sections (e.g. testing, docs, stop rule) were assumed to match earlier screens.

## Screen 06 decisions (2026-12-09)
- **S6-1 No migration, no new API.** Reuses `/api/documents` and `/api/prescriptions` (+ existing replace/withdraw). `stored_documents` and `prescriptions` already hold ownership, status, pharmacy, history and audit.
- **S6-2 One document per prescription (backend model).** Multi-page prescriptions must be one PDF. A true multi-attachment model would need a schema change (e.g. a prescription-attachments table) and pharmacist-review changes; not done without approval.
- **S6-3 Server hardening:** `/api/documents` now refuses DOC/DOCX when purpose is `prescription`/`offline_prescription` (it previously accepted them for any purpose; the UI never offered them). Other purposes unchanged.
- **S6-4 Upload happens on "Review Prescription & Continue", not on file selection**, so abandoned selections never create stored documents (profile quota 100 docs, and there is no delete-document API). The row shows Pending > Uploading > Uploaded honestly.
- **S6-5 Association:** prescription is bound to the chosen pharmacy (defaults from the cart's Rx lines). Checkout still requires the customer to pick an unused prescription for that pharmacy order; one prescription is never assumed to cover other pharmacies.
- **S6-6 Privacy copy limited to enforced controls** (owner/pharmacist access, logged access). Malware scanning is not performed (only type/signature validation, status `content_validated`); encryption at rest is not demonstrable from the code, so neither is claimed.
- **Gaps for decision:** no antivirus scan; no document-delete endpoint; no stored file size on prescriptions; real signed-in end-to-end test pending.

## Screen 07 decisions (2026-12-09)
- **S7-1 No migration, no new API.** The customer list endpoint already returns status, timestamps, review note/rejection reason, replacement history, pharmacy, confirmed items; `/api/orders` links orders to prescriptions with authoritative totals.
- **S7-2 No invented transitions or dates.** Status comes only from the backend; the screen has no action that changes status. Timeline shows only existing timestamps.
- **S7-3 Review-time estimate omitted** (no SLA/config). **Contact Support omitted** (no support integration). Both need product decisions: a support channel (phone/email/chat/ticket) and, if wanted, a configurable review SLA.
- **S7-4 Single-file model** (see Screen 06 S6-2). **No per-event history for customers**: `audit_events` exist but are not exposed to customers; a customer-safe review-history endpoint would be needed for a richer timeline.
- **S7-5 Refresh:** manual button plus 60 s polling only while status is pending and the tab is visible; no websockets.
- **Open:** real approved/rejected/clarification paths need a pharmacist test account to verify end to end.

## Screen 08 decisions (2026-12-09)
- **S8-1 No migration, no new API.** Reuses `/api/customer/addresses`, cart pharmacy location data, `/api/prescriptions`. Added only two small shared libs and moved the existing delivery-fee rule into `lib/delivery-fees.ts` so UI and charge cannot drift.
- **S8-2 Delivery options = the three existing methods**; Express is not supported. Availability mirrors the existing rules (own-delivery flag, service radius, public pickup point).
- **S8-3 Step boundary:** this screen ends at "Continue to Payment", which opens the existing payment/place-order step with address + method preselected; no order is created here (no duplicates possible).
- **S8-4 Rx rule:** Continue is blocked without an unused uploaded/approved prescription for the pharmacy; approval, dispatch rules and prescription selection remain in the existing flow and API.
- **Gaps for decision:** (a) delivery time slots (needs scheduling model + rider capacity), (b) coupons/offers, (c) per-address recipient name/phone/PIN fields (address contract change), (d) a delivery quote/ETA API, (e) an address delete endpoint, (f) wide-screen 2-column desktop screenshots still to capture.

## Screen 09 decisions (2026-12-09)
- **S9-1 No migration, no new API, no gateway change.** The page only orchestrates existing endpoints (`/api/orders` with idempotency, Razorpay order/verify, webhook for reconciliation).
- **S9-2 Show only methods that exist:** Online (Razorpay hosted checkout) when enabled, COD always per existing rules. UPI QR / UPI-ID panels, card/bank widgets and Medby Wallet would each need a new backend capability (Razorpay QR/UPI collect or a wallet ledger) and are separate approvals.
- **S9-3 Order-before-payment is the existing rule** (stock reservation, prescription gate). Prescription orders create the order for pharmacist review; online payment is offered only after approval ("Pay now" in the existing orders timeline). The page says so and never implies approval.
- **S9-4 Duplicate protection:** UI disables the button while busy and reuses an idempotency key kept in `sessionStorage` per cart/address/method/prescription signature; the API returns the existing order if the key repeats. COD accounting, custody and remittance code untouched; `gl_enabled` untouched.
- **S9-5 Trust copy limited to what the code shows** (server verification, Razorpay-hosted card entry, idempotency). No PCI/encryption claims.
- **Blockers:** staging pharmacy lacks a GSTIN (orders refused); Razorpay test keys/webhook secret absent on staging (`payments:false`). Both required to verify success/failure/cancel/expiry/webhook/reconciliation end to end. Wallet, coupons, QR/UPI-ID are product decisions.

## Screen 10 decisions (2026-12-10)
- **S10-1 Flow restructure:** Payment = choose method; Review = place order (matches the approved step names). The existing order service, idempotency and Razorpay opening are reused unchanged, just invoked from `/review`. Prepaid orders still need the order to exist first (stock reservation), so Razorpay opens after the server confirms the order.
- **S10-2 Consent:** required in the UI and recorded server-side only as `consent` inside the existing `order.placed` audit event (accepted flag, statement id `checkout-consent-v1`, server timestamp). If the field is sent it must be an explicit acceptance (400 otherwise). No schema change. Not enforced for the legacy order form because it does not send consent. A proper consent table with policy document versions needs your approval once policies exist.
- **S10-3 Policies:** Terms & Conditions, Privacy Policy and Refund & Return Policy do not exist in the app, so the checkbox text is plain and flagged. **Please supply the policy documents/URLs.**
- **S10-4 No new accounting/COD changes;** `gl_enabled` untouched.
- **Blockers:** GSTIN on the staging pharmacy; Razorpay test keys; policy documents; coupons, slots, support channel are still product decisions.

## Screen 11 decisions (2026-12-10)
- **S11-1 No migration, no new API.** Everything reads the existing customer order, invoice, prescription and document endpoints; status is never written from the frontend.
- **S11-2 Statuses stay separate** (order, delivery, payment, prescription). The timeline is derived from `delivery_status` and `delivery_events`; payment and prescription are shown in their own cards.
- **S11-3 Success message only after server confirmation:** the review step redirects only after `POST /api/orders` returns the order.
- **S11-4 Omitted because unsupported:** Edit address after placement (no capability or rules), Contact Support button (no channel), courier tracking (no provider), order item images (not stored on snapshots).
- **Product decisions needed:** support channel; whether customers may edit the address before the pharmacy confirms; adding product image/composition to order item snapshots; courier integration.
- **Blockers for full verification:** staging pharmacy GSTIN, Razorpay test keys, and a pharmacist/vendor and rider test login to drive real status changes.
