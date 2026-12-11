"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BrandLogo } from "./brand-logo";
import { SiteHeader } from "./site-header";
import { getAuthClient } from "./marketplace-client";
import {
  STOREFRONT_CATEGORY_QUERIES,
  medicineDetailUrl,
} from "../lib/storefront-navigation";
import {
  addCustomerCartLine,
  loadStoredCustomerCart,
  loadStoredCustomerPincode,
  saveStoredCustomerCart,
  saveStoredCustomerPincode,
} from "../lib/customer-cart";
import type { CatalogItemDto, CatalogSearchMode, CatalogSuggestion } from "../lib/customer-catalog";
import type { CatalogMedicineSuggestion } from "../lib/medicine-catalog-search";
import {
  ArrowRight,
  BadgeIndianRupee,
  Bone,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CloudUpload,
  Droplet,
  Flower2,
  Headset,
  Heart,
  HeartPulse,
  Home as HomeIcon,
  LayoutGrid,
  MapPin,
  Package,
  Pill,
  Search,
  ShieldCheck,
  Smile,
  Sparkles,
  Stethoscope,
  Thermometer,
  Truck,
  UserRound,
  Wind,
  Boxes,
} from "lucide-react";

const HOME_TILES = [
  { name: "Medicines", icon: Pill, tone: "t-pink" },
  { name: "Wellness", icon: HeartPulse, tone: "t-green" },
  { name: "Baby Care", icon: Package, tone: "t-blue" },
  { name: "Health Devices", icon: Stethoscope, tone: "t-navy" },
  { name: "Personal Care", icon: Sparkles, tone: "t-sky" },
  { name: "Hospital Essentials", icon: Boxes, tone: "t-red" },
];

const POPULAR_CATEGORIES = [
  { name: "Pain Relief", query: "pain", icon: Bone, tone: "p-red" },
  { name: "Fever & Cold", query: "fever", icon: Thermometer, tone: "p-rose" },
  { name: "Diabetes Care", query: "diabetes", icon: Droplet, tone: "p-blue" },
  { name: "Heart Care", query: "heart", icon: Heart, tone: "p-red" },
  { name: "Respiratory Care", query: "respiratory", icon: Wind, tone: "p-pink" },
  { name: "Digestive Care", query: "digestive", icon: Sparkles, tone: "p-orange" },
  { name: "Vitamins & Supplements", query: "vitamin", icon: Pill, tone: "p-yellow" },
  { name: "Women's Health", query: "women", icon: Flower2, tone: "p-purple" },
  { name: "Skin Care", query: "skin", icon: Smile, tone: "p-peach" },
];

const BENEFITS = [
  { icon: Truck, title: "PIN-Checked Delivery", note: "serviceable in your location" },
  { icon: BadgeIndianRupee, title: "Transparent Pricing", note: "exact unit price on every medicine" },
  { icon: ShieldCheck, title: "100% Genuine", note: "from licensed pharmacies" },
  { icon: Headset, title: "Need Help?", note: "Chat with our support" },
];

type StorefrontProduct = {
  id: number;
  productId: number;
  legacyId: number;
  name: string;
  composition: string;
  dosageForm: string;
  releaseType: string;
  marketer: string;
  pack: string;
  price: string;
  mrp: string;
  unitPriceLabel: string;
  discount: string;
  discountPercent: number;
  pharmacy: string;
  branchId?: number | null;
  branchName?: string | null;
  branchPincode?: string;
  pincodeServiceable?: boolean;
  pincodeDeliveryAvailable?: boolean;
  pincodePickupAvailable?: boolean;
  pincodeBadge: string;
  matchBadge: string;
  vendorId: number | null;
  businessName: string;
  gstPercent: number;
  salePricePaise: number | null;
  mrpPaise: number | null;
  unitPricePaise: number | null;
  unitsPerPack: number;
  availableQuantity: number;
  publicLocation: CatalogItemDto["publicLocation"];
  tone: string;
  rx: boolean;
  migrated?: boolean;
  manufacturer?: string;
  imageUrl?: string;
  inventoryId?: number;
};

