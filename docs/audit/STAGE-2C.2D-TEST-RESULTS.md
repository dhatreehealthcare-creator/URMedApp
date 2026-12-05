# URMedApp — Stage 2C.2D Test Results

All validation commands below were executed on **2026-11-30 IST** after the final code edit in `D:\Dhatree\URMedApp`.

---

## 1. Summary of Validation Gates

| Gate | Command | Result | Details |
| :--- | :--- | :--- | :--- |
| TypeScript check | `npx tsc --noEmit` | **PASS** | 0 errors |
| Linter | `npm run lint` | **PASS** | 0 errors, 0 warnings (`eslint . --ignore-pattern dist --ignore-pattern .next`) |
| Production build | `npm run build` | **PASS** | `vinext build` cleanly built RSC, client, and SSR Worker bundles including all new Stage 2C.2D routes & UI components |
| Artifact alignment check | `npm run validate:artifact` | **PASS** | Worker handlers, D1 migrations, R2, client assets, scheduled jobs, and hosting bindings aligned |
| Unit & trigger test suite | `npm run test:unit` | **PASS** | **353 / 353 passed**, 0 failed, 0 skipped (`tests/*.test.mjs`) |
| Built Worker HTTP + D1/R2 integration suite | `npm run test:integration:built` | **PASS** | **29 / 29 scenarios passed**, 0 failed, 0 skipped (`Phase 0 D1/R2 API integration suite passed`) |

---

## 2. Stage 2C.2D Unit & SQLite Trigger Tests (`tests/stage2c2d-cod-custody.test.mjs`)

All **8** subtests in [`tests/stage2c2d-cod-custody.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2d-cod-custody.test.mjs) passed against real `node:sqlite` databases migrated sequentially through `0056_stage2c2d_cod_custody_remittance.sql`:

1. `0056` default policy seeding (`2500000` paise / `48`h / `auto_block_dispatch = 0`), absence of prohibited CoA codes (`1225`, `2140`, `4340`), deposit account derivation (`1011`/`1012`), closed platform period error (`409`).
2. `COD-OD-01` & `COD-OD-06`: URMed dual-scope balanced journals (`Vendor Dr 2200 / Cr 4110, 2310, 2320, 4310 + 5011/1310` and `Platform Dr 1120 [party=rider] / Cr 2200`) vs single-scope vendor-only `Dr 1011` for `pickup`/`pharmacy` with zero `1120`/`2200`.
3. `COD-OD-06`: Closed and soft-closed platform periods block routine COD `system_posting`; reopening to `open` allows atomic dual-entity posting.
4. `COD-OD-07`, `COD-OD-03`, `COD-OD-05`, `COD-OD-09`: Uploading/submitting remittance posts zero GL; duplicate deposit references return `409`; self-verification returns `403 cod_self_verification_forbidden`; excess verification (`verified > allocated`) returns `409 cod_excess_verification_blocked` with immutable `accounting_audit_log`; exact verification clears `1120 -> 1012` (zero `1013`), leaves `orders.payment_status = 'paid'`, and blocks duplicate verification (`409`).
5. `COD-OD-04`: `₹10,000` batch verified short at `₹9,700` clears `₹9,700`, preserves `₹300` in `1120` and `cod_discrepancies (open_under_investigation)`, satisfies `gl_1120_custody_balance_paise === unremitted + pending + open_shortage`, partially recovers `₹100` (`Dr 1011 / Cr 1120`), and writes off remaining `₹200` (`Dr 5320 / Cr 1120`).
6. `COD-OD-09`: Exceeding `₹25,000` custody or `48`h age triggers Admin alerts without auto-blocking dispatch (`autoBlockDispatch = false`); per-rider policy updates persist; rejecting a remittance posts zero GL and unlocks collections.
7. `COD-OD-08`: Post-delivery return on a delivered online COD order creates `Cr 2120`, blocks `delivery` actors (`403` app + `refund_payout_invalid` trigger on direct SQLite insert), settles cleanly via non-rider pharmacist payout (`Dr 2120 / Cr 1013`), and leaves rider `1120` & `cod_collections` untouched.
8. SQLite triggers & CHECK constraints block mutation/deletion of `cod_collections`, duplicate/over-allocation of `cod_remittance_allocations`, and direct self-verification in `cod_deposit_verifications`.

---

## 3. Built Worker HTTP, D1 & R2 Integration Tests (`tests/integration/phase0-api.integration.test.mjs`)

- **Scenario updates & additions:**
  - Updated Stage 2C.2C `glCodOrderId` (`pickup` COD) to verify missing confirmation (`400`), short cash (`409`), and exact full cash (`200`, `status: 'delivered'`, `paymentStatus: 'paid'`, `cod_collections.status: 'vendor_self_collected'`, vendor `1011` only).
  - Added `Stage 2C.2D: COD Rider Custody, Whole-Order Remittance, Bank/Office Verification, Shortages, Threshold Alerts, Non-Rider Refund Payout & Concurrency Races`:
    - Negative RBAC across customer/delivery/vendor on Admin & Delivery COD routes.
    - Partial (`total - 100`) and excess (`total + 100`) doorstep collection rejections (`409`), exact collection (`200`, `paymentStatus: 'paid'`).
    - Threshold cap breach alert (`custodyAlertCount >= 1`) with successful non-blocked rider assignment (`autoBlockDispatch = false`).
    - R2 `cod_deposit_proof` upload (zero GL), whole-order `upi_transfer` (`1012`), duplicate UTR rejection (`409`), `403` rider verify block, `409` excess verification block, exact match verify (`1012`), duplicate verify rejection (`409`).
    - `company_cash_office` (`1011`) shortage verification -> `cod_discrepancies` -> `recovered_from_rider` + `approved_shortage_writeoff` (`5320`).
    - Reject unlocking -> bank deposit re-submit & verify.
    - Delivered COD order post-delivery sales return (`Cr 2120`) + `403` rider payout block + non-rider vendor UPI settlement (`Dr 2120 / Cr 1013`).
    - Concurrent HTTP `Promise.allSettled` races: overlapping remittance submission (`201` + `409`) and competing verify-vs-reject (`200` + `409`).
- **Post-Run D1 Persistence & Trigger Inspection (`scripts/test-integration.mjs`):**
  - `prohibitedCoaCount: 0`, `unbalancedPlatformJournals: 0`, `clearing2200.vendorDebitPaise === platformCreditPaise`, `uses1013InCodRemittances: 0`, `negative1120Riders: 0`, `unreconciled1120Riders: 0`, `duplicateCollectionOrders: 0`, `excessAuditLogs >= 1`, `guards: { collectionImmutable: true, selfVerifyBlocked: true, excessVerifyBlocked: true, refundRiderBlocked: true }`.
