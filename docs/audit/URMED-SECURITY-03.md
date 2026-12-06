# URMED-SECURITY-03 — Remaining security and test remediation

**Local assessment:** 3 December 2026 (Asia/Kolkata). **Decision: NOT READY — REMEDIATION REQUIRED.** This is not production clearance. Work stayed on `codex/urmed-security-02` from `b5d9a06`; no commit, push, deployment, remote infrastructure or shared database change was made.

## Baseline and method

Read [SECURITY-01](URMED-SECURITY-01.md), [SECURITY-02](URMED-SECURITY-02.md), the D1 migrations, accounting-period rules, and the Vinext/RSC sources. The worktree was clean at start. Initial `npm audit --json` returned **32 package findings** (2 critical, 14 high, 15 moderate, 1 low); `npm audit --omit=dev --json` returned **0**. The root unit suite reproduced **406/409** pass, and the disposable local D1/R2 Worker suite reproduced the `accounting_periods.fiscal_year` NOT NULL failure after 25 cases. The build command is `scripts/build-verified.sh`, which invokes `vinext build` through `scripts/run-with-timeout.mjs` and then `scripts/validate-artifact.sh`. The pre-change Worker artifact included `decodeReply` and `decodeAction` in `dist/server/index.js`.

The default Windows shell has Node 20.20.2, below the declared engine. Tests/builds used the preinstalled Node 24.22.3 and Git Bash. Linux CI was unavailable. The six production dependency upgrades from SECURITY-02 were preserved.

## Critical RSC root cause and fix

Vinext 0.0.50's App Router RSC entry imports `decodeReply`, `decodeAction`, `decodeFormState`, and rendering from `@vitejs/plugin-rsc/rsc` (`node_modules/vinext/dist/entries/app-rsc-entry.js`). `@vitejs/plugin-rsc@0.5.26` imported its **vendored** `react-server-dom-webpack` implementation through `dist/react/rsc.js`, and that vendor copy identified itself as **19.2.6**. The direct `react-server-dom-webpack@19.2.6` was also installed. This is why a production-only audit, which omits dev-declared framework packages, missed a critical runtime code path. The built Worker had RSC server decode symbols; they are framework request/server-action paths, so absence of an application `use cache` directive is not sufficient to dismiss exposure. No exploit was attempted, and exact exploit preconditions for URMedApp were not proven.

