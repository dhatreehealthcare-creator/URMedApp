"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, ArrowRight, Bell, Boxes, Calendar, ChevronLeft, ChevronRight, Clock, Eye, Layers, OctagonAlert,
  Package, RefreshCw, RotateCcw, Search, Settings, Store, X,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { indiaDateTime } from "../lib/india-time";

export type StockAlertTab = "near" | "zero";
type Period = "3m" | "expired" | "all";
type Settings = { nearExpiry: boolean; zeroStock: boolean };
type BatchRow = {
  inventoryId: number; productId: number; name: string; tradeName: string; manufacturer: string; batchNumber: string; expiryDate: string;
  daysRemaining: number; branch: string; quantity: number; reservedQuantity: number; availableQuantity: number; status: "expired" | "expiring_soon" | "ok";
};
type ZeroRow = { productId: number; branchId: number; name: string; tradeName: string; manufacturer: string; code: string; branch: string; lastStockAt: string | null };
type Pagination = { page: number; pageSize: number; total: number; totalPages: number };
type Payload = {
  canManage: boolean; settings: Settings; branches: Array<{ id: number; name: string }>; branchId: number | null; canViewAllBranches: boolean;
  summary: { nearExpiryBatches: number; expiredBatches: number; zeroStockProducts: number; affectedUnits: number };
  rows: Array<BatchRow | ZeroRow>; pagination: Pagination; zeroPreview: ZeroRow[];
};
type Reminder = { id: number; version: number };

const CHANGED = "medby-stock-reminders-changed";
const num = (value: number) => value.toLocaleString("en-IN");
const dmy = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await authenticatedFetch(url, { cache: "no-store", ...init });
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || (response.status === 403 ? "You do not have permission to do this." : "The request could not be completed."));
  return body;
}

const STATUS = { expired: ["Expired", "bad"], expiring_soon: ["Expiring Soon", "warn"], ok: ["Not due", "ok"] } as const;
const statusPill = (status: BatchRow["status"]) => <span className={`vo-pill small ${STATUS[status][1]}`}>{STATUS[status][0]}</span>;
const remaining = (days: number) => (days < 0 ? `${-days} ${days === -1 ? "day" : "days"} ago` : days === 0 ? "Today" : `${days} ${days === 1 ? "day" : "days"}`);
const medicine = (row: { name: string; tradeName: string; manufacturer: string }) => <span className="sa-medicine"><strong>{row.name}</strong>
  <small>{[row.tradeName && row.tradeName !== row.name ? row.tradeName : "", row.manufacturer].filter(Boolean).join(" | ")}</small></span>;

function BatchDrawer({ row, onClose }: { row: BatchRow; onClose: () => void }) {
  const [ledger, setLedger] = useState<Array<{ id: number; createdAt?: string; movementType: string; quantityDelta: number; balanceAfter: number }> | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api<{ ledger?: NonNullable<typeof ledger> }>(`/api/inventory/ledger?inventoryId=${row.inventoryId}&pageSize=10`)
      .then((body) => { if (live) setLedger(body.ledger ?? []); })
      .catch((reason: Error) => { if (live) setError(reason.message); });
    return () => { live = false; };
  }, [row.inventoryId]);
  const facts: Array<[string, string]> = [
    ["Trade name", row.tradeName || "—"], ["Manufacturer", row.manufacturer || "—"], ["Batch No.", row.batchNumber], ["Expiry date", dmy(row.expiryDate)],
    ["Days remaining", remaining(row.daysRemaining)], ["Branch", row.branch || "—"], ["On hand", num(row.quantity)], ["Reserved", num(row.reservedQuantity)], ["Available to sell", num(row.availableQuantity)],
  ];
  return <div className="iv-backdrop" onClick={onClose}><aside aria-label="Batch details" aria-modal="true" className="iv-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
    <div className="iv-drawer-head"><span><Eye size={22} /></span><h2>Batch details</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
    <div className="iv-drawer-body">
      <h3 className="iv-title">{row.name} {statusPill(row.status)}</h3>
      {row.status === "expired" && <p className="sa-hint warn">Expired stock cannot be sold. To remove it, use an inventory adjustment or a supplier return.</p>}
      <dl className="iv-detail">{facts.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
      <h3 className="iv-sub">Stock movements</h3>
      {error ? <p className="muted">{error}</p> : ledger === null ? <div aria-busy="true" className="vd-skeleton" />
        : ledger.length ? <ul className="iv-ledger">{ledger.map((m) => <li key={m.id}><span>{m.createdAt ? indiaDateTime(m.createdAt) : ""}</span><strong>{m.movementType.replace(/_/g, " ")}</strong><b className={m.quantityDelta < 0 ? "neg" : "pos"}>{m.quantityDelta > 0 ? "+" : ""}{m.quantityDelta}</b><small>bal {m.balanceAfter}</small></li>)}</ul>
          : <p className="muted">No movements recorded.</p>}
    </div>
  </aside></div>;
}

