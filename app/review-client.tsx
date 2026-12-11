"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Banknote,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  CreditCard,
  Eye,
  Home as HomeIcon,
  Info,
  LayoutGrid,
  MapPin,
  Package,
  Pencil,
  Pill,
  Search,
  ShieldCheck,
  ShoppingCart,
  Truck,
  UserRound,
  Wallet,
  X,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { ProgressSteps } from "./progress-steps";
import { authenticatedFetch, getAuthClient, getRuntimeConfig, type RuntimeConfig } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES } from "../lib/storefront-navigation";
import {
  customerCartCheckoutItems,
  groupCustomerCart,
  loadStoredCustomerCart,
  loadStoredCustomerPincode,
  reconcileCustomerCartWithOffers,
  saveStoredCustomerCart,
  type CustomerCartLine,
  type LiveInventoryOfferForCart,
} from "../lib/customer-cart";
import { deliveryFeePaiseFor } from "../lib/delivery-fees";
import { CHECKOUT_PREFS_KEY, loadCheckoutPrefs, type CheckoutPrefs } from "../lib/checkout-prefs";
import { MedicineSearchInput } from "./medicine-search-input";

type Address = { id: number; label: string; address: string; isDefault: boolean };
type Identity = { name: string; phone: string };
type Rx = { id: number; prescriptionNumber: string; vendorId: number; documentId: number; documentName: string; status: string; statusLabel?: string; reviewedAt?: string | null; orderNumbers: string | null };
type PlacedOrder = { id: number; orderNumber: string; totalPaise: number; requiresPrescriptionReview: boolean };
type Outcome = { order: PlacedOrder; method: "online" | "cod"; duplicate: boolean; paid: "verified" | "pending" | "cancelled" | "failed" | "cod" | "awaiting_review"; detail: string };
type RazorpayCtor = new (options: Record<string, unknown>) => { open: () => void; on?: (event: string, handler: (response: { error?: { description?: string } }) => void) => void };

