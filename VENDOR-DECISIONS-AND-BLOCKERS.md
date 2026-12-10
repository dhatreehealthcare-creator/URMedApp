# VENDOR-DECISIONS-AND-BLOCKERS.md

Decisions already made, and unresolved blockers requiring approval before implementation proceeds.

## End-to-end audit, 10 December 2026

### Decisions for the owner (current behaviour kept until decided)

| # | Question | Current behaviour |
|---|---|---|
| D1 | The document puts phone OTP, licence and address on the first registration form. Is it acceptable to collect them right after email verification? | Collected after verification, because the phone can only be verified and a file safely uploaded once signed in. |
| D2 | Should vendors add products and manufacturers directly, or with administrator approval? The document says Add and Edit. | Vendor submits, administrator approves. Approved products cannot be edited by the vendor. |
| D3 | The document lists purchase price, sale price and batch number under Product Master. | Recorded per stock batch, since they differ between batches. |
| D4 | The old analytics charts are not in the document. Remove them for good? | Hidden; Reports opens the sales reports. The data API is kept. |

**Reconciliation recommendation (10 December 2026):** keep the current behaviour for D1, D2 and D3, for the reasons in `VENDOR-FINAL-RECONCILIATION.md`. None has been changed without a decision.

### Blockers and open items

| # | Item | Needed |
|---|---|---|
| B1 | Real SMS OTP, verification email and password reset have never been tried | one real sign-up with a phone and inbox |
| B2 | Online payment is not configured | Razorpay keys |
| B3 | Staging runs no daily job, so new stock reminders appear only after "Check for new alerts" | scheduled job (infrastructure) |
| B4 | The bell counts notifications but opens Stock Alerts; there is no inbox for other notification types | decide whether an inbox is wanted |
| B5 | Uploaded files are type-checked but not virus-scanned | scanning service |
| B6 | The staging pharmacy has no GSTIN, so it cannot sell items that carry GST | add it in Profile |
| B7 | Staging sample data: order DEMO-STG-ORD-014 is marked as not needing a prescription although it should, and sample prescriptions have no stored file (opening one returns 404) | correct or delete the sample rows |
| B8 | PostgreSQL is verified locally only; staging runs on D1 | the planned migration |
| B9 | Resolved 10 December 2026: Inventory now counts zero stock by product, like Dashboard and Stock Alerts | none |

---

## Decisions made during Phase 0

### D1 — Authoritative reference set is narrowed to two folders

**Decision:** `04_Complete_Reference_Boards` and `05_Mobile_References` are the sole authoritative visual/UX reference for the entire vendor module (desktop from the collage boards, mobile from the mobile references). `01_Dashboard` and `02_Orders_and_Prescriptions` standalone screen images are no longer treated as independent references; detail captured from them is kept only as corroborating/supplementary context in [[VENDOR-REFERENCE-INVENTORY]] and [[VENDOR-SCREEN-PARITY-TRACKER]], clearly labelled as such, and never used to override or fill gaps in 04/05.
**Why:** user direction — these two folders together already contain every required screen and the complete UI/UX experience, so using additional sources risks pulling in superseded or lower-priority concepts.
**Consequence:** where the composite boards' small text is illegible (acknowledged as a real risk in `README_FIRST.txt`) and the mobile folder doesn't cover a desktop-only screen, that counts as a genuine gap (see blockers below) rather than being silently resolved from the superseded folders.

### D2 — Approved colour palette requires no new tokens

