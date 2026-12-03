# URMED-SECURITY-02 — Controlled production dependency remediation

**Assessment date:** 3 December 2026 (Asia/Kolkata)  
**Scope:** The six findings in [URMED-SECURITY-01](URMED-SECURITY-01.md). Existing PostgreSQL migration work, D1 default behavior and application business logic were retained. This report records a local dependency change and verification; it does not authorize a production release.

## Result

The **production-only npm audit is clean (0 findings)** after controlled upgrades. All six originally identified packages now resolve to patched versions in the production dependency tree. The **full audit is not clean**: 32 development-tree findings remain, including Miniflare's separate `sharp@0.34.5` and a critical `react-server-dom-webpack@19.2.6` finding whose code appears in the Worker artifact. No advisory was suppressed. The current full-suite test baseline is also not clean, so the security change is **not a production go/no-go approval**.

## Pre-upgrade baseline

- Branch `main`, 218 `git status --porcelain` entries (193 individual untracked files when expanded with `-uall`); `package.json` and `package-lock.json` were already modified for PostgreSQL dependencies before this task. All existing work was preserved.
- Default PowerShell `node` was **20.20.2**, below `package.json`'s `>=22.13.0` and Vinext's `>=22` engines. A preinstalled Node **24.22.3** and Git Bash were used for build and tests. Linux CI was unavailable in this Windows environment.
- `vinext@0.0.50` peers: React/React DOM `^19.2.6`, `react-server-dom-webpack@^19.2.6`, Vite 7/8, plugin RSC `^0.5.23`. Its installed alias map covers `next/link`, `next/image`, `next/headers`, `next/font/google`, `next/og`, and navigation. `vite.config.ts` builds `worker/index.ts` with Cloudflare's Vite plugin, `nodejs_compat`, D1 and R2 bindings. D1 remains the default in `db/runtime.ts`; PostgreSQL requires explicit `URMED_USE_POSTGRES` opt-in.
- Baseline `npm audit --omit=dev --json`: **6 package findings** (1 critical, 4 high, 1 moderate). Full `npm audit --json`: **37** (3 critical, 17 high, 16 moderate, 1 low). Baseline Vinext production build and artifact validation passed; TypeScript `--noEmit` passed. This is a dependency-change baseline, not a fresh baseline of every business test.

```text
Before: next@16.2.6 → postcss@8.4.31 → nanoid@3.3.12, source-map-js@1.2.1
                    → baseline-browser-mapping@2.10.30
                    → sharp@0.34.5 (optional)
        @tailwindcss/postcss / vite → postcss@8.5.14 (development)
        miniflare@4.20260515.0 → sharp@0.34.5 (development)

After:  next@16.5.0 → postcss@8.5.23 → nanoid@3.3.20, source-map-js@1.3.0
                    → baseline-browser-mapping@2.11.41
                    → sharp@0.35.6 (optional; nested under Next)
        @tailwindcss/postcss / vite → postcss@8.5.23
        miniflare@4.20260515.0 → sharp@0.34.5 (development, unresolved)
```

## Changes and advisory resolution

Only `package.json` and `package-lock.json` were changed for dependencies. The direct manifest changes are `next` **16.2.6 → 16.5.0** and `eslint-config-next` **16.2.6 → 16.5.0**. A controlled `npm update source-map-js baseline-browser-mapping` then refreshed two transitive versions within existing ranges. No blanket `npm audit fix`, override, package suppression, application code change, or database migration was used. The npm resolver also selected the patched PostCSS, Nano ID and Next optional Sharp versions; their exact resolved versions were inspected in the lockfile and installed tree.

