# Vendor registration and login: implementation report (Screen 13)

## One difference from the mockup

The mockup shows phone OTP, licence upload and address on the first form. They are collected **after** the vendor verifies their email and is signed in automatically.

Reason: the identity provider can only verify a phone for a signed-in user, and licence upload is an authenticated, vendor-scoped API. Doing them before an account exists would need an anonymous upload endpoint or a different identity design. Neither was introduced.

Flow: register (business, owner, phone, landline, email, password, GST) → email link → automatic login → phone OTP → address and location → drug licence → review → submit.

The licence step also keeps the existing required licence number, form type, issuing authority and validity dates.

## Changes

- New: `app/vendor-register.tsx`, `app/vendor-auth-ui.tsx`, `app/vendor/register/page.tsx`, `lib/vendor-auth-form.ts`, `tests/vendor-auth-screens.test.mjs`.
- Changed: `app/account-access.tsx` (vendor screens only; customer screens unchanged), `app/auth-panel.tsx` (signed-out vendors get the new login), `app/vendor-verification-return.tsx`, `app/vendor-setup.tsx` (drag-and-drop licence, OTP resend wait, details carried over from sign-up), `app/globals.css`.

## Fixed along the way

- Unverified login now sends a new verification link.
- A verified vendor with no profile row gets one at first login.
- Vendor sign-up uses the same 12-character password rule as reset and change password.
- A dark band under the onboarding buttons and a large gap in its heading on mobile.
- Network and provider outages show an error instead of a "sent" message.

## Not changed

No database, API, authorization or compliance rule changed. Registration does not approve anything. `gl_enabled=0`.
