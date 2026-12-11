# Vendor Order Details – Decisions and Blockers
- D1 Tabs follow the written spec; documents/status/actions are on the Prescription tab.
- D2 Existing fulfilment actions (accept, pack, dispatch, COD confirm, cancel) are kept in a Fulfilment card so no capability is lost when the old detail panel is replaced. `VendorOrderQueue` code is left in place but is no longer rendered.
- D3 Review notes and history are shown only when the prescription queue API succeeds for the user.
- B1 Needs a prescription order with a stored document and a verified pharmacist in the local DB (and local R2) to test real review end to end; not available now.
- B2 Replaced/previous documents are not exposed by the existing APIs; only the current document is shown.
- B3 Real vendor login still pending (fixture password), so live authorization/isolation checks were not run.
- O1 Screens 04 (Inventory) and 05 (Product Master) specs have been received and are queued; not started.
