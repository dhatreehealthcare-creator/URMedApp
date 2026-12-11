"use client";

import { BarChart3, CalendarCheck, ChevronRight, FileText, Info, Layers, Scale } from "lucide-react";
import shared from "./admin-registrations.module.css";
import styles from "./admin-balance-sheet.module.css";

/**
 * A notice, not a report: no Balance Sheet can be produced yet, so this page reads nothing and shows no figures.
 * The statuses come from the accounting decision records (docs/audit/STAGE-2C.2F-IMPLEMENTATION-PLAN.md).
 * Update them here when a prerequisite is actually completed.
 */
const PREREQUISITES = [
  {
    title: "Chart of Accounts", icon: Layers, status: "Pending Approval",
    need: "A complete and approved Chart of Accounts is needed.",
    today: "A default list of accounts is set up. The chartered accountant has not approved the final version.",
  },
  {
    title: "Verified Assets, Liabilities & Equity balances", icon: Scale, status: "Not Validated",
    need: "Opening and ongoing balances for Assets, Liabilities and Equity must be verified.",
    today: "Bank, cash, stock, dues, tax and capital figures have not yet been collected and checked.",
  },
  {
    title: "Trial Balance", icon: FileText, status: "Required",
    need: "A validated Trial Balance is required to ensure data accuracy.",
    today: "The Trial Balance report has not been built.",
  },
  {
    title: "Profit & Loss", icon: BarChart3, status: "Required",
    need: "A reliable Profit & Loss statement must be available for the selected period.",
    today: "The Profit & Loss report has not been built.",
  },
  {
    title: "Approved opening balances and accounting periods", icon: CalendarCheck, status: "Pending Approval",
    need: "Approved opening balances and defined, closed accounting periods are essential.",
    today: "The accounting start date has not been decided, and no opening balances have been approved.",
  },
] as const;

/** A locked statement. */
function Illustration() {
  return <svg aria-hidden="true" className={styles.art} viewBox="0 0 320 240">
    <ellipse cx="160" cy="222" fill="#D5EDE2" rx="130" ry="10" />
    <g fill="#BFE3D2">
      <path d="M84 214C36 205 20 164 22 130c36 8 66 40 62 84Z" />
      <path d="M82 216C52 218 22 204 10 178c30-8 62 6 72 38Z" />
      <path d="M232 214c46-10 68-48 66-84-36 10-68 42-66 84Z" />
    </g>
    <rect fill="#fff" height="204" rx="16" stroke="#087F5B" strokeWidth="4" width="164" x="62" y="12" />
    <text fill="#087F5B" fontSize="17" fontWeight="800" textAnchor="middle" x="144" y="50">Balance Sheet</text>
    <g fill="#D8EFE5">
      <rect height="9" rx="4.5" width="124" x="82" y="68" />
      <rect height="9" rx="4.5" width="84" x="82" y="90" /><rect height="9" rx="4.5" width="28" x="178" y="90" />
      <rect height="9" rx="4.5" width="98" x="82" y="112" />
      <rect height="9" rx="4.5" width="56" x="82" y="134" />
      <rect height="9" rx="4.5" width="56" x="82" y="156" />
      <rect height="9" rx="4.5" width="34" x="82" y="178" />
    </g>
    <path d="M200 148v-16c0-34 52-34 52 0v16" fill="none" stroke="#087F5B" strokeLinecap="round" strokeWidth="12" />
    <rect fill="#087F5B" height="76" rx="13" stroke="#fff" strokeWidth="5" width="90" x="181" y="144" />
    <circle cx="226" cy="174" fill="#fff" r="10" />
    <path d="M222 178h8l3 22h-14Z" fill="#fff" />
  </svg>;
}

export function AdminBalanceSheet({ onHome }: { onHome: () => void }) {
  return <div className={shared.screen}>
    <nav aria-label="Breadcrumb" className={shared.breadcrumb}>
      <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} /><span aria-current="page">Balance Sheet</span>
    </nav>
    <header><h1>Balance Sheet</h1><p>View the financial position of the business (Assets, Liabilities and Equity).</p></header>

    <section aria-labelledby="balanceSheetStatus" className={styles.hero}>
      <Illustration />
      <div>
        <h2 id="balanceSheetStatus">Balance Sheet is not available yet.</h2>
        <p>Financial statements will appear after accounting foundations are approved and validated.</p>
        <p className={styles.notice}><Info size={24} /><span>No financial figures are displayed until source data is reliable.</span></p>
      </div>
    </section>

    <section aria-labelledby="balanceSheetNeeds">
      <h2 className={styles.heading} id="balanceSheetNeeds">Prerequisites for Balance Sheet</h2>
      <p className={styles.lead}>The following accounting foundations must be in place and validated before the Balance Sheet can be generated.</p>
      <ul className={styles.list}>
        {PREREQUISITES.map(({ title, icon: Icon, status, need, today }) => <li key={title}>
          <span className={styles.icon}><Icon size={26} /></span>
          <div>
            <div className={styles.cardTitle}><h3>{title}</h3><span className={`${shared.pill} ${status === "Required" ? shared.redPill : shared.amberPill}`}>{status}</span></div>
            <p>{need}</p>
            <p className={styles.today}><strong>Today:</strong> {today}</p>
          </div>
        </li>)}
      </ul>
      <p className={styles.asOf}>Status as of 11 December 2026, from the project&apos;s accounting records.</p>
    </section>
  </div>;
}
