"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  ClipboardList,
  CloudUpload,
  FlaskConical,
  Home as HomeIcon,
  Info,
  MapPin,
  Pill,
  Search,
  ShieldCheck,
  ShoppingCart,
  UserRound,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { getAuthClient } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES, medicineDetailUrl } from "../lib/storefront-navigation";
import { loadStoredCustomerCart, loadStoredCustomerPincode, saveStoredCustomerPincode } from "../lib/customer-cart";
import { addCatalogOfferToCart } from "../lib/storefront-cart-actions";
import type { CatalogAlternativeEntry, CatalogItemDto } from "../lib/customer-catalog";
import { MedicineSearchInput } from "./medicine-search-input";

type Payload = {
  product: CatalogItemDto;
  categoryName?: string;
  alternatives: CatalogAlternativeEntry[];
  similarNonEquivalent?: unknown[];
  emptyMessage: string | null;
  verifiedEmptyMessage?: string | null;
  policy: { automaticSubstitution: false; clinicalNotice: string };
  error?: string;
};
type Filter = "all" | "lower";
type Sort = "price_asc" | "price_desc" | "name_asc";

const SORTS: Array<{ value: Sort; label: string }> = [
  { value: "price_asc", label: "Price: Low to High" },
  { value: "price_desc", label: "Price: High to Low" },
  { value: "name_asc", label: "Brand: A to Z" },
];

const rupees = (p: number | null | undefined) => (p === null || p === undefined || !Number.isFinite(p) ? "—" : `₹${(p / 100).toFixed(2)}`);
const discount = (p: CatalogItemDto) => (p.mrpPaise && p.salePricePaise && p.mrpPaise > p.salePricePaise ? Math.round(((p.mrpPaise - p.salePricePaise) / p.mrpPaise) * 100) : 0);
const packOf = (p: CatalogItemDto) => p.packaging || p.packDescription || `${p.unitsPerPack} unit(s)`;
const priceOf = (p: CatalogItemDto) => p.salePricePaise ?? p.referenceSalePricePaise;
const unitOf = (p: CatalogItemDto) => p.unitPricePaise ?? p.referenceUnitPricePaise;

