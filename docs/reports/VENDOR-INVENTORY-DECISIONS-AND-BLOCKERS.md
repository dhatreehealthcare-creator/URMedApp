# Inventory Decisions and Blockers
- D1 Stock Entry stays the existing new-batch service; PO receiving is Screen 06.
- D2 KPIs count batch rows; stock value uses MRP-else-sale price (existing rule). Confirm if a purchase-cost valuation is wanted instead.
- D3 No edit action: no existing in-place batch edit; corrections use audited adjustments.
- D4 New list endpoint instead of extending the shared storefront inventory endpoint.
- B1 Real vendor login and live POST test pending (fixture password).
- B2 Manufacturer facet incomplete for products without `manufacturer_id`.
- B3 Staging D1 branch of the list queries untested on a live D1.
- B4 Customer availability / POS / online-order integration after stock entry not re-verified.
