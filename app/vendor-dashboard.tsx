"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Boxes, CalendarClock, CheckCircle2, PackageX, ShieldCheck, ShoppingBag, TrendingDown, TrendingUp, Truck, Wallet } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./vendor-dashboard.module.css";

type DashboardKpis = {
  todaysOrders: number;
  todaysRevenuePaise: number;
  inventoryItems: number;
  lowStockAlerts: number;
  expiredProducts: number;
  totalOrders: number;
  pendingReview: number;
  approvedOrders: number;
  outForDelivery: number;
  totalSalesPaise: number;
  totalProducts: number;
  nearExpiry: number;
  zeroStock: number;
};

type DailyTrendPoint = { day: string; revenuePaise: number };
type WeeklyOrdersPoint = { day: string; onlineCount: number; offlineCount: number };
type RecentOrder = {
  id: number;
  orderNumber: string;
  customerName: string;
  itemPreview: string;
  totalPaise: number;
  orderStatus: string;
  prescriptionStatus: string;
};

type DashboardPayload = {
  kpis: DashboardKpis | null;
  dailyTrend: DailyTrendPoint[];
  weeklyOrders: WeeklyOrdersPoint[];
  recentOrders: RecentOrder[];
};

function formatRupees(paise: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(paise / 100);
}

function statusPillClass(status: string): string {
  if (status === "completed" || status === "verified") return styles.badgeGreen;
  if (status === "cancelled") return styles.badgeRed;
  return styles.badgeAmber;
}

