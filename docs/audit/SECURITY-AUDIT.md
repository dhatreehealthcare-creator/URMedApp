# URMED — Security & Compliance Audit

## 1. Security Posture Overview

The codebase demonstrates **deliberate, mature security engineering** in many critical areas (fixed authorization bypasses, encrypted settlement bank storage, redacted private pharmacy coordinates, bounded webhook bodies, strict CSP/frame headers, immutable audit/stock/tax/prescription SQLite triggers, and purpose-scoped private R2 downloads). However, **4 security/compliance findings** (1 High, 2 Medium, 1 Low) and **1 architectural hardening item** remain.

---

## 2. Verified Security Controls (Positive Findings)

| Control | Evidence | Verification Status |
| --- | --- | --- |
| Role-based access guards & removal of Sites header/localhost admin bypass | `lib/admin-access.ts`, `lib/auth-server.ts`, `tests/admin-authorization.test.mjs` | Verified in source & static test |
| Host-gated test auth blocked in production domains | `lib/test-auth.ts`, `tests/no-test-fallback-on-non-test-hosts.test.mjs` (`integration` + allowed test hostnames + secret) | Verified in source |
| Admin self-registration blocked | `app/api/auth/profile/route.ts` / `lib/auth-server.ts` rejects `role === 'admin'` | Verified in source |
| AES-GCM encryption of vendor bank account numbers + admin-only reveal audit | `lib/encryption.ts`, `app/api/admin/vendor-compliance/route.ts` | Verified in source |
| Private pharmacy legal address & coordinates redacted from public responses | `lib/location-privacy.ts` (`redactPrivateVendorLocation`), `tests/location-privacy.test.mjs` | Verified in source |
| Security response headers (`DENY`, `nosniff`, CSP `frame-ancestors 'none'`, `Permissions-Policy`) | `lib/security-headers.ts`, `worker/index.ts` line 70 | Verified in source |
| Private non-cacheable headers (`Cache-Control: private, no-store`) on sensitive routes | `app/api/auth/profile`, `customer/safety`, `vendor/operations`, `orders*`, `documents/[id]` | Verified in source & static test |
| Bounded 256 KiB webhook body stream + constant-time HMAC-SHA256 verification + `payment_events` replay guard | `lib/bounded-request-body.ts`, `lib/signatures.ts`, `app/api/webhooks/razorpay/route.ts` | Verified in source |
| Magic-byte validation + 8 MB size cap + atomic quota reservation for uploads | `app/api/documents/route.ts`, `lib/document-upload-quota.ts` | Verified in source |
| Immutable append-only `audit_events`, `stock_ledger`, `statutory_register_entries`, `tax_invoices`, `offline_sales` | `drizzle/0024`–`0048` (`97` SQLite triggers) | Verified in SQL migrations |
| Consent-gated OpenStreetMap tiles (zero third-party tracking until click) | `app/geo-location-picker.tsx` lines 35–44, 96–98 | Verified in source |

---

## 3. Security & Compliance Findings

### `SA-001` — Uploaded Documents Lack Actual Malware Scanning / Quarantine Gate (`P7-02`)
- **Severity**: High | **Status**: Confirmed | **Category**: File Upload Security / Compliance
- **Description**: `app/api/documents/route.ts` checks file extension, MIME type, 8 MB limit, and leading magic bytes, then sets `malware_status = 'content_validated'` (via `lib/document-upload-quota.ts`) and immediately makes the object `'active'` without running an antivirus/malware scanner or holding uploads in quarantine before pharmacist/admin download. Note DOC/DOCX ZIP headers can contain macros or malicious payloads beyond magic bytes.
- **Evidence**:
  - `app/api/documents/route.ts` lines 44–94
  - `lib/document-upload-quota.ts` (`malware_status` field; `db/schema.ts` `stored_documents.malware_status`)
- **Expected behavior**: Untrusted uploads (especially DOC/DOCX/PDF) are scanned asynchronously or sanitized before marking clean (`clean` vs `quarantined`), with infected/unscanned files blocked from download (`P7-02`).
- **Actual behavior**: Files immediately become downloadable (`status = 'active'`) solely on magic-byte check.
- **Recommended resolution**: Restrict allowed types to safe images + validated PDF where possible (drop legacy `.doc`/`.docx` if not legally required), or integrate Cloudflare R2/AV scanning pipeline updating `malware_status` before allowing `GET /api/documents/[id]`.
- **Dependencies**: AV scanner service or strict PDF/image-only policy decision.
- **Testing required**: Integration test ensuring `malware_status !== 'clean'` blocks document downloads unless explicitly overridden.

### `SA-002` — COD Payment Status Auto-Set to `'paid'` on Delivery Without Cash Collection Proof (`P3-07`)
- **Severity**: Medium | **Status**: Confirmed | **Category**: Financial Integrity / Fraud Risk
- **Description**: When `POST /api/orders/[id]/tracking` marks a COD order `delivered`, SQL automatically sets `payment_status = 'paid'` without capturing collected amount, cash vs UPI-at-door mode, transaction reference, or rider cash settlement reconciliation.
- **Evidence**:
  - `app/api/orders/[id]/tracking/route.ts` line 165: `payment_status = CASE WHEN ? = 'delivered' AND payment_method = 'cod' THEN 'paid' ELSE payment_status END`
