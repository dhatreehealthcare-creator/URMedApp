# Screen 09 – Prescription control
Screen: Rx medicines are marked, and Complete Sale stays disabled until an approved prescription is chosen.
Server (tested on PostgreSQL): no prescription, pending, rejected, approved for a smaller quantity, and re-used prescription are all refused (409); an approved one succeeds and the reviewing pharmacist is recorded.
Staging has no file storage (R2), so uploading a new prescription there is expected to fail.
