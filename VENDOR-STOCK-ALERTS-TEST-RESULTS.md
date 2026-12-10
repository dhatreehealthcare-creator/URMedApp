# Test results (2026-12-10)
| Check | Result |
|---|---|
| Unit suite | 517 tests, 516 pass, 0 fail, 1 skip |
| New SQLite (D1 schema) scenario | 10/10 |
| PostgreSQL: stock alerts / existing alerts | 14/14, 7/7 |
| PostgreSQL regression: sales reports / counter sale | 13/13, 9/9 |
| TypeScript, ESLint, production build | pass |
Browser (sample data): popups, dismiss, review, toggles, check button, batch drawer, product link, expired filter; 360–1280 px without horizontal overflow; no console errors.
Existing unit tests updated: their stripped-down tables gained the new columns/table, and the boundary test now checks three months.
Not run: a separate automated browser suite (none exists for the vendor portal).
