# URMedApp — Stage 2C.2F Phase 0 Validation & Test Report

**Stage:** Stage 2C.2F — Opening Balances & Accounting Cutover (Phase 0 Technical Remediation)  
**Date:** 2026-11-30 IST  
**Validated Runtime Environment:**
- **Node.js `v22.23.5`** (`C:\Users\kiran\.local\node-v22.23.5\node.exe`, **`npm 10.9.9`** — prepended to session `PATH` without modifying global Node installation or `package.json`)
- Git Bash (`C:\Program Files\Git\bin\bash.exe`)
- Python `3.13.14` (`sqlite3`)

---

## 1. Final Validation Suite Results (Under `Node.js v22.23.5`, Post-Final-Edit)

All 6 required checks were executed sequentially after the final code and test-fixture edits:

| Check | Command | Exit Code | Counts & Observed Result |
| :--- | :--- | :---: | :--- |
| **TypeScript Typecheck** | `npx tsc --noEmit` | **`0`** | **PASSED** (`0` errors) |
| **ESLint** | `npm run lint` | **`0`** | **PASSED** (`0` errors, `0` warnings) |
| **Production Build** | `npm run build` (`vinext build`, Vite `8.0.13`) | **`0`** | **PASSED** — all 5 Vite/RSC/client/SSR build passes completed cleanly and built artifact verified |
| **Artifact Validation** | `npm run validate:artifact` *(after fresh build)* | **`0`** | **PASSED** — `Validated Sites artifact: Worker handlers, D1 migrations, R2, client assets, scheduled jobs, and hosting bindings are aligned.` |
| **Full Unit Test Suite** | `npm run test:unit` (`node --experimental-strip-types --test tests/*.test.mjs`) | **`0`** | **PASSED** — **`365` tests, `365` passed, `0` failed, `0` skipped, `0` cancelled** (`4868.7ms`) |
| **Built Worker Integration Suite** | `npm run test:integration:built` | **`0`** | **PASSED** — **`31` / `31` D1/R2 API integration checks passed**, repeatable migration check passed (`Phase 0 D1/R2 API integration suite passed`) |

---

## 2. Regressions Identified & Resolved During Node 22 Validation

During the initial Node `v22.23.5` unit run (`349/359`), `10` failures were surfaced and fixed without weakening any test assertions:

1. [`lib/cod-custody.ts`](file:///D:/Dhatree/URMedApp/lib/cod-custody.ts) (`resolveCodDiscrepancy`): Moved `await assertPlatformGlActive(input.db, resolutionDate)` immediately after idempotency replay validation (before `cod_discrepancies` lookup) so disabled `platform.gl_enabled = 0` fails closed with `409 platform_gl_disabled` before touching discrepancy records.
2. [`tests/stage2c2d-cod-custody.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2d-cod-custody.test.mjs): Added pre-`0058` `supplier_payments` table DDL in `setupStage2c2dDb` so `0058_stage2c2f_phase0_reconciliation_guards.sql` trigger `supplier_payments_insert_guard` attaches cleanly (`8/8` tests pass).
3. [`tests/admin-expense-atomicity.test.mjs`](file:///D:/Dhatree/URMedApp/tests/admin-expense-atomicity.test.mjs): Completed mock `accounting_cutover_configs` schema (`approved_by_profile_id`, `approval_note`, `activated_at`, `created_at`, `updated_at`) and set active `cutover_date = '2026-08-01'` to distinguish `409 admin_expense_gl_blocked` from `409 pre_cutover_backdate_blocked` (`5/5` tests pass).
4. [`tests/stage2c2f-phase0-remediation.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2f-phase0-remediation.test.mjs): Replaced nonexistent `approvePurchaseOrder` import with `transitionPurchaseOrder(..., { action: "approve" })`, aligned pre-`0050` fixture DDL (`offline_sales`, `offline_sale_items`, `offline_sale_events`, `sales_return_items`, `purchase_orders`, `purchase_order_items`), and supplied required `source` metadata on `postBalancedJournalEntry` test calls (`7/7` tests pass).

After these fixes, all `6` full-suite commands (`tsc`, `lint`, `build`, `validate:artifact`, `test:unit`, `test:integration:built`) passed cleanly with exit code `0`.

---

## 3. Migration 0058 Verification (Direct SQLite & D1 Execution)

- [`drizzle/meta/_journal.json`](file:///D:/Dhatree/URMedApp/drizzle/meta/_journal.json) registers `59` sequential entries (`idx` `0`–`58`), ending with `0058_stage2c2f_phase0_reconciliation_guards`.
- `git diff` across `0000`–`0057` confirmed all prior migrations are unmodified.
- Python `3.13.14` `sqlite3` verified both fresh (`0000`–`0058`) and populated upgrade (`0000`–`0057` with seeded rider `1120` opening JE `5000p` + partial PO `10500p` + receipt `4200p` -> `0058`) paths with zero data loss, view columns verified `(5000, 5000, 0)`, and trigger `supplier_payments_insert_guard` rejecting `4201p` while permitting `4200p`.
- `npm run test:integration:built` additionally applied all `59` packaged migrations repeatedly against local Cloudflare D1/Miniflare (`applying all packaged migrations to clean local D1 state` + `proving migration application is repeatable`).

---

## 4. Phase 0 Final Safety Verification

- **Migration `0058` registered:** Verified at `idx: 58` in [`drizzle/meta/_journal.json`](file:///D:/Dhatree/URMedApp/drizzle/meta/_journal.json).
- **Migrations `0000`–`0057` unchanged:** `git diff` empty.
- **`gl_enabled = 0` preserved:** Zero runtime callers invoke `configureVendorGlCutover` / `configurePlatformGlCutover`; zero production/migration `INSERT INTO accounting_cutover_configs` enabling GL.
- **Zero opening balances / opening journals posted** in runtime or migrations.
- **No `T0` date configured** anywhere.
- **No unapproved CoA accounts added** (`lib/gl-seed.ts` & `0051`–`0057` diff empty).
- **No GST opening-balance representation implemented.**
- **Zero git commits or pushes occurred** (`git log -n 2 --oneline`: `17ff958`, `b6fc394`).
