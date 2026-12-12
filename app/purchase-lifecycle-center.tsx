"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, FileText, RefreshCw, Search } from "lucide-react";
import {
  purchaseWorkflowStageLabel,
  resolvePurchaseWorkflowStage,
  type PurchaseWorkflowStage,
  type StoredPurchaseStatus,
} from "../lib/purchase-status";
import { authenticatedFetch } from "./marketplace-client";
import { indiaDateTime } from "../lib/india-time";
import styles from "./admin-screens.module.css";

type PurchaseSummary = {
  id: number;
  purchaseNumber: string;
  branchId?: number | null;
  branchName?: string;
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  poReferenceNumber?: string;
  poDate?: string | null;
  documentType?: string;
  intakeStage?: string;
  workflowStage?: PurchaseWorkflowStage;
  lineCount?: number;
  totalPaise: number;
  status: StoredPurchaseStatus;
  receivedUnitCount: number;
  orderedUnitCount: number;
  createdAt?: string;
  submittedAt?: string | null;
  approvedAt?: string | null;
  postedAt?: string | null;
  rejectedAt?: string | null;
  cancelledAt?: string | null;
};

type PurchaseLine = {
  id: number;
  productId: number;
  productName: string;
  composition?: string;
  dosageFormName?: string;
  strengthValue?: string;
  strengthUnit?: string;
  inventoryId?: number | null;
  batchNumber: string;
  expiryDate: string;
  dosage?: string;
  quantity: number;
  freeQuantity: number;
  receivedQuantity: number;
  receivedFreeQuantity: number;
  orderedPackCount?: number;
  unitsPerPack?: number;
  packLabel?: string;
  purchasePricePaise: number;
  salePricePaise: number;
  mrpPaise: number;
  gstPercent: number;
  lineTotalPaise: number;
};

type PurchaseDoc = {
  id: number;
  originalFilename: string;
  mimeType: string;
  createdAt: string;
};

type PurchaseStockMovement = {
  id: number;
  branchName: string;
  medicineName: string;
  batchNumber: string;
  movementType: string;
  quantityDelta: number;
  physicalBefore: number;
  physicalAfter: number;
  availableBefore: number;
  availableAfter: number;
  referenceId: number | null;
  reason: string;
  createdAt: string;
};

type PurchaseDetail = PurchaseSummary & {
  supplierGstin?: string;
  ocrExtractedJson?: string;
  ocrCorrections?: {
    correctedHeaderFields?: string[];
    confirmedMatches?: number;
    reviewedLineCount?: number;
    verifiedAt?: string;
  };
  ocrProcessedAt?: string | null;
  rejectionReason?: string;
  cancellationReason: string;
  documents?: PurchaseDoc[];
  items: PurchaseLine[];
  receipts: Array<{ id: number; receiptNumber: string; receivedOn: string; receivedBy: string; unitCount: number; notes?: string }>;
  stockMovements?: PurchaseStockMovement[];
  nextStatuses: string[];
  nextWorkflowActions?: string[];
};

function money(paise: number) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format((paise || 0) / 100);
}

function stageTone(stage: PurchaseWorkflowStage): string {
  if (stage === "received") return "green";
  if (stage === "approved" || stage === "partially_received" || stage === "submitted") return "blue";
  if (stage === "rejected" || stage === "cancelled") return "red";
  return "amber";
}

async function responsePayload<T>(response: Response): Promise<T> {
  const value = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(value.error || "The purchase action could not be completed"));
  return value as T;
}

