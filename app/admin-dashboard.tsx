"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle, ArrowDown, ArrowRight, ArrowUp, Boxes, CalendarDays, ChartColumnBig, ChevronRight, ClipboardList, FileText,
  IndianRupee, Package, RefreshCw, ShoppingCart, Store, Truck, UserPlus, UsersRound,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import type { AdminDashboardData, DashboardRange } from "../lib/admin-dashboard-metrics";
import { istDateString } from "../lib/date-controls";
import { indiaDateTime } from "../lib/india-time";
import type { AdminPendingCounts, AdminSection } from "./admin-portal-shell";
import styles from "./admin-portal.module.css";

const RANGES: { key: DashboardRange; label: string }[] = [{ key: "7d", label: "7 Days" }, { key: "30d", label: "30 Days" }, { key: "month", label: "This Month" }];

const count = (value: number) => value.toLocaleString("en-IN");
// Whole rupees are shown without paise; otherwise always two digits (₹97.20).
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const dayLabel = (day: string, withYear = false) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });

function axisLabel(paise: number) {
  const value = paise / 100;
  const short = (amount: number, suffix: string) => `${Number(amount.toFixed(1))}${suffix}`;
  if (Math.abs(value) >= 100_000) return short(value / 100_000, "L");
  if (Math.abs(value) >= 1_000) return short(value / 1_000, "K");
  return String(Number(value.toFixed(0)));
}

/** Round step so the axis reads 0, 5K, 10K and so on. */
function niceStep(range: number) {
  const rough = range / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  return power * ([1, 2, 2.5, 5, 10].find((factor) => factor * power >= rough) ?? 10);
}

/**
 * An amount over time: net sales here and on Sales Reports, spending on Expenses, delivered orders on Home Delivery.
 * A point can be a day, week or month. With unit "count", the value is a number of things rather than paise.
 */
export function SalesChart({ points, per = "day", measure = "Net sales", unit = "money" }: { points: { day: string; netSalesPaise: number; title?: string }[]; per?: string; measure?: string; unit?: "money" | "count" }) {
  const counting = unit === "count";
  const shownValue = (value: number) => (counting ? count(value) : rupees(value));
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setWidth(Math.max(240, element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const height = 220, left = 46, right = 18, top = 12, bottom = 28;
  const values = points.map((point) => point.netSalesPaise);
  const lowest = Math.min(0, ...values);
  // With nothing at all, still draw a readable axis (up to ₹1,000, or 5).
  const highest = Math.max(0, ...values) || (lowest ? 0 : counting ? 5 : 100_000);
  // Counts only step in whole numbers.
  const step = counting ? Math.max(1, Math.ceil(niceStep(highest - lowest))) : niceStep(highest - lowest);
  const max = Math.max(step, Math.ceil(highest / step) * step), min = Math.floor(lowest / step) * step;
  const x = (index: number) => left + (points.length === 1 ? (width - left - right) / 2 : (index * (width - left - right)) / (points.length - 1));
  const y = (value: number) => top + ((max - value) / (max - min)) * (height - top - bottom);
  const line = values.map((value, index) => {
    if (!index) return `M ${x(0)} ${y(value)}`;
    const middle = (x(index - 1) + x(index)) / 2;
    return `C ${middle} ${y(values[index - 1]!)} ${middle} ${y(value)} ${x(index)} ${y(value)}`;
  }).join(" ");
  const ticks: number[] = [];
  for (let tick = min; tick <= max + step / 2; tick += step) ticks.push(tick);
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor((width - left) / 64))));
  const labelled = (index: number) => (points.length - 1 - index) % every === 0;
  const markers = points.length <= 10;
  const shown = hover === null ? null : points[hover];

  return <div className={styles.chart} ref={box}>
    <svg aria-label={`${measure} per ${per} from ${dayLabel(points[0]!.day)} to ${dayLabel(points.at(-1)!.day)}`} height={height} role="img" width={width}
      onPointerLeave={() => setHover(null)}
      onPointerMove={(event) => {
        const position = event.clientX - event.currentTarget.getBoundingClientRect().left;
        const index = Math.round(((position - left) / Math.max(1, width - left - right)) * (points.length - 1));
        setHover(Math.min(points.length - 1, Math.max(0, index)));
      }}>
      <defs><linearGradient id="adminSalesFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#087F5B" stopOpacity=".24" /><stop offset="1" stopColor="#087F5B" stopOpacity=".02" /></linearGradient></defs>
      {ticks.map((tick) => <g key={tick}><line className={styles.grid} x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} /><text className={styles.tick} textAnchor="end" x={left - 8} y={y(tick) + 4}>{counting ? count(tick) : axisLabel(tick)}</text></g>)}
      {points.length > 1 && <path d={`${line} L ${x(points.length - 1)} ${y(0)} L ${x(0)} ${y(0)} Z`} fill="url(#adminSalesFill)" />}
      <path d={line} fill="none" stroke="#087F5B" strokeLinecap="round" strokeWidth="2.5" />
      {hover !== null && <line className={styles.crosshair} x1={x(hover)} x2={x(hover)} y1={top} y2={height - bottom} />}
      {points.map((point, index) => <g key={point.day}>
        {(markers || index === hover) && <circle cx={x(index)} cy={y(point.netSalesPaise)} fill="#fff" r="4.5" stroke="#087F5B" strokeWidth="2.5" />}
        {labelled(index) && <text className={styles.tick} textAnchor={index === points.length - 1 && points.length > 1 ? "end" : "middle"} x={x(index)} y={height - 8}>{dayLabel(point.day)}</text>}
      </g>)}
    </svg>
    {shown && <div className={styles.tooltip} style={{ left: Math.min(width - 130, Math.max(0, x(hover!) - 65)), top: Math.max(0, y(shown.netSalesPaise) - 54) }}><small>{shown.title ?? dayLabel(shown.day, true)}</small><strong>{shownValue(shown.netSalesPaise)}</strong></div>}
    <table className={styles.srOnly}><caption>{measure} per {per}</caption><tbody>{points.map((point) => <tr key={point.day}><th scope="row">{point.title ?? dayLabel(point.day, true)}</th><td>{shownValue(point.netSalesPaise)}</td></tr>)}</tbody></table>
  </div>;
}

