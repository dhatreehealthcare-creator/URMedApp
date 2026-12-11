# Product Master Test Results
Local PostgreSQL (vendor 22) through a temporary read-only route (deleted):
- 11 products; search 1 match; category filter 2; manufacturer filter 1; status Pending 0; reset 11. 5 categories, 1 dosage unit (mg, 11 products).
- Add Product: required-field messages, manufacturer search, request body correct (**POST mocked**, nothing was saved). The server parser accepts that exact body (unit test).
- View drawer with latest-batch data; alternates candidate call (empty result).
- 375 px: no horizontal overflow; form fills the screen.
Automated: new tests 3/3; product-master tests pass; tsc and eslint clean; full suite 459/470 with the 10 known failures and 1 skip. One old contract assertion was updated to expect the new vendor screen.
Not tested: real create/edit/withdraw, alternate propose/withdraw, vendor login, D1, pagination beyond one page, 360/390/430/768/1024/1280/1440 widths.
