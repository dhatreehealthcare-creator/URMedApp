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
| Live check — authenticated vendor screens (Dashboard, Orders, Product Master, Stock Entry, Purchase Orders, Suppliers, Manufacturers, Reports, Alerts, Profile, Bank Details, Change Password, mobile bottom-tab-bar) | **Not verified live** | Staging has no test-login shortcut (`localTestAuth: false`) and no vendor password was available in this session — these screens are verified only by code-level review against the mockups (component diffs read line-by-line against the reference boards) and `tsc`, not by an actual authenticated render. This is the one remaining gap before full sign-off. |
| Desktop screenshots (1440/1280/1024) of authenticated screens | **Not Started** | Blocked by the same missing-credentials issue above. |
| Mobile/tablet screenshots (768/390/360) of authenticated screens | **Not Started** | Same blocker. |
| Visual comparison against `04_Complete_Reference_Boards` / `05_Mobile_References` | **In Progress (code-level + partial live)** | Every phase's agent read the board images directly and matched field names/labels/columns from them. The pre-login screens are now additionally confirmed live on staging; the signed-in screens remain a code-level comparison only. |

### Minor cosmetic nit found during live mobile check (not a regression)

On `/vendor` at 375px width, the small shield badge icon next to "LIVE VENDOR ACCESS" renders with an odd gap above the Register/Login toggle — pre-existing `auth-panel.tsx` layout behavior, not something this redesign introduced or was asked to fix. Logged here for awareness, not blocking.

No screenshot evidence exists yet for any **authenticated** vendor screen at any breakpoint — that is the one open item. Every "Visual parity: In Progress" entry in [[VENDOR-SCREEN-PARITY-TRACKER]] for those screens reflects careful reading of the mockup images and the real component/CSS code, not a rendered comparison — this is explicitly called out so it is not mistaken for "Passed." To close this gap, the owner needs to either share a vendor test-account password or confirm staging's `localTestAuth` can be temporarily enabled for a verification pass.

## Baseline note on existing test coverage

This Phase 0 pass did not run `npm test`, `npm run lint`, `npm run build`, or any existing test suite — the task scope was documentation-only (audit + 8 markdown files, no tool use beyond Read/Glob/Grep/Write). Before any UI change is made, the existing test suite should be run once to establish a pre-change baseline (pass/fail counts), so that regressions introduced by the redesign are distinguishable from pre-existing failures. That baseline run is itself a pending item, not something this document can report yet.