const CONSENT_STATEMENT = "checkout-consent-v1";
const rupees = (p: number) => `₹${(p / 100).toFixed(2)}`;
const lineMrp = (l: CustomerCartLine) => (l.mrpPaise && l.mrpPaise > l.salePricePaise ? l.mrpPaise : l.salePricePaise);
const dt = (v?: string | null) => {
  if (!v) return "";
  const d = new Date(v.includes("T") || v.endsWith("Z") ? v : `${v.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};
const isPdf = (n: string, t = "") => t === "application/pdf" || /\.pdf$/i.test(n);
const rxLabel = (r: Pick<Rx, "status" | "statusLabel">) => ({ uploaded: "Pending review", under_review: "Under review", clarification_required: "Clearer copy required", approved: "Approved", rejected: "Rejected" } as Record<string, string>)[r.status] || r.statusLabel || r.status.replaceAll("_", " ");

async function loadRazorpay(): Promise<RazorpayCtor> {
  const w = window as unknown as { Razorpay?: RazorpayCtor };
  if (w.Razorpay) return w.Razorpay;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Razorpay Checkout could not be loaded"));
    document.head.appendChild(script);
  });
  if (!w.Razorpay) throw new Error("Razorpay Checkout is unavailable");
  return w.Razorpay;
}

export function ReviewClient() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const [cart, setCart] = useState<CustomerCartLine[]>([]);
  const [pincode, setPincode] = useState("");
  const [headerQuery, setHeaderQuery] = useState("");
  const [prefs, setPrefs] = useState<CheckoutPrefs | null>(null);
  const [address, setAddress] = useState<Address | null>(null);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [config, setConfig] = useState<RuntimeConfig | null>(null);
  const [prescriptions, setPrescriptions] = useState<Rx[]>([]);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [open, setOpen] = useState({ items: false, summary: false });
  const [viewer, setViewer] = useState<{ url: string; name: string; pdf: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    /* eslint-disable react-hooks/set-state-in-effect */
    setCart(loadStoredCustomerCart());
    setPincode(loadStoredCustomerPincode());
    setPrefs(loadCheckoutPrefs());
    /* eslint-enable react-hooks/set-state-in-effect */
    void getRuntimeConfig().then((c) => { if (active) setConfig(c); }).catch(() => undefined);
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

  useEffect(() => {
    if (!ready || !signedIn) return;
    void authenticatedFetch("/api/customer/addresses", { cache: "no-store" }).then(async (r) => {
      if (!r.ok) return;
      const body = (await r.json()) as { identity?: Identity; addresses?: Address[] };
      setIdentity(body.identity ?? null);
      setAddress((body.addresses ?? []).find((a) => a.id === loadCheckoutPrefs()?.addressId) ?? null);
    }).catch(() => undefined);
    void authenticatedFetch("/api/prescriptions", { cache: "no-store" })
      .then(async (r) => (r.ok ? ((await r.json()) as { prescriptions?: Rx[] }).prescriptions ?? [] : []))
      .then(setPrescriptions).catch(() => undefined);
  }, [ready, signedIn]);

  const groups = useMemo(() => groupCustomerCart(cart), [cart]);
  const group = groups.find((g) => g.vendorId === prefs?.vendorId) ?? groups[0] ?? null;
  const method = prefs?.paymentMethod;
  const rx = prescriptions.find((r) => r.id === prefs?.rxId) ?? null;
  const rxNeeded = Boolean(group?.requiresPrescription);
  const incomplete = !prefs || !address || !method;

  const mrpTotal = group ? group.lines.reduce((s, l) => s + lineMrp(l) * l.quantity, 0) : 0;
  const discount = group ? Math.max(0, mrpTotal - group.estimatedSubtotalPaise) : 0;
  const fee = prefs ? deliveryFeePaiseFor(prefs.deliveryMethod) : 0;
  const payable = group ? group.estimatedSubtotalPaise + group.estimatedTaxPaise + fee : 0;
  const rxOk = !rxNeeded || Boolean(rx && ["uploaded", "approved"].includes(rx.status) && !rx.orderNumbers);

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
  useEffect(() => () => { if (viewer?.url) URL.revokeObjectURL(viewer.url); }, [viewer?.url]);

  const openRazorpay = async (order: PlacedOrder): Promise<Outcome> => {
    const rzp = await loadRazorpay();
    const res = await authenticatedFetch("/api/payments/razorpay/order", { method: "POST", body: JSON.stringify({ orderId: order.id }) });
    const pay = (await res.json()) as { id?: string; amount?: number; currency?: string; keyId?: string; error?: string };
    if (!res.ok || !pay.id) throw new Error(pay.error || "The payment could not be started.");
    return new Promise<Outcome>((resolve) => {
      const instance = new rzp({
        key: pay.keyId, amount: pay.amount, currency: pay.currency, name: "Medby", description: "Pharmacy medicine order", order_id: pay.id,
        theme: { color: "#087F5B" },
        modal: { ondismiss: () => resolve({ order, method: "online", duplicate: false, paid: "cancelled", detail: "You closed the payment window. No payment was taken. Your order is saved; use Pay now on your orders page to pay." }) },
        handler: async (confirmation: Record<string, string>) => {
          try {
            const verify = await authenticatedFetch("/api/payments/razorpay/verify", { method: "POST", body: JSON.stringify(confirmation) });
            const body = (await verify.json()) as { verified?: boolean; error?: string };
            if (!verify.ok || !body.verified) throw new Error(body.error || "Payment verification failed");
            resolve({ order, method: "online", duplicate: false, paid: "verified", detail: "Payment was verified by Medby's server." });
          } catch (e) {
            resolve({ order, method: "online", duplicate: false, paid: "pending", detail: `${e instanceof Error ? e.message : "Verification is pending"}. If money was deducted it will be reconciled automatically; check your orders shortly.` });
          }
        },
      });
      instance.on?.("payment.failed", (r) => resolve({ order, method: "online", duplicate: false, paid: "failed", detail: r.error?.description || "The payment failed. Use Pay now on your orders page to retry." }));
      instance.open();
    });
  };

  const placeOrder = async () => {
    if (busy) return;
    setError("");
    if (!signedIn) { setError("Please sign in to place your order."); return; }
    if (!group || !prefs || !address || !method) { setError("Your checkout details are incomplete. Go back and complete the earlier steps."); return; }
    if (!agree) { setError("Please accept the terms to place your order."); return; }
    if (rxNeeded && !rxOk) { setError("This order includes prescription medicines. Upload a valid prescription for this pharmacy first."); return; }
    if (method === "online" && !config?.integrations.payments) { setError("Online payment is not enabled in this environment. Go back and choose Cash on Delivery."); return; }
    setBusy(true);
    try {
      // Re-check live stock and prices; if anything changed, stop and make the customer reconfirm.
      const names = [...new Set(group.lines.map((l) => l.productName))];
      const offers: LiveInventoryOfferForCart[] = [];
      for (const name of names) {
        const params = new URLSearchParams({ q: name });
        if (pincode) params.set("pincode", pincode);
        const r = await fetch(`/api/inventory?${params}`, { cache: "no-store" });
        if (r.ok) offers.push(...((await r.json()) as { inventory: LiveInventoryOfferForCart[] }).inventory);
      }
      if (offers.length) {
        const rec = reconcileCustomerCartWithOffers(loadStoredCustomerCart(), offers);
        if (rec.changed) {
          saveStoredCustomerCart(rec.lines); setCart(rec.lines);
          if (rec.unavailableLines.length || rec.adjustedLines.length) throw new Error("Prices or stock changed for some items. The updated amount is shown below; please review and place the order again.");
        }
      }
      const sig = `${group.vendorId}_${prefs.addressId}_${prefs.deliveryMethod}_${method}_${group.lines.map((l) => `${l.inventoryId}x${l.quantity}`).join("-")}_${prefs.rxId ?? 0}`;
      const nonceKey = `medby_order_nonce_${sig}`;
      let nonce = sessionStorage.getItem(nonceKey);
      if (!nonce) { nonce = crypto.randomUUID().slice(0, 12); sessionStorage.setItem(nonceKey, nonce); }
      const response = await authenticatedFetch("/api/orders", { method: "POST", body: JSON.stringify({
        items: customerCartCheckoutItems(group),
        customerAddressId: prefs.addressId,
        prescriptionId: rx?.id || undefined,
        refillReminderId: group.lines.find((l) => l.refillReminderId)?.refillReminderId,
        branchId: group.lines[0]?.branchId ?? undefined,
        placeOfSupplyStateCode: prefs.stateCode || "36",
        paymentMethod: method,
        deliveryMethod: prefs.deliveryMethod,
        consent: { accepted: true, statement: CONSENT_STATEMENT },
        idempotencyKey: `g4-${group.vendorId}-${prefs.addressId}-${method}-${prefs.deliveryMethod}-${nonce}`,
      }) });
      const body = (await response.json()) as { order?: PlacedOrder; duplicate?: boolean; error?: string };
      if (!response.ok || !body.order) throw new Error(body.error || "The order could not be placed.");
      const order = body.order;
      sessionStorage.removeItem(nonceKey);
      // The server confirmed the order: remove only this pharmacy's lines and the saved checkout choices.
      const remaining = loadStoredCustomerCart().filter((l) => l.vendorId !== group.vendorId);
      saveStoredCustomerCart(remaining); setCart(remaining);
      window.localStorage.removeItem(CHECKOUT_PREFS_KEY);
      if (method === "cod") setOutcome({ order, method, duplicate: Boolean(body.duplicate), paid: order.requiresPrescriptionReview ? "awaiting_review" : "cod", detail: order.requiresPrescriptionReview ? "Your order is awaiting pharmacist prescription review." : "Pay in cash at delivery or pickup. The order is not marked paid until the money is collected." });
      else if (order.requiresPrescriptionReview) setOutcome({ order, method, duplicate: Boolean(body.duplicate), paid: "awaiting_review", detail: "Payment opens only after the pharmacist approves your prescription. Use Pay now on your order once it is approved." });
      else setOutcome(await openRazorpay(order));
      // The server confirmed the order; show its real confirmation + tracking page.
      router.replace(`/order-confirmation/${order.id}?placed=1`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Nothing was charged.");
    } finally { setBusy(false); }
  };

  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");
  const itemCount = cart.reduce((s, l) => s + l.quantity, 0);

  return (
    <main className="site-shell mb-home md-page co-page rv-page">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={itemCount}
        deliveryLabel={pincode ? `PIN ${pincode}` : undefined}
        onDeliveryClick={() => router.push("/checkout")}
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
          <ChevronRight size={14} /><Link href="/cart">Cart</Link>
          <ChevronRight size={14} /><Link href="/checkout">Checkout</Link>
          <ChevronRight size={14} /><span aria-current="page">Review &amp; Place Order</span>
        </nav>

        <header className="pu-head co-head">
          <div className="pu-title">
            <span className="co-lock" aria-hidden="true"><ClipboardCheck size={34} strokeWidth={1.6} /></span>
            <div><h1>Review &amp; Place Order</h1><p>Review your order details and place your order.</p></div>
          </div>
          <ProgressSteps current={outcome ? 4 : 3} label="Checkout progress" steps={["Delivery", "Payment", "Review & Place Order"]} />
        </header>

        {ready && !signedIn && <div className="sr-state pu-gate"><strong>Sign in to place your order</strong><p>Your cart is kept. Sign in to continue.</p><Link className="ct-btn primary" href="/customer">Sign in or register</Link></div>}
        {error && <div className="recovery-error pu-alert" role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}

        {outcome && (
          <section className={`pay-result ${outcome.paid}`} role="status">
            {outcome.paid === "verified" || outcome.paid === "cod" ? <CheckCircle2 size={34} /> : <Info size={34} />}
            <div>
              <strong>{outcome.duplicate ? `Order ${outcome.order.orderNumber} was already recorded` : `Order ${outcome.order.orderNumber} placed`}</strong>
              <p>{outcome.detail}</p>
              <small>Amount {rupees(outcome.order.totalPaise)} · {outcome.method === "cod" ? "Cash on Delivery" : "Online payment"}{outcome.paid === "verified" ? " · Paid" : ""}</small>
            </div>
            <div className="pay-result-actions">
              <Link className="ct-btn primary" href="/customer?section=history">View my orders</Link>
              {outcome.order.requiresPrescriptionReview && <Link className="ct-btn" href="/prescription-status">Prescription status</Link>}
              <Link className="ct-btn" href="/">Continue Shopping</Link>
            </div>
          </section>
        )}

        {!outcome && ready && signedIn && !group && <div className="sr-state"><strong>Your cart is empty</strong><p>There is nothing to review.</p><Link className="ct-btn primary" href="/search">Browse medicines</Link></div>}
        {!outcome && group && signedIn && incomplete && <div className="sr-state"><strong>Finish the earlier steps first</strong><p>Choose your delivery address and payment method before reviewing.</p><Link className="ct-btn primary" href={!prefs || !address ? "/checkout" : "/payment"}>{!prefs || !address ? "Go to Delivery" : "Go to Payment"}</Link></div>}

        {!outcome && group && signedIn && !incomplete && prefs && address && method && (
          <>
            <div className="rv-layout">
              <div className="rv-left">
                <section className="co-card rv-card">
                  <h2><MapPin size={22} /> Delivery Address <Link className="rv-edit" href="/checkout"><Pencil size={15} /> Edit</Link></h2>
                  <div className="rv-box">
                    <strong>{identity?.name || "Delivery address"}{address.isDefault && <em>Default</em>}</strong>
                    <p><b>{address.label}</b> · {address.address}</p>
                    {identity?.phone && <p className="ph">+91 {identity.phone}</p>}
                    <p className="rv-sub"><Truck size={14} /> {prefs.deliveryMethod === "pickup" ? "Pharmacy Pickup" : prefs.deliveryMethod === "pharmacy" ? "Pharmacy Delivery" : "Medby Delivery"} · {fee === 0 ? "Free" : rupees(fee)}</p>
                  </div>
                </section>

                <section className="co-card rv-card">
                  <h2><Wallet size={22} /> Payment Method <Link className="rv-edit" href="/payment"><Pencil size={15} /> Edit</Link></h2>
                  <div className="rv-box">
                    <strong>{method === "online" ? <><CreditCard size={18} /> Online Payment</> : <><Banknote size={18} /> Cash on Delivery</>}</strong>
                    <p>{method === "online" ? "You pay on Razorpay's secure page after placing the order. The payment is verified by Medby's server." : "Payment due on delivery. The order is not marked paid until the money is collected."}</p>
                  </div>
                </section>

                {rxNeeded && (
                  <section className="co-card rv-card">
                    <h2><Pill size={22} /> Prescription {rx && <button className="rv-edit" onClick={() => void viewRx()} type="button"><Eye size={15} /> View</button>}</h2>
                    <div className="rv-box">
                      {rx ? (
                        <>
                          <strong><span className={`pu-badge ${rx.status === "approved" ? "ok" : rx.status === "rejected" || rx.status === "clarification_required" ? "bad" : "wait"}`}>{rxLabel(rx)}</span></strong>
                          <p>Prescription ID: <b>{rx.prescriptionNumber}</b></p>
                          {rx.status === "approved" && rx.reviewedAt && <p>Approved on: {dt(rx.reviewedAt)}</p>}
                        </>
                      ) : <p>No prescription selected. <Link href="/payment">Choose one on the Payment step</Link> or <Link href="/prescription-upload">upload one</Link>.</p>}
                    </div>
                  </section>
                )}
              </div>

              <section className="co-card rv-card rv-items">
                <button aria-expanded={open.items} className="rv-accordion" onClick={() => setOpen((o) => ({ ...o, items: !o.items }))} type="button"><Package size={22} /> Order Items <small>({group.unitCount} item{group.unitCount === 1 ? "" : "s"})</small><ChevronDown className={open.items ? "open" : ""} size={18} /></button>
                <ul className={`rv-lines ${open.items ? "open" : ""}`}>
                  {group.lines.map((l) => (
                    <li key={l.inventoryId}>
                      <span className="rv-img">{l.imageUrl /* eslint-disable-next-line @next/next/no-img-element */ ? <img alt="" src={l.imageUrl} /> : <Pill size={26} strokeWidth={1.4} />}</span>
                      <div>
                        <strong>{l.productName}</strong>
                        {l.prescriptionRequired && <em className="rv-rxtag">Prescription Required</em>}
                        <small>{[l.manufacturer, l.packLabel ? `Pack of ${l.packLabel}` : ""].filter(Boolean).join(" · ")}</small>
                      </div>
                      <b>{rupees(l.salePricePaise * l.quantity)}<small>Qty: {l.quantity}</small></b>
                    </li>
                  ))}
                </ul>
              </section>

              <aside className="rv-right">
                <section className="co-card co-summary rv-card">
                  <button aria-expanded={open.summary} className="rv-accordion" onClick={() => setOpen((o) => ({ ...o, summary: !o.summary }))} type="button"><ShoppingCart size={22} /> Order Summary<ChevronDown className={open.summary ? "open" : ""} size={18} /></button>
                  <div className={`rv-sumbody ${open.summary ? "open" : ""}`}>
                    <dl>
                      <div><dt>Item Total (MRP)</dt><dd>{rupees(mrpTotal)}</dd></div>
                      {discount > 0 && <div className="disc"><dt>Discount</dt><dd>- {rupees(discount)}</dd></div>}
                      <div><dt>GST (estimated)</dt><dd>{rupees(group.estimatedTaxPaise)}</dd></div>
                      <div><dt>Delivery Charges</dt><dd>{fee === 0 ? "Free" : rupees(fee)}</dd></div>
                    </dl>
                  </div>
                  <dl className="pay-total"><div className="pay"><dt>Estimated Amount</dt><dd>{rupees(payable)}</dd></div></dl>
                  <p className="ct-fine">The server prices the order when it is placed; GST and totals are confirmed then.</p>
                </section>
                {rxNeeded && <section className="co-rx" role="note"><Info size={24} /><div><strong>Prescription order</strong><p>Includes prescription medicines. The order is processed only after the pharmacist verifies your prescription. Uploading, paying or placing the order is not approval.</p></div></section>}
              </aside>
            </div>

            <label className="rv-consent">
              <input checked={agree} onChange={(e) => setAgree(e.target.checked)} type="checkbox" />
              <span className="rv-box-ck" />
              <span>I agree to Medby&apos;s Terms &amp; Conditions, Privacy Policy and Refund &amp; Return Policy.</span>
            </label>
            <p className="co-fine rv-policy-note"><Info size={13} /> Policy documents are not published on this site yet, so they cannot be linked here.</p>

            <ul className="pay-trust rv-trust">
              <li><ShieldCheck size={28} strokeWidth={1.5} /><span><strong>Verified Orders</strong><small>Server-checked price, stock and GST</small></span></li>
              <li><Truck size={28} strokeWidth={1.5} /><span><strong>PIN-checked Delivery</strong><small>Service area confirmed</small></span></li>
              <li><CheckCircle2 size={28} strokeWidth={1.5} /><span><strong>Licensed Pharmacies</strong><small>Fulfilled by approved partners</small></span></li>
              <li><Wallet size={28} strokeWidth={1.5} /><span><strong>No Double Orders</strong><small>Repeat clicks reuse the same order</small></span></li>
            </ul>

            <div className="co-foot">
              <Link className="pu-back" href="/payment"><ArrowLeft size={18} /> Back to Payment</Link>
              <div className="co-sticky-total"><small>Estimated Amount</small><strong>{rupees(payable)}</strong></div>
              <button className="pu-continue" disabled={busy} onClick={() => void placeOrder()} type="button">{busy ? "Placing order…" : `Place Order (${rupees(payable)})`} <ArrowRight size={19} /></button>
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
        <Link href="/customer?section=history"><ClipboardList size={22} /><span>Orders</span></Link>
        <Link className="on" href="/cart"><ShoppingCart size={22} /><span>Cart</span></Link>
        <Link href="/customer"><UserRound size={22} /><span>Account</span></Link>
      </nav>
    </main>
  );
}
