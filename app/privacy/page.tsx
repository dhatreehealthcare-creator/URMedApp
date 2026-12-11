import Link from "next/link";
import { ContactDetails, LegalPage } from "../legal-page";

export const metadata = { title: "Privacy Policy | Medby" };

export default function PrivacyPage() {
  return <LegalPage current="/privacy" title="Privacy Policy">
    <p>Medby is an online marketplace that connects customers with licensed pharmacies and delivery riders. This page explains what information we collect, why, who sees it, and what you can do about it.</p>

    <h2>What we collect</h2>
    <ul>
      <li><strong>Account details:</strong> your name, email address and mobile number.</li>
      <li><strong>Delivery details:</strong> your saved addresses and, if you allow it, your location.</li>
      <li><strong>Prescriptions:</strong> the files you upload and the medicines a pharmacist records from them.</li>
      <li><strong>Orders and payments:</strong> what you ordered, the amount, and the payment status. Card and bank details are entered with our payment provider; Medby does not store them.</li>
      <li><strong>Reminders:</strong> the medicine names and times you add to pill reminders.</li>
      <li><strong>Pharmacies and riders:</strong> business, licence, bank and vehicle details, and a rider&apos;s location while delivering.</li>
    </ul>

    <h2>Why we use it</h2>
    <ul>
      <li>To create and secure your account.</li>
      <li>To check prescriptions, prepare your order and deliver it.</li>
      <li>To send order updates and the reminders you ask for.</li>
      <li>To issue tax invoices and keep the records the law requires of pharmacies.</li>
      <li>To prevent fraud and fix problems.</li>
    </ul>

    <h2>Who sees it</h2>
    <ul>
      <li><strong>The pharmacy you order from</strong> sees your order, prescription and delivery details.</li>
      <li><strong>Your delivery rider</strong> sees your name, phone number, address and the items, only while the delivery is in progress.</li>
      <li><strong>Medby administrators</strong> see what they need to run the service.</li>
      <li><strong>Service providers</strong> process data for us: hosting, sign-in and file storage, payments, text messages and email.</li>
      <li><strong>Authorities</strong>, when the law requires it.</li>
    </ul>
    <p>We do not sell your personal information.</p>

    <h2>How long we keep it</h2>
    <p>We keep your account information while your account is open. Orders, invoices, prescriptions and related records are kept for as long as pharmacy and tax law requires, even after an account is deleted.</p>

    <h2>Your choices</h2>
    <ul>
      <li>See and change your details and addresses in your account.</li>
      <li>Delete your account yourself. See <Link href="/delete-account">Delete Account</Link>.</li>
      <li>Turn location access off in your browser or phone settings.</li>
      <li>Ask us for a copy of your information, or to correct it, or complain about how it is used.</li>
    </ul>

    <h2>Security</h2>
    <p>Access is limited by role, prescriptions and licences are stored privately, and bank account numbers are encrypted. No system is perfectly secure; tell us at once if you think your account has been misused.</p>

    <h2>Children</h2>
    <p>Medby accounts are for people aged 18 or over.</p>

    <h2>Changes and contact</h2>
    <p>If this policy changes in an important way, we will tell you in the app or by email.</p>
    <ContactDetails />
  </LegalPage>;
}
