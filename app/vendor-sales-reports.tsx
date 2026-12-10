"use client";

import { useCallback, useEffect, useState } from "react";
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle, ArrowRight, BarChart3, Calendar, ChevronLeft, ChevronRight, Clock, Download, Eye, Filter, IndianRupee,
  Laptop, Package, Pill, Receipt, RotateCcw, Search, ShoppingCart, Store, TrendingUp, Users, PieChart as PieIcon,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { ReceiptDialog, type ReceiptDetail } from "./vendor-pos-screen";
import { indiaDateTime } from "../lib/india-time";

type Tab = "overview" | "offline" | "online";
type Branch = { id: number; name: string };
type Common = { branches: Branch[]; branchId: number | null; canViewAllBranches: boolean; period: { from: string; to: string; days: number } };
type Overview = Common & {
  totals: { totalPaise: number; offlinePaise: number; onlinePaise: number; grossPaise: number; returnedPaise: number; orders: number; items: number; customers: number };
  change: Record<"totalPaise" | "offlinePaise" | "onlinePaise" | "orders" | "items" | "customers", number | null>;
  trend: { interval: "day" | "week" | "month"; points: Array<{ from: string; to: string; offlinePaise: number; onlinePaise: number }> };
  categories: Array<{ name: string; amountPaise: number; percent: number }>;
  topMedicines: Array<{ productId: number; name: string; tradeName: string; manufacturer: string; quantity: number; amountPaise: number }>;
  recent: Array<{ channel: "online" | "offline"; id: number; number: string; customer: string; soldAt: string; totalPaise: number }>;
};
type Pagination = { page: number; pageSize: number; total: number; totalPages: number };
type OfflineData = Common & {
  rows: Array<{ id: number; number: string; customer: string; soldAt: string; items: number; quantity: number; grossPaise: number; discountPaise: number; taxPaise: number; totalPaise: number; payment: string; status: string }>;
  summary: { count: number; grossPaise: number; discountPaise: number; taxPaise: number; totalPaise: number; returnedPaise: number };
  pagination: Pagination;
};
type OnlineData = Common & {
  rows: Array<{ id: number; number: string; customer: string; orderedAt: string; items: number; quantity: number; totalPaise: number; paymentStatus: string; orderStatus: string }>;
  summary: { count: number; totalPaise: number; completedCount: number; completedPaise: number; cancelledCount: number };
  pagination: Pagination;
};

