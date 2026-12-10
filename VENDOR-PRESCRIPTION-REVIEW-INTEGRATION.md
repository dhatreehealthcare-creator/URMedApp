# Vendor Prescription Review – Integration (Screen 03)

Workflow preserved: uploaded -> under_review -> approved | clarification_required | rejected. No new states, no second review mechanism.

| UI action | Existing endpoint | Body |
|---|---|---|
| Start Review | `POST /api/prescriptions/{id}/review` | `{ "action": "start_review" }` |
| Approve / Request Clarification / Reject | same | `{ "decision": "approved" | "clarification_required" | "rejected", "notes": "...", "items": [] }` |
Backend rules (unchanged, reviewed): decisions other than approval need notes >= 5 chars; claims by a second pharmacist and decisions on already-reviewed prescriptions return 409; rejection/clarification side effects (order hold, stock release, notifications, audit events) happen inside the backend transaction.
Data for history: `reviewHistory`, `auditTimeline`, `assignedPharmacistName`, `reviewStartedAt` from the enriched prescription record (`enrichPrescriptionRecords`). Fallback when the user lacks `prescription.review`: minimal record from the order detail, no history, no actions.
Multiple prescriptions: every record whose linked orders include this order is rendered with its own status, timeline, documents and actions.
Existing automated coverage: `tests/medby-group5-prescription-management.test.mjs` (5/5 pass in this session).
