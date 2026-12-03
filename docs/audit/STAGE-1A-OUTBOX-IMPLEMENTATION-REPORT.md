# URMED — Stage 1A Implementation Report: Transactional Email Outbox Reliability

**Completion Date:** 2026-11-27  
**Stage:** Stage 1A — Transactional Email Outbox Reliability  
**Findings Resolved:** `TF-001`, `TF-007`, `TF-008`, `TF-018`  
**New Finding Documented (Step 6):** `TF-019` (Missing Admin Outbox Inspection & Dead-Letter Retry API/UI)  
**Schema / Migration Changes:** **None** (`drizzle/0048_cool_gertrude_yorkes.sql` already provides `transactional_email_outbox`, indexes, and guards; no new migration required).

---

## 1. Findings Addressed

| Finding | Summary | Resolution in Stage 1A |
| --- | --- | --- |
| **`TF-001`** | Outbox consumer cron was unwired in build config and Worker runtime | Registered `TRANSACTIONAL_EMAIL_OUTBOX_CRON = "7,17,27,37,47,57 * * * *"` in `lib/scheduled-job-config.ts`, `vite.config.ts`, `worker/index.ts`, and `scripts/validate-artifact.sh`. |
| **`TF-007`** | `prescription_reviewed` `dedupeKey` collided on repeated decisions (`${prescriptionId}:${decision}`) | Extracted `prescriptionReviewEmailDedupeKey(prescriptionId, decision, reviewId)` using the committed `prescription_reviews.id` in `app/api/prescriptions/[id]/review/route.ts`. |
| **`TF-008`** | `processDueReminders` bypassed outbox via synchronous `sendTransactionalEmail` calls | Refactored refill and pill reminder email paths in `lib/reminder-processing.ts` to enqueue atomically into `transactional_email_outbox` inside the reminder batch. |
| **`TF-018`** | `tests/notification-preferences.test.mjs:155` failed against `0048` outbox-migrated routes | Updated test to assert outbox enqueueing across `orders`, `orders/[id]/tracking`, and `prescriptions/[id]/review`, and assert `emailChannelEligibility` enforcement inside `lib/transactional-email-outbox.ts`. |

---

## 2. Files Changed

| File | Scope | Change Description |
| --- | --- | --- |
| `lib/scheduled-job-config.ts` | Shared Config | Added `export const TRANSACTIONAL_EMAIL_OUTBOX_CRON = "7,17,27,37,47,57 * * * *";`. |
| `lib/transactional-email-outbox.ts` | Outbox Domain | Re-exported `TRANSACTIONAL_EMAIL_OUTBOX_CRON` from `./scheduled-job-config.ts` and added `prescriptionReviewEmailDedupeKey(prescriptionId, decision, reviewId)`. |
| `vite.config.ts` | Worker Build | Added `TRANSACTIONAL_EMAIL_OUTBOX_CRON` to `localBindingConfig.triggers.crons`. |
| `scripts/validate-artifact.sh` | Release Validation | Added assertion checking `"7,17,27,37,47,57 * * * *"` in `dist/server/wrangler.json` `triggers.crons`. |
| `worker/index.ts` | Cloudflare Worker | Added dedicated `if (controller.cron === TRANSACTIONAL_EMAIL_OUTBOX_CRON)` scheduled branch invoking `processTransactionalEmailOutbox(...)` without executing unrelated crons or logging recipient PII. |
| `lib/reminder-processing.ts` | Scheduled Reminders | Replaced synchronous `sendTransactionalEmail` calls with atomic `prepareTransactionalEmailEnqueueStatement` (`refill_due` & `pill_due`), tracking `email: { queued, notEnabled }` and checking both `transactional_email_outbox` and legacy `audit_events` for same-day pill deduplication. |
| `app/api/prescriptions/[id]/review/route.ts` | Rx Review API | Captured inserted `prescription_reviews.id` from batch `last_row_id` (with SQL fallback) and wired `prescriptionReviewEmailDedupeKey(prescriptionId, decision, reviewId)`. |
| `tests/notification-preferences.test.mjs` | Unit Test | Updated source assertions to verify outbox enqueueing in `orders`, `tracking`, and `prescription review` routes plus eligibility gating in `lib/transactional-email-outbox.ts`. |
| `tests/reminder-processing.test.mjs` | Unit Test | Updated SQLite fixture & tests for `transactional_email_outbox` atomic queueing, idempotent retry, transient Resend `503` recovery via `processTransactionalEmailOutbox`, and 4-cron Worker/Vite/artifact checks. |
| `tests/transactional-email-outbox.test.mjs` | New Unit Test | Added `5` unit tests (`createOutboxFixture` using full `0048` DDL + triggers) covering delivery, dedupe, eligibility revocation cancel, exponential backoff retry, dead-letter exhaustion & manual retry, expired lease recovery, repeated Rx review keys, and cron wiring. |
| `scripts/test-integration.mjs` | Integration Harness | Added `RESEND_API_KEY` / `RESEND_FROM_EMAIL` bindings, mocked `https://api.resend.com/emails` with configurable transient/permanent failures, millisecond `?time=` cron trigger control, and `__URMED_INTEGRATION_OUTBOX__` inspector. |
| `tests/integration/phase0-api.integration.test.mjs` | E2E Integration Test | Added full Worker scenario exercising reminder cron enqueueing (`*/15`), order/cancel outbox enqueueing, repeated `clarification_required` Rx resubmission reviews, outbox cron dispatch (`7,17,...`) with simulated transient `503` retry recovery, and duplicate no-op safety. |

