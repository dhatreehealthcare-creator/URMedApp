# Vendor legacy cleanup report

No database table, column, migration, audit record or API route was removed. Rollback: revert the cleanup commit.

## Removed: screens nothing rendered (class 5)

| File (with its stylesheet) | Replaced by |
|---|---|
| `app/vendor-order-queue.tsx` | Orders and Order Details |
| `app/vendor-inventory.tsx` | Inventory |
| `app/vendor-alerts.tsx` | Stock Alerts |
| `app/vendor-notification-inbox.tsx` | Stock Alerts (see B4) |
| `app/offline-pos.tsx` | Sales (counter). `lib/offline-pos.ts` is still used and kept. |

## Removed: obsolete UI and navigation (class 4)

| Item | Now |
|---|---|
| Old Reports analytics page `app/vendor-reports.tsx` (not in the requirements, class 6) | Reports opens Sales Reports. API kept. Decision D4. |
| "Pharmacy Details" menu entry (old onboarding view for approved pharmacies) | Registration Status |
| Old vendor sidebar markup and navigation lists in `requirements-portal.tsx` | current header navigation only |
| "Stock, expiry and sales reporting" table under Counter Tools | Stock Alerts and Sales Reports |

## Consolidated duplicates (class 3)

| Duplicate | Kept |
|---|---|
| Second purchase order form in "Manual entry & accounts" | New Purchase Order. The tab is now "Receiving & accounts" (receipts and ledger). |
| Second supplier form in "Accounts & payments" | Add/Edit Supplier. The tab keeps balances, history and payments. |

## Retained although outside the original document (class 6)

Recommendation: keep. Several affect stock or legal records.

Branches and stock ledger; sales returns and credit notes; supplier returns; cold-chain log; stock reconciliation; statutory register; customer credit; supplier payments and purchase ledger; pharmacist verification; bill OCR upload; Registration Status; manufacturer merge.

## Unused but retained (class 6, recommend removal later)

| Item | Why kept now |
|---|---|
| `GET /api/vendor/orders` | covered by tests; the screens use `/api/vendor/orders/unified` |
| `GET /api/vendor/inventory/summary` | covered by tests |
| `GET /api/vendor/reports/summary` | needed if analytics is restored (D4) |
| `/api/vendor/gl/*` | accounting is switched off (`gl_enabled=0`) |

Not vendor code, left alone: `app/chatgpt-auth.ts`, `lib/dosage-forms.ts`.

## Tests changed

Assertions about removed screens were pointed at their replacements; one test of the removed notification popover was deleted. New: `tests/vendor-module-cleanup.test.mjs` keeps the removals from coming back.
