"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SiteHeader } from "../site-header";
import { getAuthClient } from "../marketplace-client";
import {
  STOREFRONT_CATEGORY_QUERIES,
  medicineDetailUrl,
  storefrontAddToCartUrl,
} from "../../lib/storefront-navigation";
import {
  addCustomerCartLine,
  loadStoredCustomerCart,
  loadStoredCustomerPincode,
  saveStoredCustomerCart,
  saveStoredCustomerPincode,
} from "../../lib/customer-cart";
import type { CatalogItemDto } from "../../lib/customer-catalog";
import { CATALOG_SORTS, type CatalogFacets, type CatalogSort } from "../../lib/catalog-refine";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CloudUpload,
  Home as HomeIcon,
  LayoutGrid,
  List as ListIcon,
  MapPin,
  Pill,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  UserRound,
  X,
} from "lucide-react";

const PAGE_SIZE = 12;
type View = "grid" | "list";
type Filters = {
  dosageForm: string[];
  manufacturer: string[];
  availability: string[];
  prescription: string[];
  minPricePaise: number | null;
  maxPricePaise: number | null;
};
const EMPTY_FILTERS: Filters = { dosageForm: [], manufacturer: [], availability: [], prescription: [], minPricePaise: null, maxPricePaise: null };

const rupees = (paise: number | null | undefined) => (paise === null || paise === undefined ? "" : `₹${(paise / 100).toFixed(2)}`);
const discountPct = (p: CatalogItemDto) =>
  p.mrpPaise && p.salePricePaise && p.mrpPaise > p.salePricePaise ? Math.round(((p.mrpPaise - p.salePricePaise) / p.mrpPaise) * 100) : 0;

function activeCount(f: Filters) {
  return f.dosageForm.length + f.manufacturer.length + f.availability.length + f.prescription.length + (f.minPricePaise !== null || f.maxPricePaise !== null ? 1 : 0);
}

function pageNumbers(current: number, total: number): Array<number | "gap"> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const set = new Set([1, 2, 3, total, current - 1, current, current + 1]);
  const nums = [...set].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: Array<number | "gap"> = [];
  nums.forEach((n, i) => { if (i > 0 && n - nums[i - 1] > 1) out.push("gap"); out.push(n); });
  return out;
}

function FSection({ id, title, open, setOpen, children }: { id: string; title: string; open: Record<string, boolean>; setOpen: React.Dispatch<React.SetStateAction<Record<string, boolean>>>; children: React.ReactNode }) {
  return (
    <div className="sr-fsec">
      <button aria-expanded={open[id]} className="sr-fsec-head" onClick={() => setOpen((o) => ({ ...o, [id]: !o[id] }))} type="button">
        <span>{title}</span><ChevronDown className={open[id] ? "" : "closed"} size={16} />
      </button>
      {open[id] && <div className="sr-fsec-body">{children}</div>}
    </div>
  );
}

function FCheck({ label, count, checked, onChange }: { label: string; count?: number; checked: boolean; onChange: () => void }) {
  return (
    <label className={`sr-check ${checked ? "on" : ""}`}>
      <input checked={checked} onChange={onChange} type="checkbox" />
      <span className="box">{checked && <Check size={12} strokeWidth={3} />}</span>
      <span className="lbl">{label}{count !== undefined ? ` (${count})` : ""}</span>
    </label>
  );
}