function Pager({ pagination, onPage, what }: { pagination: Pagination; onPage: (page: number) => void; what: string }) {
  const { page, pageSize, total, totalPages } = pagination;
  if (total <= pageSize) return null;
  return <div className="vo-pager"><span>Showing {(page - 1) * pageSize + 1}–{Math.min(total, page * pageSize)} of {num(total)} {what}</span>
    <nav aria-label={`${what} pages`}>
      <button aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)} type="button"><ChevronLeft size={16} /></button>
      <span>{page} / {totalPages}</span>
      <button aria-label="Next page" disabled={page >= totalPages} onClick={() => onPage(page + 1)} type="button"><ChevronRight size={16} /></button>
    </nav></div>;
}

function ZeroTable({ rows, start, onProduct }: { rows: ZeroRow[]; start: number; onProduct: (name: string) => void }) {
  return <table className="sa-table zero"><thead><tr><th>#</th><th>Medicine (Trade Name)</th><th>Product Code</th><th>Last Stock Date</th><th>Branch</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>{rows.map((row, i) => <tr key={`${row.productId}:${row.branchId}`}>
      <td className="sa-index">{start + i + 1}</td>
      <td className="sa-name">{medicine(row)}</td>
      <td data-label="Product code">{row.code}</td>
      <td data-label="Last stock date">{row.lastStockAt ? indiaDateTime(row.lastStockAt).split(",")[0] : "Not recorded"}</td>
      <td data-label="Branch">{row.branch || "—"}</td>
      <td data-label="Status"><span className="vo-pill small bad">Zero Stock</span></td>
      <td className="sa-actions"><button aria-label={`View product ${row.name}`} onClick={() => onProduct(row.name)} type="button"><Package size={15} /> View Product</button></td>
    </tr>)}</tbody></table>;
}

