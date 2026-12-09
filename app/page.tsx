"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BrandLogo } from "./brand-logo";
import { SiteHeader } from "./site-header";
import { getAuthClient } from "./marketplace-client";
import {
  STOREFRONT_CATEGORY_QUERIES,
  STOREFRONT_POPULAR_SEARCHES,
  medicineDetailUrl,
  storefrontAddToCartUrl,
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
  Baby,
  BadgeIndianRupee,
  FileUp,
  HeartPulse,
  MapPin,
  Navigation,
  Pill,
  Search,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Truck,
  UserRound,
  Zap,
} from "lucide-react";

const categories = [
  { name: "Medicines", note: "Prescription & OTC medicines", icon: Pill, tone: "mint" },
  { name: "Wellness", note: "Vitamins, immunity & daily health", icon: HeartPulse, tone: "green" },
  { name: "Baby Care", note: "Nutrition, diapers & baby essentials", icon: Baby, tone: "amber" },
  { name: "Health Devices", note: "Thermometers, BP monitors, oximeters & more", icon: Stethoscope, tone: "violet" },
];

const trustIndicators = [
  { icon: ShieldCheck, label: "Licensed Pharmacies", note: "Only verified, local pharmacies" },
  { icon: UserRound, label: "Pharmacist-Reviewed", note: "Prescriptions checked by pharmacists" },
  { icon: BadgeIndianRupee, label: "Transparent Unit Pricing", note: "Compare exact alternatives & prices" },
  { icon: Truck, label: "PIN-Checked Delivery", note: "Serviceable in your location" },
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
    setQuery(nextQuery);
    setCatalogPage(1);
    setShowSuggestions(false);
    document.querySelector("#medicines")?.scrollIntoView({ behavior: "smooth" });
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
      router.push(storefrontAddToCartUrl(product.inventoryId ?? 0));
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
    <main className="site-shell">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={cartCount}
        deliveryLabel={activePincode ? `PIN ${activePincode}` : undefined}
        onDeliveryClick={() => setLocationOpen((current) => !current)}
        onSearchQueryChange={(value) => { setQuery(value); setCatalogPage(1); }}
        onSearchSubmit={() => document.querySelector("#medicines")?.scrollIntoView({ behavior: "smooth" })}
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
            <Link className="pin-popover-link" href="/customer?section=orders">Open saved addresses &amp; checkout</Link>
          </p>
        </div>
      )}

      <section className="hero" id="top">
        <div className="hero-content">
          <div className="hero-copy">
            <div className="eyebrow"><Sparkles size={15} /> Your neighbourhood pharmacy</div>
            <h1>Order Medicines Online<br /><span>from Trusted Local Pharmacies</span></h1>
            <p>Genuine medicines · Pharmacist-reviewed prescriptions · Fast delivery</p>

            <div className="search-mode-tabs" role="group" aria-label="Search type">
              {([
                ["all", "All matches"],
                ["brand", "Brand name"],
                ["generic", "Generic"],
                ["composition", "Composition / salt"],
              ] as const).map(([modeValue, label]) => (
                <button
                  className={searchMode === modeValue ? "active" : ""}
                  key={modeValue}
                  onClick={() => {
                    setSearchMode(modeValue);
                    setCatalogPage(1);
                  }}
                  type="button"
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="search-shell">
              <div className="search-panel" role="search">
                <Search size={22} />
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
                  placeholder={searchMode === "composition" ? "Search active ingredient e.g. Paracetamol 650mg" : "Search brand name or salt composition"}
                  role="combobox"
                  value={query}
                />
                <button
                  onClick={() => {
                    setShowSuggestions(false);
                    document.querySelector("#medicines")?.scrollIntoView({ behavior: "smooth" });
                  }}
                  type="button"
                >
                  Search
                </button>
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

            <div className="hero-or-divider"><span /><em>or</em><span /></div>

            <div className="hero-cta-row">
              <Link className="upload-rx-hero-cta" href="/customer?section=prescriptions">
                <FileUp size={18} />
                <span><strong>Upload Prescription</strong><small>Get your prescription reviewed by a pharmacist</small></span>
                <ArrowRight size={17} />
              </Link>
            </div>

            <div className="quick-links">
              <span>Popular:</span>
              {STOREFRONT_POPULAR_SEARCHES.map((term) => (
                <a
                  href="#medicines"
                  key={term}
                  onClick={(event) => {
                    event.preventDefault();
                    selectMedicineSearch(term);
                  }}
                >
                  {term}
                </a>
              ))}
            </div>
          </div>

          <div className="hero-visual" aria-label="Medby medicine delivery service">
            <div className="orb orb-one" />
            <div className="orb orb-two" />
            <div className="delivery-card">
              <div className="delivery-head">
                <span className="delivery-icon"><Truck size={25} /></span>
                <div><small>Secure marketplace</small><strong>Live pharmacy inventory</strong></div>
                <span className="live-dot">Verified</span>
              </div>
              <div className="route-map">
                <div className="route-line" />
                <span className="route-start"><Pill size={17} /></span>
                <span className="route-rider"><Navigation size={18} /></span>
                <span className="route-end"><MapPin size={17} /></span>
              </div>
            </div>

            <div className="hero-indicator-chip chip-one"><Zap size={18} /><span><strong>Fast Delivery</strong><small>in Your Area</small></span></div>
            <div className="hero-indicator-chip chip-two"><ShieldCheck size={18} /><span><strong>Genuine</strong><small>Medicines</small></span></div>
            <div className="hero-indicator-chip chip-three"><UserRound size={18} /><span><strong>Pharmacist</strong><small>Reviewed</small></span></div>
          </div>
        </div>
      </section>

      <section className="content-section trust-strip" aria-label="Why choose Medby">
        {trustIndicators.map(({ icon: Icon, label, note }) => (
          <div className="trust-strip-item" key={label}>
            <Icon size={20} />
            <span><strong>{label}</strong><small>{note}</small></span>
          </div>
        ))}
      </section>

      <section className="content-section categories-section" aria-labelledby="category-title">
        <div className="category-grid">
          {categories.map(({ name, note, icon: Icon, tone }) => (
            <a
              className={`category-card category-${tone}`}
              href="#medicines"
              key={name}
              onClick={(event) => {
                event.preventDefault();
                selectMedicineSearch(STOREFRONT_CATEGORY_QUERIES[name] ?? name);
              }}
            >
              <span className={`category-icon ${tone}`}><Icon size={24} /></span>
              <strong>{name}</strong>
              <small>{note}</small>
            </a>
          ))}
        </div>
      </section>

      <section className="content-section product-section" id="medicines" aria-labelledby="product-title">
        <div className="section-heading">
          <div>
            <span className="section-kicker">{searchingRecoveredCatalogue ? "LIVE MEDICINE SEARCH" : "POPULAR NEAR YOU"}</span>
            <h2 id="product-title">
              {searchingRecoveredCatalogue ? `Catalogue results for “${query.trim()}”` : "Everyday health essentials"}
              {catalogTotal > 0 ? <small className="results-count-pill">{catalogTotal.toLocaleString("en-IN")} matches</small> : null}
            </h2>
          </div>
          <Link href="/customer?section=prescriptions"><FileUp size={16} /> Upload a prescription instead</Link>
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
        <div className="product-grid">
          {displayedProducts.map((product) => (
            <article className="product-card" key={product.id}>
              <div className={`product-art ${product.tone}`}>
                <Pill size={44} strokeWidth={1.5} />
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

      <section className="content-section pharmacy-section" id="pharmacies" aria-labelledby="pharmacy-title">
        <div className="pharmacy-copy">
          <span className="section-kicker">LOCAL &amp; RELIABLE</span>
          <h2 id="pharmacy-title">Your neighbourhood pharmacy, now online.</h2>
          <p>Medby connects customers with licensed local pharmacies while giving every partner the tools to manage stock, orders, payments and delivery.</p>
          <Link className="primary-link" href="/customer?section=prescriptions">Upload prescription for review <ArrowRight size={18} /></Link>
        </div>
        <div className="pharmacy-list">
          <article className="pharmacy-row">
            <span className="pharmacy-avatar"><ShieldCheck size={20} /></span>
            <div>
              <strong>Only approved live pharmacies are shown</strong>
              <small><MapPin size={14} /> Search live stock to see the serving pharmacy and PIN-code availability.</small>
            </div>
            <Link className="primary-link" href="/customer">Open live marketplace</Link>
          </article>
        </div>
      </section>

      <section className="how-section" id="how-it-works">
        <div className="content-section">
          <h2>How Medby Works</h2>
          <div className="steps-grid">
            <div className="step-item">
              <span className="step-icon"><Search size={22} /></span>
              <div><strong>1. Search &amp; Choose</strong><p>Find medicines by brand, name or salt composition.</p></div>
            </div>
            <ArrowRight className="step-arrow" size={20} />
            <div className="step-item">
              <span className="step-icon"><FileUp size={22} /></span>
              <div><strong>2. Upload Prescription (if required)</strong><p>Get it reviewed by a pharmacist.</p></div>
            </div>
            <ArrowRight className="step-arrow" size={20} />
            <div className="step-item">
              <span className="step-icon"><Truck size={22} /></span>
              <div><strong>3. Get it Delivered</strong><p>Receive genuine medicines from a trusted local pharmacy.</p></div>
            </div>
          </div>
        </div>
      </section>

      <footer>
        <div className="footer-inner">
          <a className="brand footer-brand" href="#top" aria-label="Medby home"><BrandLogo reversed /></a>
          <p>One trusted marketplace for pharmacies, medicines and local delivery.</p>
          <div><a href="#medicines">Medicines</a><a href="#pharmacies">Partner pharmacies</a><a href="#how-it-works">Support</a><a href="/vendor">Pharmacy Partner Login</a><a href="/admin">Admin Login</a></div>
        </div>
      </footer>
    </main>
  );
}
