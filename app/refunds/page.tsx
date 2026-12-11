import { ContactDetails, LegalPage } from "../legal-page";

export const metadata = { title: "Cancellations & Refunds | Medby" };

export default function RefundsPage() {
  return <LegalPage current="/refunds" title="Cancellations & Refunds">
    <h2>Cancelling an order</h2>
    <ul>
      <li>You can cancel from <strong>My Purchases</strong> before the pharmacy accepts your order. The Cancel option is shown only while this is possible.</li>
      <li>After that, ask the pharmacy. It can cancel until the order leaves for delivery.</li>
      <li>A pharmacy may cancel an order it cannot supply, for example if a prescription is not approved or stock runs out.</li>
    </ul>

    <h2>If we cannot deliver</h2>
    <p>If you are not available, cannot be reached, refuse the parcel or the address is wrong, the rider returns it to the pharmacy. The pharmacy will either send it again or cancel the order.</p>

    <h2>Refunds</h2>
    <ul>
      <li><strong>Paid online:</strong> a cancelled order is refunded to the method you paid with. How long it takes to appear depends on your bank or payment provider.</li>
      <li><strong>Cash on delivery:</strong> you pay only when the order is delivered, so a cancelled order costs nothing.</li>
    </ul>

    <h2>Returns</h2>
    <p>Medicines usually cannot be returned once delivered, for safety. If you receive a wrong, damaged or expired item, contact the pharmacy straight away and keep the packaging. If the pharmacy accepts the return, the refund is made for the returned items.</p>

    <h2>Need help?</h2>
    <ContactDetails />
  </LegalPage>;
}
