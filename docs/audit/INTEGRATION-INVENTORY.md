# URMED — External Integrations & Scheduled Jobs Inventory

## 1. External Service Integrations (`7` Identified)

| # | Integration | Purpose | Configuration / Env Bindings (`lib/runtime-env.ts`) | Implementation Files | Status & Gaps |
| --- | --- | --- | --- | --- | --- |
| 1 | **Cloudflare D1** | Primary transactional relational database (SQLite) | Worker binding `DB` (`vite.config.ts`, `.openai/hosting.json`) | `db/d1.ts`, `db/index.ts`, `db/schema.ts`, `worker/index.ts` | Active. Raw D1 `.prepare().bind()` / `.batch()` used directly across routes/libs; Drizzle ORM wrapper minimally used. |
| 2 | **Cloudflare R2** | Private document object storage (licences, pharmacist certs, Rx, PO files) | Worker binding `BUCKET` (`vite.config.ts`, `.openai/hosting.json`) | `db/storage.ts`, `lib/document-upload-quota.ts`, `lib/document-access.ts`, `app/api/documents/**` | Active. 8 MB max + profile/vendor byte/count quotas. Lacks real malware scanning (`malware_status` stops at magic-byte `content_validated`). `delivery_proof` upload returns HTTP 409. |
| 3 | **Supabase Auth** | User authentication, signup, email confirmation, password reset, phone OTP, Admin user inspection | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | `app/marketplace-client.ts`, `lib/auth-server.ts`, `app/account-access.tsx`, `app/vendor-verification-return.tsx` | Active. Server validates Bearer tokens via live `/auth/v1/user` HTTP call per request. Implicit email confirmation uses `#access_token` hash handled on `/vendor/verification-return`; customer return points to `/customer`. |
| 4 | **Razorpay** | Online order payment capture, signature verification, webhook reconciliation, full refunds | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `NEXT_PUBLIC_RAZORPAY_KEY_ID`, `RAZORPAY_WEBHOOK_SECRET` | `lib/razorpay.ts`, `lib/payment-lifecycle.ts`, `lib/bounded-request-body.ts`, `app/api/payments/razorpay/*`, `app/api/webhooks/razorpay/route.ts` | Partial. Online order creation, signature check (`HMAC-SHA256`), webhook idempotency (`payment_events`), and full refunds work; **partial refunds blocked** (`webhooks/razorpay/route.ts` line 93 requires `refund.amount === order.totalPaise`). |
| 5 | **Resend** | Transactional email delivery (`order_placed`, `order_status_changed`, `prescription_reviewed`, reminders) | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | `lib/resend.ts`, `lib/transactional-email-outbox.ts`, `lib/reminder-processing.ts` | **Critically Incomplete**. Outbox enqueueing works on orders/tracking/Rx review, **but the outbox consumer cron is NOT wired** in `worker/index.ts` or `vite.config.ts`. Reminder processing still calls `sendTransactionalEmail` directly instead of using the outbox. |
| 6 | **OpenStreetMap / Leaflet** | Interactive location pin selection (customer addresses, vendor private/public locations) | None (client-side consent-gated `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png`) | `app/geo-location-picker.tsx`, `lib/geo.ts` | Active. Consent gate keeps OSM tiles unloaded until user opts in. Admin store map (`app/admin-store-map.tsx`) is tile-free SVG. |
| 7 | **GST E-Invoice / IRN Connector** | Government IRP / E-Invoice IRN registration for tax invoices | `EINVOICE_API_URL`, `EINVOICE_API_KEY` | `lib/runtime-env.ts`, `app/api/admin/operations/route.ts` (line 55), `app/operations-centers.tsx` (line 72) | **Stub / Configuration Check Only**. No IRP submission client, payload generator, QR code, or API integration exists; `admin/operations` only reports whether env vars are non-empty. |

---

## 2. Internal & Test Authentication Integrations

- **Test Auth Harness (`lib/test-auth.ts`, `app/api/auth/test-login/route.ts`)**:
  - Secret: `INTEGRATION_TEST_AUTH_SECRET`, `APP_STAGE`.
  - Enabled strictly on hostnames matching `localhost`, `127.0.0.1`, `*.test`, `*.local` with stage gating.
- **Data Encryption (`lib/encryption.ts`)**:
  - Secret: `BANK_ENCRYPTION_KEY` (AES-GCM symmetric encryption for `vendor_bank_accounts`).
- **ChatGPT Sites Proxy Headers (`app/chatgpt-auth.ts`)**:
  - Reads `oai-authenticated-user-email` / `oai-authenticated-user-full-name`; verified unused for authentication bypass in `lib/admin-access.ts` and `tests/admin-authorization.test.mjs`.

---

## 3. Background Jobs & Scheduled Tasks (`4` Defined, `3` Wired)

| Job Name | Cron Schedule | Configured in `vite.config.ts` & `worker/index.ts`? | Implementation | Purpose & Operational Status |
| --- | --- | --- | --- | --- |
| **Reservation Recovery** | `*/5 * * * *` (`RESERVATION_RECOVERY_CRON`) | **Yes** | `lib/reservation-recovery.ts`, `lib/inventory-reservations.ts`, `app/api/admin/recovery/route.ts` | Releases expired inventory holds on unpaid/unconfirmed orders with leased `inventory_reservation_recovery_runs` idempotency. |
| **Reminder Processing** | `*/15 * * * *` (`REMINDER_PROCESSING_CRON`) | **Yes** | `lib/reminder-processing.ts`, `app/api/admin/reminders/process/route.ts` | Evaluates due `refill_reminders` and `pill_reminders` respecting user IANA timezone and consent/channel prefs. Calls `sendTransactionalEmail` directly instead of outbox. |
| **Vendor Inventory Alerts** | `30 0 * * *` (`VENDOR_INVENTORY_ALERT_CRON`) | **Yes** | `lib/vendor-inventory-alerts.ts`, `lib/vendor-notifications.ts` | Generates daily near-expiry (90-day), low-stock, and zero-stock `notifications` per pharmacy. |
| **Transactional Email Outbox** | `7,17,27,37,47,57 * * * *` (`TRANSACTIONAL_EMAIL_OUTBOX_CRON`) | **NO (Unwired)** | `lib/transactional-email-outbox.ts` (`processTransactionalEmailOutbox`) | **Orphaned cron.** Exists in `lib/transactional-email-outbox.ts` lines 5 & 211+, **missing** from `lib/scheduled-job-config.ts`, `vite.config.ts` (`line 18`), and `worker/index.ts` (`lines 72-130`). Enqueued emails never drain automatically in production. |

---

## 4. Missing External / Operational Integrations Referenced in Requirements

- **Malware / Antivirus Scanning (`P7-02`)**: Only extension, declared MIME, and 16-byte magic signature checks exist; `malware_status` is set to `'content_validated'` without external AV/sandbox scanning or async quarantine release.
- **WhatsApp / SMS Notifications (`C-REM-01` / SRS)**: Explicitly out-of-scope / disabled (`sms_enabled = 0` enforced in DB trigger `0047` & `lib/notification-preferences.ts`).
- **Automated Backup Execution (`OPS-01`, `backup_runs` table)**: `backup_runs` table exists in schema, queried for count in `admin/operations`, but no backup creation or restore verification job exists.
- **Automated Accounting / Payment Gateway Settlement Sync (`P6-04`, SRS `FIN-03`)**: No Razorpay settlement / payout reconciliation or pharmacy payout transfer integration exists.
