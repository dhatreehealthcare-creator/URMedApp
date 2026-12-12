"use client";

import { useEffect, useState } from "react";
import { BellRing, CalendarClock, CheckCircle2, RefreshCw, RotateCcw, X } from "lucide-react";
import { accessToken, authenticatedFetch } from "./marketplace-client";
import styles from "./admin-screens.module.css";

export type RefillReminder = {
  id: number; medicineName: string; originalQuantity: number; daysSupply: number; dueDate: string;
  scheduleSource: string; effectiveStatus: string; sourceOrderNumber: string; businessName: string;
  prescriptionRequired: number; currentInventoryId: number | null; currentPricePaise: number | null;
  availableQuantity: number | null; currentExpiryDate: string | null; repeatOrderId: number | null;
};

export function RefillCenter({ onPrepare }: { onPrepare?: (reminder: RefillReminder) => Promise<void> | void }) {
  const [reminders, setReminders] = useState<RefillReminder[]>([]);
  const [drafts, setDrafts] = useState<Record<number, { date: string; daysSupply: number }>>({});
  const [signedIn, setSignedIn] = useState(false);
  const [busyId, setBusyId] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [now] = useState(() => Date.now());

  const load = async () => {
    setError("");
    const token = await accessToken();
    setSignedIn(Boolean(token));
    if (!token) { setReminders([]); return; }
    const response = await authenticatedFetch("/api/refills", { cache: "no-store" });
    const payload = await response.json() as { reminders?: RefillReminder[]; error?: string };
    if (!response.ok) { setError(payload.error || "Refill reminders could not be loaded"); return; }
    const rows = payload.reminders ?? [];
    setReminders(rows);
    setDrafts(Object.fromEntries(rows.map((row) => [row.id, { date: row.dueDate, daysSupply: row.daysSupply }])));
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, []);

  const update = async (id: number, action: "confirm" | "snooze" | "cancel", date?: string) => {
    setBusyId(id); setMessage(""); setError("");
    try {
      const response = await authenticatedFetch("/api/refills", { method: "POST", body: JSON.stringify({ id, action, date: date ?? drafts[id]?.date, daysSupply: drafts[id]?.daysSupply }) });
      const payload = await response.json() as { updated?: boolean; error?: string };
      if (!response.ok) throw new Error(payload.error || "Reminder could not be updated");
      setMessage(action === "confirm" ? "Refill date confirmed." : action === "snooze" ? "Reminder snoozed for 7 days." : "Reminder cancelled.");
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Reminder could not be updated"); }
    finally { setBusyId(0); }
  };

  const snoozeDate = () => {
    const date = new Date(); date.setDate(date.getDate() + 7);
    return date.toISOString().slice(0, 10);
  };

  const open = reminders.filter((row) => !["completed", "cancelled"].includes(row.effectiveStatus));
  const closed = reminders.filter((row) => ["completed", "cancelled"].includes(row.effectiveStatus));
  const daysLeft = (date: string) => Math.ceil((new Date(date).getTime() - now) / 86_400_000);
  const dueText = (row: RefillReminder) => { const days = daysLeft(row.dueDate); return row.effectiveStatus === "overdue" || days < 0 ? "Overdue" : days === 0 ? "Due today" : `Due in ${days} day${days === 1 ? "" : "s"}`; };

  return <section className={styles.screen}>
    <div className={styles.top}><div><h2>Refill reminders</h2><p>When a medicine is delivered, we guess when you will need more. Check the date, then order again.</p></div><button className={styles.secondary} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button></div>
    {!signedIn && <div className={`${styles.notice} ${styles.noticeInfo}`}><BellRing size={18} /><span>Sign in to see your refill reminders. They appear after your first order is delivered.</span></div>}
    {message && <div className={`${styles.notice} ${styles.noticeOk}`} role="status">{message}</div>}{error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert">{error}</div>}
    {signedIn && !reminders.length && <div className={styles.empty}><CalendarClock size={22} /><strong>No refill reminders yet</strong>A reminder shows up after your first medicine order is delivered.</div>}
    <ul className={styles.list}>{open.map((row) => {
      const draft = drafts[row.id] ?? { date: row.dueDate, daysSupply: row.daysSupply };
      const inStock = Boolean(row.availableQuantity);
      return <li className={styles.card} key={row.id}>
        <div className={styles.cardHead}>
          <div className={styles.grow}><strong>{row.medicineName}</strong><span className={styles.sub}>{row.businessName} · order {row.sourceOrderNumber} · {row.scheduleSource === "estimated" ? "estimated date" : "date you confirmed"}</span></div>
          <span className={`${styles.pill} ${dueText(row) === "Overdue" ? styles.red : styles.amber}`}>{dueText(row)}</span>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}><span>Refill on</span><input onChange={(event) => setDrafts({ ...drafts, [row.id]: { ...draft, date: event.target.value } })} type="date" value={draft.date} /></label>
          <label className={styles.field}><span>Lasts (days)</span><input max="365" min="1" onChange={(event) => setDrafts({ ...drafts, [row.id]: { ...draft, daysSupply: Number(event.target.value) } })} type="number" value={draft.daysSupply} /></label>
        </div>
        <div className={styles.row}><span className={`${styles.pill} ${inStock ? styles.green : styles.red}`}>{inStock ? "In stock" : "Out of stock"}</span><span className={styles.sub}>{row.currentPricePaise !== null ? `₹${(row.currentPricePaise / 100).toFixed(2)} each now` : "Price not available"}</span></div>
        {row.prescriptionRequired ? <span className={styles.sub}>A new prescription is checked before you pay.</span> : null}
        <div className={styles.actions}>
          {onPrepare && <button className={styles.primary} disabled={!row.currentInventoryId || busyId === row.id} onClick={() => void onPrepare(row)} type="button"><RotateCcw size={15} /> Order again</button>}
          <button className={styles.secondary} disabled={busyId === row.id} onClick={() => void update(row.id, "confirm")} type="button"><CheckCircle2 size={14} /> Date is right</button>
          <button className={styles.secondary} disabled={busyId === row.id} onClick={() => void update(row.id, "snooze", snoozeDate())} type="button"><CalendarClock size={14} /> Remind me in 7 days</button>
          <button className={styles.secondary} disabled={busyId === row.id} onClick={() => void update(row.id, "cancel")} type="button"><X size={14} /> Stop reminding me</button>
        </div>
      </li>;
    })}</ul>
    {closed.length > 0 && <details className={styles.fold}><summary>{closed.length} finished reminder{closed.length === 1 ? "" : "s"}</summary><div className={styles.foldBody}>{closed.map((row) => <span className={styles.sub} key={row.id}>{row.medicineName} · {row.effectiveStatus}</span>)}</div></details>}
  </section>;
}
