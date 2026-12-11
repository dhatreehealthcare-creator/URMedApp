# Customer module: production readiness assessment

Audit date: 2026-12-10.

## Verdict: **NOT READY for production**

The 11 screens exist, are consistent, responsive and wired to the real backend, and the parts that could be exercised (catalogue, cart, prescription upload/review view, address management, consent gate, ownership checks, error handling) behaved correctly. But the core transaction path, **place an order and pay for it, has never been completed end to end**, and the data platform could not carry even the audit load. Those are release blockers, not polish items.

## Blockers (must be resolved before launch)
1. **Order placement unverified (D-02).** The only staging pharmacy has no GSTIN, so no order can be created. Until one real order (COD) and one sandbox online order complete, order creation, stock reservation, invoice, tracking transitions and confirmation are unproven in production-like conditions.
2. **Payments unverified (D-03).** Razorpay keys and webhook secret are absent on staging. Verification, webhook de-duplication, failure/cancel/expiry, refund and reconciliation code exists but was not executed.
3. **Data platform capacity (D-01).** The staging D1 database exhausted its free daily read quota during normal testing and every API then failed. Production traffic on this query profile is not sustainable on that tier. Needs measurement, query/index work and a production database/plan decision.
4. **Legal consent (D-04).** No Terms, Privacy or Refund policy documents exist, so the required consent cannot reference real documents or versions.
5. **Authorization re-check (D-22).** Customer-vs-vendor/admin API separation must be re-run when the database is available (live re-verification was inconclusive today).

## Strengths
- Server-side authority for price, GST, stock, prescription use, address ownership and idempotency; client never sets status.
- Prescription approval is pharmacist-only (403 for customers); documents private, owner-scoped and audited.
- Statuses (order, delivery, payment, prescription) kept separate everywhere; COD never shown as paid.
- No horizontal overflow on any customer route at 360/390/768/1024; mobile layouts purpose-built.
- Accounting, COD custody, payment and GL code untouched; `gl_enabled=0`; no migrations created.
- Type check clean, project lint 0 errors, build passing, 4 new regression test files for the customer flow.

## Conditions for a "ready" re-assessment
| # | Action | Owner |
|---|---|---|
| 1 | Give a staging pharmacy a valid GSTIN (or approve me to) | Owner |
| 2 | Add Razorpay TEST keys + webhook secret on staging | Owner |
| 3 | Provide Terms / Privacy / Refund documents (then add policy-version consent) | Owner |
| 4 | Decide database plan for production; measure rows read per endpoint and optimise | Owner/Eng |
| 5 | Provide pharmacist and rider test logins and re-run: approval/rejection/clarification, packed/out for delivery/delivered, invoice, tracking, notifications | Owner |
| 6 | After quota reset: re-run the full journey, the authorization battery, and 1280/1440 sweeps; add an automated end-to-end suite (Playwright) | Eng |
| 7 | Decide support channel; retire or redirect the legacy order form; approve updating the 4 stale contract tests | Owner |
| 8 | Run PostgreSQL integration tests locally | Eng |

## Not claimed
No pixel-perfect parity, no successful production order, no payment capture, no refund, no webhook processing, no PostgreSQL validation, no accessibility certification, and no performance/load testing have been demonstrated.
