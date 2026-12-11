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
  ClipboardList,
  CreditCard,
  Home as HomeIcon,
  Info,
  LayoutGrid,
  Lock,
  MapPin,
  Search,
  ShieldCheck,
  ShoppingCart,
  Truck,
  UserRound,
  Wallet,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { ProgressSteps } from "./progress-steps";
import { authenticatedFetch, getAuthClient, getRuntimeConfig, type RuntimeConfig } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES } from "../lib/storefront-navigation";
import {
  groupCustomerCart,
  loadStoredCustomerCart,
  loadStoredCustomerPincode,
  type CustomerCartLine,
} from "../lib/customer-cart";
import { deliveryFeePaiseFor } from "../lib/delivery-fees";
import { loadCheckoutPrefs, saveCheckoutPrefs, type CheckoutPrefs } from "../lib/checkout-prefs";
import { MedicineSearchInput } from "./medicine-search-input";

type Address = { id: number; label: string; address: string; isDefault: boolean };
type Rx = { id: number; prescriptionNumber: string; vendorId: number; status: string; orderNumbers: string | null; createdAt: string };
type Method = "online" | "cod";
const rupees = (p: number) => `₹${(p / 100).toFixed(2)}`;
const lineMrp = (l: CustomerCartLine) => (l.mrpPaise && l.mrpPaise > l.salePricePaise ? l.mrpPaise : l.salePricePaise);

