"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Copy,
  CreditCard,
  Download,
  Eye,
  HelpCircle,
  Home as HomeIcon,
  Info,
  LayoutGrid,
  MapPin,
  Package,
  Pill,
  RefreshCw,
  Search,
  ShoppingCart,
  Truck,
  UserRound,
  X,
  XCircle,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { authenticatedFetch, getAuthClient } from "./marketplace-client";
import { downloadInvoice } from "./invoice-client";
import { STOREFRONT_CATEGORY_QUERIES } from "../lib/storefront-navigation";
import { workflowStatusLabels } from "../lib/order-workflow";
import { loadStoredCustomerCart, loadStoredCustomerPincode } from "../lib/customer-cart";
import { MedicineSearchInput } from "./medicine-search-input";

type Item = { id: number; productName: string; batchNumber: string; quantity: number; unitPricePaise: number; gstPercent: number; taxablePaise: number; lineTotalPaise: number; prescriptionRequired: boolean };
type TrackEvent = { id: number; status: string; note: string; createdAt: string; actorName: string; actorRole: string };
type Order = {
  id: number; orderNumber: string; businessName: string; subtotalPaise: number; taxPaise: number; deliveryFeePaise: number; totalPaise: number;
  paymentMethod: string; paymentStatus: string; deliveryMethod: string; orderStatus: string; deliveryStatus: string;
  prescriptionId: number | null; prescriptionStatus: string; deliveryAddress: string; invoiceId: number | null; invoiceNumber: string | null;
  providerPaymentId: string; createdAt: string; updatedAt: string; canCancel: boolean;
  invoice: { id: number | null; available: boolean; number: string | null };
  refund: null | { amountPaise: number; status: string };
  totalRefundedPaise?: number;
  items: Item[]; trackingEvents: TrackEvent[];
};
type RxLite = { id: number; documentId: number; documentName: string; prescriptionNumber: string; status: string; reviewedAt?: string | null; rejectionReason?: string; reviewNotes?: string | null };

