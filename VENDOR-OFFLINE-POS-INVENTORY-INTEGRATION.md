# Screen 09 – Inventory integration
Uses the same `pharmacy_inventory` as Inventory and Purchase Orders; no second stock balance.
Verified on PostgreSQL: selling 5 where the early batch has 3 takes 3 from it and 2 from the next; expired and other-branch batches are untouched; one stock ledger movement per batch.
Concurrency: two sales of the last units at once → one 201, one 409. Same request twice at once → one sale. Invoice failure → everything rolled back.
Not tested: online order reservation at the same moment as a counter sale (the rules subtract reserved quantity).
