# Customer module: API integration report

Audit date: 2026-12-10.

## APIs used per screen
| Screen | Endpoints (all existing unless marked) |
|---|---|
| 01 Home | `GET /api/catalog` (featured, no filters), `GET /api/catalog/suggest`, `GET /api/runtime` (via auth client) |
| 02 Search | `GET /api/catalog` with **new refine parameters** (`dosageForm`, `manufacturer`, `minPricePaise`, `maxPricePaise`, `availability`, `prescription`, `sort`, `facets=1`) |
| 03 Details | `GET /api/catalog/[id]` (**+`categoryName`**) |
| 04 Alternatives | `GET /api/catalog/[id]` (alternatives from the existing governed resolver) |
| 05 Cart | `GET /api/inventory` (live revalidation); cart itself is browser storage |
| 06 Prescription upload | `POST /api/documents` (**now rejects non JPG/PNG/PDF for prescription purposes**), `POST/GET/DELETE /api/prescriptions`, `GET /api/documents/[id]` |
| 07 Review status | `GET /api/prescriptions`, `GET /api/orders`, `GET /api/documents/[id]` |
| 08 Checkout | `GET/POST /api/customer/addresses`, `GET /api/prescriptions` |
| 09 Payment | `GET /api/customer/addresses`, `GET /api/prescriptions`, `GET /api/runtime` (no payment call here) |
| 10 Review | `POST /api/orders` (**+optional `consent`, shared fee function**), `POST /api/payments/razorpay/order`, `POST /api/payments/razorpay/verify`, `GET /api/inventory` |
| 11 Confirmation | `GET /api/customer/orders/[id]`, `GET /api/customer/invoices/[id]`, `GET /api/prescriptions`, `GET /api/documents/[id]`, `GET /api/customer/addresses` |

## Backend changes made (all additive, no schema change)
1. `/api/catalog`: refine mode applies filters/sort to a ranked candidate set (top 4x50 matches) after the unchanged relevance query; **30-second in-memory candidate cache added in this audit** to cut repeat reads.
2. `/api/catalog/[id]`: returns the category name (read-only lookup on `categories`).
3. `/api/documents`: customers' prescription uploads accept JPG/PNG/PDF only (previously DOC/DOCX were also accepted for any purpose).
4. `/api/orders`: optional `consent` object recorded in the `order.placed` audit event; delivery fee now read from `lib/delivery-fees.ts` (same 0/2500/3900 values).
No payment, webhook, inventory, accounting, COD or prescription-approval route logic was changed.

## Findings
| ID | Finding | Severity |
|---|---|---|
| A-1 | **Database read cost.** Staging D1 hit the free-tier daily row-read cap and every DB API returned 500. Contributors are plausible but unmeasured: each search/home load runs relevance queries; refine mode runs up to 4; cart/checkout revalidation queries inventory per product; suggestions. Mitigations applied: candidate cache (30 s), cart revalidation throttle (30 s per cart signature). Recommended: log `meta.rows_read` per endpoint, add indexes/avoid scans, move to a paid D1 plan or Postgres for production. | High |
| A-2 | `POST /api/webhooks/razorpay` returns **500** (not 401/503) when the signature secret is not configured; it fails closed, but should report a clear status. | Medium |
| A-3 | Duplicate logic: add-to-cart line building existed in 4 places (now shared helper `lib/storefront-cart-actions.ts` used by Search, Details, Alternatives, Home); `live-marketplace.tsx` still has its own copy (legacy checkout). Session/auth effect copied across ~9 client files; live revalidation duplicated in Cart and Review. | Low |
| A-4 | Legacy order form (`/customer?section=orders`) still calls `POST /api/orders` without consent and bypasses the new Payment/Review steps. | Medium |
| A-5 | No customer-facing API for: cancelling from the new screens (exists in legacy history), support, address delete, coupons, slots, delivery quote, wallet. | Medium (product) |
| A-6 | `/api/catalog` facet counts and totals in refine mode are over the top-200 matches (documented, shown in UI note). | Medium |
| A-7 | Response caching headers (`public, max-age`) are set, but Workers do not cache them by default; no CDN cache rule exists. | Low |
| A-8 | Error responses are safe (no stack traces); clients show friendly messages with Retry. | Info |