function formatRupees(paise: number | null): string {
  if (paise === null || !Number.isFinite(paise)) return "";
  return `₹${(paise / 100).toFixed(2)}`;
}

function classifyResultMatch(product: CatalogItemDto, cleanQuery: string, mode: CatalogSearchMode): string {
  if (!cleanQuery || cleanQuery.length < 2) return "";
  const normQ = cleanQuery.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const normName = product.name.toLowerCase();
  const normTrade = (product.tradeName || "").toLowerCase();
  const normGeneric = (product.genericName || "").toLowerCase();
  if (normName === normQ || normTrade === normQ) return "Exact brand match";
  if (mode === "brand" || normName.includes(normQ) || normTrade.includes(normQ)) return "Brand match";
  if (mode === "generic" || normGeneric.includes(normQ)) return "Generic match";
  return "Composition match";
}

export default function Home() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [searchMode, setSearchMode] = useState<CatalogSearchMode>("all");
  const [pincodeInput, setPincodeInput] = useState("");
  const [activePincode, setActivePincode] = useState("");
  const [serviceableOnly, setServiceableOnly] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<CatalogSuggestion[]>([]);
  const [referenceSuggestions, setReferenceSuggestions] = useState<CatalogMedicineSuggestion[]>([]);
  const [settledSuggestQuery, setSettledSuggestQuery] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [catalogResults, setCatalogResults] = useState<StorefrontProduct[]>([]);
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [catalogTotalPages, setCatalogTotalPages] = useState(1);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [cartCount, setCartCount] = useState(0);
  const [addedToCartId, setAddedToCartId] = useState(0);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const carouselRef = useRef<HTMLDivElement>(null);
  const scrollCarousel = (dir: 1 | -1) => carouselRef.current?.scrollBy({ left: dir * 260, behavior: "smooth" });

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void getAuthClient().then(async (client) => {
      if (!client || !active) return;
      const applySession = (session: { user: { email?: string | null; user_metadata?: Record<string, unknown> } } | null) => {
        if (!active) return;
        if (!session) { setAccountLabel(null); return; }
        const meta = session.user.user_metadata ?? {};
        const name = (meta.name as string) || (meta.owner_name as string) || session.user.email?.split("@")[0] || "Account";
        setAccountLabel(name);
      };
      const { data: { session } } = await client.auth.getSession();
      applySession(session);
      const { data } = client.auth.onAuthStateChange((_event, sessionValue) => applySession(sessionValue));
      unsubscribe = () => data.subscription.unsubscribe();
    });
    return () => { active = false; unsubscribe?.(); };
  }, []);

  useEffect(() => {
    const savedPin = loadStoredCustomerPincode();
    if (savedPin) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPincodeInput(savedPin);
      setActivePincode(savedPin);
    }
    setCartCount(loadStoredCustomerCart().reduce((sum, item) => sum + item.quantity, 0));
    const queryFromUrl = new URLSearchParams(window.location.search).get("q");
    if (queryFromUrl) {
      setQuery(queryFromUrl);
      window.setTimeout(() => document.querySelector("#medicines")?.scrollIntoView({ behavior: "smooth" }), 50);
    }
  }, []);

  const selectMedicineSearch = (nextQuery: string) => {
    setShowSuggestions(false);
    router.push(nextQuery.trim() ? `/search?q=${encodeURIComponent(nextQuery.trim())}` : "/search");
  };

  useEffect(() => {
    const clean = query.trim();
    if (clean.length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSettledSuggestQuery("");
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: clean, limit: "7", searchMode });
        if (activePincode) params.set("pincode", activePincode);
        const response = await fetch(`/api/catalog/suggest?${params}`, { signal: controller.signal });
        if (!response.ok) return;
        const payload = (await response.json()) as { suggestions: CatalogSuggestion[]; referenceSuggestions?: CatalogMedicineSuggestion[] };
        setSuggestions(payload.suggestions ?? []);
        setReferenceSuggestions(payload.referenceSuggestions ?? []);
      } catch {
        // Silent suggestion abort/network recovery
      } finally {
        if (!controller.signal.aborted) setSettledSuggestQuery(clean);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, activePincode, searchMode]);

  useEffect(() => {
    const value = query.trim();
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setCatalogLoading(true);
      setCatalogError("");
      try {
        const params = new URLSearchParams({
          limit: "24",
          pageSize: "24",
          page: String(catalogPage),
          searchMode,
        });
        if (value.length >= 2) params.set("q", value);
        if (activePincode) {
          params.set("pincode", activePincode);
          if (serviceableOnly) params.set("serviceableOnly", "1");
        }
        const response = await fetch(`/api/catalog?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Recovered catalogue is temporarily unavailable");
        const payload = (await response.json()) as {
          products: CatalogItemDto[];
          total?: number;
          totalPages?: number;
        };
        const tones = ["mint", "peach", "sky", "lilac"];
        setCatalogTotal(Number(payload.total ?? payload.products.length));
        setCatalogTotalPages(Math.max(1, Number(payload.totalPages ?? 1)));
        setCatalogResults(
          payload.products.map((product, index) => {
            const mrpStr =
              product.mrpPaise && product.salePricePaise && product.mrpPaise > product.salePricePaise
                ? formatRupees(product.mrpPaise)
                : "";
            const pinAvail = product.pincodeAvailability;
            const pincodeBadge = activePincode
              ? product.inventoryId
                ? pinAvail?.serviceable
                  ? `${pinAvail.deliveryAvailable ? "Delivers" : "Pickup"} to ${activePincode}${pinAvail.estimatedEtaMinutes ? ` (~${pinAvail.estimatedEtaMinutes} min)` : ""}`
                  : `Unavailable for PIN ${activePincode}`
                : `Out of stock for PIN ${activePincode}`
              : "";
            return {
              id: product.inventoryId ? 1_000_000_000 + product.inventoryId : product.id,
              productId: product.id,
              legacyId: product.legacyId,
              name: product.name,
              composition: product.composition || product.genericName || product.manufacturer || "Composition under verification",
              dosageForm: product.dosageForm,
              releaseType: product.releaseType,
              marketer: product.marketer || product.manufacturer,
              pack: product.packaging || `${product.unitsPerPack} unit(s)`,
              price: product.salePricePaise !== null
                ? formatRupees(product.salePricePaise)
                : product.referenceSalePricePaise !== null
                  ? `Ref ${formatRupees(product.referenceSalePricePaise)}`
                  : "Price on stock check",
              mrp: mrpStr,
              unitPriceLabel:
                product.unitPricePaise !== null
                  ? `${formatRupees(product.unitPricePaise)} / unit`
                  : product.referenceUnitPricePaise !== null
                    ? `Ref ${formatRupees(product.referenceUnitPricePaise)} / unit`
                    : "",
              discount: product.inventoryId ? "Live stock" : "Catalogue",
              discountPercent: product.mrpPaise && product.salePricePaise && product.mrpPaise > product.salePricePaise
                ? Math.round(((product.mrpPaise - product.salePricePaise) / product.mrpPaise) * 100)
                : 0,
              pharmacy: product.pharmacyName
                ? `${product.pharmacyName}${product.branchName && product.branchName !== product.pharmacyName ? ` (${product.branchName})` : ""} · ${product.availableQuantity} available`
                : `Shared catalogue · Product #${product.legacyId}`,
              branchId: product.branchId,
              branchName: product.branchName,
              branchPincode: product.pincodeAvailability?.branchPincode ?? "",
              pincodeServiceable: activePincode ? Boolean(product.pincodeAvailability?.serviceable) : true,
              pincodeDeliveryAvailable: Boolean(product.pincodeAvailability?.deliveryAvailable),
              pincodePickupAvailable: Boolean(product.pincodeAvailability?.pickupAvailable),
              pincodeBadge,
              matchBadge: classifyResultMatch(product, value, searchMode),
              vendorId: product.vendorId,
              businessName: product.pharmacyName || "Pharmacy",
              gstPercent: product.gstPercent,
              salePricePaise: product.salePricePaise,
              mrpPaise: product.mrpPaise,
              unitPricePaise: product.unitPricePaise,
              unitsPerPack: product.unitsPerPack,
              availableQuantity: Number(product.availableQuantity ?? 0),
              publicLocation: product.publicLocation,
              tone: tones[index % tones.length],
              rx: Boolean(product.prescriptionRequired),
              migrated: true,
              manufacturer: product.manufacturer,
              imageUrl: product.imageUrl || undefined,
              inventoryId: product.inventoryId ?? undefined,
            };
          }),
        );
      } catch (error) {
        if ((error as Error).name !== "AbortError") {
          setCatalogError(error instanceof Error ? error.message : "Catalogue search failed");
        }
      } finally {
        if (!controller.signal.aborted) setCatalogLoading(false);
      }
    }, value.length >= 2 ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, searchMode, activePincode, serviceableOnly, catalogPage]);

  const applyPincode = () => {
    const cleaned = pincodeInput.replace(/\D/g, "").slice(0, 6);
    setPincodeInput(cleaned);
    const next = cleaned.length === 6 ? cleaned : "";
    setActivePincode(next);
    saveStoredCustomerPincode(next);
    if (!next) setServiceableOnly(false);
    setCatalogPage(1);
    setLocationOpen(false);
  };

  const handleAddToCart = (product: StorefrontProduct) => {
    if (!product.inventoryId || !product.vendorId || product.salePricePaise === null) {
      // No live offer to add: show the medicine, with its availability.
      router.push(medicineDetailUrl(product.productId, activePincode));
      return;
    }
    const nextCart = addCustomerCartLine(
      loadStoredCustomerCart(),
      {
        inventoryId: product.inventoryId,
        vendorId: product.vendorId,
        productId: product.productId,
        businessName: product.businessName,
        productName: product.name,
        imageUrl: product.imageUrl,
        manufacturer: product.manufacturer || product.marketer,
        composition: product.composition,
        branchId: product.branchId ?? null,
        branchName: product.branchName ?? null,
        branchPincode: product.branchPincode ?? "",
        dosageForm: product.dosageForm,
        packLabel: product.pack,
        unitsPerPack: product.unitsPerPack,
        mrpPaise: product.mrpPaise,
        unitPricePaise: product.unitPricePaise,
        salePricePaise: product.salePricePaise,
        gstPercent: product.gstPercent,
        availableQuantity: product.availableQuantity,
        prescriptionRequired: product.rx,
        homeDelivery: true,
        publicLocation: product.publicLocation,
      },
      1,
    );
    saveStoredCustomerCart(nextCart);
    setCartCount(nextCart.reduce((sum, item) => sum + item.quantity, 0));
    setAddedToCartId(product.id);
    window.setTimeout(() => setAddedToCartId((current) => (current === product.id ? 0 : current)), 1600);
  };

  const visibleSuggestions = query.trim().length >= 2 ? suggestions : [];
  const searchingRecoveredCatalogue = query.trim().length >= 2;
  const displayedProducts = catalogResults;

  return (
    <main className="site-shell mb-home">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={cartCount}
        deliveryLabel={activePincode ? `PIN ${activePincode}` : undefined}
        onDeliveryClick={() => setLocationOpen((current) => !current)}
        onSearchQueryChange={(value) => { setQuery(value); setCatalogPage(1); }}
        onSearchSubmit={() => selectMedicineSearch(query)}
        onSelectCategory={(label) => selectMedicineSearch(STOREFRONT_CATEGORY_QUERIES[label] ?? label)}
        onSignOut={() => { void getAuthClient().then((client) => client?.auth.signOut()); }}
        searchQuery={query}
      />
      {locationOpen && (
        <div className="content-section pin-popover" role="region" aria-label="Delivery PIN code and saved addresses">
          <div className="pin-checker-inline">
            <MapPin size={16} />
            <input
              aria-label="Enter 6-digit delivery PIN code"
              inputMode="numeric"
              maxLength={6}
              onChange={(event) => setPincodeInput(event.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="6-digit PIN (e.g. 500081)"
              value={pincodeInput}
            />
            <button onClick={applyPincode} type="button">Apply PIN</button>
            {activePincode && (
              <>
                <label className="pin-serviceable-toggle">
                  <input
                    checked={serviceableOnly}
                    onChange={(event) => {
                      setServiceableOnly(event.target.checked);
                      setCatalogPage(1);
                    }}
                    type="checkbox"
                  />
                  Deliverable to PIN {activePincode} only
                </label>
                <button
                  className="pin-clear"
                  onClick={() => {
                    setPincodeInput("");
                    setActivePincode("");
                    saveStoredCustomerPincode("");
                    setServiceableOnly(false);
                    setCatalogPage(1);
                  }}
                  type="button"
                >
                  Clear
                </button>
              </>
            )}
          </div>
          <p>
            Delivery eligibility &amp; pharmacy branch serviceability check against active PIN mappings.{" "}
            <Link className="pin-popover-link" href="/customer?section=addresses">Open saved addresses</Link>
          </p>
        </div>
      )}

      <section className="mb-hero" id="top">
        <div className="mb-hero-inner">
          <div className="mb-hero-copy">
            <h1>Your Neighbourhood<br />Pharmacy</h1>
            <p>Order Medicines Online from<br />Trusted Local Pharmacies</p>
            <ul className="mb-hero-trust" aria-label="Why choose Medby">
              <li><ShieldCheck size={26} strokeWidth={1.6} /><span>Genuine<br />Medicines</span></li>
              <li><UserRound size={26} strokeWidth={1.6} /><span>Pharmacist-<br />Reviewed</span></li>
              <li><Truck size={26} strokeWidth={1.6} /><span>Fast<br />Delivery</span></li>
            </ul>
          </div>

          <div className="mb-hero-actions">
            <div className="search-shell">
              <div className="mb-hero-search" role="search">
                <input
                  aria-autocomplete="list"
                  aria-controls="catalog-suggestions-listbox"
                  aria-expanded={showSuggestions && visibleSuggestions.length > 0}
                  aria-label="Search medicines by brand name, generic, or composition"
                  onBlur={() => window.setTimeout(() => setShowSuggestions(false), 180)}
                  onChange={(event) => {
                    const next = event.target.value;
                    setQuery(next);
                    setCatalogPage(1);
                    if (next.trim().length < 2) setSuggestions([]);
                    setShowSuggestions(true);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  onKeyDown={(event) => { if (event.key === "Enter") selectMedicineSearch(query); }}
                  placeholder="Search for medicines, brands, or health products..."
                  role="combobox"
                  value={query}
                />
                <button
                  aria-label="Search"
                  onClick={() => selectMedicineSearch(query)}
                  type="button"
                >
                  <Search size={20} />
                </button>
              </div>
              <div className="mb-search-modes" role="group" aria-label="Search type">
                {([
                  ["all", "All"],
                  ["brand", "Brand"],
                  ["generic", "Generic"],
                  ["composition", "Salt"],
                ] as const).map(([modeValue, label]) => (
                  <button
                    className={searchMode === modeValue ? "active" : ""}
                    key={modeValue}
                    onClick={() => { setSearchMode(modeValue); setCatalogPage(1); }}
                    type="button"
                  >
                    {label}
                  </button>
                ))}
              </div>
              {showSuggestions && query.trim().length >= 2 && (
                <div className="search-suggestions" id="catalog-suggestions-listbox" role="listbox" aria-label="Medicine suggestions">
                  {settledSuggestQuery !== query.trim() && visibleSuggestions.length === 0 ? (
                    <div className="suggestion-empty-row">Finding matching brands and salt compositions…</div>
                  ) : visibleSuggestions.length === 0 ? (
                    <div className="suggestion-empty-row">No instant suggestions — press Search to query full catalogue.</div>
                  ) : (
                    visibleSuggestions.map((item) => (
                      <Link
                        className="suggestion-row"
                        href={medicineDetailUrl(item.id, activePincode)}
                        key={item.id}
                        onMouseDown={(event) => event.preventDefault()}
                        role="option"
                      >
                        <div>
                          <strong>{item.name}</strong>
                          <small>
                            {item.composition}
                            {item.dosageForm ? ` · ${item.dosageForm}` : ""}
                            {item.packDescription ? ` · ${item.packDescription}` : ""}
                          </small>
                        </div>
                        <span className="suggestion-right">
                          <em className={item.matchType === "exact_brand" || item.matchType === "brand" ? "match-brand" : "match-comp"}>
                            {item.matchType === "exact_brand"
                              ? "Exact brand"
                              : item.matchType === "brand"
                                ? "Brand match"
                                : item.matchType === "generic"
                                  ? "Generic"
                                  : "Composition"}
                          </em>
                          {item.unitPricePaise !== null && <b>{formatRupees(item.unitPricePaise)} / unit</b>}
                        </span>
                      </Link>
                    ))
                  )}
                  {referenceSuggestions.length > 0 && (
                    <div className="suggestion-reference-group">
                      <div className="suggestion-reference-heading">Also found in the medicine reference database (not stocked near you yet)</div>
                      {referenceSuggestions.map((item) => (
                        <button
                          className="suggestion-row suggestion-row-reference"
                          key={item.id}
                          onClick={() => setQuery(item.name)}
                          type="button"
                        >
                          <div>
                            <strong>{item.name}</strong>
                            <small>
                              {[item.composition, item.manufacturerName].filter(Boolean).join(" · ")}
                            </small>
                          </div>
                          <span className="suggestion-right">
                            <em className="match-reference">Not available to order</em>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mb-or">or</div>

            <Link className="mb-upload-rx" href="/prescription-upload">
              <CloudUpload size={34} strokeWidth={1.5} />
              <span><strong>Upload Prescription</strong><small>Upload a photo or PDF of your prescription</small></span>
              <b aria-hidden="true"><ArrowRight size={18} /></b>
            </Link>
          </div>

          <div className="mb-hero-visual" aria-hidden="true">
            <svg viewBox="0 0 320 380" role="img">
              <defs>
                <linearGradient id="mbHeroBg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#d3efe3" /><stop offset="1" stopColor="#eef9f4" /></linearGradient>
              </defs>
              <circle cx="190" cy="190" r="170" fill="url(#mbHeroBg)" />
              <path d="M60 380c0-70 50-110 100-110s100 40 100 110z" fill="#fff" stroke="#cfe3dc" />
              <path d="M130 270l30 60 30-60" fill="#e8f5ef" />
              <circle cx="160" cy="190" r="52" fill="#f1c9a5" />
              <path d="M104 190c0-50 24-76 58-76s60 28 56 80c-14-30-34-42-60-40-26 2-42 14-54 36z" fill="#2b2f3a" />
              <rect x="196" y="318" width="38" height="26" rx="6" fill="#087f5b" />
              <path d="M215 324v14M208 331h14" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
            </svg>
          </div>
        </div>
      </section>

      <div className="mb-dots" aria-hidden="true"><span className="on" /><span /><span /></div>

      <section className="content-section mb-category-tiles" aria-label="Shop by category">
        {HOME_TILES.map(({ name, icon: Icon, tone }) => (
          <a
            className={`mb-tile ${tone}`}
            href="#medicines"
            key={name}
            onClick={(event) => { event.preventDefault(); selectMedicineSearch(STOREFRONT_CATEGORY_QUERIES[name] ?? name); }}
          >
            <span className="mb-tile-icon"><Icon size={34} strokeWidth={1.5} /></span>
            <strong>{name}</strong>
          </a>
        ))}
      </section>

      <section className="content-section mb-popular" aria-labelledby="popular-title">
        <div className="mb-sec-head">
          <h2 id="popular-title">Popular Categories</h2>
          <a href="/search" onClick={(event) => { event.preventDefault(); selectMedicineSearch(""); }}>View All <ArrowRight size={14} /></a>
        </div>
        <div className="mb-popular-row">
          {POPULAR_CATEGORIES.map(({ name, query: q, icon: Icon, tone }) => (
            <a
              className="mb-pop"
              href="#medicines"
              key={name}
              onClick={(event) => { event.preventDefault(); selectMedicineSearch(q); }}
            >
              <span className={`mb-pop-icon ${tone}`}><Icon size={30} strokeWidth={1.5} /></span>
              <small>{name}</small>
            </a>
          ))}
          <a className="mb-pop" href="/search" onClick={(event) => { event.preventDefault(); selectMedicineSearch(""); }}>
            <span className="mb-pop-icon more"><LayoutGrid size={28} strokeWidth={1.5} /></span>
            <small>More</small>
          </a>
        </div>
      </section>

      <section className={`content-section product-section ${searchingRecoveredCatalogue ? "" : "mb-featured"}`} id="medicines" aria-labelledby="product-title">
        <div className="section-heading mb-sec-head">
          <h2 id="product-title">
            {searchingRecoveredCatalogue ? `Catalogue results for “${query.trim()}”` : "Featured Medicines"}
            {searchingRecoveredCatalogue && catalogTotal > 0 ? <small className="results-count-pill">{catalogTotal.toLocaleString("en-IN")} matches</small> : null}
          </h2>
          {searchingRecoveredCatalogue
            ? <Link href="/prescription-upload"><CloudUpload size={16} /> Upload a prescription instead</Link>
            : <Link href="/search">See All Medicines <ArrowRight size={14} /></Link>}
        </div>
        {catalogLoading && <div className="catalogue-state" role="status"><span className="catalogue-loader" /> Searching the live medicine catalogue…</div>}
        {catalogError && <div className="catalogue-state error" role="alert">{catalogError}</div>}
        {!catalogLoading && searchingRecoveredCatalogue && !catalogError && !displayedProducts.length && (
          <div className="catalogue-state">
            No medicine matched this search{activePincode && serviceableOnly ? ` for deliverable PIN ${activePincode}` : ""}.
          </div>
        )}
        {!catalogLoading && !searchingRecoveredCatalogue && !catalogError && !displayedProducts.length && activePincode && serviceableOnly && (
          <div className="catalogue-state">
            No stocked medicine delivers to PIN {activePincode} yet. Clear the deliverable filter or try a nearby PIN code.
          </div>
        )}
        <div className={searchingRecoveredCatalogue ? "" : "mb-carousel-wrap"}>
        {!searchingRecoveredCatalogue && displayedProducts.length > 0 && (
          <button aria-label="Previous medicines" className="mb-arrow left" onClick={() => scrollCarousel(-1)} type="button"><ChevronLeft size={20} /></button>
        )}
        <div className="product-grid" ref={carouselRef}>
          {displayedProducts.map((product) => (
            <article className="product-card" key={product.id}>
              <div className={`product-art ${product.tone}`}>
                {product.imageUrl /* eslint-disable-next-line @next/next/no-img-element */ ? <img alt="" loading="lazy" src={product.imageUrl} /> : <Pill size={44} strokeWidth={1.5} />}
                <span>{product.discount}</span>
                {product.rx && <b>Rx</b>}
              </div>
              <div className="product-body">
                {product.matchBadge && (
                  <span className={`result-match-pill ${product.matchBadge.includes("Brand") ? "brand" : "composition"}`}>
                    {product.matchBadge}
                  </span>
                )}
                <h3>
                  <Link href={medicineDetailUrl(product.productId, activePincode)}>{product.name}</Link>
                </h3>
                <p>{product.composition}</p>
                <small>
                  {[product.dosageForm, product.releaseType ? product.releaseType.replaceAll("_", " ") : "", product.marketer]
                    .filter(Boolean)
                    .join(" · ") || product.pack}
                </small>
                <small className="product-pack-line">{product.pack}</small>
                <div className="availability"><span /> {product.pharmacy}</div>
                {product.pincodeBadge && (
                  <div className={`pin-card-note ${product.pincodeServiceable ? "ok" : "unavailable"}`}>
                    <MapPin size={13} /> {product.pincodeBadge}
                  </div>
                )}
                <div className="product-footer">
                  <div>
                    <strong className={product.migrated ? "catalogue-price" : ""}>{product.price}</strong>
                    {product.mrp && <del>{product.mrp}</del>}
                    {product.discountPercent > 0 && <span className="product-discount-badge">{product.discountPercent}% OFF</span>}
                    {product.unitPriceLabel && <small className="unit-price-mini">{product.unitPriceLabel}</small>}
                  </div>
                  <div className="card-cta-pair">
                    <Link className="portal-outline card-detail-link" href={medicineDetailUrl(product.productId, activePincode)}>
                      Compare &amp; details
                    </Link>
                    <button
                      disabled={!product.inventoryId || (Boolean(activePincode) && !product.pincodeServiceable)}
                      onClick={() => handleAddToCart(product)}
                      type="button"
                    >
                      {!product.inventoryId
                        ? "Stock unavailable"
                        : activePincode && !product.pincodeServiceable
                          ? `PIN ${activePincode} unavailable`
                          : addedToCartId === product.id
                            ? "Added to cart"
                            : "Add to cart"}
                    </button>
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
        {!searchingRecoveredCatalogue && displayedProducts.length > 0 && (
          <button aria-label="Next medicines" className="mb-arrow right" onClick={() => scrollCarousel(1)} type="button"><ChevronRight size={20} /></button>
        )}
        </div>
        {catalogTotalPages > 1 && (
          <div className="catalog-pagination-bar">
            <button
              className="portal-outline"
              disabled={catalogLoading || catalogPage <= 1}
              onClick={() => {
                setCatalogPage((prev) => Math.max(1, prev - 1));
                document.querySelector("#medicines")?.scrollIntoView({ behavior: "smooth" });
              }}
              type="button"
            >
              Previous page
            </button>
            <span>Page {catalogPage} of {catalogTotalPages}</span>
            <button
              className="portal-outline"
              disabled={catalogLoading || catalogPage >= catalogTotalPages}
              onClick={() => {
                setCatalogPage((prev) => Math.min(catalogTotalPages, prev + 1));
                document.querySelector("#medicines")?.scrollIntoView({ behavior: "smooth" });
              }}
              type="button"
            >
              Next page
            </button>
          </div>
        )}
      </section>

      <section className="content-section mb-benefits" aria-label="Medby promises">
        {BENEFITS.map(({ icon: Icon, title, note }) => (
          <div className="mb-benefit" key={title}><Icon size={30} strokeWidth={1.5} /><span><strong>{title}</strong><small>{note}</small></span></div>
        ))}
      </section>

      <nav className="mb-bottom-nav" aria-label="Primary">
        <a className="on" href="#top"><HomeIcon size={22} /><span>Home</span></a>
        <Link href="/search"><Search size={22} /><span>Search</span></Link>
        <Link href="/prescription-upload"><CloudUpload size={22} /><span>Upload Rx</span></Link>
        <Link href="/customer?section=history"><ClipboardList size={22} /><span>Orders</span></Link>
        <Link href="/customer"><UserRound size={22} /><span>Account</span></Link>
      </nav>

      <footer>
        <div className="footer-inner">
          <a className="brand footer-brand" href="#top" aria-label="Medby home"><BrandLogo reversed /></a>
          <p>One trusted marketplace for pharmacies, medicines and local delivery.</p>
          <div><a href="#medicines">Medicines</a><Link href="/customer">Customer portal</Link><a href="/vendor">Pharmacy Partner Login</a><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><Link href="/refunds">Refunds</Link></div>
        </div>
      </footer>
    </main>
  );
}
