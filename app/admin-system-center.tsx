"use client";

import { useState } from "react";
import { AlertTriangle, BellRing, CheckCircle2, MailCheck, RefreshCw } from "lucide-react";
import styles from "./admin-screens.module.css";

export type EmailRow = { id: number; eventType: string; category: string; status: string; attemptCount: number; maxAttempts: number; recipient: string; lastErrorCode: string; lastErrorReason: string; updatedAt: string };
export type EmailOutbox = { counts: Record<string, number>; items: EmailRow[] };
type Governance = { consentEvents: number; auditEvents: number; retentionPolicies: number; openBreaches: number; verifiedBackups: number; irnInvoices: number; taxInvoices: number };

const eventName = (type: string) => type.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
const statusName = (status: string) => ({ queued: "Waiting", retry_wait: "Will retry", sent: "Sent", dead_letter: "Failed" } as Record<string, string>)[status] ?? status.replaceAll("_", " ");

/** "Is the platform ready to go live?" in plain words. It only reports what the system itself records. */
export function AdminSystemCenter({ governance, eInvoice, outbox, error, message, onRefresh, onRetry, onProcessReminders }: {
  governance: Governance;
  eInvoice: { ready: boolean; message: string };
  outbox: EmailOutbox | null;
  error: string;
  message: string;
  onRefresh: () => void;
  onRetry: (id: number) => void;
  onProcessReminders: () => void;
}) {
  const [why, setWhy] = useState<number | null>(null);
  const failed = outbox?.counts.dead_letter ?? 0;
  const checks: Array<{ label: string; ok: boolean; detail: string }> = [
    { label: "Customer consent is being recorded", ok: governance.consentEvents > 0, detail: `${governance.consentEvents} consent records` },
    { label: "Every important action is logged", ok: governance.auditEvents > 0, detail: `${governance.auditEvents} entries in the audit log` },
    { label: "Data keeping rules are set", ok: governance.retentionPolicies > 0, detail: `${governance.retentionPolicies} rules` },
    { label: "No open data breaches", ok: governance.openBreaches === 0, detail: governance.openBreaches === 0 ? "None reported" : `${governance.openBreaches} still open` },
    { label: "A backup has been checked", ok: governance.verifiedBackups > 0, detail: governance.verifiedBackups > 0 ? `${governance.verifiedBackups} checked` : "No checked backup yet. Test restoring one before launch." },
    { label: "Tax e-invoicing is connected", ok: eInvoice.ready, detail: `${eInvoice.message}. ${governance.irnInvoices} of ${governance.taxInvoices} invoices have an IRN.` },
    ...(outbox ? [{ label: "Emails are going out", ok: failed === 0, detail: failed === 0 ? "No failed emails" : `${failed} failed` }] : []),
  ];
  const done = checks.filter((check) => check.ok).length;
  const recent = (outbox?.items ?? []).slice(0, 25);
  const ordered = [...recent.filter((row) => row.status === "dead_letter"), ...recent.filter((row) => row.status !== "dead_letter")];

  return <div className={styles.stack}>
    <section className={styles.screen}>
      <div className={styles.top}>
        <div><h2>Ready to go live?</h2><p>{done} of {checks.length} checks done. Payments (Razorpay) and text messages (SMS) cannot be checked here. Test them with the real provider before you launch.</p></div>
        <button className={styles.secondary} onClick={onRefresh} type="button"><RefreshCw size={15} /> Refresh</button>
      </div>
      {message && <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={16} /><span>{message}</span></div>}
      {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={16} /><span>{error}</span></div>}
      <ul className={styles.checklist}>{checks.map((check) => <li key={check.label}>
        <span className={`${styles.dot} ${check.ok ? styles.dotOk : styles.dotNo}`}>{check.ok ? <CheckCircle2 size={14} /> : "!"}</span>
        <div className={styles.grow}><strong>{check.label}</strong><span className={styles.sub}>{check.detail}</span></div>
        <span className={`${styles.pill} ${check.ok ? styles.green : styles.amber}`}>{check.ok ? "Done" : "To do"}</span>
      </li>)}</ul>
      <div className={styles.actions}><button className={styles.secondary} onClick={onProcessReminders} type="button"><BellRing size={15} /> Send due reminders now</button></div>
    </section>

    {outbox && <section className={styles.screen}>
      <div><h2>Emails</h2><p className={styles.sub}>Order, sign-in and account emails. Addresses are partly hidden.</p></div>
      <div className={styles.metrics}>
        <div className={styles.metric}><span>Sent</span><strong>{outbox.counts.sent ?? 0}</strong></div>
        <div className={styles.metric}><span>Waiting</span><strong>{(outbox.counts.queued ?? 0) + (outbox.counts.retry_wait ?? 0)}</strong></div>
        <div className={`${styles.metric} ${failed > 0 ? styles.metricAlert : ""}`}><span>Failed</span><strong>{failed}</strong></div>
      </div>
      <ul className={styles.list}>{ordered.map((row) => <li className={`${styles.card} ${row.status === "dead_letter" ? styles.cardAlert : ""}`} key={row.id}>
        <div className={styles.cardHead}>
          <div className={styles.grow}><strong>{eventName(row.eventType)}</strong><span className={styles.sub}>To {row.recipient} · tried {row.attemptCount} of {row.maxAttempts} times</span></div>
          <span className={`${styles.pill} ${row.status === "sent" ? styles.green : row.status === "dead_letter" ? styles.red : styles.amber}`}>{statusName(row.status)}</span>
        </div>
        {row.status === "dead_letter" && <div className={styles.actions}>
          <button className={styles.secondary} onClick={() => setWhy(why === row.id ? null : row.id)} type="button">{why === row.id ? "Hide reason" : "See why"}</button>
          <button className={styles.primary} onClick={() => onRetry(row.id)} type="button"><MailCheck size={14} /> Try again</button>
        </div>}
        {why === row.id && <span className={styles.sub}>{row.lastErrorReason || row.lastErrorCode || "No reason was recorded."}{row.lastErrorCode && row.lastErrorReason ? ` (${row.lastErrorCode})` : ""}</span>}
      </li>)}
      {ordered.length === 0 && <li className={styles.empty}><strong>No emails yet</strong>They show up here once the platform sends one.</li>}</ul>
    </section>}
  </div>;
}
