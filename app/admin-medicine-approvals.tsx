"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Pencil, RefreshCw, Search, XCircle } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { ProductAlternates } from "./product-alternates";
import { ManufacturerMaster } from "./manufacturer-master";
import { ManufacturerNameAutocomplete, MedicineNameAutocomplete } from "./catalog-autocomplete";
import { splitStrength } from "../lib/strength";
import { medicinePrefill, referenceWarning } from "../lib/medicine-prefill";
import type { CatalogMedicineSuggestion } from "../lib/medicine-catalog-search";
import styles from "./admin-screens.module.css";

type Governance = "pending" | "approved" | "rejected" | "inactive";
type ProductRow = {
  id: number; compatibilityId: number; genericName: string; tradeName: string; dosageFormId: number; dosageFormName: string;
  manufacturerId: number; manufacturerName: string; strengthValue: string; strengthUnit: string; packType: string; packSizeValue: string;
  packSizeUnit: string; dispensingUom: string; prescriptionRequired: number; gstPercent: number; hsnCode: string; drugSchedule: string;
  productInformation: string; coldChainRequired: number; governanceStatus: Governance; active: number; ownedSubmission: number; submittedVendorName: string | null;
};
type MasterData = {
  products: ProductRow[];
  dosageForms: Array<{ id: number; code: string; name: string }>;
  manufacturers: Array<{ id: number; name: string; linkedProducts: number }>;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};

const emptyForm = {
  id: 0, genericName: "", tradeName: "", dosageFormId: "", manufacturerId: "", strengthValue: "", strengthUnit: "mg", packType: "strip",
  packSizeValue: "", packSizeUnit: "tablet", dispensingUom: "tablet", prescriptionRequired: "false", gstPercent: "0", hsnCode: "",
  drugSchedule: "UNCLASSIFIED", productInformation: "", coldChainRequired: "false",
};

function toForm(product: ProductRow) {
  return {
    id: product.id, genericName: product.genericName ?? "", tradeName: product.tradeName ?? "",
    dosageFormId: String(product.dosageFormId ?? ""), manufacturerId: String(product.manufacturerId ?? ""),
    ...splitStrength(product.strengthValue ?? "", product.strengthUnit ?? "mg"),
    packType: product.packType ?? "strip", packSizeValue: product.packSizeValue ?? "", packSizeUnit: product.packSizeUnit ?? "tablet",
    dispensingUom: product.dispensingUom ?? "tablet", prescriptionRequired: String(Boolean(product.prescriptionRequired)),
    gstPercent: String(product.gstPercent ?? 0), hsnCode: product.hsnCode ?? "", drugSchedule: product.drugSchedule ?? "UNCLASSIFIED",
    productInformation: product.productInformation ?? "", coldChainRequired: String(Boolean(product.coldChainRequired)),
  };
}

const tabs: Array<[string, string]> = [["pending", "To approve"], ["approved", "Live"], ["rejected", "Rejected"], ["inactive", "Deactivated"], ["all", "All"]];
const stateLabel: Record<Governance, [string, string]> = { pending: ["Waiting", styles.amber], approved: ["Live", styles.green], rejected: ["Rejected", styles.red], inactive: ["Deactivated", styles.grey] };

