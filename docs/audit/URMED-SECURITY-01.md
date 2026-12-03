# URMED-SECURITY-01 — Production dependency security triage

**Assessment:** 3 December 2026 (Asia/Kolkata)  
**Scope:** Read-only review of the six package-level findings in `npm audit --omit=dev --json`, the checked-in `package-lock.json`, installed `node_modules`, URMedApp source, and the existing Vinext Worker artifact. No dependency, application, database, or infrastructure changes were made.

## Decision

**Remediate before production release.** The six findings are real version matches, not a clean audit. The critical result is the `next` package aggregate: it includes multiple distinct critical advisories and vulnerable `postcss` and `sharp` paths. The known critical Next.js execution paths are **not reachable in the current Vinext/Cloudflare Worker configuration** based on source and local artifact inspection; this is a configuration-specific assessment, not proof that a future Node/Windows Next server or different image pipeline would be safe. Do not promote the current dependency tree on that inference alone. Perform the controlled upgrades and staging verification below.

## Method and dependency evidence

- Baseline: [URMED-PRODUCTION-READINESS-01](URMED-PRODUCTION-READINESS-01.md). Worktree: `main`, 218 `git status --porcelain` entries before this report; all pre-existing changes were preserved. `.npmrc` disables *automatic* audit during install; the explicit read-only `npm audit --omit=dev --json` returned **1 critical, 4 high, 1 moderate package findings**.
- `package.json` pins `next` **16.2.6** as a direct runtime dependency; `vinext` **0.0.50**, `miniflare`, Vite and Tailwind are declared dev dependencies. The project requires Node `>=22.13.0`; the reviewed `next@16.5.0` registry metadata requires Node `>=20.9.0` and accepts React 19. The installed React is 19.2.6.
- `npm ls --omit=dev` retains `next` and the five other flagged packages through its dependency/optional-dependency tree. That is **install classification**, not proof those modules execute in the deployed Worker. `npm ls --all` also shows separate development paths.
- The current request handler is `worker/index.ts`, importing `vinext/server/app-router-entry` and `vinext/server/image-optimization`. `/_vinext/image` uses the Cloudflare `IMAGES` binding and asset fetch. The actual Worker does not invoke the native Next image optimizer. `next.config.ts` has no custom image/rewrite/cache configuration. A source search under `app`, `worker`, and `src` found no `next/og`, `ImageResponse`, `use cache`, `next/image`, or direct `sharp` calls. The checked `dist/server` JavaScript files contain no `node_modules/next/`, `node_modules/sharp/`, `node_modules/postcss/`, `node_modules/nanoid/`, `node_modules/source-map-js/`, or `node_modules/baseline-browser-mapping/` markers. This is supporting static evidence, not a complete runtime trace or deployed-bundle attestation.
- `pg@8.23.1` and `pg-cloudflare@1.4.1` are installed production dependencies, and `@supabase/supabase-js@2.112.2` is direct. None of these packages is among the six results. The six-result audit does **not** establish that database, authentication, cryptography, or all development dependencies are vulnerability-free.

```text
urmed-pharmacy
├─ next@16.2.6 [direct production]
│  ├─ postcss@8.4.31 [exact Next pin]
│  │  ├─ nanoid@3.3.12
│  │  └─ source-map-js@1.2.1
│  ├─ baseline-browser-mapping@2.10.30 [^2.9.19]
│  └─ sharp@0.34.5 [optional ^0.34.5]
├─ @tailwindcss/postcss@4.2.1 [development]
│  ├─ postcss@8.5.14 → nanoid@3.3.12, source-map-js@1.2.1
│  └─ @tailwindcss/node → source-map-js@1.2.1
├─ miniflare@4.20260515.0 [development] → sharp@0.34.5 [^0.34.5]
├─ vite@8.0.13 [development] → postcss@8.5.14
└─ react-server-dom-webpack@19.2.6 [development] → webpack → browserslist → baseline-browser-mapping@2.10.30
```

