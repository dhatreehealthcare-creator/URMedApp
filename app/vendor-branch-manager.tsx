"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AlertTriangle, Boxes, Building2, CheckCircle2, ClipboardList, MapPin, Plus, RefreshCw, Search } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import type { VendorBranchDto } from "../lib/vendor-branches";
import { indiaDateTime } from "../lib/india-time";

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
  { value: "", label: "All movement types" },
  { value: "purchase_received", label: "PO Receipt (Inward)" },
  { value: "offline_sale", label: "POS Sale" },
  { value: "order_reserve", label: "Online Reserve" },
  { value: "online_sale", label: "Online Sale Fulfilled" },
  { value: "order_release", label: "Reservation Released" },
  { value: "order_expire", label: "Reservation Expired" },
  { value: "order_cancel_restore", label: "Order Cancel Restore" },
  { value: "sale_return_restock", label: "Customer Return (Saleable)" },
  { value: "sale_return_quarantine", label: "Customer Return (Damaged/Expired)" },
  { value: "supplier_return", label: "Supplier Return (Outward)" },
  { value: "adjustment", label: "Stock Adjustment" },
  { value: "opening_stock", label: "Opening Stock" },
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
      setMessage("Branch created and activated cleanly.");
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
      setMessage(`Serviceable PIN assigned to branch.`);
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
            <p>Each branch maintains isolated batch stock, reserved holds, non-saleable quarantine counts, and immutable stock movements.</p>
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
            <span className="portal-kicker">BRANCH INVENTORY &amp; BATCH VISIBILITY</span>
            <h2><Boxes size={18} /> Live stock for {currentBranch?.name || "Active Branch"}</h2>
            <p>View physical, reserved, available, damaged, and expired quantities per batch with low-stock and expiry status indicators.</p>
          </div>
          <button className="portal-outline" onClick={() => void loadInventory(activeBranchId)} type="button">
            <RefreshCw size={15} /> Reload stock
          </button>
        </div>

        <div className="ledger-filters-bar">
          <label className="portal-field">
            <span>Search medicine, composition or batch</span>
            <div className="inline-search-box">
              <Search size={14} />
              <input
                aria-label="Search branch inventory by product or batch"
                onChange={(e) => {
                  const val = e.target.value;
                  setInvSearch(val);
                  void loadInventory(activeBranchId, { q: val });
                }}
                placeholder="Medicine name or batch #"
                value={invSearch}
              />
            </div>
          </label>
          <label className="portal-field">
            <span>Expiry filter</span>
            <select
              aria-label="Filter inventory by expiry status"
              onChange={(e) => {
                const next = e.target.value;
                setInvExpiryFilter(next);
                void loadInventory(activeBranchId, { expiryFilter: next });
              }}
              value={invExpiryFilter}
            >
              <option value="all">All expiry states</option>
              <option value="expired">Expired</option>
              <option value="near_expiry">Near expiry (≤ 90 days)</option>
              <option value="valid">Valid (&gt; 90 days)</option>
            </select>
          </label>
          <label className="portal-field">
            <span>Stock indicator</span>
            <select
              aria-label="Filter inventory by stock health"
              onChange={(e) => {
                const next = e.target.value;
                setInvStockFilter(next);
                void loadInventory(activeBranchId, { stockFilter: next });
              }}
              value={invStockFilter}
            >
              <option value="all">All stock levels</option>
              <option value="low_stock">Low stock (≤ reorder level)</option>
              <option value="zero_stock">Zero available</option>
              <option value="quarantined">Damaged / Expired / Quarantined</option>
            </select>
          </label>
        </div>

        <div className="po-ocr-grid">
          <table className="po-ocr-table">
            <thead>
              <tr>
                <th>Medicine</th>
                <th>Batch &amp; Expiry</th>
                <th>Physical</th>
                <th>Reserved</th>
                <th>Available</th>
                <th>Damaged / Expired</th>
                <th>Status</th>
                <th>Ledger</th>
              </tr>
            </thead>
            <tbody>
              {inventoryRows.length ? (
                inventoryRows.map((row) => {
                  const avail = row.availableQuantity ?? Math.max(0, row.quantity - row.reservedQuantity);
                  const isZero = avail === 0;
                  const isLow = !isZero && avail <= row.reorderLevel;
                  const damaged = Number(row.damagedQuantity ?? 0);
                  const expired = Number(row.expiredQuantity ?? 0);
                  return (
                    <tr key={row.id}>
                      <td>
                        <strong>{row.productName}</strong>
                        <br />
                        <small>{row.composition || row.manufacturer} · ₹{(row.salePricePaise / 100).toFixed(2)}</small>
                      </td>
                      <td>
                        <strong>{row.batchNumber}</strong>
                        <br />
                        <small className={`portal-status ${row.expiryStatus === "valid" ? "green" : row.expiryStatus === "near_expiry" ? "amber" : "red"}`}>
                          {row.expiryDate || "No expiry"} ({row.expiryStatus.replaceAll("_", " ")})
                        </small>
                      </td>
                      <td><strong>{row.quantity}</strong></td>
                      <td>{row.reservedQuantity}</td>
                      <td><span className="ledger-axis-pill avail">{avail}</span></td>
                      <td>{damaged} dmg / {expired} exp</td>
                      <td>
                        <div className="cell-stack">
                          {isZero && <span className="portal-status red">Out of stock</span>}
                          {isLow && <span className="portal-status amber">Low stock (≤{row.reorderLevel})</span>}
                          {!isZero && !isLow && <span className="portal-status green">Healthy</span>}
                          {row.quarantineStatus !== "available" && (
                            <span className="portal-status red">{row.quarantineStatus.replaceAll("_", " ")}</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <button
                          className="portal-outline"
                          onClick={() => {
                            setBatchFilter(row.batchNumber);
                            setLedgerPage(1);
                            void loadLedger(activeBranchId, { page: 1, batchNumber: row.batchNumber });
                          }}
                          type="button"
                        >
                          Movements
                        </button>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={8}>No inventory batches match the selected branch filters.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">IMMUTABLE STOCK LEDGER</span>
            <h2><ClipboardList size={18} /> Stock movement audit ({includeAllBranches && !staffRestrictedBranchId ? "All branches" : currentBranch?.name || "All branches"})</h2>
            <p>Every PO receipt, POS deduction, online reservation/sale, customer return, supplier return, and cycle-count adjustment records Physical, Reserved, and Available stock before &amp; after.</p>
          </div>
          <button className="portal-outline" onClick={() => void loadLedger(activeBranchId)} type="button">
            <RefreshCw size={15} /> Reload ledger
          </button>
        </div>

        <div className="ledger-filters-bar">
          <label className="portal-field">
            <span>Movement type</span>
            <select
              aria-label="Filter stock ledger by movement type"
              onChange={(e) => {
                const nextType = e.target.value;
                setMovementFilter(nextType);
                setLedgerPage(1);
                void loadLedger(activeBranchId, { page: 1, movementType: nextType });
              }}
              value={movementFilter}
            >
              {MOVEMENT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value || "all"} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="portal-field">
            <span>Medicine search</span>
            <input
              aria-label="Filter stock ledger by medicine name"
              onChange={(e) => {
                const nextQ = e.target.value;
                setLedgerQuery(nextQ);
                setLedgerPage(1);
                void loadLedger(activeBranchId, { page: 1, q: nextQ });
              }}
              placeholder="e.g. Paracetamol"
              value={ledgerQuery}
            />
          </label>
          <label className="portal-field">
            <span>Batch filter</span>
            <input
              aria-label="Filter stock ledger by batch number"
              onChange={(e) => {
                const nextBatch = e.target.value;
                setBatchFilter(nextBatch);
                setLedgerPage(1);
                void loadLedger(activeBranchId, { page: 1, batchNumber: nextBatch });
              }}
              placeholder="e.g. B-2026"
              value={batchFilter}
            />
          </label>
          {!staffRestrictedBranchId && branches.length > 1 && (
            <label className="ledger-scope-toggle">
              <input
                checked={includeAllBranches}
                onChange={(e) => {
                  const nextAll = e.target.checked;
                  setIncludeAllBranches(nextAll);
                  setLedgerPage(1);
                  void loadLedger(activeBranchId, { page: 1, allBranches: nextAll });
                }}
                type="checkbox"
              />
              <span>Show all branches</span>
            </label>
          )}
        </div>

        <div className="po-ocr-grid">
          <table className="po-ocr-table">
            <thead>
              <tr>
                <th>Branch</th>
                <th>Medicine &amp; Batch</th>
                <th>Physical</th>
                <th>Reserved</th>
                <th>Available</th>
                <th>Delta</th>
                <th>Type &amp; Ref</th>
                <th>User</th>
                <th>Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {ledger.length ? (
                ledger.map((entry) => {
                  const physBefore = entry.physicalBefore ?? entry.quantityBefore;
                  const physAfter = entry.physicalAfter ?? entry.balanceAfter;
                  const resBefore = entry.reservedBefore ?? 0;
                  const resAfter = entry.reservedAfter ?? 0;
                  const availBefore = entry.availableBefore ?? Math.max(0, physBefore - resBefore);
                  const availAfter = entry.availableAfter ?? Math.max(0, physAfter - resAfter);
                  return (
                    <tr key={entry.id}>
                      <td>{entry.branchName}</td>
                      <td>
                        <strong>{entry.medicineName}</strong>
                        <br />
                        <small>{entry.batchNumber || "—"}</small>
                      </td>
                      <td>
                        <span className="ledger-axis-pill">{physBefore} &rarr; <strong>{physAfter}</strong></span>
                      </td>
                      <td>
                        <span className="ledger-axis-pill muted">{resBefore} &rarr; <strong>{resAfter}</strong></span>
                      </td>
                      <td>
                        <span className="ledger-axis-pill avail">{availBefore} &rarr; <strong>{availAfter}</strong></span>
                      </td>
                      <td><strong>{entry.quantityDelta > 0 ? `+${entry.quantityDelta}` : entry.quantityDelta}</strong></td>
                      <td>
                        <strong>{entry.movementType}</strong>
                        <br />
                        <small>{entry.referenceType}#{entry.referenceId ?? "—"} · {entry.reason}</small>
                      </td>
                      <td>{entry.actorName}</td>
                      <td>{indiaDateTime(entry.createdAt)}</td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={9}>No stock movements recorded matching the current filter.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {ledgerTotal > 0 && (
          <div className="ledger-pagination">
            <small>Showing page {ledgerPage} · {ledgerTotal} total ledger entries</small>
            <div className="branch-switcher-controls">
              <button
                className="portal-outline"
                disabled={ledgerPage <= 1}
                onClick={() => {
                  const nextPage = Math.max(1, ledgerPage - 1);
                  setLedgerPage(nextPage);
                  void loadLedger(activeBranchId, { page: nextPage });
                }}
                type="button"
              >
                Previous
              </button>
              <button
                className="portal-outline"
                disabled={ledgerPage * 25 >= ledgerTotal}
                onClick={() => {
                  const nextPage = ledgerPage + 1;
                  setLedgerPage(nextPage);
                  void loadLedger(activeBranchId, { page: nextPage });
                }}
                type="button"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
