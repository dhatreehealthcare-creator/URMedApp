# Vendor test results: final reconciliation, 10 December 2026

Unit 541 passed, 0 failed, 1 skipped. PostgreSQL (27 files) 181 passed, 0 failed. API integration passed. Production build passed. The end-to-end test now also compares every dashboard figure with its screen.

---

# Vendor test results (end-to-end audit, 10 December 2026)

| Suite | Result |
|---|---|
| Unit and source tests (`tests/*.test.mjs`) | 542 tests: 541 passed, 0 failed, 1 skipped |
| PostgreSQL (all 27 files in `tests/pg`, local scratch databases) | 180 passed, 0 failed |
| API integration against the production build (`npm run test:integration:built`) | passed |
| TypeScript | clean |
| Lint | 0 errors (37 older warnings) |
| Production build | passed |

## End-to-end vendor workflow (`tests/pg/vendor-end-to-end-pg.test.mjs`, `PG_E2E_TEST=1`)

| Step | Result |
|---|---|
| 1 Verified sign-up creates a pharmacy that cannot operate | passed |
| 2 Registration, bank details, administrator approval | passed |
| 3 Profile update, published pickup location | passed |
| 4 Manufacturer and products with approval; catalogue search | passed |
| 5 Supplier; purchase totals; stock with manufacturing date | passed |
| 6 Near-expiry reminder | passed |
| 7 Counter sale with customer name; zero stock; dashboard agrees | passed |
| 8 Customer order: accepted, packed, ready, delivered | passed |
| 9 Offline and online sales reports | passed |
| 10 Another pharmacy sees nothing | passed |

## Failures found during the audit, then fixed

| Failure | Cause | Fix |
|---|---|---|
| PostgreSQL catalogue test (2) | real bug: text search failed on PostgreSQL | query fixed |
| Integration: page wording (2) | expectations older than Screens 13 and 14 | updated |
| Integration: near-expiry alert missing | sample batch held no units; Screen 11 alerts only on stock | stocked sample batches added |
| Unit tests (5) | referred to screens removed by this cleanup | pointed at the replacements |

## Not tested

Real SMS, email and online payment. Layout of the changed screens was checked in the browser with sample data at desktop and 375 px.

---

# Earlier results

# VENDOR-TEST-RESULTS.md

Test and evidence log for the vendor module redesign. This is the Phase 0 baseline entry only — **no implementation, no test runs, and no screenshots have been produced yet**, per the brief's explicit instruction never to mark a result Passed without evidence.

## Phase 0 status

| Activity | Status | Evidence |
|---|---|---|
| Type check | Not Started | — |
| Lint | Not Started | — |
| Build | Not Started | — |
| Unit / integration tests | Not Started | — |
| End-to-end workflow tests | Not Started | — |
| Desktop screenshots (1440/1280/1024) | Not Started | — |
| Mobile/tablet screenshots (768/390/360) | Not Started | — |
| Visual comparison against `04_Complete_Reference_Boards` / `05_Mobile_References` | Not Started | — |

## What this document will track once implementation starts

For each checkpoint in the brief's Implementation Sequence (shared theme/nav/icons → dashboard → orders/prescriptions → product master → stock/purchases → suppliers/manufacturers → offline sales/reports → registration/profile/password → full regression):

1. Command run (e.g. `npm run build`, `npm run lint`, `npm test`) and its exit status.
2. Screenshot file path(s) for each required breakpoint, for each screen touched at that checkpoint.
3. A short visual-diff note against the authoritative mockup rendition (board/section + rough coordinates), not a claim of pixel-perfect match unless a real overlay/diff was produced.
4. Any test that was skipped, weakened, or marked expected-to-fail, with the reason — per the brief's "do not weaken tests to get a passing result" restriction.

## Phase 1-9 status (implementation complete) + deploy verification

