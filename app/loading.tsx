import styles from "./status-pages.module.css";

export default function ApplicationLoading() {
  return <main className={styles.page}>
    <div className={styles.brand}><span className={styles.mark}>M</span>Medby</div>
    <section aria-live="polite" className={styles.skel} role="status">
      <div className={styles.bone} style={{ height: 32, width: "65%" }} />
      <div className={styles.bone} style={{ height: 14, width: "40%" }} />
      {[78, 62, 70].map((width) => <div className={styles.item} key={width}><div className={styles.bone} style={{ height: 48, width: 48 }} /><div className={styles.lines}><div className={styles.bone} style={{ height: 12, width: `${width}%` }} /><div className={styles.bone} style={{ height: 10, width: "45%" }} /></div></div>)}
      <p className={styles.hint}>Loading your page…</p>
    </section>
  </main>;
}