The versions and path labels above were checked against `package-lock.json` and installed `npm ls`; `postcss@8.5.14` is lockfile `dev:true`, while the Next copy `8.4.31` and the shared `sharp`, `nanoid`, `source-map-js`, and `baseline-browser-mapping` entries are not. `sharp` is also a development dependency path through Miniflare. Lockfile flags can reflect hoisting and multiple dependents.

## Six package findings

| Package finding | Installed version | Audit severity | Current classification | Priority / minimum patched version |
| --- | --- | --- | --- | --- |
| `next` | 16.2.6 | Critical | NOT REACHABLE IN CURRENT CONFIGURATION for known Next-specific paths | P0 / 16.5.0 |
| `postcss` | 8.4.31, 8.5.14 | High | DEVELOPMENT-ONLY execution observed | P0 / 8.5.23 |
| `sharp` | 0.34.5 | High | NOT REACHABLE IN CURRENT CONFIGURATION; Miniflare development path | P0 / 0.35.5 advisory minimum, 0.35.6 for Next 16.5.0 |
| `nanoid` | 3.3.12 | High | NOT REACHABLE IN CURRENT CONFIGURATION for vulnerable input | P1 / 3.3.18 |
| `source-map-js` | 1.2.1 | High | DEVELOPMENT-ONLY execution observed | P1 / 1.2.2 |
| `baseline-browser-mapping` | 2.10.30 | Moderate | DEVELOPMENT-ONLY execution observed | P1 / 2.11.0 |

Reproduce the inventory without writes using `npm audit --omit=dev --json`, `npm ls next nanoid postcss sharp source-map-js baseline-browser-mapping --all`, and `npm ls --omit=dev`. Inspect `package-lock.json` package entries and the imports in `worker/index.ts` and Vinext's installed alias map (`node_modules/vinext/dist/index.js`). The audit is a registry snapshot and may change; retain its raw output in the future remediation review if a durable machine-readable record is required.

### 1. `next@16.2.6` — CRITICAL aggregate, direct dependency

**Classification:** **NOT REACHABLE IN CURRENT CONFIGURATION** for the identified Next server, native image, `next/og`, and Cache Components paths; **P0 remediation** because the package is installed as production, contains several unauthenticated RCE advisories, and a future runtime change could expose it. Audit package range is an aggregate (`9.3.4-canary.0 - 16.4.4`), not a single flaw. The installed 16.2.6 is within all Next advisory ranges listed below. `npm audit` proposes `next@16.5.0`, the first reviewed version beyond the aggregate range.

**Critical root causes and practical exposure:**

