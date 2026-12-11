import Link from "next/link";
import { ContactDetails, LegalPage } from "../legal-page";

export const metadata = { title: "Terms of Use | Medby" };

export default function TermsPage() {
  return <LegalPage current="/terms" title="Terms of Use">
    <p>These terms apply when you use Medby. If you do not agree with them, please do not use the service.</p>

    <h2>What Medby does</h2>
    <p>Medby is a marketplace. Medicines are sold and dispensed by independent licensed pharmacies, which are responsible for the products they supply. Medby helps you find them, order, pay and arrange delivery.</p>

    <h2>Your account</h2>
    <ul>
      <li>You must be 18 or over and give accurate details.</li>
      <li>Keep your password and one-time codes to yourself. You are responsible for activity on your account.</li>
      <li>We may suspend an account that is misused.</li>
    </ul>

    <h2>Prescription medicines</h2>
    <ul>
      <li>Prescription medicines are supplied only against a valid prescription that a pharmacist has approved.</li>
      <li>A pharmacist may refuse or change an order, and may ask you for more information.</li>
      <li>Uploading a false or altered prescription is an offence.</li>
    </ul>

    <h2>Medicine information is not medical advice</h2>
    <p>Descriptions of uses, dosage and side effects are general information, some of it not reviewed by a pharmacist, and may be incomplete or wrong. Always follow your doctor or pharmacist. In an emergency, call 112 or go to the nearest hospital.</p>

    <h2>Orders, prices and delivery</h2>
    <ul>
      <li>An order is confirmed when the pharmacy accepts it.</li>
      <li>Prices, taxes and delivery charges are shown before you pay. Stock can run out.</li>
      <li>You or someone you trust must be available to receive the delivery.</li>
      <li>Cancellations and refunds follow our <Link href="/refunds">Cancellations &amp; Refunds</Link> policy.</li>
    </ul>

    <h2>Acceptable use</h2>
    <p>Do not misuse the service, try to access other people&apos;s accounts or data, or interfere with how Medby works.</p>

    <h2>Our responsibility</h2>
    <p>Nothing in these terms limits rights you have under Indian consumer law. Beyond those rights, Medby is not responsible for losses it could not reasonably have prevented.</p>

    <h2>Law and changes</h2>
    <p>These terms are governed by the laws of India. We may update them, and will show the date of the latest version here.</p>

    <h2>Contact</h2>
    <ContactDetails />
  </LegalPage>;
}
