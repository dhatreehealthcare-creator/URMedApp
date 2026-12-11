# Registration status: API

`GET /api/vendor/registration/status`, owner only, vendor taken from the session, `Cache-Control: private, no-store`.

Added: suspension flag; per licence and pharmacist the document id, name, size, submission date and review remark; the active bank account (bank name, last 4 digits, IFSC, status, date, remark).

Changed: the pharmacist's full council registration number is no longer returned, only its last 4 characters. The only consumer was this screen.

No other API changed.
