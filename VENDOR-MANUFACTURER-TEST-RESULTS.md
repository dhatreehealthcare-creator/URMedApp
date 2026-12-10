# Test Results
Local PostgreSQL (1 manufacturer) via a temporary read-only route (deleted): list, partial search, no-match, view, empty-name message, add and rename request bodies; 375 px no horizontal overflow. **Saving, withdrawing and the approval list used mocks.**
Automated: new tests 4/4 (SQLite listing, aliases, active only, wildcard, server body checks); full suite 471/482 with the 10 known failures and 1 skip; tsc and eslint clean.
Not tested: real submission and approval, pagination beyond one page, vendor login, permission denial, live D1.
