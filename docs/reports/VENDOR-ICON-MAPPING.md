# VENDOR-ICON-MAPPING.md

Centralized icon mapping for the vendor module. Library: **lucide-react** (already the sole icon library in every vendor file inspected — no change of library). Reference scope: `04_Complete_Reference_Boards` + `05_Mobile_References` only (see [[VENDOR-REFERENCE-INVENTORY]] §1); mockup icon glyphs are generic line icons consistent with lucide's style, not a different icon set.

## 1. Navigation icons

| Mockup nav item (from 04/05 boards) | Existing vendor icon (if mapped) | Proposed lucide icon | Notes |
|---|---|---|---|
| Dashboard | `LayoutDashboard` (`requirements-portal.tsx:15`) | `LayoutDashboard` | ✅ already correct |
| Orders | `ShoppingBag` (`:24`) | `ShoppingBag` | ✅ already correct |
| Sales (Offline) — shown as a **separate** top-level nav item in boards 2–3, not nested under Orders | *(currently nested under "orders" group as "Offline sales" with `ShoppingBag`, no distinct icon)* | `ReceiptIndianRupee` (already imported, `:21`) | Needs promotion to its own top-level nav row — see [[VENDOR-DECISIONS-AND-BLOCKERS]] on flat-vs-grouped nav |
| Stock Entry / Inventory | `Boxes` (`:16`) | `Boxes` | ✅ already correct |
| Purchase Orders | `PackagePlus` (`:19`) | `PackagePlus` | ✅ already correct |
| Product Master | `Pill` (`:20`) | `Pill` | ✅ already correct |
| Suppliers (Stockist) | `Building2` (`:8`, currently shared with "Suppliers & manufacturers" combined) | `UserRound` or keep `Building2` for business entities | Needs a **distinct** icon from Manufacturers if nav is flattened — currently both share one grouped nav row |
| Manufacturers | *(no distinct current icon — grouped with Suppliers under `Building2`)* | `Factory` (not yet imported) | **Gap**: lucide has `Factory`; not currently imported anywhere in the vendor module |
| Reports | `FileText` (`:12`) | `FileText` | ✅ already correct |
| Alerts (dedicated nav item with badge count, visible in board 2) | *(no current standalone "Alerts" section exists)* | `BellRing` (already imported and used for header notification bell, `:7`) | **Gap**: no distinct Alerts screen/section exists in current code; reusing the bell icon would collide visually with the header notification bell — recommend `AlertTriangle` or a dedicated icon if this nav item is implemented |
| Profile | `UserRound` (`:26`) | `UserRound` | ✅ already correct |
| Bank Details | *(no distinct current icon — merged into "Profile & bank" with `UserRound`)* | `Landmark` (already imported, used for admin "Ledgers & expenses," `:14`) | **Gap**: needs its own nav row + icon if flattened per mockup |
| Change Password | *(no distinct current icon or section — not located in current code)* | `LockKeyhole` (already imported, `:17`) | **Gap**: screen itself not located — see [[VENDOR-REFERENCE-INVENTORY]] §3 |
| Prescriptions / Prescription Review | `ShieldCheck` (`:23`) | `ShieldCheck` | ✅ already correct — mockups also use a pill-bottle/Rx-badge glyph for the nav badge, not for the nav icon itself |

## 2. Dashboard KPI icons

| KPI (board renditions) | Proposed icon | Source |
|---|---|---|
| Today's Orders / Sales | `ShoppingBag` | already used in `vendor-dashboard.tsx:103` |
| Revenue | `TrendingUp` | already used (`:107`) |
| Pending Prescription Review | `FileCheck2` (already imported in `vendor-setup.tsx`) or a dedicated "Rx" glyph — lucide does not have a literal "Rx" icon; mockups show a stylised "Rx" badge which is custom artwork, not a stock icon | **Decision needed**: either accept closest lucide equivalent (`ClipboardList`, already imported in `procurement-center.tsx`) or treat the Rx glyph as a small inline SVG/text badge, consistent with "no generated artwork for icons" restriction — flag in [[VENDOR-DECISIONS-AND-BLOCKERS]] |
| Low Stock | `AlertTriangle` | already used (`vendor-dashboard.tsx:4`, `.circleAmber`) |
| Expired / Near Expiry | `PackageX` (expired, already used `:4`) vs `CalendarClock` (near-expiry, already imported in `requirements-portal.tsx:9`) | current dashboard KPI is "Expired Products" (`PackageX`); mockups ask for "Near Expiry (≤3 months)" as the KPI framing — icon should switch to `CalendarClock` to match the time-based framing, not the already-expired framing |

## 3. Status badge icons (used inline in tables/detail panels)

| Status | Proposed icon | Notes |
|---|---|---|
| Approved / Completed / Delivered | `CheckCircle2` | already imported widely |
| Prescription Review / Pending | `ShieldCheck` or `AlertTriangle` depending on context | avoid reusing `ShieldCheck` for both the nav item and the badge if it causes ambiguity — acceptable since nav icon and badge appear in different visual contexts |
| Rejected / Cancelled | `XCircle` | already imported (`vendor-compliance.tsx`, `product-master.tsx`) |
| Packed | `PackagePlus` (already used for "add stock") would be ambiguous — recommend a distinct icon not yet imported, e.g. `Package` (base lucide icon, no plus) | **Gap**: `Package` not currently imported in vendor files |
| Out for Delivery | `Truck` (already imported in `procurement-center.tsx`) | ✅ reuse |

## 4. Action icons

| Action | Proposed icon | Status |
|---|---|---|
| Approve Prescription | `CheckCircle2` | ✅ already used pattern elsewhere |
| Reject | `XCircle` | ✅ already used pattern elsewhere |
| Request Clarification (seen in board 1 as "Request Clear Prescription") | *(no current equivalent located)* | **Gap** — exact label/action semantics must be verified against existing prescription workflow code before an icon is chosen, per the brief's restriction against inventing clinical/workflow rules |
| Refresh / reload | `RefreshCw` | ✅ already used extensively |
| Search | `Search` | ✅ already used extensively |
| Add row / Add product / Add supplier | `Plus` | ✅ already used (`procurement-center.tsx`) |
| Delete row | `Trash2` | ✅ already used (`procurement-center.tsx`) |
| Export | *(not located in current code)* | **Gap** — mockup board 3 shows an "Export" button on the Orders list; lucide `Download` would be the closest equivalent, not yet imported in any vendor file |
| View / expand attachment | `Eye` / `ZoomIn` or `Maximize2` for the prescription image zoom control | `Eye`/`EyeOff` already imported in `vendor-public-location.tsx`; zoom/expand icon not yet confirmed — **gap** |

## 5. Deviations requiring sign-off

Per the brief's strict icon rule ("if an exact icon is unavailable, select the closest existing library equivalent and record the deviation here"):

1. **"Rx" badge glyph** (prescription-related KPIs/nav) has no literal lucide equivalent — recommend `ClipboardList` or `FileCheck2` as the closest stock substitute, pending decision.
2. **"Manufacturer" vs "Supplier" distinct icon** — currently collapsed into one icon (`Building2`) for both; flattening the nav per mockup requires a second icon (proposed `Factory`), a net-new import.
3. **Status badge for "Packed"** has no currently-imported icon; proposed `Package` is a net-new import.
4. **Export action icon** (`Download`) is a net-new import, not previously used in any vendor file.

None of the above require emoji, arbitrary Unicode, or generated artwork — all proposed substitutes are stock `lucide-react` icons already shipped as a dependency.
