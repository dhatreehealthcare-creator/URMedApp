"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronRight,
  ClipboardList,
  CloudUpload,
  Home as HomeIcon,
  Info,
  LayoutGrid,
  MapPin,
  Minus,
  Pill,
  Plus,
  Search,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  Truck,
  UserRound,
  Wallet,
  X,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { getAuthClient } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES, medicineDetailUrl } from "../lib/storefront-navigation";
import {
  groupCustomerCart,
  loadStoredCustomerCart,
  loadStoredCustomerPincode,
  reconcileCustomerCartWithOffers,
  saveStoredCustomerCart,
  saveStoredCustomerPincode,
  updateCustomerCartQuantity,
  type CustomerCartLine,
  type LiveInventoryOfferForCart,
} from "../lib/customer-cart";
import { MedicineSearchInput } from "./medicine-search-input";

const rupees = (paise: number) => `₹${(paise / 100).toFixed(2)}`;
const lineMrp = (l: CustomerCartLine) => (l.mrpPaise && l.mrpPaise > l.salePricePaise ? l.mrpPaise : l.salePricePaise);
const discountPct = (l: CustomerCartLine) => (l.mrpPaise && l.mrpPaise > l.salePricePaise ? Math.round(((l.mrpPaise - l.salePricePaise) / l.mrpPaise) * 100) : 0);

