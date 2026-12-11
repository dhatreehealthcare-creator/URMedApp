"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CalendarDays, ChartColumnBig, ChevronRight, Download, IndianRupee, Package, Pill, ReceiptText, RefreshCw, Search, Store } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { SalesChart } from "./admin-dashboard";
import { Pager } from "./admin-store-ledgers";
import { defaultReportDateRange } from "../lib/date-controls";
import shared from "./admin-registrations.module.css";
import styles from "./admin-sales.module.css";

type View = "date" | "medicine";
type Interval = "day" | "week" | "month";
type Row = {
  groupKey: string; activityDate: string; medicineName: string; manufacturerName: string; transactions: number; returnTransactions: number;
  soldQuantity: number; returnedQuantity: number; grossSalesPaise: number; returnedPaise: number; netSalesPaise: number;
};
type Payload = {
  rows: Row[];
  summary: { transactions: number; returnTransactions: number; soldQuantity: number; returnedQuantity: number; grossSalesPaise: number; returnedPaise: number; netSalesPaise: number; netGstPaise: number };
  channels: { onlineTransactions: number; offlineTransactions: number; onlineNetPaise: number; offlineNetPaise: number; storeCount: number };
  trend: { from: string; to: string; netSalesPaise: number }[];
  stores: { id: number; name: string }[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  error?: string;
};

const INTERVALS: [Interval, string, string][] = [["day", "Daily", "day"], ["week", "Weekly", "week"], ["month", "Monthly", "month"]];
const count = (value: number) => Number(value ?? 0).toLocaleString("en-IN");
const money = (paise: number) => `${paise < 0 ? "−" : ""}₹${(Math.abs(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Card figures leave off ".00" so large totals fit. */
const cardMoney = (paise: number) => money(paise).replace(/\.00$/, "");
const dayLabel = (day: string) => new Date(`${day.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

export function AdminSalesReports({ onHome }: { onHome: () => void }) {
  const [initial] = useState(() => defaultReportDateRange());
  const [view, setView] = useState<View>("date");
  const [interval, setTrendInterval] = useState<Interval>("day");
  const [dateFrom, setDateFrom] = useState(initial.dateFrom);
  const [dateTo, setDateTo] = useState(initial.dateTo);
  const [store, setStore] = useState("");
  const [channel, setChannel] = useState("all");
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<{ text: string; failed: boolean } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (typed === query) return;
    const timer = window.setTimeout(() => { setQuery(typed); setPage(1); }, 350);
    return () => window.clearTimeout(timer);
  }, [query, typed]);

  /** The filters, shared by the screen, both views and the download. */
  const filterParameters = useCallback(() => {
    const parameters = new URLSearchParams({ groupBy: view, combine: "1", dateFrom, dateTo, channel });
    // Dates newest first; medicines by what sold most.
    parameters.set("sort", view === "date" ? "date" : "net");
    parameters.set("direction", "desc");
    if (store) parameters.set("vendorId", store);
    if (query.trim()) parameters.set("q", query.trim());
    return parameters;
  }, [channel, dateFrom, dateTo, query, store, view]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = filterParameters();
    parameters.set("details", "1"); parameters.set("interval", interval);
    // The date table sits beside the chart, so it shows fewer rows.
    parameters.set("page", String(page)); parameters.set("pageSize", view === "date" ? "10" : "25");
    try {
      const response = await authenticatedFetch(`/api/admin/reports/sales?${parameters}`, { cache: "no-store" });
      const next = await response.json() as Payload;
      if (!response.ok) throw new Error(next.error || "The sales report could not be loaded");
      if (request === latest.current) setPayload(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "The sales report could not be loaded"); setPayload(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [filterParameters, interval, page, view]);

  useEffect(() => {
    // A half-typed date is not a request.
    if (!dateFrom || !dateTo) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [dateFrom, dateTo, load]);

  const change = (apply: () => void) => { apply(); setPage(1); setExportNote(null); };
  const filtered = Boolean(store || typed || channel !== "all" || dateFrom !== initial.dateFrom || dateTo !== initial.dateTo);
  const reset = () => change(() => { setStore(""); setTyped(""); setQuery(""); setChannel("all"); setDateFrom(initial.dateFrom); setDateTo(initial.dateTo); });

  const exportCsv = async () => {
    setExporting(true); setExportNote(null);
    const parameters = filterParameters();
    parameters.set("format", "csv");
    try {
      const response = await authenticatedFetch(`/api/admin/reports/sales?${parameters}`, { cache: "no-store" });
      if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error || "The export failed");
      const href = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = href; anchor.download = `medby-sales-${view}-wise-${dateFrom}-to-${dateTo}.csv`;
      anchor.click(); URL.revokeObjectURL(href);
      setExportNote({ text: `Exported all ${count(payload?.pagination.total ?? 0)} matching rows. Amounts in the file are in paise.`, failed: false });
    } catch (reason) { setExportNote({ text: reason instanceof Error ? reason.message : "The export failed", failed: true }); }
    finally { setExporting(false); }
  };

  const summary = payload?.summary;
  const channels = payload?.channels;
  const cards = [
    ["green", "Net Sales", summary ? cardMoney(summary.netSalesPaise) : "—", IndianRupee, summary ? `${cardMoney(summary.grossSalesPaise)} sold less ${cardMoney(summary.returnedPaise)} returned` : ""],
    ["blue", "Sales Transactions", summary ? count(summary.transactions) : "—", ReceiptText, channels ? `${count(channels.onlineTransactions)} online orders · ${count(channels.offlineTransactions)} counter sales` : ""],
    ["green", "Units Sold", summary ? count(summary.soldQuantity) : "—", Package, summary ? `${count(summary.returnedQuantity)} units returned` : ""],
    ["amber", "Stores", channels ? count(channels.storeCount) : "—", Store, "With sales in this period"],
  ] as const;
  const per = INTERVALS.find(([key]) => key === interval)![2];
  const points = payload?.trend.map((point) => ({
    day: point.from, netSalesPaise: point.netSalesPaise,
    title: point.from === point.to ? dayLabel(point.from) : `${dayLabel(point.from)} – ${dayLabel(point.to)}`,
  })) ?? [];
  const noun = view === "date" ? "days with sales" : "medicines";

  return <div className={shared.screen}>
    <nav aria-label="Breadcrumb" className={shared.breadcrumb}>
      <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} /><span aria-current="page">Sales Reports</span>
    </nav>
    <header><h1>Sales Reports</h1><p>View sales by date and medicine.</p></header>

    <div aria-label="Report type" className={shared.tabs} role="group">
      <button aria-pressed={view === "date"} onClick={() => change(() => { setView("date"); setPayload(null); })} type="button"><CalendarDays size={18} />Date-wise</button>
      <button aria-pressed={view === "medicine"} onClick={() => change(() => { setView("medicine"); setPayload(null); })} type="button"><Pill size={18} />Medicine-wise</button>
    </div>

    <div className={`${shared.cards} ${styles.cards}`}>
      {cards.map(([tone, label, value, Icon, note]) => <article className={shared[tone]} key={label}>
        <span><Icon size={28} /></span>
        <div><strong>{value}</strong><p>{label}</p><small>{note}</small></div>
      </article>)}
    </div>

    <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); setQuery(typed); setPage(1); }} role="search">
      <label className={shared.field}><span>From</span><input max={dateTo || undefined} onChange={(event) => change(() => setDateFrom(event.target.value))} type="date" value={dateFrom} /></label>
      <label className={shared.field}><span>To</span><input min={dateFrom || undefined} onChange={(event) => change(() => setDateTo(event.target.value))} type="date" value={dateTo} /></label>
      <label className={shared.field}><span>Store</span><select onChange={(event) => change(() => setStore(event.target.value))} value={store}><option value="">All Stores</option>{payload?.stores.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className={shared.field}><span>Channel</span><select onChange={(event) => change(() => setChannel(event.target.value))} value={channel}><option value="all">All sales</option><option value="online">Online orders</option><option value="offline">Counter sales</option></select></label>
      <label className={`${shared.search} ${styles.search}`}><Search size={18} /><input aria-label="Search medicine or manufacturer" maxLength={100} onChange={(event) => setTyped(event.target.value)} placeholder="Search medicine by name..." value={typed} /></label>
      <button className={shared.reset} disabled={!filtered} onClick={reset} type="button">Reset</button>
      <button className={styles.export} disabled={exporting || !payload?.pagination.total} onClick={() => void exportCsv()} type="button"><Download size={17} />{exporting ? "Exporting…" : "Export"}</button>
    </form>
    {exportNote && <p className={exportNote.failed ? styles.failed : styles.note} role={exportNote.failed ? "alert" : "status"}>{exportNote.text}</p>}

    {error ? <div className={shared.error} role="alert"><AlertTriangle size={18} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>
      : !payload || !summary ? <p className={shared.message} role="status">Loading the sales report…</p>
      : <div className={view === "date" ? styles.split : styles.stacked}>
        <section className={styles.card}>
          <header className={styles.cardHead}>
            <h2><ChartColumnBig size={20} /> Sales Trend</h2>
            <div aria-label="Group the chart by" className={styles.intervals} role="group">
              {INTERVALS.map(([key, label]) => <button aria-pressed={interval === key} key={key} onClick={() => setTrendInterval(key)} type="button">{label}</button>)}
            </div>
          </header>
          {points.length > 0 && <SalesChart per={per} points={points} />}
          {payload.trend.every((point) => point.netSalesPaise === 0) && <p className={styles.hint}>No completed sales in this period.</p>}
          <p className={styles.hint}>Net sales per {per}. Together the points add up to {money(summary.netSalesPaise)}.</p>
        </section>

        <section aria-busy={loading} className={`${styles.card} ${styles.list}`}>
          <header className={styles.cardHead}><h2>{view === "date" ? <CalendarDays size={20} /> : <Pill size={20} />} {view === "date" ? "Date-wise Sales" : "Medicine-wise Sales"}</h2></header>
          {payload.rows.length === 0 ? <div className={shared.message}><p>{filtered ? "No sales match these filters." : "No completed sales in the last 30 days."}</p>{filtered ? <button className={shared.reset} onClick={reset} type="button">Reset filters</button> : null}</div> : <>
            <table className={`${styles.table} ${loading ? shared.refreshing : ""}`}>
              <thead><tr>
                <th>{view === "date" ? "Date" : "Medicine"}</th>
                {view === "medicine" ? <th>Manufacturer</th> : null}
                <th className={styles.number}>Sales</th><th className={styles.number}>Units Sold</th>
                {view === "medicine" ? <th className={styles.number}>Gross</th> : null}
                <th className={styles.number}>Returns</th><th className={styles.number}>Net Sales</th>
              </tr></thead>
              <tbody>{payload.rows.map((row) => <tr key={row.groupKey}>
                <td data-label={view === "date" ? "Date" : "Medicine"}><strong>{view === "date" ? dayLabel(row.activityDate) : row.medicineName}</strong></td>
                {view === "medicine" ? <td data-label="Manufacturer">{row.manufacturerName}</td> : null}
                <td className={styles.number} data-label="Sales">{count(row.transactions)}</td>
                <td className={styles.number} data-label="Units Sold"><span>{count(row.soldQuantity)}{row.returnedQuantity ? <small>{count(row.returnedQuantity)} returned</small> : null}</span></td>
                {view === "medicine" ? <td className={styles.number} data-label="Gross">{money(row.grossSalesPaise)}</td> : null}
                <td className={styles.number} data-label="Returns">{row.returnedPaise ? `−${money(row.returnedPaise)}` : "—"}</td>
                <td className={styles.number} data-label="Net Sales"><strong>{money(row.netSalesPaise)}</strong></td>
              </tr>)}</tbody>
            </table>
            <p className={styles.hint}>All matching {noun}: <strong>{money(summary.netSalesPaise)}</strong> net, including {money(summary.netGstPaise)} GST. Amounts are after discounts and exclude delivery fees.</p>
            <Pager busy={loading} noun={noun} onPage={setPage} {...payload.pagination} />
          </>}
        </section>
      </div>}
  </div>;
}
