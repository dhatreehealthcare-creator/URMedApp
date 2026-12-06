# Medby Staging Readiness Checklist (Group 6 Final Package)

**Repository:** `D:\Dhatree\URMedApp`  
**Branch:** `codex/dhatree-staging`  
**Target Domain (Free Staging Config):** `staging.medby.in`  
**Accounting / GL Gate:** `gl_enabled=0` (MUST remain `0` unless an explicit GL cutover is authorized)

---

## 1. Environment Variables & Secrets Configuration

Verify all required runtime variables are set in Cloudflare Workers / `.dev.vars` / staging secrets before deployment:

- **Database Mode:**
  - `URMED_USE_POSTGRES="0"` (D1 authoritative for free-tier staging via `scripts/prepare-free-staging-config.mjs`)
  - If PostgreSQL parity or staging PG is enabled later: `DATABASE_URL` pointing to isolated staging PostgreSQL (never production).
- **Authentication (Supabase):**
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `SUPABASE_SERVICE_ROLE_KEY` (server-side only; never exposed to client bundle)
  - Ensure `localTestAuth` / `test_accounts` remain disabled in public staging.
- **Storage (Cloudflare R2 / Supabase):**
  - R2 binding `medby-staging-documents` (configured in `scripts/prepare-free-staging-config.mjs`) for purchase invoices, prescription uploads, and delivery proof images.
- **Payments & Accounting (Disabled for Staging Gate):**
  - Keep live Razorpay keys unset / disabled (`integrations.payments === false`, `integrations.paymentWebhooks === false` unless test-mode keys are explicitly configured).
  - Keep `gl_enabled=0` (`settings.gl_enabled = '0'`). Do not enable GL posting in staging without explicit Stage 2C cutover approval.
- **Transactional Email Outbox:**
  - Resend / SMTP provider secret configured for outbox delivery; cron triggers remain `[]` in free-staging config (`triggers.crons = []`) unless paid/cron-enabled Worker plan is active.

---

## 2. Database Migration Order & Packaging

### A. D1 Migrations (Local / Full Repo)
- Apply all **65** D1 migrations in strict numerical order: `drizzle/0000_*.sql` through `drizzle/0064_*.sql`.
- Validate idempotency and catalog/manufacturer state locally:
  - `node scripts/validate-local-migrations.mjs` (verified: `migrations: 65, firstApplied: 65, repeatApplied: 0, manufacturerState: 3500, manufacturerAliases: 3500, manufacturerAudit: 1`).

### B. Free Public Staging D1 Packaging (`dist/free-staging-drizzle`)
- Run `node scripts/prepare-free-staging-migrations.mjs --write` to generate the **44** sanitized synthetic migrations (`0000_*`, `0001_synthetic_staging_catalog.sql`, and `0023`..`0064`), stripping legacy backups and fixed-password `test_accounts` (`0028`, `0029`).
- Run `node scripts/prepare-free-staging-config.mjs` to generate the staging Wrangler config targeting:
  - Worker: `urmed-staging-d1`
  - D1 Database: `urmed-staging-db`
  - R2 Bucket: `medby-staging-documents`
  - `URMED_USE_POSTGRES="0"`, `triggers.crons=[]`, route `staging.medby.in`

### C. PostgreSQL Migrations (When PG Service Is Provisioned)
- Apply `db/pg/0001_*.sql` through `db/pg/0011_*.sql` in order on an isolated staging/test PostgreSQL instance before running `tests/pg-bootstrap-schema.test.mjs` or `tests/admin-sales-report-returns.test.mjs`.

---

## 3. Build, Artifact Validation & Health Verification

Run and verify in order before deploying:
1. `npx tsc --noEmit` -> exit `0`
2. `npm run lint` -> `0` errors
3. `node scripts/validate-local-migrations.mjs` -> `65` applied, `0` repeat failures
4. `npm run build` (`vinext build`) -> exit `0`
5. `npm run validate:artifact` -> exit `0`
6. `npm run test:integration:built` -> **37/37** HTTP Worker integration scenarios pass against clean local D1/R2
7. Post-deploy smoke probe: `GET /api/runtime` returns `200` with expected `stage` and `integrations` flags.

---

## 4. Logging, Monitoring & Operational Controls

- **Health Endpoint:** `/api/runtime` reports runtime `stage`, database readiness, and integration flags (`payments`, `paymentWebhooks`, etc.).
- **Audit Trails:**
  - Inventory & Stock: `stock_ledger` (`physical_before`/`after`, `reserved_before`/`after`, `available_before`/`after`), `inventory_adjustments`, `cycle_counts`.
  - Prescriptions: `prescription_review_logs`, `prescription_clarification_requests`, `order_status_history`.
  - Procurement: `purchases`, `purchase_ocr_extractions`, `supplier_returns`, `audit_events`.
- **Rate Limiting & Upload Guards:** Prescription/PO uploads validate MIME type, file size, and tenant ownership before R2 write; metadata failures clean up orphaned R2 objects.

---

## 5. Backup & Rollback Procedures

- **D1 Backup:** Export a pre-migration D1 snapshot (`wrangler d1 export urmed-staging-db --remote --output backup-pre-deploy.sql`) before applying new migrations.
- **Worker Rollback:** Retain previous Cloudflare Worker deployment version ID (`wrangler versions list`) to roll back Worker code immediately if `/api/runtime` or smoke checks fail.
- **PostgreSQL Backup (when enabled):** Take `pg_dump` snapshot prior to `db/pg/0001..0011` rollout.

---

## 6. Explicit Prerequisites & Known Blockers (Verified at Group 6 Sign-off)

1. **Local PostgreSQL Service Unavailable (`ECONNREFUSED 127.0.0.1:55432`):**
   - `com.docker.service` is `Stopped` (`Manual`) and port `55432` refuses connections in the current non-elevated Windows environment.
   - As a result, `tests/admin-sales-report-returns.test.mjs:154` fails (`ECONNREFUSED`) and `tests/pg-bootstrap-schema.test.mjs` skips. Dynamic PostgreSQL parity remains **unverified** until Docker/PostgreSQL `55432` is started in an elevated/provisioned environment.
2. **Offline Preview Auth Gate:**
   - In local preview without live Supabase credentials, `/customer` and `/vendor` render protected auth gates (`"Authentication keys are not connected yet"`). Authenticated UI states are not visually testable in offline preview, though all authenticated API workflows are verified via `npm run test:integration:built` (`37/37`).
3. **Browser Font Asset Note in Local Preview:**
   - Local preview reported `net::ERR_ABORTED` on `/.vinext/fonts/...woff2` requests (falling back cleanly to system fonts); verify font asset serving on deployed Cloudflare Worker CDN during staging smoke check.
4. **Deployment / Git Authorization & Final Release Status:**
   - User authorized final commit on `codex/dhatree-staging`, merge to `main`, and staging deployment to `https://staging.medby.in` (`gl_enabled=0`, live payments disabled, production untouched).