export function PaymentClient() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const [cart, setCart] = useState<CustomerCartLine[]>([]);
  const [pincode, setPincode] = useState("");
  const [headerQuery, setHeaderQuery] = useState("");
  const [prefs, setPrefs] = useState<CheckoutPrefs | null>(null);
  const [address, setAddress] = useState<Address | null>(null);
  const [config, setConfig] = useState<RuntimeConfig | null>(null);
  const [prescriptions, setPrescriptions] = useState<Rx[]>([]);
  const [rxId, setRxId] = useState(0);
  const [method, setMethod] = useState<Method>("cod");
  const [stateCode, setStateCode] = useState("36");
    const [error, setError] = useState("");
    const [summaryOpen, setSummaryOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    const stored = loadStoredCustomerCart();
    /* eslint-disable react-hooks/set-state-in-effect */
    setCart(stored);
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
      const body = (await r.json()) as { addresses?: Address[] };
      setAddress((body.addresses ?? []).find((a) => a.id === loadCheckoutPrefs()?.addressId) ?? null);
    }).catch(() => undefined);
    void authenticatedFetch("/api/prescriptions", { cache: "no-store" })
      .then(async (r) => (r.ok ? ((await r.json()) as { prescriptions?: Rx[] }).prescriptions ?? [] : []))
      .then(setPrescriptions).catch(() => undefined);
  }, [ready, signedIn]);

  const groups = useMemo(() => groupCustomerCart(cart), [cart]);
  const group = groups.find((g) => g.vendorId === prefs?.vendorId) ?? groups[0] ?? null;
  const onlineEnabled = Boolean(config?.integrations.payments);

  // Default to the real working method.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (config) setMethod((m) => (m === "online" && !config.integrations.payments ? "cod" : config.integrations.payments ? "online" : "cod"));
  }, [config]);

  const rxNeeded = Boolean(group?.requiresPrescription);
  const rxUsable = prescriptions.filter((r) => r.vendorId === group?.vendorId && !r.orderNumbers && ["uploaded", "approved"].includes(r.status));
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (rxUsable.length && !rxUsable.some((r) => r.id === rxId)) setRxId(rxUsable[0].id); }, [rxUsable, rxId]);
  const chosenRx = rxUsable.find((r) => r.id === rxId) ?? null;

  const mrpTotal = group ? group.lines.reduce((s, l) => s + lineMrp(l) * l.quantity, 0) : 0;
  const discount = group ? Math.max(0, mrpTotal - group.estimatedSubtotalPaise) : 0;
  const fee = prefs ? deliveryFeePaiseFor(prefs.deliveryMethod) : 0;
  const payable = group ? group.estimatedSubtotalPaise + group.estimatedTaxPaise + fee : 0;
  const needsDelivery = !prefs || !address;

  const continueToReview = () => {
    setError("");
    if (!signedIn) { setError("Please sign in to continue."); return; }
    if (!group) { setError("Your cart is empty."); return; }
    if (!prefs || !address) { setError("Choose your delivery address and option first."); return; }
    if (!/^[0-9]{2}$/.test(stateCode)) { setError("Enter the 2-digit GST state code of the delivery address."); return; }
    if (rxNeeded && !chosenRx) { setError("This order includes prescription medicines. Upload a prescription for this pharmacy first."); return; }
    if (method === "online" && !onlineEnabled) { setError("Online payment is not enabled in this environment. Choose Cash on Delivery."); return; }
    saveCheckoutPrefs({ ...prefs, paymentMethod: method, rxId: chosenRx?.id ?? 0, stateCode });
    router.push("/review");
  };

  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");
  const itemCount = cart.reduce((s, l) => s + l.quantity, 0);

  return (
    <main className="site-shell mb-home md-page co-page pay-page">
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
          <ChevronRight size={14} /><span aria-current="page">Payment</span>
        </nav>

        <header className="pu-head co-head">
          <div className="pu-title">
            <span className="co-lock" aria-hidden="true"><Wallet size={34} strokeWidth={1.6} /></span>
            <div><h1>Payment</h1><p>Choose a payment method to complete your order.</p></div>
          </div>
          <ProgressSteps current={2} label="Checkout progress" steps={["Delivery", "Payment", "Review & Place Order"]} />
        </header>

        {ready && !signedIn && <div className="sr-state pu-gate"><strong>Sign in to pay</strong><p>Your cart is kept. Sign in to continue.</p><Link className="ct-btn primary" href="/customer">Sign in or register</Link></div>}
        {error && <div className="recovery-error pu-alert" role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}

        {ready && signedIn && !group && <div className="sr-state"><strong>Your cart is empty</strong><p>There is nothing to pay for.</p><Link className="ct-btn primary" href="/search">Browse medicines</Link></div>}
        {group && signedIn && needsDelivery && <div className="sr-state"><strong>Choose delivery first</strong><p>Select your delivery address and option before paying.</p><Link className="ct-btn primary" href="/checkout">Go to Delivery</Link></div>}

        {group && signedIn && !needsDelivery && (
          <div className="pay-layout">
            <section className="co-card pay-methods">
              <h2>Select Payment Method</h2>
              <div className="pay-list" role="radiogroup" aria-label="Payment method">
                <label className={`pay-method ${method === "online" ? "on" : ""} ${onlineEnabled ? "" : "off"}`}>
                  <input checked={method === "online"} disabled={!onlineEnabled} name="pay-method" onChange={() => setMethod("online")} type="radio" />
                  <span className="co-dot" /><CreditCard size={26} strokeWidth={1.6} />
                  <span className="pay-mbody"><strong>Online Payment</strong><small>{onlineEnabled ? "UPI, cards, net banking and wallets on Razorpay's secure page" : "Not enabled in this environment"}</small></span>
                </label>
                <label className={`pay-method ${method === "cod" ? "on" : ""}`}>
                  <input checked={method === "cod"} name="pay-method" onChange={() => setMethod("cod")} type="radio" />
                  <span className="co-dot" /><Banknote size={26} strokeWidth={1.6} />
                  <span className="pay-mbody"><strong>Cash on Delivery (COD)</strong><small>Pay in cash at the time of delivery or pickup</small></span>
                </label>
              </div>
              <p className="co-fine"><Info size={13} /> Other methods are shown here only when they are really available.</p>
            </section>

            <section className="co-card pay-panel">
              {method === "online" ? (
                <>
                  <h2><CreditCard size={22} /> Online Payment</h2>
                  <p>You review your order next. When you place it, a secure Razorpay window opens where you choose UPI, card, net banking or a wallet. Medby never sees or stores your card or UPI details.</p>
                  <ul className="pay-steps"><li>You review and place the order (stock is reserved).</li><li>You pay on Razorpay&apos;s secure page.</li><li>Medby&apos;s server verifies the payment before marking it paid.</li></ul>
                </>
              ) : (
                <>
                  <h2><Banknote size={22} /> Cash on Delivery</h2>
                  <p>You review and place your order next, then pay in cash when it is delivered or collected. It stays marked as payment due until the money is actually collected.</p>
                  <ul className="pay-steps"><li>No online payment is needed.</li><li>Keep the exact amount ready if possible.</li></ul>
                </>
              )}
              <dl className="pay-deliver">
                <div><dt><Truck size={16} /> Delivery</dt><dd>{prefs?.deliveryMethod === "pickup" ? "Pharmacy Pickup" : prefs?.deliveryMethod === "pharmacy" ? "Pharmacy Delivery" : "Medby Delivery"}</dd></div>
                <div><dt><MapPin size={16} /> Address</dt><dd><b>{address?.label}</b> · {address?.address}</dd></div>
              </dl>
              <Link className="pu-link" href="/checkout">Change address or delivery</Link>
              <label className="pu-field pay-state"><span>Place of supply · 2-digit GST state code *</span><input inputMode="numeric" maxLength={2} onChange={(e) => setStateCode(e.target.value.replace(/\D/g, "").slice(0, 2))} value={stateCode} /></label>
              {rxNeeded && (
                <div className="pay-rx">
                  <strong>Prescription for this order</strong>
                  {rxUsable.length === 0 ? <p>None available. <Link href="/prescription-upload">Upload a prescription</Link> for this pharmacy.</p> : (
                    <select aria-label="Prescription" onChange={(e) => setRxId(Number(e.target.value))} value={rxId}>
                      {rxUsable.map((r) => <option key={r.id} value={r.id}>{r.prescriptionNumber} — {r.status === "approved" ? "approved" : "awaiting review"}</option>)}
                    </select>
                  )}
                </div>
              )}
            </section>

            <aside className="pay-side">
              <section className="co-card co-summary">
                <button aria-expanded={summaryOpen} className="pay-sumhead" onClick={() => setSummaryOpen((v) => !v)} type="button"><ShoppingCart size={22} /> Order Summary <small>({group.unitCount} item{group.unitCount === 1 ? "" : "s"})</small><ChevronDown className={summaryOpen ? "open" : ""} size={18} /></button>
                <div className={`pay-sumbody ${summaryOpen ? "open" : ""}`}>
                  <ul className="co-items">{group.lines.map((l) => <li key={l.inventoryId}><span>{l.productName} × {l.quantity}</span><b>{rupees(l.salePricePaise * l.quantity)}</b></li>)}</ul>
                  <dl>
                    <div><dt>Item Total (MRP)</dt><dd>{rupees(mrpTotal)}</dd></div>
                    {discount > 0 && <div className="disc"><dt>Discount</dt><dd>- {rupees(discount)}</dd></div>}
                    <div><dt>GST (estimated)</dt><dd>{rupees(group.estimatedTaxPaise)}</dd></div>
                    <div><dt>Delivery Charges</dt><dd>{fee === 0 ? "Free" : rupees(fee)}</dd></div>
                  </dl>
                </div>
                <dl className="pay-total"><div className="pay"><dt>Estimated Amount</dt><dd>{rupees(payable)}</dd></div></dl>
                <p className="ct-fine">The order is priced by the server when it is placed; GST and totals are confirmed then.</p>
              </section>
              {rxNeeded && (
                <section className="co-rx" role="note"><Info size={24} /><div><strong>Prescription order</strong><p>Includes prescription medicines. The pharmacist must approve your prescription before the order is processed{method === "online" ? " and before online payment opens" : ""}. Uploading or paying is not approval.</p></div></section>
              )}
            </aside>
          </div>
        )}

        {group && signedIn && !needsDelivery && (
          <ul className="pay-trust">
            <li><ShieldCheck size={28} strokeWidth={1.5} /><span><strong>Verified Payments</strong><small>Online payments are verified by Medby&apos;s server</small></span></li>
            <li><Lock size={28} strokeWidth={1.5} /><span><strong>Card Details Stay Private</strong><small>Entered only on Razorpay&apos;s page</small></span></li>
            <li><CheckCircle2 size={28} strokeWidth={1.5} /><span><strong>No Double Orders</strong><small>Repeat clicks reuse the same order</small></span></li>
          </ul>
        )}

        {group && signedIn && !needsDelivery && (
          <div className="co-foot">
            <Link className="pu-back" href="/checkout"><ArrowLeft size={18} /> Back to Delivery</Link>
            <div className="co-sticky-total"><small>Estimated Amount</small><strong>{rupees(payable)}</strong></div>
            <button className="pu-continue" onClick={continueToReview} type="button">Continue to Review <ArrowRight size={19} /></button>
          </div>
        )}
      </div>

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
