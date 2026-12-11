# Vendor Screen 04 – Inventory Overview & Stock Entry: Implementation Report (2026-12-10)

## Existing findings (audit)
- Table `pharmacy_inventory` = one row per **branch batch** (vendor_id, branch_id, product_id, batch_number, expiry_date, manufacturing_date, dosage, purchase_price_paise, sale_price_paise, mrp_paise, quantity, reserved_quantity, damaged/expired_quantity, reorder_level, quarantine_status, active). Unique per vendor+branch+product+batch.
- Existing APIs: `GET /api/inventory?scope=mine` (shared with the storefront, capped at 200 rows, no totals), `GET /api/vendor/inventory/summary`, `POST /api/inventory` (stock entry), `GET /api/inventory/ledger` (stock movements), `GET /api/vendor/products` (product search).
- `POST /api/inventory` is a **new-batch / opening-stock** service: validates batch, future expiry, mfg date, GST 0/5/12/18/28, price, quantity; refuses an existing batch (409: "use purchase receiving or an audited adjustment"); writes the stock ledger; refuses additions after GL cutover (must use a PO GRN). Stock Entry in the mockup is therefore the existing independent batch-creation workflow, **distinct from Purchase Order receiving** (Screen 06); the two are not merged.

## Built
- `lib/vendor-inventory-list.ts`: query parsing, shared SQL builder for PostgreSQL and D1, classification expressions, count SQL, integer-paise Stock Entry totals.
- `app/api/vendor/inventory/list/route.ts` (new, read-only, `inventory.read`): server-side tabs, search, batch / manufacturer / category filters, pagination, KPI counts (vendor-wide) and tab counts (follow filters), facet lists, CSV export (formula-safe, max 5,000 rows). Vendor id from session; staff branch restriction via `resolveVendorBranchContext`.
- `app/vendor-inventory-screen.tsx` (new): header with Stock Entry and Export, four clickable KPI cards, four tabs with counts, filters with Reset, 11-column table, mobile cards, pagination, **Stock Entry drawer** (right-side; full-width on mobile) and a read-only **batch details drawer** with stock-movement history.
- `app/vendor-portal-shell.tsx`: **Inventory secondary navigation** (Product Master / Stock Entry / Purchase Orders / Suppliers / Manufacturers) shown on desktop/tablet; on mobile these remain in the More sheet.
- `app/requirements-portal.tsx`: `inventory` section renders the new screen. Old `VendorInventory` code is untouched but no longer rendered.

## Stock classification (existing arithmetic)
available = max(0, quantity − reserved_quantity). **Zero**: available = 0. **Low**: 0 < available ≤ reorder_level. **In stock**: available > reorder_level. **Current Stock** tab: available > 0. **Near expiry**: quantity > 0 and expiry between today and today + 3 months (IST date, same as the existing API). Expired batches with stock stay in Current Stock and carry an "Expired" tag (no automatic disposal). KPIs count **batch rows** (not units and not distinct products). Percentages = share of all active batch rows.
Stock value = physical quantity × (MRP, else sale price) — the existing summary rule; purchase cost is shown separately and never overwritten.

## Stock Entry
Fields: product (searchable, registered products only, link to Product Master when missing), batch, expiry, mfg date, dosage, purchase price, sale price, quantity, GST (defaults from the product), reorder level. Amount / GST / Total are previewed with integer-paise maths (₹5,760.00 + ₹691.20 = ₹6,451.20 for the mockup's example). Save calls the existing service; success is shown only after the backend confirms; duplicate batch and GL-cutover refusals are shown as returned. An in-flight guard blocks double submits.

## Not done / gaps
- Edit and More actions are not provided: the existing application has no in-place edit of a batch (corrections go through audited adjustments / purchase receiving).
- Manufacturer filter lists only products linked to a manufacturer record (`manufacturer_id`); demo products carry the name as text and are not filterable by it.
- Stock Entry does not take an invoice, supplier or PO (that is Screen 06).
