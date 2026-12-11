# Purchase Order Integration
New Purchase Order loads suppliers from the same table (`/api/vendor/masters`) and saves supplier_id. The server refuses an inactive supplier for new purchases. History keeps its references.
Gap: that selector is a plain dropdown showing business name and GSTIN; it is not searchable and does not show the contact name. Not changed (Screen 06 is outside this scope). Verified by code review, not by creating a purchase.
