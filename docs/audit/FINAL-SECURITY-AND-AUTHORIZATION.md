# Final security and authorization — 11 December 2026

## Automated sweep

`tests/pg/authorization-sweep-pg.test.mjs` imports every API route and calls each method:

- without a session: refused everywhere except the public catalogue, runtime configuration and public stock feed;
- as every wrong role in the admin, vendor, purchase, customer, refill, delivery and payment areas: refused;
- as a suspended administrator: refused;
- the right role is admitted (so the sweep is meaningful).

**629 calls that must be refused, all refused.** Shared routes (orders, tracking, documents, prescriptions) check ownership per record; the end-to-end tests confirm another customer and another pharmacy get 404 or a refusal.

## Other checks

| Item | Result |
|---|---|
| Payment webhook | signature verified in constant time |
| Test-login endpoints | require a test secret; the local variant also requires a same-origin local request and PostgreSQL |
| Private store location | not in public APIs; delivery distance uses only the published point |
| SA-003, vendor permission order | already corrected in `vendor/operations` and `payments/razorpay/refund` |
| Staging signed out | admin APIs answer 401 |

## Open

| ID | Severity | Item |
|---|---|---|
| S-1 | Medium | D1 path lets a cash order be completed without confirming the amount (SA-002); PostgreSQL requires it |
| S-2 | Medium | Uploaded licences and prescriptions are type-checked, not virus-scanned |
| S-3 | Low | The public stock feed includes reserved quantity and reorder level |
| S-4 | Medium | Real sign-up, OTP and password reset have never been exercised against the provider |

No penetration test, load test or dependency vulnerability scan was part of this audit.
