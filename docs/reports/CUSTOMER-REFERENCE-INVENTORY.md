# Customer module: inventory

Baseline: `docs/urmed (1).docx`, "Customer Module". Audited 11 December 2026.

## Pages

| Route | Component (`app/`) | Purpose | Needed by the document |
|---|---|---|---|
| `/` | `page.tsx` | Home: search, categories, add to cart | Search and cart |
| `/search` | `search/page.tsx` | Results, filters, sort | Search and cart |
| `/medicines/[id]` | `medicine-detail-client` | Medicine details | Search and cart |
| `/medicines/[id]/alternatives` | `medicine-alternatives-client` | Alternatives | extra |
| `/cart` | `customer-cart-client` | Cart, live price and stock check | Cart |
| `/checkout` | `checkout-delivery-client` | Address, pickup or delivery | Pick up or home delivery |
| `/payment` | `payment-client` | Payment method, prescription choice | Payment |
| `/review` | `review-client` | Review and place order | Customer order |
| `/order-confirmation/[id]` | `order-confirmation-client` | Confirmation | Customer order |
| `/prescription-upload` | `prescription-upload-client` | Upload, replace, withdraw | Upload prescription order |
| `/prescription-status`, `/[id]` | `prescription-status-client` | Review status | Upload prescription order |
| `/customer` | `protected-role-route` → `auth-panel`, `customer-account-shell` | Register, sign in; account sections: My Account, My Purchases, My Addresses, Pill Reminders, Change Password | Registration, login, history, reminders |
| `/customer/login`, `/forgot-password`, `/reset-password`, `/verification-pending`, `/sign-out` | `account-access` | Sign-in and recovery | Customer login |

## Shared pieces

`site-header`, `customer-address-book`, `geo-location-picker`, `customer-order-history`, `operations-centers` (`CustomerSafetyCenter`: pill reminders), `reminder-delivery-notice`, `refill-center`, `notification-preferences`; `lib/customer-cart`, `lib/storefront-cart-actions`, `lib/storefront-navigation`, `lib/checkout-prefs`.

Every file is reachable from a route (checked with an import graph), apart from two unrelated to customers (`app/chatgpt-auth.ts`, `lib/dosage-forms.ts`).
