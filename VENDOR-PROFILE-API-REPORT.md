# API
No new endpoint. `GET /api/vendor/setup` now includes `documentSizeBytes` for licences. `POST {action:"profile"}` now refuses blank coordinates.
Access: profile, bank and licence data are owner-only; the vendor comes from the sign-in, never from the request.
