"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./admin-screens.module.css";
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

  if (loading) return <section className={styles.screen}><div className={styles.empty}>Loading purchases…</div></section>;

  return <div className={styles.stack}>
    {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={18} /><span>{error}</span><button className={styles.secondary} onClick={() => void load()} type="button">Try again</button></div>}
    {kpis && <div className={styles.metrics}>
      <div className={styles.metric}><span>Purchases this month</span><strong>{kpis.totalPosThisMonth.toLocaleString("en-IN")}</strong><small>from draft to received</small></div>
      <div className={`${styles.metric} ${kpis.pendingDeliveries > 0 ? styles.metricAlert : ""}`}><span>Goods still to arrive</span><strong>{kpis.pendingDeliveries.toLocaleString("en-IN")}</strong><small>approved or partly received</small></div>
      <div className={styles.metric}><span>Supplier payments due</span><strong>{money(kpis.supplierPaymentsDuePaise)}</strong><small>unpaid or part paid</small></div>
      <div className={styles.metric}><span>Receipts this month</span><strong>{kpis.recentGrnsThisMonth.toLocaleString("en-IN")}</strong></div>
    </div>}
    {branches.length > 0 && (
      <label className={styles.field}><span>Goods are added to the stock of</span>
        <select aria-label="Select branch for purchase orders" onChange={(event) => setActiveBranchId(Number(event.target.value))} value={activeBranchId}>
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name} ({branch.branchCode})</option>)}
        </select>
      </label>
    )}
    <PurchaseLifecycleCenter branchId={activeBranchId || undefined} onChanged={() => void load()} />
    <details className={styles.fold}>
      <summary>Purchase accounts</summary>
      <div className={styles.foldBody}>
        <ul className={styles.list}>{ledger.map((entry) => <li className={styles.todo} key={entry.id}><div className={styles.grow}><strong>{entry.accountCode.replaceAll("_", " ")}</strong><span className={styles.sub}>{entry.entryDate} · {entry.description}</span></div><span className={`${styles.pill} ${styles.grey}`}>{entry.debitPaise ? `Dr ${money(entry.debitPaise)}` : `Cr ${money(entry.creditPaise)}`}</span></li>)}{!ledger.length && <li className={styles.empty}>No purchase accounts posted yet.</li>}</ul>
      </div>
    </details>
  </div>;
}
