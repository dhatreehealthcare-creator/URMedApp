"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChartPie, CircleCheck, ChevronRight, Download, Eye, Package, RefreshCw, Search, TrendingUp, Truck, X } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { SalesChart } from "./admin-dashboard";
import { Donut } from "./admin-donut";
import { Pager } from "./admin-store-ledgers";
import { defaultReportDateRange } from "../lib/date-controls";
import { workflowStatusLabels } from "../lib/order-workflow";
import { parseStoredTime } from "../lib/india-time";
import shared from "./admin-registrations.module.css";
import report from "./admin-sales.module.css";
import styles from "./admin-home-delivery.module.css";

type Group = "delivered" | "in_transit" | "pending" | "cancelled" | "other";
type Row = {
  orderId: number; orderNumber: string; businessName: string; deliveryMethod: "pharmacy" | "urmed"; deliveryStatus: string; statusGroup: Group;
  paymentMethod: string; paymentStatus: string; deliveryFeePaise: number; orderTotalPaise: number; createdAt: string;
  riderName: string; assignmentStatus: string; assignedAt: string | null; pickedUpAt: string | null; deliveredAt: string | null;
  estimatedDistanceKm: number | null; codCollection?: { status: string; expectedPaise: number; collectedPaise: number } | null;
};
type Payload = {
  rows: Row[];
  summary: { total: number };
  groups: { delivered: number; inTransit: number; pending: number; cancelled: number; other: number };
  trend: { day: string; delivered: number }[];
  stores: { id: number; name: string }[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  error?: string;
};
type TrackingEvent = { status: string; createdAt: string; actorRole: string };

const GROUPS: Record<Group, { label: string; colour: string; pill: string }> = {
  delivered: { label: "Delivered", colour: "#087F5B", pill: styles.deliveredPill! },
  in_transit: { label: "In Transit", colour: "#2A78D6", pill: styles.transitPill! },
  pending: { label: "Pending", colour: "#D99400", pill: styles.pendingPill! },
  cancelled: { label: "Cancelled", colour: "#C83D43", pill: styles.cancelledPill! },
  other: { label: "Other", colour: "#9AA8B6", pill: styles.otherPill! },
};
const STEPS = ["awaiting_confirmation", "pharmacist_review", "confirmed", "packed", "ready_for_pickup", "assigned", "picked_up", "out_for_delivery", "delivery_failed"];
const COLLECTION_LABELS: Record<string, string> = {
  collected_by_rider: "Collected by the rider, not yet handed in",
  remitted_pending_verification: "Handed in, waiting to be verified",
  verified_settled: "Verified",
  settled_with_shortage: "Settled with a shortage",
  vendor_self_collected: "Collected by the pharmacy",
  cancelled_reversed: "Reversed",
};
const count = (value: number) => Number(value ?? 0).toLocaleString("en-IN");
const money = (paise: number) => `₹${(Number(paise ?? 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const stepLabel = (status: string) => workflowStatusLabels[status] ?? status.replaceAll("_", " ");
const words = (value: string) => value ? value.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase()) : "—";
/** Shows the recorded method: normally "online" or "cod", but some records say "upi". */
const modeLabel = (mode: string) => mode === "cod" || mode === "upi" ? mode.toUpperCase() : words(mode);
/** For cash on delivery, "paid" is set by the delivery step, so it is shown as a marking, not as verified money. */
const paymentLabel = (row: Pick<Row, "paymentMethod" | "paymentStatus">) => row.paymentMethod === "cod" && row.paymentStatus === "paid" ? "Marked paid" : words(row.paymentStatus);
const dayLabel = (value: string) => parseStoredTime(value).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const timeLabel = (value: string | null) => value ? parseStoredTime(value).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—";

function Details({ row, onClose }: { row: Row; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [events, setEvents] = useState<TrackingEvent[] | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const response = await authenticatedFetch(`/api/orders/${row.orderId}/tracking`, { cache: "no-store" });
      const result = await response.json() as { events?: TrackingEvent[]; error?: string };
      if (!response.ok) throw new Error(result.error || "The status history could not be loaded");
      setEvents(result.events ?? []);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The status history could not be loaded"); }
  }, [row.orderId]);

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const facts = (list: [string, string][]) => <dl>{list.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}</dl>;
  return <dialog aria-labelledby="deliveryDetailsTitle" className={styles.dialog} onClose={onClose} ref={dialog}>
    <header><h2 id="deliveryDetailsTitle">Order {row.orderNumber}</h2><button aria-label="Close" onClick={onClose} type="button"><X size={18} /></button></header>
    <div className={styles.body}>
      <h3>Order</h3>
      {facts([["Store", row.businessName], ["Placed", timeLabel(row.createdAt)], ["Order amount", money(row.orderTotalPaise)], ["Delivery fee", money(row.deliveryFeePaise)]])}
      <h3>Delivery</h3>
      {facts([
        ["Delivery status", GROUPS[row.statusGroup].label === stepLabel(row.deliveryStatus) ? stepLabel(row.deliveryStatus) : `${GROUPS[row.statusGroup].label} · ${stepLabel(row.deliveryStatus)}`],
        ["Delivered by", row.deliveryMethod === "urmed" ? "Medby rider" : "Pharmacy"],
        ["Rider", row.riderName || "Not assigned"],
        ...(row.assignmentStatus ? [["Assignment", words(row.assignmentStatus)], ["Assigned", timeLabel(row.assignedAt)], ["Picked up", timeLabel(row.pickedUpAt)]] as [string, string][] : []),
        ["Delivered", timeLabel(row.deliveredAt)],
        ["Distance (straight line)", row.estimatedDistanceKm === null ? "Not available" : `About ${row.estimatedDistanceKm} km`],
      ])}
      <h3>Payment</h3>
      {facts([
        ["Payment mode", row.paymentMethod === "cod" ? "Cash on delivery" : modeLabel(row.paymentMethod)],
        ["Recorded payment status", paymentLabel(row)],
        ...(row.paymentMethod === "cod" ? [["Cash collection record", row.codCollection ? `${COLLECTION_LABELS[row.codCollection.status] ?? words(row.codCollection.status)}: ${money(row.codCollection.collectedPaise)} of ${money(row.codCollection.expectedPaise)}` : "None"]] as [string, string][] : []),
      ])}
      {row.paymentMethod === "cod" && <p className={styles.warning}><AlertTriangle size={16} /><span>A cash-on-delivery order is marked paid by the delivery step itself. Only a verified cash record shows the money was received.</span></p>}
      <h3>Status history</h3>
      {error ? <div className={shared.error} role="alert"><AlertTriangle size={16} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>
        : !events ? <p role="status">Loading the history…</p>
        : events.length === 0 ? <p>No status changes are recorded for this order.</p>
        : <ol>{events.map((event, index) => <li key={`${event.createdAt}-${index}`}><strong>{stepLabel(event.status)}</strong><small>{timeLabel(event.createdAt)} · {words(event.actorRole)}</small></li>)}</ol>}
    </div>
  </dialog>;
}

export function AdminHomeDelivery({ onHome, initialQuery = "" }: { onHome: () => void; initialQuery?: string }) {
  const [initial] = useState(() => defaultReportDateRange());
  const [dateFrom, setDateFrom] = useState(initial.dateFrom);
  const [dateTo, setDateTo] = useState(initial.dateTo);
  const [store, setStore] = useState("");
  // "group:…" is one of the four cards; "step:…" is an exact delivery status.
  const [status, setStatus] = useState("");
  const [payment, setPayment] = useState("all");
  const [typed, setTyped] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [page, setPage] = useState(1);
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<Row | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<{ text: string; failed: boolean } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (typed === query) return;
    const timer = window.setTimeout(() => { setQuery(typed); setPage(1); }, 350);
    return () => window.clearTimeout(timer);
  }, [query, typed]);

  /** The filters, shared by the screen and the download. */
  const filterParameters = useCallback(() => {
    const parameters = new URLSearchParams({ dateFrom, dateTo, cod: payment, sort: "date", direction: "desc" });
    if (store) parameters.set("vendorId", store);
    const [kind, value] = status.split(":");
    if (value) parameters.set(kind === "group" ? "group" : "status", value);
    if (query.trim()) parameters.set("q", query.trim());
    return parameters;
  }, [dateFrom, dateTo, payment, query, status, store]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = filterParameters();
    parameters.set("details", "1"); parameters.set("page", String(page)); parameters.set("pageSize", "10");
    try {
      const response = await authenticatedFetch(`/api/admin/reports/home-delivery?${parameters}`, { cache: "no-store" });
      const next = await response.json() as Payload;
      if (!response.ok) throw new Error(next.error || "The delivery report could not be loaded");
      if (request === latest.current) setPayload(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "The delivery report could not be loaded"); setPayload(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [filterParameters, page]);

  useEffect(() => {
    // A half-typed date is not a request.
    if (!dateFrom || !dateTo) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [dateFrom, dateTo, load]);

  const change = (apply: () => void) => { apply(); setPage(1); setExportNote(null); };
  const filtered = Boolean(store || status || typed || payment !== "all" || dateFrom !== initial.dateFrom || dateTo !== initial.dateTo);
  const reset = () => change(() => { setStore(""); setStatus(""); setTyped(""); setQuery(""); setPayment("all"); setDateFrom(initial.dateFrom); setDateTo(initial.dateTo); });

  const exportCsv = async () => {
    setExporting(true); setExportNote(null);
    const parameters = filterParameters();
    parameters.set("format", "csv");
    try {
      const response = await authenticatedFetch(`/api/admin/reports/home-delivery?${parameters}`, { cache: "no-store" });
      if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error || "The export failed");
      const href = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = href; anchor.download = `medby-home-delivery-${dateFrom}-to-${dateTo}.csv`;
      anchor.click(); URL.revokeObjectURL(href);
      setExportNote({ text: `Exported all ${count(payload?.pagination.total ?? 0)} matching deliveries. Amounts in the file are in paise.`, failed: false });
    } catch (reason) { setExportNote({ text: reason instanceof Error ? reason.message : "The export failed", failed: true }); }
    finally { setExporting(false); }
  };

  const groups = payload?.groups;
  const total = payload?.summary.total ?? 0;
  const cards = [
    ["green", "Total Deliveries", payload ? count(total) : "—", Truck, groups ? `Includes ${count(groups.cancelled)} cancelled${groups.other ? ` and ${count(groups.other)} other` : ""}` : ""],
    ["green", "Delivered", groups ? count(groups.delivered) : "—", CircleCheck, "Marked delivered"],
    ["blue", "In Transit", groups ? count(groups.inTransit) : "—", Truck, "Picked up or out for delivery"],
    ["amber", "Pending", groups ? count(groups.pending) : "—", Package, "Not yet picked up"],
  ] as const;
  const slices = groups ? ([["delivered", groups.delivered], ["in_transit", groups.inTransit], ["pending", groups.pending], ["cancelled", groups.cancelled], ["other", groups.other]] as const)
    .filter(([, value]) => value > 0)
    .map(([key, value]) => ({ label: GROUPS[key].label, value, colour: GROUPS[key].colour, detail: `${count(value)} ${value === 1 ? "delivery" : "deliveries"}` })) : [];
  const points = payload?.trend.map((point) => ({ day: point.day, netSalesPaise: point.delivered })) ?? [];

  return <div className={shared.screen}>
    <nav aria-label="Breadcrumb" className={shared.breadcrumb}>
      <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} /><span aria-current="page">Home Delivery</span>
    </nav>
    <header><h1>Home Delivery Report</h1><p>Review home delivery orders and delivery status.</p></header>

    <div className={`${shared.cards} ${report.cards}`}>
      {cards.map(([tone, label, value, Icon, note]) => <article className={shared[tone]} key={label}>
        <span><Icon size={28} /></span>
        <div><strong>{value}</strong><p>{label}</p><small>{note}</small></div>
      </article>)}
    </div>

    <form className={`${report.filters} ${styles.filters}`} onSubmit={(event) => { event.preventDefault(); setQuery(typed); setPage(1); }} role="search">
      <label className={shared.field}><span>From</span><input max={dateTo || undefined} onChange={(event) => change(() => setDateFrom(event.target.value))} type="date" value={dateFrom} /></label>
      <label className={shared.field}><span>To</span><input min={dateFrom || undefined} onChange={(event) => change(() => setDateTo(event.target.value))} type="date" value={dateTo} /></label>
      <label className={shared.field}><span>Store</span><select onChange={(event) => change(() => setStore(event.target.value))} value={store}><option value="">All Stores</option>{payload?.stores.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className={shared.field}><span>Delivery Status</span><select onChange={(event) => change(() => setStatus(event.target.value))} value={status}>
        <option value="">All Status</option>
        {(["delivered", "in_transit", "pending", "cancelled"] as const).map((key) => <option key={key} value={`group:${key}`}>{GROUPS[key].label}</option>)}
        <optgroup label="Exact step">{STEPS.map((step) => <option key={step} value={`step:${step}`}>{stepLabel(step)}</option>)}</optgroup>
      </select></label>
      <label className={shared.field}><span>Payment Mode</span><select onChange={(event) => change(() => setPayment(event.target.value))} value={payment}><option value="all">All Payment Modes</option><option value="prepaid">Online / UPI</option><option value="cod">COD</option><option value="paid">COD, marked paid</option><option value="due">COD, not marked paid</option></select></label>
      <label className={`${shared.search} ${styles.search}`}><Search size={18} /><input aria-label="Search by order ID, store or rider" maxLength={100} onChange={(event) => setTyped(event.target.value)} placeholder="Search order ID, store or rider..." value={typed} /></label>
      <button className={shared.reset} disabled={!filtered} onClick={reset} type="button">Reset</button>
      <button className={report.export} disabled={exporting || !payload?.pagination.total} onClick={() => void exportCsv()} type="button"><Download size={17} />{exporting ? "Exporting…" : "Export"}</button>
    </form>
    {exportNote && <p className={exportNote.failed ? report.failed : report.note} role={exportNote.failed ? "alert" : "status"}>{exportNote.text}</p>}

    {error ? <div className={shared.error} role="alert"><AlertTriangle size={18} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>
      : !payload || !groups ? <p className={shared.message} role="status">Loading the delivery report…</p>
      : <div className={styles.layout}>
        <section aria-busy={loading} aria-label="Home delivery orders" className={`${report.card} ${report.list}`}>
          {payload.rows.length === 0 ? <div className={shared.message}><p>{filtered ? "No deliveries match these filters." : "No home delivery orders in the last 30 days."}</p>{filtered ? <button className={shared.reset} onClick={reset} type="button">Reset filters</button> : null}</div> : <>
            <table className={`${report.table} ${styles.table} ${loading ? shared.refreshing : ""}`}>
              <thead><tr><th>Order ID</th><th>Store</th><th>Order Date</th><th>Delivery Status</th><th>Payment</th><th className={report.number}>Amount</th><th><span className={styles.actionsHead}>Actions</span></th></tr></thead>
              <tbody>{payload.rows.map((row) => <tr key={row.orderId}>
                <td data-label="Order ID"><strong className={styles.order}><Package size={15} />{row.orderNumber}</strong></td>
                <td data-label="Store">{row.businessName}</td>
                <td className={styles.date} data-label="Order Date">{dayLabel(row.createdAt)}</td>
                <td data-label="Delivery Status"><span className={styles.status}><span className={`${shared.pill} ${GROUPS[row.statusGroup].pill}`}>{GROUPS[row.statusGroup].label}</span>{row.statusGroup === "pending" || row.statusGroup === "in_transit" ? <small>{stepLabel(row.deliveryStatus)}</small> : null}</span></td>
                <td data-label="Payment"><span>{modeLabel(row.paymentMethod)}<small>{paymentLabel(row)}</small></span></td>
                <td className={report.number} data-label="Amount"><strong>{money(row.orderTotalPaise)}</strong></td>
                <td data-label="Actions"><button aria-label={`View order ${row.orderNumber}`} className={styles.view} onClick={() => setOpened(row)} type="button"><Eye size={17} /></button></td>
              </tr>)}</tbody>
            </table>
            <p className={report.hint}>Payment shows what is recorded on the order. &ldquo;Marked paid&rdquo; on cash on delivery does not mean the money has been verified.</p>
            <Pager busy={loading} noun="deliveries" onPage={setPage} {...payload.pagination} />
          </>}
        </section>

        <div className={styles.charts}>
          <section className={report.card}>
            <header className={report.cardHead}><h2><ChartPie size={20} /> Delivery Status Overview</h2></header>
            {total > 0 ? <Donut caption={total === 1 ? "Delivery" : "Deliveries"} centre={count(total)} slices={slices} total={total} /> : <p className={report.hint}>No deliveries in this period.</p>}
          </section>
          <section className={report.card}>
            <header className={report.cardHead}><h2><TrendingUp size={20} /> Delivery Performance Trend</h2></header>
            {points.length > 0 && <SalesChart measure="Delivered orders" points={points} unit="count" />}
            <p className={report.hint}>{groups.delivered ? `Delivered orders, by the day they were placed. Together the points add up to ${count(groups.delivered)}.` : "No delivered orders in this period."}</p>
          </section>
        </div>
      </div>}

    {opened && <Details key={opened.orderId} onClose={() => setOpened(null)} row={opened} />}
  </div>;
}
