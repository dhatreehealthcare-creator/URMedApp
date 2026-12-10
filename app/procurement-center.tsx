"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ClipboardList, Truck, Wallet } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { PurchaseLifecycleCenter } from "./purchase-lifecycle-center";
import type { VendorBranchDto } from "../lib/vendor-branches";

type Ledger = { id: number; accountCode: string; entryDate: string; description: string; debitPaise: number; creditPaise: number; referenceId: number };
type PurchaseSummaryKpis = { totalPosThisMonth: number; pendingDeliveries: number; supplierPaymentsDuePaise: number; recentGrnsThisMonth: number };

function money(paise: number) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
}

async function payload<T>(response: Response): Promise<T> {
  const raw = await response.text();
  let data: Record<string, unknown> = {};
  try { data = raw ? JSON.parse(raw) as Record<string, unknown> : {}; } catch { data = { error: raw }; }
  if (!response.ok) throw new Error(String(data.error || (response.status === 401 ? "Sign in with an active vendor account to continue" : "The procurement request could not be completed")));
  return data as T;
}

/**
 * Goods receiving and purchase accounts. New purchase orders are created only
 * on the Purchase Orders screen, and suppliers only on the Suppliers screen.
 */
export function ProcurementCenter() {
  const [ledger, setLedger] = useState<Ledger[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [branches, setBranches] = useState<VendorBranchDto[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<number>(0);
  const [kpis, setKpis] = useState<PurchaseSummaryKpis | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      const [purchaseResponse, branchResponse, kpiResponse] = await Promise.all([
        authenticatedFetch("/api/purchases", { cache: "no-store" }),
        authenticatedFetch("/api/vendor/branches", { cache: "no-store" }),
        authenticatedFetch("/api/vendor/purchases/summary", { cache: "no-store" }),
      ]);
      setLedger((await payload<{ ledger: Ledger[] }>(purchaseResponse)).ledger);
      if (branchResponse.ok) {
        const data = (await branchResponse.json()) as { activeBranchId: number; branches: VendorBranchDto[] };
        setBranches(data.branches ?? []);
        setActiveBranchId((previous) => previous || data.activeBranchId || 0);
      }
      if (kpiResponse.ok) setKpis(await kpiResponse.json() as PurchaseSummaryKpis);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Procurement data is unavailable"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (loading) return <section className="portal-panel"><div className="recovery-loading"><span className="catalogue-loader" /> Loading purchase records…</div></section>;

  return <div className="portal-stack procurement-live">
    {error && <div className="recovery-error" role="alert"><AlertTriangle size={18} /><span><strong>Action needed</strong><small>{error}</small></span><button className="portal-outline" onClick={() => void load()} type="button">Try again</button></div>}
    {kpis && <div className="portal-metrics">
      <article><span className="blue"><ClipboardList size={20} /></span><div><small>Total POs this month</small><strong>{kpis.totalPosThisMonth.toLocaleString("en-IN")}</strong><em>Draft through received</em></div></article>
      <article><span className="amber"><Truck size={20} /></span><div><small>Pending deliveries</small><strong>{kpis.pendingDeliveries.toLocaleString("en-IN")}</strong><em>Approved or partially received</em></div></article>
      <article><span className="red"><Wallet size={20} /></span><div><small>Supplier payments due</small><strong>{money(kpis.supplierPaymentsDuePaise)}</strong><em>Unpaid or partly paid</em></div></article>
      <article><span className="green"><CheckCircle2 size={20} /></span><div><small>Recent GRNs processed</small><strong>{kpis.recentGrnsThisMonth.toLocaleString("en-IN")}</strong><em>This month</em></div></article>
    </div>}
    {branches.length > 0 && (
      <div className="branch-switcher-bar">
        <div>
          <strong>Receiving Branch</strong>
          <small>Stock inward and purchase receipts post directly to this pharmacy branch.</small>
        </div>
        <div className="branch-switcher-controls">
          <select aria-label="Select branch for purchase orders" onChange={(event) => setActiveBranchId(Number(event.target.value))} value={activeBranchId}>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name} ({branch.branchCode})</option>)}
          </select>
        </div>
      </div>
    )}
    <PurchaseLifecycleCenter branchId={activeBranchId || undefined} onChanged={() => void load()} />
    <section className="portal-panel"><div className="portal-panel-heading compact"><div><span className="portal-kicker">DOUBLE-ENTRY LEDGER</span><h2>Received purchase accounts</h2></div></div><div className="ledger-list live-ledger-list">{ledger.map((entry) => <div key={entry.id}><span>{entry.entryDate}</span><div><strong>{entry.accountCode.replaceAll("_", " ")}</strong><small>{entry.description}</small></div><em>{entry.debitPaise ? `Dr ${money(entry.debitPaise)}` : `Cr ${money(entry.creditPaise)}`}</em></div>)}{!ledger.length && <p className="cart-empty">No purchase accounts have been posted yet.</p>}</div></section>
  </div>;
}
