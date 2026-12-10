"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, Boxes, CalendarClock, ChevronDown, ChevronRight, IndianRupee, PackagePlus, ShieldCheck, ShoppingBag, TrendingDown, TrendingUp } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { authenticatedFetch } from "./marketplace-client";
import type { VendorNavKey } from "./vendor-portal-shell";

type Kpis = {
  todaysOrders: number; yesterdaysOrders: number; todaysRevenuePaise: number; yesterdaysRevenuePaise: number; pendingReview: number;
  totalItems: number; inStockItems: number; lowStockAlerts: number; zeroStock: number; nearExpiry: number;
};
type RecentOrder = { id: number; orderNumber: string; customerName: string; totalPaise: number; orderStatus: string; prescriptionStatus: string; orderType?: string };
type ExpiryAlert = { id: number; productName: string; batchNumber: string; expiryDate: string; quantity: number };
type Payload = {
  kpis: Kpis | null;
  dailyTrend: { day: string; revenuePaise: number }[];
  recentOrders: RecentOrder[];
  expiryAlerts?: ExpiryAlert[];
  store?: { businessName: string; address: string } | null;
  days?: number;
};

export type DashboardSummary = { businessName?: string; address?: string; pendingPrescriptions?: number };

const DAY_OPTIONS = [7, 14, 30] as const;
const inr = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(paise / 100);
const inrShort = (paise: number) => { const r = paise / 100; return r >= 100000 ? `₹${(r / 100000).toFixed(1)}L` : r >= 1000 ? `₹${(r / 1000).toFixed(r >= 10000 ? 0 : 1)}K` : `₹${Math.round(r)}`; };
const change = (now: number, before?: number) => (before === undefined || before === 0 ? null : ((now - before) / before) * 100);
const prettyStatus = (status: string) => status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const dateLabel = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function orderTypeOf(order: RecentOrder) {
  if (order.orderType && order.orderType !== "online") return "Offline";
  return order.prescriptionStatus && order.prescriptionStatus !== "not_required" ? "Prescription" : "Standard";
}
function statusTone(status: string) {
  if (["completed", "delivered", "verified"].includes(status)) return "ok";
  if (["cancelled", "rejected", "failed"].includes(status)) return "bad";
  if (["pending", "pending_review", "placed", "confirmed"].includes(status)) return "warn";
  return "info";
}

function Delta({ value, suffix }: { value: number | null; suffix: string }) {
  if (value === null) return null;
  const up = value >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return <span className={`vd-delta ${up ? "up" : "down"}`}><Icon size={13} /> {up ? "+" : "−"}{Math.abs(value).toFixed(0)}% {suffix}</span>;
}

function Section({ loading, error, onRetry, children }: { loading: boolean; error: boolean; onRetry: () => void; children: ReactNode }) {
  if (error) return <div className="vd-state error" role="alert"><AlertTriangle size={16} /> Could not load this section. <button onClick={onRetry} type="button">Retry</button></div>;
  if (loading) return <div aria-busy="true" className="vd-skeleton" />;
  return <>{children}</>;
}

