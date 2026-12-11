"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CalendarDays, ChartColumnBig, ChevronRight, ChartPie, Download, FileText, Layers, List, Plus, RefreshCw, Search, Store, TrendingUp, Wallet, X } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { SalesChart } from "./admin-dashboard";
import { Pager } from "./admin-store-ledgers";
import { defaultReportDateRange, istDateString } from "../lib/date-controls";
import shared from "./admin-registrations.module.css";
import report from "./admin-sales.module.css";
import styles from "./admin-expenses.module.css";

type View = "entry" | "head" | "store";
type Interval = "day" | "week" | "month";
type Row = {
  groupKey: string; label: string; expenseDate: string; expenseHead: string; businessName: string; purpose: string;
  paymentMode: string; referenceNumber: string; entryCount: number; amountPaise: number;
};
type Month = { dateFrom: string; dateTo: string; amountPaise: number };
type Payload = {
  rows: Row[];
  summary: { entryCount: number; amountPaise: number };
  months: { current: Month; previous: Month };
  trend: { from: string; to: string; amountPaise: number }[];
  byHead: { expenseHead: string; amountPaise: number; entryCount: number }[];
  heads: string[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  error?: string;
};

const VIEWS: [View, string, typeof List, string][] = [["entry", "Date-wise", CalendarDays, "expenses"], ["head", "Head-wise", Layers, "expense heads"], ["store", "Store-wise", Store, "stores"]];
const INTERVALS: [Interval, string][] = [["day", "Daily"], ["week", "Weekly"], ["month", "Monthly"]];
/** The payment modes the expense form records. */
const PAYMENT_MODES = ["Bank transfer", "UPI", "Cash"];
/** Largest heads get their own colour; the rest share grey and are all listed in the Head-wise view. */
const SLICE_COLOURS = ["#087F5B", "#2A78D6", "#D99400", "#6B4FBB"];
const REST_COLOUR = "#9AA8B6";
const count = (value: number) => Number(value ?? 0).toLocaleString("en-IN");
const money = (paise: number) => `₹${(Number(paise ?? 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Card figures leave off ".00" so large totals fit. */
const cardMoney = (paise: number) => money(paise).replace(/\.00$/, "");
const share = (part: number, whole: number) => `${(whole ? (Number(part) * 100) / whole : 0).toFixed(1)}%`;
const dayLabel = (day: string) => new Date(`${day.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const monthLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

function HeadChart({ heads, total }: { heads: Payload["byHead"]; total: number }) {
  const slices = heads.slice(0, SLICE_COLOURS.length).map((head, index) => ({ label: head.expenseHead, amountPaise: head.amountPaise, colour: SLICE_COLOURS[index]! }));
  const rest = heads.slice(SLICE_COLOURS.length);
  if (rest.length) slices.push({ label: `${rest.length} other ${rest.length === 1 ? "head" : "heads"}`, amountPaise: rest.reduce((sum, head) => sum + head.amountPaise, 0), colour: REST_COLOUR });
  // Each ring segment starts where the ones before it end; the circle's length is 100.
  const starts = slices.map((_, index) => slices.slice(0, index).reduce((sum, slice) => sum + (slice.amountPaise * 100) / total, 0));
  return <div className={styles.donut}>
    <div className={styles.ring}>
      <svg aria-hidden="true" viewBox="0 0 42 42">
        {slices.map((slice, index) => {
          const length = (slice.amountPaise * 100) / total;
          const drawn = Math.max(0.2, length - (slices.length > 1 ? 0.6 : 0));
          return <circle cx="21" cy="21" fill="none" key={slice.label} r="15.9155" stroke={slice.colour} strokeDasharray={`${drawn} ${100 - drawn}`} strokeDashoffset={25 - starts[index]!} strokeWidth="7" />;
        })}
      </svg>
      <div><strong>{cardMoney(total)}</strong><small>Selected period</small></div>
    </div>
    <ul>
      {slices.map((slice) => <li key={slice.label}><i style={{ background: slice.colour }} /><span>{slice.label}<small>{money(slice.amountPaise)}</small></span><strong>{share(slice.amountPaise, total)}</strong></li>)}
    </ul>
  </div>;
}

function AddExpense({ heads, onClose, onSaved }: { heads: string[]; onClose: () => void; onSaved: (date: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // A ref, because a second click can arrive before the button has been redrawn as disabled.
  const sending = useRef(false);
  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setSaving(true); setError("");
    try {
      const response = await authenticatedFetch("/api/admin/operations", { method: "POST", body: JSON.stringify({ action: "expense", ...values }) });
      const result = await response.json() as { error?: string };
      if (!response.ok) { setError(result.error || "The expense could not be saved"); setSaving(false); sending.current = false; return; }
      onSaved(String(values.expenseDate));
    } catch {
      // The request may have reached the server, and a second post would record the money twice.
      setError("No answer from the server. Check the expense list before trying again, so it is not recorded twice.");
      setSaving(false); sending.current = false;
    }
  };

  return <dialog aria-labelledby="addExpenseTitle" className={styles.dialog} onCancel={(event) => { if (saving) event.preventDefault(); }} onClose={onClose} ref={dialog}>
    <form onSubmit={(event) => void submit(event)}>
      <header><h2 id="addExpenseTitle">Add Expense</h2><button aria-label="Close" disabled={saving} onClick={onClose} type="button"><X size={18} /></button></header>
      <label className={shared.field}><span>Purpose</span><input maxLength={200} name="purpose" required /></label>
      <label className={shared.field}><span>Expense head</span><input list="expenseHeads" maxLength={100} name="expenseHead" required /></label>
      <datalist id="expenseHeads">{heads.map((head) => <option key={head} value={head} />)}</datalist>
      <label className={shared.field}><span>Amount (₹)</span><input inputMode="decimal" min="0.01" name="amount" required step="0.01" type="number" /></label>
      <label className={shared.field}><span>Date</span><input defaultValue={istDateString()} name="expenseDate" required type="date" /></label>
      <label className={shared.field}><span>Payment mode</span><select name="paymentMode">{PAYMENT_MODES.map((mode) => <option key={mode}>{mode}</option>)}</select></label>
      <p>The expense is posted to the ledger with an audit record. It cannot be edited or deleted afterwards.</p>
      {error && <p className={report.failed} role="alert">{error}</p>}
      <footer>
        <button className={shared.reset} disabled={saving} onClick={onClose} type="button">Cancel</button>
        <button className={report.export} disabled={saving} type="submit">{saving ? "Saving…" : "Save Expense"}</button>
      </footer>
    </form>
  </dialog>;
}

export function AdminExpenses({ onHome }: { onHome: () => void }) {
  const [initial] = useState(() => defaultReportDateRange());
  const [view, setView] = useState<View>("entry");
  const [interval, setTrendInterval] = useState<Interval>("day");
  const [dateFrom, setDateFrom] = useState(initial.dateFrom);
  const [dateTo, setDateTo] = useState(initial.dateTo);
  const [head, setHead] = useState("");
  const [payment, setPayment] = useState("all");
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [saved, setSaved] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<{ text: string; failed: boolean } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (typed === query) return;
    const timer = window.setTimeout(() => { setQuery(typed); setPage(1); }, 350);
    return () => window.clearTimeout(timer);
  }, [query, typed]);

  /** The filters, shared by the screen, every view and the download. */
  const filterParameters = useCallback(() => {
    const parameters = new URLSearchParams({ groupBy: view, dateFrom, dateTo, payment });
    // Entries newest first; heads and stores by what cost most.
    parameters.set("sort", view === "entry" ? "date" : "amount");
    parameters.set("direction", "desc");
    if (head) parameters.set("head", head);
    if (query.trim()) parameters.set("q", query.trim());
    return parameters;
  }, [dateFrom, dateTo, head, payment, query, view]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = filterParameters();
    parameters.set("details", "1"); parameters.set("interval", interval);
    parameters.set("page", String(page)); parameters.set("pageSize", "10");
    try {
      const response = await authenticatedFetch(`/api/admin/reports/expenses?${parameters}`, { cache: "no-store" });
      const next = await response.json() as Payload;
      if (!response.ok) throw new Error(next.error || "The expense report could not be loaded");
      if (request === latest.current) setPayload(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "The expense report could not be loaded"); setPayload(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [filterParameters, interval, page]);

  useEffect(() => {
    // A half-typed date is not a request.
    if (!dateFrom || !dateTo) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [dateFrom, dateTo, load]);

  const change = (apply: () => void) => { apply(); setPage(1); setExportNote(null); setSaved(""); };
  const filtered = Boolean(head || typed || payment !== "all" || dateFrom !== initial.dateFrom || dateTo !== initial.dateTo);
  const reset = () => change(() => { setHead(""); setTyped(""); setQuery(""); setPayment("all"); setDateFrom(initial.dateFrom); setDateTo(initial.dateTo); });

  const exportCsv = async () => {
    setExporting(true); setExportNote(null);
    const parameters = filterParameters();
    parameters.set("format", "csv");
    try {
      const response = await authenticatedFetch(`/api/admin/reports/expenses?${parameters}`, { cache: "no-store" });
      if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error || "The export failed");
      const href = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = href; anchor.download = `medby-expenses-${view === "entry" ? "date" : view}-wise-${dateFrom}-to-${dateTo}.csv`;
      anchor.click(); URL.revokeObjectURL(href);
      setExportNote({ text: `Exported all ${count(payload?.pagination.total ?? 0)} matching rows. Amounts in the file are in paise.`, failed: false });
    } catch (reason) { setExportNote({ text: reason instanceof Error ? reason.message : "The export failed", failed: true }); }
    finally { setExporting(false); }
  };

  const onSaved = (date: string) => {
    setAdding(false); setPage(1); setExportNote(null);
    setSaved(date >= dateFrom && date <= dateTo ? "Expense saved." : `Expense saved. It is dated ${dayLabel(date)}, outside the dates shown.`);
    void load();
  };

  const summary = payload?.summary;
  const months = payload?.months;
  const total = Number(summary?.amountPaise ?? 0);
  const cards = [
    ["blue", "Total Expenses", summary ? cardMoney(total) : "—", Wallet, summary ? `${count(summary.entryCount)} expenses in the selected dates` : ""],
    ["green", "This Month", months ? cardMoney(months.current.amountPaise) : "—", Layers, months ? monthLabel(months.current.dateFrom) : ""],
    ["amber", "Last Month", months ? cardMoney(months.previous.amountPaise) : "—", TrendingUp, months ? monthLabel(months.previous.dateFrom) : ""],
    ["red", "Expense Heads", payload ? count(payload.byHead.length) : "—", List, "Used in the selected dates"],
  ] as const;
  const per = interval;
  const points = payload?.trend.map((point) => ({
    day: point.from, netSalesPaise: point.amountPaise,
    title: point.from === point.to ? dayLabel(point.from) : `${dayLabel(point.from)} – ${dayLabel(point.to)}`,
  })) ?? [];
  const [, viewName, ViewIcon, noun] = VIEWS.find(([key]) => key === view)!;

  return <div className={shared.screen}>
    <nav aria-label="Breadcrumb" className={shared.breadcrumb}>
      <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} /><span aria-current="page">Expenses</span>
    </nav>
    <header className={styles.title}>
      <div><h1>Expenses</h1><p>Track and review expenses by date and expense head.</p></div>
      <button className={report.export} onClick={() => { setSaved(""); setAdding(true); }} type="button"><Plus size={18} />Add Expense</button>
    </header>
    {saved && <p className={shared.success} role="status">{saved}</p>}

    <div className={`${shared.cards} ${report.cards}`}>
      {cards.map(([tone, label, value, Icon, note]) => <article className={shared[tone]} key={label}>
        <span><Icon size={28} /></span>
        <div><strong>{value}</strong><p>{label}</p><small>{note}</small></div>
      </article>)}
    </div>

    <form className={report.filters} onSubmit={(event) => { event.preventDefault(); setQuery(typed); setPage(1); }} role="search">
      <label className={shared.field}><span>From</span><input max={dateTo || undefined} onChange={(event) => change(() => setDateFrom(event.target.value))} type="date" value={dateFrom} /></label>
      <label className={shared.field}><span>To</span><input min={dateFrom || undefined} onChange={(event) => change(() => setDateTo(event.target.value))} type="date" value={dateTo} /></label>
      <label className={shared.field}><span>Expense Head</span><select onChange={(event) => change(() => setHead(event.target.value))} value={head}><option value="">All Expense Heads</option>{payload?.heads.map((item) => <option key={item} value={item}>{item}</option>)}{head && !payload?.heads.includes(head) ? <option value={head}>{head}</option> : null}</select></label>
      <label className={shared.field}><span>Payment Mode</span><select onChange={(event) => change(() => setPayment(event.target.value))} value={payment}><option value="all">All Payment Modes</option><option value="bank">Bank transfer</option><option value="upi">UPI</option><option value="cash">Cash</option><option value="card">Card</option><option value="other">Other</option></select></label>
      <label className={`${shared.search} ${report.search}`}><Search size={18} /><input aria-label="Search by purpose or reference" maxLength={100} onChange={(event) => setTyped(event.target.value)} placeholder="Search by purpose or reference..." value={typed} /></label>
      <button className={shared.reset} disabled={!filtered} onClick={reset} type="button">Reset</button>
      <button className={report.export} disabled={exporting || !payload?.pagination.total} onClick={() => void exportCsv()} type="button"><Download size={17} />{exporting ? "Exporting…" : "Export"}</button>
    </form>
    {exportNote && <p className={exportNote.failed ? report.failed : report.note} role={exportNote.failed ? "alert" : "status"}>{exportNote.text}</p>}

    <div aria-label="Report type" className={`${shared.tabs} ${styles.views}`} role="group">
      {VIEWS.map(([key, label, Icon]) => <button aria-pressed={view === key} key={key} onClick={() => { if (key !== view) change(() => { setView(key); setPayload(null); }); }} type="button"><Icon size={18} />{label}</button>)}
    </div>

    {error ? <div className={shared.error} role="alert"><AlertTriangle size={18} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>
      : !payload || !summary ? <p className={shared.message} role="status">Loading the expense report…</p>
      : <div className={styles.layout}>
        <section aria-busy={loading} className={`${report.card} ${report.list}`}>
          <header className={report.cardHead}><h2><ViewIcon size={20} /> {viewName} Expenses</h2></header>
          {payload.rows.length === 0 ? <div className={shared.message}><p>{filtered ? "No expenses match these filters." : "No expenses recorded in the last 30 days."}</p>{filtered ? <button className={shared.reset} onClick={reset} type="button">Reset filters</button> : null}</div> : <>
            <table className={`${report.table} ${loading ? shared.refreshing : ""}`}>
              <thead>{view === "entry"
                ? <tr><th>Purpose</th><th>Expense Head</th><th className={report.number}>Amount</th><th>Date</th><th>Payment Mode</th></tr>
                : <tr><th>{view === "head" ? "Expense Head" : "Store"}</th><th className={report.number}>Expenses</th><th className={report.number}>Share</th><th className={report.number}>Amount</th></tr>}</thead>
              <tbody>{payload.rows.map((row) => view === "entry"
                ? <tr key={row.groupKey}>
                  <td data-label="Purpose"><div className={styles.purpose}><FileText size={17} /><span><strong>{row.purpose}</strong>{row.referenceNumber ? <small>Ref {row.referenceNumber}</small> : null}{row.businessName !== "Platform / unallocated" ? <small>{row.businessName}</small> : null}</span></div></td>
                  <td data-label="Expense Head">{row.expenseHead}</td>
                  <td className={report.number} data-label="Amount"><strong>{money(row.amountPaise)}</strong></td>
                  <td className={styles.date} data-label="Date">{dayLabel(row.expenseDate)}</td>
                  <td data-label="Payment Mode">{row.paymentMode}</td>
                </tr>
                : <tr key={row.groupKey}>
                  <td data-label={view === "head" ? "Expense Head" : "Store"}><strong>{row.label}</strong></td>
                  <td className={report.number} data-label="Expenses">{count(row.entryCount)}</td>
                  <td className={report.number} data-label="Share">{share(row.amountPaise, total)}</td>
                  <td className={report.number} data-label="Amount"><strong>{money(row.amountPaise)}</strong></td>
                </tr>)}</tbody>
            </table>
            <p className={report.hint}>All matching expenses: <strong>{money(total)}</strong>.</p>
            <Pager busy={loading} noun={noun} onPage={setPage} {...payload.pagination} />
          </>}
        </section>

        <div className={styles.charts}>
          <section className={report.card}>
            <header className={report.cardHead}>
              <h2><ChartColumnBig size={20} /> Expense Trend</h2>
              <div aria-label="Group the chart by" className={report.intervals} role="group">
                {INTERVALS.map(([key, label]) => <button aria-pressed={interval === key} key={key} onClick={() => setTrendInterval(key)} type="button">{label}</button>)}
              </div>
            </header>
            {points.length > 0 && <SalesChart measure="Expenses" per={per} points={points} />}
            <p className={report.hint}>{total ? `Expenses per ${per}. Together the points add up to ${money(total)}.` : "No expenses in this period."}</p>
          </section>
          <section className={report.card}>
            <header className={report.cardHead}><h2><ChartPie size={20} /> Expenses by Head</h2></header>
            {total > 0 ? <HeadChart heads={payload.byHead} total={total} /> : <p className={report.hint}>No expenses in this period.</p>}
          </section>
        </div>
      </div>}

    {adding && <AddExpense heads={payload?.heads ?? []} onClose={() => setAdding(false)} onSaved={onSaved} />}
  </div>;
}
