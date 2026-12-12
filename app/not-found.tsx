import Link from "next/link";
import { MapPinOff } from "lucide-react";
import styles from "./status-pages.module.css";

export default function NotFound() {
  return <main className={styles.page}>
    <Link className={styles.brand} href="/"><span className={styles.mark}>M</span>Medby</Link>
    <section className={styles.card}>
      <span aria-hidden="true" className={`${styles.icon} ${styles.info}`}><MapPinOff size={26} /></span>
      <h1>We cannot find that page</h1>
      <p>The link may be old or mistyped.</p>
      <div className={styles.actions}><Link className={styles.primary} href="/">Go to home</Link></div>
      <div className={styles.links}><Link className={styles.chip} href="/search">Find medicines</Link><Link className={styles.chip} href="/customer?section=history">My orders</Link></div>
    </section>
  </main>;
}