| Original package finding | Before | After in production tree | Audit disposition |
| --- | --- | --- | --- |
| `next` critical aggregate | 16.2.6 | 16.5.0 | Resolved in `--omit=dev`; includes the critical Windows server, image, `next/og`, and Cache Components advisories itemized in SECURITY-01. |
| `postcss` high aggregate | 8.4.31 production; 8.5.14 development | 8.5.23, shared | Resolved; Next 16.5.0 now pins 8.5.23. |
| `sharp` high aggregate | 0.34.5 shared | Next path 0.35.6 | **Production path resolved.** Separate Miniflare development path remains 0.34.5 and appears in full audit. No exception has been approved. |
| `nanoid` high aggregate | 3.3.12 | 3.3.20 | Resolved; checked above both 3.3.16 and 3.3.18 patch thresholds. |
| `source-map-js` high | 1.2.1 | 1.3.0 | Resolved; checked above 1.2.2. |
| `baseline-browser-mapping` moderate | 2.10.30 | 2.11.41 | Resolved; checked above 2.11.0. |

`npm ls --all --json` completed with exit 0. `npm ls --omit=dev` shows Next 16.5.0, PostCSS 8.5.23, Nano ID 3.3.20, source-map-js 1.3.0, baseline-browser-mapping 2.11.41 and Sharp 0.35.6. The installed full tree retains `miniflare@4.20260515.0 → sharp@0.34.5` as a development-only branch.

### Miniflare constraint

Both current `@cloudflare/vite-plugin@1.37.1` and `wrangler@4.92.0` depend on `miniflare@4.20260515.0`; that Miniflare release requires `sharp@^0.34.5`, which excludes patched 0.35.x. The latest checked stable Miniflare 4.20260730.0 uses Sharp 0.35.2, still below the last fix 0.35.5. Checked Miniflare 5 beta releases use Sharp 0.35.5, but adopting that line entails substantial Cloudflare tooling and beta compatibility changes. A forced Sharp override would cross Miniflare's declared semver constraint. **No safe small upgrade was established**, so this development-only finding remains open, with no suppression or claimed exception. Reassess when a stable compatible Cloudflare toolchain supplies a patched Sharp.

## Compatibility and regression evidence

| Check | Result |
| --- | --- |
| Vinext 0.0.50 / React 19 peer resolution | `npm ls --all` exit 0; Next API shim aliases remain present in installed Vinext. React and React DOM remain 19.2.6. |
| Vite/Tailwind/PostCSS production build | **PASS** on Node 24/Git Bash: 5 Vinext phases completed, including 1,720 client modules; artifact validator passed. Same build passed before upgrade. |
| TypeScript | **PASS**: `tsc --noEmit`, before and after. |
| ESLint | **PASS with 2 warnings, 0 errors**. New Next rule warnings concern existing `window.location.assign()` calls in `app/protected-role-route.tsx` and `app/vendor-setup.tsx`; no business-flow code was changed to silence them. |
| Focused D1/unit regressions | **PASS 82/82** across payment lifecycle, inventory and reservations, adjustments, sales returns/reporting, tax invoice, auth, role ownership, operational reports, date behavior and vendor alerts. |
| Full root unit suite | **FAIL 406/409 passed; 3 failed.** Two source-assertion checks in `tests/admin-authorization.test.mjs:181` and `tests/customer-registration.test.mjs:80` reject the existing auth UI/source shape. One SQLite fixture in `tests/stage2b-financial-correctness.test.mjs:573` lacks `sales_returns.return_category` used by current reporting SQL. No pre-upgrade full-unit run was captured, so these are not asserted to be pre-existing by test comparison; the failing source and fixture files were not changed by this task. |
| Built Worker D1/R2 integration | **PARTIAL / FAIL overall.** Isolated local D1/R2, mocked Supabase/Razorpay/Resend and real packaged Worker HTTP completed 25 cases, including auth/RBAC, registrations, inventory, reservations, procurement, returns/refunds, reporting, R2, email outbox and scheduled processing. It then stopped on `Stage 2C.2B` procurement→GL cutover with `NOT NULL constraint failed: accounting_periods.fiscal_year`. This uses isolated test state and does not alter shared PostgreSQL or GL state. No pre-upgrade full-integration run was captured. |
| PostgreSQL safe tests | **PASS 2/2:** prepaid FEFO parity used transaction-local temporary tables and `ROLLBACK`; admin reporting used temporary tables, covering grouping, totals, IST dates and delivery SLA. PostgreSQL suites that drop schemas/databases or write shared business data were deliberately excluded. |
| Worker image endpoint | **PASS local built-handler smoke:** mocked Cloudflare Images binding returned 200 for an allowed raster; SVG, external URL and oversized width returned 400; image CSP and `nosniff` were present. Native Sharp did not run. This does not test Cloudflare's live image transformation. |
| Artifact/dependency inspection | `dist/server/wrangler.json` retains `nodejs_compat`, D1 `DB`, R2 `BUCKET`, and scheduled handlers. A text scan of 27 server JS/MJS files found no `node_modules/next/`, `sharp`, `postcss`, `nanoid`, `source-map-js` or `baseline-browser-mapping` module-path markers. This is supporting static evidence, not a complete module-level attestation. |
| Linux CI | **NOT TESTED**; only Windows with preinstalled Node 24 was available. |

