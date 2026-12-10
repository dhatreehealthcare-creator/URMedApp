"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Calendar, ChevronDown, ChevronLeft, ChevronRight, Eye, FileText, Info, Plus, RotateCcw, Search } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { ProcurementCenter } from "./procurement-center";
import { PurchaseLifecycleCenter } from "./purchase-lifecycle-center";
import { VendorPurchaseUpload } from "./vendor-purchase-upload";

type Purchase = {
  id: number; purchaseNumber: string; invoiceNumber: string; invoiceDate: string; totalPaise: number; status: string;
  supplierName: string; branchName: string; orderedUnits: number; receivedUnits: number;
};
type Payload = { purchases: Purchase[]; counts: Record<string, number>; pagination: { page: number; pageSize: number; total: number; totalPages: number } };
type View = { name: "list" } | { name: "new" } | { name: "detail"; id: number; number: string } | { name: "classic" };
type Suppliers = Parameters<typeof VendorPurchaseUpload>[0]["suppliers"];
type Branch = { id: number; name: string; branchCode: string };

const inr = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 }).format(paise / 100);
const dmy = (iso: string) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const STATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "Draft", tone: "info" }, submitted: { label: "Submitted", tone: "warn" }, approved: { label: "Approved", tone: "rx" }, partially_received: { label: "Partially Received", tone: "warn" },
  received: { label: "Received", tone: "ok" }, cancelled: { label: "Cancelled", tone: "bad" },
};
const TABS: [string, string, string][] = [["all", "All", "All"], ["draft", "Draft", "Draft"], ["partially_received", "Partially Received", "Partial"], ["received", "Received", "Received"]];

function pagesOf(page: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [...new Set([1, total, page - 1, page, page + 1])].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | "…")[] = []; pages.forEach((n, i) => { if (i && n - pages[i - 1] > 1) out.push("…"); out.push(n); }); return out;
}

function Crumbs({ current, onBack }: { current: string; onBack: () => void }) {
  return <nav aria-label="Breadcrumb" className="od-crumbs"><button aria-label="Back" onClick={onBack} type="button"><ArrowLeft size={18} /></button>
    <button onClick={onBack} type="button">Purchase Orders</button><ChevronRight size={14} /><span>{current}</span></nav>;
}

/** New purchase: the existing capture, review and posting component, with supplier and branch data. */
function NewPurchase({ onBack, onCreated, onOpenSuppliers }: { onBack: () => void; onCreated: () => void; onOpenSuppliers: () => void }) {
  const [suppliers, setSuppliers] = useState<Suppliers | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [masters, branchResponse] = await Promise.all([
          authenticatedFetch("/api/vendor/masters", { cache: "no-store" }),
          authenticatedFetch("/api/vendor/branches", { cache: "no-store" }),
        ]);
        if (!masters.ok) throw new Error("Suppliers could not be loaded.");
        const data = await masters.json() as { suppliers: Suppliers };
        if (!active) return;
        setSuppliers(data.suppliers);
        if (branchResponse.ok) {
          const b = await branchResponse.json() as { activeBranchId: number; branches: Branch[] };
          if (active) { setBranches(b.branches ?? []); setBranchId(b.activeBranchId || 0); }
        }
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : "Purchase data is unavailable."); }
    })();
    return () => { active = false; };
  }, []);

  return <div className="vo-wrap">
    <Crumbs current="New Purchase Order" onBack={onBack} />
    <div className="vo-head"><div><h1>New Purchase Order</h1><p>Capture the supplier invoice, check every detail, and confirm what actually arrived.</p></div></div>
    <p className="po-info"><Info size={16} /> Only confirmed received quantities are added to stock. Automatic text reading works for PDF documents; for photos, enter the details yourself.</p>
    {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>
      : !suppliers ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
        : <>
          {!suppliers.length && <div className="vd-state">No supplier is registered yet. <button onClick={onOpenSuppliers} type="button">Add a supplier</button></div>}
          {branches.length > 0 && <label className="iv-field po-branch"><span>Receiving Branch <em>*</em></span><select onChange={(e) => setBranchId(Number(e.target.value))} value={branchId}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.branchCode})</option>)}</select></label>}
          <div className="po-embed"><VendorPurchaseUpload branchId={branchId} onBranchMatched={setBranchId} onCreated={onCreated} suppliers={suppliers} /></div>
        </>}
  </div>;
}

