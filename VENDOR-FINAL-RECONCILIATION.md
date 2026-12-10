# Vendor module: final reconciliation

Date: 10 December 2026. Baseline: `docs/urmed (1).docx`, Vendor Module.

## Summary

| # | Finding | Verdict | Outcome |
|---|---|---|---|
| 1 | Phone OTP, licence and address collected after email verification | Intentional, forced by security | **Kept**, owner decision (D1) |
| 2 | New products and manufacturers need administrator approval | Intentional (shared catalogue) | **Kept**, owner decision (D2) |
| 3 | Purchase price, sale price, batch number are per stock batch | Intentional; consistent with the purchase order table | **Kept**, owner decision (D3) |
| 4 | Dashboard and Inventory disagreed on out-of-stock | Defect | **Fixed** |
| 5 | Other dashboard figures disagreed with their screens (found in this pass) | Defect | **Fixed** |

## 1. Registration order

- **Original requirement:** one registration form with shop name, owner, phone with OTP, landline, email, password, GST, licence upload, address with latitude and longitude; then success page, email link, automatic login.
- **Current behaviour:** the first form takes shop name, owner, phone, landline, email, password, GST. After the email link (automatic login) the onboarding steps take the phone OTP, address with location, and licence upload.
- **Deviation:** OTP, licence and address come one step later than written. All are still mandatory: the server refuses the registration without them.
- **Involved:** `/vendor/register` (`app/vendor-register.tsx`), `/vendor` onboarding (`app/vendor-setup.tsx`); identity provider `signUp` and phone-change OTP; `POST /api/documents` (signed-in pharmacy owner only); `POST /api/vendor/setup` action `registration` (requires `email_verified` and `phone_verified`); `vendors.address/latitude/longitude`, `vendor_licences.document_id`, `stored_documents`.
- **Why:** the provider verifies a phone only for a signed-in user, and a licence upload needs an authenticated owner. Putting them first would need an upload endpoint open to anyone, or creating accounts from a phone number before the email exists. The address could be moved, but before sign-in it could only be held in the identity provider's user metadata, which travels inside every sign-in token; a private address should not go there.
- **Recommended:** keep. If the one-page form is essential, it needs a separately designed pre-registration step (temporary quarantined uploads, rate limits, virus scanning first).
- **Status:** owner decided on 10 December 2026 to keep the current behaviour.

## 2. Administrator approval for products and manufacturers

- **Original requirement:** Product master (fields listed); Manufacturer master: Add, Edit, View. No approval is mentioned.
- **Current behaviour:** a vendor's new product is saved as `pending` and inactive until an administrator approves it. A vendor can edit it only while pending or rejected. Adding, renaming or merging a manufacturer creates a request an administrator approves.
- **Deviation:** Add and Edit do not take effect immediately.
- **Involved:** `POST/PATCH /api/vendor/products`, `PATCH /api/admin/products`, `products.governance_status`, `products.active`; `/api/vendor/manufacturers`, `/api/admin/manufacturers`, `manufacturer_change_requests`, `manufacturers`.
- **Why:** the product and manufacturer lists are **shared by every pharmacy and by customers**. A direct edit by one pharmacy would change what all others sell, including the "prescription required" flag and GST rate. This is deliberate, not leftover code.
- **Recommended:** keep approval. A middle option is to let a new product be usable by the submitting pharmacy only while pending; that is a new rule and needs design.
- **Status:** owner decided on 10 December 2026 to keep the current behaviour.

## 3. Price and batch number per stock batch

- **Original requirement:** Product master lists Purchase Price, Sale Price, Batch No. The Purchase Order table also lists batch number, purchase price and sale price for each line.
- **Current behaviour:** entered on each purchase line or stock entry; stored per batch. Product Master shows the current stock's prices and explains where to enter them.
- **Deviation:** they are not editable fields on the product form.
- **Involved:** `pharmacy_inventory.batch_number/purchase_price_paise/sale_price_paise/mrp_paise`, `purchase_order_items`, `POST /api/purchases`, `POST /api/inventory`.
- **Why:** the same medicine has a different batch number and price on each delivery, and the product record is shared between pharmacies, so one price on the product would be wrong for everyone but the last to save it.
- **Recommended:** keep. If a default price is wanted to pre-fill purchases, add it per pharmacy (new column or table).
- **Status:** owner decided on 10 December 2026 to keep the current behaviour.

## 4 and 5. Dashboard figures (fixed)

One rule for each figure, calculated by the same code as the screen it opens (`lib/vendor-dashboard-metrics.ts`).