**Decision:** treat the existing `app/globals.css` `:root` tokens (`--teal`/`--brand-green` `#087F5B`, `--ink`/`--brand-navy` `#102A43`, `--mint` `#E8F5EF`, `--page-bg` `#F6F9F8`, `--surface` `#FFFFFF`, `--warning-amber` `#D97706`) as the final, approved palette. No new colour values are to be introduced; the gap is only in applying these tokens consistently (e.g. consolidating the vendor dashboard's ad hoc shadow/border values onto the shared `--shadow-card`/`--radius-lg` tokens).
**Why:** the values already match the brief's "Medby Premium Modern Healthcare – Mint & Emerald" spec exactly, token-for-token.
**Consequence:** none of the three visually different sidebar colour treatments seen across the mockup pack (dark near-black/green, navy, light) should be copied verbatim — the sidebar's *structure* (width, item layout, active-state treatment) is what to take from the mockups; its *colour* must stay within the already-approved palette.

### D3 — Official logo asset is already correctly integrated

**Decision:** continue using `public/medby-primary.svg` / `medby-on-dark.svg` / `medby-reversed-white.svg` via the existing `BrandLogo` component. No change needed here, pending one verification (see blocker B1).
**Why:** this already satisfies the brief's "use the exact SVG asset, do not recreate it" restriction.

## Blockers requiring explicit approval or further verification

### B1 — RESOLVED: local logo SVG matches live staging asset

Fetched `https://staging.medby.in/medby-primary.svg` and diffed against `public/medby-primary.svg` — byte-identical. No action needed.

### B2 — RESOLVED: board 3's branding is stale, its structure is still usable

Confirmed by direct inspection: board 3 (`03_Complete_Vendor_UI_Screen_Collection.png`) is branded "URMedApp" with a red "+" square logomark on a navy sidebar — an older pre-rebrand concept, while boards 1 and 2 use the current "medby" wordmark and green sidebar. **Resolution:** disregard board 3's wordmark, logomark, and navy sidebar colour entirely (use the real Medby SVG + the approved green/navy/mint token palette per D2/D3 instead). Board 3's *structural* patterns remain valuable and should still be used as reference: its Add Product drawer (with an "Alternate Products" search field and "Dosage Unit" selector), its Purchase Order line-item table layout, and its Orders list-with-detail-panel split view are all clean, implementable patterns not shown as clearly elsewhere in the set.

### B3 — RESOLVED: use the richer, superset KPI layout from board 1

Confirmed three different KPI counts across the authoritative boards: board 3 shows 4 KPIs (Today's Sales, Pending Orders, Total Products, Low Stock); the collage (board 2) shows 6 (Today's Sales, Online Orders, Offline Sales, Total Products, Low Stock, Near Expiry); board 1 shows the fullest set — a 5-tile primary row (Total Orders, Pending Review, Approved Orders, Out for Delivery, Total Sales) plus a 4-tile secondary row (Total Products, Low Stock, Near Expiry (3 months), Zero Stock). **Resolution:** adopt board 1's 2-row, 9-metric layout as canonical — it's a superset that subsumes the metrics shown in the other two variants, and most clearly supports the "near-expiry (3-month)" and "zero-stock" alert requirements called out explicitly in the brief's required screen coverage.

### B4 — RESOLVED: flatten the sidebar to match all three authoritative boards

Confirmed consistent across boards 1, 2, and 3 (despite their branding/KPI differences): all three show a **flat, ungrouped sidebar** — Dashboard, Orders, Sales (Offline), Stock Entry, Purchase Orders, Product Master, Suppliers (Stockist), Manufacturers, Reports, Alerts, Profile, Bank Details, Change Password as separate top-level items, no collapsible subtab grouping. The current implementation groups related sections into 7 collapsible nav groups with subtabs (`vendorNavGroups`, `requirements-portal.tsx:79-87`). **Resolution:** flatten the sidebar to match — split "Orders" into separate "Orders" and "Sales (Offline)" items, and "Suppliers & manufacturers" into two separate items, dropping the subtab/group mechanism for the vendor role.

### B5 — Shared CSS classes between vendor and customer portals

`.vendor-sidebar` and `.vendor-main-header` (`app/globals.css:630,642`) are applied whenever `role === "vendor" || role === "customer"` in `requirements-portal.tsx:249-250` — i.e., the customer account/orders/prescriptions screens currently reuse the exact same dark-sidebar shell classes as the vendor portal.
**Needed:** approval for how to avoid regressing the customer portal (already redesigned per `MEDBY-UI-*.md` session history) when vendor-specific nav/shell changes land. Recommended approach: introduce a vendor-only class (e.g. gate new vendor nav markup behind `role === "vendor"` with its own class name) rather than modifying `.vendor-sidebar`/`.vendor-main-header` in place, since the brief explicitly says **not** to redesign the customer portal in this assignment.

### B6 — RESOLVED (corrected during Phase 1): Change Password and Bank Details already existed fully built inside `VendorSetup`

Original Phase 0 note assumed Phase 8 would need to wire "Change Password" to `account-access.tsx`'s generic reset flow. Closer reading during Phase 1 found something better already in place: `app/vendor-setup.tsx` already contains a complete, vendor-specific "Change password" section (reauth OTP via `requestPasswordNonce`/`submitPassword`, then `client.auth.updateUser({ password })`) and a complete "Bank details" / Settlement Account section (bank name, account name, account number, IFSC, encryption, verification status) — both were simply rendered as part of one combined `profile` view, with no separate nav entry. **Resolution:** added a `section?: "all" | "profile" | "bank" | "password"` prop to `VendorSetup` so `section="bank"` and `section="password"` render just those existing blocks standalone; wired two new flat-nav rows to them. No new auth/bank logic was written — this was a pure UI-isolation change.

### B7 — RESOLVED (corrected during Phase 4): both Alternate Products and Manufacturer Master already exist, fully built, as governed workflows

Phase 0's "no corresponding API/entity was confirmed" was an artifact of not having read `product-master.tsx`'s own imports yet. Phase 4 found both already fully implemented:
- **Alternate Products**: `app/product-alternates.tsx` + `/api/vendor/product-alternates` + `/api/admin/product-alternates` — a real propose → clinical-governance-review → approve/reject/deactivate workflow (matches require exact normalized generic/dosage-form/strength). Already wired into `ProductMaster` via an "Alternates" button on each approved product row, opening a dedicated panel.
- **Manufacturer Master**: `app/manufacturer-master.tsx` + `/api/vendor/manufacturers` + `/api/admin/manufacturers` — a real new/rename/merge proposal workflow with canonical records, aliases, and admin governance. Already rendered inside `ProductMaster`.

**Why the mockup and the real system differ:** the mockup's Add Product drawer shows "Alternate Products" as a simple inline search-and-select field, implying an instant, vendor-controlled link. The real system deliberately requires clinical governance review before an alternate link takes effect (patient-safety reason stated in the existing UI copy: "Prescribers and pharmacists remain responsible for patient-specific substitution. The system does not replace products automatically."). **Resolution:** did NOT add a fake inline multi-select to the Add Product form (would misrepresent the real approval-gated behavior). Instead added a `portal-note` in the form pointing to the real, already-functional "Alternates" action per product row / the Alternate Products panel at the bottom of the screen. This preserves the existing governance rule while still surfacing "Alternate Products" as a labelled concept during product creation, per the brief's "preserve existing business rules, don't invent new ones" constraint.

### B18 — New: Product Master's "Add Product" form fields relabelled/reordered for field-level parity; Batch No / Purchase Price / Sale Price deliberately NOT added here

Relabelled fields to match the board's naming: "Product Category" (dosage form select), "Drug Name", "Trade Name", "Product Information", "Dosage Unit" (strength value+unit pair), "Manufacturer", "Prescription Mandatory" (converted from a Yes/No dropdown to a Yes/No radio group, matching the mockup's radio control), "GST". Field order now follows the board's sequence.

