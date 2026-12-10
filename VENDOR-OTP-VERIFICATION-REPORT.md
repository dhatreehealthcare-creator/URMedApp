# Vendor phone OTP

- Existing flow: Supabase `updateUser({ phone })` then `verifyOtp(type: "phone_change")`, followed by a provider read to confirm `phone_confirmed_at`.
- The server accepts registration only when the profile's provider-verified phone equals the submitted phone.
- Added: a 60-second wait before "Resend OTP". The provider enforces its own limits and expiry.
- Duplicate phone: refused by the provider when requesting the OTP and again by the server. It is not checked on the public sign-up form, which would reveal whether a number is registered.
- OTP values are not logged or stored by the app.
- **Not tested with a real SMS.**
