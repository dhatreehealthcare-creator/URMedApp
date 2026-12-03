# URMED — End-to-End Assessment Executive Summary

**Assessment Date:** 2026-11-27  
**Repository:** `d:\Dhatree\URMedApp`  
**Audit Deliverables Directory:** `docs/audit/` (12 documents)

---

## 1. Architecture & Footprint Snapshot

- **Runtime**: Next.js `16.2.6` + React `19.2.6` packaged with **Vinext `0.0.50`** / Vite `8.0.13` as a Cloudflare Worker (`worker/index.ts`), backed by **Cloudflare D1** (SQLite), **Cloudflare R2** (`BUCKET`), **Supabase Auth**, **Razorpay**, **Resend**, and opt-in **OpenStreetMap/Leaflet**.
- **Codebase Metrics**:
  - **19** logical functional modules across **18** frontend page routes (`app/**/page.tsx`), **46** supporting app components/styles/helpers, and **70** `lib/*.ts` modules.
  - **62** API route files (`app/api/**/route.ts`) exporting **95** HTTP handlers.
  - **73** database tables (`db/schema.ts`), **49** SQL migrations (`27` functional + `22` legacy seed files), **97** SQLite triggers, **3** distinct active views, and **82** unique indexes.
  - **66** unit test files (`315` subtest cases) + **1** Miniflare end-to-end Worker integration suite (`tests/integration/phase0-api.integration.test.mjs`, `2,140` lines).

---

## 2. Requirements Coverage Summary

| Requirement Source | Total Items | Implemented | Partial | Missing / Unapproved Draft |
| --- | ---: | ---: | ---: | ---: |
| **Baseline (`urmed (1).docx` + Roadmap)** | **83** | **62 (74.7%)** | **20 (24.1%)** | **1 (1.2%)** |
| **Draft Multi-Branch SRS (`URMED_Developer_SRS.docx`)** | **61** | Single-store overlap only | Most single-store domains need multi-branch/GAP extensions | Multi-branch tenancy, transfers, shifts, wallet, subscriptions (`NEEDS CLARIFICATION`) |

---

## 3. Issues Summary by Severity

### Confirmed Issues (`21` Total: `17` Technical + `4` Security/Compliance)
*(Note: Some cross-cutting issues appear in their respective registers: `17` in `TECHNICAL-FINDINGS.md` and `4` in `SECURITY-AUDIT.md`.)*

| Severity | Technical (`TF-*`) | Security (`SA-*`) | Total | Key Items |
| --- | ---: | ---: | ---: | --- |
| **Critical** | 3 | 0 | **3** | `TF-001` Email outbox cron unwired (`worker/index.ts`, `vite.config.ts`); `TF-002` PostgreSQL migration blocked by 97 SQLite triggers & raw D1 SQL; `TF-003` Local build/lint/tests blocked on Windows/Node 20 & missing `node_modules` |
| **High** | 6 | 1 | **7** | `TF-004` Partial Razorpay refunds blocked; `TF-005` Sales return ignores discounts/GST & raw ID UI; `TF-006` `delivery_proof` upload returns 409; `TF-007` Rx review email `dedupeKey` collision; `TF-008` Reminders bypass outbox; `TF-009` `MAX(id)+1` race in expenses/categories; `SA-001` No real malware scanner on uploads |
| **Medium** | 5 | 2 | **7** | `TF-010` Homepage stub buttons (`app/page.tsx`); `TF-011` Permission check order on `vendor/operations` & `payments/refund`; `TF-012` Admin CSV export capped at 100 rows & lacks XLSX/PDF; `TF-013` Hardcoded delivery fees & missing MRP/barcode/P&L/Balance Sheet/IRN; `TF-014` POS Rx raw ID & pill reminder missing edit/delete; `SA-002` COD auto-marked paid on deliver; `SA-003` Admin delivery report internal fallback to private coords + auth ordering |
| **Low** | 3 | 1 | **4** | `TF-015` Dev `"codex-preview"` meta tag in layout & test; `TF-016` `vendor/setup` duplicate check `{ id: null }` quirk; `TF-017` Unused `examples/d1` & lagging roadmap doc; `SA-004` Breach/retention/backup automation incomplete |

### Suspected Issues Requiring Runtime Validation (`5` Total: `4` Technical + `1` Security)
- `TF-S01` (`High`): Customer email verification URL (`lib/customer-registration.ts` -> `/customer`) lacks dedicated hash exchange page while Supabase client sets `detectSessionInUrl: false`.
- `TF-S02` (`Medium`): Strict TypeScript compilation (`tsc --noEmit`) unverified due to absent `node_modules`.
- `TF-S03` (`Medium`): Per-request outbound `GET /auth/v1/user` latency/rate-limit exposure under load.
- `TF-S04` (`Low`): Client cart multi-vendor partial-failure recovery needs Playwright E2E validation.
- `SA-S01` (`Medium`): Production brute-force/rate limiting relies on unverified external Cloudflare WAF rules.

