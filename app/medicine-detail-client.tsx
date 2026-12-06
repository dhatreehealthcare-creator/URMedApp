"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  Building2,
  CheckCircle2,
  FileUp,
  Info,
  MapPin,
  Package,
  Pill,
  ShieldAlert,
  ShoppingCart,
  Truck,
} from "lucide-react";
import { BrandLogo } from "./brand-logo";
import { medicineDetailUrl, storefrontAddToCartUrl } from "../lib/storefront-navigation";
import type {
  CatalogAlternativeEntry,
  CatalogClinicalInfo,
  CatalogItemDto,
} from "../lib/customer-catalog";

type DetailPayload = {
  product: CatalogItemDto;
  clinicalInfo: CatalogClinicalInfo;
  alternatives: CatalogAlternativeEntry[];
  emptyMessage: string | null;
  policy: { automaticSubstitution: false; clinicalNotice: string };
  error?: string;
};

function formatRupees(paise: number | null): string {
  if (paise === null || !Number.isFinite(paise)) return "Price on stock check";
  return `₹${(paise / 100).toFixed(2)}`;
}

export function MedicineDetailClient({ productId, initialPincode = "" }: { productId: number; initialPincode?: string }) {
  const [pincode, setPincode] = useState(initialPincode);
  const [pincodeInput, setPincodeInput] = useState(initialPincode);
  const [data, setData] = useState<DetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const qs = /^\d{6}$/.test(pincode) ? `?pincode=${pincode}` : "";
        const response = await fetch(`/api/catalog/${productId}${qs}`, { signal: controller.signal });
        const payload = (await response.json()) as DetailPayload;
        if (!response.ok) throw new Error(payload.error || "Medicine details could not be loaded");
        setData(payload);
      } catch (reason) {
        if ((reason as Error).name !== "AbortError") {
          setError(reason instanceof Error ? reason.message : "Medicine details could not be loaded");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [productId, pincode]);

  const applyPincode = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pincodeInput.replace(/\D/g, "").slice(0, 6);
    setPincodeInput(cleaned);
    setPincode(cleaned.length === 6 ? cleaned : "");
  };

  const product = data?.product ?? null;
  const clinical = data?.clinicalInfo ?? null;
  const alternatives = data?.alternatives ?? [];

  return (
    <main className="site-shell">
      <header className="topbar">
        <div className="nav-wrap">
          <Link className="brand" href="/" aria-label="Medby home"><BrandLogo /></Link>
          <form className="pin-checker-inline" onSubmit={applyPincode}>
            <MapPin size={16} />
            <input
              aria-label="Check PIN code availability"
              inputMode="numeric"
              maxLength={6}
              onChange={(e) => setPincodeInput(e.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="PIN code (e.g. 500081)"
              value={pincodeInput}
            />
            <button type="submit">Check PIN</button>
          </form>
          <div className="nav-actions">
            <Link className="workspace-link" href="/customer?section=prescriptions"><FileUp size={15} /> Upload Rx</Link>
            <Link className="cart-button" href="/customer?section=orders"><ShoppingCart size={18} /> <span>Live cart</span></Link>
          </div>
        </div>
      </header>

      <div className="medicine-detail-wrap">
        <div className="detail-breadcrumb">
          <Link href="/"><ArrowLeft size={16} /> Back to medicine search</Link>
          {pincode && <span className="pin-active-pill"><MapPin size={14} /> Filtering for PIN {pincode}</span>}
        </div>

        {loading && <div className="catalogue-state"><span className="catalogue-loader" /> Loading verified medicine details and alternatives…</div>}
        {error && <div className="catalogue-state error" role="alert">{error}</div>}

        {!loading && product && clinical && (
          <>
            <section className="medicine-hero-card">
              <div className="medicine-hero-media">
                {product.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img alt={`${product.name} pack`} src={product.imageUrl} />
                ) : (
                  <div className="medicine-placeholder-art">
                    <Pill size={56} strokeWidth={1.4} />
                    <span>{product.dosageForm || "Medicine Pack"}</span>
                  </div>
                )}
                <div className="medicine-badge-row">
                  <span className={`rx-badge ${product.prescriptionRequired ? "rx" : "otc"}`}>
                    {product.prescriptionRequired ? "Prescription Required (Rx)" : "OTC · No Rx Required"}
                  </span>
                  {product.drugSchedule && product.drugSchedule !== "UNCLASSIFIED" && (
                    <span className="schedule-pill">Schedule {product.drugSchedule}</span>
                  )}
                </div>
              </div>

              <div className="medicine-hero-info">
                <span className="section-kicker">{product.marketer || product.manufacturer}</span>
                <h1>{product.name}</h1>
                <p className="medicine-subline">
                  {product.dosageForm || "Standard Form"}
                  {product.routeOfAdministration ? ` · ${product.routeOfAdministration}` : ""}
                  {product.releaseType ? ` · ${product.releaseType.replaceAll("_", " ")}` : ""}
                  {product.packaging ? ` · ${product.packaging}` : ""}
                </p>

                <div className="ingredients-box">
                  <strong>Active ingredients & individual strengths</strong>
                  {product.ingredients.length ? (
                    <ul>
                      {product.ingredients.map((ing, idx) => (
                        <li key={`${ing.normalizedName}-${idx}`}>
                          <span>{ing.name}</span>
                          <b>{[ing.strengthValue, ing.strengthUnit].filter(Boolean).join(" ") || "Strength listed on pack"}</b>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>{product.composition || "Composition under catalogue verification"}</p>
                  )}
                </div>

                <dl className="spec-grid">
                  <div><dt><Building2 size={14} /> Marketer</dt><dd>{product.marketer || product.manufacturer || "Not specified"}</dd></div>
                  <div><dt><Package size={14} /> Pack size</dt><dd>{product.packaging || `${product.unitsPerPack} unit(s)`} ({product.unitsPerPack} unit{product.unitsPerPack === 1 ? "" : "s"}/pack)</dd></div>
                  <div><dt><Info size={14} /> Dosage & Release</dt><dd>{[product.dosageForm || "Standard", product.releaseType ? product.releaseType.replaceAll("_", " ") : "Immediate / standard"].join(" · ")}</dd></div>
                  <div>
                    <dt><Truck size={14} /> Availability</dt>
                    <dd>
                      {product.inventoryId ? (
                        <>
                          {product.pharmacyName}{product.branchName && product.branchName !== product.pharmacyName ? ` (${product.branchName})` : ""} · {product.availableQuantity} in stock
                          {product.pincodeAvailability && (
                            <span className={`pin-status-inline ${product.pincodeAvailability.serviceable ? "ok" : "miss"}`}>
                              {product.pincodeAvailability.serviceable
                                ? ` · Serves ${pincode}${product.pincodeAvailability.estimatedEtaMinutes ? ` (~${product.pincodeAvailability.estimatedEtaMinutes} min)` : ""}`
                                : ` · PIN ${pincode} not mapped`}
                            </span>
                          )}
                        </>
                      ) : "Currently out of stock in live pharmacies"}
                    </dd>
                  </div>
                </dl>

                <div className="medicine-price-cta">
                  <div className="price-stack">
                    <strong>{formatRupees(product.salePricePaise)}</strong>
                    {product.mrpPaise && product.salePricePaise && product.mrpPaise > product.salePricePaise && (
                      <del>MRP {formatRupees(product.mrpPaise)}</del>
                    )}
                    <span className="unit-price-chip">
                      {product.unitPricePaise !== null ? `${formatRupees(product.unitPricePaise)} / unit` : "Unit price shown with live stock"}
                    </span>
                  </div>
                  <div className="cta-buttons">
                    {product.inventoryId ? (
                      <button
                        className="portal-primary"
                        onClick={() => window.location.assign(storefrontAddToCartUrl(product.inventoryId!))}
                        type="button"
                      >
                        <ShoppingCart size={16} /> Add in live cart
                      </button>
                    ) : (
                      <Link className="portal-outline" href="/customer?section=prescriptions">
                        <FileUp size={16} /> Upload Rx for assistance
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Exact-Match Verified Alternative Brands Comparison */}
            <section className="detail-panel" aria-labelledby="alternatives-heading">
              <div className="detail-panel-head">
                <div>
                  <span className="section-kicker">EXACT-MATCH ALTERNATIVES COMPARISON</span>
                  <h2 id="alternatives-heading">Compare verified equivalent brands by unit price</h2>
                  <p>{data?.policy.clinicalNotice}</p>
                </div>
                <span className="safety-policy-pill"><ShieldAlert size={15} /> No automatic substitution</span>
              </div>

              <div className="baseline-pinned-card">
                <div>
                  <span className="baseline-tag">Selected Brand (Baseline)</span>
                  <h3>{product.name}</h3>
                  <small>{product.marketer || product.manufacturer} · {product.packaging || `${product.unitsPerPack} unit(s)`}</small>
                </div>
                <div className="baseline-metrics">
                  <span><small>Pack price</small><strong>{formatRupees(product.salePricePaise)}</strong></span>
                  <span><small>Unit price</small><strong>{product.unitPricePaise !== null ? `${formatRupees(product.unitPricePaise)} / unit` : "—"}</strong></span>
                </div>
              </div>

              {alternatives.length === 0 ? (
                <div className="catalogue-state" data-testid="no-verified-alternatives">
                  {data?.emptyMessage || "No verified alternatives found."}
                </div>
              ) : (
                <div className="alternatives-table-wrap">
                  <table className="alternatives-table">
                    <thead>
                      <tr>
                        <th>Verified Alternative Brand</th>
                        <th>Marketer & Pack</th>
                        <th>Pack Price</th>
                        <th>Unit Price (Sorted)</th>
                        <th>Difference</th>
                        <th>Availability</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {alternatives.map((alt) => (
                        <tr key={alt.id}>
                          <td>
                            <strong><Link href={medicineDetailUrl(alt.id, pincode)}>{alt.name}</Link></strong>
                            <small>{alt.dosageForm}{alt.releaseType ? ` · ${alt.releaseType.replaceAll("_", " ")}` : ""}</small>
                            {alt.governanceVerified && <span className="verified-alt-tag"><BadgeCheck size={13} /> Pharmacist/Admin verified link</span>}
                          </td>
                          <td>
                            <span>{alt.marketer || alt.manufacturer}</span>
                            <small>{alt.packaging || `${alt.unitsPerPack} unit(s)`}</small>
                          </td>
                          <td>
                            <strong>{formatRupees(alt.salePricePaise)}</strong>
                            {alt.mrpPaise && alt.salePricePaise && alt.mrpPaise > alt.salePricePaise && <small><del>MRP {formatRupees(alt.mrpPaise)}</del></small>}
                          </td>
                          <td>
                            <strong className="unit-price-highlight">
                              {alt.unitPricePaise !== null ? `${formatRupees(alt.unitPricePaise)} / unit` : "Unavailable"}
                            </strong>
                          </td>
                          <td>
                            {alt.savingsBadge ? (
                              <span className={`diff-badge ${alt.percentVsBaseline !== null && alt.percentVsBaseline < 0 ? "cheaper" : alt.percentVsBaseline && alt.percentVsBaseline > 0 ? "costlier" : "same"}`}>
                                {alt.savingsBadge}
                              </span>
                            ) : "—"}
                          </td>
                          <td>
                            {alt.inventoryId ? (
                              <small>{alt.pharmacyName} ({alt.availableQuantity} qty)</small>
                            ) : <small>Out of stock</small>}
                          </td>
                          <td>
                            <div className="alt-actions">
                              <Link className="portal-outline" href={medicineDetailUrl(alt.id, pincode)}>Compare</Link>
                              {alt.inventoryId && (
                                <button
                                  className="portal-secondary"
                                  onClick={() => window.location.assign(storefrontAddToCartUrl(alt.inventoryId!))}
                                  type="button"
                                >
                                  Add
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Structured Clinical Information */}
            <section className="detail-panel" aria-labelledby="clinical-heading">
              <div className="detail-panel-head">
                <div>
                  <span className="section-kicker">CLINICAL INFORMATION</span>
                  <h2 id="clinical-heading">Medicine usage, safety & clinical review</h2>
                </div>
                {clinical.needsClinicalReview ? (
                  <span className="clinical-review-badge needs-review">
                    <AlertTriangle size={15} /> Needs clinical review
                  </span>
                ) : (
                  <span className="clinical-review-badge reviewed">
                    <CheckCircle2 size={15} /> Clinically Reviewed
                    {clinical.clinicalReviewer ? ` by ${clinical.clinicalReviewer}` : ""}
                    {clinical.lastReviewedAt ? ` · ${new Date(clinical.lastReviewedAt).toLocaleDateString("en-IN")}` : ""}
                  </span>
                )}
              </div>

              <div className="clinical-grid">
                <article><h3>Plain-language overview</h3><p>{clinical.plainDescription || "Structured overview is pending clinical review for this product."}</p></article>
                {clinical.approvedUses && <article><h3>Approved uses</h3><p>{clinical.approvedUses}</p></article>}
                {clinical.howItWorks && <article><h3>How it works</h3><p>{clinical.howItWorks}</p></article>}
                {clinical.directionsForUse && <article><h3>Directions for use</h3><p>{clinical.directionsForUse}</p></article>}
                {clinical.commonSideEffects && <article><h3>Common side effects</h3><p>{clinical.commonSideEffects}</p></article>}
                {clinical.importantWarnings && <article className="warning-card"><h3>Important warnings</h3><p>{clinical.importantWarnings}</p></article>}
                {clinical.storageInstructions && <article><h3>Storage instructions</h3><p>{clinical.storageInstructions}</p></article>}
              </div>

              {clinical.faqs.length > 0 && (
                <div className="clinical-faqs">
                  <h3>Frequently asked questions</h3>
                  {clinical.faqs.map((faq, idx) => (
                    <details key={idx}>
                      <summary>{faq.question}</summary>
                      <p>{faq.answer}</p>
                    </details>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
