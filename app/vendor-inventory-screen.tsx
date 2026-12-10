"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Boxes, Calendar, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock, Download, Eye, Layers, Pill, Plus, RotateCcw, Search, X, XCircle } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { stockEntryTotals } from "../lib/vendor-inventory-list";

type Row = {
  id: number; productName: string; tradeName: string; batchNumber: string; expiryDate: string | null; manufacturingDate: string | null; dosage: string;
  quantity: number; reservedQuantity: number; availableQuantity: number; reorderLevel: number; purchasePricePaise: number; salePricePaise: number;
  stockValuePaise: number; manufacturer: string; category: string; quarantineStatus: string; expiryStatus: string; status: "in_stock" | "low_stock" | "zero_stock";
};
type Counts = { total: number; inStock: number; low: number; zero: number; current: number; nearExpiry: number };
type ZeroProduct = { productId: number; branchId: number; name: string; tradeName: string; manufacturer: string; branch: string; lastStockAt: string | null };
type Payload = {
  rows: Row[]; zeroProducts: ZeroProduct[]; tabCounts: Counts; kpis: Counts; facets: { manufacturers: { id: number; name: string }[]; categories: { id: number; name: string }[] } | null;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};
type Tab = "current" | "low" | "expiry" | "zero";
type Product = { id: number; compatibilityId: number; genericName: string; tradeName: string; manufacturerName: string | null; gstPercent: number };

const inr = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 }).format(paise / 100);
const dmy = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const STATUS: Record<Row["status"], { label: string; tone: string }> = { in_stock: { label: "In Stock", tone: "ok" }, low_stock: { label: "Low Stock", tone: "warn" }, zero_stock: { label: "Zero Stock", tone: "bad" } };
const GST = [0, 5, 12, 18, 28];

function pagesOf(page: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [...new Set([1, total, page - 1, page, page + 1])].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | "…")[] = []; pages.forEach((n, i) => { if (i && n - pages[i - 1] > 1) out.push("…"); out.push(n); }); return out;
}
async function json<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

