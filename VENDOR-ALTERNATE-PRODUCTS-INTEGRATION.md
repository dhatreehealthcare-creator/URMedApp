# Alternate Products
View drawer of an approved product -> search (`GET /api/vendor/product-alternates?productId=`) -> checkboxes -> "Done" proposes each pair (`POST`). Existing links show Approved/Pending; own pending proposals can be withdrawn. Self-reference, duplicates and incompatible pairs are refused by the existing backend. The panel states that alternates never substitute a medicine in a prescription or order.
Tested: the candidate list call against local data (no compatible products there, so the empty state). Proposing and withdrawing were not exercised.
