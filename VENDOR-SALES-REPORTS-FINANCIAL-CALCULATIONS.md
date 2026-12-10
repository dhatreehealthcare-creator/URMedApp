# Screen 10 – Calculation definitions
- Online sale: `order_status = 'completed'` **and** a tax invoice; dated by the invoice.
- Offline sale: counter sale with a `completed` event **and** a tax invoice; dated by that event.
- Returns: completed post-delivery returns, subtracted on the return date.
- Sales amount: item line totals, after discount, including GST. Delivery fees excluded.
- Gross = sales before returns. Net (shown as Total Sales) = gross − returns. GST is part of the line total and is never subtracted again.
- Pending, cancelled and unfinished orders are never counted.
- Previous period: the same number of days immediately before. No percentage is shown when it had no sales.
- Dates: Indian Standard Time.
- Report tables show each document's own totals (an online order amount includes its delivery fee).
Reconciliation: a test asserts net sales, returns and transaction count equal the admin sales report for the same pharmacy and period (SQLite and PostgreSQL).
