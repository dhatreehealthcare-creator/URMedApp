"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronRight,
  ClipboardList,
  CloudUpload,
  Factory,
  FlaskConical,
  Home as HomeIcon,
  MapPin,
  Minus,
  Package,
  Pill,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  Truck,
  UserRound,
  Zap,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { getAuthClient } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES, medicineDetailUrl } from "../lib/storefront-navigation";
import { loadStoredCustomerCart, loadStoredCustomerPincode, saveStoredCustomerPincode } from "../lib/customer-cart";
import { addCatalogOfferToCart } from "../lib/storefront-cart-actions";
import type { CatalogAlternativeEntry, CatalogClinicalInfo, CatalogItemDto, CatalogSimilarNonEquivalentEntry } from "../lib/customer-catalog";
import { MedicineSearchInput } from "./medicine-search-input";
import type { ReferenceMedicineInfo } from "../lib/medicine-info";
import type { DetailKey } from "../lib/medicine-detail-text";

/** Headings for the unreviewed text, tab by tab. "closed" parts open when tapped; warnings are never closed. */
const REFERENCE_SECTIONS: Record<string, [DetailKey, string, "closed"?][]> = {
  details: [["about", "About the medicine"], ["howItWorks", "How it works", "closed"], ["faqs", "Common questions", "closed"]],
  uses: [["indications", "Used for"]],
  dosage: [["howToUse", "How to take it"], ["missedDose", "If you miss a dose"], ["dosage", "Show usual dosage", "closed"]],
  effects: [["sideEffects", "Possible side effects"]],
  safety: [["doNotUse", "Do not use if"], ["precautions", "Take care if you have"], ["pregnancy", "Pregnancy"], ["breastFeeding", "Breast feeding"], ["children", "Children"], ["elderly", "Older people"], ["alcohol", "Alcohol"], ["interactions", "Other medicines"], ["storage", "Storage"], ["advice", "Advice"]],
};

type DetailPayload = {
  product: CatalogItemDto;
  categoryName?: string;
  clinicalInfo: CatalogClinicalInfo;
  referenceInfo?: ReferenceMedicineInfo | null;
  alternatives: CatalogAlternativeEntry[];
  verifiedAlternatives?: CatalogAlternativeEntry[];
  unverifiedAlternatives?: CatalogAlternativeEntry[];
  similarNonEquivalent?: CatalogSimilarNonEquivalentEntry[];
  emptyMessage: string | null;
  verifiedEmptyMessage?: string | null;
  policy: { automaticSubstitution: false; clinicalNotice: string };
  error?: string;
};

const MISMATCH_LABELS: Record<string, string> = {
  missing_ingredients: "Missing ingredient(s)",
  extra_ingredients: "Extra ingredient(s)",
  different_ingredients: "Different salt composition",
  strength_mismatch: "Different strength",
  dosage_form_mismatch: "Different dosage form",
  route_mismatch: "Different route",
  release_type_mismatch: "Release profile mismatch (IR vs XR)",
  inactive_product: "Inactive",
  unapproved_product: "Pending approval",
};

