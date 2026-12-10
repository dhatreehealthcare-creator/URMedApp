# Product Master API Report
Reused: `GET/POST/PATCH /api/vendor/products` (permission `product.submit`), `GET/POST/PATCH /api/vendor/product-alternates`.
Additive: GET query params `dosageFormId`, `manufacturerId`, `units=1`; response fields `vendorStock` (vendor-scoped, at most 50 listed ids) and `strengthUnits`. No new routes. Vendor id always from the session.
