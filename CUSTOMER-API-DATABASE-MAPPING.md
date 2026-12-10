# Customer API and database mapping

The customer is always taken from the signed-in session.

| Workflow | API | Main tables |
|---|---|---|
| Register, sign in | identity provider; `/api/auth/profile` | `account_profiles` |
| Addresses | `/api/customer/addresses` | `customer_addresses` |
| Search, details | `/api/catalog`, `/suggest`, `/[id]`, `/[id]/alternatives` (public) | `products`, `manufacturers`, `product_ingredients` |
| Live offers | `/api/inventory` (public view) | `pharmacy_inventory`, `vendors`, `vendor_public_locations` |
| Cart | stored in the browser, rechecked against `/api/inventory`; the server recalculates everything at checkout | |
| Prescription | `/api/documents`, `/api/prescriptions`; review by pharmacist `/api/prescriptions/[id]/review` | `stored_documents`, `prescriptions`, `prescription_reviews`, `prescription_items` |
| Place order | `POST /api/orders` (idempotency key) | `orders`, `order_items`, `stock_ledger` |
| Online payment | `/api/payments/razorpay/order`, `/verify`, `/refund`, webhook | `payments`, `payment_refunds` |
| Tracking, cancel | `/api/orders/[id]/tracking` | `delivery_events`, `orders` |
| Purchase history | `/api/customer/orders`, `/[id]`, `/[id]/receipt`, `/api/customer/invoices/[id]` | `orders`, `tax_invoices` |
| Pill reminders, consent | `/api/customer/safety` | `pill_reminders`, `data_consents`, `notifications` |
| Notification settings | `/api/notification-preferences` | `notification_preferences` |
| Refills | `/api/refills` | `refill_reminders` |

Reminder delivery runs as a scheduled job (`lib/reminder-processing.ts`). No schema change was made.
