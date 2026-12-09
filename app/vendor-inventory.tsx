"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Barcode,
  Download,
  PackagePlus,
  PackageSearch,
  Plus,
  RefreshCw,
  Search,
  Wallet,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./vendor-inventory.module.css";

type InventorySummary = {
  totalValuationPaise: number;
  totalStockItems: number;
  lowStockItems: number;
  nearExpiryItems: number;
  zeroStockItems: number;
};

type InventoryRow = {
  id: number;
  legacyId: number;
  productName: string;
  batchNumber: string;
  expiryDate: string | null;
  mrpPaise: number | null;
  salePricePaise: number;
  quantity: number;
  reservedQuantity: number;
  availableQuantity: number;
  reorderLevel: number;
  expiryStatus: "missing_expiry" | "expired" | "near_expiry" | "valid";
};

type ProductSearchResult = {
  id: number;
  compatibilityId: number;
  genericName: string;
  tradeName: string;
  manufacturerName: string | null;
  gstPercent: number;
};

const stockFilterOptions: Array<[string, string]> = [
  ["all", "All stock"],
  ["low_stock", "Low stock"],
  ["zero_stock", "Zero stock"],
  ["quarantined", "Quarantined"],
];

const expiryFilterOptions: Array<[string, string]> = [
  ["all", "All expiry"],
  ["valid", "Valid"],
  ["near_expiry", "Near expiry (3 months)"],
  ["expired", "Expired"],
];

function formatRupees(paise: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(paise / 100);
}

function sku(legacyId: number): string {
  return `PM-${String(legacyId).padStart(4, "0")}`;
}

function rowStatus(row: InventoryRow): { label: string; className: string } {
  if (row.expiryStatus === "expired") return { label: "Expired", className: styles.pillRed };
  if (row.expiryStatus === "near_expiry") return { label: "Near Expiry", className: styles.pillRed };
  if (row.availableQuantity <= 0) return { label: "Out of Stock", className: styles.pillRed };
  if (row.availableQuantity <= row.reorderLevel) return { label: "Low Stock", className: styles.pillAmber };
  return { label: "Available", className: styles.pillGreen };
}

async function payload<T>(response: Response): Promise<T> {
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error || "The inventory request could not be completed");
  return result;
}

