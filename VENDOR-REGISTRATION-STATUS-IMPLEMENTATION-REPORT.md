# Registration status: implementation (Screen 14)

- Rebuilt `app/vendor-registration-status.tsx`: five-step tracker, overall status, compliance checklist, documents table (cards on mobile), refresh.
- New `lib/vendor-compliance-tracker.ts`: turns stored values into labels. No new status or lifecycle.
- Extended `app/api/vendor/registration/status/route.ts`.
- Added "Registration Status" to the vendor navigation, account menu and mobile More sheet.
- The page at `/vendor/registration/status` works for pharmacies still being onboarded, without opening any restricted operation.

Vendor actions: View, Refresh, Update licence or pharmacist (existing forms), bank details, resend email verification. No approve, reject or suspend.

Differences from the mockup: horizontal navigation (the app has no sidebar), no Help button, two extra checklist lines (phone and pharmacist), no GST row. `gl_enabled=0`; nothing else changed.
