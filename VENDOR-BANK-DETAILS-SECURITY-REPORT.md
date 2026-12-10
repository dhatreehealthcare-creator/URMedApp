# Bank details security
Tested on PostgreSQL with made-up values: stored as AES-GCM ciphertext; responses contain only the last four digits (no number, no ciphertext); audit records and server logs contain no full number; new details are always "pending" even if the request says verified; previous rows kept; staff and other pharmacies cannot read or change them.
The stored number cannot be revealed on this screen.
## Outstanding
There is no encryption key rotation runbook, and key rotation was not tested.
