# Test Results
- New tests 4/4: SQL run on SQLite (vendor scoping, search, wildcard escaping, status and date filters, legacy status).
- Existing purchase tests 22/22. Full suite 463/474 with the 10 known failures and 1 skip. tsc and eslint clean.
- Local PostgreSQL (vendor 22, 6 purchases) via a temporary route (deleted): counts 6 / 1 / 1 / 3, each tab, search by supplier (3) and invoice (1), date range, reset. New Purchase Order page opens with branch selector and existing upload tools (supplier and branch data mocked).
- Layout: 1280 px table fits; 375 px no horizontal overflow.
Not tested: opening a purchase's detail view, creating a draft, approving, receiving, uploading, camera, OCR, duplicate detection, concurrency, vendor login, live D1.
