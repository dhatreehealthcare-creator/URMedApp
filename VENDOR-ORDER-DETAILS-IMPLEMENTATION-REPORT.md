# Vendor Screen 03 – Order Details & Prescription Review: Implementation Report (2026-12-10)

## Built
- `app/vendor-order-detail-screen.tsx` (new): breadcrumb, heading with order id and prescription badge, Print / Download Invoice (only when an invoice exists) / Back to Orders, three tabs (Order Details, Prescription, Activity), collapsible cards, review confirmation dialog.
  - **Order Details tab**: Customer Information, Order Items (composition, batch, Rx Required / OTC chip, qty, unit price, line total), Order Summary with **Payment, Delivery and Prescription status shown as three separate fields**, subtotal/GST/delivery/total from the backend, Fulfilment card (existing next-status actions, COD cash confirmation, note, stock reservation state).
  - **Prescription tab**: one block per prescription linked to the order (individual status, pharmacist, timeline, history); document list and viewer (image zoom in/out/fit, full screen, download, PDF in an embedded viewer); three-step timeline Uploaded / Under Review / decision with real timestamps and assigned pharmacist; Review Action card.
  - **Activity tab**: chronological merge of existing review history, prescription audit timeline and order tracking events, with actor, notes and timestamps.
- `app/api/vendor/orders/[id]/route.ts`: additive only (PostgreSQL and D1): each item now returns `composition` and `prescriptionRequired` from `products`.
- `app/requirements-portal.tsx`: `orderDetail` section now renders the new screen (Orders stays highlighted). `app/globals.css`: `od-` classes.
- Header, navigation and account menu: reused from Screen 01 unchanged.

## Reused (no new business logic)
`GET /api/vendor/orders/{id}`, `GET /api/prescriptions?orderNumber=` (enriched records + `viewer.isVerifiedPharmacist`), `POST /api/prescriptions/{id}/review` (`start_review` and decisions), `GET /api/documents/{id}` (authenticated, private/no-store), `POST /api/orders/{id}/tracking`, invoice download/print helpers, `workflowStatusLabels`.

## Behaviour
- Opening the page never starts a review. Start Review is an explicit button for a verified pharmacist when the prescription is `uploaded`.
- Decision buttons appear only for the assigned verified pharmacist while `under_review`. Clarification and rejection need notes of at least 5 characters (button disabled, backend also checks). Every decision opens a confirmation dialog that shows the action and, for clarification/rejection, the notes. Double submission is blocked by an in-flight guard.
- After an action the order, prescription, history and action availability are reloaded from the server; errors (including HTTP 409 conflicts) are shown as returned.
- Final states show the outcome and no actions; clarification_required shows "waiting for customer".
- Users who are not verified pharmacists see a plain explanation instead of buttons. **This is only presentation; the backend (`getVerifiedPharmacistForProfile` and branch checks in the review route) remains the enforcement.**
- Rejection copy states that the existing workflow holds/cancels the order and releases reserved stock; the screen does not touch inventory or order status itself.

## Differences from the mockup
- Tabs split the mockup's single page: documents, status and actions live on the Prescription tab.
- File type and size come from the downloaded blob, not invented. Only the current document is listed (earlier replaced documents are not exposed by the existing API; the replacement count is shown).
- Print / Download Invoice appear only when an immutable invoice exists.
- Help button not shown (no support feature).