export function CustomerCartClient() {
  const router = useRouter();
  const [cart, setCart] = useState<CustomerCartLine[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [validating, setValidating] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [confirmLine, setConfirmLine] = useState<CustomerCartLine | null>(null);
  const [pincode, setPincode] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [pinOpen, setPinOpen] = useState(false);
  const [headerQuery, setHeaderQuery] = useState("");
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const validateSeq = useRef(0);

  // Hydrate from the existing stored cart + PIN.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setCart(loadStoredCustomerCart());
    const pin = loadStoredCustomerPincode();
    setPincode(pin); setPinInput(pin);
    setHydrated(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    void getAuthClient().then(async (client) => {
      if (!client || !active) return;
      const apply = (s: { user: { email?: string | null; user_metadata?: Record<string, unknown> } } | null) => {
        if (!active) return;
        if (!s) { setAccountLabel(null); return; }
        const m = s.user.user_metadata ?? {};
        setAccountLabel((m.name as string) || (m.owner_name as string) || s.user.email?.split("@")[0] || "Account");
      };
      const { data: { session } } = await client.auth.getSession();
      apply(session);
      const { data: sub } = client.auth.onAuthStateChange((_e, s) => apply(s));
      unsub = () => sub.subscription.unsubscribe();
    });
    return () => { active = false; unsub?.(); };
  }, []);

  const commit = useCallback((lines: CustomerCartLine[]) => { setCart(lines); saveStoredCustomerCart(lines); }, []);

  // Revalidate stock/price against the live inventory API (same reconcile rules the checkout uses).
  const revalidate = useCallback(async (lines: CustomerCartLine[], pin: string) => {
    if (!lines.length) return;
    const sig = `${pin}|${lines.map((l) => `${l.inventoryId}x${l.quantity}`).join(",")}`;
    const last = Number(sessionStorage.getItem("medby_cart_validated_at") ?? 0);
    if (sessionStorage.getItem("medby_cart_validated_sig") === sig && Date.now() - last < 30_000) return;
    const seq = ++validateSeq.current;
    setValidating(true);
    try {
      const names = [...new Set(lines.map((l) => l.productName))];
      const offers: LiveInventoryOfferForCart[] = [];
      for (const name of names) {
        const params = new URLSearchParams({ q: name });
        if (pin) params.set("pincode", pin);
        const res = await fetch(`/api/inventory?${params}`, { cache: "no-store" });
        if (!res.ok) throw new Error("inventory");
        const payload = (await res.json()) as { inventory: LiveInventoryOfferForCart[] };
        offers.push(...payload.inventory);
      }
      if (seq !== validateSeq.current) return;
      sessionStorage.setItem("medby_cart_validated_at", String(Date.now()));
      sessionStorage.setItem("medby_cart_validated_sig", sig);
      const result = reconcileCustomerCartWithOffers(loadStoredCustomerCart(), offers);
      if (result.changed) commit(result.lines);
      if (result.unavailableLines.length) setNotice({ tone: "warn", text: `No longer available and removed: ${result.unavailableLines.map((l) => l.productName).join(", ")}.` });
      else if (result.adjustedLines.length) setNotice({ tone: "info", text: `Price or stock updated for ${result.adjustedLines.map((l) => l.productName).join(", ")}.` });
      else setNotice(null);
    } catch {
      if (seq === validateSeq.current) setNotice({ tone: "info", text: "We couldn’t refresh live stock just now. Prices and stock are always rechecked when you place the order." });
    } finally {
      if (seq === validateSeq.current) setValidating(false);
    }
  }, [commit]);

  useEffect(() => {
    if (!hydrated) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void revalidate(loadStoredCustomerCart(), pincode);
  }, [hydrated, pincode, revalidate]);

  const setQty = (line: CustomerCartLine, next: number) => {
    const bounded = Math.max(1, Math.min(line.availableQuantity, 100, next));
    if (bounded === line.quantity) return;
    commit(updateCustomerCartQuantity(loadStoredCustomerCart(), line.inventoryId, bounded));
  };
  const removeLine = (line: CustomerCartLine) => {
    commit(updateCustomerCartQuantity(loadStoredCustomerCart(), line.inventoryId, 0));
    setConfirmLine(null);
  };
  const applyPin = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = pinInput.replace(/\D/g, "").slice(0, 6);
    const next = clean.length === 6 ? clean : "";
    setPinInput(clean); setPincode(next); saveStoredCustomerPincode(next); setPinOpen(false);
  };
  const checkoutGroup = (vendorId: number) => {
    // The existing checkout works one pharmacy at a time and starts with the first stored line.
    const current = loadStoredCustomerCart();
    const first = current.filter((l) => l.vendorId === vendorId);
    const rest = current.filter((l) => l.vendorId !== vendorId);
    saveStoredCustomerCart([...first, ...rest]);
    router.push("/checkout");
  };
  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");

  const groups = groupCustomerCart(cart);
  const itemCount = cart.reduce((s, l) => s + l.quantity, 0);
  const rxLines = cart.filter((l) => l.prescriptionRequired);
  const multi = groups.length > 1;

  const summary = (g: (typeof groups)[number]) => {
    const mrpTotal = g.lines.reduce((s, l) => s + lineMrp(l) * l.quantity, 0);
    const discount = Math.max(0, mrpTotal - g.estimatedSubtotalPaise);
    return { mrpTotal, discount, itemTotal: g.estimatedSubtotalPaise, tax: g.estimatedTaxPaise, payable: g.estimatedSubtotalPaise + g.estimatedTaxPaise };
  };

  const renderSummary = (g: (typeof groups)[number]) => {
    const s = summary(g);
    return (
      <div className="ct-summary">
        <h2>Order Summary{multi ? <small> · {g.businessName}</small> : null}</h2>
        <dl>
          <div><dt>MRP ({g.unitCount} item{g.unitCount === 1 ? "" : "s"})</dt><dd>{rupees(s.mrpTotal)}</dd></div>
          {s.discount > 0 && <div className="disc"><dt>Discount</dt><dd>- {rupees(s.discount)}</dd></div>}
          <div><dt>Item Total</dt><dd>{rupees(s.itemTotal)}</dd></div>
          <div><dt>GST (estimated)</dt><dd>{rupees(s.tax)}</dd></div>
          <div><dt>Delivery Charges <Info size={14} aria-label="Delivery charges depend on the delivery method you choose at checkout" /></dt><dd className="muted">At checkout</dd></div>
          <div className="pay"><dt>Estimated Amount</dt><dd>{rupees(s.payable)}</dd></div>
        </dl>
        <p className="ct-fine">Final price, GST, stock and delivery charge are confirmed by the pharmacy when you place the order.</p>
        {g.requiresPrescription && <p className="ct-fine warn"><AlertTriangle size={13} /> Needs a valid prescription at checkout.</p>}
        <button className="ct-checkout" onClick={() => checkoutGroup(g.vendorId)} type="button">
          Proceed to Checkout{multi ? ` · ${g.businessName}` : ""} <ArrowRight size={18} />
        </button>
      </div>
    );
  };

  return (
    <main className="site-shell mb-home md-page ct-page">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={itemCount}
        deliveryLabel={pincode ? `PIN ${pincode}` : undefined}
        onDeliveryClick={() => setPinOpen((v) => !v)}
        onSearchQueryChange={setHeaderQuery}
        onSearchSubmit={() => goSearch(headerQuery)}
        onSelectCategory={(label) => goSearch(STOREFRONT_CATEGORY_QUERIES[label] ?? label)}
        onSignOut={() => { void getAuthClient().then((c) => c?.auth.signOut()); }}
        searchQuery={headerQuery}
      />
      {pinOpen && (
        <div className="content-section pin-popover" role="region" aria-label="Change delivery PIN code">
          <form className="pin-checker-inline" onSubmit={applyPin}>
            <MapPin size={16} />
            <input aria-label="Delivery PIN code" inputMode="numeric" maxLength={6} onChange={(e) => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6-digit PIN (e.g. 500081)" value={pinInput} />
            <button type="submit">Apply PIN</button>
          </form>
        </div>
      )}

      <div className="content-section md-wrap">
        <form className="sr-mobile-search" onSubmit={(e) => { e.preventDefault(); goSearch(headerQuery); }} role="search">
          <Search size={18} />
          <MedicineSearchInput aria-label="Search medicines" onChange={(e) => setHeaderQuery(e.target.value)} placeholder="Search medicines, brands..." value={headerQuery} />
          <button aria-label="Search" type="submit"><Search size={18} /></button>
        </form>

        <nav className="sr-crumbs md-crumbs" aria-label="Breadcrumb">
          <Link className="sr-crumb-home" href="/"><HomeIcon size={16} /> Home</Link>
          <ChevronRight size={14} /><span aria-current="page">Cart</span>
        </nav>

        <h1 className="ct-title"><ShoppingCart size={30} strokeWidth={1.6} /> My Cart {hydrated && itemCount > 0 && <small>({itemCount} item{itemCount === 1 ? "" : "s"})</small>}</h1>

        {notice && <div className={`ct-notice ${notice.tone}`} role="status"><Info size={16} /> {notice.text}<button aria-label="Dismiss" onClick={() => setNotice(null)} type="button"><X size={14} /></button></div>}

        {!hydrated && <div className="alt-skel" aria-busy="true"><div /><div /></div>}

        {hydrated && cart.length === 0 && (
          <div className="sr-state ct-empty">
            <ShoppingCart size={44} strokeWidth={1.3} />
            <strong>Your cart is empty</strong>
            <p>Search for a medicine or upload a prescription to get started.</p>
            <div className="ct-empty-actions">
              <Link className="ct-btn primary" href="/search">Browse medicines</Link>
              <Link className="ct-btn" href="/prescription-upload">Upload prescription</Link>
            </div>
          </div>
        )}

        {hydrated && cart.length > 0 && (
          <div className="ct-layout">
            <div className="ct-main">
              {groups.map((g) => (
                <section className="ct-group" key={g.vendorId} aria-label={`Items from ${g.businessName}`}>
                  {multi && <div className="ct-group-head"><span>Sold by <b>{g.businessName}</b>{g.branchName && g.branchName !== g.businessName ? ` (${g.branchName})` : ""}</span><small>{g.unitCount} item{g.unitCount === 1 ? "" : "s"}</small></div>}
                  <ul className="ct-lines">
                    {g.lines.map((l) => {
                      const dp = discountPct(l);
                      const low = l.availableQuantity <= 5;
                      return (
                        <li className="ct-line" key={l.inventoryId}>
                          <Link className="ct-img" href={medicineDetailUrl(l.productId, pincode)} aria-label={l.productName}>
                            {l.imageUrl ? /* eslint-disable-next-line @next/next/no-img-element */ <img alt="" src={l.imageUrl} /> : <Pill size={34} strokeWidth={1.4} />}
                          </Link>
                          <div className="ct-info">
                            <div className="ct-name"><Link href={medicineDetailUrl(l.productId, pincode)}>{l.productName}</Link><span className={`md-tag ${l.prescriptionRequired ? "rx" : "otc"}`}>{l.prescriptionRequired ? "Rx" : "OTC"}</span></div>
                            {l.manufacturer && <p>{l.manufacturer}</p>}
                            {(l.composition || l.dosageForm) && <p>{[l.composition, l.dosageForm].filter(Boolean).join(" | ")}</p>}
                            {l.packLabel && <p>Pack of {l.packLabel}</p>}
                          </div>
                          <div className="ct-price">
                            <strong>{rupees(l.salePricePaise)}</strong>
                            {dp > 0 && <del>{rupees(lineMrp(l))}</del>}
                            {dp > 0 && <span className="sr-off">{dp}% OFF</span>}
                            <span className={`ct-stock ${low ? "low" : ""}`}><Check size={14} strokeWidth={3} /> {low ? `Only ${l.availableQuantity} left` : "In stock"}</span>
                          </div>
                          <div className="ct-actions">
                            <div className="md-qty" role="group" aria-label={`Quantity for ${l.productName}`}>
                              <button aria-label="Decrease quantity" disabled={l.quantity <= 1} onClick={() => setQty(l, l.quantity - 1)} type="button"><Minus size={16} /></button>
                              <output aria-live="polite">{l.quantity}</output>
                              <button aria-label="Increase quantity" disabled={l.quantity >= Math.min(l.availableQuantity, 100)} onClick={() => setQty(l, l.quantity + 1)} type="button"><Plus size={16} /></button>
                            </div>
                            <button aria-label={`Remove ${l.productName}`} className="ct-remove" onClick={() => setConfirmLine(l)} type="button"><Trash2 size={20} /></button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {multi && <div className="ct-group-summary">{renderSummary(g)}</div>}
                </section>
              ))}

              {rxLines.length > 0 && (
                <div className="ct-rx" role="note">
                  <span className="rxmark">Rx</span>
                  <div>
                    <strong>Prescription Required</strong>
                    <p>{rxLines.length} item{rxLines.length === 1 ? "" : "s"} in your cart require{rxLines.length === 1 ? "s" : ""} a valid prescription ({rxLines.map((l) => l.productName).join(", ")}). Select an uploaded prescription at checkout, or upload one now. A pharmacist reviews it before your order is processed.</p>
                  </div>
                  <Link className="ct-btn" href="/prescription-upload"><CloudUpload size={16} /> Upload prescription</Link>
                </div>
              )}
            </div>

            {!multi && (
              <aside className="ct-side" aria-label="Order summary">
                {renderSummary(groups[0])}
                <div className="ct-deliver">
                  <div className="row"><MapPin size={18} /><span>Deliver to <b>{pincode ? `PIN ${pincode}` : "your location"}</b></span><button className="chg" onClick={() => setPinOpen(true)} type="button">Change</button></div>
                  <div className="row"><Truck size={18} /><span>Delivery method, charge and availability are confirmed at checkout for your saved address.</span></div>
                </div>
              </aside>
            )}
          </div>
        )}

        {hydrated && cart.length > 0 && (
          <ul className="ct-trust">
            <li><ShieldCheck size={30} strokeWidth={1.5} /><span><strong>Licensed Pharmacies</strong><small>Orders fulfilled by approved partners</small></span></li>
            <li><Truck size={30} strokeWidth={1.5} /><span><strong>PIN-checked Delivery</strong><small>Serviceability confirmed for your area</small></span></li>
            <li><Wallet size={30} strokeWidth={1.5} /><span><strong>Safe Payments</strong><small>Online payment or cash on delivery</small></span></li>
          </ul>
        )}
        {validating && <p className="ct-validating" role="status">Checking latest stock and prices…</p>}
      </div>

      {confirmLine && (
        <div className="sr-drawer-scrim ct-scrim" onClick={() => setConfirmLine(null)}>
          <div aria-labelledby="ct-confirm-title" aria-modal="true" className="ct-confirm" onClick={(e) => e.stopPropagation()} role="dialog">
            <h2 id="ct-confirm-title">Remove item?</h2>
            <p>Remove <b>{confirmLine.productName}</b> from your cart?</p>
            <div><button onClick={() => setConfirmLine(null)} type="button">Keep it</button><button className="danger" onClick={() => removeLine(confirmLine)} type="button">Remove</button></div>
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
