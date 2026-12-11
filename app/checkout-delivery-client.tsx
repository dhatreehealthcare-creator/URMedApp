"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  ClipboardList,
  Home as HomeIcon,
  Info,
  LayoutGrid,
  Lock,
  MapPin,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  ShoppingCart,
  Store,
  Truck,
  UserRound,
  Wallet,
  X,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { ProgressSteps } from "./progress-steps";
import { GeoLocationPicker } from "./geo-location-picker";
import { authenticatedFetch, getAuthClient } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES } from "../lib/storefront-navigation";
import { groupCustomerCart, loadStoredCustomerCart, loadStoredCustomerPincode, saveStoredCustomerCart, type CustomerCartLine } from "../lib/customer-cart";
import { deliveryFeePaiseFor, type DeliveryMethod } from "../lib/delivery-fees";
import { loadCheckoutPrefs, saveCheckoutPrefs } from "../lib/checkout-prefs";
import { haversineKm, isValidGeoPoint } from "../lib/geo";
import { MedicineSearchInput } from "./medicine-search-input";

type Address = { id: number; label: string; address: string; latitude: string; longitude: string; isDefault: boolean };
type Identity = { name: string; email: string; phone: string };
type Rx = { id: number; prescriptionNumber: string; vendorId: number; status: string; orderNumbers: string | null };
const rupees = (p: number) => `₹${(p / 100).toFixed(2)}`;
const lineMrp = (l: CustomerCartLine) => (l.mrpPaise && l.mrpPaise > l.salePricePaise ? l.mrpPaise : l.salePricePaise);
const EMPTY_DRAFT = { label: "Home", address: "", latitude: "", longitude: "", isDefault: false };

const OPTIONS: Array<{ id: DeliveryMethod; title: string; note: string; icon: typeof Truck }> = [
  { id: "urmed", title: "Medby Delivery", note: "Delivered by Medby's logistics team", icon: Truck },
  { id: "pharmacy", title: "Pharmacy Delivery", note: "Delivered directly by the pharmacy", icon: Store },
  { id: "pickup", title: "Pharmacy Pickup", note: "Collect from the pharmacy yourself", icon: MapPin },
];

