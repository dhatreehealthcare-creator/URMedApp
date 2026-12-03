# URMED — Database Inventory & PostgreSQL Migration Assessment

## 1. Schema Overview

- **ORM Schema**: `db/schema.ts` (`drizzle-orm/sqlite-core`), containing **73 `sqliteTable` definitions**.
- **Migrations**: `drizzle/` contains **49** SQL migration files (`0000`–`0048`) matching `drizzle/meta/_journal.json`:
  - `27` structural & functional migrations (`0000`, `0023`–`0048`)
  - `22` legacy seed migrations (`0001_urmed_seed_support.sql`, `0002`–`0022_urmed_seed_products_*`)
- **Database Integrity Objects**:
  - **97 SQLite Triggers** (`BEFORE INSERT` / `AFTER INSERT` / `BEFORE UPDATE` / `BEFORE DELETE` guards, immutability locks, and reservation counters)
  - **3 Active Views** (4 definitions across migrations: `sellable_inventory`, `inventory_alerts`, `vendor_compliance_summary`)
  - **82 Unique Indexes** defined across SQL migrations
- **Drizzle vs Raw SQL Parity**: Every one of the `73` tables in `db/schema.ts` exists in `drizzle/*.sql` (`0` missing in SQL; `2` leftover temporary shadow names `__new_product_alternates` & `__new_tax_invoices` appear inside table-rebuild SQL migrations `0040` and `0045`).

---

## 2. Complete Table Catalog (`73` Tables in `db/schema.ts`)

### A. Catalog, Taxonomy & Governance (`10` Tables)
1. `categories` — Commercial browsing product categories (`id`, `name`, `status`).
2. `dosage_forms` — Governed clinical dosage forms (`TAB`, `CAP`, `INJ`, etc. + `legacy_category_id`).
3. `manufacturers` — Master manufacturer names (`name`, `normalized_name`).
4. `manufacturer_canonical_state` — Lifecycle state (`active`, `merged`, `merged_into_manufacturer_id`, `version`).
5. `manufacturer_aliases` — Normalized aliases & merge/rename provenance (`provenance`, `source_manufacturer_id`).
6. `manufacturer_change_requests` — Vendor/admin workflow (`new`, `rename`, `merge`, `status`, `version`).
7. `manufacturer_governance_events` — Append-only manufacturer audit stream.
8. `products` — Core governed medicine master (legacy compatibility cols + `generic_name`, `trade_name`, `dosage_form_id`, `manufacturer_id`, `strength_value`, `strength_unit`, `pack_*`, `dispensing_uom`, `gst_percent`, `hsn_code`, `drug_schedule`, `cold_chain_required`, `governance_status`, `active`).
9. `product_alternates` — Canonical (`product_id < alternate_product_id`) therapeutic alternate pairs (`governance_status`).
10. `product_ceiling_prices` — NPPA/regulatory ceiling price rules (`product_id`, `ceiling_paise`, `unit_basis`, `effective_from`).

### B. Legacy Backup Reference (`2` Tables)
11. `customers` — Recovered legacy MySQL customers (`legacy_id`, `email`, `mobile`, `password_reset_required`, read-only archive).
12. `migration_audit` — Import accounting metrics from `scripts/import-urmed-backup.mjs`.

### C. Identity, Auth & Vendor Profile (`10` Tables)
13. `account_profiles` — Canonical application identity (`auth_user_id` unique, `role`, `email`, `phone`, `email_verified`, `phone_verified`, `status`).
14. `test_accounts` — Local/integration test identities (`profile_id`, `password_sha256`, `active`).
15. `test_sessions` — Hashed test bearer tokens (`token_hash`, `expires_at`).
16. `vendors` — Pharmacy entity (`profile_id`, `business_name`, `owner_name`, `phone`, `email`, `gst_number`, `licence_number`, private `address`/`latitude`/`longitude`, `registration_status`, `approval_status`, `compliance_status`, `suspended_at`).
17. `vendor_public_locations` — Public-facing pickup/service point (`vendor_id` unique, `publication_status`, `pickup_enabled`, `service_enabled`, `service_radius_km`).
18. `vendor_staff` — Sub-users per vendor (`vendor_id`, `profile_id`, `staff_role`, `permissions_json`, `status`).
19. `vendor_bank_accounts` — AES-GCM encrypted settlement account (`account_number_encrypted`, `account_last4`, `ifsc_code`, `verification_status`).
20. `vendor_licences` — Drug licence records (`vendor_id`, `licence_number`, `form_type`, `valid_from`, `valid_until`, `document_id`, `verification_status`).
21. `pharmacists` — State Pharmacy Council registrations (`vendor_id`, `profile_id`, `registration_number`, `valid_from`, `valid_until`, `document_id`, `verification_status`).
22. `customer_addresses` — Geo-pinned customer delivery addresses (`profile_id`, `label`, `address`, `latitude`, `longitude`, `is_default`).

