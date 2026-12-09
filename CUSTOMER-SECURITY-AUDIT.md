# Customer module: security audit

Audit date: 2026-12-10. Method: live requests against staging with and without the test customer's session, plus code inspection. Items are labelled **VERIFIED LIVE**, **VERIFIED CODE** or **INCONCLUSIVE** (could not be exercised today because the staging database was unavailable).

## Results
| Control | Result | Evidence |
|---|---|---|
| Authentication on customer APIs | **VERIFIED LIVE: pass.** Signed-out requests to orders, order detail, addresses, prescriptions (GET/POST/DELETE), documents (GET/POST), invoices, Razorpay order/verify/refund, admin and vendor endpoints all returned **401**. | battery of 19 calls |
| Prescription approval is backend-only | **VERIFIED LIVE: pass.** A customer calling `POST /api/prescriptions/[id]/review` gets **403**; the prescription stayed `uploaded`. The UI has no status-changing action. | live + code |
| Prescription document authorization | **VERIFIED LIVE: pass.** A document that is not the customer's returns **404**; documents are served only via `GET /api/documents/[id]` (owner, or the linked pharmacy's authorised reviewer), `private, no-store`, CSP `sandbox`, `nosniff`, download audited. No public storage URLs. | live + code |
| Ownership of prescriptions/orders by id | **VERIFIED LIVE: pass.** `/prescription-status/1` and `/order-confirmation/1` (not the customer's) show "not found"; APIs return 404. | live |
| Clickjacking | **VERIFIED LIVE: pass.** `X-Frame-Options: DENY` on pages. | headers |
| Server-side validation of order | **VERIFIED CODE:** `POST /api/orders` re-prices from live inventory, applies GST, FEFO-reserves stock, validates address ownership, delivery method and prescription use, honours the idempotency key. **VERIFIED LIVE (error path):** refused an order for a pharmacy without GSTIN, no order created, no duplicate on repeated clicks. | code + live |
| Consent | **VERIFIED LIVE:** `consent:{accepted:false}` -> 400. Recorded in audit event when accepted (record content not read back: no order could be created). Not enforced for the legacy order form (D-05). | live + code |
| Upload hardening | **VERIFIED CODE + LIVE:** size 8 MB, extension + MIME + magic-byte checks, safe file names, quota; customers' prescription uploads now limited to JPG/PNG/PDF server-side (new regression test). No antivirus/malware scan exists (status `content_validated` means type/signature only). | code + tests |
| Payment verification | **VERIFIED CODE (not run):** verify route recomputes the HMAC (constant-time compare) and checks the provider capture for amount/currency/status; order route refuses cancelled orders and unapproved prescriptions and checks Razorpay's returned amount/receipt; webhook verifies HMAC, de-duplicates events in `payment_events`, checks amounts. **Gateway not configured on staging, so none of this ran live.** | code |
| Webhook behaviour without signature | `POST /api/webhooks/razorpay` returned **500** (secret unset on staging). It rejects but should return 401/503 explicitly (API report A-2). | live |
| Card/UPI data | **VERIFIED CODE:** the app has no card/UPI fields; Razorpay's hosted page handles instruments. Nothing sensitive is logged or stored by the new screens. | code |
| Sensitive data in client storage | Cart, PIN and checkout choices (address id, methods, prescription id) are in browser storage; no tokens/secrets/card data. Supabase session token is held by the auth client as before. | code |
| Role separation (customer vs vendor/admin APIs) | **INCONCLUSIVE:** customer-token calls to vendor/admin/inventory/refund endpoints returned 500 because the DB (needed for the role lookup) was down; only the review endpoint answered 403. **Re-run after the D1 quota resets.** | live |
| Inventory/price tampering from client | **VERIFIED CODE:** client prices are ignored; server prices at placement. Not exercised live (no successful order). | code |
| COD rules / accounting / GL | No COD, custody, remittance, accounting or GL code was modified (diff since baseline: none of those files); COD orders start `cod_due`; `gl_enabled` untouched. | git diff |

## Open security items
1. Re-run the customer-vs-vendor/admin authorization checks when the database is available (INCONCLUSIVE above).
2. Webhook should fail with an explicit status when its secret is missing.
3. No malware scanning on prescription uploads (product/security decision).
4. Legacy checkout bypasses consent (D-05).
5. Full payment-flow security checks (signature failure, replay, amount mismatch, duplicate webhook) need Razorpay test keys and a webhook secret on staging.