export function PurchaseLifecycleCenter({
  refreshVersion = 0,
  branchId,
  onChanged,
  initialSelectedId = null,
}: {
  initialSelectedId?: number | null;
  refreshVersion?: number;
  branchId?: number;
  onChanged?: () => void;
}) {
  const [purchases, setPurchases] = useState<PurchaseSummary[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("todo");
  const [docTypeFilter, setDocTypeFilter] = useState("all");
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedId);
  const [detail, setDetail] = useState<PurchaseDetail | null>(null);
  const [receiptInputs, setReceiptInputs] = useState<Record<number, { quantity: string; freeQuantity: string; batchNumber: string; expiryDate: string }>>({});
  const [receiveKeySeed, setReceiveKeySeed] = useState(() => crypto.randomUUID());
  const [docPreview, setDocPreview] = useState<{ title: string; url: string; mimeType: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    return () => {
      if (docPreview?.url) URL.revokeObjectURL(docPreview.url);
    };
  }, [docPreview]);

  const loadList = useCallback(async (preferredId?: number) => {
    const params = new URLSearchParams();
    if (branchId) params.set("branchId", String(branchId));
    if (searchQuery.trim()) params.set("q", searchQuery.trim());
    if (docTypeFilter !== "all") params.set("documentType", docTypeFilter);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const response = await authenticatedFetch(`/api/purchases${qs}`, { cache: "no-store" });
    const data = await responsePayload<{ purchases: PurchaseSummary[] }>(response);
    setPurchases(data.purchases);
    setSelectedId((current) => {
      const next = preferredId ?? (current && data.purchases.some((p) => p.id === current) ? current : data.purchases[0]?.id ?? null);
      if (!next) setDetail(null);
      return next;
    });
  }, [branchId, docTypeFilter, searchQuery]);

  const loadDetail = useCallback(async (purchaseId: number) => {
    const response = await authenticatedFetch(`/api/purchases/${purchaseId}`, { cache: "no-store" });
    const data = await responsePayload<{ purchase: PurchaseDetail }>(response);
    setDetail(data.purchase);
    setReceiptInputs(Object.fromEntries(data.purchase.items.map((item) => [item.id, {
      quantity: String(Math.max(0, item.quantity - item.receivedQuantity)),
      freeQuantity: String(Math.max(0, item.freeQuantity - item.receivedFreeQuantity)),
      batchNumber: item.batchNumber,
      expiryDate: item.expiryDate?.slice(0, 10) ?? "",
    }])));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadList().catch((reason) => setError(reason instanceof Error ? reason.message : "Purchases are unavailable"));
  }, [loadList, refreshVersion]);

  useEffect(() => {
    if (!selectedId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadDetail(selectedId).catch((reason) => setError(reason instanceof Error ? reason.message : "Purchase detail is unavailable"));
  }, [loadDetail, selectedId]);

  const runAction = async (action: "submit" | "approve" | "reject" | "cancel", reason = "") => {
    if (!detail) return;
    setBusy(action); setError(""); setMessage("");
    try {
      const response = await authenticatedFetch(`/api/purchases/${detail.id}`, {
        method: "POST",
        body: JSON.stringify({ action, reason }),
      });
      const data = await responsePayload<{ purchase: PurchaseDetail }>(response);
      setDetail(data.purchase);
      const msgs: Record<"submit" | "approve" | "reject" | "cancel", string> = {
        submit: "Sent for approval. Stock does not change until the goods are received.",
        approve: "Approved. You can receive the goods now, in full or in part.",
        reject: "Purchase rejected. Stock was not changed.",
        cancel: "Purchase cancelled. Stock and accounts were not changed.",
      };
      setMessage(msgs[action]);
      await loadList(detail.id);
      onChanged?.();
    } catch (reasonValue) {
      setError(reasonValue instanceof Error ? reasonValue.message : "Purchase action failed");
    } finally { setBusy(""); }
  };

  const receive = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail) return;
    setBusy("receive"); setError(""); setMessage("");
    try {
      const values = Object.fromEntries(new FormData(event.currentTarget).entries());
      const items = detail.items.map((item) => {
        const entry = receiptInputs[item.id];
        const qty = Number(entry?.quantity ?? 0);
        const freeQty = Number(entry?.freeQuantity ?? 0);
        const canEditBatch = item.receivedQuantity === 0 && item.receivedFreeQuantity === 0 && !item.inventoryId;
        return {
          purchaseOrderItemId: item.id,
          quantity: qty,
          freeQuantity: freeQty,
          ...(canEditBatch && entry?.batchNumber ? { batchNumber: entry.batchNumber } : {}),
          ...(canEditBatch && entry?.expiryDate ? { expiryDate: entry.expiryDate } : {}),
        };
      }).filter((item) => item.quantity + item.freeQuantity > 0);
      if (!items.length) {
        throw new Error("Enter a received paid or free quantity for at least one line.");
      }

      const response = await authenticatedFetch(`/api/purchases/${detail.id}`, {
        method: "POST",
        body: JSON.stringify({
          action: "receive",
          idempotencyKey: `grn:${detail.id}:${receiveKeySeed}`,
          receivedOn: values.receivedOn,
          notes: values.notes,
          items,
        }),
      });
      const data = await responsePayload<{ purchase: PurchaseDetail }>(response);
      setDetail(data.purchase);
      setReceiveKeySeed(crypto.randomUUID());
      setMessage(data.purchase.status === "received" ? "All goods received and added to stock." : "Saved. The rest can be received later.");
      await loadList(detail.id);
      await loadDetail(detail.id);
      onChanged?.();
    } catch (reasonValue) {
      setError(reasonValue instanceof Error ? reasonValue.message : "Goods receipt failed");
    } finally { setBusy(""); }
  };

  const openDocument = async (doc: PurchaseDoc) => {
    setError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${doc.id}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Purchase document could not be loaded");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      setDocPreview((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return { title: doc.originalFilename, url, mimeType: doc.mimeType };
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load stored document");
    }
  };

  const detailStage = detail
    ? (detail.workflowStage ?? resolvePurchaseWorkflowStage(detail.status, detail.intakeStage))
    : "draft";

  const stageOf = (purchase: PurchaseSummary) => purchase.workflowStage ?? resolvePurchaseWorkflowStage(purchase.status, purchase.intakeStage);
  const toReceiveStages: PurchaseWorkflowStage[] = ["review_required", "draft", "submitted", "approved", "partially_received"];
  const shownPurchases = purchases.filter((purchase) => {
    const stage = stageOf(purchase);
    if (statusFilter === "todo") return toReceiveStages.includes(stage);
    if (statusFilter === "received") return stage === "received";
    return true;
  });
  const toneClass = (tone: string) => tone === "green" ? styles.green : tone === "blue" ? styles.blue : tone === "red" ? styles.red : styles.amber;
  const todoCount = purchases.filter((purchase) => toReceiveStages.includes(stageOf(purchase))).length;

  return (
    <div className={styles.stack}>
      <section className={styles.screen}>
        <div className={styles.top}>
          <div><h2>Purchases</h2><p>Bills from your suppliers. Check the goods when they arrive and add them to stock.</p></div>
          <button className={styles.secondary} onClick={() => void loadList(selectedId ?? undefined)} type="button"><RefreshCw size={15} /> Refresh</button>
        </div>
        {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}
        {message && <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={18} /><span>{message}</span></div>}
        <div className={styles.tabs} role="group" aria-label="Show purchases">
          {([["todo", `To receive ${todoCount}`], ["received", "Received"], ["all", "All"]] as const).map(([key, label]) => <button aria-pressed={statusFilter === key} className={styles.tab} key={key} onClick={() => setStatusFilter(key)} type="button">{label}</button>)}
        </div>
        <div className={styles.formGrid}>
          <label className={styles.field}><span>Search</span><div className={styles.row}><Search size={15} /><input aria-label="Filter purchases by supplier, PO or invoice number" onChange={(e) => setSearchQuery(e.target.value)} placeholder="Supplier, order or invoice number" value={searchQuery} /></div></label>
          <label className={styles.field}><span>Type</span><select aria-label="Filter purchases by document type" onChange={(e) => setDocTypeFilter(e.target.value)} value={docTypeFilter}><option value="all">All</option><option value="supplier_invoice">Supplier invoices</option><option value="purchase_order">Purchase orders</option></select></label>
        </div>
        <ul className={styles.list}>
          {shownPurchases.map((purchase) => {
            const stage = stageOf(purchase);
            const ordered = Number(purchase.orderedUnitCount || 0);
            const received = Number(purchase.receivedUnitCount || 0);
            const outstanding = Math.max(0, ordered - received);
            const open = purchase.id === selectedId;
            return (
              <li className={styles.card} key={purchase.id}>
                <div className={styles.cardHead}>
                  <div className={styles.grow}><strong>{purchase.supplierName}</strong><span className={styles.sub}>{purchase.invoiceNumber} · {purchase.lineCount ?? 0} item{(purchase.lineCount ?? 0) === 1 ? "" : "s"} · {money(purchase.totalPaise)} · {purchase.invoiceDate}</span><span className={styles.sub}>{purchase.purchaseNumber} · {purchase.branchName ?? "Main branch"} · {received} of {ordered} units received{outstanding > 0 ? `, ${outstanding} to come` : ""}</span></div>
                  <span className={`${styles.pill} ${toneClass(stageTone(stage))}`}>{purchaseWorkflowStageLabel(stage)}</span>
                </div>
                <div className={styles.actions}><button aria-pressed={open} className={open ? styles.primary : styles.secondary} onClick={() => setSelectedId(purchase.id)} type="button">{open ? "Showing below" : ["approved", "partially_received"].includes(stage) ? "Receive goods" : "Open"}</button></div>
              </li>
            );
          })}
          {!shownPurchases.length && <li className={styles.empty}><strong>No purchases here</strong>Try another tab or search.</li>}
        </ul>
      </section>

      {detail && (
        <section aria-label="Purchase details" className={styles.screen}>
          <div className={styles.top}>
            <div><h2>{detail.supplierName}</h2><p>{detail.documentType === "purchase_order" ? "Purchase order" : "Supplier invoice"} {detail.purchaseNumber} · invoice {detail.invoiceNumber} ({detail.invoiceDate}){detail.poReferenceNumber ? ` · order ref ${detail.poReferenceNumber}` : ""}{detail.branchName ? ` · ${detail.branchName}` : ""}{detail.supplierGstin ? ` · GST ${detail.supplierGstin}` : ""}</p></div>
            <span className={`${styles.pill} ${toneClass(stageTone(detailStage))}`}>{purchaseWorkflowStageLabel(detailStage)}</span>
          </div>
          <div className={styles.row}>
            {detail.createdAt && <span className={styles.sub}>Added {indiaDateTime(detail.createdAt)}</span>}
            {detail.submittedAt && <span className={styles.sub}>Sent for approval {indiaDateTime(detail.submittedAt)}</span>}
            {detail.approvedAt && <span className={styles.sub}>Approved {indiaDateTime(detail.approvedAt)}</span>}
            {detail.postedAt && <span className={styles.sub}>Completed {indiaDateTime(detail.postedAt)}</span>}
            {detail.rejectedAt && <span className={styles.sub}>Rejected {indiaDateTime(detail.rejectedAt)}</span>}
            {detail.cancelledAt && !detail.rejectedAt && <span className={styles.sub}>Cancelled {indiaDateTime(detail.cancelledAt)}</span>}
          </div>

          {detail.status === "draft" && detailStage !== "rejected" && (
            <div className={styles.stack}>
              <div className={styles.actions}>
                {detailStage !== "submitted" && <button className={styles.secondary} disabled={Boolean(busy)} onClick={() => void runAction("submit")} type="button">{busy === "submit" ? "Sending…" : "Send for approval"}</button>}
                <button className={styles.primary} disabled={Boolean(busy)} onClick={() => void runAction("approve")} type="button">{busy === "approve" ? "Approving…" : "Approve purchase"}</button>
              </div>
              <form className={styles.formGrid} onSubmit={(event) => { event.preventDefault(); const fd = new FormData(event.currentTarget); void runAction(String(fd.get("actionType") ?? "cancel") as "reject" | "cancel", String(fd.get("reason") ?? "")); }}>
                <label className={`${styles.field} ${styles.wide}`}><span>Not right? Say why (at least 5 characters)</span><input minLength={5} name="reason" required /></label>
                <label className={styles.field}><span>What to do</span><select aria-label="Rejection or cancellation action" defaultValue="reject" name="actionType"><option value="reject">Reject this purchase</option><option value="cancel">Cancel this draft</option></select></label>
                <div className={styles.actions}><button className={styles.danger} disabled={Boolean(busy)} type="submit">Confirm</button></div>
              </form>
            </div>
          )}

          {detail.status === "approved" && (
            <form className={styles.formGrid} onSubmit={(event) => { event.preventDefault(); void runAction("cancel", String(new FormData(event.currentTarget).get("reason") ?? "")); }}>
              <label className={`${styles.field} ${styles.wide}`}><span>Cancel before the goods arrive? Say why</span><input minLength={5} name="reason" required /></label>
              <div className={styles.actions}><button className={styles.danger} disabled={Boolean(busy)} type="submit">Cancel purchase</button></div>
            </form>
          )}

          {(detail.status === "approved" || detail.status === "partially_received") && (
            <form className={styles.stack} onSubmit={receive}>
              <div><h3>Receive goods</h3><p className={styles.sub}>Check each line against the box. Enter what actually arrived. You can change the batch and expiry until the first receipt.</p></div>
              <div className={styles.formGrid}>
                <label className={styles.field}><span>Date received</span><input defaultValue={new Date().toISOString().slice(0, 10)} max={new Date().toISOString().slice(0, 10)} name="receivedOn" required type="date" /></label>
                <label className={styles.field}><span>Note (optional)</span><input name="notes" placeholder="Vehicle, number of boxes" /></label>
              </div>
              <ul className={styles.list}>
                {detail.items.map((item) => {
                  const remaining = Math.max(0, item.quantity - item.receivedQuantity);
                  const remainingFree = Math.max(0, item.freeQuantity - item.receivedFreeQuantity);
                  const batchLocked = item.receivedQuantity > 0 || item.receivedFreeQuantity > 0 || Boolean(item.inventoryId);
                  const inputRow = receiptInputs[item.id] ?? { quantity: String(remaining), freeQuantity: String(remainingFree), batchNumber: item.batchNumber, expiryDate: item.expiryDate };
                  return (
                    <li className={styles.card} key={item.id}>
                      <div><strong>{item.productName}</strong><span className={styles.sub}>{[item.composition, item.dosageFormName].filter(Boolean).join(" · ") || item.dosage || ""}</span><span className={styles.sub}>Cost {money(item.purchasePricePaise)} · MRP {money(item.mrpPaise)} · GST {item.gstPercent}%</span><span className={styles.sub}>Ordered {item.quantity} · received {item.receivedQuantity}{item.freeQuantity > 0 ? ` · free ${item.receivedFreeQuantity} of ${item.freeQuantity}` : ""} · {remaining} to come</span></div>
                      <div className={styles.formGrid}>
                        <label className={styles.field}><span>Batch</span><input aria-label={`${item.productName} batch number`} disabled={batchLocked} onChange={(e) => setReceiptInputs((curr) => ({ ...curr, [item.id]: { ...inputRow, batchNumber: e.target.value.toUpperCase() } }))} required value={inputRow.batchNumber} /></label>
                        <label className={styles.field}><span>Expiry</span><input aria-label={`${item.productName} expiry date`} disabled={batchLocked} onChange={(e) => setReceiptInputs((curr) => ({ ...curr, [item.id]: { ...inputRow, expiryDate: e.target.value } }))} required type="date" value={inputRow.expiryDate} /></label>
                        <label className={styles.field}><span>Arrived now</span><input aria-label={`${item.productName} receive quantity`} max={remaining} min="0" onChange={(e) => setReceiptInputs((curr) => ({ ...curr, [item.id]: { ...inputRow, quantity: e.target.value } }))} type="number" value={inputRow.quantity} /></label>
                        <label className={styles.field}><span>Free units now</span><input aria-label={`${item.productName} receive free quantity`} max={remainingFree} min="0" onChange={(e) => setReceiptInputs((curr) => ({ ...curr, [item.id]: { ...inputRow, freeQuantity: e.target.value } }))} type="number" value={inputRow.freeQuantity} /></label>
                      </div>
                      {batchLocked && <span className={styles.sub}>Batch and expiry are locked after the first receipt.</span>}
                    </li>
                  );
                })}
              </ul>
              <div className={styles.actions}><button className={styles.primary} disabled={Boolean(busy)} type="submit">{busy === "receive" ? "Adding to stock…" : "Add to stock"}</button></div>
            </form>
          )}

          {detail.status === "cancelled" && <div className={`${styles.notice} ${styles.noticeInfo}`}>{detailStage === "rejected" ? "Rejected" : "Cancelled"}: {detail.rejectionReason || detail.cancellationReason}</div>}

          {detail.receipts.length > 0 && (
            <div className={styles.stack}>
              <h3>Goods received ({detail.receipts.length})</h3>
              <ul className={styles.list}>{detail.receipts.map((receipt) => <li className={styles.todo} key={receipt.id}><div className={styles.grow}><strong>{receipt.receiptNumber}</strong><span className={styles.sub}>{receipt.receivedOn} · {receipt.receivedBy}{receipt.notes ? ` · ${receipt.notes}` : ""}</span></div><span className={`${styles.pill} ${styles.green}`}>{receipt.unitCount} units</span></li>)}</ul>
            </div>
          )}

          {((detail.documents && detail.documents.length > 0) || (detail.stockMovements && detail.stockMovements.length > 0) || detail.ocrExtractedJson || (detail.ocrCorrections && Object.keys(detail.ocrCorrections).length > 0)) && (
            <details className={styles.fold}>
              <summary>Attached files and stock changes</summary>
              <div className={styles.foldBody}>
                {detail.documents && detail.documents.length > 0 && (
                  <div className={styles.stack}>
                    <div className={styles.actions}>{detail.documents.map((doc) => <button className={styles.secondary} key={doc.id} onClick={() => void openDocument(doc)} type="button"><Eye size={14} /> {doc.originalFilename}</button>)}</div>
                    {docPreview && (
                      <div className="rx-inline-viewer">
                        <div className="rx-preview-head"><strong>{docPreview.title}</strong><button className={styles.secondary} onClick={() => setDocPreview(null)} type="button">Close preview</button></div>
                        {docPreview.mimeType === "application/pdf" ? <iframe className="rx-pdf-frame" src={docPreview.url} title={docPreview.title} /> : <img alt={docPreview.title} className="rx-image-frame" src={docPreview.url} />}
                      </div>
                    )}
                  </div>
                )}
                {detail.stockMovements && detail.stockMovements.length > 0 && (
                  <ul className={styles.list}>{detail.stockMovements.map((mv) => <li className={styles.todo} key={mv.id}><div className={styles.grow}><strong>{mv.medicineName} · {mv.batchNumber}</strong><span className={styles.sub}>{mv.branchName} · on the shelf {mv.physicalBefore} → {mv.physicalAfter}</span></div><span className={`${styles.pill} ${styles.green}`}>+{mv.quantityDelta}</span></li>)}</ul>
                )}
                {(detail.ocrExtractedJson || (detail.ocrCorrections && Object.keys(detail.ocrCorrections).length > 0)) && (
                  <details className="ocr-trace-details">
                    <summary><FileText size={14} /> What the scanner read, and what was corrected</summary>
                    {detail.ocrCorrections?.verifiedAt && <p className="ocr-audit-note">Checked {indiaDateTime(detail.ocrCorrections.verifiedAt)} · {detail.ocrCorrections.confirmedMatches ?? 0} of {detail.ocrCorrections.reviewedLineCount ?? detail.items.length} lines confirmed{detail.ocrCorrections.correctedHeaderFields?.length ? ` · edited by hand: ${detail.ocrCorrections.correctedHeaderFields.join(", ")}` : ""}</p>}
                    {detail.ocrExtractedJson && <pre className="ocr-raw-pre">{detail.ocrExtractedJson}</pre>}
                  </details>
                )}
              </div>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