function statusLabel(orderStatus: string, prescriptionStatus: string): string {
  if (prescriptionStatus === "pending_review" || prescriptionStatus === "clarification_required") return "Pending Review";
  if (orderStatus === "completed") return "Verified";
  if (orderStatus === "cancelled") return "Cancelled";
  return orderStatus.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function percentChange(current: number, previous: number): number | null {
  if (!previous) return null;
  return ((current - previous) / previous) * 100;
}

function TrendBadge({ value }: { value: number | null }) {
  if (value === null) return null;
  const up = value >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return <span className={up ? styles.trendUp : styles.trendDown}><Icon size={12} /> {Math.abs(value).toFixed(1)}%</span>;
}

export function VendorDashboard({ onViewAllOrders }: { onViewAllOrders?: () => void } = {}) {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authenticatedFetch("/api/vendor/dashboard", { cache: "no-store" });
      if (!response.ok) throw new Error("Dashboard data is unavailable right now.");
      setData(await response.json() as DashboardPayload);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Dashboard data is unavailable right now.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const kpis = data?.kpis ?? { todaysOrders: 0, todaysRevenuePaise: 0, inventoryItems: 0, lowStockAlerts: 0, expiredProducts: 0, totalOrders: 0, pendingReview: 0, approvedOrders: 0, outForDelivery: 0, totalSalesPaise: 0, totalProducts: 0, nearExpiry: 0, zeroStock: 0 };
  const donutData = [
    { name: "Fulfilled today", value: kpis.todaysOrders },
    { name: "Remaining capacity", value: Math.max(0, 50 - kpis.todaysOrders) },
  ];

  // Day-over-day trend derived from the same 7-day series already fetched for the charts
  // (today vs yesterday) — no extra API calls, no fabricated percentages.
  const trend = data?.dailyTrend ?? [];
  const weekly = data?.weeklyOrders ?? [];
  const revenueTrend = trend.length >= 2 ? percentChange(trend[trend.length - 1].revenuePaise, trend[trend.length - 2].revenuePaise) : null;
  const ordersTrend = weekly.length >= 2
    ? percentChange(
      weekly[weekly.length - 1].onlineCount + weekly[weekly.length - 1].offlineCount,
      weekly[weekly.length - 2].onlineCount + weekly[weekly.length - 2].offlineCount,
    )
    : null;

  return (
    <section className={styles.wrap}>
      {error && <div className={styles.errorState}><AlertTriangle size={14} /> {error}</div>}

      <div className={styles.kpiGrid}>
        <article className={styles.kpiCard}>
          <small>Total Orders</small>
          <div className={styles.kpiValueRow}><strong>{kpis.totalOrders.toLocaleString("en-IN")}</strong><ShoppingBag className={styles.inlineIconGreen} size={14} /></div>
          <TrendBadge value={ordersTrend} />
        </article>
        <article className={styles.kpiCard}>
          <small>Pending Review</small>
          <div className={styles.kpiValueRow}><strong>{kpis.pendingReview.toLocaleString("en-IN")}</strong><ShieldCheck className={styles.inlineIconGreen} size={14} /></div>
          <span className={styles.kpiSubtext}>(Prescription)</span>
        </article>
        <article className={styles.kpiCard}>
          <small>Approved Orders</small>
          <div className={styles.kpiValueRow}><strong>{kpis.approvedOrders.toLocaleString("en-IN")}</strong><CheckCircle2 className={styles.inlineIconGreen} size={14} /></div>
        </article>
        <article className={styles.kpiCard}>
          <small>Out for Delivery</small>
          <div className={styles.kpiValueRow}><strong>{kpis.outForDelivery.toLocaleString("en-IN")}</strong><Truck className={styles.inlineIconGreen} size={14} /></div>
        </article>
        <article className={styles.kpiCard}>
          <small>Total Sales</small>
          <div className={styles.kpiValueRow}><strong>{formatRupees(kpis.totalSalesPaise)}</strong><Wallet className={styles.inlineIconGreen} size={14} /></div>
          <TrendBadge value={revenueTrend} />
        </article>
      </div>

      <div className={`${styles.kpiGrid} ${styles.kpiGridFour}`}>
        <article className={styles.kpiCard}>
          <small>Total Products</small>
          <div className={styles.kpiValueRow}><strong>{kpis.totalProducts.toLocaleString("en-IN")}</strong><Boxes className={styles.inlineIconGreen} size={14} /></div>
        </article>
        <article className={styles.kpiCard}>
          <small>Low Stock</small>
          <div className={styles.kpiValueRow}><strong>{kpis.lowStockAlerts.toLocaleString("en-IN")}</strong><span className={styles.circleAmber}><AlertTriangle size={12} /></span></div>
        </article>
        <article className={styles.kpiCard}>
          <small>Near Expiry</small>
          <div className={styles.kpiValueRow}><strong>{kpis.nearExpiry.toLocaleString("en-IN")}</strong><span className={styles.circleAmber}><CalendarClock size={12} /></span></div>
          <span className={styles.kpiSubtext}>(Next 3 Months)</span>
        </article>
        <article className={styles.kpiCard}>
          <small>Zero Stock</small>
          <div className={styles.kpiValueRow}><strong>{kpis.zeroStock.toLocaleString("en-IN")}</strong><span className={styles.circleRed}><PackageX size={12} /></span></div>
        </article>
      </div>

      <div className={styles.chartGrid}>
        <article className={styles.chartCard}>
          <div className={styles.chartHead}><h3>Sales Overview</h3><span className={styles.rangePill}>Last 7 Days</span></div>
          <ResponsiveContainer height={200} width="100%">
            <AreaChart data={data?.dailyTrend ?? []}>
              <defs>
                <linearGradient id="dashboardRevenueFill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="5%" stopColor="var(--brand-green, #087F5B)" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="var(--brand-green, #087F5B)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#edf2f0" vertical={false} />
              <XAxis dataKey="day" fontSize={9} tickLine={false} axisLine={false} />
              <YAxis fontSize={9} tickLine={false} axisLine={false} tickFormatter={(value: number) => { const rupees = value / 100; return rupees >= 1000 ? `${Math.round(rupees / 1000)}K` : `${Math.round(rupees)}`; }} />
              <Tooltip formatter={(value) => formatRupees(Number(value ?? 0))} />
              <Area dataKey="revenuePaise" fill="url(#dashboardRevenueFill)" stroke="var(--brand-green, #087F5B)" strokeWidth={2} type="monotone" />
            </AreaChart>
          </ResponsiveContainer>
        </article>

        <article className={styles.chartCard}>
          <div className={styles.chartHead}><h3>Weekly Orders Chart</h3></div>
          <ResponsiveContainer height={200} width="100%">
            <BarChart data={data?.weeklyOrders ?? []}>
              <CartesianGrid stroke="#edf2f0" vertical={false} />
              <XAxis dataKey="day" fontSize={9} tickLine={false} axisLine={false} />
              <YAxis fontSize={9} tickLine={false} axisLine={false} />
              <Tooltip />
              <Bar dataKey="offlineCount" fill="var(--brand-navy, #102A43)" name="Offline" radius={[4, 4, 0, 0]} />
              <Bar dataKey="onlineCount" fill="var(--brand-green, #087F5B)" name="Online" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </article>

        <article className={styles.chartCard}>
          <div className={styles.chartHead}><h3>Today vs Capacity</h3></div>
          <ResponsiveContainer height={200} width="100%">
            <PieChart>
              <Pie data={donutData} dataKey="value" innerRadius={55} outerRadius={75} paddingAngle={2} startAngle={90} endAngle={-270}>
                <Cell fill="var(--brand-green, #087F5B)" />
                <Cell fill="#e2e8f0" />
              </Pie>
              <Tooltip />
            </PieChart>
          </ResponsiveContainer>
          <div className={styles.donutLegend}>
            <span><i className={styles.dot} style={{ background: "var(--brand-green, #087F5B)" }} /> Fulfilled today</span>
            <span><i className={styles.dot} style={{ background: "#e2e8f0" }} /> Remaining capacity</span>
          </div>
        </article>
      </div>

      <div className={styles.tablePanel}>
        <div className={styles.tablePanelHead}><h3>Recent Orders</h3>{onViewAllOrders && <button className={styles.viewAllLink} onClick={onViewAllOrders} type="button">View All</button>}</div>
        {loading
          ? <div className={styles.loadingState}>Loading recent orders…</div>
          : !data?.recentOrders.length
            ? <div className={styles.emptyState}>No online orders yet.</div>
            : <table className={styles.table}>
              <thead><tr><th>Order ID</th><th>Customer</th><th>Amount</th><th>Status</th></tr></thead>
              <tbody>
                {data.recentOrders.map((order) => <tr key={order.id}>
                  <td>{order.orderNumber}</td>
                  <td>{order.customerName}</td>
                  <td>{formatRupees(order.totalPaise)}</td>
                  <td><span className={`${styles.statusPill} ${statusPillClass(statusLabel(order.orderStatus, order.prescriptionStatus) === "Pending Review" ? "pending" : order.orderStatus)}`}>{statusLabel(order.orderStatus, order.prescriptionStatus)}</span></td>
                </tr>)}
              </tbody>
            </table>}
      </div>
    </section>
  );
}
