# Screen 09 – APIs
No new endpoint.
| API | Use | Change |
|---|---|---|
| GET /api/vendor/branches | selling branch | none |
| GET /api/vendor/pos/catalog | search | adds `batches[]` (inventoryId, batchNumber, expiryDate, availableQuantity, unitPricePaise, gstPercent) |
| GET /api/vendor/pos/customers | registered customer lookup | none |
| GET/POST /api/vendor/pos/sales, GET /sales/[id] | complete sale, receipts | none |
| GET/POST /api/vendor/pos/prescriptions, POST /[id]/review | prescriptions | none |
| GET/POST /api/vendor/pos/receivables | credit collections | none |
| /api/vendor/invoices/[id] | print / download | none |
The browser sends product ids and quantities only; prices, tax, batches and stock are decided by the server.
