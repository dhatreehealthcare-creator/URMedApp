# Purchase APIs
New: `GET /api/vendor/purchases/list` (`status`, `q` = PO no / invoice no / supplier, `from`, `to`, `page`, `pageSize`), permission `purchase.write`, vendor from session, staff branch restriction, returns rows, per-status counts, pagination.
Unchanged: `/api/purchases`, `/api/purchases/{id}`, `/api/purchases/ocr`, `/api/documents`, `/api/vendor/masters`, `/api/vendor/branches`.