function StockEntryDrawer({ onClose, onSaved, onOpenProductMaster }: { onClose: () => void; onSaved: (message: string) => void; onOpenProductMaster: () => void }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Product[]>([]);
  const [searching, setSearching] = useState(false);
  const [product, setProduct] = useState<Product | null>(null);
  const [f, setF] = useState({ batch: "", expiry: "", mfg: "", dosage: "", purchase: "", sale: "", qty: "", gst: "0", reorder: "5" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const set = (key: keyof typeof f) => (value: string) => setF((cur) => ({ ...cur, [key]: value }));

  useEffect(() => {
    if (product || search.trim().length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try { setResults((await json<{ products: Product[] }>(await authenticatedFetch(`/api/vendor/products?q=${encodeURIComponent(search.trim())}&pageSize=8`, { cache: "no-store", signal: controller.signal }))).products ?? []); }
      catch (reason) { if ((reason as Error).name !== "AbortError") setResults([]); }
      finally { if (!controller.signal.aborted) setSearching(false); }
    }, 300);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [search, product]);

  const pick = (p: Product) => { setProduct(p); setF((cur) => ({ ...cur, gst: String(p.gstPercent) })); setSearch(""); setResults([]); };
  const purchasePaise = Math.round((Number(f.purchase) || 0) * 100);
  const totals = stockEntryTotals(purchasePaise, Number(f.qty) || 0, Number(f.gst) || 0);

  const submit = async () => {
    if (submitting.current) return;
    const today = new Date().toISOString().slice(0, 10);
    if (!product) return setError("Select a registered product. Add missing medicines in Product Master first.");
    if (!f.batch.trim()) return setError("Batch number is required.");
    if (!f.expiry) return setError("Expiry date is required.");
    if (f.expiry <= today) return setError("Expiry date must be in the future.");
    if (f.mfg && (f.mfg > today || f.mfg >= f.expiry)) return setError("Manufacturing date must not be in the future and must be before the expiry date.");
    const qty = Number(f.qty); const sale = Number(f.sale);
    if (!Number.isInteger(qty) || qty < 1) return setError("Quantity must be a whole number of at least 1.");
    if (!Number.isFinite(sale) || sale <= 0) return setError("Sale price must be more than zero.");
    if (f.purchase !== "" && (!Number.isFinite(Number(f.purchase)) || Number(f.purchase) < 0)) return setError("Purchase price is invalid.");
    submitting.current = true; setSaving(true); setError("");
    try {
      await json(await authenticatedFetch("/api/inventory", { method: "POST", body: JSON.stringify({
        legacyId: product.compatibilityId, batchNumber: f.batch.trim(), expiryDate: f.expiry, manufacturingDate: f.mfg || undefined, dosage: f.dosage.trim(),
        quantity: qty, purchasePrice: Number(f.purchase) || 0, salePrice: sale, gstPercent: Number(f.gst), reorderLevel: Number(f.reorder) || 5,
      }) }));
      onSaved(`Stock entry saved: ${product.tradeName || product.genericName}, batch ${f.batch.trim()}, quantity ${qty}.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The stock entry could not be saved."); }
    finally { submitting.current = false; setSaving(false); }
  };

  return <div className="iv-backdrop" onClick={() => !saving && onClose()}>
    <aside aria-label="Stock Entry" aria-modal="true" className="iv-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
      <div className="iv-drawer-head"><span><Layers size={22} /></span><h2>Stock Entry</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
      <div className="iv-drawer-body">
        {error && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>}
        <label className="iv-field"><span>Product <em>*</em></span>
          {product ? <div className="iv-picked"><strong>{product.tradeName || product.genericName}</strong><small>{product.genericName}{product.manufacturerName ? ` · ${product.manufacturerName}` : ""}</small><button onClick={() => setProduct(null)} type="button">Change</button></div>
            : <><div className="iv-search"><Search size={16} /><input onChange={(e) => setSearch(e.target.value)} placeholder="Search drug or trade name…" value={search} /></div>
              {searching && <small className="muted">Searching…</small>}
              {results.length > 0 && <ul className="iv-results">{results.map((r) => <li key={r.id}><button onClick={() => pick(r)} type="button"><strong>{r.tradeName || r.genericName}</strong><small>{r.genericName}{r.manufacturerName ? ` · ${r.manufacturerName}` : ""} · GST {r.gstPercent}%</small></button></li>)}</ul>}
              {search.trim().length >= 2 && !searching && !results.length && <small className="muted">No registered product found. <button className="iv-link" onClick={onOpenProductMaster} type="button">Open Product Master</button> to add it first.</small>}</>}
        </label>
        <label className="iv-field"><span>Batch Number <em>*</em></span><input maxLength={80} onChange={(e) => set("batch")(e.target.value)} value={f.batch} /></label>
        <div className="iv-two"><label className="iv-field"><span>Expiry Date <em>*</em></span><input onChange={(e) => set("expiry")(e.target.value)} type="date" value={f.expiry} /></label>
          <label className="iv-field"><span>Mfg. Date</span><input onChange={(e) => set("mfg")(e.target.value)} type="date" value={f.mfg} /></label></div>
        <label className="iv-field"><span>Dosage</span><input maxLength={80} onChange={(e) => set("dosage")(e.target.value)} placeholder="e.g. 500 mg" value={f.dosage} /></label>
        <div className="iv-two"><label className="iv-field"><span>Purchase Price / Unit (₹)</span><input inputMode="decimal" onChange={(e) => set("purchase")(e.target.value)} value={f.purchase} /></label>
          <label className="iv-field"><span>Sale Price / Unit (₹) <em>*</em></span><input inputMode="decimal" onChange={(e) => set("sale")(e.target.value)} value={f.sale} /></label></div>
        <div className="iv-two"><label className="iv-field"><span>Quantity <em>*</em></span><input inputMode="numeric" onChange={(e) => set("qty")(e.target.value.replace(/\D/g, ""))} value={f.qty} /></label>
          <label className="iv-field"><span>GST (%) <em>*</em></span><select onChange={(e) => set("gst")(e.target.value)} value={f.gst}>{GST.map((g) => <option key={g} value={g}>{g}%</option>)}</select></label></div>
        <label className="iv-field"><span>Reorder level</span><input inputMode="numeric" onChange={(e) => set("reorder")(e.target.value.replace(/\D/g, ""))} value={f.reorder} /></label>
        <dl className="iv-calc"><div><dt>Amount (Excl. GST)</dt><dd>{inr(totals.amountPaise)}</dd></div><div><dt>GST ({f.gst}%)</dt><dd>{inr(totals.taxPaise)}</dd></div><div className="total"><dt>Total Amount</dt><dd>{inr(totals.totalPaise)}</dd></div></dl>
        <p className="iv-hint">A stock entry creates a new batch. An existing batch cannot be overwritten here: receive more stock through a Purchase Order or an audited adjustment.</p>
      </div>
      <div className="iv-drawer-foot"><button className="od-btn" disabled={saving} onClick={onClose} type="button">Cancel</button>
        <button className="od-btn primary" disabled={saving} onClick={() => void submit()} type="button">{saving ? "Saving…" : "Save Stock Entry"}</button></div>
    </aside>
  </div>;
}

function ViewDrawer({ row, onClose }: { row: Row; onClose: () => void }) {
  const [ledger, setLedger] = useState<{ id: number; createdAt?: string; movementType: string; quantityDelta: number; balanceAfter: number; referenceType?: string }[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void (async () => { try { const r = await json<{ ledger: typeof ledger }>(await authenticatedFetch(`/api/inventory/ledger?inventoryId=${row.id}&pageSize=10`, { cache: "no-store" })); if (active) setLedger(r.ledger ?? []); } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : "History unavailable"); } })();
    return () => { active = false; };
  }, [row.id]);
  const st = STATUS[row.status];
  return <div className="iv-backdrop" onClick={onClose}><aside aria-label="Batch details" aria-modal="true" className="iv-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
    <div className="iv-drawer-head"><span><Eye size={22} /></span><h2>Batch details</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
    <div className="iv-drawer-body">
      <h3 className="iv-title">{row.productName} <span className={`vo-pill ${st.tone}`}>{st.label}</span></h3>
      <dl className="iv-detail">
        {([["Trade name", row.tradeName || "—"], ["Manufacturer", row.manufacturer || "—"], ["Category", row.category || "—"], ["Batch No.", row.batchNumber], ["Expiry date", dmy(row.expiryDate)], ["Mfg. date", dmy(row.manufacturingDate)], ["Dosage", row.dosage || "—"],
          ["Physical quantity", String(row.quantity)], ["Reserved", String(row.reservedQuantity)], ["Available", String(row.availableQuantity)], ["Reorder level", String(row.reorderLevel)],
          ["Purchase price", inr(row.purchasePricePaise)], ["Sale price", inr(row.salePricePaise)], ["Stock value", inr(row.stockValuePaise)], ["Quarantine", row.quarantineStatus]] as [string, string][]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <h3 className="iv-sub">Stock movements</h3>
      {error ? <p className="muted">{error}</p> : ledger === null ? <div aria-busy="true" className="vd-skeleton" /> : ledger.length ? <ul className="iv-ledger">{ledger.map((m) => <li key={m.id}><span>{m.createdAt ? dmy(String(m.createdAt).slice(0, 10)) : ""}</span><strong>{m.movementType.replace(/_/g, " ")}</strong><b className={m.quantityDelta < 0 ? "neg" : "pos"}>{m.quantityDelta > 0 ? "+" : ""}{m.quantityDelta}</b><small>bal {m.balanceAfter}</small></li>)}</ul> : <p className="muted">No movements recorded.</p>}
    </div>
  </aside></div>;
}

export function VendorInventoryScreen({ onOpenProductMaster }: { onOpenProductMaster: () => void }) {
  const [tab, setTab] = useState<Tab>("current");
  const [qInput, setQInput] = useState(""); const [q, setQ] = useState("");
  const [batch, setBatch] = useState(""); const [manufacturerId, setManufacturerId] = useState(""); const [categoryId, setCategoryId] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Payload | null>(null);
  const [facets, setFacets] = useState<Payload["facets"]>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"" | "denied" | "failed">("");
  const [version, setVersion] = useState(0);
  const [entryOpen, setEntryOpen] = useState(false);
  const [viewRow, setViewRow] = useState<Row | null>(null);
  const [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const params = useCallback((extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ tab, page: String(page), pageSize: "20", ...extra });
    if (q) p.set("q", q); if (batch.trim()) p.set("batch", batch.trim()); if (manufacturerId) p.set("manufacturerId", manufacturerId); if (categoryId) p.set("categoryId", categoryId);
    return p;
  }, [tab, page, q, batch, manufacturerId, categoryId]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void (async () => {
      try {
        const response = await authenticatedFetch(`/api/vendor/inventory/list?${params({ facets: facets ? "0" : "1" })}`, { cache: "no-store", signal: controller.signal });
        if (response.status === 401 || response.status === 403) { setError("denied"); return; }
        const body = await json<Payload>(response);
        setData(body); if (body.facets) setFacets(body.facets);
      } catch (reason) { if ((reason as Error).name !== "AbortError") setError("failed"); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, version]);

  const change = (apply: () => void) => { apply(); setPage(1); };
  const onSearch = (value: string) => { setQInput(value); if (debounce.current) clearTimeout(debounce.current); debounce.current = setTimeout(() => { setQ(value.trim()); setPage(1); }, 350); };
  const reset = () => { setQInput(""); setQ(""); setBatch(""); setManufacturerId(""); setCategoryId(""); setTab("current"); setPage(1); };
  const dirty = q || batch || manufacturerId || categoryId || tab !== "current";
  const exportCsv = async () => {
    setExporting(true);
    try { const r = await authenticatedFetch(`/api/vendor/inventory/list?${params({ format: "csv" })}`, { cache: "no-store" }); if (!r.ok) throw new Error(); const url = URL.createObjectURL(await r.blob()); const a = document.createElement("a"); a.href = url; a.download = "medby-inventory.csv"; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url); }
    catch { setNotice("Export failed. Please try again."); } finally { setExporting(false); }
  };

  const k = data?.kpis; const t = data?.tabCounts; const rows = data?.rows ?? []; const pg = data?.pagination;
  const pct = (n: number) => (k && k.total ? ` (${((n / k.total) * 100).toFixed(1)}%)` : "");
  // Zero Stock counts products with nothing sellable; the other figures count stock batches.
  const zeroTab = tab === "zero";
  const zeroProducts = data?.zeroProducts ?? [];
  const shown = zeroTab ? zeroProducts.length : rows.length;
  const kpiCards: { label: string; value: number | undefined; sub: string; icon: ReactNode; tone: string; to: Tab | null }[] = [
    { label: "Total Stock Items", value: k?.total, sub: "", icon: <Layers size={26} />, tone: "mint", to: null },
    { label: "In Stock", value: k?.inStock, sub: k ? pct(k.inStock) : "", icon: <CheckCircle2 size={26} />, tone: "mint", to: "current" },
    { label: "Low Stock", value: k?.low, sub: k ? pct(k.low) : "", icon: <AlertTriangle size={26} />, tone: "amber", to: "low" },
    { label: "Zero Stock", value: k?.zero, sub: k ? (k.zero === 1 ? " product" : " products") : "", icon: <XCircle size={26} />, tone: "red", to: "zero" },
  ];
  const tabs: [Tab, string, number | undefined, ReactNode][] = [["current", "Current Stock", t?.current, <Boxes key="c" size={18} />], ["low", "Low Stock", t?.low, <AlertTriangle key="l" size={18} />], ["expiry", "Near Expiry", t?.nearExpiry, <Calendar key="e" size={18} />], ["zero", "Zero Stock", t?.zero, <Clock key="z" size={18} />]];

  return <div className="vo-wrap">
    <div className="vo-head"><div><h1>Inventory</h1><p>Monitor stock levels, batches and expiry dates.</p></div>
      <div className="vo-head-actions"><button className="od-btn primary iv-add" onClick={() => setEntryOpen(true)} type="button"><Plus size={18} /> Stock Entry</button>
        <button className="vo-btn" disabled={exporting || !pg?.total} onClick={() => void exportCsv()} type="button"><Download size={18} /> {exporting ? "Exporting…" : "Export"}</button></div></div>
    {notice && <div className="vd-state od-flash" role="status">{notice}</div>}

    <div className="iv-kpis">{kpiCards.map((c) => <button className="iv-kpi" disabled={!c.to} key={c.label} onClick={() => c.to && change(() => setTab(c.to as Tab))} type="button">
      <span className={`vd-kpi-icon ${c.tone === "red" ? "red" : c.tone}`}>{c.icon}</span><span className="vd-kpi-body"><small>{c.label}</small><strong>{c.value === undefined ? "—" : c.value.toLocaleString("en-IN")}<em>{c.sub}</em></strong></span></button>)}</div>

    <section className="vo-card">
      <div className="vo-tabs iv-tabs" role="tablist">{tabs.map(([key, label, count, icon]) => <button aria-selected={tab === key} className={tab === key ? "active" : ""} key={key} onClick={() => change(() => setTab(key))} role="tab" type="button">{icon}<span><span className="long">{label}</span><span className="short">{label.replace(" Stock", "")}</span>{count !== undefined ? ` (${count.toLocaleString("en-IN")})` : ""}</span></button>)}</div>
      <div className="iv-filters">
        <label className="vo-search"><Search size={18} /><input aria-label="Search stock" onChange={(e) => onSearch(e.target.value)} placeholder="Search product / drug name..." type="search" value={qInput} /></label>
        {!zeroTab && <><label className="vo-search iv-batch"><input aria-label="Batch number" onChange={(e) => change(() => setBatch(e.target.value))} placeholder="Batch No." type="search" value={batch} /></label>
        <label className="vo-select"><select aria-label="Manufacturer" onChange={(e) => change(() => setManufacturerId(e.target.value))} value={manufacturerId}><option value="">Manufacturer</option>{facets?.manufacturers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select><ChevronDown size={16} /></label>
        <label className="vo-select"><select aria-label="Category" onChange={(e) => change(() => setCategoryId(e.target.value))} value={categoryId}><option value="">Category</option>{facets?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><ChevronDown size={16} /></label></>}
        <button className="vo-btn ghost" disabled={!dirty} onClick={reset} type="button"><RotateCcw size={16} /> Reset</button>
      </div>

      {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} />{error === "denied" ? "You do not have permission to view inventory for this pharmacy." : "Could not load inventory. Check your connection and try again."}{error === "failed" && <button onClick={() => setVersion((v) => v + 1)} type="button">Retry</button>}</div>
        : loading && !data ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
          : !shown ? <div className="vd-state vo-empty"><Pill size={22} /><div><strong>{zeroTab ? (q ? "No matching product is out of stock." : "No product is out of stock.") : k && !k.total ? "No stock added yet." : "No stock found."}</strong><br />{zeroTab ? "Products appear here when nothing is left to sell." : k && !k.total ? "Use Stock Entry to add your first batch." : "Try changing your search, tab or filters."}</div></div>
            : <>
              {zeroTab ? <ul className="iv-zero-list">{zeroProducts.map((p) => <li key={`${p.productId}-${p.branchId}`}>
                <span className="vo-card-icon"><Pill size={22} /></span>
                <span className="iv-zero-body"><strong>{p.name}</strong><small>{[p.manufacturer, p.branch, p.lastStockAt ? `Last stock movement ${dmy(p.lastStockAt.slice(0, 10))}` : ""].filter(Boolean).join(" · ")}</small></span>
                <span className="vo-pill bad">Zero Stock</span>
                <button className="vo-view" onClick={() => setEntryOpen(true)} type="button"><Plus size={16} /> Stock Entry</button></li>)}</ul> : <>
              <div aria-busy={loading} className={`vo-table-wrap ${loading ? "loading" : ""}`}><table className="vo-table iv-table">
                <thead><tr><th>Product</th><th>Batch No.</th><th>Expiry Date</th><th>Mfg. Date</th><th>Dosage</th><th className="num">Available Qty</th><th className="num">Purchase Price (₹)</th><th className="num">Sale Price (₹)</th><th className="num">Stock Value (₹)</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>{rows.map((r) => { const st = STATUS[r.status]; return <tr key={r.id}>
                  <td><strong>{r.productName}</strong>{r.manufacturer && <small>{r.manufacturer}</small>}</td><td>{r.batchNumber}</td>
                  <td>{dmy(r.expiryDate)}{r.expiryStatus !== "valid" && <span className={`iv-exp ${r.expiryStatus}`}>{r.expiryStatus === "expired" ? "Expired" : "Near expiry"}</span>}</td>
                  <td>{dmy(r.manufacturingDate)}</td><td>{r.dosage || "—"}</td><td className="num"><b className={r.availableQuantity === 0 ? "iv-zero" : ""}>{r.availableQuantity}</b></td>
                  <td className="num">{inr(r.purchasePricePaise)}</td><td className="num">{inr(r.salePricePaise)}</td><td className="num">{inr(r.stockValuePaise)}</td>
                  <td><span className={`vo-pill ${st.tone}`}>{st.label}</span></td>
                  <td><button aria-label={`View ${r.productName} batch ${r.batchNumber}`} className="vo-view" onClick={() => setViewRow(r)} type="button"><Eye size={16} /> View</button></td></tr>; })}</tbody></table></div>

              <ul className="vo-cards">{rows.map((r) => { const st = STATUS[r.status]; return <li key={r.id}><button className="vo-card-main" onClick={() => setViewRow(r)} type="button">
                <span className="vo-card-icon"><Pill size={22} /></span><span className="vo-card-body">
                  <span className="vo-card-top"><strong>{r.productName}</strong><span className={`vo-pill small ${st.tone}`}>{st.label}</span></span>
                  <small>Batch: {r.batchNumber} · Exp: {dmy(r.expiryDate)}</small><small>Qty: <b>{r.availableQuantity}</b> · {inr(r.salePricePaise)}</small></span><ChevronRight className="vo-card-go" size={20} /></button></li>; })}</ul>
              </>}

              {pg && <div className="vo-pager"><span>Showing {pg.total ? (pg.page - 1) * pg.pageSize + 1 : 0}–{Math.min(pg.total, pg.page * pg.pageSize)} of {pg.total.toLocaleString("en-IN")} {zeroTab ? "products" : "items"}</span>
                {pg.totalPages > 1 && <nav aria-label="Pagination"><button aria-label="Previous page" disabled={pg.page <= 1} onClick={() => setPage(pg.page - 1)} type="button"><ChevronLeft size={18} /></button>
                  {pagesOf(pg.page, pg.totalPages).map((n, i) => n === "…" ? <span className="gap" key={`g${i}`}>…</span> : <button aria-current={n === pg.page ? "page" : undefined} className={n === pg.page ? "active" : ""} key={n} onClick={() => setPage(n)} type="button">{n}</button>)}
                  <button aria-label="Next page" disabled={pg.page >= pg.totalPages} onClick={() => setPage(pg.page + 1)} type="button"><ChevronRight size={18} /></button></nav>}</div>}
            </>}
    </section>

    {entryOpen && <StockEntryDrawer onClose={() => setEntryOpen(false)} onOpenProductMaster={() => { setEntryOpen(false); onOpenProductMaster(); }} onSaved={(message) => { setEntryOpen(false); setNotice(message); setVersion((v) => v + 1); }} />}
    {viewRow && <ViewDrawer onClose={() => setViewRow(null)} row={viewRow} />}
  </div>;
}
