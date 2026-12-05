# URMED — Stage 0 Baseline Verification Report

**Verification Date:** 2026-11-27  
**Assessment Phase:** Stage 0 — Development Environment & Baseline Verification  
**Repository:** `d:\Dhatree\URMedApp`  
**Constraint Compliance:** No database schema edits, no migrations generated, no PostgreSQL changes, no business logic changes, no skipped/weakened tests.

---

## 1. Environment Configuration

| Component | Before Stage 0 | After Stage 0 Setup | Requirement (`package.json`) |
| --- | --- | --- | --- |
| **OS & Arch** | Windows NT `10.0.26300.0` (`X64`) | Unchanged | Cross-platform / Linux Sites CI |
| **Global Node.js** | `v20.20.2` (`C:\Program Files\nodejs\node.exe`) | Unchanged globally; **Portable Node.js `v22.23.5`** (SHA-256 verified) installed at `C:\Users\kiran\.local\node-v22.23.5` | `"node": ">=22.13.0"` |
| **npm** | `10.8.2` | `10.9.9` (via Node `v22.23.5`) | Reproducible lockfile v3 (`package-lock.json`) |
| **Bash Runtime** | `C:\Windows\System32\bash.exe` (WSL stub with no distro installed: `execvpe(bash) failed`) preceded Git Bash | Prepended `C:\Program Files\Git\bin` (`MINGW64_NT-10.0-26300`) ahead of `System32` in command `PATH` | Required by `npm run build`, `lint`, `test:integration:built`, `validate:artifact`, `start` |
| **Dependencies (`node_modules/`)** | Absent (`False`) | **Installed cleanly via `npm ci --no-audit --no-fund`** (`525` packages from `package-lock.json`) | Locked deps |

**Minimum Windows Setup Needed for Future Sessions / Developers**:
1. Ensure Node.js `>=22.13.0` (`C:\Users\kiran\.local\node-v22.23.5`) and Git Bash (`C:\Program Files\Git\bin`) precede Node 20 and `C:\Windows\System32` in `PATH` (or install Node 22+ system-wide + configure Git Bash/WSL2 distro).
2. Run `npm ci` once (`package-lock.json` is intact, no dependency upgrades performed).

---

## 2. Changes Applied in Repository (Stage 0 Test & Build Infrastructure Only)

All **4** source modifications are strictly infrastructure portability fixes for Windows paths and Node `spawn()` behavior; zero application logic or test assertions were changed or weakened.

| File | Change Summary | Reason |
| --- | --- | --- |
| `tests/build-preview-workflow.test.mjs` | Imported `fileURLToPath` (`node:url`) and converted `runner` URL via `fileURLToPath(...)` instead of `.pathname`. | On Windows, `new URL(...).pathname` produces `/D:/...`, causing `D:\D:\...` `MODULE_NOT_FOUND`. |
| `tests/customer-identity-source.test.mjs` | Converted `root` and `filesBelow()` directory URLs with `fileURLToPath(...)` (plus POSIX separator normalization for `relative()`). | Same Windows `URL.pathname` bug caused `ENOENT: scandir 'D:\D:\Dhatree\URMedApp\app\api'`. |
| `scripts/build-verified.sh` | Invoked `node "${SITES_PROJECT_ROOT}/node_modules/vinext/dist/cli.js" build` via `run-with-timeout.mjs` (preserving the `-x "${vinext}"` check). | Passing `.bin/vinext` directly to Node `spawn()` fails `ENOENT` on Windows because `.bin/vinext` is a POSIX shell wrapper. |
| `scripts/test-integration.mjs` | Resolved `node_modules/wrangler/bin/wrangler.js` and invoked it via `run(process.execPath, [wrangler, ...])`. | Spawning extensionless `.bin/wrangler` directly from Node on Windows fails `ENOENT` / `EINVAL`. |

---

## 3. Commands Executed & Results

All commands were executed individually with `PATH` set to Node `v22.23.5` + Git Bash (`C:\Program Files\Git\bin`).

| # | Check | Exact Command | Exit Code | Outcome Summary |
| --- | --- | --- | ---: | --- |
| 1 | **TypeScript** | `npx tsc --noEmit` | **0** | **PASS** — `0` compiler diagnostics under `strict: true` |
| 2 | **ESLint** | `npm run lint` | **0** | **PASS** — `eslint . --ignore-pattern dist --ignore-pattern .next` clean |
| 3 | **Unit Tests (Pre-Build)** | `npm run test:unit` | **1** | `298` subtests: `293` pass, `5` fail (before Windows path fix on `customer-identity-source` and before `dist/` existed) |
| 4 | **Production Build** | `npm run build` | **0** | **PASS** — All 5 Vinext/Vite build stages (`451` client refs, `235` server refs, `502` RSC, `1715` client, `241` SSR modules) + `validate-artifact.sh` passed |
| 5 | **Artifact Validation** | `npm run validate:artifact` | **0** | **PASS** — Verified `dist/server/index.js`, `wrangler.json`, `.openai/hosting.json`, D1 migrations, R2 `BUCKET`, and 3 crons |
| 6 | **Unit Tests (Post-Build)** | `npm run test:unit` | **1** | `298` subtests: **`297` PASS, `1` FAIL** (`0` cancelled, `0` skipped) |
| 7 | **Integration Tests** | `npm run test:integration` | **0** | **PASS** — Build + idempotent D1 migration apply (`0000`–`0048`) + **`20 / 20`** Miniflare D1/R2 scenarios passed |