const REFRESH_MS = 60_000;
const money = (p: number) => `₹${(p / 100).toFixed(2)}`;
const dt = (v?: string | null) => {
  if (!v) return "";
  const d = new Date(v.includes("T") || v.endsWith("Z") ? v : `${v.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};
const isPdf = (n: string, t = "") => t === "application/pdf" || /\.pdf$/i.test(n);

function firstEventTime(events: TrackEvent[], statuses: string[]) {
  return events.filter((e) => statuses.includes(e.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]?.createdAt ?? "";
}

function buildTimeline(o: Order) {
  const pickup = o.deliveryMethod === "pickup";
  const reviewing = ["pending_review", "under_review", "uploaded", "clarification_required"].includes(o.prescriptionStatus);
  const ds = o.deliveryStatus;
  // Number of finished steps, from the status meanings in the existing workflow (placed is always finished).
  const completed = ds === "delivered" ? 5 : ds === "ready_for_pickup" && pickup ? 4 : ["assigned", "picked_up", "out_for_delivery", "delivery_failed", "ready_for_pickup"].includes(ds) ? 3 : ds === "packed" ? 3 : ds === "confirmed" ? 2 : 1;
  const ts = (statuses: string[]) => dt(firstEventTime(o.trackingEvents, statuses));
  const defs = [
    { label: "Order Placed", done: dt(o.createdAt), active: "" },
    { label: "Processing", done: ts(["confirmed"]) || "Completed", active: reviewing ? "(Pharmacist review)" : o.prescriptionStatus === "rejected" ? "Prescription rejected" : "Awaiting pharmacy" },
    { label: "Packed", done: ts(["packed"]) || "Completed", active: "In progress" },
    { label: pickup ? "Ready for Pickup" : "Out for Delivery", done: ts(["ready_for_pickup", "assigned", "picked_up", "out_for_delivery"]) || "Completed", active: ds === "delivery_failed" ? "Delivery failed. The pharmacy will contact you" : ds === "ready_for_pickup" && !pickup ? "Awaiting rider" : "In progress" },
    { label: pickup ? "Collected" : "Delivered", done: ts(["delivered"]) || "Completed", active: "In progress" },
  ];
  return defs.map((d, i) => {
    const state = i < completed ? "done" : i === completed ? "active" : "todo";
    return { label: d.label, state, sub: state === "done" ? d.done : state === "active" ? d.active : "Next" };
  });
}

export function OrderConfirmationClient({ orderId, justPlaced }: { orderId: number; justPlaced: boolean }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const [identity, setIdentity] = useState<{ name: string; phone: string } | null>(null);
  const [cartCount, setCartCount] = useState(0);
  const [pincode, setPincode] = useState("");
  const [headerQuery, setHeaderQuery] = useState("");
  const [order, setOrder] = useState<Order | null>(null);
  const [rx, setRx] = useState<RxLite | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [copied, setCopied] = useState(false);
  const [busyInvoice, setBusyInvoice] = useState(false);
  const [open, setOpen] = useState({ timeline: true, track: false });
  const [viewer, setViewer] = useState<{ url: string; name: string; pdf: boolean } | null>(null);
  const inflight = useRef(false);

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    /* eslint-disable react-hooks/set-state-in-effect */
    setCartCount(loadStoredCustomerCart().reduce((s, l) => s + l.quantity, 0));
    setPincode(loadStoredCustomerPincode());
    /* eslint-enable react-hooks/set-state-in-effect */
    void getAuthClient().then(async (client) => {
      if (!client || !active) { setReady(true); return; }
      const apply = (s: { user: { email?: string | null; user_metadata?: Record<string, unknown> } } | null) => {
        if (!active) return;
        setSignedIn(Boolean(s));
        if (!s) { setAccountLabel(null); return; }
        const m = s.user.user_metadata ?? {};
        setAccountLabel((m.name as string) || (m.owner_name as string) || s.user.email?.split("@")[0] || "Account");
      };
      const { data: { session } } = await client.auth.getSession();
      apply(session);
      const { data: sub } = client.auth.onAuthStateChange((_e, s) => apply(s));
      unsub = () => sub.subscription.unsubscribe();
      if (active) setReady(true);
    });
    return () => { active = false; unsub?.(); };
  }, []);

  const load = useCallback(async (manual = false) => {
    if (inflight.current || orderId < 1) return;
    inflight.current = true;
    if (manual) setRefreshing(true);
    try {
      const res = await authenticatedFetch(`/api/customer/orders/${orderId}`, { cache: "no-store" });
      if (res.status === 404) { setNotFound(true); return; }
      const body = (await res.json()) as { order?: Order; error?: string };
      if (!res.ok || !body.order) throw new Error(body.error || "Your order could not be loaded.");
      setOrder(body.order);
      setError(""); setNotFound(false); setUpdatedAt(new Date());
      if (body.order.prescriptionId) {
        const rr = await authenticatedFetch("/api/prescriptions", { cache: "no-store" });
        if (rr.ok) setRx(((await rr.json()) as { prescriptions?: RxLite[] }).prescriptions?.find((p) => p.id === body.order!.prescriptionId) ?? null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your order could not be loaded.");
    } finally {
      inflight.current = false;
      setLoading(false); setRefreshing(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (!ready) return;
    if (!signedIn) { // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(false); return; }
    void load();
    void authenticatedFetch("/api/customer/addresses", { cache: "no-store" }).then(async (r) => {
      if (r.ok) setIdentity(((await r.json()) as { identity?: { name: string; phone: string } }).identity ?? null);
    }).catch(() => undefined);
  }, [ready, signedIn, load]);

  const active = Boolean(order && !["delivered", "cancelled"].includes(order.deliveryStatus) && !["completed", "cancelled"].includes(order.orderStatus));
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [active, load]);
  useEffect(() => () => { if (viewer?.url) URL.revokeObjectURL(viewer.url); }, [viewer?.url]);

  const copyId = async () => {
    if (!order) return;
    try { await navigator.clipboard.writeText(order.orderNumber); setCopied(true); window.setTimeout(() => setCopied(false), 1800); }
    catch { setError("Copy isn't available in this browser. Select the order number to copy it."); }
  };
  const getInvoice = async () => {
    if (!order?.invoice.id) return;
    setBusyInvoice(true); setError("");
    try { await downloadInvoice(`/api/customer/invoices/${order.invoice.id}`); }
    catch (e) { setError(e instanceof Error ? e.message : "The GST invoice is unavailable."); }
    finally { setBusyInvoice(false); }
  };
  const viewRx = async () => {
    if (!rx) return;
    setError("");
    try {
      const res = await authenticatedFetch(`/api/documents/${rx.documentId}`, { cache: "no-store" });
      if (!res.ok) throw new Error("This document could not be opened.");
      const blob = await res.blob();
      setViewer({ url: URL.createObjectURL(blob), name: rx.documentName, pdf: isPdf(rx.documentName, blob.type) });
    } catch (e) { setError(e instanceof Error ? e.message : "This document could not be opened."); }
  };

  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");
  const cancelled = Boolean(order && (order.orderStatus === "cancelled" || order.deliveryStatus === "cancelled"));
  const timeline = order && !cancelled ? buildTimeline(order) : [];
  const cod = order?.paymentMethod === "cod";
  const rxState = order?.prescriptionStatus ?? "not_required";
  const rxApproved = rxState === "approved";
  const rxRejected = rxState === "rejected";
  const rxClarify = rxState === "clarification_required";
  const mrpTotal = order ? order.items.reduce((s, i) => s + i.quantity * i.unitPricePaise, 0) : 0;
  const payLabel = !order ? "" : order.paymentStatus === "paid" ? "Paid" : order.paymentStatus === "cod_due" ? "Payment due on delivery" : order.paymentStatus === "refunded" ? "Refunded" : order.paymentStatus === "failed" ? "Payment failed" : "Payment pending";
  const payTone = order?.paymentStatus === "paid" ? "ok" : order?.paymentStatus === "failed" ? "bad" : "wait";

  return (
    <main className="site-shell mb-home md-page co-page oc-page">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={cartCount}
        deliveryLabel={pincode ? `PIN ${pincode}` : undefined}
        onDeliveryClick={() => router.push("/cart")}
        onSearchQueryChange={setHeaderQuery}
        onSearchSubmit={() => goSearch(headerQuery)}
        onSelectCategory={(label) => goSearch(STOREFRONT_CATEGORY_QUERIES[label] ?? label)}
        onSignOut={() => { void getAuthClient().then((c) => c?.auth.signOut()); }}
        searchQuery={headerQuery}
      />
      <div className="content-section md-wrap">
        <form className="sr-mobile-search" onSubmit={(e) => { e.preventDefault(); goSearch(headerQuery); }} role="search">
          <Search size={18} />
          <MedicineSearchInput aria-label="Search medicines" onChange={(e) => setHeaderQuery(e.target.value)} placeholder="Search medicines, brands..." value={headerQuery} />
          <button aria-label="Search" type="submit"><Search size={18} /></button>
        </form>
        <nav className="sr-crumbs md-crumbs" aria-label="Breadcrumb">
          <Link className="sr-crumb-home" href="/"><HomeIcon size={16} /> Home</Link>
          <ChevronRight size={14} /><Link href="/customer?section=history">Orders</Link>
          <ChevronRight size={14} /><span aria-current="page">Order Confirmation</span>
        </nav>

        {ready && !signedIn && <div className="sr-state pu-gate"><strong>Sign in to see your order</strong><p>Orders are private to your account.</p><Link className="ct-btn primary" href="/customer">Sign in or register</Link></div>}
        {error && <div className="recovery-error pu-alert" role="alert"><AlertTriangle size={18} /><span>{error} <button className="pu-link" onClick={() => void load(true)} type="button">Retry</button></span></div>}
        {signedIn && loading && <div className="alt-skel" aria-busy="true"><div /><div /></div>}
        {(notFound || orderId === -1) && <div className="sr-state"><strong>Order not found</strong><p>This order doesn’t exist or isn’t on your account.</p><Link className="ct-btn primary" href="/customer?section=history">View my orders</Link></div>}

        {order && (
          <>
            <header className="oc-hero">
              <span className={`oc-check ${cancelled ? "bad" : ""}`}>{cancelled ? <XCircle size={44} /> : <CheckCircle2 size={44} />}</span>
              <div className="oc-hero-text">
                <h1>{cancelled ? "Order Cancelled" : justPlaced ? "Order Placed Successfully!" : "Order Details"}</h1>
                <p>{cancelled ? "This order was cancelled." : justPlaced ? "Thank you for shopping with Medby. Your order has been placed and is being processed." : `Placed with ${order.businessName}.`}</p>
              </div>
              <div className="oc-idcard">
                <Package size={30} strokeWidth={1.5} />
                <div><small>Order ID</small><strong>{order.orderNumber}</strong></div>
                <button className="oc-copy" onClick={() => void copyId()} type="button">{copied ? <><Check size={15} /> Copied</> : <><Copy size={15} /> Copy</>}</button>
                <div className="oc-placed"><small>Placed on</small><strong>{dt(order.createdAt)}</strong></div>
              </div>
            </header>

            <div className="oc-layout">
              <div className="oc-main">
                <section className="co-card oc-card">
                  <button aria-expanded={open.timeline} className="oc-head" onClick={() => setOpen((o) => ({ ...o, timeline: !o.timeline }))} type="button"><Truck size={22} /> Order Status &amp; Tracking<span className="oc-head-actions"><RefreshCw className={refreshing ? "spin" : ""} onClick={(e) => { e.stopPropagation(); void load(true); }} size={16} /><small>{updatedAt ? updatedAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : ""}</small></span><ChevronDown className={open.timeline ? "open" : ""} size={18} /></button>
                  <div className={`oc-tlwrap ${open.timeline ? "open" : ""}`}>
                    {cancelled ? (
                      <div className="oc-exc"><XCircle size={22} /><div><strong>Order cancelled</strong><p>{order.trackingEvents.filter((e) => e.status === "cancelled").slice(-1)[0]?.note || "No further fulfilment will happen for this order."}</p>{order.paymentStatus === "refunded" || order.refund ? <p>Refund: {order.refund ? `${money(order.refund.amountPaise)} (${order.refund.status})` : "refunded"}.</p> : null}</div></div>
                    ) : (
                      <ol aria-label="Order progress" className="oc-timeline">
                        {timeline.map((s, i) => (
                          <li className={`oc-step ${s.state}`} key={s.label}>
                            <span className="oc-dot">{s.state === "done" ? <Check size={18} strokeWidth={3} /> : s.state === "active" ? <i /> : null}</span>
                            <strong>{s.label}</strong><small>{s.sub}</small>
                            {i < timeline.length - 1 && <b className="oc-line" />}
                          </li>
                        ))}
                      </ol>
                    )}
                    {order.prescriptionId || rxState !== "not_required" ? (
                      <div className={`oc-rx ${rxRejected ? "bad" : rxClarify ? "info" : rxApproved ? "ok" : "wait"}`}>
                        <span className="oc-rxmark">Rx</span>
                        <div>
                          <strong>Prescription Verification</strong>
                          <p>{rxApproved ? "Your prescription has been approved by the pharmacist." : rxRejected ? `Your prescription was rejected${rx?.rejectionReason ? `: ${rx.rejectionReason}` : "."}` : rxClarify ? `The pharmacist needs a clearer copy${rx?.reviewNotes ? `: ${rx.reviewNotes}` : "."}` : "Your prescription is waiting for pharmacist verification. The order is not processed until it is approved."}</p>
                          {rxApproved && rx?.reviewedAt && <small>Approved on {dt(rx.reviewedAt)}</small>}
                        </div>
                        <span className="oc-rxlinks">{rx && <button className="pu-link" onClick={() => void viewRx()} type="button"><Eye size={14} /> View Prescription</button>}{order.prescriptionId && <Link className="pu-link" href={`/prescription-status/${order.prescriptionId}`}>Review status</Link>}</span>
                      </div>
                    ) : null}
                  </div>
                </section>

                <section className="co-card oc-card">
                  <h2 className="oc-h"><Package size={22} /> Order Items <small>({order.items.reduce((s, i) => s + i.quantity, 0)})</small></h2>
                  <ul className="oc-items">
                    {order.items.map((i) => (
                      <li key={i.id}>
                        <span className="rv-img"><Pill size={24} strokeWidth={1.4} /></span>
                        <div><strong>{i.productName}</strong>{i.prescriptionRequired && <em className="rv-rxtag">Prescription Medicine</em>}<small>Batch {i.batchNumber} · {money(i.unitPricePaise)} each · GST {i.gstPercent}%</small></div>
                        <span className="oc-qty">Qty: {i.quantity}</span>
                        <b>{money(i.lineTotalPaise)}</b>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>

              <aside className="oc-side">
                <section className="co-card oc-card">
                  <h2 className="oc-h"><MapPin size={22} /> Delivery Details</h2>
                  <div className="oc-lines">
                    {identity?.name && <strong>{identity.name}</strong>}
                    <p>{order.deliveryAddress}</p>
                    {identity?.phone && <p className="ph">+91 {identity.phone}</p>}
                    <p className="oc-sub"><Truck size={14} /> {order.deliveryMethod === "pickup" ? "Pharmacy Pickup" : order.deliveryMethod === "pharmacy" ? "Pharmacy Delivery" : "Medby Delivery"} · {order.businessName}</p>
                  </div>
                </section>

                <section className="co-card oc-card">
                  <h2 className="oc-h"><CreditCard size={22} /> Payment Details</h2>
                  <div className="oc-paybox">
                    <strong>{cod ? <><Banknote size={18} /> Cash on Delivery</> : <><CreditCard size={18} /> Online Payment</>}<span className={`pu-badge ${payTone}`}>{payLabel}</span></strong>
                    <b>{money(order.totalPaise)}</b>
                  </div>
                  {order.paymentStatus === "paid" && order.providerPaymentId && <p className="oc-ref">Transaction ID: {order.providerPaymentId}</p>}
                  {order.paymentStatus === "pending" && !cod && <p className="oc-ref">Payment is pending. <Link href="/customer?section=history">Pay now from your orders</Link> once your prescription (if any) is approved.</p>}
                  {(order.totalRefundedPaise ?? 0) > 0 && <p className="oc-ref">Refunded so far: {money(order.totalRefundedPaise ?? 0)}</p>}
                </section>

                <section className="co-card co-summary oc-card">
                  <h2 className="oc-h"><ClipboardList size={22} /> Order Summary</h2>
                  <dl>
                    <div><dt>Item Total</dt><dd>{money(mrpTotal)}</dd></div>
                    <div><dt>GST</dt><dd>{money(order.taxPaise)}</dd></div>
                    <div><dt>Delivery Charges</dt><dd>{order.deliveryFeePaise === 0 ? "Free" : money(order.deliveryFeePaise)}</dd></div>
                  </dl>
                  <dl className="pay-total"><div className="pay"><dt>{order.paymentStatus === "paid" ? "Total Paid" : cod ? "Amount Payable" : "Total"}</dt><dd>{money(order.totalPaise)}</dd></div></dl>
                  <p className="ct-fine">Amounts are the totals stored with the order when it was placed.</p>
                </section>

                <section className="co-card oc-card oc-help">
                  <h2 className="oc-h"><HelpCircle size={22} /> Need Help?</h2>
                  <p>For anything about this order, quote <b>{order.orderNumber}</b> to {order.businessName}. Medby does not yet have an in-app support channel, so no contact buttons are shown.</p>
                </section>
              </aside>
            </div>

            <section className={`co-card oc-card oc-track ${open.track ? "open" : ""}`} aria-label="Tracking updates">
              <h2 className="oc-h"><Truck size={22} /> Tracking updates</h2>
              {order.trackingEvents.length === 0 ? <p className="pu-muted">No updates yet beyond order placement.</p> : (
                <ol>{[...order.trackingEvents].reverse().map((e) => <li key={e.id}><b>{workflowStatusLabels[e.status] ?? e.status.replaceAll("_", " ")}</b><small>{dt(e.createdAt)} · {e.actorName}</small>{e.note && <span>{e.note}</span>}</li>)}</ol>
              )}
              <p className="co-fine"><Info size={13} /> Live courier tracking isn&apos;t available; these are the order&apos;s recorded status updates.</p>
            </section>

            <div className="oc-foot">
              <Link className="pu-back" href="/"><ArrowLeft size={18} /> Continue Shopping</Link>
              <button className="ct-btn" disabled={!order.invoice.available || busyInvoice} onClick={() => void getInvoice()} title={order.invoice.available ? "" : "The GST invoice is issued by the pharmacy after the order is processed"} type="button"><Download size={17} /> {busyInvoice ? "Preparing…" : order.invoice.available ? "Download Invoice" : "Invoice not ready"}</button>
              <button className="ct-btn" onClick={() => { setOpen((o) => ({ ...o, track: true, timeline: true })); void load(true); window.setTimeout(() => document.querySelector(".oc-track")?.scrollIntoView({ behavior: "smooth", block: "center" }), 150); }} type="button"><Truck size={17} /> Track Order</button>
              <Link className="ct-btn primary" href="/customer?section=history"><ClipboardList size={17} /> My Orders</Link>
            </div>
          </>
        )}
      </div>

      {viewer && (
        <div className="sr-drawer-scrim pu-scrim" onClick={() => setViewer(null)}>
          <div aria-label={`Preview ${viewer.name}`} aria-modal="true" className="pu-preview" onClick={(e) => e.stopPropagation()} role="dialog">
            <div className="pu-preview-head"><strong>{viewer.name}</strong><button aria-label="Close preview" onClick={() => setViewer(null)} type="button"><X size={20} /></button></div>
            {viewer.pdf ? <iframe src={viewer.url} title={viewer.name} /> : /* eslint-disable-next-line @next/next/no-img-element */ <img alt={viewer.name} src={viewer.url} />}
          </div>
        </div>
      )}

      <nav className="mb-bottom-nav" aria-label="Primary">
        <Link href="/"><HomeIcon size={22} /><span>Home</span></Link>
        <Link href="/search"><LayoutGrid size={22} /><span>Categories</span></Link>
        <Link className="on" href="/customer?section=history"><ClipboardList size={22} /><span>Orders</span></Link>
        <Link href="/cart"><ShoppingCart size={22} /><span>Cart</span></Link>
        <Link href="/customer"><UserRound size={22} /><span>Account</span></Link>
      </nav>
    </main>
  );
}
