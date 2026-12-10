# Vendor email verification

- Sign-up sends the provider's verification link, returning to `/vendor/verification-return`.
- Token validity, expiry and single use are enforced by Supabase. Tokens arrive in the URL fragment and are removed from the address before use.
- An invalid or expired link shows an error with "Sign in" and "Request a new link".
- Pending screen: shows the email, resend with a 60-second wait, "Use a Different Email".
- "Use a Different Email" does not change any account. It resends to another pending address or leads back to registration. No vendor record exists until an email is verified.
- The same message is shown whether or not an email is already registered.
- **Not tested with a real email.**
