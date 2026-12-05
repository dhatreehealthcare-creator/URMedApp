# URMedApp — Stage 2C.2E Test Results

**Run Executed:** 2026-11-30 IST (after final code, migration, UI, and test edits)  
**Runtime:** Node `v22.23.5`, Wrangler `4.92.0`, Miniflare `4.20260515.0`, Vinext `0.0.50` (`Vite 8.0.13`)  

---

## 1. Validation Gate Summary

| Check | Command | Exit Code | Observed Result |
| :--- | :--- | :---: | :--- |
| TypeScript | `npx tsc --noEmit` | `0` | Passed with `0` errors |
| ESLint | `npm run lint` | `0` | Passed with `0` errors and `0` warnings |
| Production Worker Build | `npm run build` | `0` | Built cleanly (`500` client / `241` RSC / `247` SSR modules; all Stage 2C.2E routes emitted) |
| Artifact Validation | `npm run validate:artifact` | `0` | Passed |
| Full Unit Test Suite | `npm run test:unit` | `0` | **`357 / 357` passed** (`0` failed, `0` skipped, `0` cancelled) |
| Built Worker Integration Suite | `npm run test:integration:built` | `0` | **`30 / 30` scenarios passed** (`Phase 0 D1/R2 API integration suite passed`) |

---

## 2. Stage 2C.2E Test Coverage Highlights
- **[`tests/stage2c2e-razorpay-settlement.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2e-razorpay-settlement.test.mjs):**
  - Default Telangana (`36`) state, blank supplier GSTIN (`''`), `provisional_152x` mode, `autoSyncEnabled = 0`, default `gl_enabled = 0`, and legacy operational verification with zero GL movement.
  - Zero-fabrication GST rules: missing GSTIN -> `missing_gst_evidence` hold & verify `409`; Karnataka (`29`) GSTIN -> `provisional_igst_1523`; Telangana (`36`) GSTIN without explicit split -> `tax_classification_unavailable` hold; Telangana (`36`) with explicit `cgstFeePaise`/`sgstFeePaise` -> `provisional_cgst_sgst_1521_1522` (`1521`/`1522`).
  - Multi-payment settlement, webhook replay idempotency, concurrent Admin verification race (`Promise.allSettled`: 1 winner / 1 conflict), unsettled capture holdback remaining visible in `1110` (`reconciled1110 === true`), and `2200` inter-entity balance symmetry.
  - Manual CSV multi-row import (including multi-row CGST/SGST tax aggregation), negative net refund-heavy settlement (`Cr 1012`), duplicate settlement claim rejection, variance direction guard (`variance_direction_mismatch` 409), reject guard with posted adjustment journals (`settlement_has_posted_exception_journals` 409), RBAC non-admin `403`, closed platform accounting period block `409`, and DB immutability triggers (`razorpay_settlements`, `razorpay_settlement_items`, `razorpay_settlement_exceptions`).
- **[`tests/stage2c2c-sales-cogs-inventory-gl.test.mjs`](file:///D:/Dhatree/URMedApp/tests/stage2c2c-sales-cogs-inventory-gl.test.mjs):**
  - Verified updated `RZP-OD-03` Option A dual-scope online captures (`Platform Dr 1110 / Cr 2200` + `Vendor Dr 2200 / Cr 2110`) and dual-scope refunds (`Vendor Dr 2110|2120 / Cr 2200` + `Platform Dr 2200 / Cr 1110`).
- **[`tests/integration/phase0-api.integration.test.mjs`](file:///D:/Dhatree/URMedApp/tests/integration/phase0-api.integration.test.mjs) & [`scripts/test-integration.mjs`](file:///D:/Dhatree/URMedApp/scripts/test-integration.mjs):**
  - Repeatable migration `0057` application into clean local D1.
  - End-to-end Worker integration test (`Stage 2C.2E Razorpay settlement sync, webhook, CSV, Telangana 36 GST & 1110/2200 reconciliation` in `1065ms`) plus D1 persistence verification (`glFoundation`, `stage2c2dCod`, `stage2c2eSettlement` all balanced, immutable triggers confirmed, zero `1110` postings left in `vendor` scope).
