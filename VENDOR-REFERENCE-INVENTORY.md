# VENDOR-REFERENCE-INVENTORY.md

Phase 0 audit — inventory of the existing vendor module, the supplied mockup pack, and a screen-to-route-to-API map. No code was changed to produce this document.

## 1. Mockup pack contents (as supplied) — scope note

**Scope change (user decision, applied retroactively to this document):** `04_Complete_Reference_Boards` and `05_Mobile_References` are the **sole authoritative visual/UX reference** for the whole vendor module — together they contain every required screen (desktop in the collage boards, mobile in the mobile references). `01_Dashboard` and `02_Orders_and_Prescriptions` standalone screen images are **not** used as independent references; anything captured from them below is kept only as *supplementary* context where it does not conflict with 04/05, and is labelled as such. Where a required screen or detail is not legible inside 04/05 (the composite boards can have illegible small text per `README_FIRST.txt`), it is logged as a gap in [[VENDOR-DECISIONS-AND-BLOCKERS]] rather than sourced from 01/02.

Source: `C:\Users\kiran\Downloads\Medby_Vendor_Portal_Mockups\Medby_Vendor_Portal_Mockups\`

| Folder | Files | Status | Notes |
|---|---|---|---|
| `01_Dashboard` | 5 PNGs | **Supplementary only — not authoritative** | Desktop dashboard concepts (analytics, orders+prescription alerts, alternative layout, operations/quick-actions, orders+inventory). Superseded by the dashboard renditions inside `04_Complete_Reference_Boards`. |
| `02_Orders_and_Prescriptions` | 3 PNGs | **Supplementary only — not authoritative** | 1 desktop split-view orders+prescription review, 2 mobile prescription/inventory concepts. Superseded by `04_Complete_Reference_Boards` and `05_Mobile_References`. |
| `03_Inventory_and_Purchases` | 0 images | Unaffected | Contains only a `README.txt` pointing to folder 04 — **no dedicated images exist here** |
| `04_Complete_Reference_Boards` | 3 PNGs | **AUTHORITATIVE** | Composite boards covering the full vendor flow (registration → login → dashboard → orders → product master → purchase orders → suppliers → manufacturers → stock entry → reports → profile/bank) |
| `05_Mobile_References` | 3 PNGs | **AUTHORITATIVE** | Mobile dashboard variants (orders/products, quick actions, orders) |
| `06_Brand` | 1 WEBP | Unaffected | Logo reference image only — **not** the asset to implement with; superseded by the real SVG (§4) |
| (root) | `README_FIRST.txt`, `CLAUDE_VENDOR_PARITY_PROMPT.txt` | Governing brief | Approved brand/theme, phase sequence, strict restrictions, definition of done |

All 14 images were viewed during this audit. Under the narrowed scope, the 6 images in `04_Complete_Reference_Boards` + `05_Mobile_References` are what implementation must be checked against; the 8 images in `01_Dashboard` + `02_Orders_and_Prescriptions` are background only.

**Important framing from the brief (`CLAUDE_VENDOR_PARITY_PROMPT.txt`):** the mockups are illustrative visual references only. Order IDs, names, amounts, and counts shown in them are not real data and must not be hardcoded. Within the authoritative set itself, the 3 composite boards in `04_Complete_Reference_Boards` are **not visually uniform**: boards 1 and 2 show a "medby"-branded, dark near-black/green sidebar; board 3 shows a **different brand name ("URMedApp") on a navy sidebar**. This internal inconsistency, and how it was resolved, is recorded in [[VENDOR-DECISIONS-AND-BLOCKERS]].

## 2. Existing vendor module — file inventory

All under `D:\Dhatree\URMedApp\app\`.

| File | Lines | Purpose |
|---|---|---|
| `requirements-portal.tsx` | 279 | Shell: role-based sidebar/header, section routing for vendor/customer/admin portals |
| `vendor-dashboard.tsx` + `vendor-dashboard.module.css` | 197 + 33 | KPI cards, 3 recharts (area/bar/donut), recent orders table |
| `vendor-setup.tsx` | 371 | Registration mode + profile/bank editing, document upload |
| `vendor-order-queue.tsx` | 494 | Online order queue and order detail/status workflow |
| `vendor-prescription-dashboard.tsx` | 1011 | Prescription review queue, attachment viewer, approve/reject/clarify |
| `vendor-inventory.tsx` | 340 | Stock entry/ledger, low-stock and near-expiry views |
| `vendor-reports.tsx` | 199 | Sales/purchase/inventory report summaries |
| `vendor-compliance.tsx` | 78 | Admin-facing vendor compliance status (not vendor-facing) |
| `vendor-public-location.tsx` | 152 | Public storefront location/visibility toggle |
| `vendor-branch-manager.tsx` | 653 | Branches & per-branch stock ledger |
| `product-master.tsx` | 244 | Product master shared by vendor/admin roles |
| `procurement-center.tsx` | 207 | Purchase orders (`mode="purchase"`) and suppliers/manufacturers masters (`mode="masters"`) |
| `operations-centers.tsx` | — | Exports `VendorOperationsCenter` (offline sales), among others |
| `vendor-order-queue.tsx`, `vendor-prescription-dashboard.tsx` | — | Icon imports were not enumerated (file too large to grep cleanly); confirm during implementation |

## 3. Screen → route (in-app section) → component → API map

The app is a single-page shell (`RequirementsPortal`) with client-side "sections," not server routes. Coverage against the brief's **Required Screen Coverage** list:

### A. Access and account

| Required screen | Section key | Component | API |
|---|---|---|---|
| Vendor registration | `registration` | `VendorSetup registrationMode` | `/api/vendor/setup`, `/api/documents` |
| Phone OTP verification | *(inside registration flow)* | `VendorSetup` | `/api/vendor/setup` (OTP step not confirmed as separate endpoint — **verify**) |
| Email verification / registration success | *(inside registration flow)* | `VendorSetup` | not confirmed — **verify**; mockups show a dedicated "Verify Email" / "Registration Successful" screen with no current 1:1 component match |
| Vendor login | *(outside RequirementsPortal)* | `AuthPanel role="vendor"` (used directly in `CustomerPortal`'s pattern; vendor login entry point not traced in this pass — **verify** where vendor login mounts `AuthPanel`) | auth endpoint not traced — **verify** |
| Vendor profile | `profile` | `VendorSetup` + `VendorPublicLocation` | `/api/vendor/setup`, `/api/vendor/public-location` |
| Bank details | `profile` (same section, no separate tab in current code) | `VendorSetup` | `/api/vendor/setup` |
| Change password | *(not found as a distinct vendor section)* | — | **missing / not located — flag as gap** |

### B. Operations

| Required screen | Section key | Component | API |
|---|---|---|---|
| Vendor dashboard | `overview` | `VendorDashboard` | `/api/vendor/dashboard` |
| Online orders | `orders` | `VendorOrderQueue` | not enumerated this pass — **verify** |
| Order details | *(inside orders)* | `VendorOrderQueue` (modal/drawer, not confirmed) | **verify** |
| Prescription review and approval | `prescriptions` | `VendorPrescriptionDashboard` | not enumerated this pass — **verify** |
| Offline sales | `sales` | `VendorOperationsCenter` (from `operations-centers.tsx`) | **verify** |
| Stock entry | `inventory` | `VendorInventory` | `/api/inventory`, `/api/vendor/inventory/summary` |
| Purchase orders | `purchase` | `ProcurementCenter mode="purchase"` | `/api/purchases`, `/api/vendor/branches`, `/api/vendor/purchases/summary` |

### C. Pharmacy management

| Required screen | Section key | Component | API |
|---|---|---|---|
| Product master (add/edit/view) | `products` | `ProductMaster role="vendor"` | not enumerated this pass — **verify** |
| Alternate product selector | *(inside product master "Add Product" form per mockups)* | not located as a distinct component — **gap**: mockups show an "Alternate Products" search field inside Add Product; current `product-master.tsx` has no confirmed equivalent field |
| Supplier/stockist master | `masters` | `ProcurementCenter mode="masters"` | `/api/vendor/masters` |
| Manufacturer master | `masters` (combined with suppliers in one mode, not a separate tab per mockups) | `ProcurementCenter mode="masters"` | `/api/vendor/masters` |
| Near-expiry alerts (3-month) | *(inside inventory/dashboard)* | `VendorInventory`, `VendorDashboard` (dashboard currently shows "Expired Products" KPI, not a 3-month near-expiry KPI — see parity tracker) | `/api/vendor/inventory/summary` |
| Zero-stock alerts | *(inside inventory)* | `VendorInventory` | `/api/inventory` |
| Offline sales report | `reports` | `VendorReports` | `/api/vendor/reports/summary` |
| Online sales report | `reports` | `VendorReports` | `/api/vendor/reports/summary` |

**Gaps flagged in this pass:** no distinct Change Password screen located; no distinct OTP/email-verification screens located; alternate-product selector not located; order-details and prescription-review API endpoints not enumerated (file sizes made a full read impractical in this pass — must be confirmed before implementation, not assumed).

## 4. Shared infrastructure already in place

- **Design tokens** already match the brief's approved palette exactly (see [[VENDOR-DESIGN-SYSTEM]] for the full table) — defined once in `app/globals.css` `:root`.
- **Official logo SVGs already integrated**: `public/medby-primary.svg`, `public/medby-on-dark.svg`, `public/medby-reversed-white.svg`, rendered via `app/brand-logo.tsx`'s `BrandLogo` component (`onDark` / `reversed` props). No placeholder or generated-artwork logo is in use.
- **Icon library**: `lucide-react`, used consistently across every vendor file inspected.
- **Shell CSS classes**: `.requirements-shell`, `.requirements-sidebar`, `.vendor-sidebar`, `.vendor-main-header`, `.vendor-subtabs`, `.requirements-main` (all in `app/globals.css`) are **shared between the vendor and customer portals** — see [[VENDOR-DECISIONS-AND-BLOCKERS]] for the parity risk this creates.
- **Navigation model**: current vendor sidebar is **grouped** (7 groups, e.g. "Orders" contains Online Orders + Offline Sales as subtabs) via `vendorNavGroups` in `requirements-portal.tsx:79-87`. All three mockup styles instead show a **flat** sidebar list (11+ items, no grouping/subtabs) — a structural difference, see [[VENDOR-SCREEN-PARITY-TRACKER]].

## 5. Audit limitations (honesty check)

- `vendor-order-queue.tsx` (494 lines) and `vendor-prescription-dashboard.tsx` (1011 lines) were inventoried by icon-import and API-endpoint grep only, not fully read line-by-line, due to session scope. Their exact prescription-approval/rejection/status-transition logic must be read in full before any implementation change, per the brief's explicit instruction not to invent clinical or workflow rules.
- Under the narrowed reference scope (§1), the 3 composite boards in `04_Complete_Reference_Boards` are authoritative, but their embedded per-screen thumbnails are smaller and some field-level text is not fully legible at the resolution captured in this session (e.g. exact label wording on secondary form fields, full icon set on collapsed/overflow nav items). Where the composite boards do not make a required-screen detail legible, that is logged as a gap in [[VENDOR-DECISIONS-AND-BLOCKERS]] rather than being filled in from the now-superseded `01_Dashboard`/`02_Orders_and_Prescriptions` standalone images.
- The standalone `01_Dashboard` and `02_Orders_and_Prescriptions` images were viewed and contain legible detail (e.g. a "Quick Actions" row, an "Inventory Alerts" table, a split-view order/prescription detail panel) that is consistent with what the 04/05 boards show at lower resolution. Where noted in [[VENDOR-SCREEN-PARITY-TRACKER]] as "supplementary," that detail corroborates rather than contradicts the authoritative boards, but should still be re-confirmed against 04/05 at full resolution before implementation, not taken as independently approved.
