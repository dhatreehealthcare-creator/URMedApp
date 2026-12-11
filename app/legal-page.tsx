import type { ReactNode } from "react";
import Link from "next/link";
import { BrandLogo } from "./brand-logo";
import styles from "./legal-page.module.css";

/**
 * Contact details shown on the policy pages. Left empty until the business
 * provides them: do not publish an address that nobody reads.
 */
const SUPPORT_EMAIL = "";
const SUPPORT_PHONE = "";
export const POLICY_DATE = "11 December 2026";

const PAGES = [
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/terms", label: "Terms of Use" },
  { href: "/refunds", label: "Cancellations & Refunds" },
  { href: "/delete-account", label: "Delete Account" },
];

export function ContactDetails() {
  if (!SUPPORT_EMAIL && !SUPPORT_PHONE) return <p>Our support email address and phone number will be published here before launch.</p>;
  return <p>
    {SUPPORT_EMAIL && <>Email: <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a><br /></>}
    {SUPPORT_PHONE && <>Phone: <a href={`tel:${SUPPORT_PHONE}`}>{SUPPORT_PHONE}</a></>}
  </p>;
}

export function LegalPage({ title, current, children }: { title: string; current: string; children: ReactNode }) {
  return <main className={styles.page}>
    <header className={styles.header}>
      <Link aria-label="Medby home" href="/"><BrandLogo /></Link>
      <Link className={styles.home} href="/">Back to store</Link>
    </header>
    <article className={styles.article}>
      <p className={styles.draft} role="note">Draft awaiting legal review. Last updated {POLICY_DATE}.</p>
      <h1>{title}</h1>
      {children}
    </article>
    <nav aria-label="Policies" className={styles.nav}>
      {PAGES.map((page) => <Link aria-current={page.href === current ? "page" : undefined} href={page.href} key={page.href}>{page.label}</Link>)}
    </nav>
  </main>;
}
