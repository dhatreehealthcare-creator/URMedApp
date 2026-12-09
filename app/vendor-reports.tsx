"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./vendor-reports.module.css";

type ReportsKpis = { totalRevenuePaise: number; totalOrders: number; unitsSold30d: number; currentStockUnits: number };
type RevenueTrendPoint = { day: number; currentPaise: number; previousPaise: number };
type TopSellingPoint = { productName: string; revenuePaise: number; unitsSold: number };
type CategoryPoint = { category: string; revenuePaise: number };
type MoverPoint = { productName: string; units: number };
type PeakHourPoint = { hour: number; orders: number };
type RepeatRatePoint = { week: string; totalOrders: number; repeatOrders: number };

type ReportsPayload = {
  kpis: ReportsKpis | null;
  revenueTrend: RevenueTrendPoint[];
  topSelling: TopSellingPoint[];
  salesByCategory: CategoryPoint[];
  movers: MoverPoint[];
  peakHours: PeakHourPoint[];
  repeatRate: RepeatRatePoint[];
};

const categoryColors = ["var(--brand-green, #087F5B)", "var(--brand-navy, #102A43)", "var(--warning-amber, #D97706)", "#CC3A40", "#5B8DEF", "#8E6CC6"];

function formatRupees(paise: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(paise / 100);
}

function formatHour(hour: number): string {
  const period = hour < 12 ? "AM" : "PM";
  const display = hour % 12 === 0 ? 12 : hour % 12;
  return `${display}${period}`;
}

