import styles from "./admin-donut.module.css";

export type DonutSlice = { label: string; value: number; colour: string; detail?: string };

/** A ring chart with its figures listed beside it, so nothing depends on colour alone. */
export function Donut({ slices, total, centre, caption }: { slices: DonutSlice[]; total: number; centre: string; caption: string }) {
  // Each ring segment starts where the ones before it end; the circle's length is 100.
  const starts = slices.map((_, index) => slices.slice(0, index).reduce((sum, slice) => sum + (slice.value * 100) / total, 0));
  return <div className={styles.donut}>
    <div className={styles.ring}>
      <svg aria-hidden="true" viewBox="0 0 42 42">
        {slices.map((slice, index) => {
          const length = (slice.value * 100) / total;
          const drawn = Math.max(0.2, length - (slices.length > 1 ? 0.6 : 0));
          return <circle cx="21" cy="21" fill="none" key={slice.label} r="15.9155" stroke={slice.colour} strokeDasharray={`${drawn} ${100 - drawn}`} strokeDashoffset={25 - starts[index]!} strokeWidth="7" />;
        })}
      </svg>
      <div><strong>{centre}</strong><small>{caption}</small></div>
    </div>
    <ul>
      {slices.map((slice) => <li key={slice.label}><i style={{ background: slice.colour }} /><span>{slice.label}{slice.detail ? <small>{slice.detail}</small> : null}</span><strong>{((slice.value * 100) / total).toFixed(1)}%</strong></li>)}
    </ul>
  </div>;
}
