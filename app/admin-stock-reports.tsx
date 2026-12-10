"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, ChartPie, ChevronDown, ChevronRight, Download, Factory, Layers, Pill, RefreshCw, Search, TriangleAlert } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { Pager } from "./admin-store-ledgers";
import shared from "./admin-registrations.module.css";
import styles from "./admin-stock.module.css";

type Batch = { batchNumber: string; store: string; expiryDate: string; physicalQuantity: number; availableQuantity: number; expired: boolean; near: boolean; low: boolean };
type Row = {
  groupKey: string; medicineName: string; manufacturerName: string; category?: string; batches?: Batch[];
  medicineCount: number; storeCount: number; batchCount: number; physicalQuantity: number; availableQuantity: number; expiredQuantity: number;
  lowBatchCount: number; nearBatchCount: number; nearestExpiry: string | null;
  lowMedicineCount: number; nearMedicineCount: number; outMedicineCount: number; expiredMedicineCount: number;
};
type Payload = {
  asOf: string; rows: Row[];
  summary: { total: number; physicalQuantity: number; availableQuantity: number };
  cards: { medicineCount: number; physicalQuantity: number; availableQuantity: number; lowMedicineCount: number; nearMedicineCount: number };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  options: { stores: { id: number; name: string }[]; manufacturers: { key: string; name: string }[] };
  distribution: { name: string; units: number }[];
  error?: string;
};

type View = "medicine" | "manufacturer";
const STATUSES: [string, string][] = [["all", "All Status"], ["in", "In Stock"], ["low", "Low Stock"], ["near", "Near Expiry"], ["out", "Out of Stock"], ["expired", "Expired"], ["reserved", "Reserved"], ["quarantined", "Quarantined"]];
const COLOURS = ["#087F5B", "#2BAE7E", "#8AD3B2", "#CFEBDD", "#F2C94C"];

