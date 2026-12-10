"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ClipboardList, Eye, FileText, RefreshCw, Search } from "lucide-react";
import {
  purchaseWorkflowStageLabel,
  resolvePurchaseWorkflowStage,
  type PurchaseWorkflowStage,
  type StoredPurchaseStatus,
} from "../lib/purchase-status";
import { authenticatedFetch } from "./marketplace-client";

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
  const [statusFilter, setStatusFilter] = useState("all");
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
    if (statusFilter !== "all") params.set("status", statusFilter);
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
  }, [branchId, docTypeFilter, searchQuery, statusFilter]);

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
        submit: "Purchase order submitted for approval. Physical stock remains unchanged until goods receipt.",
        approve: "Purchase order approved. Ready for full or partial goods receipt.",
        reject: "Purchase order rejected without changing stock.",
        cancel: "Purchase order cancelled without changing stock or accounts.",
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
      setMessage(data.purchase.status === "received" ? "Goods receipt completed. The purchase is fully received and posted to branch stock." : "Partial goods receipt saved. Remaining quantities stay open.");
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

  return (
    <section className="portal-panel">
      <div className="portal-panel-heading">
        <div>
          <span className="portal-kicker">PURCHASE HISTORY, LIFECYCLE &amp; GOODS RECEIPT</span>
          <h2>Purchase orders, document audit &amp; branch receiving</h2>
          <p>Filter purchase history, inspect attached invoices/OCR corrections, enforce lifecycle transitions, and record verified full or partial goods receipts into Group 2 inventory.</p>
        </div>
        <button className="portal-outline" onClick={() => void loadList(selectedId ?? undefined)} type="button">
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      {error && <div className="recovery-error" role="alert"><AlertTriangle size={18} /><span><strong>Action needed</strong><small>{error}</small></span></div>}
      {message && <div className="portal-success" role="status"><CheckCircle2 size={18} /><span>{message}</span></div>}

      <div className="purchase-status-pills">
        <button className={statusFilter === "all" ? "active" : ""} onClick={() => setStatusFilter("all")} type="button">All</button>
        <button className={statusFilter === "draft" ? "active" : ""} onClick={() => setStatusFilter("draft")} type="button">Draft</button>
        <button className={statusFilter === "received" ? "active" : ""} onClick={() => setStatusFilter("received")} type="button">Received</button>
      </div>
      <div className="ledger-filters-bar">
        <label className="portal-field">
          <span>Search supplier, PO # or invoice #</span>
          <div className="inline-search-box">
            <Search size={14} />
            <input
              aria-label="Filter purchases by supplier, PO or invoice number"
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="PO-..., INV-..., Stockist"
              value={searchQuery}
            />
          </div>
        </label>
        <label className="portal-field">
          <span>Workflow status</span>
          <select aria-label="Filter purchases by workflow status" onChange={(e) => setStatusFilter(e.target.value)} value={statusFilter}>
            <option value="all">All lifecycle stages</option>
            <option value="review_required">Review required</option>
            <option value="draft">Draft</option>
            <option value="submitted">Submitted</option>
            <option value="approved">Approved</option>
            <option value="partially_received">Partially received</option>
            <option value="received">Fully received</option>
            <option value="rejected">Rejected</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
        <label className="portal-field">
          <span>Document type</span>
          <select aria-label="Filter purchases by document type" onChange={(e) => setDocTypeFilter(e.target.value)} value={docTypeFilter}>
            <option value="all">All document types</option>
            <option value="supplier_invoice">Supplier Invoices</option>
            <option value="purchase_order">Purchase Orders</option>
          </select>
        </label>
      </div>

      <div className="portal-split">
        <div className="portal-table-wrap">
          <table className="portal-table">
            <thead>
              <tr>
                <th>PO No</th>
                <th>Supplier</th>
                <th>Invoice No</th>
                <th>Date</th>
                <th>Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {purchases.map((purchase) => {
                const stage = purchase.workflowStage ?? resolvePurchaseWorkflowStage(purchase.status, purchase.intakeStage);
                const ordered = Number(purchase.orderedUnitCount || 0);
                const received = Number(purchase.receivedUnitCount || 0);
                const outstanding = Math.max(0, ordered - received);
                return (
                  <tr key={purchase.id}>
                    <td>
                      <button aria-pressed={purchase.id === selectedId} className="purchase-select-button" onClick={() => setSelectedId(purchase.id)} type="button">
                        <strong>{purchase.purchaseNumber}</strong>
                        <small>{purchase.branchName ?? "Main Branch"} · {purchase.lineCount ?? 0} item(s)</small>
                      </button>
                    </td>
                    <td>{purchase.supplierName}</td>
                    <td>{purchase.invoiceNumber}</td>
                    <td>{purchase.invoiceDate}</td>
                    <td>
                      <strong>{money(purchase.totalPaise)}</strong>
                      <small>{received}/{ordered} received{outstanding > 0 ? `, ${outstanding} pending` : ""}</small>
                    </td>
                    <td>
                      <span className={`portal-status ${stageTone(stage)}`}>{purchaseWorkflowStageLabel(stage)}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!purchases.length && <p className="procurement-empty">No purchase records match the current filters.</p>}
        </div>

        {detail && (
          <div className="portal-stack purchase-detail-card">
            <div className="detail-card-top">
              <div>
                <span className="portal-kicker">{detail.purchaseNumber} · {detail.documentType === "purchase_order" ? "PURCHASE ORDER" : "SUPPLIER INVOICE"}</span>
                <h3>{detail.supplierName}</h3>
                <p>
                  Invoice {detail.invoiceNumber} ({detail.invoiceDate})
                  {detail.poReferenceNumber ? ` · PO Ref ${detail.poReferenceNumber}` : ""}
                  {detail.branchName ? ` · Branch: ${detail.branchName}` : ""}
                  {detail.supplierGstin ? ` · GSTIN ${detail.supplierGstin}` : ""}
                </p>
              </div>
              <span className={`portal-status ${stageTone(detailStage)}`}>{purchaseWorkflowStageLabel(detailStage)}</span>
            </div>

            <div className="timeline-chips">
              {detail.createdAt && <small>Created: {new Date(detail.createdAt).toLocaleString("en-IN")}</small>}
              {detail.ocrProcessedAt && <small>OCR: {new Date(detail.ocrProcessedAt).toLocaleString("en-IN")}</small>}
              {detail.submittedAt && <small>Submitted: {new Date(detail.submittedAt).toLocaleString("en-IN")}</small>}
              {detail.approvedAt && <small>Approved: {new Date(detail.approvedAt).toLocaleString("en-IN")}</small>}
              {detail.postedAt && <small>Completed: {new Date(detail.postedAt).toLocaleString("en-IN")}</small>}
              {detail.rejectedAt && <small>Rejected: {new Date(detail.rejectedAt).toLocaleString("en-IN")}</small>}
              {detail.cancelledAt && !detail.rejectedAt && <small>Cancelled: {new Date(detail.cancelledAt).toLocaleString("en-IN")}</small>}
            </div>

            {detail.status === "draft" && detailStage !== "rejected" && (
              <div className="portal-stack">
                <div className="procurement-form-actions">
                  {detailStage !== "submitted" && (
                    <button className="portal-secondary" disabled={Boolean(busy)} onClick={() => void runAction("submit")} type="button">
                      {busy === "submit" ? "Submitting…" : "Submit for approval"}
                    </button>
                  )}
                  <button className="portal-primary" disabled={Boolean(busy)} onClick={() => void runAction("approve")} type="button">
                    {busy === "approve" ? "Approving…" : "Approve purchase order"}
                  </button>
                </div>
                <form
                  className="procurement-form-actions"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const fd = new FormData(event.currentTarget);
                    const reason = String(fd.get("reason") ?? "");
                    const actionType = String(fd.get("actionType") ?? "cancel") as "reject" | "cancel";
                    void runAction(actionType, reason);
                  }}
                >
                  <input minLength={5} name="reason" placeholder="Rejection / cancellation reason (min 5 chars)" required />
                  <select aria-label="Rejection or cancellation action" defaultValue="reject" name="actionType">
                    <option value="reject">Reject purchase</option>
                    <option value="cancel">Cancel draft</option>
                  </select>
                  <button className="portal-outline" disabled={Boolean(busy)} type="submit">Confirm</button>
                </form>
              </div>
            )}

            {detail.status === "approved" && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
                  void runAction("cancel", reason);
                }}
              >
                <div className="procurement-form-actions">
                  <input minLength={5} name="reason" placeholder="Cancellation reason before goods receipt" required />
                  <button className="portal-outline" disabled={Boolean(busy)} type="submit">Cancel before receipt</button>
                </div>
              </form>
            )}

            {(detail.status === "approved" || detail.status === "partially_received") && (
              <form className="portal-stack grn-receive-box" onSubmit={receive}>
                <div>
                  <span className="portal-kicker">GOODS RECEIPT (GROUP 2 STOCK ENGINE)</span>
                  <p>Enter physically received units. Unreceived lines allow batch and expiry updates before stock posting.</p>
                </div>
                <div className="portal-form-grid">
                  <label className="portal-field">
                    <span>Receipt date *</span>
                    <input defaultValue={new Date().toISOString().slice(0, 10)} max={new Date().toISOString().slice(0, 10)} name="receivedOn" required type="date" />
                  </label>
                  <label className="portal-field">
                    <span>Receipt / GRN notes</span>
                    <input name="notes" placeholder="Vehicle, box count, or verification note" />
                  </label>
                </div>
                <div className="portal-table-wrap">
                  <table className="portal-table">
                    <thead>
                      <tr>
                        <th>Medicine &amp; Pricing</th>
                        <th>Batch &amp; Expiry</th>
                        <th>Ordered / Received</th>
                        <th>Receive now</th>
                        <th>Free now</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.items.map((item) => {
                        const remaining = Math.max(0, item.quantity - item.receivedQuantity);
                        const remainingFree = Math.max(0, item.freeQuantity - item.receivedFreeQuantity);
                        const batchLocked = item.receivedQuantity > 0 || item.receivedFreeQuantity > 0 || Boolean(item.inventoryId);
                        const inputRow = receiptInputs[item.id] ?? {
                          quantity: String(remaining),
                          freeQuantity: String(remainingFree),
                          batchNumber: item.batchNumber,
                          expiryDate: item.expiryDate,
                        };
                        return (
                          <tr key={item.id}>
                            <td>
                              <strong>{item.productName}</strong>
                              <small>{[item.composition, item.dosageFormName].filter(Boolean).join(" · ") || item.dosage || ""}</small>
                              <small>PTR {money(item.purchasePricePaise)} · MRP {money(item.mrpPaise)} · GST {item.gstPercent}%</small>
                            </td>
                            <td>
                              <div className="cell-stack">
                                <input
                                  aria-label={`${item.productName} batch number`}
                                  disabled={batchLocked}
                                  onChange={(e) => setReceiptInputs((curr) => ({ ...curr, [item.id]: { ...inputRow, batchNumber: e.target.value.toUpperCase() } }))}
                                  required
                                  value={inputRow.batchNumber}
                                />
                                <input
                                  aria-label={`${item.productName} expiry date`}
                                  disabled={batchLocked}
                                  onChange={(e) => setReceiptInputs((curr) => ({ ...curr, [item.id]: { ...inputRow, expiryDate: e.target.value } }))}
                                  required
                                  type="date"
                                  value={inputRow.expiryDate}
                                />
                                {batchLocked && <small>Batch locked after receipt</small>}
                              </div>
                            </td>
                            <td>
                              <strong>{item.receivedQuantity} / {item.quantity} paid</strong>
                              <small>{item.receivedFreeQuantity} / {item.freeQuantity} free · {remaining} remaining</small>
                            </td>
                            <td>
                              <input
                                aria-label={`${item.productName} receive quantity`}
                                max={remaining}
                                min="0"
                                onChange={(e) => setReceiptInputs((curr) => ({ ...curr, [item.id]: { ...inputRow, quantity: e.target.value } }))}
                                type="number"
                                value={inputRow.quantity}
                              />
                            </td>
                            <td>
                              <input
                                aria-label={`${item.productName} receive free quantity`}
                                max={remainingFree}
                                min="0"
                                onChange={(e) => setReceiptInputs((curr) => ({ ...curr, [item.id]: { ...inputRow, freeQuantity: e.target.value } }))}
                                type="number"
                                value={inputRow.freeQuantity}
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <button className="portal-primary" disabled={Boolean(busy)} type="submit">
                  {busy === "receive" ? "Posting receipt…" : "Confirm & post goods receipt"}
                </button>
              </form>
            )}

            {detail.documents && detail.documents.length > 0 && (
              <div className="portal-stack">
                <span className="portal-kicker">ATTACHED DOCUMENTS &amp; OCR TRACE</span>
                <div className="doc-link-strip">
                  {detail.documents.map((doc) => (
                    <button className="portal-outline" key={doc.id} onClick={() => void openDocument(doc)} type="button">
                      <Eye size={14} /> View {doc.originalFilename}
                    </button>
                  ))}
                </div>
                {docPreview && (
                  <div className="rx-inline-viewer">
                    <div className="rx-preview-head">
                      <strong>{docPreview.title}</strong>
                      <button className="portal-outline" onClick={() => setDocPreview(null)} type="button">Close preview</button>
                    </div>
                    {docPreview.mimeType === "application/pdf" ? (
                      <iframe className="rx-pdf-frame" src={docPreview.url} title={docPreview.title} />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img alt={docPreview.title} className="rx-image-frame" src={docPreview.url} />
                    )}
                  </div>
                )}
              </div>
            )}

            {(detail.ocrExtractedJson || (detail.ocrCorrections && Object.keys(detail.ocrCorrections).length > 0)) && (
              <details className="ocr-trace-details">
                <summary><FileText size={14} /> View OCR extraction &amp; manual verification audit</summary>
                {detail.ocrCorrections?.verifiedAt && (
                  <p className="ocr-audit-note">
                    Verified: {new Date(detail.ocrCorrections.verifiedAt).toLocaleString("en-IN")} · Confirmed matches:{" "}
                    {detail.ocrCorrections.confirmedMatches ?? 0} / {detail.ocrCorrections.reviewedLineCount ?? detail.items.length}
                    {detail.ocrCorrections.correctedHeaderFields?.length
                      ? ` · Manual header edits: ${detail.ocrCorrections.correctedHeaderFields.join(", ")}`
                      : ""}
                  </p>
                )}
                {detail.ocrExtractedJson && <pre className="ocr-raw-pre">{detail.ocrExtractedJson}</pre>}
              </details>
            )}

            {detail.receipts.length > 0 && (
              <div>
                <span className="portal-kicker">GOODS RECEIPTS ({detail.receipts.length})</span>
                <div className="ledger-list live-ledger-list">
                  {detail.receipts.map((receipt) => (
                    <article key={receipt.id}>
                      <span>{receipt.receivedOn}</span>
                      <div>
                        <strong>{receipt.receiptNumber}</strong>
                        <small>{receipt.receivedBy}{receipt.notes ? ` · ${receipt.notes}` : ""}</small>
                      </div>
                      <em>{receipt.unitCount} units</em>
                    </article>
                  ))}
                </div>
              </div>
            )}

            {detail.stockMovements && detail.stockMovements.length > 0 && (
              <div>
                <span className="portal-kicker">LINKED STOCK LEDGER MOVEMENTS</span>
                <div className="ledger-list live-ledger-list">
                  {detail.stockMovements.map((mv) => (
                    <article key={mv.id}>
                      <span>{mv.branchName}</span>
                      <div>
                        <strong><ClipboardList size={13} /> {mv.medicineName} ({mv.batchNumber})</strong>
                        <small>Physical: {mv.physicalBefore} &rarr; {mv.physicalAfter} · Available: {mv.availableBefore} &rarr; {mv.availableAfter}</small>
                      </div>
                      <em>+{mv.quantityDelta}</em>
                    </article>
                  ))}
                </div>
              </div>
            )}

            {detail.status === "cancelled" && (
              <p className="procurement-empty">
                {detailStage === "rejected" ? "Rejected" : "Cancelled"}: {detail.rejectionReason || detail.cancellationReason}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
