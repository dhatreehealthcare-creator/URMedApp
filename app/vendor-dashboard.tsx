"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, PackageX, ShoppingBag, TrendingUp } from "lucide-react";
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

export function VendorDashboard() {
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

  const kpis = data?.kpis ?? { todaysOrders: 0, todaysRevenuePaise: 0, inventoryItems: 0, lowStockAlerts: 0, expiredProducts: 0 };
  const donutData = [
    { name: "Fulfilled today", value: kpis.todaysOrders },
    { name: "Remaining capacity", value: Math.max(0, 50 - kpis.todaysOrders) },
  ];

  return (
    <section className={styles.wrap}>
      {error && <div className={styles.errorState}><AlertTriangle size={14} /> {error}</div>}

      <div className={styles.kpiGrid}>
        <article className={styles.kpiCard}>
          <small>Today&apos;s Orders</small>
          <div className={styles.kpiValueRow}><strong>{kpis.todaysOrders.toLocaleString("en-IN")}</strong><ShoppingBag className={styles.inlineIconGreen} size={14} /></div>
        </article>
        <article className={styles.kpiCard}>
          <small>Revenue</small>
          <div className={styles.kpiValueRow}><strong>{formatRupees(kpis.todaysRevenuePaise)}</strong><TrendingUp className={styles.inlineIconGreen} size={14} /></div>
        </article>
        <article className={styles.kpiCard}>
          <small>Inventory Items</small>
          <div className={styles.kpiValueRow}><strong>{kpis.inventoryItems.toLocaleString("en-IN")}</strong></div>
        </article>
        <article className={styles.kpiCard}>
          <small>Low Stock Alerts</small>
          <div className={styles.kpiValueRow}><strong>{kpis.lowStockAlerts.toLocaleString("en-IN")}</strong><span className={styles.circleAmber}><AlertTriangle size={12} /></span></div>
        </article>
        <article className={styles.kpiCard}>
          <small>Expired Products</small>
          <div className={styles.kpiValueRow}><strong>{kpis.expiredProducts.toLocaleString("en-IN")}</strong><span className={styles.circleRed}><PackageX size={12} /></span></div>
        </article>
      </div>

      <div className={styles.chartGrid}>
        <article className={styles.chartCard}>
          <div className={styles.chartHead}><h3>Daily Sales Trend</h3></div>
          <ResponsiveContainer height={200} width="100%">
            <AreaChart data={data?.dailyTrend ?? []}>
              <defs>
                <linearGradient id="dashboardRevenueFill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="5%" stopColor="#11885A" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#11885A" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#edf2f0" vertical={false} />
              <XAxis dataKey="day" fontSize={9} tickLine={false} axisLine={false} />
              <YAxis fontSize={9} tickLine={false} axisLine={false} tickFormatter={(value: number) => `${Math.round(value / 100)}`} />
              <Tooltip formatter={(value) => formatRupees(Number(value ?? 0))} />
              <Area dataKey="revenuePaise" fill="url(#dashboardRevenueFill)" stroke="#11885A" strokeWidth={2} type="monotone" />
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
              <Bar dataKey="offlineCount" fill="#173550" name="Offline" radius={[4, 4, 0, 0]} />
              <Bar dataKey="onlineCount" fill="#11885A" name="Online" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </article>

        <article className={styles.chartCard}>
          <div className={styles.chartHead}><h3>Today vs Capacity</h3></div>
          <ResponsiveContainer height={200} width="100%">
            <PieChart>
              <Pie data={donutData} dataKey="value" innerRadius={55} outerRadius={75} paddingAngle={2} startAngle={90} endAngle={-270}>
                <Cell fill="#11885A" />
                <Cell fill="#e2e8f0" />
              </Pie>
              <Tooltip />
            </PieChart>
          </ResponsiveContainer>
          <div className={styles.donutLegend}>
            <span><i className={styles.dot} style={{ background: "#11885A" }} /> Fulfilled today</span>
            <span><i className={styles.dot} style={{ background: "#e2e8f0" }} /> Remaining capacity</span>
          </div>
        </article>
      </div>

      <div className={styles.tablePanel}>
        <h3>Recent Orders</h3>
        {loading
          ? <div className={styles.loadingState}>Loading recent orders…</div>
          : !data?.recentOrders.length
            ? <div className={styles.emptyState}>No online orders yet.</div>
            : <table className={styles.table}>
              <thead><tr><th>Order ID</th><th>Customer</th><th>Medicine</th><th>Amount</th><th>Status</th></tr></thead>
              <tbody>
                {data.recentOrders.map((order) => <tr key={order.id}>
                  <td>{order.orderNumber}</td>
                  <td>{order.customerName}</td>
                  <td>{order.itemPreview || "—"}</td>
                  <td>{formatRupees(order.totalPaise)}</td>
                  <td><span className={`${styles.statusPill} ${statusPillClass(statusLabel(order.orderStatus, order.prescriptionStatus) === "Pending Review" ? "pending" : order.orderStatus)}`}>{statusLabel(order.orderStatus, order.prescriptionStatus)}</span></td>
                </tr>)}
              </tbody>
            </table>}
      </div>
    </section>
  );
}
