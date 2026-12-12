"use client";

import { FormEvent, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import type { CashReceipt } from "../lib/cod-receipts";
import styles from "./admin-screens.module.css";

const inr = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Confirms a rider's cash without touching the accounting ledger. */
export function AdminCashReceived({ remittanceId, expectedPaise, receipt, onSaved }: { remittanceId: number; expectedPaise: number; receipt?: CashReceipt; onSaved: () => Promise<void> | void }) {
  const [rupees, setRupees] = useState((expectedPaise / 100).toFixed(2));
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // A ref, because a second tap can arrive before the button has been redrawn as disabled.
  const submitting = useRef(false);

  if (receipt) {
    const short = receipt.expectedPaise - receipt.receivedPaise;
    return <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={18} /><span>
      Cash received: <strong>{inr(receipt.receivedPaise)}</strong> on {receipt.receivedDate} by {receipt.receivedByName || "an administrator"}.
      {short > 0 ? ` Short by ${inr(short)} (${receipt.notes}).` : receipt.notes ? ` Note: ${receipt.notes}.` : ""} Not yet entered in the accounts.
    </span></div>;
  }

  const paise = Math.round(Number(rupees) * 100);
  const short = expectedPaise - paise;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError("");
    try {
      const response = await authenticatedFetch(`/api/admin/cod-remittances/${remittanceId}/received`, { method: "POST", body: JSON.stringify({ receivedAmountPaise: paise, notes: notes.trim() }) });
      const payload = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "That did not work. Try again.");
      await onSaved();
    } catch (reason) { setError((reason as Error).message); }
    finally { submitting.current = false; setBusy(false); }
  };

  return <form className={styles.formGrid} onSubmit={submit}>
    <h3 className={styles.wide}>Cash received</h3>
    <p className={`${styles.sub} ${styles.wide}`}>Confirm the cash you have in hand. This does not post anything to the accounts.</p>
    {error && <div className={`${styles.notice} ${styles.noticeErr} ${styles.wide}`} role="alert">{error}</div>}
    <label className={styles.field}><span>Amount received (₹) * — expected {inr(expectedPaise)}</span><input inputMode="decimal" min="0.01" max={(expectedPaise / 100).toFixed(2)} onChange={(event) => setRupees(event.target.value)} required step="0.01" type="number" value={rupees} /></label>
    <label className={styles.field}><span>{short > 0 ? `Why is it short by ${inr(short)}? *` : "Note (optional)"}</span><input maxLength={300} minLength={short > 0 ? 5 : undefined} onChange={(event) => setNotes(event.target.value)} required={short > 0} value={notes} /></label>
    <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy} type="submit"><CheckCircle2 size={15} /> {busy ? "Saving…" : "Cash received"}</button></div>
  </form>;
}
