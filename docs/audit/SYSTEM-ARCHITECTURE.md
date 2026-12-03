# URMED — System Architecture

## 1. High-Level Runtime Architecture

URMedApp runs as a **single Cloudflare Worker** built via Vite + Vinext (`vite.config.ts`, `worker/index.ts`) wrapping a Next.js 16 App Router application with Cloudflare D1 (SQLite) and Cloudflare R2 (`BUCKET`) bindings, supplemented by Supabase Auth, Razorpay, and Resend external services.

```
                         +-----------------------------+
                         |  Browser / Client SPA (SSR) |
                         |  Next.js App Router + React |
                         +--------------+--------------+
                                        | HTTPS (Bearer JWT / Test Cookie)
                                        v
+-------------------------------------------------------------------------------+
| Cloudflare Worker Entry (worker/index.ts)                                     |
|  - Installs D1 (env.DB), R2 (env.BUCKET), and typed runtime env globals       |
|  - fetch(): /_vinext/image optimization + Next handler + withSecurityHeaders  |
|  - scheduled():                                                               |
|      1. RESERVATION_RECOVERY_CRON   (*/5 * * * *)  -> releaseExpiredReservations|
|      2. REMINDER_PROCESSING_CRON    (*/15 * * * *) -> processDueReminders      |
|      3. VENDOR_INVENTORY_ALERT_CRON (30 0 * * *)   -> generateVendorInventoryAlerts|
|      [MISSING] TRANSACTIONAL_EMAIL_OUTBOX_CRON     -> NOT WIRED               |
+---------------+---------------------------------------+-----------------------+
                |                                       |
      +---------v----------+                  +---------v----------+
      | Cloudflare D1      |                  | Cloudflare R2      |
      | (SQLite)           |                  | (BUCKET)           |
      | 73 tables, 97 trigs|                  | Private documents  |
      | Drizzle schema +   |                  | Max 8 MB + quotas  |
      | Raw SQL batch()    |                  +--------------------+
      +--------------------+
                |
      +---------v--------------------------------------------------+
      | External Services                                          |
      |  - Supabase Auth (/auth/v1/user, /auth/v1/admin/*)         |
      |  - Razorpay (Orders, Verify HMAC, Refunds, Webhook HMAC)   |
      |  - Resend (Transactional email HTTP API)                   |
      |  - OpenStreetMap (Client-only Leaflet tiles on consent)    |
      |  - GST E-Invoice / IRN (Env-gated config check only)       |
      +------------------------------------------------------------+
```

---

## 2. Entry Points & Binding Mechanism

| Component | File | Mechanism |
| --- | --- | --- |
| Worker HTTP + Cron Entry | `worker/index.ts` | Intercepts `fetch()` (applies `withSecurityHeaders`, intercepts `/_vinext/image` when missing `IMAGES` binding) and `scheduled()`. Sets `globalThis.__URMED_D1__`, `globalThis.__URMED_R2__`, and `globalThis.__URMED_RUNTIME__` per request/event. |
| Vite / Vinext Build | `vite.config.ts` | Configures `@cloudflare/vite-plugin` (`sites()`), D1 binding (`DB`, migrations in `../.openai/drizzle`), R2 binding (`BUCKET`), and 3 cron triggers. |
| Build Output Plugin | `build/sites-vite-plugin.ts` | Copies `.openai/hosting.json` and `drizzle/` SQL migrations into `dist/.openai/` for deployment. |
| Database Binding Helper | `db/d1.ts`, `db/index.ts` | `getD1()` returns `globalThis.__URMED_D1__` (or `env.DB`). `getDb()` wraps D1 with `drizzle(d1, { schema })` (`db/index.ts`), though **99%+ of runtime code uses `getD1().prepare().bind()` directly rather than Drizzle query builder**. |
| Storage Binding Helper | `db/storage.ts` | `getR2()` returns `globalThis.__URMED_R2__`. |
| Runtime Environment | `lib/runtime-env.ts` | Reads typed secrets/vars from `globalThis.__URMED_RUNTIME__` with `process.env` fallback. |

---

## 3. Authentication, Identity & Session Flow

