"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Download,
  Eye,
  FileText,
  HelpCircle,
  Hourglass,
  Home as HomeIcon,
  Info,
  LayoutGrid,
  Package,
  RefreshCw,
  Search,
  ShoppingCart,
  UserRound,
  X,
  XCircle,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { authenticatedFetch, getAuthClient } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES } from "../lib/storefront-navigation";
import { loadStoredCustomerCart, loadStoredCustomerPincode } from "../lib/customer-cart";
import { MedicineSearchInput } from "./medicine-search-input";

type Rx = {
  id: number; prescriptionNumber: string; vendorId: number; businessName: string; branchName?: string | null;
  documentId: number; documentName: string; status: string; statusLabel?: string;
  createdAt: string; reviewStartedAt?: string | null; reviewedAt?: string | null; lastReplacedAt?: string | null; replacedCount?: number;
  rejectionReason: string; reviewNotes: string | null; orderNumbers: string | null;
  assignedPharmacistName?: string | null;
  canReplaceBeforeReview?: boolean; canWithdrawBeforeReview?: boolean;
  items?: Array<{ id: number; medicineText: string; dosageText: string; quantityApproved: number | null; productName: string | null }>;
};
type OrderRow = {
  id: number; orderNumber: string; orderStatus: string; deliveryStatus: string; paymentStatus: string; totalPaise: number;
  prescriptionId: number | null; prescriptionStatus: string; items: string; businessName: string; createdAt: string;
};