function downloadCsv(rows: InventoryRow[]) {
  const header = ["Medicine Name", "SKU", "Batch", "Available Stock", "Reserved Stock", "Expiry Date", "MRP", "Status"];
  const lines = rows.map((row) => [
    row.productName,
    sku(row.legacyId),
    row.batchNumber,
    String(row.availableQuantity),
    String(row.reservedQuantity),
    row.expiryDate ?? "",
    String((row.mrpPaise ?? row.salePricePaise) / 100),
    rowStatus(row).label,
  ].map((cell) => `"${cell.replace(/"/g, '""')}"`).join(","));
  const csv = [header.join(","), ...lines].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `inventory-export-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function AddItemModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [productQuery, setProductQuery] = useState("");
  const [productResults, setProductResults] = useState<ProductSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<ProductSearchResult | null>(null);
  const [batchNumber, setBatchNumber] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [quantity, setQuantity] = useState("");
  const [purchasePrice, setPurchasePrice] = useState("");
  const [salePrice, setSalePrice] = useState("");
  const [reorderLevel, setReorderLevel] = useState("5");
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState("");

  useEffect(() => {
    if (!productQuery.trim() || selectedProduct) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setProductResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const response = await authenticatedFetch(`/api/vendor/products?q=${encodeURIComponent(productQuery.trim())}&pageSize=8`, { cache: "no-store", signal: controller.signal });
        const result = await payload<{ products: ProductSearchResult[] }>(response);
        setProductResults(result.products ?? []);
      } catch (reason) {
        if (!(reason instanceof DOMException && reason.name === "AbortError")) setProductResults([]);
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 300);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [productQuery, selectedProduct]);

  const submit = async () => {
    if (!selectedProduct) { setModalError("Search and select a product first."); return; }
    if (!batchNumber.trim()) { setModalError("Batch number is required."); return; }
    if (!expiryDate) { setModalError("Expiry date is required."); return; }
    const qty = Number(quantity);
    const sale = Number(salePrice);
    if (!Number.isFinite(qty) || qty < 0) { setModalError("Quantity is invalid."); return; }
    if (!Number.isFinite(sale) || sale <= 0) { setModalError("Sale price must be more than zero."); return; }
    setSubmitting(true);
    setModalError("");
    try {
      const response = await authenticatedFetch("/api/inventory", {
        method: "POST",
        body: JSON.stringify({
          legacyId: selectedProduct.compatibilityId,
          batchNumber: batchNumber.trim(),
          expiryDate,
          quantity: qty,
          purchasePrice: Number(purchasePrice) || 0,
          salePrice: sale,
          gstPercent: selectedProduct.gstPercent,
          reorderLevel: Number(reorderLevel) || 5,
        }),
      });
      await payload<{ id: number }>(response);
      onCreated();
    } catch (reason) {
      setModalError(reason instanceof Error ? reason.message : "This batch could not be added.");
    } finally {
      setSubmitting(false);
    }
  };

  return <div className={styles.modalOverlay} onClick={onClose}>
    <div className={styles.modal} onClick={(event) => event.stopPropagation()}>
      <h2>Add inventory item</h2>
      <p className="hint">Register a new batch for a product already in the catalogue. Stock receipts from suppliers should go through Purchases instead.</p>
      {modalError && <div className={styles.modalError}>{modalError}</div>}

      {!selectedProduct ? <>
        <div className={styles.field}>
          <label>Search product</label>
          <input onChange={(event) => setProductQuery(event.target.value)} placeholder="Medicine name" value={productQuery} />
        </div>
        {searching && <p className="hint">Searching…</p>}
        {productResults.length > 0 && <div className={styles.productResults}>
          {productResults.map((product) => <button className={styles.productResult} key={product.id} onClick={() => setSelectedProduct(product)} type="button">
            <strong>{product.tradeName || product.genericName}</strong>
            <small>{product.genericName} · {product.manufacturerName || "Unknown manufacturer"}</small>
          </button>)}
        </div>}
      </> : <div className={styles.selectedProduct}>
        <strong>{selectedProduct.tradeName || selectedProduct.genericName}</strong>
        <button onClick={() => { setSelectedProduct(null); setProductQuery(""); }} type="button">Change</button>
      </div>}

      {selectedProduct && <>
        <div className={styles.fieldRow}>
          <div className={styles.field}><label>Batch number</label><input onChange={(event) => setBatchNumber(event.target.value)} value={batchNumber} /></div>
          <div className={styles.field}><label>Expiry date</label><input onChange={(event) => setExpiryDate(event.target.value)} type="date" value={expiryDate} /></div>
        </div>
        <div className={styles.fieldRow}>
          <div className={styles.field}><label>Quantity</label><input min={0} onChange={(event) => setQuantity(event.target.value)} type="number" value={quantity} /></div>
          <div className={styles.field}><label>Reorder level</label><input min={0} onChange={(event) => setReorderLevel(event.target.value)} type="number" value={reorderLevel} /></div>
        </div>
        <div className={styles.fieldRow}>
          <div className={styles.field}><label>Purchase price (₹)</label><input min={0} onChange={(event) => setPurchasePrice(event.target.value)} type="number" value={purchasePrice} /></div>
          <div className={styles.field}><label>Sale price (₹)</label><input min={0} onChange={(event) => setSalePrice(event.target.value)} type="number" value={salePrice} /></div>
        </div>
      </>}

      <div className={styles.modalActions}>
        <button className={styles.actionButton} onClick={onClose} type="button">Cancel</button>
        <button className={`${styles.actionButton} ${styles.primary}`} disabled={submitting || !selectedProduct} onClick={() => void submit()} type="button">{submitting ? "Saving…" : "Add item"}</button>
      </div>
    </div>
  </div>;
}

export function VendorInventory() {
  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [rows, setRows] = useState<InventoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [stockFilter, setStockFilter] = useState("all");
  const [expiryFilter, setExpiryFilter] = useState("all");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [showAddModal, setShowAddModal] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ scope: "mine" });
      if (search) params.set("q", search);
      if (stockFilter !== "all") params.set("stockFilter", stockFilter);
      if (expiryFilter !== "all") params.set("expiryFilter", expiryFilter);
      const [summaryResponse, inventoryResponse] = await Promise.all([
        authenticatedFetch("/api/vendor/inventory/summary", { cache: "no-store", signal }),
        authenticatedFetch(`/api/inventory?${params}`, { cache: "no-store", signal }),
      ]);
      const summaryResult = await payload<InventorySummary>(summaryResponse);
      const inventoryResult = await payload<{ inventory: InventoryRow[] }>(inventoryResponse);
      setSummary(summaryResult);
      setRows(inventoryResult.inventory ?? []);
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setError(reason instanceof Error ? reason.message : "Inventory could not be loaded.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [expiryFilter, search, stockFilter]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshVersion]);

  const searchOrders = (event: React.FormEvent) => {
    event.preventDefault();
    setSearch(searchInput.trim());
  };

  const kpis = summary ?? { totalValuationPaise: 0, totalStockItems: 0, lowStockItems: 0, nearExpiryItems: 0, zeroStockItems: 0 };

  // Tab-style KPI row matching the mockup's Current Stock / Low Stock / Near Expiry / Zero
  // Stock tabs — each tile doubles as the existing stockFilter/expiryFilter control so no
  // new filtering logic is introduced, just a different presentation of it.
  const isCurrentStockActive = stockFilter === "all" && expiryFilter === "all";
  const isLowStockActive = stockFilter === "low_stock";
  const isNearExpiryActive = expiryFilter === "near_expiry";
  const isZeroStockActive = stockFilter === "zero_stock";

  return <section className={styles.wrap}>
    {error && <div className={styles.errorState}>{error}</div>}

    <div className={styles.kpiGrid}>
      <button className={`${styles.kpiCard} ${styles.kpiTab} ${isCurrentStockActive ? styles.kpiTabActive : ""}`} onClick={() => { setStockFilter("all"); setExpiryFilter("all"); }} type="button">
        <small>Current Stock</small>
        <strong>{kpis.totalStockItems.toLocaleString("en-IN")}</strong>
        <span className={styles.kpiTrend}><Wallet size={11} /> {formatRupees(kpis.totalValuationPaise)} valuation</span>
      </button>
      <button className={`${styles.kpiCard} ${styles.kpiTab} ${styles.amber} ${isLowStockActive ? styles.kpiTabActive : ""}`} onClick={() => { setStockFilter("low_stock"); setExpiryFilter("all"); }} type="button">
        <small>Low Stock</small>
        <strong>{kpis.lowStockItems.toLocaleString("en-IN")}</strong>
        <span className={styles.kpiWarn}><AlertTriangle size={11} /> At or below reorder level</span>
      </button>
      <button className={`${styles.kpiCard} ${styles.kpiTab} ${styles.red} ${isNearExpiryActive ? styles.kpiTabActive : ""}`} onClick={() => { setStockFilter("all"); setExpiryFilter("near_expiry"); }} type="button">
        <small>Near Expiry</small>
        <strong>{kpis.nearExpiryItems.toLocaleString("en-IN")}</strong>
        <span className={styles.kpiAlert}><AlertTriangle size={11} /> Expiring within 3 months</span>
      </button>
      <button className={`${styles.kpiCard} ${styles.kpiTab} ${styles.red} ${isZeroStockActive ? styles.kpiTabActive : ""}`} onClick={() => { setStockFilter("zero_stock"); setExpiryFilter("all"); }} type="button">
        <small>Zero Stock</small>
        <strong>{kpis.zeroStockItems.toLocaleString("en-IN")}</strong>
        <span className={styles.kpiAlert}><AlertTriangle size={11} /> No sellable units available</span>
      </button>
    </div>

    <div className={styles.actionsBar}>
      <button className={`${styles.actionButton} ${styles.primary}`} onClick={() => setShowAddModal(true)} type="button"><Plus size={14} /> Add Item</button>
      <button className={styles.actionButton} disabled title="Bulk import is not available yet — use Purchases to receive stock in bulk" type="button"><PackagePlus size={14} /> Import Inventory</button>
      <button className={styles.actionButton} onClick={() => searchInputRef.current?.focus()} type="button"><Barcode size={14} /> Barcode Scan</button>
      <button className={styles.actionButton} disabled={!rows.length} onClick={() => downloadCsv(rows)} type="button"><Download size={14} /> Export Report</button>
      <button className={styles.actionButton} disabled={loading} onClick={() => setRefreshVersion((current) => current + 1)} type="button"><RefreshCw size={14} /> Refresh</button>
    </div>

    <section className={styles.panel}>
      <form className={styles.filters} onSubmit={searchOrders}>
        <label style={{ position: "relative", display: "flex", alignItems: "center" }}>
          <Search size={13} style={{ position: "absolute", left: 10, color: "#78908a" }} />
          <input aria-label="Search inventory" onChange={(event) => setSearchInput(event.target.value)} placeholder="Scan a barcode or search medicine / batch" ref={searchInputRef} style={{ paddingLeft: 30 }} value={searchInput} />
        </label>
        <select aria-label="Stock filter" onChange={(event) => setStockFilter(event.target.value)} value={stockFilter}>{stockFilterOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        <select aria-label="Expiry filter" onChange={(event) => setExpiryFilter(event.target.value)} value={expiryFilter}>{expiryFilterOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      </form>

      {loading ? <div className={styles.loading}><RefreshCw size={18} /> Loading inventory…</div>
        : rows.length ? <div className={styles.tableWrap}><table className={styles.table}>
          <thead><tr><th>Product</th><th>Batch No</th><th>Expiry Date</th><th>MRP</th><th>Stock Value</th><th>Status</th></tr></thead>
          <tbody>{rows.map((row) => {
            const status = rowStatus(row);
            const rowClass = status.label === "Low Stock" ? styles.lowRow : status.label === "Near Expiry" || status.label === "Expired" ? styles.alertRow : "";
            const unitPricePaise = row.mrpPaise ?? row.salePricePaise;
            return <tr className={rowClass} key={row.id}>
              <td><span className={styles.cell}><strong>{row.productName}</strong><small>{sku(row.legacyId)}</small></span></td>
              <td>{row.batchNumber}</td>
              <td>{row.expiryDate ?? "—"}</td>
              <td>{formatRupees(unitPricePaise)}</td>
              <td><span className={styles.cell}><strong>{formatRupees(row.availableQuantity * unitPricePaise)}</strong><small>{row.availableQuantity} available · {row.reservedQuantity} reserved</small></span></td>
              <td><span className={`${styles.pill} ${status.className}`}>{status.label}</span></td>
            </tr>;
          })}</tbody>
        </table></div>
          : <div className={styles.empty}><PackageSearch size={24} /><strong>No inventory matches these filters</strong><span>Clear the search or add a new item.</span></div>}
    </section>

    {showAddModal && <AddItemModal onClose={() => setShowAddModal(false)} onCreated={() => { setShowAddModal(false); setRefreshVersion((current) => current + 1); }} />}
  </section>;
}
