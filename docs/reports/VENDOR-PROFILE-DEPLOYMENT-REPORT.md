# Deployment report (2026-12-10)
- Commit `d0c99cb` pushed to `origin/main`; remote head confirmed.
- Deployed to staging.medby.in, Worker version `745e8837-0114-474c-94e4-88b0f15adb3a`. No migration. Production not touched.

## Verified on staging (signed-in test vendor)
- Profile loads real data; email read-only; phone shown as verified.
- Blank coordinates refused. Landline, latitude, longitude and Home Delivery saved and persisted after reload (Home Delivery then set back to No).
- Licence upload of a generated test PDF: stored, marked pending review; the verified licence and compliance status unchanged.
- Public storefront location unchanged.
- Bank Details shows "Not added"; account field masked. Change Password form loads.
- 390 px: no horizontal overflow on any tab. No browser console errors. Server logs: no exceptions.

Test data left on staging: landline 0402345678, coordinates 17.4123 / 78.4482, pending licence TEST-DL-1012.

## Not verified on staging (need the account owner)
- Saving a bank account (covered by PostgreSQL tests).
- Changing the password.
- Phone OTP.
- Opening a licence file with the View button (the verified demo licence has no file).
