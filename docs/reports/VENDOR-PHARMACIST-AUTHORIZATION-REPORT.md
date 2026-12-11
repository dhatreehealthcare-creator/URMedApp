# Vendor Pharmacist Authorization – Screen 03

- Enforcement is in the existing review route: `getVerifiedPharmacistForProfile` requires an active pharmacist row, `verification_status = 'verified'` and an unexpired `valid_until` for the vendor; otherwise HTTP 403 "A currently verified pharmacist profile is required to review prescriptions". Branch assignment is checked (403) and conflicting claims return 409. Unchanged.
- UI mirrors it with `viewer.isVerifiedPharmacist` from `GET /api/prescriptions` and only offers actions to the assigned verified pharmacist.
- Evidence this pass: code review of the route and the existing passing group-5 tests. UI behaviour for the verified path was exercised against a **mocked** prescription backend (start review, short-note validation, confirmation dialog, approve, final state). The not-verified UI branch and live 403/409 responses were **not** exercised.
