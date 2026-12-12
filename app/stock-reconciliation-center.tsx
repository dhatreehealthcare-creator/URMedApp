"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { indiaDateTime } from "../lib/india-time";
import styles from "./admin-screens.module.css";

type InventoryRow = {
  id: number;
  productName: string;
  batchNumber: string;
  expiryDate: string | null;
  quantity: number;
  reservedQuantity: number;
  availableQuantity: number;
  lastCountedAt: string | null;
  ledgerBalance: number | null;
};

type ReconciliationData = {
  canAdjust: boolean;
  summary: { totalBatches: number; neverCounted: number; countedLast30Days: number; reservationConflicts: number; ledgerMismatches: number };
  inventory: InventoryRow[];
  reasons: Array<{ code: string; label: string; direction: string; requiresNotes: number }>;
  adjustments: Array<{ id: number; adjustmentNumber: string; productName: string; batchNumber: string; reasonLabel: string; quantityBefore: number; quantityDelta: number; balanceAfter: number; notes: string; actorName: string; createdAt: string }>;
  counts: Array<{ id: number; sessionNumber: string; scopeLabel: string; lineCount: number; varianceLineCount: number; netVarianceQuantity: number; actorName: string; completedAt: string }>;
};

async function parseResponse<T>(response: Response): Promise<T> {
  const value = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(value.error || "Inventory reconciliation failed"));
  return value as T;
}