---

## 3. Notification Execution Flow (Before vs After)

### Before Stage 1A
- **Orders / Tracking / Rx Review**: Enqueued rows into `transactional_email_outbox` (`status = 'queued'`), where they **remained undelivered indefinitely** because no Worker cron consumed them.
- **Rx Review**: Used `prescription_reviewed:${prescriptionId}:${decision}`, causing repeated `clarification_required` reviews after resubmission to silently collide on `UNIQUE(dedupe_key)`.
- **Scheduled Reminders**: `processDueReminders()` stamped `last_notified_at` / created in-app notifications and then called `sendTransactionalEmail(...)` synchronously — any transient Resend `503`/network failure permanently dropped that day's reminder email.

### After Stage 1A
```
1. Producers (Atomic D1 Batch)
   ├─ POST /api/orders                        -> order_placed               (`order_placed:<orderNumber>`)
   ├─ POST /api/orders/[id]/tracking          -> order_status_changed       (`order_status:<orderId>:<status>`)
   ├─ POST /api/prescriptions/[id]/review     -> prescription_reviewed      (`prescription_reviewed:<rxId>:<decision>:review:<reviewId>`)
   └─ REMINDER_PROCESSING_CRON (*/15 * * * *) -> refill_due / pill_due      (`refill_due:<id>:<YYYY-MM-DD>` / `pill_due:<id>:<YYYY-MM-DD>`)
        └─ Enqueued atomically (`INSERT OR IGNORE`, status='queued') gated on email_verified + preference.email_enabled + consent

2. Consumer (Cloudflare Worker Scheduled Trigger: `7,17,27,37,47,57 * * * *`)
   └─ worker/index.ts -> processTransactionalEmailOutbox()
        ├─ Recover expired 'processing' leases (lease_expires_at <= now -> 'retry_wait')
        ├─ Lease due rows ('queued'/'retry_wait' where next_attempt_at <= now, limit 25) -> 'processing'
        ├─ Re-verify emailChannelEligibility(db, profileId, category) & active email -> 'cancelled' if ineligible
        ├─ Render email & POST https://api.resend.com/emails with Idempotency-Key = dedupe_key
        ├─ On { sent: true, providerMessageId } -> 'sent'
        ├─ On retryable failure & attemptCount < maxAttempts -> 'retry_wait' (30s * 2^(n-1) with ±25% jitter, capped 1h)
        └─ On non-retryable or attemptCount >= maxAttempts -> 'dead_letter'
```

---

