# Screen 09 – Payment
Methods: cash, UPI, card, credit (as already supported). No payment gateway.
UPI / card record the method only; the screen asks the cashier to check the money arrived.
Cash: amount received is optional, must cover the total, and change is shown. It is **not saved** – there is no field for it.
Credit requires a verified registered customer. Split and partial payment are not supported.
## Decision needed
Should the cash amount received and change be stored with the sale? That needs a schema change.