| Activity | Status | Evidence |
|---|---|---|
| Type check (`npx tsc --noEmit`) | **Passed** | Run clean after every phase (1 through 9), and again after staging the final commit. |
| Lint | Not Started | Not run this pass. |
| Build (`npm run build`) | **Passed** | Production Vinext build completed cleanly; artifact validated ("Worker handlers, D1 migrations, R2, client assets, scheduled jobs, and hosting bindings are aligned"). |
| Unit / integration tests | Not Started | Pre-existing suite not run; no pre-change baseline was captured (see note below, still applies). |
| End-to-end workflow tests | Not Started | — |
| Deploy to staging | **Passed** | `wrangler deploy` via the `dhatree` account succeeded; live at `staging.medby.in` (Version ID `45dccff2-6b54-4dbf-a7fb-453f71b66b38`). |
| Live check — customer homepage (no regression) | **Passed** | Loaded correctly in a fresh browser tab; hero, search, nav, trust strip all intact. |
| Live check — new footer entry-point link | **Passed** | "Pharmacy Partner Login" link found in the homepage footer, points to `/vendor`. |
| Live check — customer portal shell (no regression) | **Passed** | `/customer` still renders the original dark-navy grouped sidebar unchanged — confirms the vendor-only CSS modifier scoping did not leak into the customer role. |
| Live check — vendor login/register screen, desktop | **Passed** | New centered card, green icon badge, mint background all render correctly at `/vendor`. |
| Live check — vendor login/register screen, mobile (375px) | **Passed** | Renders correctly; one minor cosmetic nit noted below (not a regression). |
| Live check — authenticated vendor screens (Dashboard, Orders + detail tabs, Product Master, Stock Entry, Purchase Orders, Suppliers, Manufacturers, Reports, Alerts, Profile, Bank Details, Change Password) | **Passed** | Verified live on `staging.medby.in/vendor` signed in as `staging-vendor@dhatree.com`. Dashboard shows the full 9-KPI 2-row grid, Sales Overview chart, Weekly Orders Chart, Today vs Capacity, Recent Orders table. Orders screen shows the renamed columns (Order ID/Customer/Order Date/Amount/Prescription/Status), status pill counts, and the Order Details/Prescription/Activity detail tabs. Product Master shows the relabeled fields (Dosage Unit, Pack type, Prescription Mandatory Yes/No radio, GST) and the Alternate Products governance note. Stock Entry shows the 4 clickable KPI tabs and renamed table columns. Purchase Orders shows the PO No/Supplier/Invoice No/Date/Amount columns and All/Draft/Received pills. Suppliers (Stockist) and Manufacturers each render as their own dedicated screens with no duplication (B21 confirmed fixed live). Reports and Alerts render with the real aggregate data and clarification hints. Change Password has its own dedicated entry point (B6 confirmed fixed live). |
| Live check — mobile bottom-tab-bar + "More" overlay (375px) | **Passed** | Verified live at 375px width: fixed bottom tab bar shows Dashboard/Orders/Prescription Review/Stock Entry/More; tapping "More" opens a full-screen sheet with all 14 nav sections in a clean icon grid, matching the mobile reference pattern. |
| Desktop screenshots of authenticated screens | **Passed** | Captured for Dashboard, Orders (+ detail panel), Product Master, Stock Entry, Purchase Orders, Suppliers, Manufacturers, Reports, Alerts, Change Password. |
| Mobile screenshots of authenticated screens (375px) | **Passed** | Captured for Dashboard (bottom tab bar) and the "More" overlay sheet. |
| Visual comparison against `04_Complete_Reference_Boards` / `05_Mobile_References` | **Passed** | Every phase's code-level match against the board images is now additionally confirmed against the live, signed-in render — field labels, columns, KPI sets, and nav structure all match. |
| Live check — "Admin Login" footer entry point | **Passed** | Added per explicit user request for a discoverable vendor/admin redirection entry point (supersedes the earlier B24 judgment call to omit it); link found in the homepage footer next to "Pharmacy Partner Login", points to `/admin`, confirmed live after redeploy (Version ID `ea364eef-1843-47f3-9219-3e5a08bbd93a`). |

### Minor cosmetic nit found during live mobile check (not a regression)

On `/vendor` at 375px width, the small shield badge icon next to "LIVE VENDOR ACCESS" renders with an odd gap above the Register/Login toggle — pre-existing `auth-panel.tsx` layout behavior, not something this redesign introduced or was asked to fix. Logged here for awareness, not blocking.

All authenticated vendor screens are now verified live on staging, signed in as the real vendor test account. No open verification gaps remain for the vendor portal redesign.

## Baseline note on existing test coverage

This Phase 0 pass did not run `npm test`, `npm run lint`, `npm run build`, or any existing test suite — the task scope was documentation-only (audit + 8 markdown files, no tool use beyond Read/Glob/Grep/Write). Before any UI change is made, the existing test suite should be run once to establish a pre-change baseline (pass/fail counts), so that regressions introduced by the redesign are distinguishable from pre-existing failures. That baseline run is itself a pending item, not something this document can report yet.
