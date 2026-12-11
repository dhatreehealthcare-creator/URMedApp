# Vendor requirements traceability

Baseline: `docs/urmed (1).docx`, "Vendor Module". Evidence **E2E** means `tests/pg/vendor-end-to-end-pg.test.mjs` (real API handlers, PostgreSQL, one pharmacy from sign-up to reports); the step number follows.

Status: **Met** · **Met, differs** (works, but not exactly as written; see decisions) · **Needs live check** (needs a real SMS or inbox).

## A. Registration and account

| Original requirement | Current implementation | Evidence | Gap / fix in this audit | Status |
|---|---|---|---|---|
| Registration: shop name*, owner*, phone*, landline (10), email*, password*, GST | `/vendor/register` | `vendor-auth-screens`, `vendor-registration` tests; E2E 1 | none | Met |
| Phone OTP, reject registered phone/email | Identity provider OTP; server duplicate checks | `identity-conflicts`, onboarding PostgreSQL tests | OTP is asked after email verification | Met, differs (D1) |
| Licence upload* (jpg, jpeg, png, pdf, doc, docx) | `POST /api/documents`, type and signature checks | `document-upload-hardening`, documents PostgreSQL tests | asked after email verification | Met, differs (D1) |
| Address with latitude/longitude*, hidden from customers | Onboarding wizard and Profile | `location-privacy`; E2E 3 | asked after email verification | Met, differs (D1) |
| Success page, verification link, auto login | `/vendor/register`, `/vendor/verification-return` | `vendor-verification-return` tests | not tried with a real inbox | Needs live check |
| Login: verified logs in, else send link | `/vendor/login` | `vendor-auth-screens`, `account-access` | not tried with a real inbox | Needs live check |
| Profile: same fields, email read-only, home delivery Y/N | Profile screen | vendor account PostgreSQL tests; E2E 3 | none | Met |
| Bank details: bank, account name, account number, IFSC | Profile → Bank Details; Registration Status | vendor account and status PostgreSQL tests; E2E 2 | none | Met |
| Change password | Profile → Change Password; forgot password | `vendor-account` tests | live change not tried | Needs live check |

## B. Operations

| Original requirement | Current implementation | Evidence | Gap / fix | Status |
|---|---|---|---|---|
| Orders: customer details and order detail | Orders, Order Details | orders PostgreSQL tests; E2E 8 | none | Met |
| Offline sales with customer name | Sales (counter) | counter-sale PostgreSQL tests; E2E 7 | none | Met |
| Stock entry | Inventory | inventory tests; E2E 5 (stock after receipt) | none | Met |
| Purchase order: stockist, invoice number, date | Purchase Orders → New | procurement PostgreSQL tests; E2E 5 | none | Met |
| Lines: batch, expiry, **mfg date**, dosage, purchase price, sale price, qty, GST, amount | New Purchase Order | `vendor-module-cleanup`; E2E 5 | **Mfg date had no input field. Added.** Dosage comes from the chosen medicine. | Met |
| Amount = (price × qty) + GST; Amount, Tax, Total | Server calculation and on-screen totals | E2E 5 (₹1,020 + ₹122.40 = ₹1,142.40) | none | Met |

## C. Pharmacy management

| Original requirement | Current implementation | Evidence | Gap / fix | Status |
|---|---|---|---|---|
| Product categories dropdown (8 listed) | Product Master | all 8 present on staging | none | Met |
| Drug name, trade name, product information, dosage units | Product Master form | catalogue PostgreSQL tests; E2E 4 | products need administrator approval | Met, differs (D2) |
| Alternate products from a right-side searchable panel | Product view → Alternates | catalogue PostgreSQL tests | available after approval | Met |
| Purchase price, sale price, batch number | Recorded per stock batch | E2E 5 | not product-level fields | Met, differs (D3) |
| Manufacturer, prescription mandatory?, GST 0/5/12/18/28 | Product Master form | E2E 4 | none | Met |
| Stockist: add (business name*, name*, phone*, email, address), edit, view | Suppliers | supplier tests; E2E 5 | **a second, older supplier form was removed** | Met |
| Manufacturer: add, edit, view (business name) | Manufacturers | manufacturer tests; E2E 4 | add and rename need administrator approval | Met, differs (D2) |
| Near-expiry popup, 3 months before | Stock Alerts and popup | stock alert PostgreSQL tests; E2E 6 | no daily job on staging (B3) | Met |
| Zero-stock reminder | Stock Alerts and popup | E2E 7 | **dashboard counted empty batches, now counts products like Stock Alerts** | Met |
| Sales report offline | Reports | sales report PostgreSQL tests; E2E 9 | **Reports menu opened an old analytics page. Now opens this report.** | Met |
| Sales report online | Reports | same | same | Met |

## Reconciliation, 10 December 2026

| Item | Result | Evidence |
|---|---|---|
| Dashboard out-of-stock, revenue, orders, prescriptions, low stock, recent orders | Fixed: same calculation as the linked screen | end-to-end test, "every dashboard figure equals the screen it links to" |
| Registration order, administrator approval, per-batch prices | Kept by owner decision D1–D3, 10 December 2026 | `VENDOR-FINAL-RECONCILIATION.md` |
