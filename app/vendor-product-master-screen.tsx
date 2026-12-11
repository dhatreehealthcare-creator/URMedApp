"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronLeft, ChevronRight, Eye, Layers, Link2, Pencil, Pill, Plus, RotateCcw, Search, X } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { MedicineNameAutocomplete } from "./catalog-autocomplete";
import { combineStrength, splitStrength } from "../lib/strength";
import { medicinePrefill, referenceDosageFormId, referenceWarning } from "../lib/medicine-prefill";
import type { CatalogMedicineSuggestion } from "../lib/medicine-catalog-search";

type Product = {
  id: number; genericName: string; tradeName: string; dosageFormId: number; dosageFormName: string; manufacturerId: number; manufacturerName: string;
  strengthValue: string; strengthUnit: string; packType: string; packSizeValue: string; packSizeUnit: string; dispensingUom: string;
  prescriptionRequired: number | boolean; gstPercent: number; hsnCode: string; drugSchedule: string; productInformation: string; coldChainRequired: number | boolean;
  governanceStatus: "pending" | "approved" | "rejected" | "inactive"; ownedSubmission: number | boolean;
};
type Stock = { mrpPaise: number; salePricePaise: number; purchasePricePaise: number; batchNumber: string; batches: number; available: number };
type Data = {
  products: Product[]; dosageForms: { id: number; name: string }[]; manufacturers: { id: number; name: string; linkedProducts: number }[];
  vendorStock: Record<string, Stock>; strengthUnits?: { unit: string; products: number }[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
};
type Candidate = { id: number; tradeName: string; genericName: string; dosageFormName: string; strengthValue: string; strengthUnit: string; manufacturerName: string; linkId: number | null; linkStatus: string | null; ownedProposal: number | boolean };
type Tab = "products" | "categories" | "units";

const inr = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 }).format(paise / 100);
const STATUS: Record<Product["governanceStatus"], { label: string; tone: string }> = {
  approved: { label: "Active", tone: "ok" }, pending: { label: "Pending approval", tone: "warn" }, rejected: { label: "Rejected", tone: "bad" }, inactive: { label: "Inactive", tone: "neutral" },
};
const GST = [0, 5, 12, 18, 28];
const sameName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const SCHEDULES = ["UNCLASSIFIED", "OTC", "G", "H", "H1", "X", "NDPS"];

function pagesOf(page: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [...new Set([1, total, page - 1, page, page + 1])].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | "…")[] = []; pages.forEach((n, i) => { if (i && n - pages[i - 1] > 1) out.push("…"); out.push(n); }); return out;
}
async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try { body = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { body = { error: text }; }
  if (!response.ok) throw new Error(typeof body.error === "string" && body.error ? body.error : `Request failed (${response.status})`);
  return body as T;
}
const canEdit = (p: Product) => Boolean(p.ownedSubmission) && (p.governanceStatus === "pending" || p.governanceStatus === "rejected");

const emptyForm = { genericName: "", tradeName: "", dosageFormId: "", manufacturerId: "", manufacturerName: "", strengthValue: "", strengthUnit: "mg", packType: "strip", packSizeValue: "10", packSizeUnit: "tablet", dispensingUom: "tablet", prescriptionRequired: "false", gstPercent: "12", hsnCode: "", drugSchedule: "UNCLASSIFIED", productInformation: "", coldChainRequired: "false" };
type Form = typeof emptyForm;
const toForm = (p: Product): Form => ({
  genericName: p.genericName ?? "", tradeName: p.tradeName ?? "", dosageFormId: String(p.dosageFormId ?? ""), manufacturerId: String(p.manufacturerId ?? ""), manufacturerName: p.manufacturerName ?? "",
  ...splitStrength(p.strengthValue ?? "", p.strengthUnit ?? "mg"), packType: p.packType ?? "strip", packSizeValue: p.packSizeValue ?? "", packSizeUnit: p.packSizeUnit ?? "tablet", dispensingUom: p.dispensingUom ?? "tablet",
  prescriptionRequired: String(Boolean(p.prescriptionRequired)), gstPercent: String(p.gstPercent ?? 0), hsnCode: p.hsnCode ?? "", drugSchedule: p.drugSchedule ?? "UNCLASSIFIED", productInformation: p.productInformation ?? "", coldChainRequired: String(Boolean(p.coldChainRequired)),
});

