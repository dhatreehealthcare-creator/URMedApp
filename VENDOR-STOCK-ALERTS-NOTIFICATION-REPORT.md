# Notifications, settings and popups
- Settings apply to the whole pharmacy (stored on the owner's profile). Owner or inventory manager can change them.
- Off = no new alerts of that kind and no popup. Existing records are kept.
- Popup shows unacknowledged, unsnoozed alerts whose condition is still true. Near expiry first, then zero stock.
- Review: opens the matching tab. Dismiss: records "acknowledged" through the existing lifecycle. Close: hides until the page is reloaded; the record is unchanged.
- Snooze and resolve remain available in the notification inbox.
- Stock alerts now close automatically when stock returns (or when low stock reaches zero), so the next occurrence alerts again. Expiry alerts are not closed automatically.
- "Check for new alerts" runs the existing generator for the signed-in pharmacy only.