export function VendorReports() {
  const [data, setData] = useState<ReportsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authenticatedFetch("/api/vendor/reports/summary", { cache: "no-store" });
      if (!response.ok) throw new Error("Sales analytics are unavailable right now.");
      setData(await response.json() as ReportsPayload);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Sales analytics are unavailable right now.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (loading) return <section className={styles.wrap}><div className={styles.loadingState}>Loading sales analytics…</div></section>;

  const kpis = data?.kpis ?? { totalRevenuePaise: 0, totalOrders: 0, unitsSold30d: 0, currentStockUnits: 0 };
  const avgOrderValuePaise = kpis.totalOrders > 0 ? Math.round(kpis.totalRevenuePaise / kpis.totalOrders) : 0;
  const turnoverRate = kpis.currentStockUnits > 0 ? kpis.unitsSold30d / kpis.currentStockUnits : null;

  const movers = data?.movers ?? [];
  const fastMovers = movers.slice(0, 5);
  const slowMovers = [...movers].reverse().slice(0, 5);

  const repeatRateData = (data?.repeatRate ?? []).map((point) => ({
    week: point.week,
    repeatPercent: point.totalOrders > 0 ? Math.round((point.repeatOrders / point.totalOrders) * 100) : 0,
  }));

  return <section className={styles.wrap}>
    {error && <div className={styles.errorState}><AlertTriangle size={14} /> {error}</div>}

    <p className={styles.reportCategoryHint}><Info size={12} /> Sales reporting is below. Inventory, near-expiry and zero-stock reporting already live on the Stock Entry and Alerts screens with real data — not duplicated here to avoid two sources of truth for the same numbers.</p>

    <div className={styles.kpiGrid}>
      <article className={styles.kpiCard}><small>Total Revenue</small><strong>{formatRupees(kpis.totalRevenuePaise)}</strong></article>
      <article className={styles.kpiCard}><small>Total Orders</small><strong>{kpis.totalOrders.toLocaleString("en-IN")}</strong></article>
      <article className={styles.kpiCard}><small>Average Order Value</small><strong>{formatRupees(avgOrderValuePaise)}</strong></article>
      <article className={styles.kpiCard}><small>Inventory Turnover Rate</small><strong>{turnoverRate !== null ? `${turnoverRate.toFixed(1)}x` : "—"}</strong></article>
    </div>

    <div className={styles.chartGrid3}>
      <article className={styles.chartCard}>
        <h3>Revenue Trend Over Time</h3>
        <p className="subtitle">Current month vs previous month, by day</p>
        <ResponsiveContainer height={210} width="100%">
          <LineChart data={data?.revenueTrend ?? []}>
            <CartesianGrid stroke="#edf2f0" vertical={false} />
            <XAxis dataKey="day" fontSize={9} tickLine={false} axisLine={false} />
            <YAxis fontSize={9} tickLine={false} axisLine={false} tickFormatter={(value: number) => `${Math.round(value / 100)}`} />
            <Tooltip formatter={(value) => formatRupees(Number(value ?? 0))} />
            <Line dataKey="currentPaise" dot={false} name="Current month" stroke="var(--brand-green, #087F5B)" strokeWidth={2} type="monotone" />
            <Line dataKey="previousPaise" dot={false} name="Previous month" stroke="var(--brand-navy, #102A43)" strokeDasharray="4 3" strokeWidth={2} type="monotone" />
          </LineChart>
        </ResponsiveContainer>
      </article>

      <article className={styles.chartCard}>
        <h3>Top Selling Medicines</h3>
        <p className="subtitle">By revenue, last 30 days</p>
        <ResponsiveContainer height={210} width="100%">
          <BarChart data={data?.topSelling ?? []} layout="vertical" margin={{ left: 10 }}>
            <CartesianGrid horizontal={false} stroke="#edf2f0" />
            <XAxis fontSize={9} tickLine={false} axisLine={false} type="number" tickFormatter={(value: number) => `${Math.round(value / 100)}`} />
            <YAxis dataKey="productName" fontSize={8} tickLine={false} axisLine={false} type="category" width={95} />
            <Tooltip formatter={(value) => formatRupees(Number(value ?? 0))} />
            <Bar dataKey="revenuePaise" fill="var(--brand-green, #087F5B)" radius={[0, 4, 4, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </article>

      <article className={styles.chartCard}>
        <h3>Sales by Category</h3>
        <p className="subtitle">Last 30 days</p>
        <ResponsiveContainer height={170} width="100%">
          <PieChart>
            <Pie data={(data?.salesByCategory ?? []).map((entry) => ({ ...entry, revenuePaise: Number(entry.revenuePaise) }))} dataKey="revenuePaise" innerRadius={48} nameKey="category" outerRadius={70} paddingAngle={2}>
              {(data?.salesByCategory ?? []).map((entry, index) => <Cell fill={categoryColors[index % categoryColors.length]} key={entry.category} />)}
            </Pie>
            <Tooltip formatter={(value) => formatRupees(Number(value ?? 0))} />
          </PieChart>
        </ResponsiveContainer>
        <div className={styles.donutLegend}>{(data?.salesByCategory ?? []).map((entry, index) => <span key={entry.category}><i className={styles.dot} style={{ background: categoryColors[index % categoryColors.length] }} /> {entry.category}</span>)}</div>
      </article>
    </div>

    <div className={styles.chartGrid2}>
      <article className={styles.chartCard}>
        <h3>Fast-Moving vs Slow-Moving Inventory</h3>
        <p className="subtitle">Units sold, last 30 days (active batches only)</p>
        <ResponsiveContainer height={200} width="100%">
          <BarChart data={[...fastMovers.map((item) => ({ ...item, group: "Fast" })), ...slowMovers.map((item) => ({ ...item, group: "Slow" }))]} layout="vertical" margin={{ left: 10 }}>
            <CartesianGrid horizontal={false} stroke="#edf2f0" />
            <XAxis fontSize={9} tickLine={false} axisLine={false} type="number" />
            <YAxis dataKey="productName" fontSize={8} tickLine={false} axisLine={false} type="category" width={95} />
            <Tooltip />
            <Bar dataKey="units">
              {[...fastMovers, ...slowMovers].map((item, index) => <Cell fill={index < fastMovers.length ? "var(--brand-green, #087F5B)" : "#CC3A40"} key={`${item.productName}-${index}`} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </article>

      <article className={styles.chartCard}>
        <h3>Peak Ordering Hours</h3>
        <p className="subtitle">Order volume by hour, last 30 days</p>
        <ResponsiveContainer height={200} width="100%">
          <BarChart data={data?.peakHours ?? []}>
            <CartesianGrid stroke="#edf2f0" vertical={false} />
            <XAxis dataKey="hour" fontSize={8} tickFormatter={formatHour} tickLine={false} axisLine={false} />
            <YAxis fontSize={9} tickLine={false} axisLine={false} />
            <Tooltip labelFormatter={(value) => formatHour(Number(value))} />
            <Bar dataKey="orders" fill="var(--brand-navy, #102A43)" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </article>
    </div>

    <div className={styles.chartGrid2}>
      <article className={styles.chartCard}>
        <h3>Repeat Customer Rate</h3>
        <p className="subtitle">Share of orders from returning customers, by week</p>
        <ResponsiveContainer height={180} width="100%">
          <LineChart data={repeatRateData}>
            <CartesianGrid stroke="#edf2f0" vertical={false} />
            <XAxis dataKey="week" fontSize={8} tickLine={false} axisLine={false} />
            <YAxis fontSize={9} tickLine={false} axisLine={false} tickFormatter={(value: number) => `${value}%`} />
            <Tooltip formatter={(value) => `${value}%`} />
            <Line dataKey="repeatPercent" dot={{ r: 3 }} name="Repeat rate" stroke="var(--brand-green, #087F5B)" strokeWidth={2} type="monotone" />
          </LineChart>
        </ResponsiveContainer>
      </article>

      <article className={styles.noteCard}>
        <strong style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--ink)", marginBottom: 6 }}><Info size={13} /> Customer demographics not available</strong>
        The age/location breakdown needs customer age and location data, which this app does not currently capture on customer accounts. Adding it would require a schema change and a decision on whether/how to collect it — flagging for a product decision rather than fabricating the chart.
      </article>
    </div>
  </section>;
}