export function VendorPurchasesScreen({ onOpenSuppliers }: { onOpenSuppliers: () => void }) {
  const [view, setView] = useState<View>({ name: "list" });
  const [status, setStatus] = useState("all");
  const [qInput, setQInput] = useState(""); const [q, setQ] = useState("");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"" | "denied" | "failed">("");
  const [version, setVersion] = useState(0);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const params = useCallback(() => {
    const p = new URLSearchParams({ status, page: String(page), pageSize: "20" });
    if (q) p.set("q", q); if (from) p.set("from", from); if (to) p.set("to", to);
    return p;
  }, [status, page, q, from, to]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void (async () => {
      try {
        const response = await authenticatedFetch(`/api/vendor/purchases/list?${params()}`, { cache: "no-store", signal: controller.signal });
        if (response.status === 401 || response.status === 403) { setError("denied"); return; }
        if (!response.ok) throw new Error("failed");
        setData(await response.json() as Payload);
      } catch (reason) { if ((reason as Error).name !== "AbortError") setError("failed"); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [params, version]);

  const back = () => { setView({ name: "list" }); setVersion((v) => v + 1); };
  const change = (apply: () => void) => { apply(); setPage(1); };
  const onSearch = (value: string) => { setQInput(value); if (debounce.current) clearTimeout(debounce.current); debounce.current = setTimeout(() => { setQ(value.trim()); setPage(1); }, 350); };
  const reset = () => { setQInput(""); setQ(""); setFrom(""); setTo(""); setStatus("all"); setPage(1); };
  const dirty = q || from || to || status !== "all";

  if (view.name === "new") return <NewPurchase onBack={back} onCreated={() => setVersion((v) => v + 1)} onOpenSuppliers={onOpenSuppliers} />;
  if (view.name === "detail") return <div className="vo-wrap"><Crumbs current={view.number} onBack={back} /><div className="po-embed"><PurchaseLifecycleCenter initialSelectedId={view.id} onChanged={() => setVersion((v) => v + 1)} /></div></div>;
  if (view.name === "classic") return <div className="vo-wrap"><Crumbs current="Manual entry and accounts" onBack={back} /><ProcurementCenter mode="purchase" /></div>;

  const rows = data?.purchases ?? [];
  const pg = data?.pagination;
  const open = (p: Purchase) => setView({ name: "detail", id: p.id, number: p.purchaseNumber });
  const received = (p: Purchase) => `${p.receivedUnits.toLocaleString("en-IN")} / ${p.orderedUnits.toLocaleString("en-IN")} units`;

  return <div className="vo-wrap">
    <div className="vo-head"><div><h1>Purchase Orders</h1><p>Record supplier purchases and manage received stock.</p></div>
      <div className="vo-head-actions"><button className="od-btn primary iv-add" onClick={() => setView({ name: "new" })} type="button"><Plus size={18} /> New Purchase Order</button>
        <button className="vo-btn" onClick={() => setView({ name: "classic" })} type="button"><FileText size={18} /> Manual entry &amp; accounts</button></div></div>

    <section className="vo-card">
      <div className="vo-tabs" role="tablist">{TABS.map(([key, label, short]) => <button aria-selected={status === key} className={status === key ? "active" : ""} key={key} onClick={() => change(() => setStatus(key))} role="tab" type="button">
        <span className="long">{label}</span><span className="short">{short}</span>{data ? <span> ({(data.counts[key] ?? 0).toLocaleString("en-IN")})</span> : null}</button>)}</div>
      <div className="vo-filters">
        <label className="vo-search"><Search size={18} /><input aria-label="Search purchases" onChange={(e) => onSearch(e.target.value)} placeholder="Search by PO No, Supplier, Invoice No..." type="search" value={qInput} /></label>
        <div className="vo-dates"><Calendar size={18} /><input aria-label="From date" max={to || undefined} onChange={(e) => change(() => setFrom(e.target.value))} type="date" value={from} /><span>–</span><input aria-label="To date" min={from || undefined} onChange={(e) => change(() => setTo(e.target.value))} type="date" value={to} /></div>
        <label className="vo-select"><select aria-label="Status" onChange={(e) => change(() => setStatus(e.target.value))} value={status}><option value="all">All Status</option>{Object.entries(STATUS).map(([key, s]) => <option key={key} value={key}>{s.label}</option>)}</select><ChevronDown size={16} /></label>
        <button className="vo-btn ghost" disabled={!dirty} onClick={reset} type="button"><RotateCcw size={16} /> Reset</button>
      </div>

      {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} />{error === "denied" ? "You do not have permission to view purchases for this pharmacy." : "Could not load purchases. Check your connection and try again."}{error === "failed" && <button onClick={() => setVersion((v) => v + 1)} type="button">Retry</button>}</div>
        : loading && !data ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
          : !rows.length ? <div className="vd-state vo-empty"><FileText size={22} /><div><strong>No purchase orders found.</strong><br />{dirty ? "Try changing your search or filters." : "Use New Purchase Order to record your first one."}</div></div>
            : <>
              <div aria-busy={loading} className={`vo-table-wrap ${loading ? "loading" : ""}`}><table className="vo-table po-table">
                <thead><tr><th>PO No</th><th>Supplier (Stockist)</th><th>Invoice No</th><th>Date</th><th>Receiving Branch</th><th className="num">Total Amount</th><th>Received</th><th>Status</th><th>View</th></tr></thead>
                <tbody>{rows.map((p) => { const s = STATUS[p.status] ?? { label: p.status, tone: "neutral" }; return <tr key={p.id}>
                  <td><button className="vo-id" onClick={() => open(p)} type="button">{p.purchaseNumber}</button></td><td><strong>{p.supplierName}</strong></td><td>{p.invoiceNumber}</td><td>{dmy(p.invoiceDate)}</td><td>{p.branchName}</td>
                  <td className="num">{inr(p.totalPaise)}</td><td>{received(p)}</td><td><span className={`vo-pill ${s.tone}`}>{s.label}</span></td>
                  <td><span className="pm-actions"><button aria-label={`View ${p.purchaseNumber}`} onClick={() => open(p)} type="button"><Eye size={18} /></button></span></td></tr>; })}</tbody></table></div>
              <ul className="vo-cards">{rows.map((p) => { const s = STATUS[p.status] ?? { label: p.status, tone: "neutral" }; return <li key={p.id}><button className="vo-card-main" onClick={() => open(p)} type="button">
                <span className="vo-card-icon"><FileText size={22} /></span><span className="vo-card-body"><span className="vo-card-top"><strong>{p.purchaseNumber}</strong><span className={`vo-pill small ${s.tone}`}>{s.label}</span></span>
                  <span className="vo-card-mid"><span>{p.supplierName}</span><b>{inr(p.totalPaise)}</b></span><small>{p.invoiceNumber} · {dmy(p.invoiceDate)} · {p.branchName}</small><small>Received {received(p)}</small></span><ChevronRight className="vo-card-go" size={20} /></button></li>; })}</ul>
              {pg && <div className="vo-pager"><span>Showing {(pg.page - 1) * pg.pageSize + 1}–{Math.min(pg.total, pg.page * pg.pageSize)} of {pg.total.toLocaleString("en-IN")} purchase orders</span>
                {pg.totalPages > 1 && <nav aria-label="Pagination"><button aria-label="Previous page" disabled={pg.page <= 1} onClick={() => setPage(pg.page - 1)} type="button"><ChevronLeft size={18} /></button>
                  {pagesOf(pg.page, pg.totalPages).map((n, i) => n === "…" ? <span className="gap" key={`g${i}`}>…</span> : <button aria-current={n === pg.page ? "page" : undefined} className={n === pg.page ? "active" : ""} key={n} onClick={() => setPage(n)} type="button">{n}</button>)}
                  <button aria-label="Next page" disabled={pg.page >= pg.totalPages} onClick={() => setPage(pg.page + 1)} type="button"><ChevronRight size={18} /></button></nav>}</div>}
            </>}
    </section>
  </div>;
}