The integration failure is an application/test-fixture gate requiring a separate decision. It was not addressed by changing production business logic during this dependency task. The focused tests and artifact build do not override the failed full suites.

## Security verification and residual risk

- `npm audit --omit=dev --json`: **0 findings** after the upgrade, versus 6 before.
- Full `npm audit --json`: **32 findings** after, versus 37 before (2 critical, 14 high, 15 moderate, 1 low). This is not a clean full dependency audit. The residual `sharp@0.34.5` is restricted to the Miniflare development path in the installed tree, but remains unpatched.
- **P0, outside the original six:** `react-server-dom-webpack@19.2.6` is flagged critical by [GHSA-xqc2-xf4c-x3h3](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3) (`>=19.2.0 <19.2.9`) and [GHSA-wx67-qw84-cm4g](https://github.com/advisories/GHSA-wx67-qw84-cm4g) (`>=19.2.0 <19.2.8`). Although declared a dev dependency, React Server Components code, including `decodeReply`, was found in the built Worker files. **Do not treat the clean production-only audit as a safe-runtime assertion.** The checked patched RSC 19.2.9 peers require React/React DOM `^19.2.9`; moving that coupled set and validating Vinext is a separate compatibility change.
- **P1/P0 review:** Full audit also flags development-tool paths such as `cross-spawn`, `vinext` through `@vercel/og`/`image-size`, `undici`, `ws`, Vite, Wrangler and Cloudflare Vite plugin. Their installed/runtime reachability needs separate triage; no suppressions were added here.
- No live AWS, Cloudflare, Supabase, Razorpay, Resend or R2 integration was performed. No real payment or communication was sent.

## Git and accounting boundary

At the start, `main` contained 218 porcelain entries and extensive pre-existing migration/GL work; this task did not reset or discard them. The dependency-specific changes are the two manifest version pins and associated lockfile resolution; this report is new. The tracked-file `git diff --check` passed before staging; a later staged check reported existing Markdown hard-break trailing spaces across historical reports. A later user instruction requested pushing **all** changes. They were committed together on `codex/urmed-security-02` as `550c262` (337 files), leaving a clean worktree at that point. The push to `origin` was rejected with HTTP 403 because the configured GitHub identity lacks write permission to `dhatreehealthcare-creator/URMedApp`. The branch therefore remains local and unpublished; no deployment occurred.

A read-only, loopback PostgreSQL query after tests found `accounting_cutover_configs=0` rows and `journal_entries=0` rows. With no cutover configuration, GL remains effectively disabled and T0 unset. No **shared PostgreSQL** schema or business data was changed by this task; the local integration harness used disposable D1/R2 state, and the selected PostgreSQL tests used temporary tables. D1 is still the default runtime and PostgreSQL still requires explicit opt-in.

## Next actions

1. Triage and remediate the **bundled RSC critical advisory** with a paired React/React DOM/RSC version review and Vinext regression; rerun both audit modes.
2. Resolve the Miniflare Sharp development path when a stable compatible Cloudflare toolchain is available, or obtain an explicit, time-bounded security exception after exposure review. No exception is recorded here.
3. Resolve the three broad unit failures and the isolated D1 integration `fiscal_year` failure in their own business/test-fixture scope; then rerun the complete gates.
4. Run Linux CI and a staging Worker/image/security smoke before any production decision. Do not use this local upgrade as a deployment or cutover authorization.