---

## 4. Detailed Build, Lint, TypeScript, Unit & Integration Results

### 4.1 TypeScript & ESLint
- `npx tsc --noEmit`: Passed with 0 errors. Note `package.json` lacks a `"typecheck"` convenience script.
- `npm run lint`: Executed via `bash scripts/sites-env.sh -- eslint . --ignore-pattern dist --ignore-pattern .next` and passed with 0 errors/warnings.

### 4.2 Production Build & Artifact Validation
- `npm run build` produced `dist/client/`, `dist/server/index.js`, `dist/server/wrangler.json`, and `dist/.openai/` (including `hosting.json` + all 49 Drizzle SQL migrations).
- `npm run validate:artifact` confirmed `DB` D1 binding (`../.openai/drizzle`), `BUCKET` R2 binding, `ASSETS` client directory (`../client`), `fetch`/`scheduled` exports, and all 3 registered cron triggers (`*/5 * * * *`, `*/15 * * * *`, `30 0 * * *`).

### 4.3 Unit Tests (`npm run test:unit`) — Pre-Build vs Post-Build
- Pre-build run: `293` passed, `5` failed (`customer-identity-source.test.mjs`, `notification-preferences.test.mjs`, `product-alternates.test.mjs`, `product-master.test.mjs`, `rendered-html.test.mjs`).
- Post-build run (after `customer-identity-source.test.mjs` `fileURLToPath` fix and `npm run build`): **`297` passed, `1` failed**:
  - `tests/build-preview-workflow.test.mjs` (`2/2` pass)
  - `tests/customer-identity-source.test.mjs` (`4/4` pass)
  - `tests/product-alternates.test.mjs`, `tests/product-master.test.mjs`, `tests/rendered-html.test.mjs` — **all passed** once `dist/server/index.js` was built.
  - **Remaining single failure**: `tests/notification-preferences.test.mjs:155`.

### 4.4 Worker Integration Suite (`npm run test:integration`)
All **20** end-to-end Miniflare D1/R2 scenarios passed (`command exited with code 0`):
1. Test identities role/status/archive/admin boundaries
2. Vendor notification inbox privacy, tenant scope, versioned lifecycle & re-alerting
3. Saved customer addresses CRUD & scoping
4. Vendor order workflow (`sale.write`) authorization
5. Delivery location proof & published operational coordinates
6. Manufacturer governance proposals, concurrency, rename aliases & merges
7. Public marketplace private-location protection
8. Provider claims & idempotent vendor onboarding sync
9. Resumable customer verification
10. Draft vendor registration survival
11. Race-safe normalized email/phone conflict handling
12. Complete vendor registration package submission
13. Purchase lifecycle & supplier return bounds
14. Guarded inventory adjustments & cycle counts
15. Online reservation commit/release exactly-once semantics
16. Expired reservation payment rejection & scheduled recovery idempotency
17. Offline FEFO POS, Rx gate & atomic statutory/ledger/invoice evidence
18. Admin operational reports auth, bounds, CSV safety & delivery privacy
19. R2 uploads validation, ownership & metadata rollback cleanup
20. Post-run D1 & R2 transactional side-effect inspection

---

## 5. Failure Analysis (All Failures Observed Across Stage 0)

### 5.1 Remaining Unfixed Failure (`1`)

- **Test name**: `migration, API, UI, and notification call sites encode the profile-owned channel policy` (`tests/notification-preferences.test.mjs:155`)
- **Classification**: **Application/Test Drift (Test Infrastructure + Incomplete Outbox Refactor from Migration `0048`)**
- **Expected result**: Source-inspection regex confirms `app/api/orders/route.ts`, `app/api/orders/[id]/tracking/route.ts`, and `app/api/prescriptions/[id]/review/route.ts` enforce the profile-owned email channel eligibility policy.
- **Actual result**: Assertion fails at `tests/notification-preferences.test.mjs:170`:
  `The input did not match the regular expression /emailChannelEligibility\(db, profile\.id, "transactional"\)/` on `app/api/orders/route.ts` (same drift applies to lines 171–172 for `tracking/route.ts` and `prescriptions/[id]/review/route.ts`).