export function VendorStockAlerts({ initialTab = "near", onOpenProduct }: { initialTab?: StockAlertTab; onOpenProduct: (name: string) => void }) {
  const [tab, setTab] = useState<StockAlertTab>(initialTab);
  const [period, setPeriod] = useState<Period>("3m");
  const [branchId, setBranchId] = useState("all");
  const [searchInput, setSearchInput] = useState("");
  const [batchInput, setBatchInput] = useState("");
  const [filters, setFilters] = useState({ search: "", batch: "" });
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; tab: StockAlertTab; data: Payload } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [batch, setBatch] = useState<BatchRow | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState<keyof Settings | "check" | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => { setFilters({ search: searchInput.trim(), batch: batchInput.trim() }); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, batchInput]);

  const query = useCallback(() => {
    const params = new URLSearchParams({ view: tab, period, branchId, page: String(page) });
    if (filters.search) params.set("q", filters.search);
    if (filters.batch && tab === "near") params.set("batch", filters.batch);
    return params.toString();
  }, [tab, period, branchId, page, filters]);

  const key = `${query()}#${version}`;
  useEffect(() => {
    const controller = new AbortController();
    api<Payload>(`/api/vendor/stock-alerts?${query()}`, { signal: controller.signal })
      .then((data) => { setLoaded({ key, tab, data }); if (!data.canViewAllBranches && data.branchId) setBranchId(String(data.branchId)); })
      .catch((reason: Error) => { if (!controller.signal.aborted) setFailure({ key, message: reason.message }); });
    return () => controller.abort();
  }, [key, query, tab]);

  const error = failure?.key === key ? failure.message : "";
  const data = loaded?.tab === tab ? loaded.data : null;
  const shared = loaded?.data ?? null;
  const loading = loaded?.key !== key && !error;

  const switchTab = (next: StockAlertTab) => { setTab(next); setPage(1); setSearchInput(""); setBatchInput(""); setFilters({ search: "", batch: "" }); };
  const showPeriod = (next: Period) => { switchTab("near"); setPeriod(next); };
  const reset = () => { setPeriod("3m"); if (shared?.canViewAllBranches) setBranchId("all"); switchTab(tab); };

  const toggle = async (setting: keyof Settings, enabled: boolean) => {
    setSaving(setting); setNotice(null);
    try {
      await api("/api/vendor/stock-alerts", { method: "POST", body: JSON.stringify({ action: "setting", setting, enabled }) });
      setNotice({ ok: true, text: `${setting === "nearExpiry" ? "Near-expiry" : "Zero-stock"} reminder turned ${enabled ? "on" : "off"}.` });
      setVersion((v) => v + 1);
      window.dispatchEvent(new Event(CHANGED));
    } catch (reason) {
      setNotice({ ok: false, text: `The setting was not saved. ${reason instanceof Error ? reason.message : ""}` });
    } finally { setSaving(null); }
  };

  const checkNow = async () => {
    setSaving("check"); setNotice(null);
    try {
      const result = await api<{ generated: { total: number } }>("/api/vendor/stock-alerts", { method: "POST", body: JSON.stringify({ action: "check" }) });
      setNotice({ ok: true, text: result.generated.total ? `${result.generated.total} new ${result.generated.total === 1 ? "alert" : "alerts"} created.` : "No new alerts. Everything is already listed." });
      setVersion((v) => v + 1);
      window.dispatchEvent(new Event(CHANGED));
    } catch (reason) {
      setNotice({ ok: false, text: reason instanceof Error ? reason.message : "Alerts could not be checked." });
    } finally { setSaving(null); }
  };

  const summary = shared?.summary;
  const cards: Array<[string, number | undefined, React.ReactNode, string, () => void]> = [
    ["Near Expiry Batches", summary?.nearExpiryBatches, <Clock key="a" size={24} />, "green", () => showPeriod("3m")],
    ["Expired Batches", summary?.expiredBatches, <OctagonAlert key="b" size={24} />, "red", () => showPeriod("expired")],
    ["Zero Stock Products", summary?.zeroStockProducts, <Layers key="c" size={24} />, "violet", () => switchTab("zero")],
    ["Affected Units", summary?.affectedUnits, <Boxes key="d" size={24} />, "amber", () => showPeriod("all")],
  ];
  const periodTitle = period === "3m" ? "Near Expiry Batches (Next 3 Months)" : period === "expired" ? "Expired Batches" : "All Expiry Records";

  return <div className="vo-wrap sa-wrap">
    <div className="vo-head sa-head">
      <div><h1>Stock Alerts</h1><p>Monitor near-expiry batches and products with zero available stock.</p></div>
      <div className="sa-controls">
        <label className="vp-branch"><Calendar size={18} /><select aria-label="Expiry period" onChange={(e) => showPeriod(e.target.value as Period)} value={period}>
          <option value="3m">Next 3 Months</option><option value="expired">Expired</option><option value="all">All Expiry Records</option></select></label>
        <label className="vp-branch"><Store size={18} /><select aria-label="Branch" disabled={shared ? !shared.canViewAllBranches : false} onChange={(e) => { setBranchId(e.target.value); setPage(1); }} value={branchId}>
          {(shared?.canViewAllBranches ?? true) && <option value="all">All Branches</option>}{shared?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      </div>
    </div>

    <div className="sa-layout">
      <div className="sa-main">
        <div aria-label="Alert type" className="vo-tabs sa-tabs" role="tablist">
          <button aria-selected={tab === "near"} className={tab === "near" ? "active" : ""} onClick={() => switchTab("near")} role="tab" type="button"><Clock size={18} /> Near Expiry</button>
          <button aria-selected={tab === "zero"} className={tab === "zero" ? "active" : ""} onClick={() => switchTab("zero")} role="tab" type="button"><Layers size={18} /> Zero Stock</button>
        </div>
        <div className="sa-kpis">{cards.map(([title, value, icon, tint, open]) => <button className={`sa-kpi ${tint}`} key={title} onClick={open} type="button">
          <span>{icon}</span><span><small>{title}</small><strong>{value === undefined ? "—" : num(value)}</strong></span></button>)}</div>

        {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error} <button className="od-btn" onClick={() => setVersion((v) => v + 1)} type="button">Retry</button></div>
          : <section aria-busy={loading} className={`vp-card sa-list ${loading && data ? "loading" : ""}`}>
            <div className="sa-card-head"><h2>{tab === "near" ? <Clock size={20} /> : <Layers size={20} />} {tab === "near" ? periodTitle : "Zero Stock Products"}</h2>
              {tab === "near" && period !== "all" && <button className="sa-link" onClick={() => showPeriod("all")} type="button">View All <ArrowRight size={15} /></button>}</div>
            <div className="sa-filters">
              <label className="vo-search"><Search size={18} /><input aria-label="Search medicine" onChange={(e) => setSearchInput(e.target.value)} placeholder="Search medicine or manufacturer..." type="search" value={searchInput} /></label>
              {tab === "near" && <label className="vo-search"><Search size={18} /><input aria-label="Search batch number" onChange={(e) => setBatchInput(e.target.value)} placeholder="Batch number" type="search" value={batchInput} /></label>}
              <button className="od-btn" onClick={reset} type="button"><RotateCcw size={16} /> Reset</button>
            </div>
            {!data ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
              : !data.rows.length ? <div className="vd-state vo-empty">{tab === "near" ? <Clock size={22} /> : <Layers size={22} />}<div><strong>{filters.search || filters.batch ? "No matches for these filters."
                : tab === "zero" ? "No product is out of stock." : period === "expired" ? "No expired batches in stock." : period === "all" ? "No batches in stock." : "No batches expire in the next 3 months."}</strong></div></div>
                : tab === "near" ? <table className="sa-table"><thead><tr><th>#</th><th>Medicine (Trade Name)</th><th>Batch No.</th><th>Expiry Date</th><th>Days Remaining</th><th>Available Qty</th><th>Branch</th><th>Status</th><th>Actions</th></tr></thead>
                  <tbody>{(data.rows as BatchRow[]).map((row, i) => <tr key={row.inventoryId}>
                    <td className="sa-index">{(data.pagination.page - 1) * data.pagination.pageSize + i + 1}</td>
                    <td className="sa-name">{medicine(row)}</td>
                    <td data-label="Batch No."><strong>{row.batchNumber}</strong></td>
                    <td data-label="Expiry date">{dmy(row.expiryDate)}</td>
                    <td data-label="Days remaining"><span className={`sa-days ${row.daysRemaining < 0 ? "bad" : row.daysRemaining <= 60 ? "warn" : "ok"}`}>{remaining(row.daysRemaining)}</span></td>
                    <td data-label="Available qty">{num(row.availableQuantity)} units{row.status === "expired" && <small>{num(row.quantity)} still on shelf</small>}</td>
                    <td data-label="Branch">{row.branch || "—"}</td>
                    <td data-label="Status">{statusPill(row.status)}</td>
                    <td className="sa-actions"><button aria-label={`View batch ${row.batchNumber}`} onClick={() => setBatch(row)} type="button"><Eye size={15} /> View Batch</button>
                      <button aria-label={`View product ${row.name}`} onClick={() => onOpenProduct(row.name)} type="button"><Package size={15} /> View Product</button></td>
                  </tr>)}</tbody></table>
                  : <ZeroTable onProduct={onOpenProduct} rows={data.rows as ZeroRow[]} start={(data.pagination.page - 1) * data.pagination.pageSize} />}
            {data && <Pager onPage={setPage} pagination={data.pagination} what={tab === "near" ? "batches" : "products"} />}
          </section>}

        {tab === "near" && data && !error && <section className="vp-card sa-list">
          <div className="sa-card-head"><h2><Layers size={20} /> Zero Stock Products</h2><button className="sa-link" onClick={() => switchTab("zero")} type="button">View All <ArrowRight size={15} /></button></div>
          {data.zeroPreview.length ? <ZeroTable onProduct={onOpenProduct} rows={data.zeroPreview} start={0} /> : <div className="vd-state vo-empty"><Layers size={22} /><div><strong>No product is out of stock.</strong></div></div>}
        </section>}
      </div>

      <aside aria-label="Notification settings" className="vp-card sa-settings">
        <h2><Settings size={20} /> Notification Settings</h2>
        {([["nearExpiry", "Near-expiry reminder", "Get an alert 3 months before a batch expires.", <Calendar key="n" size={22} />], ["zeroStock", "Zero-stock reminder", "Get an alert when available quantity reaches 0.", <Layers key="z" size={22} />]] as const).map(([id, title, text, icon]) =>
          <div className="sa-setting" key={id}>
            <span>{icon}</span>
            <div><strong id={`sa-${id}`}>{title}</strong><small>{text}</small></div>
            <button aria-checked={shared?.settings[id] ?? true} aria-labelledby={`sa-${id}`} className="sa-switch" disabled={!shared?.canManage || saving !== null} onClick={() => void toggle(id, !shared!.settings[id])} role="switch" type="button"><i /></button>
          </div>)}
        {shared && !shared.canManage && <p className="sa-hint">Only the owner or an inventory manager can change these.</p>}
        {notice && <p className={`sa-hint ${notice.ok ? "ok" : "warn"}`} role={notice.ok ? "status" : "alert"}>{notice.text}</p>}
        {shared?.canManage && <button className="od-btn" disabled={saving !== null} onClick={() => void checkNow()} type="button"><RefreshCw size={16} /> {saving === "check" ? "Checking…" : "Check for new alerts"}</button>}
        <p className="sa-hint">Alerts are also checked automatically once a day.</p>
      </aside>
    </div>
    {batch && <BatchDrawer onClose={() => setBatch(null)} row={batch} />}
  </div>;
}

