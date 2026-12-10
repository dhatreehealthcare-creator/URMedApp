# Screen 13 deployment

- Commit `44fcde3`, pushed to `origin/main`.
- Deployed to https://staging.medby.in, version `44329a48-433d-4687-bc81-a05d56a349fd`. No migration. Not deployed to production.

## Checked on staging

- Registration page loads; an empty submit shows the field errors.
- Login, forgot password (mobile) and the invalid verification link screens load.
- Reset password without a link shows the expired-link message.
- The signed-in vendor still reaches the dashboard. No browser console errors.

## Still to be checked with a real phone and inbox

No account was created and no email or SMS was sent.

1. Register with a new email and phone.
2. Open the verification email and confirm you are signed in automatically.
3. Request and enter the phone OTP.
4. Add address and location, upload a test licence, submit.
5. Log out, log in, and try "Forgot Password".

If the email link does not return to the site, add `https://staging.medby.in/vendor/verification-return` and `https://staging.medby.in/vendor/reset-password` to the Supabase redirect URL list.
