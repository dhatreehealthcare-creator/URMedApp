# Test Results
Local PostgreSQL (vendor 22, 3 suppliers) via a temporary read-only route (deleted):
- Count 3; search by business name 1, contact 2, phone 2, email 2, no match 0; status Inactive 0.
- Required-field and email messages; Add sends normalised phone; View shows all fields; Edit is prefilled and sends GSTIN/licence unchanged.
- 375 px: no horizontal overflow.
**Saving was mocked**: persistence, duplicate 409 and server validation were not exercised live.
Automated: new tests 4/4; full suite 467/478 with the 10 known failures and 1 skip; tsc and eslint clean.
Not tested: vendor login, permission denial, pagination beyond one page, live D1.