### 3.1 Production Authentication (Supabase Auth)
1. **Browser Client (`app/marketplace-client.ts`)**: Creates Supabase client using `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Stores access token in Supabase client storage and sends `Authorization: Bearer <jwt>` via `authenticatedFetch()`.
2. **Server Verification (`lib/auth-server.ts`)**:
   - Extracts Bearer token (`extractBearerToken`).
   - Verifies token live via `GET ${SUPABASE_URL}/auth/v1/user` (with `apikey` header) — no local JWT signature library needed, but introduces an outbound network call to Supabase on every authenticated API request.
   - Maps `auth_user_id` -> `account_profiles`. Only `status = 'active'` profiles are permitted.
   - `POST /api/auth/profile`: Synchronizes verified provider identity claims (`email`, `email_confirmed_at`, `phone`, `phone_confirmed_at`) into `account_profiles` and `vendors`, enforcing unique email/phone across active accounts via `identityConflictFromDatabaseError`.
3. **Self-Registration Guard**: Public signup (`POST /api/auth/profile`) rejects `role === 'admin'`; admin profiles must be pre-provisioned (`lib/auth-server.ts`, `lib/admin-access.ts`).
4. **Legacy Recovered Customers**: `customers` table (`0001_urmed_seed_support.sql`) holds legacy backup records with `password_reset_required = 1`. Per `lib/customer-identity.ts` (`RECOVERED_CUSTOMER_IDENTITY_POLICY`), recovered legacy customers **cannot authenticate** and have **no automatic linking** implemented.
5. **ChatGPT Sites Headers (`app/chatgpt-auth.ts`)**: Helper exists for reading `oai-authenticated-user-email` headers, **no longer accepted by admin auth** (verified by `tests/admin-authorization.test.mjs`).

### 3.2 Host-Gated Test Authentication (`lib/test-auth.ts`, `app/api/auth/test-login/route.ts`)
- Enabled **only** when `isTestAuthRuntimeAllowed(request, env)` is true (`localhost`, `127.0.0.1`, `*.test`, `*.local`, `APP_STAGE` in `integration`/`test`/`local` + valid `INTEGRATION_TEST_AUTH_SECRET`).
- Uses SHA-256 hashed bearer tokens or `urmed_test_token` cookie stored in `test_sessions` -> `test_accounts` -> `account_profiles`.

---

## 4. Authorization & Multi-Tenancy Model

| Role / Context | Guard Function | Scope Enforcement |
| --- | --- | --- |
| Customer | `requireLocalProfile(request, ["customer"])` | `customer_profile_id = profile.id` across addresses, orders, prescriptions, reminders, notifications, invoices, documents. |
| Vendor Owner / Staff | `requireVendorPermission(request, permission)` (`lib/vendor-access.ts`) | Resolves active `vendorId` from `vendors.profile_id = profile.id` (`owner`) or active `vendor_staff` (`pharmacist`, `inventory_manager`, `counter_staff`, `delivery_coordinator`) and checks fine-grained permission matrix (`inventory.read/write`, `purchase.read/write`, `sale.read/write`, `delivery.manage`, `prescription.review`, `product.submit`, `staff.manage`). |
| Operational Vendor Gate | `currentOperationalVendorPredicate` (`lib/operational-vendor.ts`) | Enforces **live runtime validity** on public discovery and checkout: vendor must be `submitted`, `approved`, `verified`, non-suspended, AND have >= 1 active non-expired verified `vendor_licences` AND >= 1 active non-expired verified `pharmacists` record. |
| Delivery Rider | `requireLocalProfile(request, ["delivery"])` | Restricted to `delivery_agents.profile_id = profile.id` and active assignments assigned to that rider. |
| Administrator | `requireAdminProfile(request)` (`lib/admin-access.ts`) | Verifies Bearer token + active `account_profiles` row with `role = 'admin'`. |

**Critical Architectural Note on Tenancy (`URMED_Developer_SRS.docx` vs Current Code)**:
The current data model is **single-store-per-vendor** (`vendors.id` is the tenant key; `vendor_staff` attaches staff to one `vendor_id`). There is **no `organizations` -> `branches` hierarchy** or cross-branch stock transfer architecture as proposed in the draft `URMED_Developer_SRS.docx`.

---

## 5. Data Consistency & Concurrency Model

- **SQLite D1 Batching**: Multi-step financial/inventory mutations (`orders`, `purchases`, `offline_sales`, `inventory_adjustments`, `expenses`, `manufacturer_governance`, `vendor_notifications`) use `db.batch([...])` as atomic SQLite transactions.
- **Database Trigger Enforcement (`97` triggers)**: Critical business invariants — immutable `audit_events`, `stock_ledger`, `statutory_register_entries`, `tax_invoices`, `offline_sales`, reservation state transitions, FEFO/stock reservation checks, expiry quarantine, and manufacturer governance state machine — are enforced inside SQLite triggers (`BEFORE INSERT`/`BEFORE UPDATE` with `RAISE(ABORT, ...)`).
- **Idempotency & Optimistic Concurrency**:
  - Client/provider idempotency keys on `orders.idempotency_key`, `offline_sales.idempotency_key`, `payment_events.provider_event_id`, `transactional_email_outbox.dedupe_key`.
  - Version checks (`version = ?`) on vendor notifications, notification preferences, manufacturer requests.
- **PostgreSQL Migration Implication**: Because `db/schema.ts` uses `drizzle-orm/sqlite-core`, all 62 routes + 70 lib files execute raw SQLite SQL (`date('now')`, `datetime(...)`, `COLLATE NOCASE`, `GLOB`, `INSERT OR IGNORE`, `json_valid`, `changes()`), and 97 SQLite triggers hold business rules, **migrating to PostgreSQL requires porting both raw SQL queries and all 97 SQLite triggers/views**, not just switching Drizzle dialect.

---

## 6. Security & Privacy Architecture

- **Response Headers (`lib/security-headers.ts`)**: Applied by `worker/index.ts` on all responses (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, CSP `frame-ancestors 'none'`).
- **Private Cache Control**: Authenticated user/vendor/admin API endpoints return `Cache-Control: private, no-store` (`app/api/auth/profile`, `orders`, `customer/*`, `vendor/*`, `documents/[id]`).
- **Location Privacy (`lib/location-privacy.ts`)**: `vendors.address`, `latitude`, `longitude` represent private legal registration details and are redacted from public `/api/catalog` responses (`vendor_public_locations` is a separate opt-in public pickup/service point).
- **Field-Level Encryption (`lib/encryption.ts`)**: `vendor_bank_accounts.account_number_encrypted` is encrypted using AES-GCM (`BANK_ENCRYPTION_KEY`) and masked (`account_last4`); full decryption is restricted to active administrators (`POST /api/admin/vendor-compliance`, action `reveal_bank`).
- **Private R2 Storage (`lib/document-access.ts`)**: Documents stored in R2 are served only via authenticated `GET /api/documents/[id]` with purpose- and relationship-based authorization (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`).
