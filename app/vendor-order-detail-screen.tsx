"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity, AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, CreditCard, Download, FileImage, FileText,
  MapPin, Maximize2, MessageSquare, Package, Phone, Pill, Printer, RotateCcw, Truck, User, UserCheck, X, ZoomIn, ZoomOut,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { workflowStatusLabels } from "../lib/order-workflow";
import { downloadInvoice, printInvoice } from "./invoice-client";
import { parseStoredTime } from "../lib/india-time";

type Item = {
  id: number; productName: string; batchNumber: string; expiryDate: string | null; quantity: number; unitPricePaise: number;
  gstPercent: number; lineTotalPaise: number; composition?: string; prescriptionRequired?: boolean | number;
};
type TrackingEvent = { id: number; status: string; note: string; createdAt: string; actorName: string; actorRole: string };
type OrderPrescription = { id: number; prescriptionNumber: string; documentId: number; documentName: string; status: string; reviewedAt: string | null; pharmacistName: string | null } | null;
type Order = {
  id: number; orderNumber: string; customerName: string; customerPhone: string; deliveryAddress: string;
  subtotalPaise: number; taxPaise: number; deliveryFeePaise: number; totalPaise: number;
  paymentMethod: string; paymentStatus: string; deliveryMethod: string; orderStatus: string; deliveryStatus: string;
  prescriptionId: number | null; prescriptionStatus: string; inventoryStatus: string;
  invoiceId: number | null; invoiceNumber: string | null; createdAt: string;
  items: Item[]; trackingEvents: TrackingEvent[]; prescription: OrderPrescription; nextStatuses: string[];
};
type ReviewEntry = { id: number; decision: string; decisionLabel: string; notes: string; pharmacistName: string; pharmacistRegNumber: string; reviewedAt: string };
type AuditEntry = { id: string; action: string; actionLabel: string; actorName: string; detail: string; createdAt: string };
type Rx = {
  id: number; prescriptionNumber: string; documentId: number; documentName: string; patientName: string; prescriberName: string;
  status: string; createdAt: string; reviewedAt: string | null; reviewStartedAt?: string | null; assignedPharmacistId?: number | null;
  assignedPharmacistName?: string | null; replacedCount?: number; rejectionReason: string; reviewNotes?: string | null;
  reviewHistory?: ReviewEntry[]; auditTimeline?: AuditEntry[]; linkedOrders?: { orderNumber: string }[]; orderNumbers?: string | null;
};
type Viewer = { isVerifiedPharmacist: boolean; pharmacistId: number | null; pharmacistName: string | null };
type Tab = "details" | "prescription" | "activity";
type Decision = "approved" | "clarification_required" | "rejected";

const inr = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 }).format(paise / 100);
const when = (iso: string | null | undefined) => (iso ? parseStoredTime(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }) : "");
const words = (value: string) => value.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const bytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

const RX_LABEL: Record<string, string> = { uploaded: "Prescription Review", under_review: "Prescription Review", clarification_required: "Clarification Required", approved: "Approved", rejected: "Rejected", not_required: "Not required", pending_review: "Prescription Review" };
const rxTone = (s: string) => (s === "approved" ? "ok" : s === "rejected" ? "bad" : s === "clarification_required" ? "warn" : s === "not_required" ? "neutral" : "rx");
const payTone = (s: string) => (s === "paid" ? "ok" : s === "failed" ? "bad" : s === "refunded" ? "info" : "warn");
const deliveryLabel = (s: string) => workflowStatusLabels[s] ?? words(s);

async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try { body = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { body = {}; }
  if (!response.ok) { const error = new Error(typeof body.error === "string" && body.error ? body.error : `Request failed (${response.status})`) as Error & { status: number }; error.status = response.status; throw error; }
  return body as T;
}

