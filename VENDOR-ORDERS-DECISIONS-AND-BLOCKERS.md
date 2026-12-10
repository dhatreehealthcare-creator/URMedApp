# Vendor Orders – Decisions and Blockers

## Decisions
- D1 Offline sales are a separate table (`offline_sales`); the list unions them for display only, tagged `kind`.
- D2 No row checkboxes (no bulk actions exist).
- D3 Prescription and fulfilment states are shown and filtered separately; clarification_required is its own chip.
- D4 Dates filter on UTC calendar days (matches the dashboard); display is in IST.
- D5 View Details opens the existing queue/detail panel (Screen 03 will redesign it).
- D6 Dashboard "Recent Orders" still reads `orders` only; counter sales are not included there (offline sales live in `offline_sales`). Needs a decision/fix in a later pass.

## Blockers / open
- B1 Real vendor-login verification pending (fixture password); local Postgres and data are ready.
- B2 Staging D1 daily read limit: data APIs returned 500 at last check; the D1 branch of the new endpoint is untested on a live D1.
- B3 No prescription data in local orders, so prescription chips show 0; needs seeded prescription orders to verify.
- B4 Phone search matches stored text only (no +91 normalisation).
- B5 Offline Sale rows open the Sales section, not a sale detail.