The mockup's Add Product drawer also shows "Batch No", "Purchase Price / Unit", and "Sale Price / Unit" — these were deliberately NOT added to Product Master. In this codebase's real data model, Product Master is the shared, governed catalog entity (drug/trade name, dosage form, manufacturer, GST, prescription flag — no stock, no batch, no vendor-specific pricing), while batch number and purchase/sale price per unit already exist as real fields on the separate per-vendor Stock Entry flow (`app/vendor-inventory.tsx`'s "Add new batch" modal, which explicitly says "Stock receipts from suppliers should go through Purchases instead"). Folding batch/pricing fields into Product Master would either duplicate data across two entities or require a schema change — out of scope without product/backend sign-off. **Needed:** confirm whether the real intent is a single combined "Add Product" step (new product + its first batch/pricing in one form) vs. the current two-screen separation (catalog in Product Master, batch/pricing in Stock Entry) before merging them.

### B19 — New: mockup's Product Master table columns are internally inconsistent across boards; existing card-list layout kept rather than guessing a table structure

Board 1's Product Master panel shows columns that look like supplier contact fields (Drug Name/Contact Name/Phone/Email/Status) — likely a copy/paste mismatch in that board, not a real product-entity table. Board 3 (`03_Complete_Vendor_UI_Screen_Collection.png`, stale branding per B2 but structurally referenced) shows a more sensible Drug Name/Trade Name/Category/Manufacturer/Stock/MRP table — but "Stock" and "MRP" are inventory/batch concepts, not Product Master catalog fields (see B18), so copying those columns verbatim would also misrepresent the entity. **Resolution:** kept the existing card-row list layout (`.product-master-list`, shared with `ManufacturerMaster` and `ProductAlternates` — restyling it to a literal `<table>` would touch three components including the admin governance screens, a bigger-than-Phase-4 change) rather than fabricate a column set that doesn't match either board consistently or the real entity. Converting this shared list pattern to a true table is left as a Phase 9 polish item if still desired after seeing the rest of the module.

### B8 — Several prescription/order workflow actions are unverified

See [[VENDOR-WORKFLOW-VALIDATION]] §1–2 in full. Specifically: mandatory-reason-on-reject, "Request Clarification" action, full order-status enum, and whether online/offline orders share one data model. None of these should be implemented from mockup-label guesswork.

### B9 — Tablet-width (1024/768px) behaviour has no authoritative visual source

The authoritative boards are desktop-only composites; the mobile folder jumps straight to phone widths (390/360-class). See [[VENDOR-RESPONSIVE-VALIDATION]] §3. This is flagged as a legibility/coverage gap per the user's own instruction to log such gaps rather than fall back to the superseded 01/02 folders.
**Needed:** either an additional tablet reference (if one exists elsewhere) or explicit sign-off to design tablet breakpoints against general responsive-design judgment rather than a specific mockup.

### B10 — RESOLVED: chart colours now reference shared tokens

`vendor-dashboard.tsx`'s three recharts (area, bar, pie) now use `var(--brand-green, #087F5B)` / `var(--brand-navy, #102A43)` instead of the old hardcoded `#11885A`/`#173550` literals, with the same hex kept only as the CSS `var()` fallback for non-browser/SSR contexts.

### B11 — New during Phase 1/2: dashboard primary-row KPIs required extending the aggregate query, using only already-established status literals

Board 1's 5-metric primary row (Total Orders, Pending Review, Approved Orders, Out for Delivery, Total Sales) was not previously computed by `/api/vendor/dashboard`. Extended the existing KPI aggregate query (both the Postgres and D1 branches) with 8 new fields, all built from columns/literals already used elsewhere in the codebase (not invented): `prescription_status = 'pending_review'` / `'approved'` (already used in `vendor-order-queue.tsx`'s `reviewPrescription`), `delivery_status = 'out_for_delivery'` (already an enum member in `app/api/orders/[id]/tracking/route.ts`'s `allowedStatuses`), lifetime `COUNT(*)`/`SUM(total_paise)` (same aggregation pattern as the existing "today" KPIs, just without the date filter), and `quantity = 0` / `expiry_date` within a 90-day window on `pharmacy_inventory` (same table/columns as the existing lowStock/expired KPIs, just different thresholds). No new tables, no new semantics beyond what the codebase already encodes elsewhere.
**Still open:** "Approved Orders" is assumed to mean `prescription_status = 'approved'` (prescription approval), not a separate order-workflow "approved" state — `order_status` itself only has `'completed'`/`'cancelled'`/other per `app/api/vendor/orders/route.ts`. This assumption should be verified against actual product intent before Phase 3 (Orders) locks in the same semantics for status badges/filters.

### B12 — New: KPI trend badges (↑12%, ↑18% in the mockup) are computed, not real historical baselines

The mockup shows a trend arrow+percentage on "Total Orders" and "Total Sales". Rather than fabricate these numbers, Phase 2 derives them client-side from the already-fetched 7-day `dailyTrend`/`weeklyOrders` series (today vs. yesterday) — a real, if narrow, day-over-day comparison. This is a defensible reading, not a guess, but it is a product-framing choice (day-over-day vs. week-over-week vs. month-over-month) that wasn't specified anywhere; flagging so it can be revisited if a different comparison window is intended.

### B13 — New: header "shop name pill + location" from the mockup not fully reproduced — no location data is wired into the shell

The mockup's top header shows a shop-name pill with a location/city line beneath it. `RequirementsPortal` only receives a `vendorName` string prop — no location/address data is passed down from wherever the vendor session is established. Phase 1 kept the existing single-line shop name in the header and added the search bar, notification bell, and avatar per the mockup, but did not fabricate a location line. **Needed:** wire real vendor address/city data into this header (likely already available via the same profile fetch `VendorSetup` uses) before claiming full header parity.

### B14 — RESOLVED during Phase 9: mobile nav is now a fixed bottom tab bar, vendor-only

Implemented the `05_Mobile_References` pattern: at the existing ≤640px breakpoint, the vendor sidebar (`.vendor-portal-shell`) becomes a fixed bottom bar showing Dashboard/Orders/Prescription Review/Stock Entry + a "More" toggle (`vendorMobilePrimarySections` in `app/requirements-portal.tsx`); "More" opens an overlay sheet listing the remaining 9 nav rows. Gated entirely behind the `.vendor-portal-shell` modifier class (same protection pattern as Phase 1) so customer/admin's existing wrapped-top-bar mobile behavior at the same breakpoint is untouched — confirmed by re-reading the generic `.requirements-sidebar`/`.requirements-nav` rules, which remain in place and still apply to non-vendor roles. The brand logo (previously only in the sidebar, now hidden on the bottom bar) is additionally rendered in the header, shown only at this breakpoint. See [[VENDOR-RESPONSIVE-VALIDATION]] §5 for what's verified-by-code-review vs. still needing a live device pass.

### B15 — New: mockup's per-status order-filter pills (Approved/Rejected/Packed/Out for Delivery) have no matching backend counters

`VendorOrderQueue`'s real `summary` object (see `QueueResponse["summary"]` in `app/vendor-order-queue.tsx`) only aggregates `total`/`actionRequired`/`prescriptionReview`/`awaitingConfirmation`/`inProgress`/`completed`/`cancelled`. The board's filter pill row shows Approved(32)/Rejected(3)/Packed(18)/Out for Delivery(12) as separate counted filters. Phase 3 restyled the existing summary buttons as pills (matching the mockup's shape) but kept the real label/count set rather than fabricating the mockup's granular counts. **Needed:** confirm whether the order/delivery-status enum should be extended with server-side counts for these specific states, or whether "Approved"/"Packed"/"Out for Delivery" in the mockup actually map to `deliveryStatus` values already filterable via the `status` dropdown (just not pre-counted) — if so, Phase 9 (or a follow-up) could add the counts without inventing new states.

### B16 — New: Order Details renders inline below the list, not as a floating slide-over panel

The board shows Order Details opening as a right-side slide-over panel while the order list stays visible/dimmed underneath. The current (and Phase-3-updated) implementation keeps `VendorOrderQueue`'s original inline-panel-below-the-list structure, just reorganizing its *content* into Order Details/Prescription/Activity tabs. Converting to a true overlay/slide-over is a larger structural change (z-index, backdrop, close affordance, scroll-lock) not attempted this phase to stay within Phase 3's scope. **Needed:** confirm whether this is required for "visual parity" sign-off or whether the inline-panel pattern (already used consistently elsewhere in this codebase) is acceptable.

### B17 — New: standalone `VendorPrescriptionDashboard` screen not covered by Phase 3

The flat nav's "Prescription Review" row still points at the separate, pre-existing `VendorPrescriptionDashboard` component (1000+ lines, not read this phase), which is distinct from `VendorOrderQueue`'s inline per-order prescription review. Phase 3 only restyled the inline review inside `VendorOrderQueue` (reachable via Orders → Order Details → Prescription tab). The dedicated "Prescription Review" nav screen itself has not been audited or restyled — needs its own pass before it can be marked anything but Not Started.

### B20 — New during Phase 5: Purchase Orders has no summary-count endpoint, and the mockup's "Remarks" field has no backend support

Two small gaps found while implementing Stock Entry + Purchase Orders field parity:
1. The mockup's PO tab counts (All(56)/Draft(8)/Received(46)) have no equivalent aggregate query anywhere in `/api/purchases`. Phase 5 added the three tab buttons (All/Draft/Received) wired to the existing `statusFilter` state, but left them uncounted rather than inventing numbers. A real count would need a small summary endpoint (same pattern as `/api/vendor/inventory/summary` or `VendorOrderQueue`'s `summary` object) — straightforward if wanted, just not in scope for a styling pass.
2. The mockup's New Purchase Order form shows a "Remarks (Optional)" textarea. `/api/purchases`'s POST handler has no field to persist free-text remarks on the purchase record (only an internal, non-user-facing `notes` literal used for a different, system-generated compatibility path). Not added to the form — an input with no backing persistence would silently discard what the vendor types, which is worse than omitting it. **Needed:** confirm whether a persisted remarks/notes field should be added to the purchase order schema, or whether this mockup field should simply be dropped from parity scope.

Also note: Stock Entry's "Zero Stock" KPI required extending `/api/vendor/inventory/summary` with one new aggregate (`zeroStockItems`), built from the exact same zero-stock condition (`GREATEST/MAX(0, quantity - reserved_quantity) = 0`) already used by `/api/inventory`'s existing `zero_stock` filter branch — this is a consistent extension of an already-established rule, not a new one, so it was implemented directly rather than logged as a blocker.

### B21 — RESOLVED during Phase 6: "Manufacturers" nav row was pointing at a duplicate, routed to the real governed ManufacturerMaster instead

Confirmed by reading both components fully: `ProcurementCenter`'s old masters-mode "Manufacturers" pane only supported proposing a brand-new manufacturer name (via `/api/vendor/masters` action="manufacturer") and showed a flat list with no rename/merge/alias support. `app/manufacturer-master.tsx`'s `ManufacturerMaster` component (already mounted inside `ProductMaster`, confirmed in B7) is the real, fuller governed registry: new/rename/merge proposals against `/api/vendor/manufacturers`, canonical records with aliases and linked-product counts, a request queue with admin approve/reject and vendor withdraw — clearly the authoritative match for the mockup's "Manufacturer Master" screen.

**Resolution:**
1. Removed the duplicate "Manufacturers" pane, its state (`manufacturers`, `proposedManufacturerName`), and its `saveManufacturer` handler from `app/procurement-center.tsx` — masters-mode now renders Suppliers (Stockist) only, heading updated to "Suppliers (Stockist)" and the button relabelled "+ Add Supplier" per the board.
2. Added a new, distinct `VendorSection` value `"manufacturers"` (previously both "Suppliers" and "Manufacturers" nav rows shared one `"masters"` section via a now-removed `mastersFocus`/`vendorMastersFocus` scroll-into-view mechanism — that mechanism is gone since there's no longer anything to scroll to in the Suppliers view).
3. The vendor "Manufacturers" flat-nav row now routes directly to `<ManufacturerMaster role="vendor" />` as its own full-page view, in addition to it remaining accessible from inside Product Master (unchanged there).

No new backend logic was written — this is purely a routing/consolidation fix removing a lower-fidelity duplicate in favor of the real, already-fully-built governance screen. `npx tsc --noEmit` is clean after the change.

### B22 — New during Phase 7: "Sales (Offline)" and "Reports" mockup thumbnails are too small to extract field-level detail; styling-only pass done instead

`04_Complete_Reference_Boards`'s collage board shows "Sales (Offline)" and "Reports" only as small bottom-row thumbnails (captioned "Sales (Offline)" and "Reports (Sales, Inventory, Expiry, Zero Stock)" respectively) — the individual field labels and table columns inside those thumbnails are not legible at any zoom level available. Per the standing instruction to log illegibility rather than guess (see D1's consequence note), Phase 7 did not attempt a field-level rewrite of either screen. Instead:
- **Offline Sales**: left `OfflinePos` (the real counter-sale component, mounted inside `VendorOperationsCenter`) structurally untouched — it already has a genuine, working flow (catalogue search, cart, customer lookup, counter prescriptions, receipts, credit collections). `VendorOperationsCenter` also contains cold-chain logging, customer/supplier returns, and the statutory register — none of which appear in any mockup; these are real compliance/operational features outside this redesign's scope and were left as-is rather than removed to chase a visual match that isn't evidenced.
- **Reports**: `VendorReports` already computes genuine sales analytics (revenue trend, top sellers, category mix, fast/slow movers, peak hours, repeat-customer rate) from `/api/vendor/reports/summary`. The mockup's "Sales, Inventory, Expiry, Zero Stock" four-category framing doesn't map 1:1 onto this data model — Inventory/Near-Expiry/Zero-Stock figures are already real and live on the Stock Entry (Phase 5) and Alerts (Phase 1) screens, not duplicated into Reports (would create two sources of truth for the same numbers). Added a one-line note in the Reports screen pointing to where those live instead. Chart colors updated to reference the shared `--brand-green`/`--brand-navy`/`--warning-amber` design tokens (same pattern as B10), consistent with the established vendor design system.
**Needed:** if a sharper/legible version of these two mockup panels exists outside the supplied pack, provide it for a proper field-level pass; otherwise this styling-consistency-only treatment stands.

### B23 — New during Phase 8: mockup's dedicated "Verify Email" / "Registration Successful" screens have no 1:1 code equivalent; not rebuilt

The board shows three separate screens in the registration flow: Vendor Registration (3-step progress bar) → Verify Email (dedicated screen, "Open Email"/"Resend" actions) → Registration Successful (dedicated screen, "Go to Dashboard" button). The actual working implementation (`app/auth-panel.tsx`) handles this as ONE dynamic form: `client.auth.signUp()` is called, and on success the same card just swaps to an inline success/notice banner (`SAFE_EMAIL_REGISTRATION_NOTICE`) rather than navigating to a distinct screen; there is no 3-step visual progress indicator, and no dedicated "Registration Successful" screen with a "Go to Dashboard" button (the real flow requires an administrator to approve the vendor's registration after email+phone verification, per `vendorAccessStatus` states — there is no instant "operational" state immediately after email verification, so a literal "Go to Dashboard" success screen would misrepresent the real approval-gated flow). Building three new dedicated pages/components to match the mockup 1:1 would be new-feature work (new routes, new step-state machine), not a restyle of an existing screen, and risks promising an onboarding experience the backend doesn't actually deliver. **Resolution:** left the existing single-card, inline-banner flow in place and gave it a closer visual treatment (centered card, brand-green icon badge, mint radial background — see the new `.protected-route-vendor .protected-session` rules in `globals.css`) rather than fabricating a 3-screen wizard. `AccountAccessPage` (`app/account-access.tsx`, serving `/vendor/login`, `/vendor/forgot-password`, `/vendor/reset-password`, `/vendor/verification-pending`) was deliberately NOT restyled this phase: its `.vendor-milestone-*`/`.milestone-*` CSS classes are shared verbatim with the customer role's equivalent pages (`/customer/login` etc.), so any change there risks regressing the already-redesigned, already-approved customer portal — out of bounds per the brief. It already uses the approved teal/mint tokens and card-with-shadow pattern, so the gap is structural (one page vs. three), not a styling mismatch.
**Needed:** product sign-off on whether a true 3-step registration wizard and separate verify/success screens should be built as new functionality (not styling), and if so, how to phrase the "success" screen honestly given the real admin-approval gate.

### B24 — New during Phase 8: no public admin login link added

Per the user's instruction to make sure "an admin or vendor can go to his account" easily, a "Pharmacy Partner Login" link was added to the customer homepage footer (`app/page.tsx`) pointing to `/vendor`. A public admin-login link was deliberately NOT added alongside it — admin accounts are pre-provisioned/internal (`provisionedRole` in `auth-panel.tsx`, no public registration), and advertising an admin entry point on the public marketing footer is an unusual security posture for most apps (increases discovery/attack surface for no real user benefit, since admins already know their URL). This was a judgment call, not a confirmed requirement.
**Needed:** confirm whether a public (footer) admin link is actually wanted, or whether direct-URL-only access for `/admin` should remain the standing approach.

### B25 — Phase 9 regression check: clean, one dead-CSS cleanup

Grepped the whole `app/` tree for every identifier removed across Phases 1-8 (`vendorNavGroups`, `vendor-subtabs`, `activeVendorGroup`, `mastersFocus`/`vendorMastersFocus`, `proposedManufacturerName`) — zero remaining references in any `.ts`/`.tsx` file. Found and removed one piece of now-dead CSS (`globals.css`'s `.vendor-subtabs` rule block, ~6 lines) left over from before the flat-nav change, since nothing renders that class anymore. `npx tsc --noEmit` clean before and after. Manual read-through of `requirements-portal.tsx` and `vendor-dashboard.tsx` end-to-end found no unclosed JSX or structural issues.

## Standing instruction for Phase 3 onward

The user has reinforced that `04_Complete_Reference_Boards\01_Complete_Vendor_Module_Workflow_Board.png` is a **field-level spec**, not a rough layout guide. For every remaining phase (Orders, Product Master, Purchase Orders, Suppliers, Stock Entry, Reports, Profile & Bank Details), match the board's exact field names, exact table columns, and exact workflow button labels — e.g. the Orders screen's tab set (All/Online Orders/Offline Sales → Prescription Review/Approved/Rejected/Packed/Out for Delivery), the Order Details drawer's exact tabs (Order Details/Prescription/Activity) and action labels ("Approve Prescription" / "Reject" / "Request Clear Prescription"), and the Add Product drawer's exact field set (Product Category, Drug Name, Trade Name, Product Information, Alternate Products, Dosage Unit, Purchase Price per Unit, Sale Price per Unit, Batch No, Prescription Mandatory Yes/No, GST, Manufacturer). Treat label/column/field mismatches against that board as parity bugs, not stylistic liberties — verify against real backend fields per [[VENDOR-WORKFLOW-VALIDATION]] before wiring, but match the board's naming once a real field is confirmed to correspond.

## Vendor Screen 01 – Dashboard (2026-12-10)
- **Blocker V01-B1**: real-data verification pending. The local test vendor needs `URMED_LOCAL_FIXTURE_PASSWORD` from `.dev.vars` (reading it was blocked in the session) and staging data APIs were returning 500. Local Postgres (Docker) is running and seeded.
- **Decision V01-D1**: account pages (My Profile, Pharmacy Details = existing registration/pharmacy form, Bank Details, Change Password, Log out) live in the avatar dropdown and mobile More sheet; no page was changed. Help & Support omitted (no support feature exists).
- **Decision V01-D2**: Branches & Stock Ledger moved under the Inventory dropdown so no existing module lost its entry point.
- **Open V01-O1**: global header search is not backed by an API (shows a notice).
- **Open V01-O2**: revenue definition does not net refunds/returns; confirm if the dashboard should.
- **Open V01-O3**: Orders pending-count badge and per-order detail route do not exist.
- **Open V01-O4**: brief says Inter; the app uses Plus Jakarta Sans after your earlier global font change.
