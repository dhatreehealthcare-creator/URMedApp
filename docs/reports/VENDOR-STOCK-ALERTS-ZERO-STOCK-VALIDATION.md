# Zero stock
Available = quantity − reserved, counting only active, non-quarantined, cold-chain-safe, unexpired batches. Zero stock = exactly 0, per product **and branch**. Low stock is never listed as zero.
Tested on both databases: reserved-only and expired-only stock count as zero; low stock excluded; other branch unaffected; restock closes the alert; running out again raises a new one; low stock that runs out becomes a zero-stock alert.
"Last stock date" is the latest stock-ledger movement, or "Not recorded".
Note: the list is per branch, but alert records are per product across branches (existing design). A product empty in one branch and stocked in another is listed but raises no popup.
