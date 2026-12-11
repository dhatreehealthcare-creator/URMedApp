# Screen 09 – Existing POS audit (2026-12-10)

| Area | Already existed | Change in this screen |
|---|---|---|
| UI | `app/offline-pos.tsx` inside the operations centre | New `app/vendor-pos-screen.tsx` |
| Search | `GET /api/vendor/pos/catalog` (name, generic, trade name, manufacturer) | Now also returns each product's eligible batches |
| Customer | Exact mobile/email lookup of registered customers; walk-in | Reused |
| Cart | Per product, server allocates batches | Shows batch, expiry, price, GST per item |
| Batch rule | FEFO (earliest expiry first), no manual pick | Kept |
| Sale | `completeOfflineSale`: locked stock rows, idempotency key, one transaction | Unchanged |
| Discount | One bill-level discount (percent or amount) | Kept; no per-line discount |
| GST | Per batch, added on top of the discounted price (`calculateGst`) | Unchanged |
| Payment | cash, upi, card, credit (credit needs a verified customer) | Unchanged |
| Prescription | Upload, capture, verified-pharmacist review, one-time use | Reused |
| Invoice / receipt | `issueOfflineTaxInvoice`, `getPosReceipt`, PDF/print | Reused |
| Credit collections | `lib/customer-credit-collections.ts` | Reused, "Customer credit" tab |
| Returns, cold chain, reconciliation, statutory register | Operations centre | Unchanged, "Returns & stock tools" tab |
| Draft sale | Not supported | Not added |
