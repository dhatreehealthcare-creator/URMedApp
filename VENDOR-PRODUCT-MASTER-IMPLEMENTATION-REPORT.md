# Vendor Screen 05 – Product Master: Implementation Report (2026-12-10)

## Existing findings
- The catalogue is **global and governed**. A vendor sees approved products plus their own submissions. `POST /api/vendor/products` creates a **pending, inactive** submission that an administrator approves. Vendors can edit or withdraw only their own pending/rejected submissions; approved products are read-only to vendors.
- Products have **no purchase price, sale price or batch number**. Those are per stock batch (`pharmacy_inventory`).
- "Product Category" = governed `dosage_forms`. Dosage = `strength_value` + `strength_unit` (no unit master). Pack type, pack size, pack-size unit and dispensing unit are **required** by the backend.
- Alternates are governed pair proposals (`product_alternates`), allowed only for approved, compatible products.

## Built
- `app/vendor-product-master-screen.tsx` (new): heading + Add Product; tabs Products / Categories / Dosage Units; search, Category, Manufacturer, Status, Reset; table and mobile cards; server pagination; Add/Edit drawer; View drawer (details, own stock, withdraw, alternates selector).
- `lib/vendor-product-stock.ts` (new): latest-batch prices and stock for the listed products; distinct strength units.
- `lib/product-master.ts`: optional `dosageFormId` and `manufacturerId` filters (PostgreSQL and D1).
- `app/api/vendor/products/route.ts`: GET additionally returns `vendorStock`, and `strengthUnits` when `units=1`.
- `app/requirements-portal.tsx` renders the new screen for vendors. Admin Product Master is unchanged.

## Differences from the mockup
- Purchase Price, Sale Price and Batch No. are not inputs: the drawer explains they are recorded in Stock Entry and links to it. The View drawer shows the latest batch values.
- Extra required fields (pack details) and optional HSN, drug schedule, cold chain.
- Alternates are chosen from an approved product's View drawer, not while adding (a new product is pending).
- Save creates a submission "Pending approval", not an immediately active product.
- MRP column shows the vendor's latest batch MRP, or "—" when the vendor holds no stock.
- No drug-name autocomplete from the reference catalogue (the old form had it).
