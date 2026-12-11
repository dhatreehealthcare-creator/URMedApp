"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, Calendar, ChevronLeft, ChevronRight, ChevronDown, Download, FileText, Package, PlusSquare, RotateCcw, Search, Store } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { workflowStatusLabels } from "../lib/order-workflow";
import { parseStoredTime } from "../lib/india-time";

export type OrderRowKind = "online" | "offline";
export type OrderListRow = {
  kind: OrderRowKind; id: number; number: string; customerName: string; customerPhone: string; createdAt: string; totalPaise: number;
  orderStatus: string; deliveryStatus: string; prescriptionStatus: string; prescriptionDocs: number; paymentStatus: string; paymentMode: string;
};
type ListPayload = {
  rows: OrderListRow[];
  counts: { all: number; online: number; offline: number };
  chips: Record<string, number>;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

const TABS = [["all", "All Orders", "All Orders"], ["online", "Online Orders", "Online"], ["offline", "Offline Sales", "Offline"]] as const;
const CHIPS: { key: string; label: string; count: string; tone: string }[] = [
  { key: "all", label: "All", count: "all", tone: "all" },
  { key: "rx_pending", label: "Prescription Review", count: "rxPending", tone: "rx" },
  { key: "rx_clarification", label: "Needs Clarification", count: "rxClarification", tone: "warn" },
  { key: "rx_approved", label: "Approved", count: "rxApproved", tone: "ok" },
  { key: "rx_rejected", label: "Rejected", count: "rxRejected", tone: "bad" },
  { key: "packed", label: "Packed", count: "packed", tone: "info" },
  { key: "out_for_delivery", label: "Out for Delivery", count: "outForDelivery", tone: "warn" },
  { key: "delivered", label: "Delivered", count: "delivered", tone: "ok" },
];
const ORDER_STATUSES = [["all", "All Status"], ["awaiting_payment", "Awaiting Payment"], ["placed", "Placed"], ["confirmed", "Confirmed"], ["accepted", "Accepted"], ["processing", "Processing"], ["completed", "Completed"], ["cancelled", "Cancelled"]] as const;

const inr = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 }).format(paise / 100);
const dateOf = (iso: string) => parseStoredTime(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const timeOf = (iso: string) => parseStoredTime(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

function statusOf(row: OrderListRow): { label: string; tone: string } {
  if (row.kind === "offline") return { label: "Completed", tone: "ok" };
  if (row.orderStatus === "cancelled" || row.deliveryStatus === "cancelled") return { label: "Cancelled", tone: "bad" };
  const label = workflowStatusLabels[row.deliveryStatus] ?? row.deliveryStatus.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  const tone = row.deliveryStatus === "delivery_failed" ? "bad" : row.deliveryStatus === "delivered" ? "ok" : row.deliveryStatus === "packed" ? "info" : row.deliveryStatus === "out_for_delivery" ? "warn" : row.deliveryStatus === "pharmacist_review" ? "rx" : "neutral";
  return { label, tone };
}
function rxBadge(row: OrderListRow): { label: string; tone: string } | null {
  switch (row.prescriptionStatus) {
    case "pending_review": return { label: "Prescription Review", tone: "rx" };
    case "clarification_required": return { label: "Needs Clarification", tone: "warn" };
    case "approved": return { label: "Rx Approved", tone: "ok" };
    case "rejected": return { label: "Rx Rejected", tone: "bad" };
    default: return null;
  }
}
function pageWindow(page: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const set = new Set([1, total, page - 1, page, page + 1]);
  const pages = [...set].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | "…")[] = [];
  pages.forEach((n, i) => { if (i && n - pages[i - 1] > 1) out.push("…"); out.push(n); });
  return out;
}

export function VendorOrdersScreen({ onViewOrder, onCreateOfflineSale, onViewOfflineSale }: {
  onViewOrder: (orderId: number, tab?: "details" | "prescription") => void;
  onCreateOfflineSale: () => void;
  onViewOfflineSale: () => void;
}) {
  const [type, setType] = useState<"all" | "online" | "offline">("all");
  const [chip, setChip] = useState("all");
  const [orderStatus, setOrderStatus] = useState("all");
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ListPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"" | "denied" | "failed">("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [version, setVersion] = useState(0);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const params = useCallback((extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ type, filter: chip, orderStatus, page: String(page), pageSize: "20", ...extra });
    if (query) p.set("q", query);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    return p;
  }, [type, chip, orderStatus, page, query, from, to]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void (async () => {
      try {
        const response = await authenticatedFetch(`/api/vendor/orders/unified?${params()}`, { cache: "no-store", signal: controller.signal });
        if (response.status === 401 || response.status === 403) { setError("denied"); return; }
        if (!response.ok) throw new Error("failed");
        setData(await response.json() as ListPayload);
      } catch (reason) {
        if ((reason as Error).name !== "AbortError") setError("failed");
      } finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [params, version]);

  const changeFilter = (apply: () => void) => { apply(); setPage(1); };
  const onSearchInput = (value: string) => {
    setQueryInput(value);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => { setQuery(value.trim()); setPage(1); }, 350);
  };
  const reset = () => { setType("all"); setChip("all"); setOrderStatus("all"); setQueryInput(""); setQuery(""); setFrom(""); setTo(""); setPage(1); };
  const dirty = type !== "all" || chip !== "all" || orderStatus !== "all" || query || from || to;

  const exportCsv = async () => {
    setExporting(true); setExportError("");
    try {
      const response = await authenticatedFetch(`/api/vendor/orders/unified?${params({ format: "csv" })}`, { cache: "no-store" });
      if (!response.ok) throw new Error("export");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = "medby-orders.csv"; document.body.appendChild(link); link.click(); link.remove();
      URL.revokeObjectURL(url);
    } catch { setExportError("Export failed. Please try again."); } finally { setExporting(false); }
  };

  const open = (row: OrderListRow, tab?: "details" | "prescription") => (row.kind === "online" ? onViewOrder(row.id, tab) : onViewOfflineSale());
  const rows = data?.rows ?? [];
  const pagination = data?.pagination;
  const showFrom = pagination && pagination.total ? (pagination.page - 1) * pagination.pageSize + 1 : 0;
  const showTo = pagination ? Math.min(pagination.total, pagination.page * pagination.pageSize) : 0;

  return <div className="vo-wrap">
    <div className="vo-head">
      <div><h1>Orders</h1><p>Manage online orders and offline sales.</p></div>
      <div className="vo-head-actions">
        <button className="vo-btn" onClick={onCreateOfflineSale} type="button"><PlusSquare size={18} /> Create Offline Sale</button>
        <button className="vo-btn" disabled={exporting || !data?.counts.all} onClick={() => void exportCsv()} type="button"><Download size={18} /> {exporting ? "Exporting…" : "Export"}</button>
      </div>
    </div>
    {exportError && <div className="vd-state error" role="alert">{exportError}</div>}

    <section className="vo-card">
      <div className="vo-tabs" role="tablist">
        {TABS.map(([key, label, short]) => <button aria-selected={type === key} className={type === key ? "active" : ""} key={key} onClick={() => changeFilter(() => setType(key))} role="tab" type="button">
          <span className="long">{label}</span><span className="short">{short}</span>{data ? <span> ({data.counts[key].toLocaleString("en-IN")})</span> : null}</button>)}
      </div>

      <div aria-label="Status filters" className="vo-chips">
        {CHIPS.map((c) => <button aria-pressed={chip === c.key} className={`vo-chip ${c.tone} ${chip === c.key ? "active" : ""}`} key={c.key} onClick={() => changeFilter(() => setChip(c.key))} type="button">
          {c.label}{data ? ` (${(data.chips[c.count] ?? 0).toLocaleString("en-IN")})` : ""}</button>)}
      </div>

      <div className="vo-filters">
        <label className="vo-search"><Search size={18} /><input aria-label="Search orders" onChange={(event) => onSearchInput(event.target.value)} placeholder="Search by Order ID, Customer, Phone..." type="search" value={queryInput} /></label>
        <div className="vo-dates"><Calendar size={18} />
          <input aria-label="From date" max={to || undefined} onChange={(event) => changeFilter(() => setFrom(event.target.value))} type="date" value={from} />
          <span>–</span>
          <input aria-label="To date" min={from || undefined} onChange={(event) => changeFilter(() => setTo(event.target.value))} type="date" value={to} />
        </div>
        <label className="vo-select"><select aria-label="Order status" onChange={(event) => changeFilter(() => setOrderStatus(event.target.value))} value={orderStatus}>
          {ORDER_STATUSES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><ChevronDown size={16} /></label>
        <button className="vo-btn ghost" disabled={!dirty} onClick={reset} type="button"><RotateCcw size={16} /> Reset</button>
      </div>

      {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} />
        {error === "denied" ? "You do not have permission to view orders for this pharmacy." : "Could not load orders. Check your connection and try again."}
        {error === "failed" && <button onClick={() => setVersion((v) => v + 1)} type="button">Retry</button>}</div>
        : loading && !data ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
          : !rows.length ? <div className="vd-state vo-empty"><Package size={22} /><div><strong>No orders found.</strong><br />Try changing your search or filters.</div></div>
            : <>
              <div aria-busy={loading} className={`vo-table-wrap ${loading ? "loading" : ""}`}>
                <table className="vo-table">
                  <thead><tr><th>Order ID</th><th>Customer</th><th>Order Date</th><th className="num">Amount</th><th>Prescription</th><th>Status</th><th>Actions</th></tr></thead>
                  <tbody>{rows.map((row) => { const status = statusOf(row); const rx = rxBadge(row); return <tr key={`${row.kind}-${row.id}`}>
                    <td><button className="vo-id" onClick={() => open(row)} type="button">{row.number}</button>{row.kind === "offline" && <span className="vo-kind"><Store size={12} /> Offline</span>}</td>
                    <td><strong>{row.customerName || "Walk-in customer"}</strong>{row.customerPhone && <small>{row.customerPhone}</small>}</td>
                    <td>{dateOf(row.createdAt)}<small>{timeOf(row.createdAt)}</small></td>
                    <td className="num">{inr(row.totalPaise)}</td>
                    <td>{row.prescriptionDocs > 0 && row.kind === "online"
                      ? <button className="vo-rx" onClick={() => open(row, "prescription")} type="button"><FileText size={16} /> View ({row.prescriptionDocs})</button>
                      : <span className="vo-dash">{row.prescriptionDocs > 0 ? "Attached" : "—"}</span>}</td>
                    <td><span className={`vo-pill ${status.tone}`}>{status.label}</span>{rx && <span className={`vo-pill small ${rx.tone}`}>{rx.label}</span>}</td>
                    <td><button className="vo-view" onClick={() => open(row)} type="button">View Details <ArrowRight size={16} /></button></td>
                  </tr>; })}</tbody>
                </table>
              </div>

              <ul className="vo-cards">{rows.map((row) => { const status = statusOf(row); const rx = rxBadge(row); return <li key={`${row.kind}-${row.id}`}>
                <button className="vo-card-main" onClick={() => open(row)} type="button">
                  <span className="vo-card-icon">{row.kind === "online" ? <Package size={22} /> : <Store size={22} />}</span>
                  <span className="vo-card-body">
                    <span className="vo-card-top"><strong>{row.number}</strong><b>{inr(row.totalPaise)}</b></span>
                    <span className="vo-card-mid"><span>{row.customerName || "Walk-in customer"}</span><span className={`vo-pill ${status.tone}`}>{status.label}</span></span>
                    <small>{dateOf(row.createdAt)}, {timeOf(row.createdAt)}{row.customerPhone ? ` · ${row.customerPhone}` : ""}</small>
                  </span>
                  <ChevronRight className="vo-card-go" size={20} />
                </button>
                {(rx || row.prescriptionDocs > 0) && <div className="vo-card-foot">
                  {row.prescriptionDocs > 0 && row.kind === "online" ? <button className="vo-rx" onClick={() => open(row, "prescription")} type="button"><FileText size={16} /> Prescription: <u>View ({row.prescriptionDocs})</u></button> : <span />}
                  {rx && <span className={`vo-pill small ${rx.tone}`}>{rx.label}</span>}
                </div>}
              </li>; })}</ul>

              {pagination && <div className="vo-pager">
                <span>Showing {showFrom.toLocaleString("en-IN")}–{showTo.toLocaleString("en-IN")} of {pagination.total.toLocaleString("en-IN")} orders</span>
                {pagination.totalPages > 1 && <nav aria-label="Pagination">
                  <button aria-label="Previous page" disabled={pagination.page <= 1} onClick={() => setPage(pagination.page - 1)} type="button"><ChevronLeft size={18} /></button>
                  {pageWindow(pagination.page, pagination.totalPages).map((n, i) => n === "…" ? <span className="gap" key={`g${i}`}>…</span>
                    : <button aria-current={n === pagination.page ? "page" : undefined} className={n === pagination.page ? "active" : ""} key={n} onClick={() => setPage(n)} type="button">{n}</button>)}
                  <button aria-label="Next page" disabled={pagination.page >= pagination.totalPages} onClick={() => setPage(pagination.page + 1)} type="button"><ChevronRight size={18} /></button>
                </nav>}
              </div>}
            </>}
    </section>
  </div>;
}