export function CheckoutDeliveryClient() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const [cart, setCart] = useState<CustomerCartLine[]>([]);
  const [pincode, setPincode] = useState("");
  const [headerQuery, setHeaderQuery] = useState("");
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [addressId, setAddressId] = useState(0);
  const [loadingAddr, setLoadingAddr] = useState(false);
  const [vendorId, setVendorId] = useState(0);
  const [method, setMethod] = useState<DeliveryMethod>("urmed");
  const [prescriptions, setPrescriptions] = useState<Rx[]>([]);
  const [form, setForm] = useState<null | { id: number | null; draft: typeof EMPTY_DRAFT }>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [error, setError] = useState("");
  const [itemsOpen, setItemsOpen] = useState(false);
  const [continuing, setContinuing] = useState(false);

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    const stored = loadStoredCustomerCart();
    const prefs = loadCheckoutPrefs();
    /* eslint-disable react-hooks/set-state-in-effect */
    setCart(stored);
    setPincode(loadStoredCustomerPincode());
    if (prefs) { setMethod(prefs.deliveryMethod); setAddressId(prefs.addressId); }
    setVendorId(prefs?.vendorId && stored.some((l) => l.vendorId === prefs.vendorId) ? prefs.vendorId : stored[0]?.vendorId ?? 0);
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

  const loadAddresses = useCallback(async (preferId?: number) => {
    setLoadingAddr(true);
    try {
      const res = await authenticatedFetch("/api/customer/addresses", { cache: "no-store" });
      const body = (await res.json()) as { identity?: Identity; addresses?: Address[]; error?: string };
      if (!res.ok) throw new Error(body.error || "Saved addresses could not be loaded");
      const list = body.addresses ?? [];
      setAddresses(list); setIdentity(body.identity ?? null);
      setAddressId((current) => {
        const wanted = preferId || current;
        return list.some((a) => a.id === wanted) ? wanted : list.find((a) => a.isDefault)?.id ?? list[0]?.id ?? 0;
      });
      if (!list.length) setForm({ id: null, draft: { ...EMPTY_DRAFT, isDefault: true } });
    } catch (e) { setError(e instanceof Error ? e.message : "Saved addresses could not be loaded"); }
    finally { setLoadingAddr(false); }
  }, []);

  useEffect(() => {
    if (!ready || !signedIn) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadAddresses();
    void authenticatedFetch("/api/prescriptions", { cache: "no-store" })
      .then(async (r) => (r.ok ? ((await r.json()) as { prescriptions?: Rx[] }).prescriptions ?? [] : []))
      .then(setPrescriptions).catch(() => undefined);
  }, [ready, signedIn, loadAddresses]);

  const groups = useMemo(() => groupCustomerCart(cart), [cart]);
  const group = groups.find((g) => g.vendorId === vendorId) ?? groups[0] ?? null;
  const first = group?.lines[0];
  const address = addresses.find((a) => a.id === addressId) ?? null;

  // Serviceability with the same published-location rules the existing checkout uses; the order API re-checks securely.
  const pharmacyPoint = first?.publicLocation ? { latitude: Number(first.publicLocation.latitude), longitude: Number(first.publicLocation.longitude) } : null;
  const customerPoint = address ? { latitude: Number(address.latitude), longitude: Number(address.longitude) } : null;
  const distanceKm = customerPoint && isValidGeoPoint(customerPoint) && first?.publicLocation?.serviceEnabled && pharmacyPoint && isValidGeoPoint(pharmacyPoint) ? haversineKm(customerPoint, pharmacyPoint) : undefined;
  const inRadius = distanceKm === undefined || !first?.publicLocation?.serviceEnabled || distanceKm <= first.publicLocation.serviceRadiusKm;
  const availability: Record<DeliveryMethod, { ok: boolean; why: string }> = {
    pickup: first?.publicLocation?.pickupEnabled ? { ok: true, why: "" } : { ok: false, why: "This pharmacy has no public pickup point" },
    pharmacy: !first?.homeDelivery ? { ok: false, why: "This pharmacy does not offer its own delivery" } : !inRadius ? { ok: false, why: "Outside the pharmacy's service area" } : { ok: true, why: "" },
    urmed: !inRadius ? { ok: false, why: "Outside the pharmacy's service area" } : { ok: true, why: "" },
  };

  // Keep the chosen option valid when the address/pharmacy changes.
  useEffect(() => {
    if (!group) return;
    if (!availability[method].ok) {
      const alt = OPTIONS.find((o) => availability[o.id].ok);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (alt) setMethod(alt.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addressId, vendorId, group?.vendorId]);

  const mrpTotal = group ? group.lines.reduce((s, l) => s + lineMrp(l) * l.quantity, 0) : 0;
  const discount = group ? Math.max(0, mrpTotal - group.estimatedSubtotalPaise) : 0;
  const fee = deliveryFeePaiseFor(method);
  const payable = group ? group.estimatedSubtotalPaise + group.estimatedTaxPaise + fee : 0;

  const rxForVendor = prescriptions.filter((r) => r.vendorId === group?.vendorId && r.status !== "cancelled");
  const rxUsable = rxForVendor.filter((r) => !r.orderNumbers && ["uploaded", "approved"].includes(r.status));
  const rxNeeded = Boolean(group?.requiresPrescription);

  const saveAddress = async () => {
    if (!form) return;
    const d = form.draft;
    if (!d.label.trim()) { setFormError("Enter a label such as Home or Work."); return; }
    if (d.address.trim().length < 8) { setFormError("Enter the complete delivery address (at least 8 characters)."); return; }
    if (!d.latitude || !d.longitude) { setFormError("Pick the delivery location on the map (or use GPS)."); return; }
    setSaving(true); setFormError("");
    try {
      const res = await authenticatedFetch("/api/customer/addresses", { method: "POST", body: JSON.stringify({ action: "save", id: form.id, ...d }) });
      const body = (await res.json()) as { selectedAddressId?: number; error?: string };
      if (!res.ok) throw new Error(body.error || "The address could not be saved.");
      await loadAddresses(body.selectedAddressId || form.id || undefined);
      if (body.selectedAddressId) setAddressId(body.selectedAddressId);
      setForm(null);
    } catch (e) { setFormError(e instanceof Error ? e.message : "The address could not be saved."); }
    finally { setSaving(false); }
  };

  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");

  const proceed = () => {
    if (continuing) return;
    setError("");
    if (!group) { setError("Your cart is empty."); return; }
    if (!signedIn) { setError("Please sign in to continue."); return; }
    if (!address) { setError("Choose or add a delivery address."); return; }
    if (!availability[method].ok) { setError(`${OPTIONS.find((o) => o.id === method)?.title} isn't available: ${availability[method].why}. Choose another option.`); return; }
    if (rxNeeded && rxUsable.length === 0) { setError("This order includes prescription medicines. Upload a prescription for this pharmacy before continuing."); return; }
    setContinuing(true);
    const current = loadStoredCustomerCart();
    saveStoredCustomerCart([...current.filter((l) => l.vendorId === group.vendorId), ...current.filter((l) => l.vendorId !== group.vendorId)]);
    saveCheckoutPrefs({ addressId: address.id, deliveryMethod: method, vendorId: group.vendorId });
    router.push("/payment");
  };

  const itemCount = cart.reduce((s, l) => s + l.quantity, 0);
  const steps = ["Delivery", "Payment", "Review & Place Order"] as const;

  return (
    <main className="site-shell mb-home md-page co-page">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={itemCount}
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
          <ChevronRight size={14} /><Link href="/cart">Cart</Link>
          <ChevronRight size={14} /><span aria-current="page">Checkout</span>
        </nav>

        <header className="pu-head co-head">
          <div className="pu-title">
            <span className="co-lock" aria-hidden="true"><Lock size={34} strokeWidth={1.6} /></span>
            <div><h1>Checkout</h1><p>Complete your order in a few simple steps.</p></div>
          </div>
          <ProgressSteps current={1} label="Checkout progress" steps={steps} />
        </header>

        {ready && !signedIn && <div className="sr-state pu-gate"><strong>Sign in to check out</strong><p>Your cart is kept. Sign in to choose a delivery address.</p><Link className="ct-btn primary" href="/customer">Sign in or register</Link></div>}
        {ready && cart.length === 0 && <div className="sr-state"><strong>Your cart is empty</strong><p>Add medicines to your cart to check out.</p><Link className="ct-btn primary" href="/search">Browse medicines</Link></div>}
        {error && <div className="recovery-error pu-alert" role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}

        {group && signedIn && (
          <div className="co-layout">
            <div className="co-main">
              {groups.length > 1 && (
                <section className="co-card" aria-label="Pharmacy for this checkout">
                  <h2><Store size={22} /> Pharmacy</h2>
                  <p className="pu-muted">Orders are placed with one pharmacy at a time. The others stay in your cart.</p>
                  <div className="co-radios">
                    {groups.map((g) => <label className={`co-radio ${g.vendorId === group.vendorId ? "on" : ""}`} key={g.vendorId}><input checked={g.vendorId === group.vendorId} name="co-vendor" onChange={() => setVendorId(g.vendorId)} type="radio" /><span><strong>{g.businessName}</strong><small>{g.unitCount} item{g.unitCount === 1 ? "" : "s"} · {rupees(g.estimatedSubtotalPaise)}</small></span></label>)}
                  </div>
                </section>
              )}

              <section className="co-card">
                <h2><MapPin size={22} /> Delivery Address <button className="co-add" onClick={() => { setFormError(""); setForm({ id: null, draft: { ...EMPTY_DRAFT, isDefault: addresses.length === 0 } }); }} type="button"><Plus size={16} /> Add New Address</button></h2>
                {loadingAddr && !addresses.length && <p className="pu-muted">Loading your saved addresses…</p>}
                <ul className="co-addrs" role="radiogroup" aria-label="Delivery address">
                  {addresses.map((a) => (
                    <li className={`co-addr ${a.id === addressId ? "on" : ""}`} key={a.id}>
                      <label>
                        <input checked={a.id === addressId} name="co-address" onChange={() => setAddressId(a.id)} type="radio" />
                        <span className="co-dot" />
                        <span className="co-addr-body">
                          <strong>{a.label}{a.isDefault && <em>Default</em>}</strong>
                          <small>{a.address}</small>
                          {identity?.phone && <small className="ph">+91 {identity.phone}</small>}
                        </span>
                      </label>
                      <button className="co-edit" onClick={() => { setFormError(""); setForm({ id: a.id, draft: { label: a.label, address: a.address, latitude: a.latitude, longitude: a.longitude, isDefault: a.isDefault } }); }} type="button"><Pencil size={16} /> Edit</button>
                    </li>
                  ))}
                </ul>
                {address && distanceKm !== undefined && <p className={`co-zone ${inRadius ? "ok" : "bad"}`}><MapPin size={14} /> {inRadius ? `About ${distanceKm.toFixed(1)} km from ${group.businessName}, inside its published service area.` : `About ${distanceKm.toFixed(1)} km away — outside this pharmacy's published service area.`}</p>}
              </section>

              <section className="co-card">
                <h2><Truck size={22} /> Delivery Options</h2>
                <div className="co-opts" role="radiogroup" aria-label="Delivery option">
                  {OPTIONS.map((o) => {
                    const a = availability[o.id];
                    const Icon = o.icon;
                    return (
                      <label className={`co-opt ${method === o.id ? "on" : ""} ${a.ok ? "" : "off"}`} key={o.id}>
                        <input checked={method === o.id} disabled={!a.ok} name="co-method" onChange={() => setMethod(o.id)} type="radio" />
                        <span className="co-dot" />
                        <Icon size={24} strokeWidth={1.6} />
                        <span className="co-opt-body"><strong>{o.title}</strong><small>{a.ok ? o.note : a.why}</small></span>
                        <b>{deliveryFeePaiseFor(o.id) === 0 ? "Free" : rupees(deliveryFeePaiseFor(o.id))}</b>
                      </label>
                    );
                  })}
                </div>
                <p className="co-fine"><Info size={13} /> The delivery charge is set by Medby for each option and confirmed when the order is placed. Final availability is re-checked securely at that time. Time-slot selection isn&apos;t offered.</p>
              </section>
            </div>

            <aside className="co-side">
              <section className="co-card co-summary">
                <h2><ShoppingCart size={22} /> Order Summary <small>({group.unitCount} item{group.unitCount === 1 ? "" : "s"})</small> <button className="pu-link" onClick={() => setItemsOpen((v) => !v)} type="button">{itemsOpen ? "Hide Items" : "View Items"}</button></h2>
                {itemsOpen && <ul className="co-items">{group.lines.map((l) => <li key={l.inventoryId}><span>{l.productName} × {l.quantity}</span><b>{rupees(l.salePricePaise * l.quantity)}</b></li>)}</ul>}
                <dl>
                  <div><dt>Item Total (MRP)</dt><dd>{rupees(mrpTotal)}</dd></div>
                  {discount > 0 && <div className="disc"><dt>Discount</dt><dd>- {rupees(discount)}</dd></div>}
                  <div><dt>GST (estimated)</dt><dd>{rupees(group.estimatedTaxPaise)}</dd></div>
                  <div><dt>Delivery Charges</dt><dd>{fee === 0 ? "Free" : rupees(fee)}</dd></div>
                  <div className="pay"><dt>Estimated Amount</dt><dd>{rupees(payable)}</dd></div>
                </dl>
                <p className="ct-fine">Final price, GST, stock and delivery are confirmed by the pharmacy when you place the order.</p>
              </section>

              {rxNeeded && (
                <section className="co-rx" role="note">
                  <Info size={24} />
                  <div>
                    <strong>Prescription required</strong>
                    {rxUsable.length === 0
                      ? <p>This order includes prescription medicines. <Link href="/prescription-upload">Upload a prescription</Link> for {group.businessName} to continue.</p>
                      : <p>{rxUsable.length === 1 ? `Prescription ${rxUsable[0].prescriptionNumber}` : `${rxUsable.length} prescriptions`} available ({rxUsable.map((r) => (r.status === "approved" ? "approved" : "awaiting pharmacist review")).join(", ")}). You select it at the payment step. Medicines are dispatched only after the pharmacist approves. <Link href="/prescription-status">Track status</Link></p>}
                  </div>
                </section>
              )}

              <ul className="ct-trust co-trust">
                <li><ShieldCheck size={28} strokeWidth={1.5} /><span><strong>Licensed Pharmacies</strong><small>Fulfilled by approved partners</small></span></li>
                <li><Truck size={28} strokeWidth={1.5} /><span><strong>PIN-checked Delivery</strong><small>Service area confirmed</small></span></li>
                <li><Wallet size={28} strokeWidth={1.5} /><span><strong>Safe Payments</strong><small>Online or cash on delivery</small></span></li>
              </ul>
            </aside>
          </div>
        )}

        {group && signedIn && (
          <div className="co-foot">
            <Link className="pu-back" href="/cart"><ArrowLeft size={18} /> Back to Cart</Link>
            <div className="co-sticky-total"><small>Estimated Amount</small><strong>{rupees(payable)}</strong></div>
            <button className="pu-continue" disabled={continuing || !address} onClick={proceed} type="button">Continue to Payment <ArrowRight size={19} /></button>
          </div>
        )}
      </div>

      {form && (
        <div className="sr-drawer-scrim ct-scrim" onClick={() => !saving && addresses.length > 0 && setForm(null)}>
          <div aria-labelledby="co-af-t" aria-modal="true" className="co-modal" onClick={(e) => e.stopPropagation()} role="dialog">
            <div className="co-modal-head"><h2 id="co-af-t">{form.id ? "Edit Address" : "Add New Address"}</h2>{addresses.length > 0 && <button aria-label="Close" onClick={() => setForm(null)} type="button"><X size={20} /></button>}</div>
            <label className="pu-field"><span>Label *</span><input maxLength={60} onChange={(e) => setForm((f) => (f ? { ...f, draft: { ...f.draft, label: e.target.value } } : f))} placeholder="Home, Work, Parent's home" value={form.draft.label} /></label>
            <label className="pu-field"><span>Complete delivery address *</span><textarea maxLength={600} onChange={(e) => setForm((f) => (f ? { ...f, draft: { ...f.draft, address: e.target.value } } : f))} rows={3} value={form.draft.address} /></label>
            <GeoLocationPicker label="Delivery map pin" latitude={form.draft.latitude} longitude={form.draft.longitude} onChange={(loc) => setForm((f) => (f ? { ...f, draft: { ...f.draft, latitude: loc.latitude, longitude: loc.longitude } } : f))} />
            <label className="customer-default-toggle"><input checked={form.draft.isDefault} disabled={Boolean(form.id && addresses.find((a) => a.id === form.id)?.isDefault)} onChange={(e) => setForm((f) => (f ? { ...f, draft: { ...f.draft, isDefault: e.target.checked } } : f))} type="checkbox" /> Use as my default delivery address</label>
            {formError && <p className="pu-err" role="alert">{formError}</p>}
            <div className="co-modal-actions">
              {addresses.length > 0 && <button disabled={saving} onClick={() => setForm(null)} type="button">Cancel</button>}
              <button className="primary" disabled={saving} onClick={() => void saveAddress()} type="button">{saving ? "Saving…" : form.id ? "Update address" : "Save address"}</button>
            </div>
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

