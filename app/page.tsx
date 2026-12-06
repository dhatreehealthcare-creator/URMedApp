"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BrandLogo } from "./brand-logo";
import {
  STOREFRONT_CATEGORY_QUERIES,
  STOREFRONT_POPULAR_SEARCHES,
  medicineDetailUrl,
  storefrontAddToCartUrl,
} from "../lib/storefront-navigation";
import type { CatalogItemDto, CatalogSearchMode, CatalogSuggestion } from "../lib/customer-catalog";
import {
  ArrowRight,
  BadgeIndianRupee,
  Baby,
  ChevronDown,
  Clock3,
  FileUp,
  HeartPulse,
  MapPin,
  Navigation,
  Pill,
  Search,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Stethoscope,
  Truck,
  UserRound,
} from "lucide-react";

const categories = [
  { name: "Medicines", note: "Prescription & OTC", icon: Pill, tone: "teal" },
  { name: "Wellness", note: "Everyday health", icon: HeartPulse, tone: "blue" },
  { name: "Baby care", note: "Gentle essentials", icon: Baby, tone: "amber" },
  { name: "Devices", note: "Health monitoring", icon: Stethoscope, tone: "violet" },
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
  pincodeBadge: string;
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

export default function Home() {
  const [query, setQuery] = useState("");
  const [searchMode, setSearchMode] = useState<CatalogSearchMode>("all");
  const [pincodeInput, setPincodeInput] = useState("");
  const [activePincode, setActivePincode] = useState("");
  const [locationOpen, setLocationOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<CatalogSuggestion[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [catalogResults, setCatalogResults] = useState<StorefrontProduct[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");

  const selectMedicineSearch = (nextQuery: string) => {
    setQuery(nextQuery);
    setShowSuggestions(false);
    document.querySelector("#medicines")?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    const clean = query.trim();
    if (clean.length < 2) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: clean, limit: "7" });
        if (activePincode) params.set("pincode", activePincode);
        const response = await fetch(`/api/catalog/suggest?${params}`, { signal: controller.signal });
        if (!response.ok) return;
        const payload = (await response.json()) as { suggestions: CatalogSuggestion[] };
        setSuggestions(payload.suggestions ?? []);
      } catch {
        // Silent suggestion abort/network recovery
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, activePincode]);

  useEffect(() => {
    const value = query.trim();
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setCatalogLoading(true);
      setCatalogError("");
      try {
        const params = new URLSearchParams({ limit: "24", searchMode });
        if (value.length >= 2) params.set("q", value);
        if (activePincode) params.set("pincode", activePincode);
        const response = await fetch(`/api/catalog?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Recovered catalogue is temporarily unavailable");
        const payload = (await response.json()) as { products: CatalogItemDto[] };
        const tones = ["mint", "peach", "sky", "lilac"];
        setCatalogResults(
          payload.products.map((product, index) => {
            const mrpStr =
              product.mrpPaise && product.salePricePaise && product.mrpPaise > product.salePricePaise
                ? formatRupees(product.mrpPaise)
                : "";
            const pinAvail = product.pincodeAvailability;
            const pincodeBadge = activePincode
              ? pinAvail?.serviceable
                ? `Available in ${activePincode}${pinAvail.estimatedEtaMinutes ? ` (~${pinAvail.estimatedEtaMinutes} min)` : ""}`
                : `Check PIN ${activePincode}`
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
              price: product.salePricePaise !== null ? formatRupees(product.salePricePaise) : "Price on stock check",
              mrp: mrpStr,
              unitPriceLabel:
                product.unitPricePaise !== null ? `${formatRupees(product.unitPricePaise)} / unit` : "",
              discount: product.inventoryId ? "Live stock" : "Catalogue",
              pharmacy: product.pharmacyName
                ? `${product.pharmacyName}${product.branchName && product.branchName !== product.pharmacyName ? ` (${product.branchName})` : ""} · ${product.availableQuantity} available`
                : `Shared catalogue · Product #${product.legacyId}`,
              pincodeBadge,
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
  }, [query, searchMode, activePincode]);

  const applyPincode = () => {
    const cleaned = pincodeInput.replace(/\D/g, "").slice(0, 6);
    setPincodeInput(cleaned);
    setActivePincode(cleaned.length === 6 ? cleaned : "");
    setLocationOpen(false);
  };

  const visibleSuggestions = query.trim().length >= 2 ? suggestions : [];
  const searchingRecoveredCatalogue = query.trim().length >= 2;
  const displayedProducts = catalogResults;

  return (
    <main className="site-shell">
      <header className="topbar">
        <div className="nav-wrap">
          <a className="brand" href="#top" aria-label="Medby home"><BrandLogo /></a>

          <button
            aria-expanded={locationOpen}
            className="location-control"
            onClick={() => setLocationOpen((current) => !current)}
            type="button"
          >
            <MapPin size={18} />
            <span>
              <small>Delivery area / PIN</small>
              {activePincode ? `PIN ${activePincode} selected` : "Choose your saved address at checkout"}
            </span>
            <ChevronDown size={16} />
          </button>

          <nav className="main-nav" aria-label="Primary navigation">
            <a href="#medicines">Medicines</a>
            <Link href="/customer?section=prescriptions">Upload Rx</Link>
            <a href="#pharmacies">Pharmacies</a>
            <Link className="workspace-link" href="/vendor">Partner console</Link>
          </nav>

          <div className="nav-actions">
            <Link className="icon-button" href="/customer" aria-label="Customer account">
              <UserRound size={20} />
            </Link>
            <Link className="cart-button" href="/customer?section=orders">
              <ShoppingCart size={20} />
              <span>Live cart</span>
            </Link>
          </div>
        </div>
        {locationOpen && (
          <div className="nav-wrap pin-popover" role="region" aria-label="Delivery PIN code and saved addresses">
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
                <button
                  className="pin-clear"
                  onClick={() => {
                    setPincodeInput("");
                    setActivePincode("");
                  }}
                  type="button"
                >
                  Clear
                </button>
              )}
            </div>
            <p>
              Delivery eligibility &amp; pharmacy branch serviceability check against active PIN mappings.{" "}
              <Link href="/customer?section=orders">Open saved addresses &amp; checkout</Link>
            </p>
          </div>
        )}
      </header>

      <section className="hero" id="top">
        <div className="hero-content">
          <div className="hero-copy">
            <div className="eyebrow"><Sparkles size={15} /> Trusted neighbourhood pharmacies, transparent pricing</div>
            <h1>Your medicines,<br /><span>closer than ever.</span></h1>
            <p>Search by brand name or salt composition, compare verified exact-match alternatives by unit price, or upload a prescription for pharmacist review.</p>

            <div className="search-mode-tabs" role="group" aria-label="Search type">
              {([
                ["all", "All matches"],
                ["brand", "Brand name"],
                ["composition", "Composition / salt"],
              ] as const).map(([modeValue, label]) => (
                <button
                  className={searchMode === modeValue ? "active" : ""}
                  key={modeValue}
                  onClick={() => setSearchMode(modeValue)}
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
                  aria-label="Search medicines by brand name or composition"
                  onBlur={() => window.setTimeout(() => setShowSuggestions(false), 180)}
                  onChange={(event) => {
                    const next = event.target.value;
                    setQuery(next);
                    if (next.trim().length < 2) setSuggestions([]);
                    setShowSuggestions(true);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  placeholder={searchMode === "composition" ? "Search active ingredient e.g. Paracetamol 650mg" : "Search brand name or salt composition"}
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
              {showSuggestions && visibleSuggestions.length > 0 && (
                <div className="search-suggestions" role="listbox" aria-label="Medicine suggestions">
                  {visibleSuggestions.map((item) => (
                    <Link
                      className="suggestion-row"
                      href={medicineDetailUrl(item.id, activePincode)}
                      key={item.id}
                      onMouseDown={(event) => event.preventDefault()}
                      role="option"
                    >
                      <div>
                        <strong>{item.name}</strong>
                        <small>{item.composition}{item.dosageForm ? ` · ${item.dosageForm}` : ""}</small>
                      </div>
                      <span className="suggestion-right">
                        {item.matchType === "exact_brand" && <em>Exact brand</em>}
                        {item.unitPricePaise !== null && <b>{formatRupees(item.unitPricePaise)} / unit</b>}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            <div className="hero-cta-row">
              <Link className="upload-rx-hero-cta" href="/customer?section=prescriptions">
                <FileUp size={18} />
                <span><strong>Upload Prescription</strong><small>Camera capture, JPG, PNG or PDF · Pharmacist reviewed</small></span>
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

            <div className="trust-row">
              <div><ShieldCheck size={20} /><span><strong>Verified</strong> equivalent comparisons</span></div>
              <div><Truck size={20} /><span><strong>PIN-checked</strong> local delivery</span></div>
              <div><BadgeIndianRupee size={20} /><span><strong>Unit price</strong> transparency</span></div>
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
              <div className="delivery-meta">
                <div><Clock3 size={17} /><span><small>At checkout</small><strong>Stock revalidated</strong></span></div>
                <div className="rider-stack"><i>Rx</i><span><small>Prescription medicines</small><strong>Pharmacist review</strong></span></div>
              </div>
            </div>

            <div className="floating-card prescription-card">
              <ShieldCheck size={19} />
              <span><strong>Prescription verified</strong><small>Reviewed by pharmacist</small></span>
            </div>
            <div className="floating-card rating-card"><ShoppingCart size={18} /><span><strong>Compare alternatives</strong><small>Same salt, strength &amp; form</small></span></div>
          </div>
        </div>
      </section>

      <section className="content-section categories-section" aria-labelledby="category-title">
        <div className="section-heading">
          <div><span className="section-kicker">EXPLORE</span><h2 id="category-title">Shop by category</h2></div>
          <a href="#medicines">View all categories <ArrowRight size={17} /></a>
        </div>
        <div className="category-grid">
          {categories.map(({ name, note, icon: Icon, tone }) => (
            <a
              className="category-card"
              href="#medicines"
              key={name}
              onClick={(event) => {
                event.preventDefault();
                selectMedicineSearch(STOREFRONT_CATEGORY_QUERIES[name] ?? name);
              }}
            >
              <span className={`category-icon ${tone}`}><Icon size={26} /></span>
              <span><strong>{name}</strong><small>{note}</small></span>
              <ArrowRight size={18} />
            </a>
          ))}
        </div>
      </section>

      <section className="content-section product-section" id="medicines" aria-labelledby="product-title">
        <div className="section-heading">
          <div>
            <span className="section-kicker">{searchingRecoveredCatalogue ? "LIVE MEDICINE SEARCH" : "POPULAR NEAR YOU"}</span>
            <h2 id="product-title">{searchingRecoveredCatalogue ? `Catalogue results for “${query.trim()}”` : "Everyday health essentials"}</h2>
          </div>
          <Link href="/customer?section=prescriptions"><FileUp size={16} /> Upload a prescription instead</Link>
        </div>
        {catalogLoading && <div className="catalogue-state"><span className="catalogue-loader" /> Searching the live medicine catalogue…</div>}
        {catalogError && <div className="catalogue-state error">{catalogError}</div>}
        {!catalogLoading && searchingRecoveredCatalogue && !catalogError && !displayedProducts.length && (
          <div className="catalogue-state">No medicine matched this search.</div>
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
                {product.pincodeBadge && <div className="pin-card-note"><MapPin size={13} /> {product.pincodeBadge}</div>}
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
                      disabled={!product.inventoryId}
                      onClick={() => product.inventoryId && window.location.assign(storefrontAddToCartUrl(product.inventoryId))}
                      type="button"
                    >
                      {product.inventoryId ? "Add in live cart" : "Stock unavailable"}
                    </button>
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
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
          <span className="section-kicker">SIMPLE. SAFE. TRACKED.</span>
          <h2>From search to doorstep</h2>
          <div className="steps-grid">
            <div><span>01</span><Search size={23} /><strong>Find your medicine</strong><p>Search by brand or composition and compare unit prices safely.</p></div>
            <div><span>02</span><ShieldCheck size={23} /><strong>Pharmacist confirms</strong><p>Prescription medicines are reviewed before fulfilment.</p></div>
            <div><span>03</span><Truck size={23} /><strong>Choose delivery</strong><p>Pharmacy delivery or a Medby partner—tracked end to end.</p></div>
          </div>
        </div>
      </section>

      <footer>
        <div className="footer-inner">
          <a className="brand footer-brand" href="#top" aria-label="Medby home"><BrandLogo reversed /></a>
          <p>One trusted marketplace for pharmacies, medicines and local delivery.</p>
          <div><a href="#medicines">Medicines</a><a href="#pharmacies">Partner pharmacies</a><a href="#how-it-works">Support</a></div>
        </div>
      </footer>
    </main>
  );
}
