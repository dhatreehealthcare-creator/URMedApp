# Customer 11-Screen Implementation Audit (read-only, 2026-12-10)

Method: route + component + inbound-link verification in source, plus live checks on staging today. **Today's live data checks were limited by the staging D1 daily read quota** (all DB-backed APIs return 500 until the reset). Where a screen cannot show real data today, that is stated; runtime behaviour with data was verified in earlier sessions (see CUSTOMER-E2E and CUSTOMER-UI validation reports) and was not re-run here.

| # | Screen | Route | Component connected | Design | Logo | Responsive | APIs | Reachable in journey | Status |
|---|---|---|---|---|---|---|---|---|---|
| 01 | Home | `/` | `app/page.tsx` | Approved | Yes (`/medby-primary.svg`) | Yes | catalog/inventory | Yes (header logo) but **not after login** | **Complete** (data empty today: quota) |
| 02 | Search | `/search` | `app/search/page.tsx` | Approved | Yes | Yes | `/api/catalog` refine | Yes | **Complete**; today shows "We couldn't load results" (quota) |
| 03 | Medicine Details | `/medicines/[id]` | `medicine-detail-client.tsx` | Approved | Yes | Yes | `/api/catalog/[id]` | Yes from search | **Complete**; today error state (quota) |
| 04 | Alternatives | `/medicines/[id]/alternatives` | `medicine-alternatives-client.tsx` | Approved | Yes | Yes | catalog | Yes from details | **Complete** (no alternatives data on staging) |
| 05 | Cart | `/cart` | `customer-cart-client.tsx` | Approved | Yes | Yes | client cart + revalidate | Yes | **Complete**; renders with cached lines today and a quota notice |
| 06 | Prescription Upload | `/prescription-upload` | `prescription-upload-client.tsx` | Approved | Yes | Yes | `/api/documents`, `/api/prescriptions` | From cart/checkout when Rx needed | **Complete**; today shows generic API error banner |
| 07 | Rx Review Status | `/prescription-status`, `/[id]` | `prescription-status-client.tsx` | Approved | Yes | Yes | `/api/prescriptions` | From upload | **Complete** |
| 08 | Checkout & Address | `/checkout` | `checkout-delivery-client.tsx` | Approved | Yes | Yes | addresses, inventory | From cart | **Complete** |
| 09 | Payment | `/payment` | `payment-client.tsx` | Approved | Yes | Yes | records method; Razorpay not configured on staging | From checkout | **Partial (config)**: online payment disabled on staging; COD works |
| 10 | Order Review | `/review` | `review-client.tsx` | Approved | Yes | Yes | `POST /api/orders` | From payment | **Complete in code; blocked on staging**: demo pharmacy has no GSTIN so GST-rated orders are refused |
| 11 | Order Confirmation | `/order-confirmation/[id]` | `order-confirmation-client.tsx` | Approved | Yes | Yes | `/api/orders/[id]` | From review only; **not linked from My Purchases** | **Complete**; not exercised end to end on staging (see 10) |

## Not part of the 11 but customer-facing, and not redesigned

Login, register, forgot password, verification pending, reset password, sign out, My Account, My Purchases, My Addresses, Pill Reminders, Change Password, notifications. These are the "bad" pages the stakeholder reports.

## Answers

- Fully implemented: 01-08, 11 (code and design).
- Partially: 09 (Razorpay keys), 10 (GSTIN) - configuration, not UI.
- Missing screens: none of the 11. Missing around them: branded login/register, redesigned account area.
- Old UI still active: legacy order form (`?section=orders`), vendor-milestone auth cards, legacy portal tabs.
- Screenshot evidence taken today: login, register, forgot password, verification pending, `/customer` portal, Home, Search, Details, Cart, Rx Upload. Checkout, Payment, Review, Confirmation were **not recaptured today** (they need working data APIs); earlier-session screenshots exist and are referenced in the previous validation reports.