export function VendorDashboard({ onNavigate, onSummary, businessName }: { onNavigate?: (key: VendorNavKey) => void; onSummary?: (summary: DashboardSummary) => void; businessName?: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [days, setDays] = useState<number>(7);

  const load = useCallback(async (range: number) => {
    setLoading(true); setError(false);
    try {
      const response = await authenticatedFetch(`/api/vendor/dashboard?days=${range}`, { cache: "no-store" });
      if (!response.ok) throw new Error("dashboard");
      setData(await response.json() as Payload);
    } catch { setError(true); } finally { setLoading(false); }
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(days); }, [days, load]);

  useEffect(() => {
    if (data) onSummary?.({ businessName: data.store?.businessName, address: data.store?.address, pendingPrescriptions: data.kpis?.pendingReview });
  }, [data, onSummary]);

  const go = (key: VendorNavKey) => () => onNavigate?.(key);
  const k = data?.kpis ?? null;
  const name = data?.store?.businessName || businessName || "your pharmacy";
  const todayLabel = new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  const start = new Date(); start.setDate(start.getDate() - (days - 1));
  const rangeLabel = `${start.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })} – ${todayLabel}`;

  // The same figures as the Inventory screen: stock batches, and products with nothing left to sell.
  const total = k?.totalItems ?? 0;
  const pct = (n: number) => (total ? `${((n / total) * 100).toFixed(1)}%` : "0%");
  const soldOut = k ? Math.max(0, k.totalItems - k.inStockItems - k.lowStockAlerts) : 0;
  const donut = [{ name: "In Stock", value: k?.inStockItems ?? 0, color: "#087F5B" }, { name: "Low Stock", value: k?.lowStockAlerts ?? 0, color: "#F5B301" }, { name: "Empty batches", value: soldOut, color: "#CBD5E1" }];
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const daysLeft = (iso: string) => Math.ceil((new Date(`${iso.slice(0, 10)}T00:00:00Z`).getTime() - today.getTime()) / 86400000);

  const kpis: { key: string; label: string; value: string; icon: ReactNode; tone: string; foot: ReactNode; to: VendorNavKey }[] = k ? [
    { key: "orders", label: "Today's Orders", value: k.todaysOrders.toLocaleString("en-IN"), icon: <ShoppingBag size={26} />, tone: "green", foot: <Delta suffix="vs yesterday" value={change(k.todaysOrders, k.yesterdaysOrders)} />, to: "orders" },
    { key: "rx", label: "Pending Prescription Reviews", value: k.pendingReview.toLocaleString("en-IN"), icon: <ShieldCheck size={26} />, tone: "mint", foot: null, to: "prescriptions" },
    { key: "low", label: "Low Stock Items", value: k.lowStockAlerts.toLocaleString("en-IN"), icon: <AlertTriangle size={26} />, tone: "amber", foot: k.zeroStock ? <span className="vd-delta down">{k.zeroStock.toLocaleString("en-IN")} {k.zeroStock === 1 ? "product" : "products"} out of stock</span> : null, to: "inventory" },
    { key: "rev", label: "Today's Revenue", value: inr(k.todaysRevenuePaise), icon: <IndianRupee size={26} />, tone: "green", foot: <Delta suffix="vs yesterday" value={change(k.todaysRevenuePaise, k.yesterdaysRevenuePaise)} />, to: "reports" },
  ] : [];

  return <div className="vd-wrap">
    <div className="vd-heading">
      <div><h1>Welcome back, {name}</h1><p>Here&apos;s what&apos;s happening at your pharmacy today.</p></div>
      <div className="vd-filters">
        <label className="vd-select"><CalendarClockIcon /><select aria-label="Date range" onChange={(event) => setDays(Number(event.target.value))} value={days}>
          {DAY_OPTIONS.map((option) => <option key={option} value={option}>Last {option} Days</option>)}</select><ChevronDown size={15} /></label>
        <span className="vd-range">{rangeLabel}</span>
      </div>
    </div>

    <Section error={error} loading={loading && !data} onRetry={() => void load(days)}>
      <div className="vd-kpis">
        {kpis.map((card) => <button className="vd-kpi" key={card.key} onClick={go(card.to)} type="button">
          <span className={`vd-kpi-icon ${card.tone}`}>{card.icon}</span>
          <span className="vd-kpi-body"><small>{card.label}</small><strong>{card.value}</strong>{card.foot}</span>
          <ChevronRight className="vd-kpi-go" size={20} />
        </button>)}
      </div>
    </Section>

    <div className="vd-quick">
      <h2>Quick Actions</h2>
      <div className="vd-quick-grid">
        <button onClick={go("prescriptions")} type="button"><ShieldCheck size={22} /><span>Review Prescriptions</span></button>
        <button onClick={go("orders")} type="button"><ShoppingBag size={22} /><span>View Orders</span></button>
        <button onClick={go("products")} type="button"><PackagePlus size={22} /><span>Add Product</span></button>
        <button onClick={go("inventory")} type="button"><Boxes size={22} /><span>Update Inventory</span></button>
      </div>
    </div>

    <div className="vd-grid2">
      <section className="vd-card">
        <div className="vd-card-head"><h2>Sales Trend <small>(Last {days} Days)</small></h2></div>
        <Section error={error} loading={loading} onRetry={() => void load(days)}>
          {data && data.dailyTrend.some((point) => point.revenuePaise > 0)
            ? <div className="vd-chart"><ResponsiveContainer height={240} width="100%">
              <BarChart data={data.dailyTrend} margin={{ top: 24, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#e7efec" vertical={false} />
                <XAxis axisLine={false} dataKey="day" fontSize={12} tickLine={false} />
                <YAxis axisLine={false} fontSize={11} tickFormatter={(value: number) => inrShort(value)} tickLine={false} width={52} />
                <Bar dataKey="revenuePaise" radius={[6, 6, 0, 0]}>
                  {data.dailyTrend.map((_, index) => <Cell fill={index === data.dailyTrend.length - 1 ? "#087F5B" : "#9ADBBE"} key={index} />)}
                  {data.dailyTrend.length <= 14 && <LabelList dataKey="revenuePaise" fill="#102A43" fontSize={11} formatter={(value) => inrShort(Number(value))} position="top" />}
                </Bar>
              </BarChart>
            </ResponsiveContainer></div>
            : <div className="vd-state">No sales recorded in this period yet.</div>}
        </Section>
      </section>

      <section className="vd-card">
        <div className="vd-card-head"><h2>Inventory Overview</h2><button className="vd-link" onClick={go("inventory")} type="button">Open <ArrowRight size={15} /></button></div>
        <Section error={error} loading={loading && !data} onRetry={() => void load(days)}>
          {k && total > 0 ? <div className="vd-inv">
            <div className="vd-donut"><ResponsiveContainer height={190} width={190}><PieChart>
              <Pie data={donut} dataKey="value" innerRadius={58} outerRadius={84} paddingAngle={1} startAngle={90} endAngle={-270} stroke="none">{donut.map((slice) => <Cell fill={slice.color} key={slice.name} />)}</Pie>
            </PieChart></ResponsiveContainer><div className="vd-donut-center"><strong>{total.toLocaleString("en-IN")}</strong><span>Total Items</span></div></div>
            <ul className="vd-legend">{donut.filter((slice) => slice.value > 0 || slice.name !== "Empty batches").map((slice) => <li key={slice.name}><i style={{ background: slice.color }} /><span>{slice.name}</span><b>{slice.value.toLocaleString("en-IN")} <em>({pct(slice.value)})</em></b></li>)}
              <li><i style={{ background: "#E5484D" }} /><span>Zero Stock</span><b>{k.zeroStock.toLocaleString("en-IN")} <em>{k.zeroStock === 1 ? "product" : "products"}</em></b></li></ul>
          </div> : <div className="vd-state">No stock added yet. Use Update Inventory to add your first batch.</div>}
        </Section>
      </section>
    </div>

    <div className="vd-grid2">
      <section className="vd-card">
        <div className="vd-card-head"><h2>Recent Orders</h2><button className="vd-link" onClick={go("orders")} type="button">View All Orders <ArrowRight size={15} /></button></div>
        <Section error={error} loading={loading && !data} onRetry={() => void load(days)}>
          {data && data.recentOrders.length ? <div className="vd-table-wrap"><table className="vd-table">
            <thead><tr><th>Order ID</th><th>Customer</th><th>Amount</th><th>Type</th><th>Status</th></tr></thead>
            <tbody>{data.recentOrders.slice(0, 5).map((order) => <tr key={`${order.orderType}-${order.id}`} onClick={go("orders")}>
              <td data-label="Order ID">{order.orderNumber}</td><td data-label="Customer">{order.customerName || "Walk-in"}</td><td data-label="Amount">{inr(order.totalPaise)}</td>
              <td data-label="Type"><span className="vd-type">{orderTypeOf(order)}</span></td>
              <td data-label="Status"><span className={`vd-pill ${statusTone(order.orderStatus)}`}>{prettyStatus(order.orderStatus)}</span></td>
            </tr>)}</tbody></table></div>
            : <div className="vd-state">No orders yet. New online and offline orders will appear here.</div>}
        </Section>
      </section>

      <section className="vd-card">
        <div className="vd-card-head"><h2>Expiry Alerts <small>(Next 3 Months)</small></h2><button className="vd-link" onClick={go("alerts")} type="button">View All Alerts <ArrowRight size={15} /></button></div>
        <Section error={error} loading={loading && !data} onRetry={() => void load(days)}>
          {data?.expiryAlerts?.length ? <div className="vd-table-wrap"><table className="vd-table">
            <thead><tr><th>Product</th><th>Batch No.</th><th>Expiry</th><th>Qty</th></tr></thead>
            <tbody>{data.expiryAlerts.map((row) => { const left = daysLeft(row.expiryDate); return <tr key={row.id} onClick={go("alerts")}>
              <td data-label="Product">{row.productName}</td><td data-label="Batch No.">{row.batchNumber}</td><td data-label="Expiry">{dateLabel(row.expiryDate)}</td>
              <td data-label="Qty"><span className={`vd-qty ${left <= 30 ? "bad" : left <= 60 ? "warn" : "ok"}`} title={`${left} days left`}>{row.quantity.toLocaleString("en-IN")}</span></td>
            </tr>; })}</tbody></table></div>
            : <div className="vd-state"><CalendarClockIcon /> No batches expire in the next 3 months.</div>}
        </Section>
      </section>
    </div>
  </div>;
}

function CalendarClockIcon() { return <CalendarClock size={17} aria-hidden="true" />; }