| Dashboard figure | Before | Now (same code as) |
|---|---|---|
| Out of stock | counted empty batches | products with nothing sellable (Stock Alerts, Inventory) |
| Today's revenue and sales trend | every non-cancelled online order, paid or not; **counter sales left out**; UTC day | completed, invoiced sales, counter and online, less returns; Indian day (Sales Reports). The card now opens Reports. |
| Today's orders | UTC day | Indian day. The Orders date filter now uses the same day. |
| Pending prescription reviews | online orders flagged for review (staging showed 0) | prescriptions waiting for review (Prescriptions; staging has 2) |
| Low stock | ignored reserved units; not limited to a staff member's branch | Inventory's rule |
| Inventory overview chart | mixed batch counts with product counts | Inventory's batch figures, plus zero-stock products listed separately |
| Recent orders | online only | online and counter sales (Orders) |
| Expiry alerts | whole pharmacy for branch staff | the staff member's branch |

**Changed meaning to be aware of:** revenue is now money from completed sales, so an order that has been placed but not delivered no longer counts.

## External services

"Configured" means the setting was read from the live service. Nothing below counts as working until a real message is received.

| Service | State on staging (10 Dec 2026) | Tested with the real provider? |
|---|---|---|
| Email verification | provider: email sign-up enabled, confirmation required | **No** |
| Phone OTP | provider: phone enabled through Twilio, confirmation required | **No** |
| Password reset | uses the same provider email | **No** |
| The app's own emails (order notices) | not configured: no email service key | No |
| Daily near-expiry / zero-stock reminders | handler works (integration test runs it); **staging has no schedule**, so alerts appear only after "Check for new alerts" | No |
| Upload security | type, size (8 MB) and file-signature checks; private storage; owner-only access; downloads audited | checks tested |
| Virus scanning | **none**. `content_validated` means the type was checked, not that the file is safe | No |

### Validation steps (needs the owner's phone and inbox)

1. In a private window open https://staging.medby.in/vendor/register and register with an email and mobile number not used before.
2. Confirm the email arrives, and that its link returns you signed in. If it opens the wrong address, add `https://staging.medby.in/vendor/verification-return` and `.../vendor/reset-password` to the provider's redirect list.
3. Request the phone OTP; confirm the SMS arrives and the code is accepted; try one wrong code.
4. Log out, use Forgot Password, set a new password, log in with it and confirm the old one fails.
5. Record date and result here. Do not paste codes, links or passwords.

### To enable daily reminders

Add a daily schedule (`30 0 * * *` UTC, 06:00 IST) to the deployed worker. The staging configuration deliberately sets no schedules, so this is an infrastructure decision.

### To add virus scanning

Choose a scanning service, hold new uploads as `pending` until it passes them, and refuse to serve them before that. Needs a vendor and a budget.

## Test evidence

Run on 10 December 2026 after the fixes.

| Suite | Result |
|---|---|
| Unit and source tests | 541 passed, 0 failed, 1 skipped |
| PostgreSQL, all 27 files | 181 passed, 0 failed |
| End-to-end vendor workflow on PostgreSQL | 12/12, including every dashboard figure against its screen |
| API integration against the production build (runs the daily reminder handler) | passed |
| Production build | passed |

Staging results are recorded at the end of this file.

## Remaining production blockers

1. Real email, SMS and password-reset delivery not tested.
2. No virus scanning of uploaded files.
3. No schedule for daily reminders.
4. Online payment not configured.
5. PostgreSQL verified locally only; the migration to it has not happened.

## Staging results (10 December 2026)

Commit `b7419f0`, version `ea15724f-15bb-49dd-b99e-9c26479580d9`, https://staging.medby.in.

| Check | Result |
|---|---|
| Dashboard vs Inventory (11 items, 7 in stock, 4 low, 1 product out) | match |
| Dashboard vs Prescriptions (2 waiting) | match |
| Dashboard revenue vs Sales Reports | match: ₹18 before, ₹27 after the test sale |
| Counter sale, one DEMO Cetirizine, customer "TEST Reconciliation", ₹9 cash (`POS-20261210-1A410F68BA`) | completed; appears in Recent Orders and reports |
| Profile, Bank Details, Registration Status, Suppliers, Manufacturers, Product Master, Purchase Orders, Stock Alerts, Orders | load with live data |
| Vendor APIs without sign-in (11 checked) | all refused (401) |
| Server log (66 requests) | 0 exceptions; only the deliberate signed-out calls, the tab icon, and a sample prescription with no stored file |

Not run on staging: new registration and verification (needs a real phone and inbox), administrator approval, a customer order (needs a customer sign-in), creating products, suppliers or purchase orders, saving bank details. These are covered by the PostgreSQL end-to-end test.