function ProductDrawer({ product, dosageForms, onClose, onSaved, onOpenStockEntry, onOpenManufacturers }: {
  product: Product | null; dosageForms: Data["dosageForms"]; onClose: () => void; onSaved: (message: string) => void; onOpenStockEntry: () => void; onOpenManufacturers: () => void;
}) {
  const [form, setForm] = useState<Form>(product ? toForm(product) : emptyForm);
  const [mfQuery, setMfQuery] = useState("");
  const [mfResults, setMfResults] = useState<Data["manufacturers"]>([]);
  const [mfSearching, setMfSearching] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const set = (key: keyof Form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const [referenceNote, setReferenceNote] = useState("");
  const [requested, setRequested] = useState("");
  const [requesting, setRequesting] = useState(false);
  const referenceMaker = useRef("");

  // Manufacturers are shared by all pharmacies, so a new one goes to an administrator first.
  const requestManufacturer = async () => {
    const proposedName = mfQuery.trim();
    setRequesting(true); setError("");
    try {
      await json(await authenticatedFetch("/api/vendor/manufacturers", { method: "POST", body: JSON.stringify({ requestType: "new", proposedName }) }));
      setRequested(`“${proposedName}” sent for administrator approval. You can save this product once it is approved.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The manufacturer request could not be sent."); }
    finally { setRequesting(false); }
  };

  // Filling from the medicine database only saves typing: the product is still
  // submitted for administrator approval, and the manufacturer must be a registered one.
  const applyReference = (suggestion: CatalogMedicineSuggestion) => {
    const category = referenceDosageFormId(suggestion, dosageForms);
    setForm((f) => ({ ...f, ...medicinePrefill(suggestion), ...(category ? { dosageFormId: category } : {}) }));
    setRequested("");
    if (!form.manufacturerId) { referenceMaker.current = suggestion.manufacturerName; setMfQuery(suggestion.manufacturerName); }
    setReferenceNote(referenceWarning(suggestion));
  };

  useEffect(() => {
    if (mfQuery.trim().length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setMfSearching(true);
      try {
        const found = (await json<Data>(await authenticatedFetch(`/api/vendor/products?manufacturerQ=${encodeURIComponent(mfQuery.trim())}&pageSize=5`, { cache: "no-store", signal: controller.signal }))).manufacturers;
        setMfResults(found.slice(0, 8));
        const wanted = sameName(referenceMaker.current);
        const match = wanted && sameName(mfQuery) === wanted ? found.find((m) => sameName(m.name) === wanted) : undefined;
        if (match) { referenceMaker.current = ""; setForm((f) => f.manufacturerId ? f : { ...f, manufacturerId: String(match.id), manufacturerName: match.name }); }
      }
      catch (reason) { if ((reason as Error).name !== "AbortError") setMfResults([]); }
      finally { if (!controller.signal.aborted) setMfSearching(false); }
    }, 300);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [mfQuery]);

  const submit = async () => {
    if (submitting.current) return;
    if (!form.dosageFormId) return setError("Choose a product category.");
    if (form.genericName.trim().length < 2) return setError("Enter the drug name.");
    if (form.tradeName.trim().length < 2) return setError("Enter the trade name.");
    if (!(Number(combineStrength(form.strengthValue, form.strengthUnit).strengthValue) > 0) || !form.strengthUnit.trim()) return setError("Enter the dosage strength and unit. For a combination, type 1000/2.");
    if (!form.manufacturerId) return setError("Choose a registered manufacturer.");
    if (!form.packType.trim() || !(Number(form.packSizeValue) > 0) || !form.packSizeUnit.trim() || !form.dispensingUom.trim()) return setError("Complete the pack details.");
    if (form.hsnCode && !/^(\d{4}|\d{6}|\d{8})$/.test(form.hsnCode)) return setError("HSN must contain 4, 6 or 8 digits.");
    submitting.current = true; setSaving(true); setError("");
    try {
      const { manufacturerName: _name, ...fields } = form;
      void _name;
      const result = await json<{ message?: string }>(await authenticatedFetch("/api/vendor/products", { method: product ? "PATCH" : "POST", body: JSON.stringify(product ? { id: product.id, ...fields } : fields) }));
      onSaved(product ? "Product submission updated. It stays pending until an administrator approves it." : result.message ?? "Product submitted for administrator approval.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The product could not be saved."); }
    finally { submitting.current = false; setSaving(false); }
  };

  return <div className="iv-backdrop" onClick={() => !saving && onClose()}>
    <aside aria-label={product ? "Edit Product" : "Add Product"} aria-modal="true" className="iv-drawer pm-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
      <div className="iv-drawer-head"><span><Layers size={22} /></span><h2>{product ? "Edit Product" : "Add Product"}</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
      <div className="iv-drawer-body">
        {error && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>}
        <label className="iv-field"><span>Product Category <em>*</em></span><select onChange={(e) => set("dosageFormId")(e.target.value)} value={form.dosageFormId}><option value="">Select category</option>{dosageForms.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label className="iv-field"><span>Drug Name <em>*</em></span><MedicineNameAutocomplete maxLength={180} onChange={set("genericName")} onSelect={applyReference} placeholder="Type 3 letters to search medicines" value={form.genericName} /></label>
        <label className="iv-field"><span>Trade Name <em>*</em></span><MedicineNameAutocomplete maxLength={240} onChange={set("tradeName")} onSelect={applyReference} placeholder="Type 3 letters to search brands" value={form.tradeName} /></label>
        {referenceNote && <div className="pm-note" role="status"><AlertTriangle size={16} /> {referenceNote}</div>}
        <label className="iv-field"><span>Product Information</span><textarea className="od-textarea" maxLength={2000} onChange={(e) => set("productInformation")(e.target.value)} rows={3} value={form.productInformation} /><small className="pm-count">{form.productInformation.length} / 2000</small></label>
        <div className="pm-note"><Link2 size={16} /> Alternate products can be proposed from the product&apos;s view after it is approved.</div>
        <div className="iv-two"><label className="iv-field"><span>Dosage Strength <em>*</em></span><input maxLength={30} onChange={(e) => set("strengthValue")(e.target.value)} placeholder="500 or 1000/2" value={form.strengthValue} /></label>
          <label className="iv-field"><span>Dosage Unit <em>*</em></span><input maxLength={40} onChange={(e) => set("strengthUnit")(e.target.value)} placeholder="mg" value={form.strengthUnit} /></label></div>
        <small className="muted">Combination medicine? Type each strength with a slash, for example 1000/2.</small>

        <div className="iv-field"><span>Manufacturer <em>*</em></span>
          {form.manufacturerId ? <div className="iv-picked"><strong>{form.manufacturerName || `Manufacturer #${form.manufacturerId}`}</strong><button onClick={() => { set("manufacturerId")(""); setMfQuery(""); setMfResults([]); }} type="button">Change</button></div>
            : <><div className="iv-search"><Search size={16} /><input aria-label="Search manufacturer" onChange={(e) => setMfQuery(e.target.value)} placeholder="Search registered manufacturers…" value={mfQuery} /></div>
              {mfSearching && <small className="muted">Searching…</small>}
              {mfQuery.trim().length >= 2 && mfResults.length > 0 && <ul className="iv-results">{mfResults.map((m) => <li key={m.id}><button onClick={() => { setForm((f) => ({ ...f, manufacturerId: String(m.id), manufacturerName: m.name })); }} type="button"><strong>{m.name}</strong></button></li>)}</ul>}
              {mfQuery.trim().length >= 2 && !mfSearching && !mfResults.length && <small className="muted">Not registered yet. <button className="iv-link" disabled={requesting} onClick={() => void requestManufacturer()} type="button">{requesting ? "Sending…" : `Send “${mfQuery.trim()}” for approval`}</button> · <button className="iv-link" onClick={onOpenManufacturers} type="button">Open Manufacturers</button></small>}
              {requested && <small className="muted" role="status">{requested}</small>}</>}
        </div>

        <div className="iv-two"><label className="iv-field"><span>Pack Type <em>*</em></span><input onChange={(e) => set("packType")(e.target.value)} placeholder="strip" value={form.packType} /></label>
          <label className="iv-field"><span>Pack Size <em>*</em></span><input inputMode="decimal" onChange={(e) => set("packSizeValue")(e.target.value)} value={form.packSizeValue} /></label></div>
        <div className="iv-two"><label className="iv-field"><span>Pack Size Unit <em>*</em></span><input onChange={(e) => set("packSizeUnit")(e.target.value)} value={form.packSizeUnit} /></label>
          <label className="iv-field"><span>Dispensing Unit <em>*</em></span><input onChange={(e) => set("dispensingUom")(e.target.value)} value={form.dispensingUom} /></label></div>

        <fieldset className="pm-radios"><legend>Prescription Mandatory? <em>*</em></legend>
          <label><input checked={form.prescriptionRequired === "true"} name="rx" onChange={() => set("prescriptionRequired")("true")} type="radio" /> Yes</label>
          <label><input checked={form.prescriptionRequired === "false"} name="rx" onChange={() => set("prescriptionRequired")("false")} type="radio" /> No</label></fieldset>
        <div className="iv-two"><label className="iv-field"><span>GST <em>*</em></span><select onChange={(e) => set("gstPercent")(e.target.value)} value={form.gstPercent}>{GST.map((g) => <option key={g} value={g}>{g}%</option>)}</select></label>
          <label className="iv-field"><span>HSN</span><input inputMode="numeric" maxLength={8} onChange={(e) => set("hsnCode")(e.target.value.replace(/\D/g, ""))} value={form.hsnCode} /></label></div>
        <div className="iv-two"><label className="iv-field"><span>Drug Schedule</span><select onChange={(e) => set("drugSchedule")(e.target.value)} value={form.drugSchedule}>{SCHEDULES.map((s) => <option key={s} value={s}>{s === "UNCLASSIFIED" ? "Unclassified" : s}</option>)}</select></label>
          <label className="iv-field"><span>Cold chain</span><select onChange={(e) => set("coldChainRequired")(e.target.value)} value={form.coldChainRequired}><option value="false">Not required</option><option value="true">Required</option></select></label></div>

        {form.drugSchedule === "UNCLASSIFIED" && <div className="pm-note" role="status"><AlertTriangle size={16} /> Choose the Drug Schedule. An unclassified medicine cannot be sold at the counter.</div>}

        <div className="pm-batch"><strong>Purchase Price, Sale Price and Batch No.</strong><span>These are recorded for each batch of stock, so they are entered in Stock Entry once the product is approved.</span><button className="iv-link" onClick={onOpenStockEntry} type="button">Open Stock Entry</button></div>
      </div>
      <div className="iv-drawer-foot"><button className="od-btn" disabled={saving} onClick={onClose} type="button">Cancel</button>
        <button className="od-btn primary" disabled={saving} onClick={() => void submit()} type="button">{saving ? "Saving…" : "Save Product"}</button></div>
    </aside>
  </div>;
}

function Alternates({ product }: { product: Product }) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<Candidate[] | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await json<{ candidates: Candidate[] }>(await authenticatedFetch(`/api/vendor/product-alternates?productId=${product.id}&q=${encodeURIComponent(query.trim())}&pageSize=20`, { cache: "no-store", signal: controller.signal }));
        setRows(result.candidates ?? []); setError("");
      } catch (reason) { if ((reason as Error).name !== "AbortError") { setRows([]); setError(reason instanceof Error ? reason.message : "Alternates could not be loaded."); } }
    }, 300);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [product.id, query, version]);

  const open = (c: Candidate) => !c.linkStatus || ["rejected", "inactive", "withdrawn"].includes(c.linkStatus);
  const propose = async () => {
    setBusy(true); setError(""); setMessage("");
    let sent = 0;
    try {
      for (const id of selected) { await json(await authenticatedFetch("/api/vendor/product-alternates", { method: "POST", body: JSON.stringify({ productId: product.id, alternateProductId: id }) })); sent += 1; }
      setMessage(`${sent} alternate${sent === 1 ? "" : "s"} sent for approval.`);
    } catch (reason) { setError(`${sent ? `${sent} sent. ` : ""}${reason instanceof Error ? reason.message : "Could not send the proposal."}`); }
    finally { setSelected([]); setBusy(false); setVersion((v) => v + 1); }
  };
  const withdraw = async (linkId: number) => {
    setBusy(true); setError(""); setMessage("");
    try { await json(await authenticatedFetch("/api/vendor/product-alternates", { method: "PATCH", body: JSON.stringify({ id: linkId, action: "withdraw", reason: "Withdrawn by vendor" }) })); setMessage("Proposal withdrawn."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not withdraw the proposal."); }
    finally { setBusy(false); setVersion((v) => v + 1); }
  };

  return <div className="pm-alternates">
    <h3 className="iv-sub">Select Alternate Products</h3>
    <p className="iv-hint">Alternates are catalogue information only. They never replace a medicine in a prescription or an order.</p>
    <div className="iv-search"><Search size={16} /><input aria-label="Search alternate products" onChange={(e) => setQuery(e.target.value)} placeholder="Search product…" value={query} /></div>
    {error && <div className="vd-state error" role="alert">{error}</div>}
    {message && <div className="vd-state" role="status">{message}</div>}
    {rows === null ? <div aria-busy="true" className="vd-skeleton" /> : rows.length ? <ul className="pm-alt-list">{rows.map((c) => <li key={c.id}>
      <label><input checked={selected.includes(c.id) || !open(c)} disabled={!open(c) || busy} onChange={(e) => setSelected((s) => e.target.checked ? [...s, c.id] : s.filter((id) => id !== c.id))} type="checkbox" />
        <span><strong>{c.tradeName}</strong><small>{c.genericName} {c.strengthValue}{c.strengthUnit} · {c.dosageFormName} · {c.manufacturerName}</small></span></label>
      {c.linkStatus && !open(c) && <span className={`vo-pill small ${c.linkStatus === "approved" ? "ok" : "warn"}`}>{c.linkStatus === "approved" ? "Approved" : "Pending"}</span>}
      {c.linkStatus === "pending" && Boolean(c.ownedProposal) && c.linkId && <button aria-label={`Withdraw ${c.tradeName}`} className="pm-x" disabled={busy} onClick={() => void withdraw(c.linkId as number)} type="button"><X size={16} /></button>}
    </li>)}</ul> : !error && <p className="muted">No compatible alternate products found.</p>}
    {selected.length > 0 && <button className="od-btn primary" disabled={busy} onClick={() => void propose()} type="button">{busy ? "Sending…" : `Done – propose ${selected.length}`}</button>}
  </div>;
}

function ViewDrawer({ product, stock, onClose, onEdit, onWithdrawn }: { product: Product; stock?: Stock; onClose: () => void; onEdit: () => void; onWithdrawn: () => void }) {
  const st = STATUS[product.governanceStatus];
  const [confirming, setConfirming] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [error, setError] = useState("");
  const withdraw = async () => {
    setWithdrawing(true); setError("");
    try {
      await json(await authenticatedFetch("/api/vendor/products", { method: "PATCH", body: JSON.stringify({ id: product.id, action: "withdraw", reason: "Withdrawn by vendor" }) }));
      onWithdrawn();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The submission could not be withdrawn."); setWithdrawing(false); setConfirming(false); }
  };
  const rows: [string, string][] = [
    ["Product Category", product.dosageFormName || "—"], ["Drug Name", product.genericName], ["Trade Name", product.tradeName || "—"],
    ["Product Information", product.productInformation || "—"], ["Dosage Unit", `${product.strengthValue ?? ""} ${product.strengthUnit ?? ""}`.trim() || "—"],
    ["Pack", product.packSizeValue && product.packType ? `${product.packSizeValue} ${product.packSizeUnit ?? ""} per ${product.packType}` : "—"], ["Manufacturer", product.manufacturerName || "—"],
    ["Prescription Mandatory", product.prescriptionRequired ? "Yes" : "No"], ["GST", `${product.gstPercent}%`], ["HSN", product.hsnCode || "—"], ["Drug Schedule", product.drugSchedule || "—"],
    ["Purchase Price (latest batch)", stock ? inr(stock.purchasePricePaise) : "—"], ["Sale Price (latest batch)", stock ? inr(stock.salePricePaise) : "—"], ["MRP (latest batch)", stock?.mrpPaise ? inr(stock.mrpPaise) : "—"],
    ["Batch No. (latest)", stock?.batchNumber ?? "—"], ["Your stock", stock ? `${stock.available} available in ${stock.batches} batch${stock.batches === 1 ? "" : "es"}` : "No stock"],
  ];
  return <div className="iv-backdrop" onClick={onClose}><aside aria-label="View Product" aria-modal="true" className="iv-drawer pm-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
    <div className="iv-drawer-head"><span><Eye size={22} /></span><h2>View Product</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
    <div className="iv-drawer-body">
      <h3 className="iv-title">{product.tradeName || product.genericName} <span className={`vo-pill ${st.tone}`}>{st.label}</span></h3>
      {error && <div className="vd-state error" role="alert">{error}</div>}
      <dl className="iv-detail">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {canEdit(product) && product.governanceStatus === "pending" && (confirming
        ? <div className="pm-batch"><strong>Withdraw this submission?</strong><span>It will no longer be reviewed by the administrator.</span><span className="od-actions"><button className="od-btn" disabled={withdrawing} onClick={() => setConfirming(false)} type="button">Keep it</button><button className="od-btn danger" disabled={withdrawing} onClick={() => void withdraw()} type="button">{withdrawing ? "Withdrawing…" : "Withdraw"}</button></span></div>
        : <button className="od-btn danger" onClick={() => setConfirming(true)} type="button">Withdraw submission</button>)}
      {product.governanceStatus === "approved" ? <Alternates product={product} /> : <p className="muted">Alternate products can be proposed after this product is approved.</p>}
    </div>
    {canEdit(product) && <div className="iv-drawer-foot"><button className="od-btn" onClick={onClose} type="button">Close</button><button className="od-btn primary" onClick={onEdit} type="button"><Pencil size={16} /> Edit Product</button></div>}
  </aside></div>;
}

export function VendorProductMasterScreen({ onOpenStockEntry, onOpenManufacturers, initialSearch = "" }: { onOpenStockEntry: () => void; onOpenManufacturers: () => void; initialSearch?: string }) {
  const [tab, setTab] = useState<Tab>("products");
  const [qInput, setQInput] = useState(initialSearch); const [q, setQ] = useState(initialSearch);
  const [category, setCategory] = useState(""); const [manufacturer, setManufacturer] = useState(""); const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [units, setUnits] = useState<Data["strengthUnits"]>(undefined);
  const [manufacturerOptions, setManufacturerOptions] = useState<Data["manufacturers"]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const [viewing, setViewing] = useState<Product | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unitsLoaded = useRef(false);

  const load = useCallback(async (signal: AbortSignal) => {
    const p = new URLSearchParams({ page: String(page), pageSize: "20", status });
    if (q) p.set("q", q); if (category) p.set("dosageFormId", category); if (manufacturer) p.set("manufacturerId", manufacturer);
    if (!unitsLoaded.current) p.set("units", "1");
    return json<Data>(await authenticatedFetch(`/api/vendor/products?${p}`, { cache: "no-store", signal }));
  }, [page, status, q, category, manufacturer]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void load(controller.signal).then((body) => {
      setData(body);
      if (body.strengthUnits) { setUnits(body.strengthUnits); unitsLoaded.current = true; }
      setManufacturerOptions((current) => (current.length ? current : body.manufacturers));
    }).catch((reason: Error) => { if (reason.name !== "AbortError") setError(reason.message || "Could not load products."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [load, version]);

  const change = (apply: () => void) => { apply(); setPage(1); };
  const onSearch = (value: string) => { setQInput(value); if (debounce.current) clearTimeout(debounce.current); debounce.current = setTimeout(() => { setQ(value.trim()); setPage(1); }, 350); };
  const reset = () => { setQInput(""); setQ(""); setCategory(""); setManufacturer(""); setStatus("all"); setPage(1); };
  const dirty = q || category || manufacturer || status !== "all";
  const products = data?.products ?? [];
  const pg = data?.pagination;
  const stockOf = (id: number) => data?.vendorStock?.[String(id)];
  const price = (id: number) => { const s = stockOf(id); return s?.mrpPaise ? inr(s.mrpPaise) : "—"; };

  return <div className="vo-wrap">
    <div className="vo-head"><div><h1>Product Master</h1><p>Manage your medicine catalogue and product information.</p></div>
      <div className="vo-head-actions"><button className="od-btn primary iv-add" disabled={!data} onClick={() => setEditing("new")} type="button"><Plus size={18} /> Add Product</button></div></div>
    {notice && <div className="vd-state od-flash" role="status">{notice}</div>}

    <section className="vo-card">
      <div className="vo-tabs" role="tablist">{([["products", `Products${pg && !dirty ? ` (${pg.total.toLocaleString("en-IN")})` : ""}`], ["categories", `Categories${data ? ` (${data.dosageForms.length})` : ""}`], ["units", `Dosage Units${units ? ` (${units.length})` : ""}`]] as [Tab, string][]).map(([key, label]) =>
        <button aria-selected={tab === key} className={tab === key ? "active" : ""} key={key} onClick={() => setTab(key)} role="tab" type="button">{label}</button>)}</div>

      {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error} <button onClick={() => setVersion((v) => v + 1)} type="button">Retry</button></div>
        : tab === "categories" ? <>
          <p className="iv-hint pm-pad">Categories are managed by the Medby administrator. Select one to see its products.</p>
          <ul className="pm-master">{data?.dosageForms.map((d) => <li key={d.id}><button onClick={() => { change(() => setCategory(String(d.id))); setTab("products"); }} type="button"><Pill size={18} /><span>{d.name}</span><ChevronRight size={16} /></button></li>)}</ul></>
          : tab === "units" ? <>
            <p className="iv-hint pm-pad">Dosage strength units used by approved products. There is no separate unit master to edit.</p>
            {units?.length ? <ul className="pm-master">{units.map((u) => <li key={u.unit}><div><Pill size={18} /><span>{u.unit}</span><small>{u.products.toLocaleString("en-IN")} product{u.products === 1 ? "" : "s"}</small></div></li>)}</ul> : <div className="vd-state">No dosage units recorded yet.</div>}</>
            : <>
              <div className="pm-filters">
                <label className="vo-search"><Search size={18} /><input aria-label="Search products" onChange={(e) => onSearch(e.target.value)} placeholder="Search by Drug Name, Trade Name, Manufacturer..." type="search" value={qInput} /></label>
                <label className="vo-select"><select aria-label="Category" onChange={(e) => change(() => setCategory(e.target.value))} value={category}><option value="">Category</option>{data?.dosageForms.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select><ChevronDown size={16} /></label>
                <label className="vo-select"><select aria-label="Manufacturer" onChange={(e) => change(() => setManufacturer(e.target.value))} value={manufacturer}><option value="">Manufacturer</option>{manufacturerOptions.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select><ChevronDown size={16} /></label>
                <label className="vo-select"><select aria-label="Status" onChange={(e) => change(() => setStatus(e.target.value))} value={status}><option value="all">Status</option><option value="approved">Active</option><option value="pending">Pending approval</option><option value="rejected">Rejected</option><option value="inactive">Inactive</option></select><ChevronDown size={16} /></label>
                <button className="vo-btn ghost" disabled={!dirty} onClick={reset} type="button"><RotateCcw size={16} /> Reset</button>
              </div>
              {loading && !data ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
                : !products.length ? <div className="vd-state vo-empty"><Pill size={22} /><div><strong>No products found.</strong><br />{dirty ? "Try changing your search or filters." : "Use Add Product to submit your first medicine."}</div></div>
                  : <>
                    <div aria-busy={loading} className={`vo-table-wrap ${loading ? "loading" : ""}`}><table className="vo-table pm-table">
                      <thead><tr><th>#</th><th>Drug Name</th><th>Trade Name</th><th>Category</th><th>Manufacturer</th><th className="num">MRP (₹)</th><th>Status</th><th>Actions</th></tr></thead>
                      <tbody>{products.map((p, i) => { const st = STATUS[p.governanceStatus]; return <tr key={p.id}>
                        <td>{((pg?.page ?? 1) - 1) * (pg?.pageSize ?? 20) + i + 1}</td><td><strong>{p.genericName}</strong></td><td>{p.tradeName || "—"}</td><td>{p.dosageFormName || "—"}</td><td>{p.manufacturerName || "—"}</td>
                        <td className="num">{price(p.id)}</td><td><span className={`vo-pill ${st.tone}`}>{st.label}</span></td>
                        <td><span className="pm-actions"><button aria-label={`View ${p.tradeName || p.genericName}`} onClick={() => setViewing(p)} type="button"><Eye size={18} /></button>{canEdit(p) && <button aria-label={`Edit ${p.tradeName || p.genericName}`} onClick={() => setEditing(p)} type="button"><Pencil size={18} /></button>}</span></td></tr>; })}</tbody></table></div>
                    <ul className="vo-cards">{products.map((p) => { const st = STATUS[p.governanceStatus]; return <li key={p.id}><div className="pm-card">
                      <span className="vo-card-icon"><Pill size={22} /></span>
                      <span className="vo-card-body"><span className="vo-card-top"><strong>{p.genericName}</strong><span className={`vo-pill small ${st.tone}`}>{st.label}</span></span>
                        <small>Trade: {p.tradeName || "—"}</small><small>{p.dosageFormName || "—"} · {p.manufacturerName || "—"}</small>
                        <span className="vo-card-top"><b>MRP: {price(p.id)}</b><span className="pm-actions"><button aria-label={`View ${p.tradeName || p.genericName}`} onClick={() => setViewing(p)} type="button"><Eye size={18} /></button>{canEdit(p) && <button aria-label={`Edit ${p.tradeName || p.genericName}`} onClick={() => setEditing(p)} type="button"><Pencil size={18} /></button>}</span></span></span></div></li>; })}</ul>
                    {pg && <div className="vo-pager"><span>Showing {(pg.page - 1) * pg.pageSize + 1}–{Math.min(pg.total, pg.page * pg.pageSize)} of {pg.total.toLocaleString("en-IN")} products</span>
                      {pg.totalPages > 1 && <nav aria-label="Pagination"><button aria-label="Previous page" disabled={pg.page <= 1} onClick={() => setPage(pg.page - 1)} type="button"><ChevronLeft size={18} /></button>
                        {pagesOf(pg.page, pg.totalPages).map((n, i) => n === "…" ? <span className="gap" key={`g${i}`}>…</span> : <button aria-current={n === pg.page ? "page" : undefined} className={n === pg.page ? "active" : ""} key={n} onClick={() => setPage(n)} type="button">{n}</button>)}
                        <button aria-label="Next page" disabled={pg.page >= pg.totalPages} onClick={() => setPage(pg.page + 1)} type="button"><ChevronRight size={18} /></button></nav>}</div>}
                  </>}
            </>}
    </section>

    {editing && data && <ProductDrawer dosageForms={data.dosageForms} onClose={() => setEditing(null)} onOpenManufacturers={onOpenManufacturers} onOpenStockEntry={onOpenStockEntry}
      onSaved={(message) => { setEditing(null); setNotice(message); setVersion((v) => v + 1); }} product={editing === "new" ? null : editing} />}
    {viewing && <ViewDrawer onClose={() => setViewing(null)} onEdit={() => { setEditing(viewing); setViewing(null); }} onWithdrawn={() => { setViewing(null); setNotice("Submission withdrawn."); setVersion((v) => v + 1); }} product={viewing} stock={stockOf(viewing.id)} />}
  </div>;
}