function Kpi({ icon, tone, value, label, note, direction, onClick }: { icon: ReactNode; tone: string; value: string; label: string; note: string; direction?: "up" | "down"; onClick: () => void }) {
  return <button className={styles.kpi} onClick={onClick} type="button">
    <span className={`${styles.kpiIcon} ${styles[tone]}`}>{icon}</span>
    <span><strong>{value}</strong><span>{label}</span>
      <small className={direction === "up" ? styles.up : direction === "down" ? styles.down : ""}>{direction === "up" ? <ArrowUp size={14} /> : direction === "down" ? <ArrowDown size={14} /> : null}{note}</small>
    </span>
  </button>;
}

export function AdminDashboard({ onOpen, onPending }: {
  onOpen: (section: AdminSection, filter?: string) => void;
  onPending: (counts: AdminPendingCounts) => void;
}) {
  const [today] = useState(() => istDateString());
  const [date, setDate] = useState(today);
  const [range, setRange] = useState<DashboardRange>("7d");
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    try {
      const response = await authenticatedFetch(`/api/admin/dashboard?${new URLSearchParams({ range, date })}`, { cache: "no-store" });
      const payload = await response.json() as AdminDashboardData & { error?: string };
      if (!response.ok) throw new Error(payload.error || "The dashboard could not be loaded");
      if (request !== latest.current) return;
      setData(payload);
      onPending(payload.pending);
    } catch (reason) {
      if (request === latest.current) setError(reason instanceof Error ? reason.message : "The dashboard could not be loaded");
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [date, onPending, range]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const isToday = date === today;
  const kpis = data?.kpis;
  const change = kpis && kpis.previousSalesPaise > 0 ? ((kpis.salesPaise - kpis.previousSalesPaise) / kpis.previousSalesPaise) * 100 : null;
  const dayWord = isToday ? "today" : "that day";

  return <div className={styles.dashboard}>
    <div className={styles.titleRow}>
      <div><h1>Admin Dashboard</h1><p>Overview of registrations, stores, inventory, sales and operations.</p></div>
      <label className={styles.datePicker}>
        <CalendarDays size={19} />
        <span>{isToday ? "Today, " : ""}{dayLabel(date, true)}</span>
        <input aria-label="Dashboard date" max={today} min="2000-01-01" onChange={(event) => setDate(event.target.value || today)} onClick={(event) => event.currentTarget.showPicker?.()} type="date" value={date} />
      </label>
    </div>

    {error && <div className={styles.error} role="alert"><AlertTriangle size={18} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>}
    {!data && loading && <div aria-busy="true" className={styles.skeleton} role="status"><span>Loading the dashboard…</span><div>{[0, 1, 2, 3, 4].map((item) => <i key={item} />)}</div><i /></div>}

    {data && kpis && <div aria-busy={loading} className={loading ? styles.refreshing : undefined}>
      <div className={styles.kpis}>
        <Kpi direction={kpis.newRegistrations ? "up" : undefined} icon={<UsersRound size={28} />} label="Total Registrations" note={kpis.newRegistrations ? `+${count(kpis.newRegistrations)} ${dayWord}` : `None new ${dayWord}`} onClick={() => onOpen("registrations")} tone="green" value={count(kpis.totalRegistrations)} />
        <Kpi direction={kpis.newStoresThisWeek ? "up" : undefined} icon={<Store size={28} />} label="Registered Stores" note={kpis.newStoresThisWeek ? `+${count(kpis.newStoresThisWeek)} in 7 days` : "None new in 7 days"} onClick={() => onOpen("stores")} tone="mint" value={count(kpis.registeredStores)} />
        <Kpi icon={<Boxes size={28} />} label="Total Stock Units" note={`${count(kpis.availableUnits)} available to sell`} onClick={() => onOpen("stock_reports")} tone="purple" value={count(kpis.stockUnits)} />
        <Kpi direction={change === null || change === 0 ? undefined : change > 0 ? "up" : "down"} icon={<IndianRupee size={28} />} label={isToday ? "Today’s Sales" : "Sales that day"} note={change === null ? "No sales the day before" : `${change > 0 ? "+" : ""}${change.toFixed(1)}% vs ${isToday ? "yesterday" : "day before"}`} onClick={() => onOpen("sales_reports")} tone="amber" value={rupees(kpis.salesPaise)} />
        <Kpi direction={kpis.newHomeDeliveryOrders ? "up" : undefined} icon={<Truck size={28} />} label="Home Delivery Orders" note={`${kpis.newHomeDeliveryOrders ? `+${count(kpis.newHomeDeliveryOrders)}` : "None"} ${dayWord} · 30 days`} onClick={() => onOpen("delivery")} tone="red" value={count(kpis.homeDeliveryOrders)} />
      </div>

      <div className={styles.middle}>
        <section className={styles.card}>
          <header className={styles.cardHead}>
            <h2><ChartColumnBig size={22} /> Sales Trend</h2>
            <div aria-label="Chart period" className={styles.ranges} role="group">
              {RANGES.map((item) => <button aria-pressed={range === item.key} key={item.key} onClick={() => setRange(item.key)} type="button">{item.label}</button>)}
            </div>
          </header>
          <SalesChart points={data.trend} />
          {data.trend.every((point) => point.netSalesPaise === 0) && <p className={styles.chartNote}>No completed sales in this period.</p>}
        </section>

        <section className={styles.card}>
          <header className={styles.cardHead}><h2><ClipboardList size={22} /> Pending Actions</h2></header>
          <ul className={styles.pending}>
            {([
              ["New Vendor Registrations", data.pending.vendorRegistrations, <UserPlus key="v" size={21} />, () => onOpen("vendor_approvals")],
              ["New Product Approvals", data.pending.productApprovals, <Package key="p" size={21} />, () => onOpen("products")],
              ["Prescription Reviews", data.pending.prescriptionReviews, <FileText key="r" size={21} />, null],
              ["Low Stock Alerts", data.pending.lowStock, <AlertTriangle className={styles.warn} key="s" size={21} />, () => onOpen("stock_reports", "low")],
            ] as [string, number, ReactNode, (() => void) | null][]).map(([label, value, icon, open]) => {
              const body = <>{icon}<span>{label}{open ? null : <small>Reviewed by each pharmacy</small>}</span><b className={value ? styles.hot : ""}>{count(value)}</b>{open ? <ChevronRight size={18} /> : <i />}</>;
              return <li key={label}>{open ? <button onClick={open} type="button">{body}</button> : <div>{body}</div>}</li>;
            })}
          </ul>
        </section>
      </div>

      <div className={styles.tables}>
        <section className={styles.card}>
          <header className={styles.cardHead}><h2><UsersRound size={22} /> Recent Registrations</h2><button className={styles.viewAll} onClick={() => onOpen("registrations")} type="button">View All <ArrowRight size={16} /></button></header>
          {data.recentRegistrations.length ? <table className={styles.table}>
            <thead><tr><th>Name</th><th>Type</th><th>Location</th><th>Registered On</th><th>Status</th></tr></thead>
            <tbody>{data.recentRegistrations.map((row) => <tr key={row.id}>
              <td data-label="Name">{row.name}</td>
              <td data-label="Type"><span className={`${styles.pill} ${row.type === "customer" ? styles.purplePill : styles.greenPill}`}>{row.type[0]!.toUpperCase() + row.type.slice(1)}</span></td>
              <td data-label="Location">{row.location || "—"}</td>
              <td data-label="Registered On">{indiaDateTime(row.registeredAt)}</td>
              <td data-label="Status"><span className={`${styles.pill} ${styles[`${row.tone}Pill`]}`}>{row.label}</span></td>
            </tr>)}</tbody>
          </table> : <p className={styles.empty}>No registrations yet.</p>}
        </section>

        <section className={styles.card}>
          <header className={styles.cardHead}><h2><ShoppingCart size={22} /> Recent Orders</h2><button className={styles.viewAll} onClick={() => onOpen("delivery")} type="button">Delivery orders <ArrowRight size={16} /></button></header>
          {data.recentOrders.length ? <table className={styles.table}>
            <thead><tr><th>Order ID</th><th>Store</th><th>Type</th><th>Amount</th><th>Status</th></tr></thead>
            <tbody>{data.recentOrders.map((row) => <tr key={row.id}>
              <td data-label="Order ID">{row.orderNumber}</td>
              <td data-label="Store">{row.store}</td>
              <td data-label="Type"><span className={`${styles.pill} ${row.type === "Pickup" ? styles.purplePill : styles.greenPill}`}>{row.type}</span></td>
              <td data-label="Amount">{rupees(row.totalPaise)}</td>
              <td data-label="Status"><span className={`${styles.pill} ${styles[`${row.tone}Pill`]}`}>{row.label}</span></td>
            </tr>)}</tbody>
          </table> : <p className={styles.empty}>No online orders yet.</p>}
        </section>
      </div>
    </div>}
  </div>;
}
