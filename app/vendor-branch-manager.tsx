"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AlertTriangle, Building2, CheckCircle2, ClipboardList, MapPin, Plus, RefreshCw } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import type { VendorBranchDto } from "../lib/vendor-branches";

type StockLedgerEntry = {
  id: number;
  branchId: number | null;
  branchName: string;
  inventoryId: number;
  productId: number;
  medicineName: string;
  batchNumber: string;
  quantityBefore: number;
  quantityDelta: number;
  balanceAfter: number;
  movementType: string;
  referenceType: string;
  referenceId: number | null;
  reason: string;
  actorName: string;
  createdAt: string;
};

export function VendorBranchManager({
  selectedBranchId,
  onBranchChange,
}: {
  selectedBranchId?: number;
  onBranchChange?: (branchId: number, branches: VendorBranchDto[]) => void;
}) {
  const [branches, setBranches] = useState<VendorBranchDto[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<number>(selectedBranchId ?? 0);
  const [staffRestrictedBranchId, setStaffRestrictedBranchId] = useState<number | null>(null);
  const [ledger, setLedger] = useState<StockLedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const [newBranch, setNewBranch] = useState({ name: "", branchCode: "", address: "", pincode: "", phone: "" });
  const [pinMap, setPinMap] = useState({ pincode: "", estimatedEtaMinutes: "45" });

  const loadLedger = useCallback(async (branchId: number) => {
    const qs = branchId ? `?branchId=${branchId}&limit=80` : "?limit=80";
    const res = await authenticatedFetch(`/api/inventory/ledger${qs}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { ledger?: StockLedgerEntry[] };
    setLedger(data.ledger ?? []);
  }, []);

  const load = useCallback(
    async (branchToLoad?: number) => {
      setLoading(true);
      setError("");
      try {
        const qs = branchToLoad ? `?branchId=${branchToLoad}` : "";
        const res = await authenticatedFetch(`/api/vendor/branches${qs}`, { cache: "no-store" });
        const data = (await res.json()) as {
          activeBranchId: number;
          staffBranchId: number | null;
          branches: VendorBranchDto[];
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || "Branch directory could not be loaded");
        setBranches(data.branches);
        setActiveBranchId(data.activeBranchId);
        setStaffRestrictedBranchId(data.staffBranchId);
        onBranchChange?.(data.activeBranchId, data.branches);
        await loadLedger(data.activeBranchId);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Branches could not be loaded");
      } finally {
        setLoading(false);
      }
    },
    [loadLedger, onBranchChange],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(selectedBranchId);
  }, [load, selectedBranchId]);

  const switchBranch = async (branchId: number) => {
    setActiveBranchId(branchId);
    const chosen = branches.find((b) => b.id === branchId);
    if (chosen) onBranchChange?.(branchId, branches);
    await loadLedger(branchId);
  };

  const createBranch = async (event: FormEvent) => {
    event.preventDefault();
    setBusy("branch");
    setError("");
    setMessage("");
    try {
      const res = await authenticatedFetch("/api/vendor/branches", {
        method: "POST",
        body: JSON.stringify({ action: "upsert_branch", ...newBranch }),
      });
      const data = (await res.json()) as { activeBranchId: number; branches: VendorBranchDto[]; error?: string };
      if (!res.ok) throw new Error(data.error || "Could not save branch");
      setBranches(data.branches);
      setActiveBranchId(data.activeBranchId);
      setNewBranch({ name: "", branchCode: "", address: "", pincode: "", phone: "" });
      onBranchChange?.(data.activeBranchId, data.branches);
      setMessage("Branch created and activated cleanly.");
      await loadLedger(data.activeBranchId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Branch creation failed");
    } finally {
      setBusy("");
    }
  };

  const addPincodeMapping = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeBranchId) return;
    setBusy("pin");
    setError("");
    setMessage("");
    try {
      const res = await authenticatedFetch("/api/vendor/branches", {
        method: "POST",
        body: JSON.stringify({
          action: "upsert_pincode",
          branchId: activeBranchId,
          pincode: pinMap.pincode,
          estimatedEtaMinutes: Number(pinMap.estimatedEtaMinutes) || 45,
        }),
      });
      const data = (await res.json()) as { activeBranchId: number; branches: VendorBranchDto[]; error?: string };
      if (!res.ok) throw new Error(data.error || "Could not map PIN code");
      setBranches(data.branches);
      setPinMap({ pincode: "", estimatedEtaMinutes: "45" });
      onBranchChange?.(data.activeBranchId, data.branches);
      setMessage(`Serviceable PIN ${pinMap.pincode} assigned to branch.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "PIN mapping failed");
    } finally {
      setBusy("");
    }
  };

  const currentBranch = branches.find((b) => b.id === activeBranchId) ?? branches[0];

  if (loading && branches.length === 0) {
    return (
      <section className="portal-panel">
        <div className="recovery-loading"><span className="catalogue-loader" /> Loading pharmacy branches…</div>
      </section>
    );
  }

  return (
    <div className="portal-stack">
      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">MULTI-BRANCH INVENTORY CONTROL</span>
            <h2>Pharmacy branches &amp; PIN-code coverage</h2>
            <p>Each branch keeps separate stock batches, POS sales, PO receipts, and immutable ledger history.</p>
          </div>
          <button className="portal-outline" onClick={() => void load(activeBranchId)} type="button">
            <RefreshCw size={15} /> Refresh
          </button>
        </div>

        {message && <div className="portal-success" role="status"><CheckCircle2 size={17} /><span>{message}</span></div>}
        {error && <div className="recovery-error" role="alert"><AlertTriangle size={17} /><span><strong>Branch error</strong><small>{error}</small></span></div>}

        <div className="branch-switcher-bar">
          <div>
            <strong>Active Branch: {currentBranch?.name || "Main Branch"}</strong>
            <small>
              {currentBranch?.branchCode ? `Code ${currentBranch.branchCode}` : ""}
              {currentBranch?.pincode ? ` · Primary PIN ${currentBranch.pincode}` : ""}
              {staffRestrictedBranchId ? " · Staff account locked to assigned branch" : ""}
            </small>
          </div>
          <div className="branch-switcher-controls">
            <select
              aria-label="Active pharmacy branch"
              disabled={Boolean(staffRestrictedBranchId)}
              onChange={(e) => void switchBranch(Number(e.target.value))}
              value={activeBranchId}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.branchCode}){b.isDefault ? " · Default" : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="portal-split">
          {!staffRestrictedBranchId && (
            <form className="portal-form-grid" onSubmit={createBranch}>
              <div className="wide"><strong><Building2 size={15} /> Add new branch</strong></div>
              <label className="portal-field"><span>Branch name *</span><input onChange={(e) => setNewBranch({ ...newBranch, name: e.target.value })} required value={newBranch.name} /></label>
              <label className="portal-field"><span>Branch code</span><input onChange={(e) => setNewBranch({ ...newBranch, branchCode: e.target.value })} placeholder="HYD-02" value={newBranch.branchCode} /></label>
              <label className="portal-field"><span>6-digit PIN code</span><input inputMode="numeric" maxLength={6} onChange={(e) => setNewBranch({ ...newBranch, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })} value={newBranch.pincode} /></label>
              <label className="portal-field"><span>Branch counter phone</span><input onChange={(e) => setNewBranch({ ...newBranch, phone: e.target.value })} value={newBranch.phone} /></label>
              <label className="portal-field wide"><span>Branch address</span><input onChange={(e) => setNewBranch({ ...newBranch, address: e.target.value })} value={newBranch.address} /></label>
              <button className="portal-secondary wide" disabled={busy === "branch"} type="submit">
                <Plus size={15} /> {busy === "branch" ? "Creating branch…" : "Create branch"}
              </button>
            </form>
          )}

          <form className="portal-form-grid" onSubmit={addPincodeMapping}>
            <div className="wide"><strong><MapPin size={15} /> Serviceable PIN codes for {currentBranch?.name}</strong></div>
            <label className="portal-field">
              <span>6-digit PIN code *</span>
              <input inputMode="numeric" maxLength={6} onChange={(e) => setPinMap({ ...pinMap, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })} required value={pinMap.pincode} />
            </label>
            <label className="portal-field">
              <span>ETA (minutes)</span>
              <input min="10" max="1440" onChange={(e) => setPinMap({ ...pinMap, estimatedEtaMinutes: e.target.value })} type="number" value={pinMap.estimatedEtaMinutes} />
            </label>
            <button className="portal-primary wide" disabled={busy === "pin"} type="submit">
              {busy === "pin" ? "Saving PIN…" : "Add serviceable PIN code"}
            </button>
            {currentBranch?.pincodes && currentBranch.pincodes.length > 0 && (
              <div className="wide">
                <small>Mapped PINs: {currentBranch.pincodes.map((p) => `${p.pincode} (${p.estimatedEtaMinutes}m)`).join(", ")}</small>
              </div>
            )}
          </form>
        </div>
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">IMMUTABLE STOCK LEDGER</span>
            <h2><ClipboardList size={18} /> Stock movement audit ({currentBranch?.name || "All branches"})</h2>
            <p>Every PO receipt, POS deduction, online reservation/sale, customer return, supplier return, and cycle-count adjustment is logged with before/after balances.</p>
          </div>
        </div>
        <div className="po-ocr-grid">
          <table className="po-ocr-table">
            <thead>
              <tr>
                <th>Branch</th>
                <th>Medicine</th>
                <th>Batch</th>
                <th>Before</th>
                <th>Delta</th>
                <th>After</th>
                <th>Type &amp; Ref</th>
                <th>User</th>
                <th>Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {ledger.length ? (
                ledger.map((entry) => (
                  <tr key={entry.id}>
                    <td>{entry.branchName}</td>
                    <td><strong>{entry.medicineName}</strong></td>
                    <td>{entry.batchNumber || "—"}</td>
                    <td>{entry.quantityBefore}</td>
                    <td><strong>{entry.quantityDelta > 0 ? `+${entry.quantityDelta}` : entry.quantityDelta}</strong></td>
                    <td><strong>{entry.balanceAfter}</strong></td>
                    <td>{entry.movementType} ({entry.referenceType}#{entry.referenceId ?? "—"})</td>
                    <td>{entry.actorName}</td>
                    <td>{new Date(entry.createdAt).toLocaleString("en-IN")}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={9}>No stock movements recorded for this branch yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
