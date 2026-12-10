# Screen 12 – Audit (2026-12-10)
Existing and reused: `/api/vendor/setup` (load, profile, bank, licence, pharmacist), `/api/documents` and `/api/documents/[id]`, `encryptSensitiveText` (AES-GCM), provider OTP for phone, provider reauthentication for password, `GeoLocationPicker`, `VendorPublicLocation`.
Repository at start: branch `main`, HEAD `920c63a`, no uncommitted tracked changes.

| Field | Stored in | Server rule |
|---|---|---|
| Business name, Owner name | vendors, account_profiles.name | required |
| Phone | vendors.phone | 10 digits, must equal the provider-verified phone, not used by another account |
| Landline | vendors.landline | optional, 10 digits |
| Email | account_profiles / vendors | read-only; the profile action never writes it |
| GST No | vendors.gst_number | optional, GSTIN format |
| Address, Latitude, Longitude | vendors (private) | required, coordinate ranges |
| Home delivery, radius | vendors | boolean, 1–50 km |
| Licence file | stored_documents, vendor_licences | type + signature + 8 MB; pending until admin review |
| Bank name, account name, number, IFSC | vendor_bank_accounts | all required; number encrypted, last 4 kept; status pending |

Defect found and fixed: blank latitude/longitude were accepted and saved as 0,0.
