"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Boxes, CheckCircle2, MapPin, Plus, RefreshCw, Search } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import type { VendorBranchDto } from "../lib/vendor-branches";
import { indiaDateTime } from "../lib/india-time";
import styles from "./admin-screens.module.css";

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
  physicalBefore?: number;
  physicalAfter?: number;
  reservedBefore?: number;
  reservedAfter?: number;
  availableBefore?: number;
  availableAfter?: number;
  movementType: string;
  referenceType: string;
  referenceId: number | null;
  reason: string;
  actorName: string;
  createdAt: string;
};

type BranchInventoryBatch = {
  id: number;
  branchId: number | null;
  branchName: string;
  productId: number;
  legacyId: number;
  productName: string;
  composition?: string;
  manufacturer: string;
  batchNumber: string;
  expiryDate: string | null;
  purchasePricePaise?: number;
  salePricePaise: number;
  quantity: number;
  reservedQuantity: number;
  availableQuantity?: number;
  damagedQuantity?: number;
  expiredQuantity?: number;
  reorderLevel: number;
  quarantineStatus: string;
  expiryStatus: string;
};

const MOVEMENT_TYPE_OPTIONS = [
  { value: "", label: "Everything" },
  { value: "purchase_received", label: "Delivery received" },
  { value: "offline_sale", label: "Counter sale" },
  { value: "order_reserve", label: "Held for an online order" },
  { value: "online_sale", label: "Online sale delivered" },
  { value: "order_release", label: "Hold released" },
  { value: "order_expire", label: "Hold expired" },
  { value: "order_cancel_restore", label: "Order cancelled, stock back" },
  { value: "sale_return_restock", label: "Customer return, resold" },
  { value: "sale_return_quarantine", label: "Customer return, damaged or expired" },
  { value: "supplier_return", label: "Returned to supplier" },
  { value: "adjustment", label: "Stock correction" },
  { value: "opening_stock", label: "Opening stock" },
];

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

  const [inventoryRows, setInventoryRows] = useState<BranchInventoryBatch[]>([]);
  const [invSearch, setInvSearch] = useState("");
  const [invExpiryFilter, setInvExpiryFilter] = useState("all");
  const [invStockFilter, setInvStockFilter] = useState("all");

  const [ledger, setLedger] = useState<StockLedgerEntry[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [movementFilter, setMovementFilter] = useState("");
  const [batchFilter, setBatchFilter] = useState("");
  const [ledgerQuery, setLedgerQuery] = useState("");
  const [includeAllBranches, setIncludeAllBranches] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const [newBranch, setNewBranch] = useState({ name: "", branchCode: "", address: "", pincode: "", phone: "" });
  const [pinMap, setPinMap] = useState({ pincode: "", estimatedEtaMinutes: "45" });
  const [pinOpen, setPinOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const stockRef = useRef<HTMLElement | null>(null);

  const loadInventory = useCallback(
    async (branchId: number, opts?: { q?: string; expiryFilter?: string; stockFilter?: string }) => {
      const targetQ = opts?.q ?? invSearch;
      const targetExpiry = opts?.expiryFilter ?? invExpiryFilter;
      const targetStock = opts?.stockFilter ?? invStockFilter;
      const params = new URLSearchParams({ scope: "mine" });
      if (branchId) params.set("branchId", String(branchId));
      if (targetQ.trim()) params.set("q", targetQ.trim());
      if (targetExpiry !== "all") params.set("expiryFilter", targetExpiry);
      if (targetStock !== "all") params.set("stockFilter", targetStock);
      const res = await authenticatedFetch(`/api/inventory?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { inventory?: BranchInventoryBatch[] };
      setInventoryRows(data.inventory ?? []);
    },
    [invExpiryFilter, invSearch, invStockFilter],
  );

  const loadLedger = useCallback(
    async (branchId: number, opts?: { page?: number; movementType?: string; batchNumber?: string; q?: string; allBranches?: boolean }) => {
      const targetPage = opts?.page ?? ledgerPage;
      const targetMovement = opts?.movementType ?? movementFilter;
      const targetBatch = opts?.batchNumber ?? batchFilter;
      const targetQ = opts?.q ?? ledgerQuery;
      const targetAll = opts?.allBranches ?? includeAllBranches;
      const params = new URLSearchParams({
        page: String(targetPage),
        pageSize: "25",
      });
      if (targetAll && !staffRestrictedBranchId) {
        params.set("branchId", "all");
      } else if (branchId) {
        params.set("branchId", String(branchId));
      }
      if (targetMovement) params.set("movementType", targetMovement);
      if (targetBatch.trim()) params.set("batchNumber", targetBatch.trim());
      if (targetQ.trim()) params.set("q", targetQ.trim());
      const res = await authenticatedFetch(`/api/inventory/ledger?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { ledger?: StockLedgerEntry[]; totalCount?: number; page?: number };
      setLedger(data.ledger ?? []);
      setLedgerTotal(Number(data.totalCount ?? data.ledger?.length ?? 0));
      setLedgerPage(Number(data.page ?? targetPage));
    },
    [batchFilter, includeAllBranches, ledgerPage, ledgerQuery, movementFilter, staffRestrictedBranchId],
  );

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
        await Promise.all([
          loadInventory(data.activeBranchId),
          loadLedger(data.activeBranchId, { page: 1 }),
        ]);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Branches could not be loaded");
      } finally {
        setLoading(false);
      }
    },
    [loadInventory, loadLedger, onBranchChange],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(selectedBranchId);
  }, [load, selectedBranchId]);

  const switchBranch = async (branchId: number) => {
    setActiveBranchId(branchId);
    setIncludeAllBranches(false);
    setLedgerPage(1);
    const chosen = branches.find((b) => b.id === branchId);
    if (chosen) onBranchChange?.(branchId, branches);
    await Promise.all([
      loadInventory(branchId),
      loadLedger(branchId, { page: 1, allBranches: false }),
    ]);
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
      setMessage("Branch saved.");
      await Promise.all([loadInventory(data.activeBranchId), loadLedger(data.activeBranchId)]);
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
      setMessage(`PIN code added.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "PIN mapping failed");
    } finally {
      setBusy("");
    }
  };

  const currentBranch = branches.find((b) => b.id === activeBranchId) ?? branches[0];
  if (loading && branches.length === 0) {
    return <section className={styles.screen}><div className={styles.empty}>Loading your branches…</div></section>;
  }

  const expiryTone = (status: string) => status === "valid" ? styles.green : status === "near_expiry" ? styles.amber : styles.red;
  const expiryText = (status: string) => status === "valid" ? "Fresh" : status === "near_expiry" ? "Expires soon" : "Expired";

  return (
    <div className={styles.stack}>
      <section className={styles.screen}>
        <div className={styles.top}>
          <div><h2>Branches and delivery areas</h2><p>Each branch keeps its own stock and delivers to its own PIN codes.</p></div>
          <div className={styles.actions}>
            <button className={styles.secondary} onClick={() => void load(activeBranchId)} type="button"><RefreshCw size={15} /> Refresh</button>
            {!staffRestrictedBranchId && <button className={styles.primary} onClick={() => setAddOpen((open) => !open)} type="button"><Plus size={15} /> Add branch</button>}
          </div>
        </div>
        {message && <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={17} /><span>{message}</span></div>}
        {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={17} /><span>{error}</span></div>}
        {staffRestrictedBranchId && <div className={`${styles.notice} ${styles.noticeInfo}`}>Your account is limited to your own branch.</div>}

        {addOpen && !staffRestrictedBranchId && (
          <form className={styles.formGrid} onSubmit={(event) => { void createBranch(event); setAddOpen(false); }}>
            <label className={styles.field}><span>Branch name</span><input onChange={(e) => setNewBranch({ ...newBranch, name: e.target.value })} required value={newBranch.name} /></label>
            <label className={styles.field}><span>Branch code</span><input onChange={(e) => setNewBranch({ ...newBranch, branchCode: e.target.value })} placeholder="HYD-02" value={newBranch.branchCode} /></label>
            <label className={styles.field}><span>PIN code</span><input inputMode="numeric" maxLength={6} onChange={(e) => setNewBranch({ ...newBranch, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })} value={newBranch.pincode} /></label>
            <label className={styles.field}><span>Counter phone</span><input onChange={(e) => setNewBranch({ ...newBranch, phone: e.target.value })} value={newBranch.phone} /></label>
            <label className={`${styles.field} ${styles.wide}`}><span>Address</span><input onChange={(e) => setNewBranch({ ...newBranch, address: e.target.value })} value={newBranch.address} /></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy === "branch"} type="submit">{busy === "branch" ? "Saving…" : "Save branch"}</button><button className={styles.secondary} onClick={() => setAddOpen(false)} type="button">Cancel</button></div>
          </form>
        )}

        <ul className={styles.list}>
          {branches.map((branch) => {
            const current = branch.id === activeBranchId;
            return (
              <li className={styles.card} key={branch.id}>
                <div className={styles.cardHead}>
                  <div className={styles.grow}><strong>{branch.name}{branch.isDefault ? " (main)" : ""}</strong><span className={styles.sub}>{branch.branchCode}{branch.address ? ` · ${branch.address}` : ""}{branch.phone ? ` · ${branch.phone}` : ""}</span></div>
                  <div className={styles.row}>{current && <span className={`${styles.pill} ${styles.blue}`}>Showing stock</span>}<span className={`${styles.pill} ${branch.status === "active" ? styles.green : styles.grey}`}>{branch.status === "active" ? "Open" : "Closed"}</span></div>
                </div>
                <span className={styles.sub}>Delivers to {branch.pincodes.length} PIN code{branch.pincodes.length === 1 ? "" : "s"}</span>
                {branch.pincodes.length > 0 && <div className={styles.row}>{branch.pincodes.map((p) => <span className={`${styles.pill} ${styles.grey}`} key={p.id}>{p.pincode} · {p.estimatedEtaMinutes} min</span>)}</div>}
                <div className={styles.actions}>
                  <button className={styles.secondary} onClick={() => { void switchBranch(branch.id); setPinOpen(true); }} type="button"><MapPin size={15} /> Edit PIN codes</button>
                  <button className={styles.secondary} onClick={() => { void switchBranch(branch.id); window.setTimeout(() => stockRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 150); }} type="button"><Boxes size={15} /> View stock</button>
                </div>
                {current && pinOpen && (
                  <form className={styles.formGrid} onSubmit={addPincodeMapping}>
                    <label className={styles.field}><span>PIN code to deliver to</span><input inputMode="numeric" maxLength={6} onChange={(e) => setPinMap({ ...pinMap, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })} required value={pinMap.pincode} /></label>
                    <label className={styles.field}><span>Delivery time (minutes)</span><input max="1440" min="10" onChange={(e) => setPinMap({ ...pinMap, estimatedEtaMinutes: e.target.value })} type="number" value={pinMap.estimatedEtaMinutes} /></label>
                    <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy === "pin"} type="submit">{busy === "pin" ? "Saving…" : "Add PIN code"}</button><button className={styles.secondary} onClick={() => setPinOpen(false)} type="button">Done</button></div>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className={styles.screen} ref={stockRef}>
        <div className={styles.top}>
          <div><h2>Stock at {currentBranch?.name || "this branch"}</h2><p>Every batch, with what is on the shelf, held for orders, and free to sell.</p></div>
          <button className={styles.secondary} onClick={() => void loadInventory(activeBranchId)} type="button"><RefreshCw size={15} /> Reload</button>
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}><span>Search</span><div className={styles.row}><Search size={15} /><input aria-label="Search branch inventory by product or batch" onChange={(e) => { const val = e.target.value; setInvSearch(val); void loadInventory(activeBranchId, { q: val }); }} placeholder="Medicine name or batch" value={invSearch} /></div></label>
          <label className={styles.field}><span>Expiry</span><select aria-label="Filter inventory by expiry status" onChange={(e) => { const next = e.target.value; setInvExpiryFilter(next); void loadInventory(activeBranchId, { expiryFilter: next }); }} value={invExpiryFilter}><option value="all">All</option><option value="expired">Expired</option><option value="near_expiry">Expires within 90 days</option><option value="valid">More than 90 days left</option></select></label>
          <label className={styles.field}><span>Stock level</span><select aria-label="Filter inventory by stock health" onChange={(e) => { const next = e.target.value; setInvStockFilter(next); void loadInventory(activeBranchId, { stockFilter: next }); }} value={invStockFilter}><option value="all">All</option><option value="low_stock">Running low</option><option value="zero_stock">None left</option><option value="quarantined">Damaged, expired or held</option></select></label>
        </div>
        <ul className={styles.list}>
          {inventoryRows.length ? inventoryRows.map((row) => {
            const avail = row.availableQuantity ?? Math.max(0, row.quantity - row.reservedQuantity);
            const isZero = avail === 0;
            const isLow = !isZero && avail <= row.reorderLevel;
            const damaged = Number(row.damagedQuantity ?? 0);
            const expired = Number(row.expiredQuantity ?? 0);
            return (
              <li className={styles.card} key={row.id}>
                <div className={styles.cardHead}>
                  <div className={styles.grow}><strong>{row.productName}</strong><span className={styles.sub}>{row.composition || row.manufacturer} · ₹{(row.salePricePaise / 100).toFixed(2)}</span><span className={styles.sub}>Batch {row.batchNumber} · {row.expiryDate || "no expiry date"}</span></div>
                  <div className={styles.row}>
                    <span className={`${styles.pill} ${expiryTone(row.expiryStatus)}`}>{expiryText(row.expiryStatus)}</span>
                    {isZero ? <span className={`${styles.pill} ${styles.red}`}>None left</span> : isLow ? <span className={`${styles.pill} ${styles.amber}`}>Running low</span> : <span className={`${styles.pill} ${styles.green}`}>Healthy</span>}
                    {row.quarantineStatus !== "available" && <span className={`${styles.pill} ${styles.red}`}>{row.quarantineStatus.replaceAll("_", " ")}</span>}
                  </div>
                </div>
                <div className={styles.metrics}>
                  <div className={styles.metric}><span>On the shelf</span><strong>{row.quantity}</strong></div>
                  <div className={styles.metric}><span>Held for orders</span><strong>{row.reservedQuantity}</strong></div>
                  <div className={styles.metric}><span>Free to sell</span><strong>{avail}</strong></div>
                  {(damaged > 0 || expired > 0) && <div className={styles.metric}><span>Damaged / expired</span><strong>{damaged} / {expired}</strong></div>}
                </div>
                <div className={styles.actions}><button className={styles.secondary} onClick={() => { setBatchFilter(row.batchNumber); setLedgerPage(1); setHistoryOpen(true); void loadLedger(activeBranchId, { page: 1, batchNumber: row.batchNumber }); }} type="button">See history</button></div>
              </li>
            );
          }) : <li className={styles.empty}>No stock matches these filters.</li>}
        </ul>
      </section>

      <details className={styles.fold} onToggle={(event) => setHistoryOpen((event.currentTarget as HTMLDetailsElement).open)} open={historyOpen}>
        <summary>Stock history ({includeAllBranches && !staffRestrictedBranchId ? "all branches" : currentBranch?.name || "this branch"})</summary>
        <div className={styles.foldBody}>
          <p className={styles.sub}>Every delivery received, sale, return and stock correction is listed here. Entries cannot be changed.</p>
          <div className={styles.formGrid}>
            <label className={styles.field}><span>What happened</span><select aria-label="Filter stock ledger by movement type" onChange={(e) => { const nextType = e.target.value; setMovementFilter(nextType); setLedgerPage(1); void loadLedger(activeBranchId, { page: 1, movementType: nextType }); }} value={movementFilter}>{MOVEMENT_TYPE_OPTIONS.map((opt) => <option key={opt.value || "all"} value={opt.value}>{opt.label}</option>)}</select></label>
            <label className={styles.field}><span>Medicine</span><input aria-label="Filter stock ledger by medicine name" onChange={(e) => { const nextQ = e.target.value; setLedgerQuery(nextQ); setLedgerPage(1); void loadLedger(activeBranchId, { page: 1, q: nextQ }); }} placeholder="For example Paracetamol" value={ledgerQuery} /></label>
            <label className={styles.field}><span>Batch</span><input aria-label="Filter stock ledger by batch number" onChange={(e) => { const nextBatch = e.target.value; setBatchFilter(nextBatch); setLedgerPage(1); void loadLedger(activeBranchId, { page: 1, batchNumber: nextBatch }); }} placeholder="For example B-2026" value={batchFilter} /></label>
            {!staffRestrictedBranchId && branches.length > 1 && <label className={`${styles.field} ${styles.row}`}><input checked={includeAllBranches} onChange={(e) => { const nextAll = e.target.checked; setIncludeAllBranches(nextAll); setLedgerPage(1); void loadLedger(activeBranchId, { page: 1, allBranches: nextAll }); }} type="checkbox" /><span>Show all branches</span></label>}
          </div>
          <ul className={styles.list}>
            {ledger.length ? ledger.map((entry) => {
              const physAfter = entry.physicalAfter ?? entry.balanceAfter;
              const physBefore = entry.physicalBefore ?? entry.quantityBefore;
              return (
                <li className={styles.todo} key={entry.id}>
                  <div className={styles.grow}><strong>{entry.medicineName}{entry.batchNumber ? ` · ${entry.batchNumber}` : ""}</strong><span className={styles.sub}>{entry.movementType.replaceAll("_", " ")} · {entry.referenceType}#{entry.referenceId ?? "—"}{entry.reason ? ` · ${entry.reason}` : ""}</span><span className={styles.sub}>{entry.branchName} · {entry.actorName} · {indiaDateTime(entry.createdAt)}</span></div>
                  <span className={`${styles.pill} ${entry.quantityDelta > 0 ? styles.green : styles.amber}`}>{entry.quantityDelta > 0 ? `+${entry.quantityDelta}` : entry.quantityDelta}</span>
                  <span className={styles.sub}>{physBefore} → {physAfter}</span>
                </li>
              );
            }) : <li className={styles.empty}>No stock movements match.</li>}
          </ul>
          {ledgerTotal > 0 && (
            <div className={styles.pager}>
              <button className={styles.secondary} disabled={ledgerPage <= 1} onClick={() => { const nextPage = Math.max(1, ledgerPage - 1); setLedgerPage(nextPage); void loadLedger(activeBranchId, { page: nextPage }); }} type="button">Previous</button>
              <span>Page {ledgerPage} · {ledgerTotal} entries</span>
              <button className={styles.secondary} disabled={ledgerPage * 25 >= ledgerTotal} onClick={() => { const nextPage = ledgerPage + 1; setLedgerPage(nextPage); void loadLedger(activeBranchId, { page: nextPage }); }} type="button">Next</button>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
