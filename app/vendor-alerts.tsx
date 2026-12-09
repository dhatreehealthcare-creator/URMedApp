"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CalendarClock, PackageX, RefreshCw } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";

type AlertsKpis = { lowStockAlerts: number; nearExpiry: number; zeroStock: number };

// Reuses the same counts already computed for the dashboard KPI row (/api/vendor/dashboard) —
// no new business logic or endpoint. Item-level listing (which specific batches) needs a
// dedicated endpoint; see VENDOR-DECISIONS-AND-BLOCKERS.md.
export function VendorAlerts({ onOpenInventory, onOpenReports }: { onOpenInventory?: () => void; onOpenReports?: () => void }) {
  const [kpis, setKpis] = useState<AlertsKpis | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authenticatedFetch("/api/vendor/dashboard", { cache: "no-store" });
      if (!response.ok) throw new Error("Alerts are unavailable right now.");
      const payload = await response.json() as { kpis: AlertsKpis | null };
      setKpis(payload.kpis);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Alerts are unavailable right now.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  return (
    <div className="portal-stack">
      <section className="portal-panel">
        <div className="portal-panel-heading">
          <div><span className="portal-kicker">INVENTORY ALERTS</span><h2>Low stock, near expiry &amp; zero stock</h2><p>These counts reuse the same figures shown on the dashboard. Open Stock Entry or Reports for the itemised batch list.</p></div>
          <button aria-label="Refresh alerts" className="portal-outline" onClick={() => void load()} type="button"><RefreshCw size={15} /></button>
        </div>
        {error && <div className="recovery-error"><AlertTriangle size={18} /><span><strong>Action needed</strong><small>{error}</small></span></div>}
        {loading ? <div className="recovery-loading"><span className="catalogue-loader" /> Loading alerts…</div> : (
          <div className="portal-metrics">
            <article><span className="amber"><AlertTriangle size={20} /></span><div><small>Low Stock</small><strong>{(kpis?.lowStockAlerts ?? 0).toLocaleString("en-IN")}</strong><em>At or below reorder level</em></div></article>
            <article><span className="amber"><CalendarClock size={20} /></span><div><small>Near Expiry</small><strong>{(kpis?.nearExpiry ?? 0).toLocaleString("en-IN")}</strong><em>Expiring within 3 months</em></div></article>
            <article><span className="red"><PackageX size={20} /></span><div><small>Zero Stock</small><strong>{(kpis?.zeroStock ?? 0).toLocaleString("en-IN")}</strong><em>Out of stock now</em></div></article>
          </div>
        )}
        <div className="procurement-form-actions wide">
          {onOpenInventory && <button className="portal-outline" onClick={onOpenInventory} type="button">Open Stock Entry</button>}
          {onOpenReports && <button className="portal-outline" onClick={onOpenReports} type="button">Open Reports</button>}
        </div>
      </section>
    </div>
  );
}
