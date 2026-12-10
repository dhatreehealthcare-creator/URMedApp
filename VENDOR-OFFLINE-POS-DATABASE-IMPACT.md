# Screen 09 – Database impact
No schema change, no migration. The only query change is a read of eligible batches.
A completed sale writes (existing behaviour): offline_sales, offline_sale_items, offline_sale_events, pharmacy_inventory, stock_ledger, tax_invoices, ledger_entries, audit_events, and statutory_register_entries for prescription medicines.
`gl_enabled=0` kept; the test confirms no journal entries.
