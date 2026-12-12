"use client";

import Link from "next/link";
import { CloudOff, RefreshCw } from "lucide-react";
import styles from "./status-pages.module.css";

export default function ApplicationError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className={styles.page}>
    <Link className={styles.brand} href="/"><span className={styles.mark}>M</span>Medby</Link>
    <section className={styles.card} role="alert">
      <span aria-hidden="true" className={`${styles.icon} ${styles.warn}`}><CloudOff size={26} /></span>
      <h1>Something went wrong</h1>
      <p>That did not work, and it is not your fault. Nothing was sent twice. Try again in a moment.</p>
      <div className={styles.actions}>
        <button className={styles.primary} onClick={reset} type="button"><RefreshCw size={16} /> Try again</button>
        <Link className={styles.secondary} href="/">Go to home</Link>
      </div>
      {error.digest && <span className={styles.ref}>If it keeps happening, tell us this code: {error.digest}</span>}
    </section>
  </main>;
}
