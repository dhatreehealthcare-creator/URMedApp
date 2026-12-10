# Registration status: audit (Screen 14)

| Mockup element | Source |
|---|---|
| Registration Submitted | `vendors.registration_status`, `registration_submitted_at` |
| Email / phone verified | identity provider, via `account_profiles` |
| Documents Under Review | `vendor_licences` and `pharmacists` verification status and validity |
| Bank Verification | active row in `vendor_bank_accounts` |
| Admin Approval | `vendors.approval_status` = approved and `compliance_status` = verified; `suspended_at` |
| File name, size, date | `stored_documents` |
| Remarks | administrator review events in `audit_events`; `vendors.suspension_reason` |
| View | existing `GET /api/documents/[id]` |

## Rules in the existing code that shape the screen

- Approval is set by the licence and pharmacist reviews (`lib/vendor-compliance-review.ts`). A verified pharmacist is mandatory, so it has its own checklist line.
- Bank verification is **not** required for approval or operation.
- Bank details can only be saved by an operational pharmacy (`/api/vendor/setup` requires operational access for the bank action).
- There is no GST certificate upload, so there is no GST row.
