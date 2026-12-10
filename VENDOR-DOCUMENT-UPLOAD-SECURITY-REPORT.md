# Licence upload security

- Existing `POST /api/documents`: signed-in vendor owner only, JPG/JPEG/PNG/PDF/DOC/DOCX, 8 MB limit, MIME and file-signature checks, private storage.
- Added in the browser: drag-and-drop, file name and size, early type and size rejection. The server checks remain authoritative.
- **No malware scanner is configured** (existing item SA-001). The `content_validated` status means the file type was checked, not that the file is safe.
- No upload percentage is shown; the button shows "Uploading and submitting…".