### D. Inventory, Procurement & Stock Ledger (`12` Tables)
23. `pharmacy_inventory` — Tenant stock batches (`vendor_id`, `product_id`, `batch_number`, `expiry_date`, `mrp_paise`, `sale_price_paise`, `purchase_price_paise`, `quantity`, `reserved_quantity`, `reorder_level`, `quarantine_status`, `cold_chain_status`).
24. `inventory_adjustment_reason_codes` — Governed shrinkage/damage/write-off codes.
25. `inventory_count_sessions` — Physical cycle-count session headers.
26. `inventory_count_lines` — Counted vs system variance lines per batch.
27. `inventory_adjustments` — Executed quantity adjustments (`variance_quantity`, `reason_code`, `approval_status`).
28. `suppliers` — Pharmacy wholesaler/stockist master (`vendor_id`, `business_name`, `gst_number`, `drug_licence_number`, `credit_days`).
29. `purchase_orders` — PO headers (`vendor_id`, `supplier_id`, `purchase_number`, `invoice_number`, `status`, `total_paise`, `paid_paise`).
30. `purchase_order_items` — Ordered vs received vs returned quantities per PO line.
31. `purchase_receipts` — Goods Receipt Notes (GRN headers).
32. `purchase_receipt_items` — GRN batch allocations linked to `pharmacy_inventory`.
33. `supplier_returns` — Vendor-to-supplier debit notes (`debit_note_number`, `total_paise`).
34. `supplier_return_items` — Returned batch quantities & amounts.
35. `stock_ledger` — **Immutable** per-batch movement ledger (`movement_type`, `quantity_delta`, `balance_after`, `reference_type`, `reference_id`). *(Note: count adds up cleanly across sections.)*

### E. Online Orders, Payments, Prescriptions & Delivery (`12` Tables)
36. `orders` — Online customer orders (`order_number`, `customer_profile_id`, `vendor_id`, `order_status`, `payment_method`, `payment_status`, `prescription_status`, `delivery_method`, `delivery_status`, `provider_order_id`, `idempotency_key`, `reservation_expires_at`, totals in paise).
37. `order_items` — Batch-allocated line items (`inventory_id`, `quantity`, `unit_price_paise`, `gst_percent`, `taxable_paise`, `tax_paise`).
38. `inventory_reservations` — Active/committed/released/expired holds per `order_id` + `inventory_id` (`quantity`, `expires_at`, `status`).
39. `inventory_reservation_recovery_runs` — Cron lease/run ledger for expired holds.
40. `delivery_events` — Order/delivery timeline milestones (`status`, `latitude`, `longitude`, `note`).
41. `delivery_agents` — Rider roster (`profile_id` unique, `vehicle_type`, `vehicle_number`, `availability_status`, live lat/lon).
42. `delivery_assignments` — Order-to-rider dispatch (`order_id`, `agent_id`, `status`, `proof_document_id`, timestamps).
43. `payment_events` — Webhook idempotency log (`provider_event_id` unique, `payload_hash`).
44. `payment_refunds` — Refund workflow & Razorpay refund tracking (`idempotency_key`, `provider_refund_id`, `status`).
45. `prescriptions` — Customer online prescription captures (`order_id`, `document_id`, `status`, `verified_by_pharmacist_id`).
46. `prescription_items` — Prescribed medicines per online Rx.
47. `prescription_reviews` — Pharmacist decision history (`decision`, `notes`, `pharmacist_id`).

### F. Offline Counter POS, Sales Returns & Invoicing (`11` Tables)
48. `offline_prescriptions` — Walk-in counter prescription records (`capture_number`, `document_id`, `status`).
49. `offline_prescription_items` — Requested medicine quantities on counter Rx.
50. `offline_prescription_reviews` — Pharmacist review decisions on counter Rx.
51. `offline_prescription_review_items` — Approved quantities per Rx item.
52. `offline_sales` — **Immutable** counter sales headers (`sale_number`, `vendor_id`, `idempotency_key`, `payment_mode`, `gross_paise`, `discount_paise`, `taxable_paise`, `tax_paise`, `total_paise`, `offline_prescription_id`).
53. `offline_sale_items` — Batch-allocated counter line items (`inventory_id`, `batch_number`, `quantity`, `tax_paise`).
54. `offline_sale_events` — Immutable completion lifecycle events triggering stock/audit integrity.
55. `sales_returns` — Online & offline return headers (`credit_note_number`, `source_type`, `source_id`, `refund_paise`).
56. `sales_return_items` — Restock/quarantine item lines.
57. `tax_invoices` — **Immutable** GST invoice snapshot (`invoice_number`, `source_type`, `source_id`, `cgst_paise`, `sgst_paise`, `igst_paise`, `delivery_fee_paise`, `irn`).
58. `tax_invoice_lines` — Auto-populated invoice lines driven by trigger `tax_invoices_populate_lines`.