| Advisory | Affected 16.x / first fixed | Exploit requirement and URMedApp exposure |
| --- | --- | --- |
| [GHSA-p293-qw3h-jr36](https://github.com/vercel/next.js/security/advisories/GHSA-p293-qw3h-jr36) | `<16.3.3` / 16.3.3 | Unauthenticated RCE on a **Windows-filesystem Next server** using Pages/App Router without Cache Components. URMedApp development is on Windows, but the assessed application server is a Cloudflare Worker with Vinext; no Windows Next server was found in the intended runtime. A later `next start` deployment on Windows would change this conclusion. |
| [GHSA-2xp9-vwfh-vxw4](https://github.com/vercel/next.js/security/advisories/GHSA-2xp9-vwfh-vxw4) | `<16.3.3` / 16.3.3 | Unauthenticated native image optimizer RCE on AVIF handling. The Worker routes image optimization to Vinext/Cloudflare Images; it does not call Next's native AVIF optimizer. |
| [GHSA-vcvr-r3jv-pc5j](https://github.com/vercel/next.js/security/advisories/GHSA-vcvr-r3jv-pc5j) | `>=16.2.0 <16.3.6` / 16.3.6 | Node `next/og` `ImageResponse` RCE with attacker-influenced image content. No application `next/og`/`ImageResponse` import was found, and Vinext aliases `next/og` to its own implementation. |
| [GHSA-2464-fhr4-w9xw](https://github.com/vercel/next.js/security/advisories/GHSA-2464-fhr4-w9xw) | `<=16.4.0` / 16.4.1 | Unauthenticated SVG image optimization RCE involving native librsvg on glibc Linux. Current `/_vinext/image` uses Cloudflare Images and the Vinext optimizer rejects SVG by default; this does not validate a future native Next optimizer configuration. |
| [GHSA-673q-mjm6-r5xr](https://github.com/vercel/next.js/security/advisories/GHSA-673q-mjm6-r5xr) | `<=16.4.0` / 16.4.1 | Unauthenticated RCE in App Router Cache Components when a `use cache` function returns multiple typed arrays with attacker-controlled input. No `use cache` directive was found in the application source. |

Other Next advisories found by the **same explicit audit**, with their 16.x affected range and first patched version (all affect the installed 16.2.6):

| Range / first fixed | Advisory IDs and severity | Affected feature |
| --- | --- | --- |
| `<16.2.11` / 16.2.11 | [6gpp-xcg3-4w24](https://github.com/advisories/GHSA-6gpp-xcg3-4w24) H; [m99w-x7hq-7vfj](https://github.com/advisories/GHSA-m99w-x7hq-7vfj) H; [89xv-2m56-2m9x](https://github.com/advisories/GHSA-89xv-2m56-2m9x) H; [68g3-v927-f742](https://github.com/advisories/GHSA-68g3-v927-f742) M; [4633-3j49-mh5q](https://github.com/advisories/GHSA-4633-3j49-mh5q) M; [4c39-4ccg-62r3](https://github.com/advisories/GHSA-4c39-4ccg-62r3) M; [p9j2-gv94-2wf4](https://github.com/advisories/GHSA-p9j2-gv94-2wf4) H; [q8wf-6r8g-63ch](https://github.com/advisories/GHSA-q8wf-6r8g-63ch) M; [955p-x3mx-jcvp](https://github.com/advisories/GHSA-955p-x3mx-jcvp) M | Middleware/proxy bypass, Server Action DoS/SSRF, body cache confusion, Edge Server Action payload, rewrite SSRF, SVG image DoS, Server Function disclosure. These need a real Next server and relevant feature/configuration; none is demonstrated through the current Vinext Worker artifact. |
| `<16.3.8` / 16.3.8 | [4jqv-mc3x-m676](https://github.com/advisories/GHSA-4jqv-mc3x-m676) M; [39w2-rjm5-chcv](https://github.com/advisories/GHSA-39w2-rjm5-chcv) L; [f87g-xv8r-7p7x](https://github.com/advisories/GHSA-f87g-xv8r-7p7x) M; [mcj8-r9mp-w47p](https://github.com/advisories/GHSA-mcj8-r9mp-w47p) M; [cjq9-62q9-8jv4](https://github.com/advisories/GHSA-cjq9-62q9-8jv4) H | SSG/ISR cache poisoning, development MCP disclosure, metadata image routing, and Next image SSRF. |
| `<=16.4.0` / 16.4.1 | [p3m5-59mp-jv5r](https://github.com/advisories/GHSA-p3m5-59mp-jv5r) H | Server Actions DoS. |
| `<=16.4.4` / 16.5.0 | [vc7v-qv4w-wrv8](https://github.com/advisories/GHSA-vc7v-qv4w-wrv8) M; [7qx7-33qx-rqx2](https://github.com/advisories/GHSA-7qx7-33qx-rqx2) M; [f3mh-rxg3-f5g2](https://github.com/advisories/GHSA-f3mh-rxg3-f5g2) M; [pc58-hwjq-p385](https://github.com/advisories/GHSA-pc58-hwjq-p385) M; [rhh4-g77r-r9qj](https://github.com/advisories/GHSA-rhh4-g77r-r9qj) M | Cache/root-parameter leak, SVG rejection bypass, Edge HttpOnly header exposure, self-hosted response injection, binary `use cache` cross-user leakage. |

**Remediation / compatibility:** Review a direct `next` move from 16.2.6 to **16.5.0** together with matching `eslint-config-next` (currently 16.2.6). `next@16.5.0` metadata pins `postcss@8.5.23` and allows `sharp@^0.35.6`, helping clear the transitive production findings. Check Vinext 0.0.50's Next API aliases and peer expectations, React/RSC behavior, Vite build, ESLint, image endpoint, routing, authorization and Worker deploy bundle. Do not apply a broad automatic `npm audit fix` without reviewing the resulting tree.

### 2. `postcss@8.4.31` (Next) and `8.5.14` (build) — HIGH aggregate, transitive

**Advisories:** [GHSA-qx2v-qp2m-jg93](https://github.com/advisories/GHSA-qx2v-qp2m-jg93) moderate, `<8.5.10`, unescaped `</style>` in CSS stringification causing XSS where output is embedded into HTML; [GHSA-6g55-p6wh-862q](https://github.com/advisories/GHSA-6g55-p6wh-862q) high, `<=8.5.11`, attacker-controlled CSS `sourceMappingURL` arbitrary file read; [GHSA-r28c-9q8g-f849](https://github.com/advisories/GHSA-r28c-9q8g-f849) high, `<=8.5.17`, previous-map path traversal; [GHSA-fxqj-rqcc-2cmp](https://github.com/postcss/postcss/security/advisories/GHSA-fxqj-rqcc-2cmp) moderate, `<=8.5.22`, incomplete fix when `from` is unset, capable of reading local `.map` files and propagating source content into a generated map. **Minimum common patched version: 8.5.23.**

**Classification:** **DEVELOPMENT-ONLY** for observed URMedApp execution; the 8.4.31 copy is nonetheless production-installed through Next. Exploitation of the map issues requires attacker-influenced CSS accepted by a PostCSS process and, for disclosure, accessible output maps. The app does not run a user-CSS compilation service; the current Worker artifact does not show PostCSS code. The XSS issue additionally requires unsafe HTML embedding. The project build/dev pipeline does run PostCSS on repository CSS, so compromised build input remains a realistic supply-chain precondition. `next@16.2.6` **exact-pins** 8.4.31: a lockfile-only resolution cannot remove that copy. Review `next@16.5.0` plus resolution of the build copy to 8.5.23; regression-test CSS rendering, Tailwind, source maps and build. Watch for PostCSS parser/stringifier output differences.

### 3. `sharp@0.34.5` — HIGH aggregate, transitive optional/native

**Advisories:** [GHSA-f88m-g3jw-g9cj](https://github.com/advisories/GHSA-f88m-g3jw-g9cj) high, `<0.35.0`, vulnerable native image libraries; [GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c) high, `<0.35.4`, libheif/AVIF native image issue; [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) high, `<0.35.5`, librsvg/SVG native RCE path. **Minimum common patched release: 0.35.5**; Next 16.5.0's optional range starts at **0.35.6**.

**Classification:** **NOT REACHABLE IN CURRENT CONFIGURATION** for the deployed Worker, with a **DEVELOPMENT-ONLY** Miniflare path. The affected operation is native decoding/transformation of malicious AVIF/SVG or other crafted images. URMedApp's Worker image endpoint uses Cloudflare Images, not native `sharp`; native packages cannot be assumed to execute in that Worker. Reassess if images are processed by a Node sidecar or Next image optimizer. Upgrade Next and resolve its optional sharp to at least 0.35.6; Miniflare's current `^0.34.5` range does **not** accept 0.35.x, so a full-tree clean audit may need a compatible Miniflare release or carefully reviewed override. Native ABI, platform binaries and image output changes require Windows and target-Worker smoke checks.

### 4. `nanoid@3.3.12` — HIGH aggregate, transitive

**Advisories:** [GHSA-28wg-ghj8-5hjv](https://github.com/advisories/GHSA-28wg-ghj8-5hjv) high, `<3.3.16`, negative-size input to `nanoid/non-secure` can hang the process; [GHSA-2v37-7h3g-55p8](https://github.com/advisories/GHSA-2v37-7h3g-55p8) high, `<3.3.18`, zero-size custom generator can hang. **Minimum common patched version: 3.3.18.**

**Classification:** **NOT REACHABLE IN CURRENT CONFIGURATION** for the vulnerable input pattern. It is installed under PostCSS (and thus under Next's production tree), but no application call to these Nano ID generators or attacker-controlled size was found. PostCSS uses internally determined identifiers. An untrusted generator size in a future endpoint would change exposure. Resolve 3.3.18 within existing PostCSS semver ranges; test build CSS/source maps. Note that `postcss@8.5.23` metadata permits `nanoid@^3.3.16`, which can still select vulnerable 3.3.16/17 unless the final lockfile is checked.

### 5. `source-map-js@1.2.1` — HIGH, transitive

**Advisory:** [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q), high, `>=1.0.0 <1.2.2`; crafted indexed source-map section offsets can cause event-loop denial of service. **Patched: 1.2.2.**

**Classification:** **DEVELOPMENT-ONLY** for observed execution; installed in the production tree through Next's PostCSS copy. Exploitation requires an attacker-controlled source map parsed by the process. No user-provided map parser route was found in the Worker; build/dev tools process maps from project/dependencies. Resolve 1.2.2 within existing ranges, test Vite/Tailwind builds and source-map handling. `postcss@8.5.23` still allows `source-map-js@^1.2.1`, so verify the resolved lockfile explicitly.

### 6. `baseline-browser-mapping@2.10.30` — MODERATE, transitive

**Advisory:** [GHSA-w5vr-8v7q-w6rv](https://github.com/advisories/GHSA-w5vr-8v7q-w6rv), moderate, `>=2.0.0 <2.11.0`; invalid/conflicting mapping parameters call `process.exit()` and terminate the Node process rather than throwing. **Patched: 2.11.0.**

**Classification:** **DEVELOPMENT-ONLY** for observed execution; production-installed via Next and development-installed via Browserslist/webpack. A remote attacker would need influence over inputs passed to this package in a long-lived server; no such app route was found. Resolve 2.11.0 under Next's `^2.9.19` range; test browser-target calculation, CSS output and build. Browser baseline data may change generated targets even on a patch/minor update.

## Upgrade order and verification gates

1. **P0:** In a separately authorized change, update direct `next` to **16.5.0** and align `eslint-config-next`; inspect Vinext compatibility and actual lockfile diff. This is the minimum reviewed direct upgrade clearing the Next aggregate. It changes Next internals that Vinext emulates, so test rather than assume compatibility.
2. **P0:** Ensure every installed PostCSS copy is **>=8.5.23**, every native sharp copy used by Next is **>=0.35.6**, Nano ID is **>=3.3.18**, source-map-js is **>=1.2.2**, and baseline-browser-mapping is **>=2.11.0**. Investigate Miniflare's sharp constraint separately; avoid forcing a native major/minor compatibility change without its tests. Re-run both `npm audit --omit=dev` and full `npm audit`, and inspect `npm ls --all` after the authorized install.
3. **P0:** Build and inspect the exact deploy artifact for Next/native-image code and module resolution. Exercise `/_vinext/image` with allowed raster, malformed AVIF, SVG, internal/external URL attempts, and content-type/size limits; test server actions, auth/RBAC, route rewrites, cache isolation and security headers on the intended Worker staging runtime. Include representative Windows local development and Linux CI checks. Confirm no unintended Node `next start` deployment path.
4. **P1:** Run TypeScript, ESLint, production build/artifact validation, non-destructive D1 and PostgreSQL tests, payment/auth/invoice/COD regression, then provider-mocked end-to-end tests. Any future `next/og`, `use cache`, native image processing, or online CSS/map compilation needs its own threat review.

## Limits and operational boundary

This was static/source/lockfile/registry triage plus explicit audit; it did not execute exploit payloads, install candidate versions, rebuild with upgrades, inspect a deployed Worker, test live providers, or establish production readiness. The installed dependency tree can differ from a future production-only install or bundled artifact. The report does not assert that a particular vulnerable Next internal is absent solely because a textual marker was absent. External advisories and registry versions were checked as of the assessment date and should be refreshed at implementation time.

The task did not change GL state or business data. The preceding readiness baseline recorded local `gl_enabled=0`, T0 unset and zero journals; those values were not re-queried for this dependency-only investigation. No package or lockfile edits, dependency installation, commit, push, deployment or infrastructure operation occurred.
