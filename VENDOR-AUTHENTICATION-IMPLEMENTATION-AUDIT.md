# Vendor authentication: implementation audit (Screen 13)

| Screen / action | Route | Code | Provider / API / data |
|---|---|---|---|
| Registration | `/vendor/register` (new) | `app/vendor-register.tsx` | Supabase `signUp` |
| Registration submitted | same | same | Supabase `resend` |
| Verification return and automatic login | `/vendor/verification-return` | `app/vendor-verification-return.tsx` | Supabase `setSession`, `POST /api/auth/profile` |
| Verification failed | `/vendor/verification-return/problem` | same | none |
| Verification pending | `/vendor/verification-pending` | `app/account-access.tsx` | Supabase `resend` |
| Login | `/vendor/login`, `/vendor` when signed out | `app/account-access.tsx` | Supabase `signInWithPassword`, `/api/auth/profile` |
| Forgot / reset password | `/vendor/forgot-password`, `/vendor/reset-password` | `app/account-access.tsx` | Supabase `resetPasswordForEmail`, `updateUser` |
| Phone OTP, licence, address, location | `/vendor` (signed in, not yet registered) | `app/vendor-setup.tsx` | Supabase phone change OTP, `POST /api/documents`, `POST /api/vendor/setup` |
| Registration status (Screen 14) | `/vendor/registration/status` | unchanged | `/api/vendor/registration/status` |

Data: `account_profiles`, `vendors`, `vendor_licences`, `stored_documents`, audit events. All reused.

## Findings

- Phone OTP and licence upload require a signed-in vendor, and the server rejects a registration unless both email and phone are provider-verified.
- The old signed-out `/vendor` page used a generic panel with an 8-character password minimum, while reset and change password require 12 with complexity.
- An unverified login at `/vendor/login` redirected to the pending page without sending a new link.
- A verified vendor whose email link did not finish could not log in at `/vendor/login`, because no profile row existed.
- Landline and GST number could not be entered until onboarding, and the phone typed at sign-up was not carried into onboarding.