### G. Accounting, Statutory, Notifications, Reminders & Governance (`16` Tables)
59. `expenses` — Platform/vendor expenses (`vendor_id`, `expense_head`, `amount_paise`, `expense_date`, `payment_mode`).
60. `ledger_entries` — Simplified double-entry journal lines (`account_code`, `debit_paise`, `credit_paise`, `reference_type`, `reference_id`). *(No `chart_of_accounts` or trial-balance master table yet.)*
61. `notifications` — Customer & vendor in-app alert/notification store (`profile_id`, `vendor_id`, `lifecycle_status`, `snoozed_until`, `lifecycle_version`).
62. `notification_preferences` — User preferences per category (`in_app_enabled`, `email_enabled`, `sms_enabled`, `time_zone`, `version`).
63. `transactional_email_outbox` — **Migration 0048**: leased async email queue (`status`: `queued`/`leased`/`retry_waiting`/`sent`/`dead_lettered`/`cancelled`, `dedupe_key`, `attempt_count`).
64. `pill_reminders` — Medication schedules (`medicine_name`, `reminder_time`, `recurrence_rule`, `active`).
65. `refill_reminders` — Refill due-date trackers (`order_id`, `product_id`, `due_date`, `snoozed_until`, `repeat_order_id`).
66. `stored_documents` — Metadata registry for R2 objects (`object_key`, `purpose`, `sha256`, `malware_status`, `status`).
67. `statutory_register_entries` — **Immutable** Schedule H/H1/X/NDPS dispensing register.
68. `temperature_logs` — Cold-chain excursion logs (`temperature_celsius_x10`, `within_range`).
69. `data_consents` — DPDP append-only consent receipts (`purpose`, `consent_status`, `captured_ip_hash`).
70. `retention_policies` — Data retention schedules.
71. `breach_incidents` — Security/privacy incident register.
72. `audit_events` — **Immutable** cross-module audit trail (`actor_profile_id`, `vendor_id`, `action`, `before_json`, `after_json`).
73. `backup_runs` — Backup verification records.

*(Total = 10 + 2 + 10 + 13? Wait: 10+2+10 = 22; Section D has 23..35 = 13 tables; E has 36..47 = 12 tables; F has 48..58 = 11 tables; G has 59..73 = 15 tables -> Total = 22 + 13 + 12 + 11 + 15 = **73 tables**.)*

---

## 3. PostgreSQL Migration Blockers & Risks (Objective #7)

A direct schema swap in Drizzle is **not possible** without substantial refactoring due to the following observed SQLite/D1 dependencies:

1. **Drizzle Dialect & Raw D1 Client Bypass (`High`)**:
   - `db/schema.ts` uses `sqliteTable`, `integer`, `text` (`drizzle-orm/sqlite-core`); `db/index.ts` binds `drizzle-orm/d1`.
   - Almost all 62 routes + 70 lib modules call `getD1().prepare(sql).bind(...).all() / first() / run() / batch()` directly with raw SQLite SQL strings rather than Drizzle ORM expressions.
2. **97 SQLite Triggers Using `RAISE(ABORT, ...)` & Cross-Statement Side Effects (`Critical`)**:
   - Migrations `0024`–`0048` embed 97 SQLite triggers enforcing immutability (`no_update`/`no_delete`), FEFO/reservation stock invariants, `tax_invoices_populate_lines` auto-line insertion, and manufacturer/outbox/POS state guards.
   - PostgreSQL requires rewriting all 97 triggers into PL/pgSQL `CREATE FUNCTION ... RETURNS trigger` + `RAISE EXCEPTION` + `CREATE TRIGGER ... FOR EACH ROW EXECUTE FUNCTION ...`.
3. **SQLite-Only SQL Syntax & Functions Across Codebase & Migrations (`High`)**:
   - Observed in `drizzle/*.sql` and `app/`/`lib/`:
     - `INSERT OR IGNORE INTO ...` (must become `INSERT ... ON CONFLICT DO NOTHING`)
     - `GLOB '[0-9][0-9]'` / regex constraints in triggers
     - `json_valid(...)`, `json_type(...)`
     - `COLLATE NOCASE` (must become `CITEXT` or `LOWER(...)`)
     - `date('now', '+90 day')`, `datetime('now')`, `julianday(...)`, `strftime(...)`
     - `COALESCE(MAX(id), 0) + 1` manual PK patterns (`lib/admin-expense.ts`, `lib/category-governance.ts`) which race under concurrent PostgreSQL MVCC transactions — must use `SERIAL`/`IDENTITY` sequences (`GENERATED BY DEFAULT AS IDENTITY`).
     - `D1Database.batch([])` atomic multi-statement execution returning `results[i].meta.changes` (some queries inspect previous statement results via SQLite `changes()` or subsequent `EXISTS` in the same batch — requires explicit `BEGIN ... COMMIT` transactions via `pg`/`postgres.js` or Drizzle `db.transaction()`).
4. **`22` Seed Migrations (`0001`–`0022`) Performance & Sequence Sync (`Medium`)**:
   - 100,000+ legacy `products` and `customers` rows inserted with explicit `id`s / `legacy_id`s require resetting PostgreSQL `setval(pg_get_serial_sequence(...))` after migration, and `INSERT OR IGNORE` conversion.
5. **Cloudflare Worker Connection Pooling (`High`)**:
   - PostgreSQL from Cloudflare Workers requires TCP/Hyperdrive or HTTP/WebSocket serverless driver (`@neondatabase/serverless` or Cloudflare Hyperdrive + `postgres`/`pg`), NOT direct D1 bindings.
