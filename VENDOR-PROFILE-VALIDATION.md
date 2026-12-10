# Profile validation
Checked on screen and again by the server: required fields, 10-digit phone and landline, GSTIN format, coordinate ranges, delivery radius.
PostgreSQL test: invalid values and an unverified phone change nothing; a browser-sent `verified` flag, email or vendor id is ignored.
Cancel asks for confirmation and restores the saved values. Home delivery Yes/No persists.
