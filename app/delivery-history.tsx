"use client";

import { useState } from "react";
import { parseStoredTime } from "../lib/india-time";
import styles from "./delivery-screens.module.css";

type Job = { assignmentId: number; orderId: number; orderNumber: string; businessName: string; paymentMethod: string; totalPaise: number; deliveredAt: string | null };
type Range = "today" | "week" | "all";

const money = (paise: number) => `₹${(Number(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: Number(paise) % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const indianDay = (date: Date) => date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** Finished deliveries. The server sends no customer details for these, and none are shown. */
export function DeliveryHistory({ jobs, onOpen }: { jobs: Job[]; onOpen: (orderId: number) => void }) {
  const [range, setRange] = useState<Range>("today");
  const [now] = useState(() => new Date());
  const today = indianDay(now);
  const weekAgo = indianDay(new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000));

  const dated = jobs.map((job) => {
    const at = job.deliveredAt ? parseStoredTime(job.deliveredAt) : null;
    const valid = at && !Number.isNaN(at.getTime()) ? at : null;
    return { job, at: valid, day: valid ? indianDay(valid) : "" };
  });
  const shown = dated.filter(({ day }) => range === "all" || (range === "today" ? day === today : day >= weekAgo));
  const cash = shown.reduce((sum, { job }) => sum + (job.paymentMethod === "cod" ? Number(job.totalPaise) : 0), 0);
  const days = [...new Set(shown.map((item) => item.day))].sort().reverse();
  const heading = (day: string) => !day ? "Date not recorded" : day === today ? "Today"
    : new Date(`${day}T12:00:00+05:30`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

  return <>
    <header className={styles.header}><h1>History</h1></header>
    <div className={styles.body}>
      <div aria-label="Show deliveries from" className={styles.chips} role="group">
        {([["today", "Today"], ["week", "This week"], ["all", "All"]] as const).map(([key, label]) =>
          <button aria-pressed={range === key} key={key} onClick={() => setRange(key)} type="button">{label}</button>)}
      </div>
      <div className={styles.totals}>
        <div className={styles.card}><span className={styles.muted}>Delivered</span><strong>{shown.length}</strong></div>
        <div className={styles.card}><span className={styles.muted}>Cash collected</span><strong>{money(cash)}</strong></div>
      </div>
      {shown.length === 0 && <p className={styles.empty}>{range === "today" ? "No deliveries finished today." : range === "week" ? "No deliveries in the last 7 days." : "Deliveries you finish appear here."}</p>}
      {days.map((day) => <section key={day || "none"}>
        <p className={styles.label}>{heading(day)}</p>
        <ul style={{ marginTop: 10 }}>
          {shown.filter((item) => item.day === day).map(({ job, at }) => <li key={job.assignmentId}>
            <button className={styles.job} onClick={() => onOpen(job.orderId)} type="button">
              <span className={styles.row}><strong>{job.orderNumber}</strong><strong>{money(job.totalPaise)}</strong></span>
              <span className={styles.row}>
                <span className={styles.muted}>{job.businessName}{at ? ` · ${at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })}` : ""}</span>
                <span className={`${styles.pill} ${job.paymentMethod === "cod" ? styles.wait : styles.good}`}>{job.paymentMethod === "cod" ? "Cash" : "Prepaid"}</span>
              </span>
            </button>
          </li>)}
        </ul>
      </section>)}
      {jobs.length > 0 && <p className={styles.empty} style={{ padding: 0 }}>Customer details are hidden after delivery.</p>}
    </div>
  </>;
}