const money = (paise: number) => `₹${((paise || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const shortMoney = (paise: number) => `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
const label = (value: string) => value.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const dayLabel = (date: string, year = false) => utc(date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const shift = (date: string, days: number) => new Date(utc(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);

const PRESETS = [["today", "Today"], ["yesterday", "Yesterday"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["month", "This month"], ["lastMonth", "Previous month"], ["custom", "Custom range"]] as const;
type Preset = typeof PRESETS[number][0];
function presetRange(preset: Exclude<Preset, "custom">, today: string) {
  if (preset === "today") return { from: today, to: today };
  if (preset === "yesterday") return { from: shift(today, -1), to: shift(today, -1) };
  if (preset === "7d") return { from: shift(today, -6), to: today };
  if (preset === "30d") return { from: shift(today, -29), to: today };
  const first = `${today.slice(0, 7)}-01`;
  if (preset === "month") return { from: first, to: today };
  const end = shift(first, -1);
  return { from: `${end.slice(0, 7)}-01`, to: end };
}

const COLORS = ["#087f5b", "#38b6e8", "#a78bfa", "#f6c945", "#f472b6", "#94a3b8"];
const tone: Record<string, string> = { completed: "ok", paid: "ok", delivered: "ok", cancelled: "bad", failed: "bad", returned: "bad", refunded: "neutral", partially_returned: "neutral", partially_refunded: "neutral" };
const pill = (value: string) => <span className={`vo-pill small ${tone[value] ?? "info"}`}>{label(value)}</span>;

async function fetchReport<T>(params: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await authenticatedFetch(`/api/vendor/reports/sales?${params}`, { cache: "no-store", signal });
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || (response.status === 403 ? "You do not have permission to view these reports." : response.status === 404 ? "That branch was not found." : "The report could not be loaded."));
  return body;
}

function Kpi({ title, value, change, icon, tint, days }: { title: string; value: string; change: number | null; icon: React.ReactNode; tint: string; days: number }) {
  const against = days === 1 ? "previous day" : `previous ${days} days`;
  return <div className="rp-kpi">
    <span className={`rp-kpi-icon ${tint}`}>{icon}</span>
    <div><span>{title}</span><strong>{value}</strong>
      {change === null ? <small>No earlier data to compare</small>
        : <small className={change < 0 ? "down" : "up"}>{change < 0 ? "▼" : "▲"} {Math.abs(change)}% <em>vs {against}</em></small>}
    </div>
  </div>;
}

const Empty = ({ text }: { text: string }) => <div className="vd-state vo-empty rp-empty"><BarChart3 size={22} /><div>{text}</div></div>;

function OverviewView({ data, onSale, onOrder, onProducts, onViewAll }: { data: Overview; onSale: (id: number) => void; onOrder: (id: number) => void; onProducts: () => void; onViewAll: (tab: Tab) => void }) {
  const t = data.totals;
  const days = data.period.days;
  const hasTrend = data.trend.points.some((p) => p.offlinePaise || p.onlinePaise);
  const points = data.trend.points.map((p) => ({ name: data.trend.interval === "month" ? utc(p.from).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" }) : dayLabel(p.from), offline: p.offlinePaise / 100, online: p.onlinePaise / 100 }));
  const categoryTotal = data.categories.reduce((sum, c) => sum + c.amountPaise, 0);
  return <>
    <div className="rp-kpis">
      <Kpi change={data.change.totalPaise} days={days} icon={<ShoppingCart size={22} />} tint="green" title="Total Sales" value={money(t.totalPaise)} />
      <Kpi change={data.change.offlinePaise} days={days} icon={<Receipt size={22} />} tint="blue" title="Offline Sales" value={money(t.offlinePaise)} />
      <Kpi change={data.change.onlinePaise} days={days} icon={<Laptop size={22} />} tint="violet" title="Online Sales" value={money(t.onlinePaise)} />
      <Kpi change={data.change.orders} days={days} icon={<Package size={22} />} tint="amber" title="Total Orders" value={t.orders.toLocaleString("en-IN")} />
      <Kpi change={data.change.items} days={days} icon={<Pill size={22} />} tint="green" title="Items Sold" value={t.items.toLocaleString("en-IN")} />
      <Kpi change={data.change.customers} days={days} icon={<Users size={22} />} tint="green" title="Unique Customers" value={t.customers.toLocaleString("en-IN")} />
    </div>
    <p className="rp-note">Completed, invoiced sales including GST, after discounts{t.returnedPaise ? `, less returns of ${money(t.returnedPaise)}` : ""}. Delivery fees are not included.</p>

    <div className="rp-charts">
      <section className="vp-card">
        <div className="rp-card-head"><h2><TrendingUp size={20} /> Sales Trend</h2><span className="rp-legend"><i style={{ background: COLORS[0] }} /> Offline Sales <i style={{ background: COLORS[1] }} /> Online Sales</span></div>
        {!hasTrend ? <Empty text="No sales in this period." />
          : <div aria-label={`Sales trend by ${data.trend.interval}`} className="rp-chart" role="img">
            <ResponsiveContainer height="100%" width="100%">
              <AreaChart data={points} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                <CartesianGrid stroke="#e5eeeb" vertical={false} />
                <XAxis dataKey="name" fontSize={12} minTickGap={12} tickLine={false} />
                <YAxis axisLine={false} fontSize={12} tickFormatter={(v: number) => `₹${v.toLocaleString("en-IN", { notation: v >= 100000 ? "compact" : "standard" })}`} tickLine={false} width={64} />
                <Tooltip formatter={(v, name) => [money(Math.round(Number(v) * 100)), name === "offline" ? "Offline" : "Online"]} />
                <Area dataKey="offline" dot={{ r: 3 }} fill={COLORS[0]} fillOpacity={0.14} isAnimationActive={false} stroke={COLORS[0]} strokeWidth={2} type="monotone" />
                <Area dataKey="online" dot={{ r: 3 }} fill={COLORS[1]} fillOpacity={0.14} isAnimationActive={false} stroke={COLORS[1]} strokeWidth={2} type="monotone" />
              </AreaChart>
            </ResponsiveContainer>
          </div>}
      </section>
      <section className="vp-card">
        <div className="rp-card-head"><h2><PieIcon size={20} /> Sales by Category</h2><span className="rp-legend">Share of sales amount</span></div>
        {!data.categories.length ? <Empty text="No category sales in this period." />
          : <div className="rp-donut-wrap">
            <div className="rp-donut">
              <ResponsiveContainer height="100%" width="100%"><PieChart>
                <Pie data={data.categories} dataKey="amountPaise" innerRadius="64%" isAnimationActive={false} nameKey="name" outerRadius="96%" stroke="none">
                  {data.categories.map((c, i) => <Cell fill={COLORS[i % COLORS.length]} key={c.name} />)}
                </Pie>
                <Tooltip formatter={(v, name) => [money(Number(v)), String(name)]} />
              </PieChart></ResponsiveContainer>
              <div className="rp-donut-center"><span>Total</span><strong>{shortMoney(categoryTotal)}</strong></div>
            </div>
            <ul>{data.categories.map((c, i) => <li key={c.name} title={money(c.amountPaise)}><i style={{ background: COLORS[i % COLORS.length] }} /><span>{c.name}</span><b>{c.percent}%</b></li>)}</ul>
          </div>}
      </section>
    </div>

    <div className="rp-tables">
      <section className="vp-card">
        <div className="rp-card-head"><h2><Pill size={20} /> Top Sold Medicines</h2></div>
        {!data.topMedicines.length ? <Empty text="No medicines sold in this period." />
          : <table className="rp-table"><thead><tr><th>#</th><th>Medicine (Trade Name)</th><th>Manufacturer</th><th className="num">Qty Sold</th><th className="num">Sales Amount (₹)</th></tr></thead>
            <tbody>{data.topMedicines.map((m, i) => <tr key={m.productId}><td data-label="Rank">{i + 1}</td>
              <td data-label="Medicine"><button className="rp-link" onClick={onProducts} title="Open Product Master" type="button">{m.name}{m.tradeName && m.tradeName !== m.name ? ` (${m.tradeName})` : ""}</button></td>
              <td data-label="Manufacturer">{m.manufacturer || "—"}</td><td className="num" data-label="Qty sold">{m.quantity.toLocaleString("en-IN")}</td><td className="num" data-label="Amount">{money(m.amountPaise)}</td></tr>)}</tbody></table>}
      </section>
      <section className="vp-card">
        <div className="rp-card-head"><h2><Clock size={20} /> Recent Sales</h2><button className="rp-link strong" onClick={() => onViewAll("offline")} type="button">View All <ArrowRight size={15} /></button></div>
        {!data.recent.length ? <Empty text="No completed sales in this period." />
          : <table className="rp-table"><thead><tr><th>Sale No</th><th>Type</th><th>Customer</th><th>Date &amp; Time</th><th className="num">Amount (₹)</th></tr></thead>
            <tbody>{data.recent.map((s) => <tr key={`${s.channel}:${s.id}`}><td data-label="Sale no"><button className="rp-link" onClick={() => (s.channel === "offline" ? onSale(s.id) : onOrder(s.id))} type="button">{s.number}</button></td>
              <td data-label="Type">{s.channel === "offline" ? "Offline (POS)" : "Online"}</td><td data-label="Customer">{s.customer}</td><td data-label="Date and time">{indiaDateTime(s.soldAt)}</td><td className="num" data-label="Amount">{money(s.totalPaise)}</td></tr>)}</tbody></table>}
      </section>
    </div>
  </>;
}

function Pager({ pagination, onPage, what }: { pagination: Pagination; onPage: (page: number) => void; what: string }) {
  const { page, pageSize, total, totalPages } = pagination;
  if (!total) return null;
  return <div className="vo-pager"><span>Showing {(page - 1) * pageSize + 1}–{Math.min(total, page * pageSize)} of {total.toLocaleString("en-IN")} {what}</span>
    <nav aria-label="Report pages">
      <button aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)} type="button"><ChevronLeft size={16} /></button>
      <span>{page} / {totalPages}</span>
      <button aria-label="Next page" disabled={page >= totalPages} onClick={() => onPage(page + 1)} type="button"><ChevronRight size={16} /></button>
    </nav></div>;
}

function OfflineView({ data, onSale, onPage }: { data: OfflineData; onSale: (id: number) => void; onPage: (page: number) => void }) {
  const s = data.summary;
  return <section className="vp-card">
    <dl className="rp-summary">
      <div><dt>Sales</dt><dd>{s.count.toLocaleString("en-IN")}</dd></div><div><dt>Subtotal</dt><dd>{money(s.grossPaise)}</dd></div><div><dt>Discount</dt><dd>{money(s.discountPaise)}</dd></div>
      <div><dt>GST</dt><dd>{money(s.taxPaise)}</dd></div><div><dt>Grand total</dt><dd>{money(s.totalPaise)}</dd></div><div><dt>Returned</dt><dd>{money(s.returnedPaise)}</dd></div>
    </dl>
    {!data.rows.length ? <Empty text="No offline sales match these filters." />
      : <table className="rp-table wide"><thead><tr><th>Sale Number</th><th>Customer</th><th>Date &amp; Time</th><th className="num">Items</th><th className="num">Qty</th><th className="num">Subtotal</th><th className="num">Discount</th><th className="num">GST</th><th className="num">Grand Total</th><th>Payment</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>{data.rows.map((r) => <tr key={r.id}><td data-label="Sale number"><strong>{r.number}</strong></td><td data-label="Customer">{r.customer}</td><td data-label="Date and time">{indiaDateTime(r.soldAt)}</td>
          <td className="num" data-label="Items">{r.items}</td><td className="num" data-label="Quantity">{r.quantity}</td><td className="num" data-label="Subtotal">{money(r.grossPaise)}</td><td className="num" data-label="Discount">{money(r.discountPaise)}</td><td className="num" data-label="GST">{money(r.taxPaise)}</td><td className="num" data-label="Grand total"><strong>{money(r.totalPaise)}</strong></td>
          <td data-label="Payment">{r.payment.toUpperCase()}</td><td data-label="Status">{pill(r.status)}</td><td data-label="Action"><button aria-label={`View sale ${r.number}`} className="rp-view" onClick={() => onSale(r.id)} type="button"><Eye size={17} /> View</button></td></tr>)}</tbody></table>}
    <Pager onPage={onPage} pagination={data.pagination} what="sales" />
  </section>;
}

function OnlineView({ data, onOrder, onPage }: { data: OnlineData; onOrder: (id: number) => void; onPage: (page: number) => void }) {
  const s = data.summary;
  return <section className="vp-card">
    <dl className="rp-summary">
      <div><dt>Orders</dt><dd>{s.count.toLocaleString("en-IN")}</dd></div><div><dt>Order value</dt><dd>{money(s.totalPaise)}</dd></div>
      <div><dt>Completed sales</dt><dd>{s.completedCount.toLocaleString("en-IN")}</dd></div><div><dt>Completed value</dt><dd>{money(s.completedPaise)}</dd></div><div><dt>Cancelled</dt><dd>{s.cancelledCount.toLocaleString("en-IN")}</dd></div>
    </dl>
    <p className="rp-note">Every online order placed in the period. Only completed, invoiced orders count as sales.</p>
    {!data.rows.length ? <Empty text="No online orders match these filters." />
      : <table className="rp-table wide"><thead><tr><th>Order Number</th><th>Customer</th><th>Date &amp; Time</th><th className="num">Items</th><th className="num">Qty</th><th className="num">Order Amount</th><th>Payment Status</th><th>Order Status</th><th>Action</th></tr></thead>
        <tbody>{data.rows.map((r) => <tr key={r.id}><td data-label="Order number"><strong>{r.number}</strong></td><td data-label="Customer">{r.customer}</td><td data-label="Date and time">{indiaDateTime(r.orderedAt)}</td>
          <td className="num" data-label="Items">{r.items}</td><td className="num" data-label="Quantity">{r.quantity}</td><td className="num" data-label="Order amount"><strong>{money(r.totalPaise)}</strong></td>
          <td data-label="Payment">{pill(r.paymentStatus)}</td><td data-label="Order status">{pill(r.orderStatus)}</td><td data-label="Action"><button aria-label={`View order ${r.number}`} className="rp-view" onClick={() => onOrder(r.id)} type="button"><Eye size={17} /> View</button></td></tr>)}</tbody></table>}
    <Pager onPage={onPage} pagination={data.pagination} what="orders" />
  </section>;
}

export function VendorSalesReports({ onOpenPos, onViewOrder, onOpenProducts }: { onOpenPos: () => void; onViewOrder: (id: number) => void; onOpenProducts: () => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [preset, setPreset] = useState<Preset>("7d");
  const [range, setRange] = useState(() => presetRange("7d", istToday()));
  const [draft, setDraft] = useState(range);
  const [branchId, setBranchId] = useState("all");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [allBranches, setAllBranches] = useState(true);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [payment, setPayment] = useState("all");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; tab: Tab; data: unknown } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [receipt, setReceipt] = useState<ReceiptDetail | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => { setSearch(searchInput.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const query = useCallback(() => {
    const params = new URLSearchParams({ view: tab, from: range.from, to: range.to, branchId });
    if (tab !== "overview") {
      if (search) params.set("q", search);
      params.set("payment", payment);
      params.set("status", status);
      params.set("page", String(page));
    }
    return params;
  }, [tab, range, branchId, search, payment, status, page]);

  const rangeProblem = draft.from && draft.to && draft.from > draft.to ? "The start date must not be after the end date." : "";
  const key = `${query()}#${version}`;
  useEffect(() => {
    const controller = new AbortController();
    fetchReport<Common>(query(), controller.signal)
      .then((data) => {
        setLoaded({ key, tab, data });
        setBranches(data.branches);
        setAllBranches(data.canViewAllBranches);
        if (!data.canViewAllBranches && data.branchId) setBranchId(String(data.branchId));
      })
      .catch((reason: Error) => { if (!controller.signal.aborted) setFailure({ key, message: reason.message || "The report could not be loaded." }); });
    return () => controller.abort();
  }, [key, query, tab]);

  const error = failure?.key === key ? failure.message : "";
  const loading = loaded?.key !== key && !error;
  const data = loaded && loaded.tab === tab ? loaded.data : null;

  const choosePreset = (value: Preset) => {
    setPreset(value);
    if (value !== "custom") { const next = presetRange(value, istToday()); setRange(next); setDraft(next); setPage(1); }
  };
  const setCustom = (next: { from: string; to: string }) => {
    setDraft(next);
    if (next.from && next.to && next.from <= next.to) { setRange(next); setPage(1); }
  };
  const switchTab = (next: Tab) => { setTab(next); setPayment("all"); setStatus("all"); setSearchInput(""); setSearch(""); setPage(1); setNotice(""); };
  const reset = () => { choosePreset("7d"); if (allBranches) setBranchId("all"); switchTab(tab); };

  const openSale = async (id: number) => {
    setNotice("");
    try {
      const response = await authenticatedFetch(`/api/vendor/pos/sales/${id}`, { cache: "no-store" });
      const body = await response.json() as { receipt?: ReceiptDetail; error?: string };
      if (!response.ok || !body.receipt) throw new Error(body.error || "The receipt could not be opened.");
      setReceipt(body.receipt);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "The receipt could not be opened.");
    }
  };

  const download = async (format: "csv" | "pdf") => {
    setExportOpen(false); setExporting(true); setNotice("");
    try {
      const params = query();
      params.set("format", format);
      const response = await authenticatedFetch(`/api/vendor/reports/sales?${params}`, { cache: "no-store" });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error || "Export failed. Please try again.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `medby-${tab}-sales-${range.from}-to-${range.to}.${format}`;
      document.body.appendChild(link); link.click(); link.remove();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "Export failed. Please try again.");
    } finally { setExporting(false); }
  };

  const payments = tab === "offline" ? ["cash", "upi", "card", "credit"] : ["pending", "paid", "partially_refunded", "refunded", "failed"];
  const statuses = tab === "offline" ? ["completed", "partially_returned", "returned"] : ["placed", "confirmed", "accepted", "processing", "out_for_delivery", "delivered", "completed", "cancelled"];

  return <div className="vo-wrap vp-wrap rp-wrap">
    <nav aria-label="Sales" className="vp-tabs">
      <button onClick={onOpenPos} type="button"><ShoppingCart size={17} /> Offline Sales (POS)</button>
      <button aria-current="page" className="active" type="button"><BarChart3 size={17} /> Sales Reports</button>
    </nav>
    <div className="vo-head rp-head">
      <div><h1>Sales Reports</h1><p>Track and analyze your pharmacy sales performance.</p></div>
      <div className={`rp-controls ${filtersOpen ? "open" : ""}`}>
        <label className="vp-branch rp-date"><Calendar size={18} /><select aria-label="Date range" onChange={(e) => choosePreset(e.target.value as Preset)} value={preset}>
          {PRESETS.map(([value, text]) => <option key={value} value={value}>{value === preset && value !== "custom" ? `${dayLabel(range.from)} – ${dayLabel(range.to, true)}` : text}</option>)}</select></label>
        <button aria-expanded={filtersOpen} aria-label="More filters" className="od-btn rp-filter-toggle" onClick={() => setFiltersOpen((v) => !v)} type="button"><Filter size={18} /></button>
        <label className="vp-branch rp-extra"><Store size={18} /><select aria-label="Branch" disabled={!allBranches} onChange={(e) => { setBranchId(e.target.value); setPage(1); }} value={branchId}>
          {allBranches && <option value="all">All Branches</option>}{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <div className="rp-export rp-extra">
          <button aria-expanded={exportOpen} aria-haspopup="menu" className="od-btn" disabled={exporting} onClick={() => setExportOpen((v) => !v)} type="button"><Download size={18} /> {exporting ? "Exporting…" : "Export"}</button>
          {exportOpen && <div className="rp-menu" role="menu"><button onClick={() => void download("csv")} role="menuitem" type="button">CSV (Excel)</button><button onClick={() => void download("pdf")} role="menuitem" type="button">PDF</button></div>}
        </div>
      </div>
    </div>
    {preset === "custom" && <div className="rp-custom">
      <label className="iv-field"><span>From</span><input max={istToday()} onChange={(e) => setCustom({ ...draft, from: e.target.value })} type="date" value={draft.from} /></label>
      <label className="iv-field"><span>To</span><input max={istToday()} onChange={(e) => setCustom({ ...draft, to: e.target.value })} type="date" value={draft.to} /></label>
      {rangeProblem && <p className="vp-hint warn" role="alert">{rangeProblem}</p>}
    </div>}

    <div aria-label="Report" className="vo-tabs rp-tabs" role="tablist">
      {([["overview", "Overview", "Overview"], ["offline", "Offline Sales Report", "Offline Sales"], ["online", "Online Sales Report", "Online Sales"]] as const).map(([value, long, short]) =>
        <button aria-selected={tab === value} className={tab === value ? "active" : ""} key={value} onClick={() => switchTab(value)} role="tab" type="button"><span className="long">{long}</span><span className="short">{short}</span></button>)}
    </div>

    {tab !== "overview" && <div className="rp-filters">
      <label className="vo-search"><Search size={18} /><input aria-label="Search report" onChange={(e) => setSearchInput(e.target.value)} placeholder={tab === "offline" ? "Search sale number or customer..." : "Search order number or customer..."} type="search" value={searchInput} /></label>
      <label className="vo-select"><select aria-label={tab === "offline" ? "Payment method" : "Payment status"} onChange={(e) => { setPayment(e.target.value); setPage(1); }} value={payment}><option value="all">{tab === "offline" ? "All payment methods" : "All payment statuses"}</option>{payments.map((v) => <option key={v} value={v}>{tab === "offline" ? v.toUpperCase() : label(v)}</option>)}</select></label>
      <label className="vo-select"><select aria-label={tab === "offline" ? "Sale status" : "Order status"} onChange={(e) => { setStatus(e.target.value); setPage(1); }} value={status}><option value="all">{tab === "offline" ? "All sale statuses" : "All order statuses"}</option>{statuses.map((v) => <option key={v} value={v}>{label(v)}</option>)}</select></label>
      <button className="od-btn" onClick={reset} type="button"><RotateCcw size={16} /> Reset</button>
    </div>}

    {notice && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {notice}</div>}
    {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error} <button className="od-btn" onClick={() => setVersion((v) => v + 1)} type="button">Retry</button></div>
      : !data ? <div aria-busy="true" aria-label="Loading report" className="rp-loading"><div className="vd-skeleton vo-skeleton" /><div className="vd-skeleton vo-skeleton" /></div>
        : <div aria-busy={loading} className={loading ? "rp-body loading" : "rp-body"}>
          {tab === "overview" ? <OverviewView data={data as Overview} onOrder={onViewOrder} onProducts={onOpenProducts} onSale={(id) => void openSale(id)} onViewAll={switchTab} />
            : tab === "offline" ? <OfflineView data={data as OfflineData} onPage={setPage} onSale={(id) => void openSale(id)} />
              : <OnlineView data={data as OnlineData} onOrder={onViewOrder} onPage={setPage} />}
        </div>}
    {Boolean(data) && !error && tab === "overview" && <button className="rp-link strong rp-reset" onClick={reset} type="button"><RotateCcw size={14} /> Reset filters</button>}
    <p className="rp-note"><IndianRupee size={13} /> Amounts in Indian rupees. Dates follow Indian Standard Time.</p>
    {receipt && <ReceiptDialog fresh={false} onClose={() => setReceipt(null)} receipt={receipt} />}
  </div>;
}