export function StockReconciliationCenter({ branchId, view = "count" }: { branchId?: number; view?: "count" | "fix" }) {
  const [data, setData] = useState<ReconciliationData | null>(null);
  const [selected, setSelected] = useState<Record<number, boolean>>({});
  const [counted, setCounted] = useState<Record<number, string>>({});
  const [manualKey, setManualKey] = useState(() => crypto.randomUUID());
  const [countKey, setCountKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const qs = branchId ? `?branchId=${branchId}` : "";
    const response = await authenticatedFetch(`/api/vendor/inventory-reconciliation${qs}`, { cache: "no-store" });
    const value = await parseResponse<ReconciliationData>(response);
    setData(value);
    setSelected({});
    setCounted((current) => Object.fromEntries(value.inventory.map((item) => [item.id, current[item.id] ?? String(item.quantity)])));
  }, [branchId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load().catch((reason) => setError(reason instanceof Error ? reason.message : "Inventory reconciliation is unavailable"));
  }, [load]);

  const selectedCount = useMemo(() => data?.inventory.filter((item) => selected[item.id]) ?? [], [data, selected]);

  const adjust = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!data) return;
    setBusy("adjust"); setError(""); setMessage("");
    try {
      const form = event.currentTarget;
      const values = Object.fromEntries(new FormData(form).entries());
      const inventory = data.inventory.find((item) => item.id === Number(values.inventoryId));
      if (!inventory) throw new Error("Choose an inventory batch");
      const result = await parseResponse<{ duplicate: boolean; adjustmentNumber: string }>(await authenticatedFetch("/api/vendor/inventory-reconciliation", {
        method: "POST",
        body: JSON.stringify({
          action: "adjust", branchId: branchId || undefined, idempotencyKey: manualKey, inventoryId: inventory.id,
          expectedQuantity: inventory.quantity, quantityDelta: Number(values.quantityDelta),
          reasonCode: values.reasonCode, notes: values.notes,
        }),
      }));
      setMessage(`${result.adjustmentNumber} ${result.duplicate ? "was already saved" : "was saved"}.`);
      setManualKey(crypto.randomUUID());
      form.reset();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Inventory adjustment failed");
    } finally { setBusy(""); }
  };

  const completeCount = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!data || !selectedCount.length) { setError("Select at least one batch to count"); return; }
    setBusy("count"); setError(""); setMessage("");
    try {
      const form = event.currentTarget;
      const values = Object.fromEntries(new FormData(form).entries());
      const result = await parseResponse<{ duplicate: boolean; sessionNumber: string; varianceLineCount: number }>(await authenticatedFetch("/api/vendor/inventory-reconciliation", {
        method: "POST",
        body: JSON.stringify({
          action: "count", branchId: branchId || undefined, idempotencyKey: countKey, scopeLabel: values.scopeLabel, notes: values.notes,
          lines: selectedCount.map((item) => ({ inventoryId: item.id, expectedQuantity: item.quantity, countedQuantity: Number(counted[item.id]) })),
        }),
      }));
      setMessage(`${result.sessionNumber} completed with ${result.varianceLineCount} variance line${result.varianceLineCount === 1 ? "" : "s"}${result.duplicate ? " (already saved)" : ""}.`);
      setCountKey(crypto.randomUUID()); setSelected({}); form.reset();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Cycle count failed");
    } finally { setBusy(""); }
  };

  if (!data) return <section className={styles.screen}><div className={styles.empty}>Loading…</div>{error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}</section>;
  return <div className={styles.stack}>
    <section className={styles.screen}>
      <div className={styles.top}>
        <div><h2>{view === "fix" ? "Fix a stock error" : "Count stock"}</h2><p>{view === "fix" ? "Use plus for stock you found and minus for stock you wrote off. Every fix keeps your name and reason." : "Pick the batches you counted and enter what is really on the shelf. Differences are recorded with your name."}</p></div>
        <button className={styles.secondary} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button>
      </div>
      {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}
      {message && <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={18} /><span>{message}</span></div>}
      <div className={styles.metrics}>
        <div className={styles.metric}><span>Batches in stock</span><strong>{data.summary.totalBatches}</strong><small>{data.summary.neverCounted} never counted</small></div>
        <div className={styles.metric}><span>Counted in 30 days</span><strong>{data.summary.countedLast30Days}</strong></div>
        <div className={`${styles.metric} ${data.summary.ledgerMismatches ? styles.metricAlert : ""}`}><span>Records that disagree</span><strong>{data.summary.ledgerMismatches}</strong><small>stock history vs shelf</small></div>
        <div className={`${styles.metric} ${data.summary.reservationConflicts ? styles.metricAlert : ""}`}><span>Held more than on shelf</span><strong>{data.summary.reservationConflicts}</strong></div>
      </div>

      {view === "fix" && (data.canAdjust ? (
        <form className={styles.formGrid} onSubmit={adjust}>
          <label className={`${styles.field} ${styles.wide}`}><span>Which batch?</span><select name="inventoryId" required>{data.inventory.map((item) => <option key={item.id} value={item.id}>{item.productName} · {item.batchNumber} · shelf {item.quantity} · held {item.reservedQuantity} · free {item.availableQuantity}</option>)}</select></label>
          <label className={styles.field}><span>Change (use minus to remove)</span><input max="1000000" min="-1000000" name="quantityDelta" required type="number" /></label>
          <label className={styles.field}><span>Reason</span><select name="reasonCode" required>{data.reasons.map((reason) => <option key={reason.code} value={reason.code}>{reason.label}</option>)}</select></label>
          <label className={`${styles.field} ${styles.wide}`}><span>Note (optional)</span><textarea maxLength={300} name="notes" placeholder="What happened?" rows={2} /></label>
          <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={Boolean(busy)} type="submit">{busy === "adjust" ? "Saving…" : "Save fix"}</button></div>
        </form>
      ) : <div className={`${styles.notice} ${styles.noticeInfo}`}>Only the owner or an inventory manager can fix stock.</div>)}

      {view === "count" && (
        <form className={styles.stack} onSubmit={completeCount}>
          <div className={styles.formGrid}>
            <label className={styles.field}><span>What are you counting?</span><input minLength={3} name="scopeLabel" placeholder="Aisle A, fridge, whole store" required /></label>
            <label className={styles.field}><span>Note (optional)</span><input maxLength={300} name="notes" placeholder="Shift or who helped" /></label>
          </div>
          <ul className={styles.list}>{data.inventory.map((item) => {
            const picked = Boolean(selected[item.id]);
            const diff = Number(counted[item.id] ?? item.quantity) - item.quantity;
            return <li className={styles.card} key={item.id}>
              <label className={styles.row}><input aria-label={`Count ${item.productName} ${item.batchNumber}`} checked={picked} disabled={!data.canAdjust} onChange={(event) => setSelected((current) => ({ ...current, [item.id]: event.target.checked }))} type="checkbox" /><div className={styles.grow}><strong>{item.productName}</strong><span className={styles.sub}>Batch {item.batchNumber} · {item.expiryDate || "no expiry"} · system shows {item.quantity} · held {item.reservedQuantity}{item.lastCountedAt ? ` · counted ${indiaDateTime(item.lastCountedAt)}` : " · never counted"}</span></div>{item.ledgerBalance !== null && Number(item.ledgerBalance) !== Number(item.quantity) && <span className={`${styles.pill} ${styles.red}`}>History says {item.ledgerBalance}</span>}</label>
              {picked && <div className={styles.row}><label className={styles.field}><span>Counted on shelf</span><input aria-label={`${item.productName} physical count`} disabled={!data.canAdjust} min={item.reservedQuantity} onChange={(event) => setCounted((current) => ({ ...current, [item.id]: event.target.value }))} type="number" value={counted[item.id] ?? String(item.quantity)} /></label>{diff !== 0 && <span className={`${styles.pill} ${styles.amber}`}>{diff > 0 ? `${diff} more than the system` : `${-diff} short`}</span>}</div>}
            </li>;
          })}</ul>
          {data.canAdjust ? <div className={styles.actions}><button className={styles.primary} disabled={Boolean(busy) || !selectedCount.length} type="submit">{busy === "count" ? "Saving…" : `Save count (${selectedCount.length})`}</button></div> : <div className={`${styles.notice} ${styles.noticeInfo}`}>You can look but not change stock. Ask the owner or an inventory manager.</div>}
        </form>
      )}
    </section>

    <details className={styles.fold}>
      <summary>Recent fixes and counts</summary>
      <div className={styles.foldBody}>
        <ul className={styles.list}>
          {data.adjustments.map((item) => <li className={styles.todo} key={`a${item.id}`}><div className={styles.grow}><strong>{item.productName} · {item.quantityDelta > 0 ? "+" : ""}{item.quantityDelta}</strong><span className={styles.sub}>{item.adjustmentNumber} · batch {item.batchNumber} · {item.quantityBefore} → {item.balanceAfter} · {item.reasonLabel} · {item.actorName}{item.notes ? ` · ${item.notes}` : ""}</span></div></li>)}
          {data.counts.map((item) => <li className={styles.todo} key={`c${item.id}`}><div className={styles.grow}><strong>{item.scopeLabel}</strong><span className={styles.sub}>{item.sessionNumber} · {item.lineCount} batches · {item.varianceLineCount} differences · net {item.netVarianceQuantity > 0 ? "+" : ""}{item.netVarianceQuantity} · {item.actorName} · {indiaDateTime(item.completedAt)}</span></div></li>)}
          {!data.adjustments.length && !data.counts.length && <li className={styles.empty}>Nothing recorded yet.</li>}
        </ul>
      </div>
    </details>
  </div>;
}
