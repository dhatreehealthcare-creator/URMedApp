# Expiry rules
- Near expiry: today ≤ expiry date ≤ the same day three calendar months later (month end when that day does not exist: 30 Nov → 28/29 Feb).
- Expired: expiry date before today. Shown separately; sellable quantity 0; nothing is deleted or adjusted.
- Today is the Indian date.
- Code: `lib/expiry-window.ts`, used by the generator, the screen, the popup and the dashboard.

## 90 days vs three months
The old generator used today + 90 days. Three calendar months is 89–92 days depending on the months, so a batch could be reminded up to a few days differently. The requirement (urmed.docx) says three months, which is now used.

## Still on 90 days
The "Returns & stock tools" operations list and a filter label in the branch stock ledger. They are outside this screen.
