# Automatic login after verification

Existing behaviour, kept: the return page passes the provider tokens to `setSession`, confirms `email_confirmed_at` with the provider, creates the vendor profile if needed and redirects to the registration status page. No session is created from query parameters. Covered by `tests/vendor-verification-return.test.mjs`. Not exercised with a real verification email.
