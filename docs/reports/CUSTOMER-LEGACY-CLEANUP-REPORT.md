# Customer legacy cleanup

No database table, row, migration or API route was removed. Rollback: revert the cleanup commit.

## Duplicates removed

| Removed | Replaced by | Notes |
|---|---|---|
| `app/live-marketplace.tsx` (old search, cart and checkout inside the account page) | `/search`, `/cart`, `/checkout`, `/payment`, `/review` | "Reorder" now puts the item in the same cart |
| `app/prescription-center.tsx` (old prescription panel) | `/prescription-upload`, `/prescription-status` | its desktop webcam button is gone; phones still open the camera |
| `app/customer-cart.module.css` | | used only by the old shop |

Old bookmarks still work: `/customer?section=orders` opens the cart, `?section=prescriptions` opens prescription status.

## Retained duplicates

| Item | Why |
|---|---|
| Two sign-in screens: the tab on `/customer` and `/customer/login` | the first also registers and offers phone-OTP login; the second is where recovery emails return. Decision C1. |

## Outside the original document, retained

Refill reminders, consent settings, notification preferences, medicine alternatives, invoices and receipts, online payment refunds, delivery-agent pages. Recommendation: keep.
