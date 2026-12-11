import Link from "next/link";
import { ContactDetails, LegalPage } from "../legal-page";

export const metadata = { title: "Delete Account | Medby" };

export default function DeleteAccountPage() {
  return <LegalPage current="/delete-account" title="Delete your Medby account">
    <h2>Customers: delete it yourself</h2>
    <ol>
      <li><Link href="/customer">Sign in to your account</Link>.</li>
      <li>Open <strong>My Account</strong> and scroll to <strong>Delete my account</strong>.</li>
      <li>Type DELETE to confirm.</li>
    </ol>
    <p>You cannot delete your account while an order or refund is still in progress.</p>

    <h2>What is deleted</h2>
    <ul>
      <li>Your name, email address and mobile number on your account</li>
      <li>Saved delivery addresses</li>
      <li>Pill and refill reminders, and notification settings</li>
    </ul>

    <h2>What we must keep</h2>
    <p>Pharmacy and tax law requires records of past sales. Orders, invoices and prescriptions are kept, including the name and address written on them, for as long as the law requires. They are no longer linked to a working account.</p>

    <h2>Pharmacies and delivery riders</h2>
    <p>Business and rider accounts are closed by a Medby administrator. Contact us to ask.</p>
    <ContactDetails />
  </LegalPage>;
}