- **Root cause**: Migration `0048` (`lib/transactional-email-outbox.ts`) refactored those 3 API routes away from calling `emailChannelEligibility(...)` inline toward enqueueing into `transactional_email_outbox` (`prepareTransactionalEmailEnqueueStatement` / `enqueueTransactionalEmail`), deferring the `emailChannelEligibility` check to `processTransactionalEmailOutbox()`. However, `tests/notification-preferences.test.mjs` was never updated (and `processTransactionalEmailOutbox()` was never wired to a Worker cron, tracked as `TF-001` / `TF-018`).
- **Relevant source files**:
  - `tests/notification-preferences.test.mjs` (lines 155–173)
  - `app/api/orders/route.ts` (line 324)
  - `app/api/orders/[id]/tracking/route.ts` (line 226)
  - `app/api/prescriptions/[id]/review/route.ts` (line 117)
  - `lib/transactional-email-outbox.ts`
- **Proposed fix (Stage 1)**: Wire `TRANSACTIONAL_EMAIL_OUTBOX_CRON` into `worker/index.ts` and `vite.config.ts` (`TF-001`), update `tests/notification-preferences.test.mjs` lines 170–172 to assert outbox enqueueing across those 3 routes plus assert `emailChannelEligibility` enforcement inside `lib/transactional-email-outbox.ts` (`processTransactionalEmailOutbox`), and add a dedicated `transactional-email-outbox` scheduled delivery test. *(Not modified in Stage 0 per Rule 8.)*

### 5.2 Resolved Build/Test Infrastructure Failures (`4` Fixed + `3` Pre-Build Artifact Dependencies)

| Item / Test | Expected Result | Actual Failure Before Fix | Root Cause | Classification | Stage 0 Action |
| --- | --- | --- | --- | --- | --- |
| `tests/build-preview-workflow.test.mjs:8` | Executes `scripts/run-with-timeout.mjs` via `spawnSync` | `Cannot find module 'D:\D:\Dhatree\...\run-with-timeout.mjs'` | Used `URL.pathname` instead of `fileURLToPath` on Windows | **Test infrastructure issue** | Fixed with `fileURLToPath` (**now PASS**) |
| `tests/customer-identity-source.test.mjs:42` | Scans `app/api` for `customers` table refs | `ENOENT: scandir 'D:\D:\Dhatree\URMedApp\app\api'` | Used `URL.pathname` and `root.pathname` instead of `fileURLToPath` | **Test infrastructure issue** | Fixed with `fileURLToPath` (**now PASS**) |
| `npm run build` (`scripts/build-verified.sh`) | Invokes Vinext build cleanly | `spawn .../node_modules/.bin/vinext ENOENT` | Node on Windows cannot `spawn()` extensionless `.bin` POSIX sh wrappers | **Build/Environment script issue** | Fixed to run `node .../vinext/dist/cli.js build` (**now PASS**) |
| `npm run test:integration` (`scripts/test-integration.mjs`) | Runs Wrangler D1 migrations into local Miniflare state | `spawn .../node_modules/.bin/wrangler` fails on Windows | Same extensionless `.bin/wrangler` spawn on Windows | **Test harness issue** | Fixed to invoke `wrangler/bin/wrangler.js` via `process.execPath` (**now PASS**) |
| `tests/rendered-html.test.mjs:7` | Imports built `dist/server/index.js` & checks rendered `/` | `ERR_MODULE_NOT_FOUND: dist/server/index.js` when run pre-build | Test requires prior `npm run build` (as sequenced in `npm run test`) | **Build ordering dependency** | Documented; verified **PASS** after `npm run build` |
| `tests/product-alternates.test.mjs` & `tests/product-master.test.mjs` | Evaluates packaged route presence `{ skip: !read("../dist/server/index.js")... }` | File fails with `ENOENT` on `dist/server/index.js` when run before `npm run build` | Synchronous top-level `readFileSync` throws inside `{ skip: ... }` if `dist/` is missing | **Test infrastructure / build ordering** | Documented; verified **PASS** after `npm run build` |

---

## 6. Known Blockers & Operational Caveats Entering Stage 1

1. **Outbox Consumer Still Unwired (`TF-001`) + Failing `notification-preferences.test.mjs` (`TF-018`)**: First priority for Stage 1 before any live testing of order/prescription emails.
2. **Pre-Build Requirement for `npm run test:unit`**: Running `npm run test:unit` cleanly on a fresh checkout requires running `npm run build` first (or using `npm test`), because `rendered-html`, `product-master`, and `product-alternates` read `dist/server/index.js`.
3. **Windows Default Shell / Node PATH**: Global system defaults remain Node `v20.20.2` and `System32\bash.exe` (empty WSL); development terminals on this workstation must prepend `C:\Users\kiran\.local\node-v22.23.5` and `C:\Program Files\Git\bin` to `PATH`. Note also `npm run start` (`scripts/preview-production.sh`) and `npm run lint` (`scripts/sites-env.sh`) rely on Git Bash (`MINGW64`), whereas `npm run install:ci` (`scripts/install-ci.sh`) remains Linux-only due to `flock` and `/proc`.
4. **External Provider Sandboxes**: Live Supabase Auth, Twilio OTP, Razorpay test/live API, and Resend delivery remain mocked in `test:integration` until real staging credentials are supplied.