const TABS = [
  { id: "details", label: "Product Details" },
  { id: "composition", label: "Composition" },
  { id: "uses", label: "Uses" },
  { id: "dosage", label: "Dosage" },
  { id: "effects", label: "Side Effects" },
  { id: "safety", label: "Safety Advice" },
  { id: "manufacturer", label: "Manufacturer" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const rupees = (paise: number | null | undefined) => (paise === null || paise === undefined || !Number.isFinite(paise) ? "" : `₹${(paise / 100).toFixed(2)}`);
const pct = (p: CatalogItemDto) => (p.mrpPaise && p.salePricePaise && p.mrpPaise > p.salePricePaise ? Math.round(((p.mrpPaise - p.salePricePaise) / p.mrpPaise) * 100) : 0);

export function MedicineDetailClient({ productId, initialPincode = "" }: { productId: number; initialPincode?: string }) {
  const router = useRouter();
  const [pincode, setPincode] = useState(initialPincode);
  const [pincodeInput, setPincodeInput] = useState(initialPincode);
  const [data, setData] = useState<DetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [retry, setRetry] = useState(0);
  const [cartCount, setCartCount] = useState(0);
  const [addedId, setAddedId] = useState(0);
  const [toast, setToast] = useState("");
  const [qty, setQty] = useState(1);
  const [tab, setTab] = useState<TabId>("details");
  const [headerQuery, setHeaderQuery] = useState("");
  const [pinOpen, setPinOpen] = useState(false);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);

  useEffect(() => {
    if (initialPincode) { saveStoredCustomerPincode(initialPincode); return; }
    const stored = loadStoredCustomerPincode();
    if (stored) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPincode(stored); setPincodeInput(stored);
    }
  }, [initialPincode]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setCartCount(loadStoredCustomerCart().reduce((s, i) => s + i.quantity, 0)); }, []);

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

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      /* eslint-disable-next-line react-hooks/set-state-in-effect */
      setLoading(true); setError(""); setNotFound(false);
      try {
        const qs = /^\d{6}$/.test(pincode) ? `?pincode=${pincode}` : "";
        const response = await fetch(`/api/catalog/${productId}${qs}`, { signal: controller.signal });
        const payload = (await response.json()) as DetailPayload;
        if (response.status === 404) { setNotFound(true); return; }
        if (!response.ok) throw new Error(payload.error || "Medicine details could not be loaded");
        setData(payload);
        setQty(1);
      } catch (reason) {
        if ((reason as Error).name !== "AbortError") setError(reason instanceof Error ? reason.message : "Medicine details could not be loaded");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [productId, pincode, retry]);

  const product = data?.product ?? null;
  const clinical = data?.clinicalInfo ?? null;
  const verified = data?.verifiedAlternatives ?? (data?.alternatives ?? []).filter((a) => a.governanceVerified);
  const unverified = data?.unverifiedAlternatives ?? (data?.alternatives ?? []).filter((a) => !a.governanceVerified);
  const alternatives = [...verified, ...unverified];
  const nonEq = data?.similarNonEquivalent ?? [];
  const serviceable = Boolean(product?.inventoryId && (!pincode || product?.pincodeAvailability?.serviceable));
  const maxQty = Math.max(1, Number(product?.availableQuantity ?? 1));

  const addLine = useCallback((item: CatalogItemDto, quantity: number): boolean => {
    const count = addCatalogOfferToCart(item, quantity);
    if (count === null) { router.push("/search"); return false; }
    setCartCount(count);
    return true;
  }, [router]);

  const addToCart = (item: CatalogItemDto, quantity = 1) => {
    if (!addLine(item, quantity)) return;
    setAddedId(item.inventoryId ?? 0);
    setToast(`${item.name} added to cart`);
    window.setTimeout(() => { setAddedId((c) => (c === item.inventoryId ? 0 : c)); setToast(""); }, 1800);
  };

  const buyNow = (item: CatalogItemDto) => {
    // Same cart + checkout workflow: add the line, then open the existing checkout (auth / Rx rules apply there).
    if (addLine(item, qty)) router.push("/checkout");
  };

  const applyPincode = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pincodeInput.replace(/\D/g, "").slice(0, 6);
    setPincodeInput(cleaned);
    const next = cleaned.length === 6 ? cleaned : "";
    setPincode(next); saveStoredCustomerPincode(next); setPinOpen(false);
  };

  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");

  /** The unreviewed text for a tab, under its warning, or null when there is none. */
  const reference = (id: string): React.ReactNode => {
    const info = data?.referenceInfo;
    if (!info) return null;
    // The short lists read better than the long text, so the text is only used when there is no list.
    const items = id === "uses" ? info.uses : id === "effects" ? info.sideEffects : [];
    const sections = items.length ? [] : (REFERENCE_SECTIONS[id] ?? []).filter(([key]) => info.details?.[key]);
    if (!items.length && !sections.length) return null;
    return <>
      <p className="md-review-note" role="note"><AlertTriangle size={14} /> From a general medicine database, not reviewed by a Medby pharmacist. It may be incomplete or wrong. Ask your doctor or pharmacist before relying on it.</p>
      {items.length > 0 && <ul className="md-reference-list">{items.map((item) => <li key={item}>{item}</li>)}</ul>}
      {sections.map(([key, heading, closed]) => closed
        ? <details className="md-reference-more" key={key}><summary>{heading}</summary>{key === "dosage" && <p><b>Follow your doctor&apos;s prescription.</b></p>}<p>{info.details[key]}</p></details>
        : <div className="md-reference-text" key={key}><h3>{heading}</h3><p>{info.details[key]}</p></div>)}
    </>;
  };

  const tabBody = (): React.ReactNode => {
    if (!product || !clinical) return null;
    const pending = <p className="md-pending">This section has not yet been reviewed or verified by Medby&apos;s clinical team, so no information is shown. Please follow your doctor&apos;s or pharmacist&apos;s advice.</p>;
    const unreviewed = reference(tab);
    switch (tab) {
      case "details": return <><p>{clinical.plainDescription || product.composition || "Product overview is pending clinical review."}{clinical.howItWorks ? <><br /><br /><b>How it works: </b>{clinical.howItWorks}</> : null}</p>{clinical.plainDescription ? null : unreviewed}</>;
      case "composition":
        return product.ingredients.length
          ? <ul className="md-ingredients">{product.ingredients.map((ing, i) => <li key={`${ing.normalizedName}-${i}`}><span>{ing.name}</span><b>{[ing.strengthValue, ing.strengthUnit].filter(Boolean).join(" ") || "As per pack"}</b></li>)}</ul>
          : <p>{product.composition || "Composition is under catalogue verification."}</p>;
      case "uses": return clinical.approvedUses ? <p>{clinical.approvedUses}</p> : unreviewed ?? pending;
      case "dosage": return clinical.directionsForUse ? <p>{clinical.directionsForUse}</p> : unreviewed ?? pending;
      case "effects": return clinical.commonSideEffects ? <p>{clinical.commonSideEffects}</p> : unreviewed ?? pending;
      case "safety": return clinical.importantWarnings || clinical.storageInstructions
        ? <>{clinical.importantWarnings && <p>{clinical.importantWarnings}</p>}{clinical.storageInstructions && <p><b>Storage: </b>{clinical.storageInstructions}</p>}</>
        : unreviewed ?? pending;
      case "manufacturer": return <p><b>{product.manufacturer || product.marketer || "Not specified"}</b>{product.marketer && product.marketer !== product.manufacturer ? <><br />Marketed by {product.marketer}</> : null}</p>;
    }
  };

  const deliveryLine = () => {
    if (!product) return null;
    if (!product.inventoryId) return "Currently out of stock in live pharmacies.";
    if (!pincode) return "Enter your PIN code to check delivery to your area.";
    const a = product.pincodeAvailability;
    if (!a?.serviceable) return `Not deliverable to PIN ${pincode} from ${product.branchName || product.pharmacyName}.`;
    return `${a.deliveryAvailable ? "Delivery available" : "Pickup only"} from ${product.pharmacyName}${product.branchName && product.branchName !== product.pharmacyName ? ` (${product.branchName})` : ""}${a.estimatedEtaMinutes ? ` · about ${a.estimatedEtaMinutes} min` : ""}.`;
  };

  const discount = product ? pct(product) : 0;
  const priceText = product ? (product.inventoryId ? rupees(product.salePricePaise) : product.referenceSalePricePaise !== null ? `Ref ${rupees(product.referenceSalePricePaise)}` : "Price on stock check") : "";
  const packText = product ? product.packaging || product.packDescription || `${product.unitsPerPack} unit(s)` : "";
  const shortDesc = clinical?.plainDescription ?? "";

  return (
    <main className="site-shell mb-home md-page">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={cartCount}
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
          <form className="pin-checker-inline" onSubmit={applyPincode}>
            <MapPin size={16} />
            <input aria-label="Delivery PIN code" inputMode="numeric" maxLength={6} onChange={(e) => setPincodeInput(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6-digit PIN (e.g. 500081)" value={pincodeInput} />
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
          <ChevronRight size={14} /><Link href="/search">Medicines</Link>
          {data?.categoryName && <><ChevronRight size={14} /><span>{data.categoryName}</span></>}
          {product && <><ChevronRight size={14} /><span aria-current="page">{product.name}</span></>}
        </nav>

        {loading && !product && (
          <div className="md-skeleton" aria-busy="true"><div className="a" /><div className="b" /><div className="c" /></div>
        )}
        {error && (
          <div className="sr-state error" role="alert"><strong>We couldn’t load this medicine</strong><p>{error}</p><button onClick={() => setRetry((n) => n + 1)} type="button">Retry</button></div>
        )}
        {notFound && (
          <div className="sr-state"><strong>Medicine not found</strong><p>This medicine may no longer be listed.</p><button onClick={() => router.push("/search")} type="button">Browse medicines</button></div>
        )}

        {product && clinical && !notFound && (
          <>
            <section className="md-hero">
              <div className="md-gallery">
                <div className="md-main-img">
                  {product.imageUrl
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img alt={`${product.name} pack`} src={product.imageUrl} />
                    : <div className="md-noimg"><Pill size={64} strokeWidth={1.3} /><span>Image not available</span></div>}
                </div>
              </div>

              <div className="md-info">
                <h1>{product.name}{packText ? ` (${packText})` : ""}</h1>
                <p className="md-by">By <b>{product.manufacturer || product.marketer || "Manufacturer not specified"}</b></p>
                <div className="md-tags">
                  <span className={`md-tag ${product.prescriptionRequired ? "rx" : "otc"}`}>{product.prescriptionRequired ? "Rx" : "OTC"}</span>
                  {data?.categoryName && <span className="md-tag cat">{data.categoryName}</span>}
                  {product.drugSchedule && product.drugSchedule !== "UNCLASSIFIED" && <span className="md-tag sched">Schedule {product.drugSchedule}</span>}
                </div>
                {shortDesc && <p className="md-short">{shortDesc.length > 220 ? `${shortDesc.slice(0, 217)}…` : shortDesc}</p>}
                <div className="md-features">
                  <div><ShieldAlert size={26} strokeWidth={1.5} /><span>{product.prescriptionRequired ? <>Prescription<br />Required</> : <>Prescription<br />Not Required</>}</span></div>
                  <div><ShieldCheck size={26} strokeWidth={1.5} /><span>Licensed<br />Pharmacy</span></div>
                  <div><UserRound size={26} strokeWidth={1.5} /><span>{clinical.needsClinicalReview ? <>Clinical review<br />pending</> : <>Clinically<br />Reviewed</>}</span></div>
                </div>
              </div>

              <aside className="md-buy" aria-label="Purchase">
                <div className="md-price">
                  <strong>{priceText}</strong>
                  {discount > 0 && <del>{rupees(product.mrpPaise)}</del>}
                  {discount > 0 && <span className="sr-off md-off">{discount}% OFF</span>}
                </div>
                <p className="md-gst">{product.gstPercent ? `GST ${product.gstPercent}% applies as per product` : "Taxes as applicable"}{product.unitPricePaise !== null && product.inventoryId ? ` · ${rupees(product.unitPricePaise)} / unit` : ""}</p>

                <h2 className="md-label">Pack Size</h2>
                <div className="md-packs">
                  <button aria-pressed="true" className="md-pack on" type="button">
                    <span className="tick"><Check size={12} strokeWidth={3} /></span>
                    <b>{packText}</b>
                    <small>{priceText}</small>
                  </button>
                </div>

                <h2 className="md-label">Quantity</h2>
                <div className="md-qty" role="group" aria-label="Quantity">
                  <button aria-label="Decrease quantity" disabled={qty <= 1 || !product.inventoryId} onClick={() => setQty((q) => Math.max(1, q - 1))} type="button"><Minus size={16} /></button>
                  <output aria-live="polite">{qty}</output>
                  <button aria-label="Increase quantity" disabled={!product.inventoryId || qty >= maxQty} onClick={() => setQty((q) => Math.min(maxQty, q + 1))} type="button"><Plus size={16} /></button>
                </div>
                {product.inventoryId && qty >= maxQty && <p className="md-stock">Maximum available quantity ({maxQty})</p>}

                {product.inventoryId ? (
                  <>
                    <button className="md-cta primary" disabled={!serviceable} onClick={() => addToCart(product, qty)} type="button">
                      <ShoppingCart size={18} /> {!serviceable ? `Unavailable for PIN ${pincode}` : addedId === product.inventoryId ? "Added to Cart" : "Add to Cart"}
                    </button>
                    <button className="md-cta outline" disabled={!serviceable} onClick={() => buyNow(product)} type="button"><Zap size={18} /> Buy Now</button>
                  </>
                ) : (
                  <Link className="md-cta outline" href="/prescription-upload"><CloudUpload size={18} /> Upload Rx for assistance</Link>
                )}

                <div className="md-deliver">
                  <div className="row"><MapPin size={18} /><span>Deliver to <b>{pincode ? `PIN ${pincode}` : "your location"}</b></span><button className="chg" onClick={() => setPinOpen(true)} type="button">Change</button></div>
                  <div className="row"><Truck size={18} /><span>{deliveryLine()}</span></div>
                </div>
              </aside>
            </section>

            <section className="md-tabs-card">
              <div className="md-tabs" role="tablist" aria-label="Product information">
                {TABS.map((t) => (
                  <button aria-controls={`md-panel-${t.id}`} aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} id={`md-tab-${t.id}`} key={t.id} onClick={() => setTab(t.id)} role="tab" type="button">{t.label}</button>
                ))}
              </div>
            </section>

            <section className="md-about">
              <div className="md-about-text" role="tabpanel" id={`md-panel-${tab}`} aria-labelledby={`md-tab-${tab}`}>
                <h2>{tab === "details" ? "About this Medicine" : TABS.find((t) => t.id === tab)?.label}</h2>
                {tab === "dosage" && <p className="md-overdose" role="note"><ShieldAlert size={18} /><span><b>Taken too much?</b> Get medical help immediately, even if you feel well. <a href="tel:112">Call 112</a></span></p>}
                {tabBody()}
                {clinical.needsClinicalReview && !reference(tab) && (
                  <p className="md-review-note"><AlertTriangle size={14} /> Clinical overview not yet reviewed; only verified pack and regulatory fields are shown as facts.</p>
                )}
              </div>
              <dl className="md-specs">
                <div><FlaskConical size={22} strokeWidth={1.5} /><span><dt>Composition</dt><dd>{product.composition || product.genericName || "Under verification"}</dd></span></div>
                <div><Package size={22} strokeWidth={1.5} /><span><dt>Pack Size</dt><dd>{packText}</dd></span></div>
                <div><Pill size={22} strokeWidth={1.5} /><span><dt>Dosage Form</dt><dd>{product.dosageForm || "Not specified"}</dd></span></div>
                <div><Factory size={22} strokeWidth={1.5} /><span><dt>Manufacturer</dt><dd>{product.manufacturer || product.marketer || "Not specified"}</dd></span></div>
              </dl>
            </section>

            <section className="md-alts" aria-labelledby="alt-h">
              <div className="md-alts-head">
                <h2 id="alt-h">Alternative Medicines <small>(Same Composition)</small></h2>
                <span className="safety-policy-pill"><ShieldAlert size={14} /> No automatic substitution</span>
                {alternatives.length > 0 && <Link className="md-viewall" href={`/medicines/${product.id}/alternatives${pincode ? `?pincode=${pincode}` : ""}`}>View All Alternatives <ArrowRight size={14} /></Link>}
              </div>
              {alternatives.length === 0 ? (
                <div className="sr-state" data-testid="no-verified-alternatives">
                  <p>{data?.verifiedEmptyMessage || data?.emptyMessage || "No exact-match alternative brands are listed yet for this salt, strength, form and release profile."}</p>
                </div>
              ) : (
                <div className="md-alt-row">
                  {alternatives.map((alt) => {
                    const ap = pct(alt);
                    const blocked = !alt.inventoryId || Boolean(pincode && !alt.pincodeAvailability?.serviceable);
                    return (
                      <article className="md-alt" key={alt.id}>
                        <Link className="md-alt-img" href={medicineDetailUrl(alt.id, pincode)} aria-label={alt.name}>
                          {alt.imageUrl ? /* eslint-disable-next-line @next/next/no-img-element */ <img alt="" loading="lazy" src={alt.imageUrl} /> : <Pill size={36} strokeWidth={1.4} />}
                        </Link>
                        <h3><Link href={medicineDetailUrl(alt.id, pincode)}>{alt.name}</Link></h3>
                        <p className="sr-pack">({alt.packaging || `${alt.unitsPerPack} unit(s)`})</p>
                        <p className="sr-brand">{alt.manufacturer || alt.marketer}</p>
                        <div className="sr-price-row">
                          <strong>{alt.salePricePaise !== null ? rupees(alt.salePricePaise) : "Price on stock check"}</strong>
                          {ap > 0 && <del>{rupees(alt.mrpPaise)}</del>}
                          {ap > 0 && <span className="sr-off">{ap}% OFF</span>}
                        </div>
                        {alt.savingsBadge && <small className="md-save">{alt.savingsBadge} vs this brand</small>}
                        {!alt.governanceVerified && <small className="md-unverified">Exact match · link review pending</small>}
                        <button className="sr-add" disabled={blocked} onClick={() => addToCart(alt)} type="button">
                          <ShoppingCart size={16} /> {!alt.inventoryId ? "Out of stock" : blocked ? "Unavailable" : addedId === alt.inventoryId ? "Added" : "Add to Cart"}
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
              {data?.policy.clinicalNotice && <p className="sr-note">{data.policy.clinicalNotice}</p>}

              {nonEq.length > 0 && (
                <div className="non-eq-panel" aria-label="Similar but non-equivalent medicines">
                  <div className="non-eq-head">
                    <h3>Similar names or ingredients — not equivalent</h3>
                    <small>Excluded automatically due to ingredient, strength, dosage form, route, or release-type differences.</small>
                  </div>
                  <div className="non-eq-list">
                    {nonEq.map((item) => (
                      <div className="non-eq-item" key={item.id}>
                        <div>
                          <strong><Link href={medicineDetailUrl(item.id, pincode)}>{item.name}</Link></strong>
                          <small>{item.composition} · {[item.dosageForm, item.releaseType?.replaceAll("_", " ")].filter(Boolean).join(" · ")}</small>
                        </div>
                        <div className="non-eq-reasons">{item.mismatchReasons.map((r) => <span className="mismatch-chip" key={r}>{MISMATCH_LABELS[r] ?? r}</span>)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {toast && <div className="sr-toast" role="status">{toast} <Link href="/cart">View cart <ArrowRight size={13} /></Link></div>}
      <nav className="mb-bottom-nav" aria-label="Primary">
        <Link href="/"><HomeIcon size={22} /><span>Home</span></Link>
        <Link className="on" href="/search"><Search size={22} /><span>Search</span></Link>
        <Link href="/prescription-upload"><CloudUpload size={22} /><span>Upload Rx</span></Link>
        <Link href="/customer?section=history"><ClipboardList size={22} /><span>Orders</span></Link>
        <Link href="/customer"><UserRound size={22} /><span>Account</span></Link>
      </nav>
    </main>
  );
}