export function AdminMedicineApprovals({ initialQuery = "" }: { initialQuery?: string }) {
  const endpoint = "/api/admin/products";
  const [data, setData] = useState<MasterData | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [query, setQuery] = useState(initialQuery);
  const [status, setStatus] = useState(initialQuery ? "all" : "pending");
  const [manufacturerQuery, setManufacturerQuery] = useState("");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [catalogNotice, setCatalogNotice] = useState("");
  const [rejecting, setRejecting] = useState<{ id: number; action: "reject" | "deactivate" } | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const parameters = new URLSearchParams({ q: query, status, manufacturerQ: manufacturerQuery, page: String(page), pageSize: "12" });
    try {
      const response = await authenticatedFetch(`${endpoint}?${parameters}`, { cache: "no-store" });
      const payload = await response.json() as MasterData & { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Medicines could not be loaded");
      setData(payload);
    } catch (failure) {
      setData(null);
      setError(failure instanceof Error ? failure.message : "Medicines could not be loaded");
    } finally { setLoading(false); }
  }, [manufacturerQuery, page, query, status]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const field = (name: keyof typeof emptyForm, value: string | number) => setForm((current) => ({ ...current, [name]: value }));
  const applyCatalogSuggestion = (suggestion: CatalogMedicineSuggestion) => {
    setForm((current) => ({ ...current, ...medicinePrefill(suggestion) }));
    setManufacturerQuery(suggestion.manufacturerName);
    setCatalogNotice(referenceWarning(suggestion));
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setError(""); setMessage("");
    const response = await authenticatedFetch(endpoint, { method: "PATCH", body: JSON.stringify({ ...form, action: "save" }) });
    const payload = await response.json() as { error?: string };
    if (!response.ok) { setError(payload.error ?? "The medicine could not be saved"); return; }
    setMessage("Medicine saved.");
    setForm(emptyForm); setCatalogNotice("");
    await load();
  };

  const decide = async (product: ProductRow, action: "approve" | "reject" | "deactivate") => {
    if ((action === "reject" || action === "deactivate") && !reason.trim()) { setError("Write a short reason first."); return; }
    setError(""); setMessage("");
    const response = await authenticatedFetch(endpoint, { method: "PATCH", body: JSON.stringify({ id: product.id, action, reason: reason.trim() }) });
    const payload = await response.json() as { error?: string };
    if (!response.ok) { setError(payload.error ?? "That did not work. Please try again."); return; }
    setMessage(action === "approve" ? "Medicine approved. It is live now." : action === "reject" ? "Medicine rejected." : "Medicine deactivated.");
    setRejecting(null); setReason("");
    if (form.id === product.id) { setForm(emptyForm); setCatalogNotice(""); }
    await load();
  };

  const duplicates = useMemo(() => {
    const seen = new Map<string, number>();
    for (const product of data?.products ?? []) {
      const key = `${(product.tradeName || product.genericName).trim().toLowerCase()}|${product.strengthValue}${product.strengthUnit}|${product.dosageFormId}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    return (product: ProductRow) => (seen.get(`${(product.tradeName || product.genericName).trim().toLowerCase()}|${product.strengthValue}${product.strengthUnit}|${product.dosageFormId}`) ?? 0) > 1;
  }, [data]);

  const editing = form.id > 0;
  return <div className={styles.stack}>
    <section className={styles.screen}>
      <div className={styles.top}>
        <div><h2>Medicines</h2><p>Approve medicines that pharmacies add, so they can be sold. Only approved medicines appear to customers.</p></div>
        <button className={styles.secondary} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button>
      </div>
      <div className={styles.tabs} role="group" aria-label="Medicine status">
        {tabs.map(([key, label]) => <button aria-pressed={status === key} className={styles.tab} key={key} onClick={() => { setStatus(key); setPage(1); }} type="button">{label}</button>)}
      </div>
      <form className={styles.row} onSubmit={(event) => { event.preventDefault(); setPage(1); void load(); }}>
        <label className={`${styles.field} ${styles.grow}`}><span className="sr-only">Search medicines</span><input onChange={(event) => setQuery(event.target.value)} placeholder="Search by name or manufacturer" value={query} /></label>
        <button className={styles.secondary} type="submit"><Search size={15} /> Search</button>
      </form>
      {message && <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={16} /><span>{message}</span></div>}
      {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={16} /><span>{error}</span></div>}
      {loading && <div className={styles.empty}>Loading medicines…</div>}
      {!loading && data?.products.length === 0 && <div className={styles.empty}><strong>{status === "pending" ? "Nothing to approve" : "No medicines found"}</strong>{status === "pending" ? "New medicines from pharmacies will appear here." : "Try another word or tab."}</div>}
      <ul className={styles.list}>{data?.products.map((product) => {
        const [label, tone] = stateLabel[product.governanceStatus];
        const asking = rejecting?.id === product.id ? rejecting.action : null;
        return <li className={styles.card} key={product.id}>
          <div className={styles.cardHead}>
            <div className={styles.grow}><strong>{product.tradeName || product.genericName}</strong><span className={styles.sub}>{product.genericName} · {product.strengthValue}{product.strengthUnit} · {product.dosageFormName}</span><span className={styles.sub}>{product.manufacturerName} · {product.packType} of {product.packSizeValue} {product.packSizeUnit}{product.submittedVendorName ? ` · added by ${product.submittedVendorName}` : ""}</span></div>
            <div className={styles.row}>{duplicates(product) && <span className={`${styles.pill} ${styles.amber}`}>Name looks like a duplicate</span>}<span className={`${styles.pill} ${tone}`}>{label}</span></div>
          </div>
          <div className={styles.actions}>
            {product.governanceStatus !== "approved" && <button className={styles.primary} onClick={() => void decide(product, "approve")} type="button">Approve</button>}
            {product.governanceStatus === "pending" && <button className={styles.danger} onClick={() => { setRejecting({ id: product.id, action: "reject" }); setReason(""); }} type="button"><XCircle size={15} /> Reject</button>}
            {product.governanceStatus === "approved" && <button className={styles.danger} onClick={() => { setRejecting({ id: product.id, action: "deactivate" }); setReason(""); }} type="button">Deactivate</button>}
            <button className={styles.secondary} onClick={() => { setManufacturerQuery(product.manufacturerName ?? ""); setForm(toForm(product)); window.scrollTo({ top: 0, behavior: "smooth" }); }} type="button"><Pencil size={14} /> Edit details</button>
          </div>
          {asking && <div className={styles.stack}>
            <textarea aria-label={asking === "reject" ? "Reason for rejecting" : "Reason for deactivating"} className={styles.reason} onChange={(event) => setReason(event.target.value)} placeholder={asking === "reject" ? "Why is this being rejected?" : "Why is this being taken off sale?"} rows={2} value={reason} />
            <div className={styles.actions}><button className={styles.danger} onClick={() => void decide(product, asking)} type="button">{asking === "reject" ? "Confirm reject" : "Confirm deactivate"}</button><button className={styles.secondary} onClick={() => setRejecting(null)} type="button">Cancel</button></div>
          </div>}
        </li>;
      })}</ul>
      {data && data.pagination.totalPages > 1 && <div className={styles.pager}><button className={styles.secondary} disabled={data.pagination.page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} type="button">Previous</button><span>Page {data.pagination.page} of {data.pagination.totalPages} · {data.pagination.total} medicines</span><button className={styles.secondary} disabled={data.pagination.page >= data.pagination.totalPages} onClick={() => setPage((value) => value + 1)} type="button">Next</button></div>}
    </section>

    {editing && <section className={styles.screen} aria-label="Edit medicine">
      <div className={styles.top}><div><h2>Edit medicine</h2><p>Changes are saved to the shared catalogue and recorded in the audit log.</p></div></div>
      <form className={styles.formGrid} onSubmit={submit}>
        <label className={styles.field}><span>Category</span><select onChange={(event) => field("dosageFormId", event.target.value)} required value={form.dosageFormId}><option value="">Choose category</option>{data?.dosageForms.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className={styles.field}><span>Drug (generic) name</span><MedicineNameAutocomplete maxLength={180} onChange={(value) => field("genericName", value)} onSelect={applyCatalogSuggestion} placeholder="Generic name" required value={form.genericName} /></label>
        <label className={styles.field}><span>Brand name</span><MedicineNameAutocomplete maxLength={240} onChange={(value) => field("tradeName", value)} onSelect={applyCatalogSuggestion} placeholder="Brand or medicine name" required value={form.tradeName} /></label>
        {catalogNotice && <div className={`${styles.notice} ${styles.noticeInfo} ${styles.wide}`}><span>{catalogNotice}</span></div>}
        <label className={`${styles.field} ${styles.wide}`}><span>About this medicine</span><textarea maxLength={2000} onChange={(event) => field("productInformation", event.target.value)} rows={3} value={form.productInformation} /></label>
        <label className={styles.field}><span>Strength</span><input onChange={(event) => field("strengthValue", event.target.value)} placeholder="500" required value={form.strengthValue} /></label>
        <label className={styles.field}><span>Strength unit</span><input onChange={(event) => field("strengthUnit", event.target.value)} placeholder="mg" required value={form.strengthUnit} /></label>
        <label className={styles.field}><span>Pack type</span><input onChange={(event) => field("packType", event.target.value)} placeholder="strip, bottle, vial" required value={form.packType} /></label>
        <label className={styles.field}><span>Units in a pack</span><input inputMode="decimal" onChange={(event) => field("packSizeValue", event.target.value)} placeholder="10" required value={form.packSizeValue} /></label>
        <label className={styles.field}><span>Pack unit</span><input onChange={(event) => field("packSizeUnit", event.target.value)} placeholder="tablet, capsule, ml" required value={form.packSizeUnit} /></label>
        <label className={styles.field}><span>Sold as</span><input onChange={(event) => field("dispensingUom", event.target.value)} placeholder="tablet, bottle, vial" required value={form.dispensingUom} /></label>
        <label className={styles.field}><span>Find manufacturer</span><ManufacturerNameAutocomplete onChange={setManufacturerQuery} onSelect={(suggestion) => setManufacturerQuery(suggestion.name)} placeholder="Type manufacturer name" value={manufacturerQuery} /></label>
        <label className={styles.field}><span>Manufacturer</span><select onChange={(event) => field("manufacturerId", event.target.value)} required value={form.manufacturerId}><option value="">Choose manufacturer</option>{data?.manufacturers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className={styles.field}><span>Needs a prescription?</span><select onChange={(event) => field("prescriptionRequired", event.target.value)} value={form.prescriptionRequired}><option value="false">No</option><option value="true">Yes</option></select></label>
        <label className={styles.field}><span>GST</span><select onChange={(event) => field("gstPercent", event.target.value)} value={form.gstPercent}>{[0, 5, 12, 18, 28].map((value) => <option key={value} value={value}>{value}%</option>)}</select></label>
        <label className={styles.field}><span>HSN code</span><input inputMode="numeric" maxLength={8} onChange={(event) => field("hsnCode", event.target.value)} value={form.hsnCode} /></label>
        <label className={styles.field}><span>Drug schedule</span><select onChange={(event) => field("drugSchedule", event.target.value)} value={form.drugSchedule}>{["UNCLASSIFIED", "OTC", "G", "H", "H1", "X", "NDPS"].map((value) => <option key={value}>{value}</option>)}</select></label>
        <label className={styles.field}><span>Needs cold storage?</span><select onChange={(event) => field("coldChainRequired", event.target.value)} value={form.coldChainRequired}><option value="false">No</option><option value="true">Yes</option></select></label>
        <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} type="submit">Save medicine</button><button className={styles.secondary} onClick={() => { setForm(emptyForm); setCatalogNotice(""); }} type="button">Cancel</button></div>
      </form>
    </section>}

    <details className={styles.fold}>
      <summary>Alternate medicines and manufacturers</summary>
      <div className={styles.foldBody}>
        <ProductAlternates role="admin" />
        <ManufacturerMaster role="admin" />
      </div>
    </details>
  </div>;
}
