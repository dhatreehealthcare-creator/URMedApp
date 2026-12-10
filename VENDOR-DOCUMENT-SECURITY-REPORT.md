# Vendor Document Security – Screen 03

- Documents are fetched only through `GET /api/documents/{id}` with the user's bearer token (`authenticatedFetch`); the response is turned into a temporary blob URL in the browser and revoked on unmount. No public storage URL is used or exposed.
- The endpoint (unchanged) requires a local profile, checks `canDownloadStoredDocument` (customer ownership / vendor / branch / linked prescription access), returns 404 for inactive or unauthorized documents, sets `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` and a restrictive CSP, and writes a `document.downloaded` audit event.
- The new screen adds no logging of prescription content. Notes are shown only inside the vendor review context.
- Not verified in this pass: live cross-customer / cross-vendor / cross-branch denial tests (the endpoint is unchanged and was not re-tested), replaced/deleted document handling beyond the 404 message.
