# Screen 14 deployment

- Commits `927093a` and `09390f8`, pushed to `origin/main`.
- https://staging.medby.in/vendor/registration/status, version `1c23fd78-f33f-4854-97b8-9a603bb1b580`. No migration. Not deployed to production.

## Checked on staging

- Status, submission time, approval, two licence records, pharmacist and the absence of a bank account match the database.
- A licence document opens (PDF, `private, no-store`). Without sign-in, the document and status APIs return 401.
- Refresh works; the screen opens from the portal navigation with "Registration Status" highlighted.
- No horizontal overflow on mobile. Server logs: 20 requests, 0 exceptions.
- Fixed after first deploy: licence details read "Form Form 20B".

## Not checked on staging

Pending, rejected and suspended states (covered by PostgreSQL tests and sample data), since the staging pharmacy is approved.

## Bank details before approval

Commit `7f543e3`, version `8a720dcd-0fed-466a-8aa3-f4e818a08d9d`. On staging the "Add bank details" form opens; nothing was submitted. The staging pharmacy is already approved, so the before-approval path is verified by the PostgreSQL test only.