- **Expected behavior**: Explicit COD collection confirmation (collected amount, mode, rider handover/settlement tracking `P3-07`) before marking settlement clear.
- **Actual behavior**: Delivery milestone blindly assumes full cash collection and marks payment `'paid'`.
- **Recommended resolution**: Record explicit COD collection amount/mode on delivery event and introduce rider cash handover/reconciliation (`cod_collected` -> `cod_settled`).
- **Dependencies**: Finance / operations workflow sign-off.
- **Testing required**: Integration test verifying COD collection mismatch or partial collection rejection and rider settlement reconciliation.

### `SA-003` — Prescriber Review Authorization Relies on `account_profiles.email` Matching & `admin/delivery` Internal Fallback to Private Vendor Coordinates
- **Severity**: Medium | **Status**: Confirmed | **Category**: Access Control & Privacy Hygiene
- **Description**: Two subtle defense-in-depth gaps exist:
  1. `lib/admin-reporting.ts` lines 381–382 (`loadAdminDeliveryReport`) query `COALESCE(public_location.latitude, v.latitude)` / `v.longitude` internally for distance estimation. While lines 347–348 strip `originLatitude`/`originLongitude` before returning JSON, private registered coordinates are still used as fallback distance origin for unpublished vendors instead of returning `null`.
  2. In `app/api/vendor/operations/route.ts` (lines 13–14, 59–62) and `app/api/payments/razorpay/refund/route.ts` (lines 25–28), `profile.vendorId` is read before `await requireVendorPermission(...)` executes (inconsistent with `access.vendorId` pattern).
- **Evidence**:
  - `lib/admin-reporting.ts` lines 347–349, 381–383
  - `app/api/vendor/operations/route.ts` lines 12–14, 59–62
  - `app/api/payments/razorpay/refund/route.ts` lines 25–28
- **Expected behavior**: `requireVendorPermission` runs before vendor-ID evaluation using `access.vendorId`; delivery distance calculation avoids private coordinates unless explicitly authorized for internal SLA analytics.
- **Actual behavior**: Permission check runs second; admin delivery report falls back to private legal coordinates for internal SLA distance computation.
- **Recommended resolution**: Standardize `requireVendorPermission` ordering across all vendor endpoints and explicitly document/separate private vs public coordinates in SLA distance calculation.
- **Dependencies**: None.
- **Testing required**: Staff RBAC denial order tests on `vendor/operations` and `payments/razorpay/refund`.

### `SA-004` — Unimplemented Automated Breach/Retention Enforcement & Audit/Backup Automation (`P7-03`, `OPS-01`)
- **Severity**: Low | **Status**: Confirmed | **Category**: Privacy Governance (DPDP Compliance)
- **Description**: Schema tables (`data_consents`, `retention_policies`, `breach_incidents`, `backup_runs`) and creation of `retention_policies` (`admin/operations`) exist, plus customer consent capture in `/customer/safety`. However, there is no retention purge/archival job executing against `retention_policies`, no UI/API for logging/closing `breach_incidents`, and no automated D1 backup verification job populating `backup_runs`.
- **Evidence**:
  - `db/schema.ts` (`breach_incidents`, `backup_runs`, `retention_policies`)
  - `app/api/admin/operations/route.ts` lines 47–51 (only queries counts; `POST` supports `retention_policy` creation only)
- **Expected behavior**: Scheduled retention enforcement, incident tracking workflow, and automated backup verification (`OPS-01`, `P7-03`).
- **Actual behavior**: Tables are partially populated/read-only counters.
- **Recommended resolution**: Add breach incident management endpoints/UI, backup export/verification runbook (`OPS-01`), and retention execution job respecting statutory minimums (e.g., GST/Drug & Cosmetics Act 5+ years vs PII purge).
- **Dependencies**: Legal/DPDP policy matrix.
- **Testing required**: Policy retention eligibility unit tests & breach workflow tests.

### `SA-S01` — Rate Limiting & Brute-Force Protection Relies Externally on Cloudflare / Supabase
- **Severity**: Medium | **Status**: Suspected (Infrastructure-Dependent) | **Category**: Availability / Abuse Prevention
- **Description**: Application routes (except document upload quota `lib/document-upload-quota.ts` and rider GPS 15s throttle `lib/delivery-location.ts`) implement no in-Worker per-IP/per-account rate limiting on `/api/catalog`, `/api/orders`, `/api/auth/test-login`, or `/api/webhooks/razorpay` (though webhook limits body size to 256 KiB and `test-login` is non-prod host-gated).
- **Evidence**: `app/api/catalog/route.ts`, `app/api/orders/route.ts`, `app/api/auth/test-login/route.ts`, `lib/bounded-request-body.ts`.
- **Expected behavior**: Cloudflare WAF Rate Limiting rules configured on public auth, order creation, and catalog endpoints in production.
- **Actual behavior**: Not verifiable inside app code; depends on Cloudflare dashboard WAF configuration.
- **Recommended resolution**: Document mandatory Cloudflare WAF rate limits in deployment checklist (`docs/PRODUCTION_PROVIDER_AND_RELEASE_CONFIGURATION.md`).
- **Dependencies**: Cloudflare zone configuration.
- **Testing required**: Load/throttle verification in staging Cloudflare environment.
