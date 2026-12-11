# Implementation report
## Created
`app/vendor-account-screen.tsx` (Profile, Bank Details, Change Password), `lib/vendor-account-form.ts`, tests.
## Modified
`app/requirements-portal.tsx` (My Profile, Bank Details and Change Password open this screen), `app/vendor-setup.tsx` (licence/pharmacist forms can be shown on their own), `app/api/vendor/setup/route.ts` (blank coordinates refused; licence file size returned), `app/globals.css`.
Preserved: onboarding wizard, pharmacist registration, licence history, public storefront location.
## Differences from the mockup
- Top navigation kept; the mockup's dark side bar would change every screen.
- No "Remove licence": the business rules keep licence history. "Replace licence" opens the existing licence form, which also needs number, form, authority and validity dates.
- Delivery radius is shown when Home Delivery is Yes (existing field).
- Change Password has a Security Code field, the existing reauthentication step.