The initial critical advisories were [GHSA-xqc2-xf4c-x3h3](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3), RSC unauthenticated RCE, affected `>=19.2.0 <19.2.9`, and [GHSA-wx67-qw84-cm4g](https://github.com/advisories/GHSA-wx67-qw84-cm4g), affected `>=19.2.0 <19.2.8`. The second critical package was `cross-spawn@7.0.6` under ESLint, [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), a development-tool command execution issue, affected `<7.1.0`.

Changed the matched React trio to **react/react-dom/react-server-dom-webpack 19.2.9**, upgraded `@vitejs/plugin-rsc` **0.5.26 → 0.5.41** within Vinext's `^0.5.23` peer range, and resolved `cross-spawn` **7.0.6 → 7.1.2** within ESLint's range. Plugin RSC 0.5.41's vendored package declares **19.3.1**, outside both cited affected 19.2.x ranges; the rebuilt `dist/server/index.js` has `decodeReply`/`decodeAction`, contains 19.2.9 version markers and no 19.2.6 markers. RSC functionality was retained. `npm ls --all` has no invalid peer tree; full audit has **zero critical**. These checks support remediation of the identified RSC advisories, though static markers and local tests are not a live exploit assessment.

## All 32 original package findings

The table lists the **30 still-open package findings** from the final full audit, including installed version, advisory IDs (or aggregate child path), severity and shortest installed dependency path. All are dev-declared in npm's tree; that label alone does not prove absence from the Worker. `react-server-dom-webpack` and `cross-spawn`, the two original critical rows, are recorded immediately after the table as **resolved**. An aggregate row inherits child findings; it is not a separate exploit.

| Package | Installed version | Severity | Advisory ID(s) or aggregate source | Shortest dependency path | Artifact / reachability; status |
| --- | --- | --- | --- | --- | --- |
| @babel/core | 7.29.0 | low | GHSA-4x5r-pxfx-6jf8 | eslint-config-next → eslint-plugin-react-hooks → @babel/core | Build/lint/codegen path; no Worker request path established; OPEN |
| @cloudflare/vite-plugin | 1.37.1 | high | aggregate via miniflare, wrangler, ws | @cloudflare/vite-plugin | Local emulator/toolchain; no Worker request path established; OPEN |
| @esbuild-kit/core-utils | 3.3.2 | moderate | aggregate via esbuild | drizzle-kit → @esbuild-kit/esm-loader → @esbuild-kit/core-utils | Build/lint/codegen path; no Worker request path established; OPEN |
| @esbuild-kit/esm-loader | 2.6.5 | moderate | aggregate via @esbuild-kit/core-utils | drizzle-kit → @esbuild-kit/esm-loader | Build/lint/codegen path; no Worker request path established; OPEN |
| @typescript-eslint/eslint-plugin | 8.59.3 | moderate | aggregate via @typescript-eslint/type-utils, @typescript-eslint/utils | eslint-config-next → typescript-eslint → @typescript-eslint/eslint-plugin | Build/lint/codegen path; no Worker request path established; OPEN |
| @typescript-eslint/parser | 8.59.3 | moderate | aggregate via @typescript-eslint/typescript-estree | eslint-config-next → typescript-eslint → @typescript-eslint/parser | Build/lint/codegen path; no Worker request path established; OPEN |
| @typescript-eslint/type-utils | 8.59.3 | moderate | aggregate via @typescript-eslint/typescript-estree, @typescript-eslint/utils | eslint-config-next → typescript-eslint → @typescript-eslint/eslint-plugin → @typescript-eslint/type-utils | Build/lint/codegen path; no Worker request path established; OPEN |
| @typescript-eslint/typescript-estree | 8.59.3 | moderate | aggregate via minimatch | eslint-config-next → typescript-eslint → @typescript-eslint/typescript-estree | Build/lint/codegen path; no Worker request path established; OPEN |
| @typescript-eslint/utils | 8.59.3 | moderate | aggregate via @typescript-eslint/typescript-estree | eslint-config-next → typescript-eslint → @typescript-eslint/utils | Build/lint/codegen path; no Worker request path established; OPEN |
| @vercel/og | 0.8.6 | moderate | aggregate via satori | vinext → @vercel/og | Potential Worker via Vinext; exact vulnerable path unproven; OPEN |
| brace-expansion | 5.0.6, 1.1.14 | high | GHSA-3jxr-9vmj-r5cp, GHSA-mh99-v99m-4gvg, GHSA-rgw5-rvv9-x895, GHSA-q2hr-2g5m-vwhr, GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p | eslint → minimatch → brace-expansion | Build/lint/codegen path; no Worker request path established; OPEN |
| browserslist | 4.28.2 | high | GHSA-c83g-rgw3-j3cx, GHSA-73wf-gq98-2v4g | react-server-dom-webpack → webpack → browserslist | Build/lint/codegen path; no Worker request path established; OPEN |
| drizzle-kit | 0.31.10 | moderate | aggregate via @esbuild-kit/esm-loader | drizzle-kit | Build/lint/codegen path; no Worker request path established; OPEN |
| esbuild | 0.18.20, 0.25.12, 0.28.0, 0.27.3 | moderate | GHSA-67mh-4wv8-2f99, GHSA-g7r4-m6w7-qqqr | drizzle-kit → esbuild | Build/lint/codegen path; no Worker request path established; OPEN |
| fast-uri | 3.1.2 | high | GHSA-v2hh-gcrm-f6hx, GHSA-7p8r-x3mc-p8w7, GHSA-f65p-4m7j-42xc, GHSA-fph4-wmhf-6fwf, GHSA-jqff-g426-hqxp, GHSA-4c8g-83qw-93j6, GHSA-qw65-cvwx-89v3, GHSA-hrr3-gc8f-f4qj, GHSA-w74x-v6f9-j3xg, GHSA-xhq7-xmqj-769h, GHSA-333x-w4r6-6crp | react-server-dom-webpack → webpack → schema-utils → ajv → fast-uri | Build/lint/codegen path; no Worker request path established; OPEN |
| fflate | 0.7.4 | moderate | GHSA-px8p-9vwx-vf98 | vinext → @vercel/og → satori → @shuding/opentype.js → fflate | Potential Worker via Vinext; exact vulnerable path unproven; OPEN |
| image-size | 2.0.2 | high | GHSA-5p2g-fcmc-qvqq, GHSA-w3rx-r6r6-pgpr | vinext → image-size | Potential Worker via Vinext; exact vulnerable path unproven; OPEN |
| js-yaml | 4.1.1 | high | GHSA-h67p-54hq-rp68, GHSA-52cp-r559-cp3m, GHSA-5p4m-2wfm-xmqj, GHSA-2883-xcg3-v3hh | eslint → @eslint/eslintrc → js-yaml | Build/lint/codegen path; no Worker request path established; OPEN |
| miniflare | 4.20260515.0 | high | aggregate via sharp, undici, ws | miniflare | Local emulator/toolchain; no Worker request path established; OPEN |
| minimatch | 3.1.5, 10.2.5 | moderate | GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 | eslint → minimatch | Build/lint/codegen path; no Worker request path established; OPEN |
| satori | 0.16.0 | moderate | GHSA-wx4j-mvgx-mqwp | vinext → @vercel/og → satori | Potential Worker via Vinext; exact vulnerable path unproven; OPEN |
| sharp | 0.34.5, 0.35.6 | high | GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c, GHSA-wq5f-xc86-pv6w | miniflare → sharp | Local emulator/toolchain; no Worker request path established; OPEN |
| terser | 5.47.1 | moderate | GHSA-6jpm-p5cq-9q44 | vite → terser | Build/lint/codegen path; no Worker request path established; OPEN |
| typescript-eslint | 8.59.3 | moderate | aggregate via @typescript-eslint/eslint-plugin, @typescript-eslint/parser, @typescript-eslint/typescript-estree, @typescript-eslint/utils | eslint-config-next → typescript-eslint | Build/lint/codegen path; no Worker request path established; OPEN |
| undici | 7.24.8 | high | GHSA-vmh5-mc38-953g, GHSA-p88m-4jfj-68fv, GHSA-hm92-r4w5-c3mj, GHSA-g8m3-5g58-fq7m, GHSA-pr7r-676h-xcf6, GHSA-8xcm-r25x-g524, GHSA-4cwx-7wf7-3272, GHSA-m8rv-5g2x-5cg5, GHSA-jr45-8vmc-qm54, GHSA-v3r7-h72x-cjcm, GHSA-35p6-xmwp-9g52, GHSA-pmjh-fq2x-6v4x, GHSA-r53p-7pc4-xj5r, GHSA-rfgv-xxqx-mfg5, GHSA-3xpg-4rpp-hhhm, GHSA-2jfj-6hjv-fm6j, GHSA-2gqq-gqf2-x968, GHSA-w293-vg96-wgc3, GHSA-8436-99hf-9mmv, GHSA-rx4f-c7p8-82vq, GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472, GHSA-xjj6-f33q-929c, GHSA-4w7w-5xrc-9h26, GHSA-2m5v-pch6-74hx, GHSA-qrxm-fqhp-jwvm, GHSA-9fm3-97px-rjf6, GHSA-55wc-3pg8-jfw6, GHSA-vxpw-j846-p89q | miniflare → undici | Local emulator/toolchain; no Worker request path established; OPEN |
| vinext | 0.0.50 | high | aggregate via @vercel/og, image-size | vinext | Potential Worker via Vinext; exact vulnerable path unproven; OPEN |
| vite | 8.0.13 | high | GHSA-v6wh-96g9-6wx3, GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-587h-7wmj-h5pm, GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22, GHSA-fx2h-pf6j-xcff | vite | Build/lint/codegen path; no Worker request path established; OPEN |
| wrangler | 4.92.0 | high | aggregate via esbuild, miniflare | wrangler | Local emulator/toolchain; no Worker request path established; OPEN |
| ws | 8.18.0 | high | GHSA-58qx-3vcg-4xpx, GHSA-96hv-2xvq-fx4p, GHSA-37g9-w4hg-h9qr | @cloudflare/vite-plugin → ws | Local emulator/toolchain; no Worker request path established; OPEN |
| zod | 4.4.3 | high | GHSA-mrhx-c7xc-m3w5 | eslint-config-next → eslint-plugin-react-hooks → zod | Build/lint/codegen path; no Worker request path established; OPEN |

| Original critical finding | Initial → final | Dependency path / artifact / reachability | Status |
| --- | --- | --- | --- |
| `react-server-dom-webpack`, GHSA-xqc2-xf4c-x3h3 and GHSA-wx67-qw84-cm4g | 19.2.6 → 19.2.9 | Vinext → `@vitejs/plugin-rsc` and direct dev peer; RSC decode symbols **present and request-reachable** in Worker | **Resolved for cited versions**; paired plugin vendor 19.3.1 |
| `cross-spawn`, GHSA-ghv9-86vm-4v8m | 7.0.6 → 7.1.2 | ESLint → cross-spawn; build/lint host process, not Worker request code | **Resolved** |

**Per-row reachability and disposition:** `vinext`, `image-size`, `@vercel/og`, `satori`, and `fflate` are framework/image paths and **potentially Worker-reachable** depending on actual image/OG calls; package-path string absence is inconclusive because bundling inlines code. `miniflare`, `sharp@0.34.5`, `@cloudflare/vite-plugin`, `wrangler`, `undici`, `ws`, and Vite are local Worker emulator/build tooling; native Miniflare Sharp is not the Worker image binding. `browserslist`, `fast-uri`, `brace-expansion`, `@babel/core`, `@typescript-eslint/*`, `typescript-eslint`, `minimatch`, `js-yaml`, `zod`, `esbuild`, `@esbuild-kit/*`, `drizzle-kit`, and `terser` are build/lint/code-generation chains. All **30 table findings remain open**; no suppression or exception was applied. For each, the minimum remediation is an advisory-patched version along its listed path, subject to owner version constraints and the build/runtime regression gates. The grouped path classification is based on imports and local artifact inspection; where a package's implementation is bundled without its name, runtime presence and exploitability require a focused bundle/module trace. The image/OG group receives priority over tooling-only findings because Vinext is part of the Worker application architecture.

### Miniflare and Sharp

Miniflare 4.20260515.0 requires `sharp@^0.34.5`; current stable Miniflare 4.20260730.0 uses `sharp@0.35.2`, still below the 0.35.5 fix. A checked Miniflare 5 beta has patched Sharp but would require broad Cloudflare toolchain changes. The patched `sharp@0.35.6` remains on the Next optional path, while **0.34.5 remains development-only under Miniflare**. No incompatible override or beta toolchain was introduced. This open native-image finding matters for local emulation with untrusted images; it is not evidence of native Sharp execution in the Cloudflare Worker.

## Test fixes and results

1. `tests/admin-authorization.test.mjs` had a source-text assertion that expected a registration switch without the added `!config?.localTestAuth` guard. The updated assertion now requires that guard; it still checks admin login gating and role controls.
2. `tests/customer-registration.test.mjs` rejected the mere presence of local-test-auth helpers, although the application now has a guarded local PostgreSQL test route. The revised assertions continue to reject fixture credentials and the public test-login route, and explicitly require same-origin plus explicit PostgreSQL selection in the local route.
3. `tests/stage2b-financial-correctness.test.mjs` used an old in-memory `sales_returns` schema and a credit sale without an invoice. The fixture now has the real return category, receivable offset, replay fields, and an immutable invoice snapshot matching the sale/vendor. This preserves the production rule that only invoiced completed sales enter gross reporting. The three focused financial tests pass.
4. `scripts/test-integration.mjs` seeded `accounting_periods` without required `fiscal_year`. The disposable D1 table has a NOT NULL column and the business function `fiscalYearForPeriodCode` uses Indian April–March FY labels. The harness now supplies that same derived value for vendor and platform periods. No migration or production GL rule changed.

| Validation | Result |
| --- | --- |
| Full root unit suite, Node 24 | **409/409 pass** after fixture/assertion fixes and final dependency changes |
| Disposable D1/R2 Worker integration, mocked providers | **PASS, 31/31 cases** after fiscal-year fix and final RSC/plugin upgrade |
| Safe PostgreSQL tests | **2/2 pass**: FEFO parity with transaction-local tables/rollback; admin reporting with temp tables |
| Vinext production build and artifact validator | **PASS** after React/RSC/plugin upgrades |
| Built Worker image smoke | **PASS**: raster 200; SVG, external URL and oversized width 400; CSP and `nosniff` present |
| TypeScript | **PASS** `tsc --noEmit` |
| ESLint | **PASS** 0 errors, 2 existing Next navigation warnings |
| `npm ls --all --json` | **PASS** exit 0; no invalid peer dependencies |
| `npm audit --omit=dev --json` | **0 findings**, same as initial state |
| Full `npm audit --json` | **30 findings**: 0 critical, 14 high, 15 moderate, 1 low (initial 32 included 2 critical) |
| Linux CI/live providers | **NOT TESTED** in this local Windows assessment |

**Commands and exit codes:** With preinstalled Node 24 first on `PATH`, `bash scripts/build-verified.sh` exited 0; `node node_modules/typescript/bin/tsc --noEmit` exited 0; `bash scripts/sites-env.sh -- node node_modules/eslint/bin/eslint.js . --ignore-pattern dist --ignore-pattern .next` exited 0; `node --experimental-strip-types --test` over all root `tests/*.test.mjs` exited 0 (409 pass); `bash scripts/test-integration.sh` exited 0 (31 cases); and `node --experimental-strip-types --test tests/pg/prepaid-fefo-parity.test.mjs tests/pg/admin-reporting-pg.test.mjs` exited 0 with `PG_FEFO_TEST=1` and a loopback PostgreSQL URL (2 pass). `npm ls --all --json` exited 0. Explicit `npm audit --json` returned 30 findings (its own nonzero vulnerability exit); `npm audit --omit=dev --json` returned 0 findings. No test was counted from page rendering or HTTP status alone: the integration suite asserts state, authorization and related D1 records.

The isolated integration harness uses disposable D1/R2 and mocked Supabase, Razorpay and Resend. Its GL-mode scenarios do not enable GL in shared PostgreSQL. A read-only loopback PostgreSQL query after testing found `accounting_cutover_configs=0` and `journal_entries=0`: effective `gl_enabled=0`, T0 unset, zero journals. No shared schema or business data was modified. Other PostgreSQL suites that drop schemas/databases were excluded. D1 remains the default; PostgreSQL opt-in and database transaction implementations were not changed. Safe money handling code and PostgreSQL triggers were not edited.

## Remaining risk and decision

**NOT READY — REMEDIATION REQUIRED.** The cited critical RSC and cross-spawn findings were fixed and the broad tests now pass, but 30 full-audit findings remain, including high framework/image chains with reachability not fully resolved and development Miniflare Sharp. A checked latest Vinext 1.4.7 is a major move from 0.0.50 and changes its OG dependency; Vite 8.4.1 is available but was not introduced without a separate toolchain regression scope. Before production clearance, triage the Vinext image/OG chain with actual bundle reachability, update supported toolchain versions or document approved exceptions, run Linux CI and staging Worker security tests, and re-run both audits. No production cutover, deployment, GL activation, T0, or journal posting was performed.