function Section({ icon, title, children, defaultOpen = true, right }: { icon: ReactNode; title: string; children: ReactNode; defaultOpen?: boolean; right?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return <section className={`od-card ${open ? "open" : ""}`}>
    <div className="od-card-head"><button aria-expanded={open} className="od-card-toggle" onClick={() => setOpen((v) => !v)} type="button"><span className="od-card-icon">{icon}</span><h2>{title}</h2><ChevronDown className="od-chev" size={18} /></button>{right}</div>
    {open && <div className="od-card-body">{children}</div>}
  </section>;
}

/** Fetches a prescription document through the authenticated endpoint; never uses a public URL. */
function useDocument(documentId: number | null) {
  const [state, setState] = useState<{ id: number | null; url: string; type: string; size: number; error: string; loading: boolean }>({ id: null, url: "", type: "", size: 0, error: "", loading: false });
  useEffect(() => {
    if (!documentId) return;
    let revoked = false; let objectUrl = "";
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState({ id: documentId, url: "", type: "", size: 0, error: "", loading: true });
    void (async () => {
      try {
        const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
        if (!response.ok) throw new Error(response.status === 404 ? "This document is not available." : "The document could not be loaded.");
        const blob = await response.blob();
        if (revoked) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ id: documentId, url: objectUrl, type: blob.type, size: blob.size, error: "", loading: false });
      } catch (reason) {
        if (!revoked) setState({ id: documentId, url: "", type: "", size: 0, error: reason instanceof Error ? reason.message : "The document could not be loaded.", loading: false });
      }
    })();
    return () => { revoked = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [documentId]);
  return state;
}

function DocumentViewer({ rx }: { rx: Rx }) {
  const doc = useDocument(rx.documentId);
  const [zoom, setZoom] = useState(1);
  const box = useRef<HTMLDivElement>(null);
  const isImage = doc.type.startsWith("image/");
  const isPdf = doc.type === "application/pdf";
  const fullscreen = () => { void box.current?.requestFullscreen?.(); };
  const download = () => { const a = document.createElement("a"); a.href = doc.url; a.download = rx.documentName || "prescription"; document.body.appendChild(a); a.click(); a.remove(); };
  return <div className="od-docs">
    <ul className="od-doclist" aria-label="Prescription documents">
      <li className="active"><span className="od-doc-icon">{isPdf ? <FileText size={20} /> : <FileImage size={20} />}</span>
        <span><strong>{rx.documentName || "Prescription document"}</strong><small>{doc.type ? `${isPdf ? "PDF" : doc.type.replace("image/", "").toUpperCase()} · ${bytes(doc.size)}` : doc.loading ? "Loading…" : "—"}</small></span></li>
    </ul>
    <div className="od-viewer" ref={box}>
      <div className="od-viewer-bar">
        <button aria-label="Previous document" disabled type="button"><ChevronLeft size={18} /></button><span>1 / 1</span><button aria-label="Next document" disabled type="button"><ChevronRight size={18} /></button>
        <i />
        <button aria-label="Zoom out" disabled={!isImage || zoom <= 0.5} onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))} type="button"><ZoomOut size={18} /></button>
        <span>{isImage ? `${Math.round(zoom * 100)}%` : "—"}</span>
        <button aria-label="Zoom in" disabled={!isImage || zoom >= 3} onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))} type="button"><ZoomIn size={18} /></button>
        <button aria-label="Fit to screen" disabled={!isImage} onClick={() => setZoom(1)} type="button"><RotateCcw size={18} /></button>
        <button aria-label="Full screen" disabled={!doc.url} onClick={fullscreen} type="button"><Maximize2 size={18} /></button>
        <button aria-label="Download document" disabled={!doc.url} onClick={download} type="button"><Download size={18} /></button>
      </div>
      <div className="od-viewer-stage">
        {doc.loading ? <div aria-busy="true" className="vd-skeleton" />
          : doc.error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {doc.error}</div>
            : isImage ? <div className="od-img-wrap"><img alt={`Prescription ${rx.prescriptionNumber}`} src={doc.url} style={{ transform: `scale(${zoom})` }} /></div>
              : isPdf ? <object aria-label="Prescription PDF" data={doc.url} type="application/pdf"><p>Your browser cannot show this PDF. Use Download.</p></object>
                : <div className="vd-state">This file type cannot be previewed. Use Download.</div>}
      </div>
    </div>
  </div>;
}

