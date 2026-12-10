# Vendor registration: APIs

No API was added or modified.

| API | Use |
|---|---|
| Supabase Auth | sign-up, verification email, session, login, phone OTP, password recovery |
| `GET/POST /api/auth/profile` | creates the vendor profile from the verified provider session; verification flags come from the provider, never the browser |
| `POST /api/documents` | private licence upload, vendor owner only |
| `POST /api/vendor/setup` | draft and final registration; rejects unverified email or phone, duplicate phone, invalid location, a document not belonging to the pharmacy |
| `GET /api/vendor/registration/status` | status tracker |