export default function SearchResultsPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [sort, setSort] = useState<CatalogSort>("relevance");
  const [view, setView] = useState<View>("grid");
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [pincode, setPincode] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [pinOpen, setPinOpen] = useState(false);
  const [products, setProducts] = useState<CatalogItemDto[]>([]);
  const [facets, setFacets] = useState<CatalogFacets | null>(null);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [truncated, setTruncated] = useState(false);
  const [candidateCount, setCandidateCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryTick, setRetryTick] = useState(0);
  const [cartCount, setCartCount] = useState(0);
  const [added, setAdded] = useState(0);
  const [toast, setToast] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({ category: true, brand: true, price: true, availability: true, prescription: true });
  const [moreBrands, setMoreBrands] = useState(false);
  const [priceDraft, setPriceDraft] = useState<[number, number] | null>(null);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const debounce = useRef<number | undefined>(undefined);

  // --- initial state from URL ---
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const list = (k: string) => (p.get(k) ?? "").split("|").filter(Boolean);
    const num = (k: string) => (p.get(k) && Number.isFinite(Number(p.get(k))) ? Number(p.get(k)) : null);
    /* eslint-disable react-hooks/set-state-in-effect */
    setQuery(p.get("q") ?? "");
    setSubmitted(p.get("q") ?? "");
    setSort((CATALOG_SORTS.find((s) => s.value === p.get("sort"))?.value ?? "relevance") as CatalogSort);
    setView(p.get("view") === "list" || (!p.get("view") && window.innerWidth < 760) ? "list" : "grid");
    setPage(Math.max(1, Number(p.get("page")) || 1));
    setFilters({ dosageForm: list("dosageForm"), manufacturer: list("manufacturer"), availability: list("availability"), prescription: list("prescription"), minPricePaise: num("minPricePaise"), maxPricePaise: num("maxPricePaise") });
    const pin = loadStoredCustomerPincode();
    setPincode(pin); setPinInput(pin);
    setCartCount(loadStoredCustomerCart().reduce((s, i) => s + i.quantity, 0));
    setReady(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // --- auth label (same behaviour as the homepage header) ---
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
      const { data } = client.auth.onAuthStateChange((_e, s) => apply(s));
      unsub = () => data.subscription.unsubscribe();
    });
    return () => { active = false; unsub?.(); };
  }, []);

  // --- keep URL in sync (shareable, back-button friendly) ---
  useEffect(() => {
    if (!ready) return;
    const p = new URLSearchParams();
    if (submitted) p.set("q", submitted);
    if (sort !== "relevance") p.set("sort", sort);
    if (view === "list") p.set("view", "list");
    if (page > 1) p.set("page", String(page));
    if (filters.dosageForm.length) p.set("dosageForm", filters.dosageForm.join("|"));
    if (filters.manufacturer.length) p.set("manufacturer", filters.manufacturer.join("|"));
    if (filters.availability.length) p.set("availability", filters.availability.join("|"));
    if (filters.prescription.length) p.set("prescription", filters.prescription.join("|"));
    if (filters.minPricePaise !== null) p.set("minPricePaise", String(filters.minPricePaise));
    if (filters.maxPricePaise !== null) p.set("maxPricePaise", String(filters.maxPricePaise));
    const qs = p.toString();
    window.history.replaceState(null, "", qs ? `/search?${qs}` : "/search");
  }, [ready, submitted, sort, view, page, filters]);

  // --- fetch results from the existing catalogue API ---
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    /* eslint-disable react-hooks/set-state-in-effect */
    setLoading(true);
    setError("");
    /* eslint-enable react-hooks/set-state-in-effect */
    const p = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), facets: "1", sort });
    if (submitted.trim().length >= 2) p.set("q", submitted.trim());
    if (pincode) p.set("pincode", pincode);
    if (filters.dosageForm.length) p.set("dosageForm", filters.dosageForm.join("|"));
    if (filters.manufacturer.length) p.set("manufacturer", filters.manufacturer.join("|"));
    if (filters.availability.length) p.set("availability", filters.availability.join("|"));
    if (filters.prescription.length) p.set("prescription", filters.prescription.join("|"));
    if (filters.minPricePaise !== null) p.set("minPricePaise", String(filters.minPricePaise));
    if (filters.maxPricePaise !== null) p.set("maxPricePaise", String(filters.maxPricePaise));
    void (async () => {
      try {
        const res = await fetch(`/api/catalog?${p}`, { signal: controller.signal });
        if (!res.ok) throw new Error("Search is temporarily unavailable. Please try again.");
        const data = (await res.json()) as { products: CatalogItemDto[]; total: number; totalPages: number; facets?: CatalogFacets; truncated?: boolean; candidateCount?: number; page: number };
        setProducts(data.products ?? []);
        setTotal(Number(data.total ?? 0));
        setTotalPages(Math.max(1, Number(data.totalPages ?? 1)));
        setFacets(data.facets ?? null);
        setTruncated(Boolean(data.truncated));
        setCandidateCount(Number(data.candidateCount ?? 0));
        if (data.page && data.page !== page) setPage(data.page);
      } catch (e) {
        if ((e as Error).name !== "AbortError") setError(e instanceof Error ? e.message : "Search failed");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [ready, submitted, sort, page, filters, pincode, retryTick]);

  const submitSearch = useCallback((value: string) => {
    window.clearTimeout(debounce.current);
    setSubmitted(value.trim());
    setPage(1);
  }, []);

  const onQueryChange = (value: string) => {
    setQuery(value);
    window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => { setSubmitted(value.trim()); setPage(1); }, 400);
  };

  const toggle = (key: "dosageForm" | "manufacturer" | "availability" | "prescription", value: string) => {
    setFilters((f) => ({ ...f, [key]: f[key].includes(value) ? f[key].filter((v) => v !== value) : [...f[key], value] }));
    setPage(1);
  };
  const clearAll = () => { setFilters(EMPTY_FILTERS); setPriceDraft(null); setPage(1); };

  const handleAdd = (product: CatalogItemDto) => {
    if (!product.inventoryId || !product.vendorId || product.salePricePaise === null) {
      router.push(storefrontAddToCartUrl(product.inventoryId ?? 0));
      return;
    }
    const next = addCustomerCartLine(loadStoredCustomerCart(), {
      inventoryId: product.inventoryId,
      vendorId: product.vendorId,
      productId: product.id,
      businessName: product.pharmacyName || "Pharmacy",
      productName: product.name,
      branchId: product.branchId ?? null,
      branchName: product.branchName ?? null,
      branchPincode: product.pincodeAvailability?.branchPincode ?? "",
      dosageForm: product.dosageForm,
      packLabel: product.packaging || `${product.unitsPerPack} unit(s)`,
      unitsPerPack: product.unitsPerPack,
      mrpPaise: product.mrpPaise,
      unitPricePaise: product.unitPricePaise,
      salePricePaise: product.salePricePaise,
      gstPercent: product.gstPercent,
      availableQuantity: Number(product.availableQuantity ?? 0),
      prescriptionRequired: Boolean(product.prescriptionRequired),
      homeDelivery: true,
      publicLocation: product.publicLocation,
    }, 1);
    saveStoredCustomerCart(next);
    setCartCount(next.reduce((s, i) => s + i.quantity, 0));
    setAdded(product.id);
    setToast(`${product.name} added to cart`);
    window.setTimeout(() => { setAdded((c) => (c === product.id ? 0 : c)); setToast(""); }, 1800);
  };

  const applyPin = () => {
    const clean = pinInput.replace(/\D/g, "").slice(0, 6);
    const next = clean.length === 6 ? clean : "";
    setPincode(next); setPinInput(clean); saveStoredCustomerPincode(next); setPage(1); setPinOpen(false);
  };

  const count = activeCount(filters);
  const brands = facets?.manufacturers ?? [];
  const shownBrands = moreBrands ? brands : brands.slice(0, 5);
  const priceLo = facets?.priceMinPaise ?? 0;
  const priceHi = facets?.priceMaxPaise ?? 0;
  const sliderLo = priceDraft ? priceDraft[0] : filters.minPricePaise ?? priceLo;
  const sliderHi = priceDraft ? priceDraft[1] : filters.maxPricePaise ?? priceHi;
  const canSlide = priceHi > priceLo;
  const commitPrice = (lo: number, hi: number) => {
    setFilters((f) => ({ ...f, minPricePaise: lo <= priceLo ? null : lo, maxPricePaise: hi >= priceHi ? null : hi }));
    setPriceDraft(null); setPage(1);
  };

  const heading = submitted ? `Search Results for “${submitted}”` : "All Medicines";
  const goHomeSearch = (label: string) => router.push(`/search?q=${encodeURIComponent(STOREFRONT_CATEGORY_QUERIES[label] ?? label)}`);

  const panel = (
    <>
      <div className="sr-filters-head">
        <h2>Filters{count > 0 && <b>{count}</b>}</h2>
        <button disabled={count === 0} onClick={clearAll} type="button">Clear All</button>
      </div>
      <FSection open={open} setOpen={setOpen} id="category" title="Category">
        {(facets?.dosageForms ?? []).length === 0 && <p className="sr-fnone">No categories for this search</p>}
        {(facets?.dosageForms ?? []).map((d) => (
          <FCheck key={d.value} label={d.value || "Other"} count={d.count} checked={filters.dosageForm.includes(d.value)} onChange={() => toggle("dosageForm", d.value)} />
        ))}
      </FSection>
      <FSection open={open} setOpen={setOpen} id="brand" title="Brand">
        {brands.length === 0 && <p className="sr-fnone">No brands for this search</p>}
        {shownBrands.map((b) => (
          <FCheck key={b.value} label={b.value} count={b.count} checked={filters.manufacturer.includes(b.value)} onChange={() => toggle("manufacturer", b.value)} />
        ))}
        {brands.length > 5 && <button className="sr-more" onClick={() => setMoreBrands((v) => !v)} type="button">{moreBrands ? "View Less" : "View More"}</button>}
      </FSection>
      <FSection open={open} setOpen={setOpen} id="price" title="Price Range">
        {canSlide ? (
          <div className="sr-price">
            <div className="sr-range">
              <div className="track"><i style={{ left: `${((sliderLo - priceLo) / (priceHi - priceLo)) * 100}%`, right: `${100 - ((sliderHi - priceLo) / (priceHi - priceLo)) * 100}%` }} /></div>
              <input aria-label="Minimum price" max={priceHi} min={priceLo} onChange={(e) => setPriceDraft([Math.min(Number(e.target.value), sliderHi), sliderHi])} onPointerUp={() => priceDraft && commitPrice(priceDraft[0], priceDraft[1])} onKeyUp={() => priceDraft && commitPrice(priceDraft[0], priceDraft[1])} step={100} type="range" value={sliderLo} />
              <input aria-label="Maximum price" max={priceHi} min={priceLo} onChange={(e) => setPriceDraft([sliderLo, Math.max(Number(e.target.value), sliderLo)])} onPointerUp={() => priceDraft && commitPrice(priceDraft[0], priceDraft[1])} onKeyUp={() => priceDraft && commitPrice(priceDraft[0], priceDraft[1])} step={100} type="range" value={sliderHi} />
            </div>
            <div className="sr-price-labels"><b>{rupees(sliderLo)}</b><b>{rupees(sliderHi)}</b></div>
          </div>
        ) : <p className="sr-fnone">{priceHi ? `All results are ${rupees(priceHi)}` : "No price data"}</p>}
      </FSection>
      <FSection open={open} setOpen={setOpen} id="availability" title="Availability">
        <FCheck label="In Stock" count={facets?.inStock ?? 0} checked={filters.availability.includes("in_stock")} onChange={() => toggle("availability", "in_stock")} />
        <FCheck label="Out of Stock" count={facets?.outOfStock ?? 0} checked={filters.availability.includes("out_of_stock")} onChange={() => toggle("availability", "out_of_stock")} />
      </FSection>
      <FSection open={open} setOpen={setOpen} id="prescription" title="Prescription">
        <FCheck label="Prescription Required" count={facets?.rx ?? 0} checked={filters.prescription.includes("rx")} onChange={() => toggle("prescription", "rx")} />
        <FCheck label="OTC / No Prescription" count={facets?.otc ?? 0} checked={filters.prescription.includes("otc")} onChange={() => toggle("prescription", "otc")} />
      </FSection>
    </>
  );

  const card = (p: CatalogItemDto) => {
    const pct = discountPct(p);
    const price = p.salePricePaise !== null ? rupees(p.salePricePaise) : p.referenceSalePricePaise !== null ? `Ref ${rupees(p.referenceSalePricePaise)}` : "Price on stock check";
    const blocked = !p.inventoryId || (Boolean(pincode) && !p.pincodeAvailability?.serviceable);
    const label = !p.inventoryId ? "Out of stock" : pincode && !p.pincodeAvailability?.serviceable ? "Unavailable" : added === p.id ? "Added" : "Add to Cart";
    return (
      <article className="sr-card" key={`${p.id}-${p.inventoryId ?? 0}`}>
        <Link className="sr-img" href={medicineDetailUrl(p.id, pincode)} aria-label={p.name}>
          {p.imageUrl ? /* eslint-disable-next-line @next/next/no-img-element */ <img alt="" loading="lazy" src={p.imageUrl} /> : <Pill size={40} strokeWidth={1.4} />}
          {p.prescriptionRequired && <b className="sr-rx">Rx</b>}
        </Link>
        <div className="sr-info">
          <h3><Link href={medicineDetailUrl(p.id, pincode)}>{p.name}</Link></h3>
          {(p.packaging || p.packDescription) && <p className="sr-pack">({p.packaging || p.packDescription})</p>}
          <p className="sr-brand">{p.marketer || p.manufacturer}</p>
          <div className="sr-price-row">
            <strong>{price}</strong>
            {pct > 0 && <del>{rupees(p.mrpPaise)}</del>}
            {pct > 0 && <span className="sr-off">{pct}% OFF</span>}
          </div>
        </div>
        <button className="sr-add" disabled={blocked} onClick={() => handleAdd(p)} type="button">
          <ShoppingCart size={16} /> <span className="full">{label}</span><span className="short">{label === "Add to Cart" ? "Add" : label}</span>
        </button>
      </article>
    );
  };

  return (
    <main className="site-shell mb-home sr-page">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={cartCount}
        deliveryLabel={pincode ? `PIN ${pincode}` : undefined}
        onDeliveryClick={() => setPinOpen((v) => !v)}
        onSearchQueryChange={onQueryChange}
        onSearchSubmit={() => submitSearch(query)}
        onSelectCategory={goHomeSearch}
        onSignOut={() => { void getAuthClient().then((c) => c?.auth.signOut()); }}
        searchQuery={query}
      />
      {pinOpen && (
        <div className="content-section pin-popover" role="region" aria-label="Delivery PIN code">
          <div className="pin-checker-inline">
            <MapPin size={16} />
            <input aria-label="Enter 6-digit delivery PIN code" inputMode="numeric" maxLength={6} onChange={(e) => setPinInput(e.target.value.replace(/\D/g, "").slice(0, 6))} onKeyDown={(e) => e.key === "Enter" && applyPin()} placeholder="6-digit PIN (e.g. 500081)" value={pinInput} />
            <button onClick={applyPin} type="button">Apply PIN</button>
          </div>
        </div>
      )}

      <div className="content-section sr-wrap">
        <nav className="sr-crumbs" aria-label="Breadcrumb">
          <Link className="sr-crumb-home" href="/"><HomeIcon size={16} /> Home</Link><ChevronRight size={14} /><span aria-current="page">Search Results</span>
        </nav>

        <form className="sr-mobile-search" onSubmit={(e) => { e.preventDefault(); submitSearch(query); }} role="search">
          <Search size={18} />
          <input aria-label="Search medicines" onChange={(e) => onQueryChange(e.target.value)} placeholder="Search medicines, brands..." value={query} />
          <button aria-label="Search" type="submit"><Search size={18} /></button>
        </form>

        <div className="sr-layout">
          <aside className="sr-filters" aria-label="Filters">{panel}</aside>

          <section className="sr-results" aria-live="polite">
            <div className="sr-toolbar">
              <h1>{heading}<small>{loading && !products.length ? "" : ` (${total.toLocaleString("en-IN")} product${total === 1 ? "" : "s"} found)`}</small></h1>
              <div className="sr-controls">
                <button className="sr-filter-btn" onClick={() => setDrawer(true)} type="button"><SlidersHorizontal size={16} /> Filters{count > 0 && <b>{count}</b>}</button>
                <label className="sr-sort">
                  <span>Sort{" "}<em>by:</em> </span>
                  <select aria-label="Sort results" onChange={(e) => { setSort(e.target.value as CatalogSort); setPage(1); }} value={sort}>
                    {CATALOG_SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                  <ChevronDown size={15} />
                </label>
                <div className="sr-view" role="group" aria-label="View">
                  <button aria-label="Grid view" aria-pressed={view === "grid"} className={view === "grid" ? "on" : ""} onClick={() => setView("grid")} type="button"><LayoutGrid size={17} /></button>
                  <button aria-label="List view" aria-pressed={view === "list"} className={view === "list" ? "on" : ""} onClick={() => setView("list")} type="button"><ListIcon size={17} /></button>
                </div>
              </div>
            </div>
            <p className="sr-count-mobile">{total.toLocaleString("en-IN")} product{total === 1 ? "" : "s"} found{submitted ? <> for “{submitted}”</> : null}</p>
            {count > 0 && (
              <div className="sr-chips" aria-label="Active filters">
                {[...filters.dosageForm.map((v) => ["dosageForm", v] as const), ...filters.manufacturer.map((v) => ["manufacturer", v] as const), ...filters.availability.map((v) => ["availability", v] as const), ...filters.prescription.map((v) => ["prescription", v] as const)].map(([k, v]) => (
                  <button key={`${k}-${v}`} onClick={() => toggle(k, v)} type="button">{v === "in_stock" ? "In Stock" : v === "out_of_stock" ? "Out of Stock" : v === "rx" ? "Prescription Required" : v === "otc" ? "OTC" : v}<X size={12} /></button>
                ))}
                {(filters.minPricePaise !== null || filters.maxPricePaise !== null) && (
                  <button onClick={() => { setFilters((f) => ({ ...f, minPricePaise: null, maxPricePaise: null })); setPage(1); }} type="button">{rupees(filters.minPricePaise ?? priceLo)} – {rupees(filters.maxPricePaise ?? priceHi)}<X size={12} /></button>
                )}
              </div>
            )}

            {error && (
              <div className="sr-state error" role="alert">
                <strong>We couldn’t load results</strong><p>{error}</p>
                <button onClick={() => setRetryTick((t) => t + 1)} type="button">Retry</button>
              </div>
            )}
            {!error && loading && (
              <div className={`sr-grid ${view}`} aria-busy="true">{Array.from({ length: 8 }).map((_, i) => <div className="sr-card sr-skel" key={i} />)}</div>
            )}
            {!error && !loading && products.length === 0 && (
              <div className="sr-state">
                <strong>{submitted ? `No medicines found for “${submitted}”` : "No medicines found"}</strong>
                <p>{count > 0 ? "Try removing some filters." : "Check the spelling, or search by brand, generic name or salt."}</p>
                {count > 0 && <button onClick={clearAll} type="button">Clear All filters</button>}
              </div>
            )}
            {!error && !loading && products.length > 0 && <div className={`sr-grid ${view}`}>{products.map(card)}</div>}

            {!error && !loading && truncated && (
              <p className="sr-note">Filters and sorting apply to the top {candidateCount} best matches of this search.</p>
            )}

            {totalPages > 1 && !error && (
              <nav className="sr-pager" aria-label="Pagination">
                <button aria-label="Previous page" disabled={page <= 1 || loading} onClick={() => setPage((n) => Math.max(1, n - 1))} type="button"><ChevronLeft size={16} /></button>
                {pageNumbers(page, totalPages).map((n, i) => n === "gap"
                  ? <span className="gap" key={`g${i}`}>…</span>
                  : <button aria-current={n === page ? "page" : undefined} className={n === page ? "on" : ""} disabled={loading} key={n} onClick={() => setPage(n)} type="button">{n}</button>)}
                <button aria-label="Next page" disabled={page >= totalPages || loading} onClick={() => setPage((n) => Math.min(totalPages, n + 1))} type="button"><ChevronRight size={16} /></button>
              </nav>
            )}
          </section>
        </div>
      </div>

      {drawer && (
        <div className="sr-drawer-scrim" onClick={() => setDrawer(false)}>
          <div aria-label="Filters" aria-modal="true" className="sr-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
            <button aria-label="Close filters" className="sr-drawer-x" onClick={() => setDrawer(false)} type="button"><X size={20} /></button>
            <div className="sr-drawer-body">{panel}</div>
            <div className="sr-drawer-foot">
              <button onClick={clearAll} type="button">Clear All</button>
              <button className="primary" onClick={() => setDrawer(false)} type="button">Show {total.toLocaleString("en-IN")} results</button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className="sr-toast" role="status">{toast} <Link href="/customer?section=orders">View cart <ArrowRight size={13} /></Link></div>}

      <nav className="mb-bottom-nav" aria-label="Primary">
        <Link href="/"><HomeIcon size={22} /><span>Home</span></Link>
        <a className="on" href="#top"><Search size={22} /><span>Search</span></a>
        <Link href="/customer?section=prescriptions"><CloudUpload size={22} /><span>Upload Rx</span></Link>
        <Link href="/customer?section=history"><ClipboardList size={22} /><span>Orders</span></Link>
        <Link href="/customer"><UserRound size={22} /><span>Account</span></Link>
      </nav>
    </main>
  );
}