function Timeline({ rx }: { rx: Rx }) {
  const decided = ["approved", "clarification_required", "rejected"].includes(rx.status);
  const reviewing = rx.status === "under_review" || decided;
  const decisionLabel = rx.status === "approved" ? "Approved" : rx.status === "rejected" ? "Rejected" : rx.status === "clarification_required" ? "Clarification Required" : "Decision Pending";
  return <>
    <ol className="od-timeline">
      <li className="done"><span className="dot"><Check size={16} /></span><strong>Uploaded</strong><small>{when(rx.createdAt)}</small></li>
      <li className={reviewing ? (decided ? "done" : "current") : ""}><span className="dot">{reviewing && decided ? <Check size={16} /> : null}</span><strong>Under Review</strong><small>{rx.reviewStartedAt ? when(rx.reviewStartedAt) : "Not started"}</small></li>
      <li className={decided ? `done ${rxTone(rx.status)}` : ""}><span className="dot">{decided ? (rx.status === "rejected" ? <X size={16} /> : <Check size={16} />) : null}</span><strong>{decisionLabel}</strong><small>{decided ? when(rx.reviewedAt) : ""}</small></li>
    </ol>
    <div className="od-assign">
      <span><UserCheck size={18} /> Assigned To<strong>{rx.assignedPharmacistName || "Not assigned yet"}</strong></span>
      <span><Clock size={18} /> Review Started<strong>{rx.reviewStartedAt ? when(rx.reviewStartedAt) : "—"}</strong></span>
    </div>
    {rx.replacedCount ? <p className="od-note">Document replaced {rx.replacedCount} time{rx.replacedCount === 1 ? "" : "s"} by the customer. The current document is shown.</p> : null}
  </>;
}