---

## 4. Top Risks & Blockers

1. **Silent Email Loss in Production (`TF-001`, `TF-007`, `TF-008`)**: Order confirmation, order tracking, and prescription review emails enqueue into `transactional_email_outbox`, which has **no wired Worker consumer**, while reminders bypass it completely.
2. **PostgreSQL Migration Complexity (`TF-002`, `TF-009`)**: 97 SQLite triggers, raw `getD1()` SQL across ~130 source files, manual `MAX(id)+1` keys, and D1 `.batch()` semantics make DB migration a dedicated engineering milestone—not a config change.
3. **Unverified Build/Typecheck/Suite on Host (`TF-003`)**: Zero dependencies installed (`node_modules` absent), Node `v20.20.2` vs `>=22.13.0`, and bash/Windows incompatibilities block local verification (`53` unit tests & Miniflare integration suite could not execute).
4. **Scope Ambiguity (`URMED_Developer_SRS.docx`)**: Decision needed from stakeholders on whether multi-branch SaaS tenancy (`TEN-01`..`06`, `TRF-01`..`02`, `POS-05`, `CRM-02`, `ADM-01`) belongs in current delivery scope or Phase 2/v2.

---

## 5. Recommended Implementation Sequence

1. **Stage 0 — Environment & Baseline Verification**:
   - Provision Node `>=22.13.0` + Git Bash / Linux CI runner, run `npm ci`, add `typecheck` script, fix `tests/build-preview-workflow.test.mjs` (`fileURLToPath`), verify `npx tsc --noEmit`, `npm run lint`, `npm run test:unit` (all 66 files), `npm run build`, and `npm run test:integration`.
2. **Stage 1 — Critical Production Defect Fixes (Current D1/Cloudflare Stack)**:
   - Wire `TRANSACTIONAL_EMAIL_OUTBOX_CRON` into `lib/scheduled-job-config.ts`, `vite.config.ts`, and `worker/index.ts`; move `reminder-processing.ts` to outbox; fix Rx review `dedupeKey`; add admin outbox/dead-letter monitoring API + UI.
   - Replace `MAX(id)+1` PK allocation in `lib/admin-expense.ts` & `lib/category-governance.ts` with atomic insert/lookup.
   - Validate customer email verification return flow (`TF-S01`) against live Supabase Auth and remove `"codex-preview"` dev meta tag for release.
3. **Stage 2 — High-Priority Functional & Security Completions**:
   - Fix partial Razorpay refunds (`TF-004`) and pro-rated GST/discount sales returns (`TF-005`) with order/receipt lookup UI.
   - Enable rider-scoped `delivery_proof` uploads (`TF-006`) and explicit COD cash collection capture (`SA-002`).
   - Standardize `requireVendorPermission` ordering (`TF-011`) and malware/file-type hardening (`SA-001`).
   - Complete frontend interactive gaps: `app/page.tsx` controls (`TF-010`), POS Rx capture link & pill reminder edit/delete (`TF-014`), full report CSV/XLSX/PDF export (`TF-012`), configurable delivery fees, and MRP/UOM/barcode rules (`TF-013`).
4. **Stage 3 — Financial Accounting & Compliance Modules**:
   - Confirm scope & build Chart of Accounts, Opening Balances, Trial Balance, P&L, Balance Sheet (`A-BAL-01`), IRP GST E-Invoice integration, breach workflow, and automated backup job.
5. **Stage 4 — Stakeholder Decision Gate (SRS Multi-Branch Scope vs Single-Store Launch)**:
   - Resolve `NEEDS CLARIFICATION` items in `URMED_Developer_SRS.docx` before undertaking multi-branch schema changes.
6. **Stage 5 — PostgreSQL Migration & Data Access Refactor**:
   - Introduce `db` repository/query abstraction (`drizzle-orm/node-postgres` / Hyperdrive or `postgres.js`), translate `db/schema.ts` to `pg-core`, port all `97` SQLite triggers + `3` views to PL/pgSQL, migrate legacy seed/production data with sequence resets, and execute full dual-run/integration verification.
7. **Stage 6 — Full E2E QA & Release Readiness**:
   - Add Playwright browser E2E coverage across Customer, Vendor (POS/Procurement/Rx), Delivery, and Admin workflows + live Supabase/Razorpay/Resend sandbox verification.
