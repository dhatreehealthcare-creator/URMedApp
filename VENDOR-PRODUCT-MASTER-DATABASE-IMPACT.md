# Product Master Database Impact
No schema change, no migration. Reads `products`, `dosage_forms`, `manufacturers`, `pharmacy_inventory`, `product_alternates`. Writes only through the existing governed services.
Gap needing approval if wanted: product-level purchase price, sale price or batch number columns do not exist; they were not added.
