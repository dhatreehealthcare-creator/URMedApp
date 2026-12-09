# Customer module: database integrity report

Audit date: 2026-12-10. **No migration was created or run.** Local PostgreSQL validation was **not possible** (no PostgreSQL service on this machine; `ECONNREFUSED 127.0.0.1:55432`) and the staging D1 database was unreadable (free-tier daily read cap exceeded). This report is therefore based on schema/code inspection plus the live checks recorded earlier in the project, not on a fresh database run.

## Tables and relationships relied on by the customer screens
| Capability | Tables / source | Notes |
|---|---|---|
| Customer identity | `account_profiles` (role, name, phone), Supabase Auth | profile is authority for name/phone shown at checkout |
| Catalogue | `products`, `dosage_forms`, `manufacturers` (+aliases/state), `categories` (flat id/name/status), `product_clinical_info`, ingredient tables | composition, strength, dosage form, release type, Rx flag, category name |
| Alternatives | existing governed resolver in `lib/customer-catalog.ts` (ingredient signature + strength + form + route + release type + link governance) | no new equivalence logic added |
| Inventory/pricing | `pharmacy_inventory` (batches, sale/MRP, reserved qty, expiry), `vendors`, `vendor_branches`, `vendor_branch_pincodes`, `vendor_public_locations` | FEFO reservation at order time |
| Cart | **none** (browser localStorage `medby_customer_cart_v1`) | server validates items/prices at order placement |
| Addresses | `customer_addresses` (profile_id, label, address, latitude, longitude, is_default) | owner-scoped; no delete endpoint; no PIN/name/phone columns |
| Prescriptions | `prescriptions` (customer, vendor, branch, document, patient/prescriber fields, status, rejection reason, replacement history), `prescription_reviews`, `prescription_items`, `stored_documents` (owner, purpose, status, content_validated) | one document per prescription |
| Orders | `orders` (status, delivery_status, payment_status, prescription_status, totals, delivery_fee, idempotency key, prescription_id, invoice_id), `order_items` (snapshot of name, batch, unit price, GST split, line total), `delivery_events` (history), `delivery_assignments` | four status fields kept separate |
| Payments | `orders.razorpay_*`, `payment_events` (event de-duplication), refunds table | webhook idempotent on provider event id |
| Invoices | `tax_invoices` via `orders.invoice_id` | download route is owner-scoped |
| Audit | `audit_events` via `appendAuditEvent` | `order.placed`, `document.uploaded/downloaded`, prescription events |

## Integrity observations
| ID | Observation | Severity |
|---|---|---|
| DB-1 | **Consent is stored only inside the `order.placed` audit event JSON.** There is no consent table or policy-version reference, and no policy documents exist. Adequate as an interim record; a proper structure needs policy versions (proposal below). | Medium |
| DB-2 | **Order item snapshots hold no image URL or composition**, so the confirmation screen cannot show product images/strength from history. | Medium |
| DB-3 | **Cart has no server-side representation.** Cart contents are not shared across devices and cannot be audited server-side before ordering; integrity relies on the order API re-pricing everything. | Medium (architecture) |
| DB-4 | **One document per prescription.** Multi-page prescriptions must be a single PDF; replaced copies are not retrievable. | Medium (product) |
| DB-5 | `stored_documents` has no delete path for abandoned uploads, and uploads count against a 100-document per-profile quota; the UI avoids creating orphans by uploading only at submit. | Low |
| DB-6 | Prescription records do not store file size or page count. | Low |
| DB-7 | No `customer_addresses` delete or PIN column; PIN-based rules use branch PIN mappings, not the customer's address PIN. | Low |
| DB-8 | Search relevance and facet queries are heavy for D1's per-row-read billing (see API report A-1); not a correctness issue. | High (operational) |
| DB-9 | Order, payment, prescription and delivery statuses are separate columns; the UI never merges them and never writes them. | Pass |
| DB-10 | Order totals/price snapshots live on `orders`/`order_items`; the confirmation screen reads the stored values, not live catalogue prices. | Pass |

## Proposed migrations (NOT implemented; need approval)
1. **Consent record:** `policy_documents(id, kind, version, url, published_at)` and `order_consents(order_id, profile_id, policy_ids, accepted_at)`; prerequisite: policy documents/URLs from the owner.
2. **Order item snapshot columns:** nullable `image_url`, `composition`, `manufacturer` on `order_items`, backfilled from `products` for existing rows (nullable keeps old rows valid).
3. **Prescription attachments:** `prescription_attachments(prescription_id, document_id, page_order)` if multi-file prescriptions are wanted (changes pharmacist review).
4. **Optional server cart:** `customer_carts`/`customer_cart_lines` only if cross-device carts are required.
Each must preserve existing orders, payments, prescriptions and invoices, be backward compatible, and be tested on local PostgreSQL before any remote migration. `gl_enabled` stays 0 and no accounting table is touched.