export function MedicineAlternativesClient({ productId, initialPincode = "" }: { productId: number; initialPincode?: string }) {
  const router = useRouter();
  const [pincode, setPincode] = useState(initialPincode);
  const [pinInput, setPinInput] = useState(initialPincode);
  const [pinOpen, setPinOpen] = useState(false);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [retry, setRetry] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("price_asc");
  const [cartCount, setCartCount] = useState(0);
  const [addedId, setAddedId] = useState(0);
  const [toast, setToast] = useState("");
  const [headerQuery, setHeaderQuery] = useState("");
  const [accountLabel, setAccountLabel] = useState<string | null>(null);

  useEffect(() => {
    if (initialPincode) { saveStoredCustomerPincode(initialPincode); return; }
    const stored = loadStoredCustomerPincode();
    if (stored) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPincode(stored); setPinInput(stored);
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
        const res = await fetch(`/api/catalog/${productId}${qs}`, { signal: controller.signal });
        const payload = (await res.json()) as Payload;
        if (res.status === 404) { setNotFound(true); return; }
        if (!res.ok) throw new Error(payload.error || "Alternatives could not be loaded");
        setData(payload);
      } catch (e) {
        if ((e as Error).name !== "AbortError") setError(e instanceof Error ? e.message : "Alternatives could not be loaded");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [productId, pincode, retry]);

  const product = data?.product ?? null;
  const all = useMemo(() => data?.alternatives ?? [], [data]);
  // "Lower Price": exact-match alternatives whose price per unit is below the selected medicine's (computed by the existing backend).
  const lower = useMemo(() => all.filter((a) => a.percentVsBaseline !== null && a.percentVsBaseline < 0), [all]);
  const shown = useMemo(() => {
    const base = filter === "lower" ? lower : all;
    const copy = [...base];
    copy.sort((a, b) => {
      if (sort === "name_asc") return a.name.localeCompare(b.name, "en", { sensitivity: "base" });
      const pa = priceOf(a), pb = priceOf(b);
      if (pa === null && pb === null) return 0;
      if (pa === null) return 1;
      if (pb === null) return -1;
      return sort === "price_asc" ? pa - pb : pb - pa;
    });
    return copy;
  }, [all, lower, filter, sort]);

  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");
  const add = (item: CatalogItemDto) => {
    const count = addCatalogOfferToCart(item, 1);
    if (count === null) { router.push("/search"); return; }
    setCartCount(count); setAddedId(item.inventoryId ?? 0); setToast(`${item.name} added to cart`);
    window.setTimeout(() => { setAddedId((c) => (c === item.inventoryId ? 0 : c)); setToast(""); }, 1800);
  };
  const applyPin = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = pinInput.replace(/\D/g, "").slice(0, 6);
    const next = clean.length === 6 ? clean : "";
    setPinInput(clean); setPincode(next); saveStoredCustomerPincode(next); setPinOpen(false);
  };

  const detailHref = product ? medicineDetailUrl(product.id, pincode) : "/search";
  const composition = product ? product.composition || product.genericName : "";
  const compareCols: CatalogItemDto[] = product ? [product, ...shown] : [];

  return (
    <main className="site-shell mb-home md-page alt-page">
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
          <ChevronRight size={14} /><Link href="/search">Medicines</Link>
          {data?.categoryName && <><ChevronRight size={14} /><span>{data.categoryName}</span></>}
          {product && <><ChevronRight size={14} /><Link href={detailHref}>{product.name}</Link></>}
          <ChevronRight size={14} /><span aria-current="page">Alternatives</span>
        </nav>

        {loading && !product && <div className="alt-skel" aria-busy="true"><div /><div /></div>}
        {error && <div className="sr-state error" role="alert"><strong>We couldn’t load alternatives</strong><p>{error}</p><button onClick={() => setRetry((n) => n + 1)} type="button">Retry</button></div>}
        {notFound && <div className="sr-state"><strong>Medicine not found</strong><p>This medicine may no longer be listed.</p><button onClick={() => router.push("/search")} type="button">Browse medicines</button></div>}

        {product && !notFound && (
          <>
            <section className="alt-summary">
              <Link className="alt-sum-img" href={detailHref} aria-label={product.name}>
                {product.imageUrl ? /* eslint-disable-next-line @next/next/no-img-element */ <img alt="" src={product.imageUrl} /> : <Pill size={44} strokeWidth={1.3} />}
              </Link>
              <div className="alt-sum-info">
                <h1><Link href={detailHref}>{product.name}</Link> <span>({packOf(product)})</span></h1>
                <p className="md-by">By <b>{product.manufacturer || product.marketer || "Manufacturer not specified"}</b></p>
                <div className="md-tags">
                  <span className={`md-tag ${product.prescriptionRequired ? "rx" : "otc"}`}>{product.prescriptionRequired ? "Rx" : "OTC"}</span>
                  {data?.categoryName && <span className="md-tag cat">{data.categoryName}</span>}
                  {composition && <span className="alt-comp-inline">{composition}</span>}
                </div>
              </div>
              <dl className="alt-sum-specs">
                <div><FlaskConical size={22} strokeWidth={1.5} /><span><dt>Composition</dt><dd>{composition || "Under verification"}</dd></span></div>
                <div><Pill size={22} strokeWidth={1.5} /><span><dt>Dosage Form</dt><dd>{product.dosageForm || "Not specified"}</dd></span></div>
              </dl>
            </section>

            <section className="alt-main" aria-labelledby="alt-title">
              <h2 id="alt-title">Alternative Medicines <small>(Same Composition)</small></h2>
              <p className="alt-desc">
                Other branded options with the same active ingredient, strength and dosage form{composition ? ` (${composition}${product.dosageForm ? ` – ${product.dosageForm}` : ""})` : ""}, matched by Medby&apos;s validated equivalence rules. Medby never switches your medicine automatically.
              </p>

              <div className="alt-controls">
                <div className="alt-chips" role="group" aria-label="Filter alternatives">
                  <button aria-pressed={filter === "all"} className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")} type="button">All Alternatives ({all.length})</button>
                  <button aria-pressed={filter === "lower"} className={filter === "lower" ? "on" : ""} onClick={() => setFilter("lower")} type="button">Lower Price ({lower.length})</button>
                </div>
                <label className="sr-sort alt-sort">
                  <span>Sort <em>by:</em> </span>
                  <select aria-label="Sort alternatives" onChange={(e) => setSort(e.target.value as Sort)} value={sort}>
                    {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                  <ChevronDown size={15} />
                </label>
              </div>

              {all.length === 0 ? (
                <div className="sr-state" data-testid="no-alternatives">
                  <strong>No exact-match alternatives yet</strong>
                  <p>{data?.verifiedEmptyMessage || data?.emptyMessage || "No other listed brand matches this salt, strength, dosage form and release profile."}</p>
                  <button onClick={() => router.push(detailHref)} type="button">Back to {product.name}</button>
                </div>
              ) : shown.length === 0 ? (
                <div className="sr-state"><strong>No lower-priced alternatives</strong><p>Every matching alternative costs the same or more per unit than {product.name}.</p><button onClick={() => setFilter("all")} type="button">Show all alternatives</button></div>
              ) : (
                <div className="alt-grid">
                  {shown.map((alt) => {
                    const dp = discount(alt);
                    const blocked = !alt.inventoryId || Boolean(pincode && !alt.pincodeAvailability?.serviceable);
                    return (
                      <article className="md-alt alt-card" key={alt.id}>
                        <Link className="md-alt-img" href={medicineDetailUrl(alt.id, pincode)} aria-label={alt.name}>
                          {alt.imageUrl ? /* eslint-disable-next-line @next/next/no-img-element */ <img alt="" loading="lazy" src={alt.imageUrl} /> : <Pill size={36} strokeWidth={1.4} />}
                          {alt.prescriptionRequired && <b className="sr-rx">Rx</b>}
                        </Link>
                        <h3><Link href={medicineDetailUrl(alt.id, pincode)}>{alt.name}</Link></h3>
                        <p className="sr-pack">({packOf(alt)})</p>
                        <p className="sr-brand">{alt.manufacturer || alt.marketer}</p>
                        <div className="sr-price-row">
                          <strong>{alt.salePricePaise !== null ? rupees(alt.salePricePaise) : alt.referenceSalePricePaise !== null ? `Ref ${rupees(alt.referenceSalePricePaise)}` : "Price on stock check"}</strong>
                          {dp > 0 && <del>{rupees(alt.mrpPaise)}</del>}
                          {dp > 0 && <span className="sr-off">{dp}% OFF</span>}
                        </div>
                        {alt.savingsBadge && <small className="md-save">{alt.savingsBadge} vs {product.name}</small>}
                        {!alt.governanceVerified && <small className="md-unverified">Exact match · link review pending</small>}
                        <button className="sr-add" disabled={blocked} onClick={() => add(alt)} type="button">
                          <ShoppingCart size={16} /> {!alt.inventoryId ? "Out of stock" : blocked ? `Unavailable for PIN ${pincode}` : addedId === alt.inventoryId ? "Added" : <><span className="full">Add to Cart</span><span className="short">Add</span></>}
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {all.length > 0 && shown.length > 0 && (
              <section className="alt-compare-wrap">
                <div className="alt-compare">
                  <h2>Quick Comparison</h2>
                  <div className="alt-table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Brand ({packOf(product)})</th>
                          {compareCols.map((c, i) => (
                            <th className={i === 0 ? "base" : ""} key={c.id} scope="col"><Link href={medicineDetailUrl(c.id, pincode)}>{c.name}</Link><small>({c.manufacturer || c.marketer})</small>{i === 0 && <em>Selected</em>}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        <tr><th scope="row">Composition</th>{compareCols.map((c) => <td key={c.id}>{c.composition || c.genericName || "—"}</td>)}</tr>
                        <tr><th scope="row">Pack Size</th>{compareCols.map((c) => <td key={c.id}>{packOf(c)}</td>)}</tr>
                        <tr><th scope="row">Price (₹)</th>{compareCols.map((c) => <td className="b" key={c.id}>{rupees(priceOf(c))}</td>)}</tr>
                        <tr><th scope="row">Price per Unit (₹)</th>{compareCols.map((c) => <td className="b" key={c.id}>{rupees(unitOf(c))}</td>)}</tr>
                      </tbody>
                    </table>
                  </div>
                </div>
                <aside className="alt-how" aria-labelledby="how-alt">
                  <h2 id="how-alt"><ShieldCheck size={22} /> How Alternatives Work?</h2>
                  <ul>
                    <li>Same active ingredient(s) and the same strength of each</li>
                    <li>Same dosage form and route of administration</li>
                    <li>Same release type (for example immediate vs extended release)</li>
                    <li>Different brands and prices</li>
                    <li>You choose the brand you prefer. Medby never substitutes automatically, and prescription rules still apply.</li>
                  </ul>
                  <p><Info size={14} /> {data?.policy.clinicalNotice}</p>
                </aside>
              </section>
            )}

            {data?.similarNonEquivalent?.length ? (
              <p className="sr-note">{data.similarNonEquivalent.length} similar-looking medicines were excluded because their ingredients, strength, form, route or release type differ. <Link href={detailHref}>See why on the medicine page</Link>.</p>
            ) : null}
          </>
        )}
      </div>

      {toast && <div className="sr-toast" role="status">{toast} <Link href="/cart">View cart</Link></div>}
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