const REFRESH_MS = 60_000;
const dt = (v?: string | null) => {
  if (!v) return "";
  const d = new Date(v.includes("T") || v.endsWith("Z") ? v : `${v.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};
const money = (p: number) => `₹${(p / 100).toFixed(2)}`;
const isPdf = (n: string, t = "") => t === "application/pdf" || /\.pdf$/i.test(n);

type Tone = "wait" | "ok" | "bad" | "info";
function present(r: Rx): { title: string; text: string; tone: Tone; icon: "hour" | "ok" | "bad" | "info" } {
  switch (r.status) {
    case "approved": return { title: "Approved", text: "A licensed pharmacist has approved your prescription.", tone: "ok", icon: "ok" };
    case "rejected": return { title: "Rejected", text: "The pharmacist could not approve this prescription.", tone: "bad", icon: "bad" };
    case "clarification_required": return { title: "Clearer Copy Required", text: "The pharmacist needs a clearer or more complete copy before reviewing.", tone: "info", icon: "info" };
    case "under_review": return { title: "Under Review", text: "Your prescription is being reviewed by a pharmacist.", tone: "wait", icon: "hour" };
    default: return { title: "Under Review", text: "Your prescription has been received and is waiting for a pharmacist.", tone: "wait", icon: "hour" };
  }
}

function nextSteps(r: Rx): string[] {
  switch (r.status) {
    case "approved": return ["Your prescription has been approved by the pharmacist.", "You can continue with your order. Medicines are still checked for stock and price at checkout.", "Approval applies to this prescription and the pharmacy that reviewed it."];
    case "rejected": return ["The prescription was reviewed and could not be approved.", r.rejectionReason ? `Reason given: ${r.rejectionReason}` : "No reason was recorded with this decision.", "You can upload a new prescription for the pharmacy to review."];
    case "clarification_required": return ["The pharmacist asked for a clearer or more complete copy.", r.reviewNotes || r.rejectionReason ? `Message: ${r.reviewNotes || r.rejectionReason}` : "Replace the file with a clearer copy of the same prescription.", "After you replace it, the pharmacist reviews it again."];
    case "under_review": return ["A licensed pharmacist is reviewing your prescription.", "The pharmacist may contact you if anything needs clarification.", "Once reviewed, the status here changes to Approved, Rejected or Clearer Copy Required."];
    default: return ["Your prescription was uploaded and is waiting for pharmacist review.", "The pharmacist may contact you if anything needs clarification.", "Once reviewed, the status here changes to Approved, Rejected or Clearer Copy Required."];
  }
}

function Timeline({ r }: { r: Rx }) {
  const decided = ["approved", "rejected", "clarification_required"].includes(r.status);
  const reviewing = r.status === "under_review" || r.status === "uploaded";
  const third = r.status === "approved" ? { label: "Approved", state: "done" } : r.status === "rejected" ? { label: "Rejected", state: "bad" } : r.status === "clarification_required" ? { label: "Clearer copy required", state: "info" } : { label: "Approved / Rejected", state: "todo" };
  const steps = [
    { label: "Uploaded", sub: dt(r.createdAt), state: "done" },
    { label: "Under Review", sub: decided ? (dt(r.reviewStartedAt) || "Completed") : r.status === "under_review" ? "In progress" : "Waiting for pharmacist", state: decided ? "done" : reviewing ? "active" : "todo" },
    { label: third.label, sub: decided ? dt(r.reviewedAt) : "Pending", state: third.state },
  ];
  return (
    <ol aria-label="Review progress" className="rs-timeline">
      {steps.map((s, i) => (
        <li className={`rs-tstep ${s.state}`} key={s.label}>
          <span className="rs-tdot">{s.state === "done" ? <Check size={20} strokeWidth={3} /> : s.state === "bad" ? <X size={20} strokeWidth={3} /> : s.state === "info" ? <HelpCircle size={20} /> : s.state === "active" ? <UserRound size={20} /> : <Check size={18} />}</span>
          <strong>{s.label}</strong>
          <small>{s.sub}</small>
          {i < steps.length - 1 && <i className="rs-tline" />}
        </li>
      ))}
    </ol>
  );
}

export function PrescriptionStatusClient({ prescriptionId }: { prescriptionId: number }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const [cartCount, setCartCount] = useState(0);
  const [pincode, setPincode] = useState("");
  const [headerQuery, setHeaderQuery] = useState("");
  const [records, setRecords] = useState<Rx[]>([]);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [thumb, setThumb] = useState("");
  const [viewer, setViewer] = useState<{ url: string; name: string; pdf: boolean } | null>(null);
  const [open, setOpen] = useState<{ next: boolean; eta: boolean }>({ next: false, eta: false });
  const inflight = useRef(false);

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    const cart = loadStoredCustomerCart();
    /* eslint-disable react-hooks/set-state-in-effect */
    setCartCount(cart.reduce((s, l) => s + l.quantity, 0));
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
    if (inflight.current) return;
    inflight.current = true;
    if (manual) setRefreshing(true);
    try {
      const [rxRes, orderRes] = await Promise.all([
        authenticatedFetch("/api/prescriptions", { cache: "no-store" }),
        authenticatedFetch("/api/orders", { cache: "no-store" }),
      ]);
      const rxBody = (await rxRes.json()) as { prescriptions?: Rx[]; error?: string };
      if (!rxRes.ok) throw new Error(rxBody.error || "Your prescription status could not be loaded.");
      setRecords(rxBody.prescriptions ?? []);
      if (orderRes.ok) setOrders(((await orderRes.json()) as { orders?: OrderRow[] }).orders ?? []);
      setError("");
      setUpdatedAt(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your prescription status could not be loaded.");
    } finally {
      inflight.current = false;
      setLoading(false); setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!ready || !signedIn) { if (ready) setLoading(false); return; }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [ready, signedIn, load]);

  const current = prescriptionId > 0 ? records.find((r) => r.id === prescriptionId) ?? null : null;
  const waiting = Boolean(current && ["uploaded", "under_review"].includes(current.status));

  // Refresh only while a decision is pending and the tab is visible.
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  // Thumbnail for image documents (authenticated fetch; never a public URL).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!current || isPdf(current.documentName)) { setThumb(""); return; }
    let revoke = "";
    let cancelled = false;
    void authenticatedFetch(`/api/documents/${current.documentId}`, { cache: "no-store" }).then(async (res) => {
      if (!res.ok || cancelled) return;
      const blob = await res.blob();
      if (cancelled || !blob.type.startsWith("image/")) return;
      revoke = URL.createObjectURL(blob);
      setThumb(revoke);
    }).catch(() => undefined);
    return () => { cancelled = true; if (revoke) URL.revokeObjectURL(revoke); };
  }, [current]);
  useEffect(() => () => { if (viewer?.url) URL.revokeObjectURL(viewer.url); }, [viewer?.url]);

  const fetchDoc = async (r: Rx) => {
    const res = await authenticatedFetch(`/api/documents/${r.documentId}`, { cache: "no-store" });
    if (!res.ok) throw new Error("This document could not be opened.");
    return res.blob();
  };
  const viewFiles = async (r: Rx) => {
    setError("");
    try { const blob = await fetchDoc(r); setViewer({ url: URL.createObjectURL(blob), name: r.documentName, pdf: isPdf(r.documentName, blob.type) }); }
    catch (e) { setError(e instanceof Error ? e.message : "This document could not be opened."); }
  };
  const download = async (r: Rx) => {
    setError("");
    try {
      const blob = await fetchDoc(r);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = r.documentName || `${r.prescriptionNumber}`; a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) { setError(e instanceof Error ? e.message : "This document could not be downloaded."); }
  };

  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");
  const order = current ? orders.find((o) => o.prescriptionId === current.id) ?? null : null;
  const p = current ? present(current) : null;
  const bad = prescriptionId === -1 || (ready && signedIn && !loading && prescriptionId > 0 && !current && !error);

  return (
    <main className="site-shell mb-home md-page rs-page">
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
          <ChevronRight size={14} /><span aria-current="page">Prescription Review</span>
        </nav>

        <header className="pu-head rs-head">
          <div className="pu-title">
            <span className="pu-rx" aria-hidden="true">Rx</span>
            <div><h1>Prescription Review Status</h1><p>Track the review status of your uploaded prescription and next steps.</p></div>
          </div>
          {signedIn && (
            <button className="rs-refresh" disabled={refreshing} onClick={() => void load(true)} type="button"><RefreshCw className={refreshing ? "spin" : ""} size={16} /> Refresh{updatedAt ? ` · ${updatedAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}` : ""}</button>
          )}
        </header>

        {ready && !signedIn && (
          <div className="sr-state pu-gate"><strong>Sign in to see your prescription status</strong><p>Prescriptions are private to your account.</p><Link className="ct-btn primary" href="/customer">Sign in or register</Link></div>
        )}
        {error && <div className="recovery-error pu-alert" role="alert"><AlertTriangle size={18} /><span>{error} <button className="pu-link" onClick={() => void load(true)} type="button">Retry</button></span></div>}
        {signedIn && loading && <div className="alt-skel" aria-busy="true"><div /><div /></div>}

        {bad && (
          <div className="sr-state"><strong>Prescription not found</strong><p>This prescription doesn’t exist or isn’t on your account.</p><Link className="ct-btn primary" href="/prescription-status">View my prescriptions</Link></div>
        )}

        {/* List view (no id) */}
        {signedIn && !loading && prescriptionId === 0 && !error && (
          records.length === 0 ? (
            <div className="sr-state"><strong>No prescriptions yet</strong><p>Upload a prescription to start a pharmacist review.</p><Link className="ct-btn primary" href="/prescription-upload">Upload prescription</Link></div>
          ) : (
            <ul className="rs-list">
              {records.map((r) => { const pr = present(r); return (
                <li key={r.id}><Link href={`/prescription-status/${r.id}`}><FileText size={22} /><span><strong>{r.prescriptionNumber}</strong><small>{r.businessName} · {dt(r.createdAt)}</small></span><em className={`pu-badge ${pr.tone === "ok" ? "ok" : pr.tone === "bad" ? "bad" : "wait"}`}>{pr.title}</em><ChevronRight size={18} /></Link></li>
              ); })}
            </ul>
          )
        )}

        {current && p && (
          <div className="rs-layout">
            <div className="rs-main">
              <section className={`rs-status ${p.tone}`} aria-live="polite">
                <span className="rs-sicon">{p.icon === "hour" ? <Hourglass size={34} /> : p.icon === "ok" ? <CheckCircle2 size={34} /> : p.icon === "bad" ? <XCircle size={34} /> : <HelpCircle size={34} />}</span>
                <div><h2>{p.title}</h2><p>{p.text}</p></div>
                {(current.reviewedAt || current.createdAt) && <small>Last updated: {dt(current.lastReplacedAt || current.reviewedAt || current.reviewStartedAt || current.createdAt)}</small>}
              </section>

              {(current.status === "rejected" || current.status === "clarification_required") && (current.rejectionReason || current.reviewNotes) && (
                <div className={`rs-reason ${current.status}`} role="note"><AlertTriangle size={18} /><div><strong>{current.status === "rejected" ? "Reason for rejection" : "Message from the pharmacist"}</strong><p>{current.reviewNotes || current.rejectionReason}</p></div></div>
              )}
              {(current.replacedCount ?? 0) > 0 && <p className="rs-replaced"><Info size={14} /> Replaced {current.replacedCount} time{current.replacedCount === 1 ? "" : "s"}{current.lastReplacedAt ? `; latest copy submitted ${dt(current.lastReplacedAt)}` : ""}.</p>}

              <Timeline r={current} />

              <section className="rs-card">
                <h2><ClipboardCheck size={22} /> Prescription Details</h2>
                <div className="rs-details">
                  <span className="rs-thumb">{thumb /* eslint-disable-next-line @next/next/no-img-element */ ? <img alt="" src={thumb} /> : <FileText size={34} />}</span>
                  <dl>
                    <div><dt>Prescription ID</dt><dd>{current.prescriptionNumber}</dd></div>
                    <div><dt>Uploaded on</dt><dd>{dt(current.createdAt)}</dd></div>
                    <div><dt>Pharmacy</dt><dd>{current.businessName}{current.branchName && current.branchName !== current.businessName ? ` (${current.branchName})` : ""}</dd></div>
                    <div><dt>Files</dt><dd>1 file ({current.documentName})</dd></div>
                    {current.assignedPharmacistName && <div><dt>Pharmacist</dt><dd>{current.assignedPharmacistName}</dd></div>}
                  </dl>
                </div>
                <div className="rs-actions">
                  <button className="ct-btn" onClick={() => void viewFiles(current)} type="button"><Eye size={17} /> View Files</button>
                  <button className="ct-btn" onClick={() => void download(current)} type="button"><Download size={17} /> Download</button>
                  {current.canReplaceBeforeReview && <Link className="ct-btn" href={`/prescription-upload?vendorId=${current.vendorId}&replace=${current.id}`}>{current.status === "clarification_required" ? "Replace with clearer copy" : "Replace file"}</Link>}
                  {current.status === "rejected" && <Link className="ct-btn primary" href={`/prescription-upload?vendorId=${current.vendorId}`}>Upload a new prescription</Link>}
                </div>
                {current.status === "approved" && (current.items?.length ?? 0) > 0 && (
                  <div className="rs-items"><strong>Medicines confirmed by the pharmacist</strong><ul>{current.items!.map((i) => <li key={i.id}>{i.productName || i.medicineText}{i.dosageText ? ` · ${i.dosageText}` : ""}{i.quantityApproved ? ` · qty ${i.quantityApproved}` : ""}</li>)}</ul></div>
                )}
              </section>

              <section className="rs-card rs-order">
                <h2><Package size={22} /> Related Order</h2>
                {order ? (
                  <dl className="rs-details-lines">
                    <div><dt>Order</dt><dd>{order.orderNumber} ({order.orderStatus.replaceAll("_", " ")})</dd></div>
                    <div><dt>Items</dt><dd>{order.items || "—"}</dd></div>
                    <div><dt>Payable Amount</dt><dd>{money(order.totalPaise)}</dd></div>
                    <div><dt>Pharmacy</dt><dd>{order.businessName}</dd></div>
                  </dl>
                ) : <p className="pu-muted">{current.orderNumbers ? `Linked to order ${current.orderNumbers}.` : "No order is linked to this prescription yet. When you check out with it, the order appears here."}</p>}
                {(order || current.orderNumbers) && <Link className="pu-link" href="/customer?section=history">View order details <ArrowRight size={13} /></Link>}
              </section>
            </div>

            <aside className="rs-side">
              <section className="rs-panel">
                <button aria-expanded={open.next} className="rs-ph" onClick={() => setOpen((o) => ({ ...o, next: !o.next }))} type="button"><Info size={22} /> What Happens Next? <ChevronDown className={open.next ? "open" : ""} size={18} /></button>
                <ol className={`rs-next ${open.next ? "open" : ""}`}>{nextSteps(current).map((t, i) => <li key={i}><b>{i + 1}</b><span>{t}</span></li>)}</ol>
              </section>
              {waiting && (
                <section className="rs-panel eta">
                  <button aria-expanded={open.eta} className="rs-ph" onClick={() => setOpen((o) => ({ ...o, eta: !o.eta }))} type="button"><Clock size={22} /> Review Time <ChevronDown className={open.eta ? "open" : ""} size={18} /></button>
                  <div className={`rs-etabody ${open.eta ? "open" : ""}`}><p>Your prescription is awaiting pharmacist review.</p><small>Medby doesn’t promise a review time. This page updates automatically while the review is pending.</small></div>
                </section>
              )}
              <section className="rs-panel help">
                <h2><HelpCircle size={22} /> Need Help?</h2>
                <p>Have a question about your prescription? The pharmacist reviewing it ({current.businessName}) may contact you if anything needs clarification. Quote <b>{current.prescriptionNumber}</b> in any conversation about it.</p>
              </section>
              <Link className="ct-btn rs-back" href="/cart"><ArrowLeft size={18} /> Back to Cart</Link>
              <Link className="ct-btn primary rs-continue" href={current.status === "approved" ? "/cart" : "/"}>{current.status === "approved" ? "Continue to Checkout" : "Continue Shopping"} <ArrowRight size={18} /></Link>
            </aside>
          </div>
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
        <Link href="/customer?section=history"><ClipboardList size={22} /><span>Orders</span></Link>
        <Link className="on" href="/cart"><ShoppingCart size={22} /><span>Cart</span></Link>
        <Link href="/customer"><UserRound size={22} /><span>Account</span></Link>
      </nav>
    </main>
  );
}