export function VendorOrderDetailScreen({ orderId, initialTab = "details", onBack }: { orderId: number; initialTab?: "details" | "prescription"; onBack: () => void }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [order, setOrder] = useState<Order | null>(null);
  const [rxList, setRxList] = useState<Rx[]>([]);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [rxNote, setRxNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [confirm, setConfirm] = useState<{ rx: Rx; decision: Decision } | null>(null);
  const [fulfilNote, setFulfilNote] = useState("");
  const [codConfirmed, setCodConfirmed] = useState(false);
  const submitting = useRef(false);

  const load = useCallback(async () => {
    try {
      const result = await readJson<{ order: Order }>(await authenticatedFetch(`/api/vendor/orders/${orderId}`, { cache: "no-store" }));
      setOrder(result.order); setError(null);
      if (result.order.prescriptionId) {
        try {
          const rxResult = await readJson<{ prescriptions: Rx[]; viewer: Viewer }>(await authenticatedFetch(`/api/prescriptions?orderNumber=${encodeURIComponent(result.order.orderNumber)}`, { cache: "no-store" }));
          const mine = rxResult.prescriptions.filter((rx) => rx.linkedOrders?.some((o) => o.orderNumber === result.order.orderNumber) || (rx.orderNumbers ?? "").split(",").map((s) => s.trim()).includes(result.order.orderNumber) || rx.id === result.order.prescriptionId);
          setRxList(mine); setViewer(rxResult.viewer); setRxNote("");
        } catch (reason) {
          const p = result.order.prescription;
          setRxList(p ? [{ id: p.id, prescriptionNumber: p.prescriptionNumber, documentId: p.documentId, documentName: p.documentName, patientName: "", prescriberName: "", status: p.status, createdAt: result.order.createdAt, reviewedAt: p.reviewedAt, assignedPharmacistName: p.pharmacistName, rejectionReason: "" }] : []);
          setViewer(null);
          setRxNote((reason as { status?: number }).status === 403 ? "Your role cannot open the prescription review queue, so review actions and history are hidden." : "Prescription review details could not be loaded.");
        }
      } else { setRxList([]); setViewer(null); }
    } catch (reason) {
      setError({ status: (reason as { status?: number }).status ?? 0, message: reason instanceof Error ? reason.message : "Order could not be loaded" });
    } finally { setLoading(false); }
  }, [orderId]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setLoading(true); void load(); }, [load]);

  const act = async (run: () => Promise<void>, success: string) => {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setActionError(""); setMessage("");
    try { await run(); setMessage(success); await load(); }
    catch (reason) { setActionError(reason instanceof Error ? reason.message : "The action could not be completed"); await load(); }
    finally { submitting.current = false; setBusy(false); }
  };

  const startReview = (rx: Rx) => act(async () => { await readJson(await authenticatedFetch(`/api/prescriptions/${rx.id}/review`, { method: "POST", body: JSON.stringify({ action: "start_review" }) })); }, "Review started. You are now the assigned pharmacist.");
  const decide = (rx: Rx, decision: Decision) => {
    const text = (notes[rx.id] ?? "").trim();
    return act(async () => { await readJson(await authenticatedFetch(`/api/prescriptions/${rx.id}/review`, { method: "POST", body: JSON.stringify({ decision, notes: text, items: [] }) })); setNotes((n) => ({ ...n, [rx.id]: "" })); },
      decision === "approved" ? "Prescription approved." : decision === "rejected" ? "Prescription rejected." : "Clarification requested from the customer.");
  };
  const updateFulfilment = (status: string) => {
    if (!order) return;
    if (status === "delivery_failed" && fulfilNote.trim().length < 5) { setActionError("Write why the delivery could not be made in the note box."); return; }
    // A paid online order is cancelled through the refund, which returns the money and the stock together.
    if (order.deliveryStatus === "delivery_failed" && status === "cancelled" && order.paymentMethod === "online" && order.paymentStatus === "paid") {
      if (fulfilNote.trim().length < 5) { setActionError("Write a cancellation reason in the note box."); return; }
      return act(async () => {
        await readJson(await authenticatedFetch("/api/payments/razorpay/refund", { method: "POST", body: JSON.stringify({ orderId: order.id, reason: fulfilNote.trim() }) }));
        setFulfilNote("");
      }, "Refund started and order cancelled.");
    }
    const cod = order.paymentMethod === "cod" && status === "delivered";
    if (cod && !codConfirmed) { setActionError(`Confirm exact COD cash receipt of ${inr(order.totalPaise)} before marking delivered.`); return; }
    return act(async () => {
      await readJson(await authenticatedFetch(`/api/orders/${order.id}/tracking`, { method: "POST", body: JSON.stringify({ status, ...(cod ? { codConfirmation: { confirmedCollected: true, collectedAmountPaise: order.totalPaise } } : {}), note: fulfilNote.trim() || `Order ${deliveryLabel(status).toLowerCase()}` }) }));
      setFulfilNote(""); setCodConfirmed(false);
    }, `Order updated to ${deliveryLabel(status).toLowerCase()}.`);
  };
  const invoice = (kind: "pdf" | "print") => { if (!order?.invoiceId) return; const endpoint = `/api/vendor/invoices/${order.invoiceId}`; void act(async () => { if (kind === "pdf") await downloadInvoice(endpoint); else await printInvoice(endpoint); }, ""); };

  const activity = useMemo(() => {
    const rows: { key: string; at: string; action: string; by: string; note: string }[] = [];
    rxList.forEach((rx) => {
      (rx.auditTimeline ?? []).forEach((e) => rows.push({ key: `a${rx.id}-${e.id}`, at: e.createdAt, action: e.actionLabel, by: e.actorName, note: "" }));
      (rx.reviewHistory ?? []).forEach((e) => rows.push({ key: `r${rx.id}-${e.id}`, at: e.reviewedAt, action: e.decisionLabel || words(e.decision), by: `${e.pharmacistName}${e.pharmacistRegNumber ? ` (${e.pharmacistRegNumber})` : ""}`, note: e.notes }));
    });
    (order?.trackingEvents ?? []).forEach((e) => rows.push({ key: `t${e.id}`, at: e.createdAt, action: deliveryLabel(e.status), by: e.actorName, note: e.note }));
    return rows.sort((a, b) => parseStoredTime(a.at).getTime() - parseStoredTime(b.at).getTime());
  }, [rxList, order]);

  if (loading && !order) return <div aria-busy="true" className="vd-skeleton od-skeleton" />;
  if (error || !order) return <div className="od-wrap"><div className="vd-state error" role="alert"><AlertTriangle size={16} />
    {error?.status === 404 ? "Order not found." : error?.status === 401 || error?.status === 403 ? "You do not have permission to view this order." : error?.message ?? "Order could not be loaded."}
    <button onClick={onBack} type="button">Back to Orders</button></div></div>;

  const headRx = rxList[0]?.status ?? order.prescriptionStatus;
  const requiresRx = order.items.some((i) => Boolean(i.prescriptionRequired));
  const needsConfirm = confirm && (confirm.decision !== "approved");
  const confirmNotes = confirm ? (notes[confirm.rx.id] ?? "").trim() : "";

  return <div className="od-wrap">
    <nav aria-label="Breadcrumb" className="od-crumbs"><button aria-label="Back" onClick={onBack} type="button"><ArrowLeft size={18} /></button>
      <button onClick={onBack} type="button">Orders</button><ChevronRight size={14} /><button onClick={onBack} type="button">Online Orders</button><ChevronRight size={14} /><span>{order.orderNumber}</span></nav>

    <div className="od-head">
      <div>
        <h1>Order Details <span className="od-id">{order.orderNumber}</span>{order.prescriptionId && <span className={`vo-pill ${rxTone(headRx)}`}><Pill size={14} /> {RX_LABEL[headRx] ?? words(headRx)}</span>}</h1>
        <p>View order information, prescription and take review action.</p>
      </div>
      <div className="od-head-actions">
        {order.invoiceId && <><button className="vo-btn" disabled={busy} onClick={() => invoice("print")} type="button"><Printer size={18} /> Print</button>
          <button className="vo-btn" disabled={busy} onClick={() => invoice("pdf")} type="button"><Download size={18} /> Download Invoice</button></>}
        <button className="vo-btn" onClick={onBack} type="button"><ArrowLeft size={18} /> Back to Orders</button>
      </div>
    </div>

    {(message || actionError) && <div className={`vd-state ${actionError ? "error" : ""} od-flash`} role={actionError ? "alert" : "status"}>{actionError || message}</div>}

    <div className="od-tabs" role="tablist">
      {([["details", "Order Details"], ["prescription", `Prescription${rxList.length ? ` (${rxList.length})` : ""}`], ["activity", "Activity"]] as [Tab, string][]).map(([key, label]) =>
        <button aria-selected={tab === key} className={tab === key ? "active" : ""} key={key} onClick={() => setTab(key)} role="tab" type="button">{label}</button>)}
    </div>

    {tab === "details" && <div className="od-grid">
      <div className="od-col">
        <Section icon={<User size={20} />} title="Customer Information">
          <p className="od-name">{order.customerName || "Customer"}</p>
          {order.customerPhone && <p className="od-line"><Phone size={16} /> {order.customerPhone}</p>}
          {order.deliveryAddress ? <p className="od-line"><MapPin size={16} /> {order.deliveryAddress}</p> : <p className="od-line muted">No delivery address recorded (pickup or counter order).</p>}
        </Section>
        <Section icon={<Package size={20} />} title={`Order Items (${order.items.length})`}>
          {order.items.length ? <div className="od-items-wrap"><table className="od-items"><thead><tr><th>#</th><th>Medicine / Composition</th><th>Qty</th><th className="num">Price</th><th className="num">Total</th></tr></thead>
            <tbody>{order.items.map((item, i) => <tr key={item.id}>
              <td data-label="#">{i + 1}</td>
              <td data-label="Medicine"><strong>{item.productName}</strong>{item.composition ? <small>{item.composition}</small> : null}<small>Batch {item.batchNumber}{item.expiryDate ? ` · Exp ${item.expiryDate}` : ""}</small>
                {Boolean(item.prescriptionRequired) ? <span className="od-rxreq"><Pill size={12} /> Rx Required</span> : <span className="od-otc">OTC</span>}</td>
              <td data-label="Qty">{item.quantity}</td><td className="num" data-label="Price">{inr(item.unitPricePaise)}</td><td className="num" data-label="Total">{inr(item.lineTotalPaise)}</td>
            </tr>)}</tbody></table></div> : <p className="od-line muted">No items recorded.</p>}
        </Section>
      </div>
      <div className="od-col">
        <Section icon={<Package size={20} />} title="Order Summary">
          <dl className="od-summary">
            <div><dt>Order ID</dt><dd>{order.orderNumber}</dd></div>
            <div><dt>Order Date</dt><dd>{when(order.createdAt)}</dd></div>
            <div><dt>Order Type</dt><dd><span className="vo-pill info small">Online Order</span></dd></div>
            <div><dt>Order Amount</dt><dd><strong>{inr(order.totalPaise)}</strong></dd></div>
          </dl>
          <dl className="od-states">
            <div><dt><CreditCard size={16} /> Payment Status</dt><dd><span className={`vo-pill ${payTone(order.paymentStatus)}`}>{words(order.paymentStatus)} ({order.paymentMethod === "cod" ? "COD" : "Online"})</span></dd></div>
            <div><dt><Truck size={16} /> Delivery Status</dt><dd><span className="vo-pill neutral">{deliveryLabel(order.deliveryStatus)}</span></dd></div>
            <div><dt><Pill size={16} /> Prescription Status</dt><dd>{order.prescriptionId ? <span className={`vo-pill ${rxTone(order.prescriptionStatus)}`}>{RX_LABEL[order.prescriptionStatus] ?? words(order.prescriptionStatus)}</span> : <span className="od-line muted">{requiresRx ? "Required, none attached" : "Not required"}</span>}</dd></div>
          </dl>
          <p className="od-note"><AlertTriangle size={14} /> Prescription decision is separate from payment and delivery status.</p>
          <dl className="od-money"><div><dt>Subtotal</dt><dd>{inr(order.subtotalPaise)}</dd></div><div><dt>GST</dt><dd>{inr(order.taxPaise)}</dd></div><div><dt>Delivery fee</dt><dd>{inr(order.deliveryFeePaise)}</dd></div><div className="total"><dt>Total</dt><dd>{inr(order.totalPaise)}</dd></div></dl>
        </Section>
        <Section icon={<Truck size={20} />} title="Fulfilment">
          {order.nextStatuses.length ? <>
            {order.paymentMethod === "cod" && order.nextStatuses.includes("delivered") && <label className="od-check"><input checked={codConfirmed} onChange={(e) => setCodConfirmed(e.target.checked)} type="checkbox" /> <span>Confirm exact COD cash collected: <strong>{inr(order.totalPaise)}</strong> (full amount only)</span></label>}
            <input aria-label="Action note" className="od-input" maxLength={300} onChange={(e) => setFulfilNote(e.target.value)} placeholder="Action note (a cancellation reason needs at least 5 characters)" value={fulfilNote} />
            {order.deliveryStatus === "delivery_failed" && <p className="od-note" role="status"><AlertTriangle size={14} /> The delivery could not be made. Use these only after the parcel is back at your pharmacy.</p>}
            <div className="od-actions">{order.nextStatuses.map((status) => <button className={status === "cancelled" || status === "delivery_failed" ? "od-btn danger" : "od-btn primary"} disabled={busy} key={status} onClick={() => updateFulfilment(status)} type="button">{order.deliveryStatus === "delivery_failed" ? (status === "cancelled" ? "Parcel is back: cancel order" : "Parcel is back: send again") : status === "delivery_failed" ? "Couldn't deliver" : deliveryLabel(status)}</button>)}</div>
          </> : <p className="od-line muted">{order.prescriptionId && ["uploaded", "pending_review", "under_review", "clarification_required"].includes(order.prescriptionStatus) ? "Fulfilment is on hold until the prescription is approved." : "No further fulfilment actions are available for this order."}</p>}
          <p className="od-note">Stock reservation: {words(order.inventoryStatus)}</p>
        </Section>
      </div>
    </div>}

    {tab === "prescription" && <div className="od-stack">
      {rxNote && <div className="vd-state" role="status">{rxNote}</div>}
      {!rxList.length && <div className="vd-state"><Pill size={20} /> {requiresRx ? "This order needs a prescription but none is attached yet." : "No prescription is attached to this order (OTC)."}</div>}
      {rxList.map((rx) => {
        const final = ["approved", "rejected"].includes(rx.status);
        const mine = viewer?.pharmacistId != null && rx.assignedPharmacistId === viewer.pharmacistId;
        const note = notes[rx.id] ?? "";
        return <div className="od-rx" key={rx.id}>
          <div className="od-rx-title"><h2>Prescription {rx.prescriptionNumber}</h2><span className={`vo-pill ${rxTone(rx.status)}`}>{RX_LABEL[rx.status] ?? words(rx.status)}</span></div>
          <div className="od-grid">
            <Section icon={<FileText size={20} />} title="Prescription Documents (1)"><DocumentViewer key={rx.documentId} rx={rx} /></Section>
            <div className="od-col">
              <Section icon={<UserCheck size={20} />} title="Prescription Review Status"><Timeline rx={rx} />
                {rx.rejectionReason && rx.status !== "approved" ? <p className="od-note"><AlertTriangle size={14} /> Reason recorded: {rx.rejectionReason}</p> : null}</Section>
              <Section icon={<FileText size={20} />} title="Review Action (Prescription)">
                {!viewer ? <p className="od-line muted">{rxNote || "Review actions are not available for your role."}</p>
                  : !viewer.isVerifiedPharmacist ? <p className="od-line muted">Only an active, verified pharmacist registration can review prescriptions. Your account does not have one, so decisions are disabled.</p>
                    : final ? <p className="od-line">This prescription has been {rx.status}. No further decision can be recorded.</p>
                      : rx.status === "clarification_required" ? <p className="od-line">Waiting for the customer to upload a clearer copy. Review resumes when it is resubmitted.</p>
                        : rx.status === "uploaded" ? <><p className="od-line muted">Starting the review assigns this prescription to you.</p><button className="od-btn primary" disabled={busy} onClick={() => void startReview(rx)} type="button"><UserCheck size={18} /> Start Review</button></>
                          : !mine ? <p className="od-line muted">Under review by {rx.assignedPharmacistName || "another pharmacist"}. Only the assigned pharmacist can record a decision.</p>
                            : <>
                              <label className="od-label" htmlFor={`notes-${rx.id}`}>Review Notes <em>*</em><span> (required for clarification or rejection, min 5 characters)</span></label>
                              <textarea className="od-textarea" id={`notes-${rx.id}`} maxLength={500} onChange={(e) => setNotes((n) => ({ ...n, [rx.id]: e.target.value }))} placeholder="Add review notes, reason for clarification or rejection..." rows={4} value={note} />
                              <div className="od-count">{note.length} / 500</div>
                              <div className="od-actions three">
                                <button className="od-btn primary" disabled={busy} onClick={() => setConfirm({ rx, decision: "approved" })} type="button"><Check size={18} /> Approve Prescription</button>
                                <button className="od-btn amber" disabled={busy || note.trim().length < 5} onClick={() => setConfirm({ rx, decision: "clarification_required" })} type="button"><MessageSquare size={18} /> Request Clarification</button>
                                <button className="od-btn danger" disabled={busy || note.trim().length < 5} onClick={() => setConfirm({ rx, decision: "rejected" })} type="button"><X size={18} /> Reject Prescription</button>
                              </div></>}
              </Section>
            </div>
          </div>
        </div>;
      })}
    </div>}

    {tab === "activity" && <Section icon={<Activity size={20} />} title="Activity">
      {activity.length ? <div className="od-items-wrap"><table className="od-items od-activity"><thead><tr><th>Date &amp; Time</th><th>Action</th><th>By</th><th>Notes</th></tr></thead>
        <tbody>{activity.map((row) => <tr key={row.key}><td data-label="Date">{when(row.at)}</td><td data-label="Action">{row.action}</td><td data-label="By">{row.by}</td><td data-label="Notes">{row.note || "—"}</td></tr>)}</tbody></table></div>
        : <p className="od-line muted">No activity recorded yet.</p>}
    </Section>}

    {confirm && <div className="vs-sheet-backdrop od-modal-backdrop" onClick={() => !busy && setConfirm(null)}>
      <div aria-labelledby="od-confirm-title" aria-modal="true" className="od-modal" onClick={(e) => e.stopPropagation()} role="dialog">
        <h2 id="od-confirm-title">{confirm.decision === "approved" ? "Approve this prescription?" : confirm.decision === "rejected" ? "Reject this prescription?" : "Request clarification?"}</h2>
        <p>Prescription {confirm.rx.prescriptionNumber} for order {order.orderNumber}. This clinical decision is recorded with your pharmacist registration and cannot be changed afterwards.</p>
        {needsConfirm && <blockquote>{confirmNotes}</blockquote>}
        {confirm.decision === "rejected" && <p className="od-note"><AlertTriangle size={14} /> Rejecting follows the existing workflow: the order is held or cancelled and reserved stock is released by the system.</p>}
        <div className="od-actions"><button className="od-btn" disabled={busy} onClick={() => setConfirm(null)} type="button">Cancel</button>
          <button className={`od-btn ${confirm.decision === "rejected" ? "danger" : confirm.decision === "approved" ? "primary" : "amber"}`} disabled={busy} onClick={() => { const c = confirm; setConfirm(null); void decide(c.rx, c.decision); }} type="button">
            {confirm.decision === "approved" ? "Confirm approval" : confirm.decision === "rejected" ? "Confirm rejection" : "Send clarification request"}</button></div>
      </div>
    </div>}
  </div>;
}