## 4. Cron Registration & Artifact Evidence

Verified directly in generated `dist/server/wrangler.json`:
```json
"triggers": { "crons": ["*/5 * * * *", "*/15 * * * *", "30 0 * * *", "7,17,27,37,47,57 * * * *"] }
```
Confirmed in `worker/index.ts` that `if (controller.cron === TRANSACTIONAL_EMAIL_OUTBOX_CRON)` invokes **only** `processTransactionalEmailOutbox(...)` and returns immediately, preventing accidental execution of reservation recovery, reminder generation, or vendor alerts.

---

## 5. Step 6 — Admin Outbox Inspection & Dead-Letter Retry Assessment (`TF-019`)

- **Current State**: `lib/transactional-email-outbox.ts` exports both `listTransactionalEmailOutbox(db, status?)` (returns per-status counts and masked `recipient` items `a***@domain`) and `retryDeadLetterEmail({ db, id, actorProfileId, requestId, now })` (atomically resets `'dead_letter'` -> `'retry_wait'` with `attempt_count = 0` + audit log `transactional_email.manual_retry`).
- **Gap Identified (`TF-019`, Medium)**: Neither an Admin API route nor an Admin UI panel currently exposes these functions.
- **Documented Requirements Before Stage 1B+ Implementation**:
  - **API**: `GET /api/admin/email-outbox` (optional `?status=` filter returning summary counts + masked rows) and `POST /api/admin/email-outbox` (`{ action: "retry_dead_letter", id }` calling `retryDeadLetterEmail`).
  - **Authorization**: Must call `requireAdminProfile(request)` (`lib/admin-access.ts`), enforce `Cache-Control: private, no-store`, and record `actorProfileId` + `cf-ray` in `audit_events`.
  - **UX**: Minimal admin governance panel showing queued/retry_wait/sent/dead_letter counts, redacted recipient, `eventType`, `attemptCount`, `lastErrorCode`, sanitized `lastErrorReason`, and a single "Retry" button strictly on `dead_letter` rows (confirming no full email body or unmasked customer email leaks).

---

## 6. Stage 1A Validation Command Results (`Node v22.23.5` + Git Bash)

All 6 required checks were executed cleanly after all Stage 1A code/test changes:

| # | Command | Result | Exact Observed Outcome |
| --- | --- | --- | --- |
| 1 | `npx tsc --noEmit` | **PASS** | `exit 0`, zero compiler errors under `strict: true` |
| 2 | `npm run lint` | **PASS** | `exit 0`, zero ESLint errors/warnings |
| 3 | `npm run build` | **PASS** | `exit 0`, built Vinext client/server/RSC/SSR bundles + validated artifact |
| 4 | `npm run validate:artifact` | **PASS** | `exit 0`, confirmed all 4 cron triggers including `"7,17,27,37,47,57 * * * *"` |
| 5 | `npm run test:unit` | **PASS** | `exit 0`, **`303 / 303` subtests passed** (`0` failed, `0` skipped, `0` cancelled) |
| 6 | `npm run test:integration` | **PASS** | `exit 0`, **all `21 / 21` Miniflare Worker scenarios passed**, including scheduled cron delivery, transient `503` retry recovery, and duplicate review support |

---

## 7. Remaining Risks & Blockers

1. **No Admin UI/API for Dead-Letter Inspection/Retry (`TF-019`)**: Dead-lettered emails currently require manual D1 SQL intervention or `retryDeadLetterEmail()` API addition.
2. **External Resend Domain & Key Verification (`RESEND_API_KEY`, `RESEND_FROM_EMAIL`)**: Integration testing used Miniflare outbound fetch mocks (`https://api.resend.com/emails`); production deployment still requires verified SPF/DKIM sender domain and secret bindings in Cloudflare Workers.
3. **Other Open Stage 1+ Items (`TF-004`, `TF-005`, `TF-006`, `SA-001`, etc.)**: Partial Razorpay refunds, discounted/GST sales returns, `delivery_proof` uploads, and malware scanning remain scheduled for subsequent stages.