const count = (value: number) => Number(value ?? 0).toLocaleString("en-IN");
const dayLabel = (day: string | null | undefined) => (day ? new Date(`${day.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

/** Every condition that applies, so a low medicine that is also expiring shows both. */
export function stockBadges(row: { availableQuantity: number; expiredQuantity: number; lowBatchCount: number; nearBatchCount: number }): [string, "green" | "amber" | "red"][] {
  if (row.availableQuantity === 0) return [[row.expiredQuantity > 0 ? "Expired" : "Out of Stock", "red"]];
  const badges: [string, "green" | "amber" | "red"][] = [];
  if (row.lowBatchCount > 0) badges.push(["Low Stock", "amber"]);
  if (row.nearBatchCount > 0) badges.push(["Near Expiry", "red"]);
  if (!badges.length) badges.push(["In Stock", "green"]);
  if (row.expiredQuantity > 0) badges.push(["Has expired stock", "red"]);
  return badges;
}

const pill = (tone: "green" | "amber" | "red") => `${shared.pill} ${tone === "green" ? shared.greenPill : tone === "amber" ? shared.amberPill : shared.redPill}`;

/** Share of available units: the four largest manufacturers and everyone else. */
function Distribution({ data }: { data: Payload["distribution"] }) {
  const slices = useMemo(() => {
    const stocked = data.filter((item) => item.units > 0);
    const top = stocked.slice(0, 4);
    const rest = stocked.slice(4).reduce((sum, item) => sum + item.units, 0);
    return rest ? [...top, { name: `Others (${stocked.length - 4})`, units: rest }] : top;
  }, [data]);
  const total = slices.reduce((sum, item) => sum + item.units, 0);
  const radius = 70;
  const around = 2 * Math.PI * radius;
  return <aside aria-label="Stock distribution by manufacturer" className={`${styles.card} ${styles.chart}`}>
    <h2><ChartPie size={20} /> Stock Distribution by Manufacturer</h2>
    {total === 0 ? <p className={shared.message}>No available stock to chart.</p> : <div className={styles.donutRow}>
      <svg aria-hidden="true" className={styles.donut} viewBox="0 0 180 180">
        {slices.map((slice, index) => {
          const before = slices.slice(0, index).reduce((sum, item) => sum + item.units, 0);
          const length = (slice.units / total) * around;
          return <circle cx="90" cy="90" fill="none" key={slice.name} r={radius} stroke={COLOURS[index]} strokeDasharray={`${Math.max(0, length - (slices.length > 1 ? 1.5 : 0))} ${around}`} strokeDashoffset={-(before / total) * around} strokeWidth="30" transform="rotate(-90 90 90)">
            <title>{`${slice.name}: ${count(slice.units)} units`}</title>
          </circle>;
        })}
        <text className={styles.donutTotal} textAnchor="middle" x="90" y="88">{count(total)}</text>
        <text className={styles.donutUnit} textAnchor="middle" x="90" y="107">available</text>
      </svg>
      <ul>{slices.map((slice, index) => <li key={slice.name}>
        <i style={{ background: COLOURS[index] }} /><span>{slice.name}</span><strong title={`${count(slice.units)} units`}>{((slice.units / total) * 100).toFixed(1)}%</strong>
      </li>)}</ul>
    </div>}
  </aside>;
}

export function AdminStockReports({ initialStatus = "all", onHome }: { initialStatus?: string; onHome: () => void }) {
  const [view, setView] = useState<View>("medicine");
  const [payload, setPayload] = useState<Payload | null>(null);
  const [store, setStore] = useState("");
  const [maker, setMaker] = useState("");
  const [status, setStatus] = useState(initialStatus);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (typed === query) return;
    const timer = window.setTimeout(() => { setQuery(typed); setPage(1); }, 350);
    return () => window.clearTimeout(timer);
  }, [query, typed]);

  /** The filters, shared by the screen, both views and the download. */
  const filterParameters = useCallback(() => {
    const parameters = new URLSearchParams({ groupBy: view, stockState: status });
    if (store) parameters.set("vendorId", store);
    if (maker) parameters.set("manufacturer", maker);
    if (query.trim()) parameters.set("q", query.trim());
    return parameters;
  }, [maker, query, status, store, view]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = filterParameters();
    parameters.set("details", "1"); parameters.set("page", String(page)); parameters.set("pageSize", "25");
    try {
      const response = await authenticatedFetch(`/api/admin/reports/stock?${parameters}`, { cache: "no-store" });
      const next = await response.json() as Payload;
      if (!response.ok) throw new Error(next.error || "The stock report could not be loaded");
      if (request === latest.current) setPayload(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "The stock report could not be loaded"); setPayload(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [filterParameters, page]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const change = (apply: () => void) => { apply(); setPage(1); setOpen(null); setExportNote(""); };
  const switchView = (next: View) => change(() => { setView(next); setPayload(null); });
  const filtered = Boolean(store || maker || typed || status !== "all");
  const reset = () => change(() => { setStore(""); setMaker(""); setStatus("all"); setTyped(""); setQuery(""); });

  const exportCsv = async () => {
    setExporting(true); setExportNote("");
    const parameters = filterParameters();
    parameters.set("format", "csv");
    try {
      const response = await authenticatedFetch(`/api/admin/reports/stock?${parameters}`, { cache: "no-store" });
      if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error || "The export failed");
      const href = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = href; anchor.download = `medby-stock-${view}-wise.csv`;
      anchor.click(); URL.revokeObjectURL(href);
      setExportNote(`Exported all ${count(payload?.pagination.total ?? 0)} matching rows.`);
    } catch (reason) { setExportNote(reason instanceof Error ? reason.message : "The export failed"); }
    finally { setExporting(false); }
  };

  const cards = payload?.cards;
  const noun = view === "medicine" ? "medicines" : "manufacturers";
  const summaryCards = [
    ["blue", "Total Medicines", cards?.medicineCount, Pill, "Different medicines in stock records"],
    ["green", "Total Units in Stock", cards?.physicalQuantity, Layers, cards ? `${count(cards.availableQuantity)} available to sell` : ""],
    ["amber", "Low Stock Items", cards?.lowMedicineCount, TriangleAlert, "Medicines at or below reorder level"],
    ["red", "Near Expiry Items", cards?.nearMedicineCount, CalendarClock, "Medicines expiring within 3 months"],
  ] as const;

  return <div className={shared.screen}>
    <nav aria-label="Breadcrumb" className={shared.breadcrumb}>
      <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} /><span aria-current="page">Stock Reports</span>
    </nav>
    <header><h1>Stock Reports</h1><p>View stock position by medicine and manufacturer.{payload ? ` Live figures as of ${dayLabel(payload.asOf)}.` : ""}</p></header>

    <div aria-label="Report type" className={shared.tabs} role="group">
      <button aria-pressed={view === "medicine"} onClick={() => switchView("medicine")} type="button"><Pill size={18} />Medicine-wise</button>
      <button aria-pressed={view === "manufacturer"} onClick={() => switchView("manufacturer")} type="button"><Factory size={18} />Manufacturer-wise</button>
    </div>

    <div className={shared.cards}>
      {summaryCards.map(([tone, label, value, Icon, note]) => <article className={shared[tone]} key={label}>
        <span><Icon size={28} /></span>
        <div><strong>{value === undefined ? "—" : count(value)}</strong><p>{label}</p><small>{note}</small></div>
      </article>)}
    </div>

    <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); setQuery(typed); setPage(1); }} role="search">
      <label className={shared.field}><span>Store</span><select onChange={(event) => change(() => setStore(event.target.value))} value={store}><option value="">All Stores</option>{payload?.options.stores.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className={`${shared.search} ${styles.search}`}><Search size={18} /><input aria-label="Search medicine, manufacturer or store" maxLength={100} onChange={(event) => setTyped(event.target.value)} placeholder="Search medicine by name..." value={typed} /></label>
      <label className={shared.field}><span>Manufacturer</span><select onChange={(event) => change(() => setMaker(event.target.value))} value={maker}><option value="">All Manufacturers</option>{payload?.options.manufacturers.map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}</select></label>
      <label className={shared.field}><span>Stock Status</span><select onChange={(event) => change(() => setStatus(event.target.value))} value={status}>{STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <button className={shared.reset} disabled={!filtered} onClick={reset} type="button">Reset</button>
      <button className={styles.export} disabled={exporting || !payload?.pagination.total} onClick={() => void exportCsv()} type="button"><Download size={17} />{exporting ? "Exporting…" : "Export"}</button>
    </form>
    {exportNote && <p className={styles.note} role="status">{exportNote}</p>}

    {error ? <div className={shared.error} role="alert"><AlertTriangle size={18} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>
      : !payload ? <p className={shared.message} role="status">Loading the stock report…</p>
      : <div className={styles.split}>
        <section aria-busy={loading} className={`${styles.card} ${styles.list}`}>
          {payload.rows.length === 0 ? <div className={shared.message}><p>{filtered ? `No ${noun} match these filters.` : "There is no stock on record yet."}</p>{filtered ? <button className={shared.reset} onClick={reset} type="button">Reset filters</button> : null}</div>
            : view === "medicine" ? <table className={`${styles.table} ${loading ? shared.refreshing : ""}`}>
              <thead><tr><th>Medicine</th><th>Manufacturer</th><th>Category</th><th>Batch</th><th>Expiry Date</th><th className={styles.number}>Available Qty</th><th>Stock Status</th></tr></thead>
              <tbody>{payload.rows.map((row) => {
                const batches = row.batches ?? [];
                const expanded = open === row.groupKey;
                return <Fragment key={row.groupKey}>
                  <tr>
                    <td data-label="Medicine"><span className={styles.medicine}><i><Pill size={16} /></i><strong>{row.medicineName}</strong></span></td>
                    <td data-label="Manufacturer">{row.manufacturerName}</td>
                    <td data-label="Category">{row.category || "—"}</td>
                    <td data-label="Batch">{batches.length === 1 ? batches[0]!.batchNumber : <button aria-expanded={expanded} className={styles.batches} onClick={() => setOpen(expanded ? null : row.groupKey)} type="button">{row.batchCount} batches<ChevronDown size={14} /></button>}</td>
                    <td data-label="Expiry Date">{row.nearestExpiry ? dayLabel(row.nearestExpiry) : row.expiredQuantity ? "Expired" : "—"}</td>
                    <td className={styles.number} data-label="Available Qty"><span>{count(row.availableQuantity)}{row.physicalQuantity !== row.availableQuantity ? <small>of {count(row.physicalQuantity)}</small> : null}</span></td>
                    <td data-label="Stock Status"><span className={styles.badges}>{stockBadges(row).map(([label, tone]) => <span className={pill(tone)} key={label}>{label}</span>)}</span></td>
                  </tr>
                  {expanded && <tr className={styles.detail}><td colSpan={7}><ul>{batches.map((batch, index) => <li key={`${batch.batchNumber}-${index}`}>
                    <strong>{batch.batchNumber}</strong><span>{batch.store}</span><span>Expires {dayLabel(batch.expiryDate)}</span><span>{count(batch.availableQuantity)} available of {count(batch.physicalQuantity)}</span>
                    <span className={styles.badges}>{batch.expired ? <span className={pill("red")}>Expired</span> : null}{batch.near ? <span className={pill("red")}>Near Expiry</span> : null}{batch.low ? <span className={pill("amber")}>Low Stock</span> : null}</span>
                  </li>)}</ul></td></tr>}
                </Fragment>;
              })}</tbody>
            </table> : <table className={`${styles.table} ${loading ? shared.refreshing : ""}`}>
              <thead><tr><th>Manufacturer</th><th className={styles.number}>Medicines</th><th className={styles.number}>Stores</th><th className={styles.number}>Available Qty</th><th className={styles.number}>Total Units</th><th className={styles.number}>Low Stock</th><th className={styles.number}>Near Expiry</th><th className={styles.number}>Out of Stock</th></tr></thead>
              <tbody>{payload.rows.map((row) => <tr key={row.groupKey}>
                <td data-label="Manufacturer"><span className={styles.medicine}><i><Factory size={16} /></i><strong>{row.manufacturerName}</strong></span></td>
                <td className={styles.number} data-label="Medicines">{count(row.medicineCount)}</td>
                <td className={styles.number} data-label="Stores">{count(row.storeCount)}</td>
                <td className={styles.number} data-label="Available Qty">{count(row.availableQuantity)}</td>
                <td className={styles.number} data-label="Total Units">{count(row.physicalQuantity)}</td>
                <td className={styles.number} data-label="Low Stock">{count(row.lowMedicineCount)}</td>
                <td className={styles.number} data-label="Near Expiry">{count(row.nearMedicineCount)}</td>
                <td className={styles.number} data-label="Out of Stock">{count(row.outMedicineCount)}</td>
              </tr>)}</tbody>
            </table>}
          {payload.rows.length > 0 && <>
            <p className={styles.totals}>All matching {noun}: <strong>{count(payload.summary.availableQuantity)}</strong> available of <strong>{count(payload.summary.physicalQuantity)}</strong> units.</p>
            <Pager busy={loading} noun={noun} onPage={(next) => { setPage(next); setOpen(null); }} {...payload.pagination} />
          </>}
        </section>
        <Distribution data={payload.distribution} />
      </div>}
  </div>;
}