/** Closed popups stay closed until the page is reloaded; "Dismiss" records an acknowledgement for good. */
const closedThisVisit = new Set<StockAlertTab>();

export function StockReminderPopup({ onReview }: { onReview: (tab: StockAlertTab) => void }) {
  const [data, setData] = useState<{ canManage: boolean; reminders: { nearExpiry: Reminder[]; zeroStock: Reminder[] } } | null>(null);
  const [version, setVersion] = useState(0);
  const [, setClosed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const changed = () => setVersion((v) => v + 1);
    window.addEventListener(CHANGED, changed);
    return () => window.removeEventListener(CHANGED, changed);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api<NonNullable<typeof data>>("/api/vendor/stock-alerts?view=reminders", { signal: controller.signal })
      .then(setData)
      // The popup is an extra; the Stock Alerts page reports loading problems itself.
      .catch(() => undefined);
    return () => controller.abort();
  }, [version]);

  const kind: StockAlertTab | null = !data ? null
    : data.reminders.nearExpiry.length && !closedThisVisit.has("near") ? "near"
      : data.reminders.zeroStock.length && !closedThisVisit.has("zero") ? "zero" : null;
  if (!data || !kind) return null;
  const items = kind === "near" ? data.reminders.nearExpiry : data.reminders.zeroStock;
  const title = kind === "near" ? "Near Expiry Reminder" : "Zero Stock Reminder";
  const close = () => { closedThisVisit.add(kind); setError(""); setClosed((v) => v + 1); };

  const dismiss = async () => {
    setBusy(true); setError("");
    try {
      for (const item of items) {
        await api("/api/vendor/notifications", { method: "POST", body: JSON.stringify({ id: item.id, version: item.version, action: "acknowledge" }) });
      }
      close();
      setVersion((v) => v + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The reminder could not be dismissed.");
      setVersion((v) => v + 1);
    } finally { setBusy(false); }
  };

  return <div aria-label={title} className="sa-popup" role="dialog">
    <div className="sa-popup-head"><Bell size={24} /><h2>{title}</h2><button aria-label="Close reminder" onClick={close} type="button"><X size={20} /></button></div>
    <p>{kind === "near" ? "Some batches are approaching expiry within the next three months." : "Some medicines have reached zero available stock."}</p>
    {error && <p className="sa-hint warn" role="alert">{error}</p>}
    <div className="sa-popup-actions">
      <button className="od-btn primary" onClick={() => { close(); onReview(kind); }} type="button">{kind === "near" ? "Review Batches" : "Review Products"}</button>
      {data.canManage && <button className="od-btn" disabled={busy} onClick={() => void dismiss()} type="button">{busy ? "Dismissing…" : "Dismiss"}</button>}
    </div>
  </div>;
}
