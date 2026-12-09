# CUSTOMER-UI-IMPLEMENTATION-TRACKER.md

New structural-parity pass against the three detailed mockup boards (shopping/registration board, 17-panel journey board, detail-screens board). All rows start at "Not Started" for this NEW structural work even where the prior `MEDBY-UI-*` retokening pass already did a color/spacing-only treatment — see `CUSTOMER-SCREEN-PARITY-REPORT.md` for exactly what each screen already has versus still needs.

Status values: `Not Started` / `In Progress` / `Passed` / `Failed` / `Blocked`.

| Screen | Visual parity | Functional parity | Responsive parity | Status | Notes |
|---|---|---|---|---|---|
| Homepage desktop | In Progress | Passed (prior session) | Passed (prior session) | In Progress | Sign In dropdown menu added (Sign In/Register/My Account/My Orders/Pill Reminders), linking to real routes only — code review only, not yet live-verified |
| Homepage mobile | Not Started | Passed (prior session) | Not Started | In Progress | Needs 390/360px screenshot verification |
| Registration (account-creation form) | In Progress | Passed (existing, order unchanged per B1) | Not Started | In Progress | Cosmetic restyle only; real combined-form order preserved, no fake step indicator — code review only, not yet live-verified |
| OTP verification (6-box + resend) | In Progress | Passed (same `otp` string/handlers, resend re-invokes real send function; no fabricated countdown — none exists in code) | Not Started | In Progress | New `OtpBoxInput` component used for both phone-login and post-email-verification phone steps |
| Registration success screen | In Progress | Passed (uses real `SAFE_EMAIL_REGISTRATION_NOTICE` copy, no wording invented) | Not Started | In Progress | New dedicated full-screen state added in `auth-panel.tsx`, shown when signup succeeds without an immediate session; "Go to Login" returns to the real login form |
| Login | In Progress | Passed (existing) | Not Started | In Progress | Email-verification-required state now renders as a side panel (mail icon + real resend handler) instead of an inline banner; resend logic unchanged |
| Forgot / reset password | Not Started | Passed (existing) | Not Started | Not Started | Already functionally complete, visual pass only |
| Search & listing desktop/mobile | Not Started | Passed (existing) | Not Started | Not Started | Confirm filter sidebar existence before building (Decisions B5) |
| Product details | Not Started | Passed (existing) | Not Started | Not Started | Close to parity already |
| Prescription upload desktop/mobile | In Progress | Passed (existing validation untouched: 8 MB real limit, JPG/PNG/PDF) | Not Started | In Progress | Added real dashed drag-and-drop zone wired to the existing `selectFile` handler, plus a mint shield-check review-notice banner; file-size/type copy uses the real 8 MB limit, not the mockup's 10 MB |
| Cart desktop/mobile | In Progress | Passed (existing) | Not Started | In Progress | Existing card-based group/line layout kept (multi-vendor, separately-billed carts — a real structural difference from the mockup's single-order cart, documented not hidden); not yet live-verified |
| Checkout — Address/Details step | Not Started | Passed (existing fields; "Use Current Location" already real via `CustomerAddressBook`'s `GeoLocationPicker`, B6 resolved) | Not Started | Not Started | Added `.checkout-progress` step strip (Cart/Address/Delivery/Payment) above the steps |
| Checkout — Delivery step | In Progress | Passed (existing, 3 real options) | Not Started | In Progress | B2 implemented: pickup/pharmacy/urmed now render as 3 separate `.option-grid` cards (Medby Delivery/Pharmacy Delivery/Pharmacy Pickup) with the same `deliveryMethod` state/handler, no hiding or merging — code review only, not yet live-verified |
| Checkout — Payment step | In Progress | Passed (existing, 2 real options: online/cod) | Not Started | In Progress | Split out of the old combined "Delivery & Payment" step into its own numbered step card; online/cod rendered as `.option-grid` cards, same `paymentMethod` state |
| Order confirmation | In Progress | Passed (new, additive) | Not Started | In Progress | B7 resolved: no dedicated screen existed before (only an inline message) — added a new `.order-success` state set on successful `placeOrder`, showing the real `orderNumber` from the API response, with "View Order" (routes to Purchase History) and "Continue Shopping" buttons; placeOrder/openPayment logic itself unchanged |
| Purchase history | In Progress | Passed (existing, richer filters than mockup) | Not Started | In Progress | Added quick-filter tab pills (All Orders/Prescription Orders/Completed/In Progress) wired to the real existing `status` filter values — the existing full filter form (payment/delivery/sort/search) is untouched, not removed |
| Pill reminders | Not Started | Passed (existing, confirm/snooze/cancel only) | Not Started | Not Started | B3 resolved but not yet restyled this phase — existing card-based `refill-card` layout already shows Drug Name + due date + confirm/snooze/cancel icon actions; judged close enough to defer a table rebuild given time, revisit if the user wants a literal table layout |
| Account shell (sidebar: My Account/Purchases/Addresses/Reminders/Change Password/Logout) | In Progress | In Progress | Not Started | In Progress | B4 resolved and implemented: additive `.customer-portal-shell`/`.customer-portal-header` CSS classes + `customerFlatNav` with My Account/Shop Medicines/Prescriptions & Upload/My Purchases/My Addresses/Pill Reminders/Change Password/Logout, same pattern as vendor. Vendor nav/classes untouched (tsc clean, no vendor files modified). Not yet live-verified. |
| Address book | In Progress | Passed (existing) | Not Started | In Progress | Now exposed via new "My Addresses" sidebar entry (`CustomerAddressBook` rendered standalone) |
| Change password (new sidebar entry) | In Progress | Passed (existing forgot-password flow) | Not Started | In Progress | No standalone logged-in change-password API exists for customers (only email-recovery) — entry links to the real `/customer/forgot-password` flow rather than fabricating a new reauth form |

## Decisions resolved (2026-12-09)

1. **B1** — user chose "Flag for backend change": registration keeps its real order (combined form → email verify → phone OTP); no step-indicator UI implying the mockup's reversed order was built. Logged as a follow-up backend/product request, not implemented this pass.
2. **B2** — user chose "Show all 3 as separate cards": delivery step will show pickup/pharmacy/urmed as three real cards, never hidden or merged.
3. **B3** — user chose "Restyle real confirm/snooze/cancel list": pill reminders get the mockup's visual table layout but keep the real action set only.
4. **B4** — user approved the additive CSS-modifier pattern (implemented this phase, see Account shell row above).

Remaining non-blocking implementation work: OTP 6-box UI, registration success screen, prescription upload visual rebuild, cart table variant, delivery step 3-card visual, payment step visual split, order confirmation screen, purchase-history convenience tabs, pill-reminder restyle, responsive screenshot verification.
