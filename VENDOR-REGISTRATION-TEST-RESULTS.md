# Screen 13 test results

- Unit tests: 531 total, 530 passed, 0 failed, 1 skipped (includes 8 new in `tests/vendor-auth-screens.test.mjs`).
- PostgreSQL: 35/35 (onboarding, auth, documents, account).
- TypeScript: clean. ESLint: 0 errors. Production build: validated.
- Browser, simulated provider: empty-form errors; sign-up to submitted screen; unverified login sends a link and shows pending; invalid verification link; reset page without a session; licence drag-and-drop accepts a PDF and rejects an .exe.
- Not run: real SMS, real verification email, real password reset.
