# VENDOR-DESIGN-SYSTEM.md

Design tokens, typography, and component conventions to use for the vendor module redesign. Source of truth for colour is `CLAUDE_VENDOR_PARITY_PROMPT.txt` / `README_FIRST.txt` ("Medby Premium Modern Healthcare – Mint & Emerald"), cross-checked against what already exists in `app/globals.css`.

## 1. Headline finding

**The approved palette is already implemented, token-for-token, in `app/globals.css`.** This is not a new theme to introduce — it is the current one. No colour values need to change; only their *application* to vendor screens needs to be extended/corrected to match mockup structure.

| Token name (brief) | Hex | Existing CSS var | Match |
|---|---|---|---|
| Primary green | `#087F5B` | `--teal`, `--brand-green` (`app/globals.css:7,16`) | ✅ exact |
| Medical navy | `#102A43` | `--ink`, `--brand-navy` (`:4,17`) | ✅ exact |
| Soft mint | `#E8F5EF` | `--mint` (`:9`) | ✅ exact |
| Page background | `#F6F9F8` | `--page-bg` (`:18`) | ✅ exact |
| Surface | `#FFFFFF` | `--surface`, `--white` (`:19,13`) | ✅ exact |
| Warning amber | `#D97706` | `--warning-amber` (`:20`) | ✅ exact |
| *(not in brief)* | `#076447` | `--teal-dark` (`:8`) — darker hover/active shade of primary green | existing, keep |
| Typography | Inter | **not confirmed** — `--font-jakarta` is referenced throughout (`app/globals.css` and components); body font family itself not grepped this pass | ⚠️ verify — see [[VENDOR-DECISIONS-AND-BLOCKERS]] |

## 2. Logo

- Official asset: `https://staging.medby.in/medby-primary.svg`.
- Already vendored locally and in use: `public/medby-primary.svg`, `public/medby-on-dark.svg`, `public/medby-reversed-white.svg`.
- Rendered exclusively through `app/brand-logo.tsx` (`BrandLogo` component, `onDark`/`reversed` props) — never recreated with text/CSS/icons.
- **Action required:** diff the local SVGs against the live staging URL to confirm they are current before relying on them (not done in this pass — network fetch was out of scope for a docs-only audit).

## 3. Radii, shadows, spacing (existing, keep)

```
--radius-sm: 8px;
--radius-md: 14px;
--radius-lg: 20px;
--shadow-card: 0 10px 30px rgba(16, 42, 67, 0.08);
--shadow-pop: 0 18px 44px rgba(16, 42, 67, 0.14);
```

Current vendor dashboard cards (`vendor-dashboard.module.css`) use a slightly different ad hoc shadow (`0 7px 28px rgba(18,64,57,.035)`) and border colour (`#dce6e3`) rather than the shared `--shadow-card`/`--radius-lg` tokens. Recommend consolidating onto the shared tokens during implementation rather than maintaining a parallel shadow value, to keep vendor cards visually identical to the mockups' consistent card styling.

## 4. Status badge colours (existing, keep — extend coverage)

From `vendor-dashboard.module.css:12-19`:

| State | Text | Background |
|---|---|---|
| Success / Approved / Completed / Verified | `#0f7a4c` | `#e4f6ec` |
| Warning / Pending / Processing | `#a3650b` | `#fdf0d8` |
| Error / Rejected / Cancelled | `#b4232a` | `#fbe4e4` |

Mockups add status values not yet covered by this 3-state system: **Prescription Review** (shown in purple, e.g. `#7c3aed`-family on light purple), **Packed** (blue), **Out for Delivery** (blue/teal). Recommend extending the badge set with 2 additional semantic states (info-blue, review-purple) rather than overloading amber/green for them — see parity tracker for per-screen usage.

## 5. Layout primitives (existing, keep)

- Shell: `.requirements-shell` — CSS grid, 270px sidebar + fluid content (`app/globals.css:616`).
- Sidebar: `.requirements-sidebar` (light, customer/admin) and `.vendor-sidebar` (dark `var(--ink)` navy) (`:617,630`).
- Header: `.vendor-main-header` (clean, name + bell + avatar) vs `.requirements-header` (kicker + title + actions) (`:642,664`).
- Sub-navigation: `.vendor-subtabs` underline-tab pattern (`:656`).
- Responsive breakpoints already defined: desktop default, `max-width` tier at **≤ some width → 225px sidebar** (`:1190`), and a mobile tier that collapses the sidebar to a horizontal top bar (`:1294`). Exact breakpoint px values were not re-extracted in this pass — confirm against the brief's required validation widths (1440/1280/1024/768/390/360) in [[VENDOR-RESPONSIVE-VALIDATION]].

## 6. Known structural deviation to resolve before implementation

**Reference scope note:** per the narrowed scope (see [[VENDOR-REFERENCE-INVENTORY]] §1), sidebar/shell ground truth is drawn only from `04_Complete_Reference_Boards` (boards 1–2: "medby," dark near-black/green sidebar; board 3: a different-branded "URMedApp" navy sidebar, treated as structurally informative but **not** brand-authoritative — see [[VENDOR-DECISIONS-AND-BLOCKERS]]) and `05_Mobile_References`. The standalone `01_Dashboard`/`02_Orders_and_Prescriptions` images are no longer independent evidence, though they happen to corroborate the same pattern below.

All of the authoritative board renditions use a **flat, ungrouped sidebar nav** (11–13 top-level items including dedicated "Alerts," "Bank Details," "Change Password," "Suppliers," "Manufacturers" entries). The current vendor shell groups these into 7 collapsible groups with subtabs (`vendorNavGroups`, `requirements-portal.tsx:79-87`). This is the single largest structural gap between mockup and implementation and should be resolved as a conscious decision (flatten vs. keep grouped) rather than silently diverging — logged in [[VENDOR-DECISIONS-AND-BLOCKERS]].

## 7. Chart colours (existing, keep)

`vendor-dashboard.tsx` already renders revenue trend (area, `#11885A` fill/stroke), weekly orders (bar, navy `#173550` offline / green `#11885A` online), and today-vs-capacity (donut, green/`#e2e8f0`). These read as close variants of the approved primary green and are consistent with mockup chart colouring (green bars/areas throughout every dashboard variant). No change recommended; note the literal hex `#11885A` differs very slightly from the token `#087F5B` — recommend switching to the CSS variable for single-source-of-truth consistency, not a visual change.
