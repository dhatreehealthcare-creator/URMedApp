"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  CloudUpload,
  Eye,
  FileImage,
  FileText,
  Home as HomeIcon,
  Info,
  LayoutGrid,
  Search,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import { SiteHeader } from "./site-header";
import { ProgressSteps } from "./progress-steps";
import { accessToken, authenticatedFetch, getAuthClient } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES } from "../lib/storefront-navigation";
import { loadStoredCustomerCart, loadStoredCustomerPincode } from "../lib/customer-cart";
import { parseStoredTime } from "../lib/india-time";
import { MedicineSearchInput } from "./medicine-search-input";

// Real limits (enforced again on the server in /api/documents): 8 MB, JPG/JPEG/PNG/PDF.
const MAX_BYTES = 8 * 1024 * 1024;
const ACCEPT = ".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf";

type Rx = {
  id: number; prescriptionNumber: string; vendorId: number; businessName: string; documentId: number; documentName: string;
  patientName: string; patientAddress: string; prescriberName: string; prescriberAddress: string; prescribedOn: string; serialNumber: string;
  status: string; statusLabel?: string; createdAt: string; orderNumbers: string | null;
  canReplaceBeforeReview?: boolean; canWithdrawBeforeReview?: boolean;
};
type Pending = { file: File; previewUrl: string; state: "ready" | "uploading" | "uploaded" | "failed"; progress: number; error: string; documentId: number };
type Details = { patientName: string; patientAddress: string; prescriberName: string; prescriberAddress: string; prescribedOn: string; serialNumber: string };
type FieldErrors = Partial<Record<keyof Details | "vendor" | "file", string>>;
const EMPTY: Details = { patientName: "", patientAddress: "", prescriberName: "", prescriberAddress: "", prescribedOn: "", serialNumber: "" };

const sizeLabel = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const isPdf = (name: string, type = "") => type === "application/pdf" || /\.pdf$/i.test(name);
const statusLabel = (r: Pick<Rx, "status" | "statusLabel">) =>
  r.statusLabel || ({ uploaded: "Pending review", under_review: "Under review", clarification_required: "Clearer copy required", approved: "Approved", rejected: "Rejected" } as Record<string, string>)[r.status] || r.status.replaceAll("_", " ");
const statusTone = (s: string) => (s === "approved" ? "ok" : s === "rejected" || s === "clarification_required" ? "bad" : "wait");

function validate(file: File): string {
  const okExt = /\.(jpe?g|png|pdf)$/i.test(file.name);
  const okType = !file.type || ["image/jpeg", "image/png", "application/pdf"].includes(file.type);
  if (!okExt || !okType) return "Unsupported file. Use a JPG, PNG or PDF.";
  if (file.size <= 0) return "This file is empty.";
  if (file.size > MAX_BYTES) return `This file is ${sizeLabel(file.size)}. The maximum is 8 MB.`;
  return "";
}

function uploadWithProgress(file: File, onProgress: (pct: number) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    void accessToken().then((token) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/documents");
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
      xhr.onerror = () => reject(new Error("The upload was interrupted. Check your connection and retry."));
      xhr.onabort = () => reject(new Error("The upload was cancelled."));
      xhr.onload = () => {
        let body: { document?: { id: number }; error?: string } = {};
        try { body = JSON.parse(xhr.responseText); } catch { /* non-JSON error body */ }
        if (xhr.status >= 200 && xhr.status < 300 && body.document?.id) resolve(body.document.id);
        else reject(new Error(body.error || "The server could not accept this file."));
      };
      const form = new FormData();
      form.set("file", file);
      form.set("purpose", "prescription");
      xhr.send(form);
    });
  });
}

export function PrescriptionUploadClient({ initialVendorId = 0 }: { initialVendorId?: number }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const [cartCount, setCartCount] = useState(0);
  const [pincode, setPincode] = useState("");
  const [headerQuery, setHeaderQuery] = useState("");
  const [vendors, setVendors] = useState<Array<{ vendorId: number; businessName: string }>>([]);
  const [vendorId, setVendorId] = useState(initialVendorId);
  const [records, setRecords] = useState<Rx[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [details, setDetails] = useState<Details>(EMPTY);
  const [replacement, setReplacement] = useState<Rx | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitted, setSubmitted] = useState<{ id: number; number: string; vendor: string } | null>(null);
  const [preview, setPreview] = useState<{ url: string; name: string; pdf: boolean } | null>(null);
  const [confirm, setConfirm] = useState<Rx | "pending" | null>(null);
  const [guidesOpen, setGuidesOpen] = useState(false);
  const [rxCartNames, setRxCartNames] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);

  // Session + cart + PIN
  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    const cart = loadStoredCustomerCart();
    /* eslint-disable react-hooks/set-state-in-effect */
    setCartCount(cart.reduce((s, l) => s + l.quantity, 0));
    setRxCartNames(cart.filter((l) => l.prescriptionRequired).map((l) => l.productName));
    setPincode(loadStoredCustomerPincode());
    /* eslint-enable react-hooks/set-state-in-effect */
    void getAuthClient().then(async (client) => {
      if (!client || !active) { setReady(true); return; }
      const apply = (s: { user: { email?: string | null; user_metadata?: Record<string, unknown> } } | null) => {
        if (!active) return;
        setSignedIn(Boolean(s));
        if (!s) { setAccountLabel(null); return; }
        const m = s.user.user_metadata ?? {};
        setAccountLabel((m.name as string) || (m.owner_name as string) || s.user.email?.split("@")[0] || "Account");
      };
      const { data: { session } } = await client.auth.getSession();
      apply(session);
      const { data: sub } = client.auth.onAuthStateChange((_e, s) => apply(s));
      unsub = () => sub.subscription.unsubscribe();
      if (active) setReady(true);
    });
    return () => { active = false; unsub?.(); };
  }, []);

  const loadRecords = useCallback(async () => {
    setLoadingRecords(true);
    try {
      const res = await authenticatedFetch("/api/prescriptions", { cache: "no-store" });
      const body = (await res.json()) as { prescriptions?: Rx[]; error?: string };
      if (!res.ok) throw new Error(body.error || "Your prescriptions could not be loaded");
      setRecords(body.prescriptions ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your prescriptions could not be loaded");
    } finally {
      setLoadingRecords(false);
    }
  }, []);

  // "Replace with clearer copy" on the status page arrives as ?replace=<id>.
  const replaceHandled = useRef(false);
  const replacingVendor = useRef(0);
  useEffect(() => {
    if (replaceHandled.current || !records.length) return;
    replaceHandled.current = true;
    const id = Number(new URLSearchParams(window.location.search).get("replace"));
    const target = records.find((record) => record.id === id && record.canReplaceBeforeReview);
    if (!target) return;
    replacingVendor.current = target.vendorId;
    /* eslint-disable react-hooks/set-state-in-effect */
    setReplacement(target); setVendorId(target.vendorId);
    setDetails({ patientName: target.patientName, patientAddress: target.patientAddress, prescriberName: target.prescriberName, prescriberAddress: target.prescriberAddress, prescribedOn: target.prescribedOn?.slice(0, 10) ?? "", serialNumber: target.serialNumber ?? "" });
    setNotice(`Choose the new copy to replace ${target.prescriptionNumber}.`);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [records]);

  // Pharmacy options: cart prescription lines first (that is the cart context), else live pharmacies.
  useEffect(() => {
    if (!ready || !signedIn) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadRecords();
    void (async () => {
      const fromCart = new Map<number, string>();
      for (const l of loadStoredCustomerCart().filter((x) => x.prescriptionRequired)) fromCart.set(l.vendorId, l.businessName);
      let list = [...fromCart.entries()].map(([id, businessName]) => ({ vendorId: id, businessName }));
      if (!list.length) {
        try {
          const res = await fetch("/api/inventory", { cache: "no-store" });
          if (res.ok) {
            const body = (await res.json()) as { inventory?: Array<{ vendorId: number; businessName: string }> };
            const seen = new Map<number, string>();
            for (const r of body.inventory ?? []) if (r.vendorId && r.businessName && !seen.has(r.vendorId)) seen.set(r.vendorId, r.businessName);
            list = [...seen.entries()].map(([id, businessName]) => ({ vendorId: id, businessName }));
          }
        } catch { /* leave empty; the pharmacy picker explains what to do */ }
      }
      setVendors(list);
      setVendorId((current) => {
        if (current && (current === replacingVendor.current || list.some((v) => v.vendorId === current))) return current;
        if (list.length === 1) return list[0].vendorId;
        return initialVendorId && list.some((v) => v.vendorId === initialVendorId) ? initialVendorId : 0;
      });
    })();
  }, [ready, signedIn, loadRecords, initialVendorId]);

  useEffect(() => () => { if (pending?.previewUrl) URL.revokeObjectURL(pending.previewUrl); }, [pending?.previewUrl]);
  useEffect(() => () => { if (preview?.url && preview.url.startsWith("blob:")) URL.revokeObjectURL(preview.url); }, [preview?.url]);

  const chooseFiles = (list: FileList | File[] | null) => {
    setError(""); setNotice("");
    const files = list ? Array.from(list) : [];
    if (!files.length || pending?.state === "uploading") return;
    const [file] = files;
    const problem = validate(file);
    if (problem) { setFieldErrors((f) => ({ ...f, file: problem })); return; }
    setFieldErrors((f) => ({ ...f, file: undefined }));
    if (files.length > 1) setNotice("One document is submitted per prescription, so only the first file was kept. Combine multi-page prescriptions into a single PDF.");
    setPending({ file, previewUrl: URL.createObjectURL(file), state: "ready", progress: 0, error: "", documentId: 0 });
  };

  const openStored = async (documentId: number, name: string) => {
    setError("");
    try {
      const res = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!res.ok) throw new Error("This document could not be opened.");
      const blob = await res.blob();
      setPreview({ url: URL.createObjectURL(blob), name, pdf: isPdf(name, blob.type) });
    } catch (e) { setError(e instanceof Error ? e.message : "This document could not be opened."); }
  };

  const withdraw = async (r: Rx) => {
    setConfirm(null); setBusy(true); setError("");
    try {
      const res = await authenticatedFetch(`/api/prescriptions?id=${r.id}`, { method: "DELETE" });
      const body = (await res.json()) as { prescriptions?: Rx[]; error?: string };
      if (!res.ok) throw new Error(body.error || "This prescription can no longer be removed.");
      setRecords(body.prescriptions ?? []);
      setNotice(`${r.documentName || r.prescriptionNumber} was removed.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not remove this prescription."); }
    finally { setBusy(false); }
  };

  const startReplace = (r: Rx) => {
    setReplacement(r); setVendorId(r.vendorId);
    setDetails({ patientName: r.patientName, patientAddress: r.patientAddress, prescriberName: r.prescriberName, prescriberAddress: r.prescriberAddress, prescribedOn: r.prescribedOn?.slice(0, 10) ?? "", serialNumber: r.serialNumber ?? "" });
    setNotice(`Choose the new copy to replace ${r.prescriptionNumber}.`);
    fileRef.current?.click();
  };

  const eligible = records.filter((r) => r.vendorId === vendorId && !r.orderNumbers && ["uploaded", "approved"].includes(r.status));
  const listed = records.filter((r) => !vendorId || r.vendorId === vendorId);

  const submit = async () => {
    if (busy) return;
    setError(""); setNotice("");
    const errs: FieldErrors = {};
    if (!vendorId) errs.vendor = "Choose the pharmacy that will review this prescription.";
    if (!pending) {
      if (eligible.length && vendorId) { router.push("/checkout"); return; }
      errs.file = "Add a prescription file (JPG, PNG or PDF) to continue.";
    } else {
      if (!details.patientName.trim()) errs.patientName = "Patient name is required.";
      if (!details.patientAddress.trim()) errs.patientAddress = "Patient address is required.";
      if (!details.prescriberName.trim()) errs.prescriberName = "Doctor name is required.";
      if (!details.prescribedOn) errs.prescribedOn = "Prescription date is required.";
      else if (details.prescribedOn > new Date().toISOString().slice(0, 10)) errs.prescribedOn = "The prescription date cannot be in the future.";
    }
    setFieldErrors(errs);
    if (Object.values(errs).some(Boolean)) { setError("Please fix the highlighted items to continue."); return; }
    if (!pending) return;
    setBusy(true);
    try {
      let documentId = pending.documentId;
      if (!documentId) {
        setPending((p) => (p ? { ...p, state: "uploading", progress: 0, error: "" } : p));
        try {
          documentId = await uploadWithProgress(pending.file, (pct) => setPending((p) => (p ? { ...p, progress: pct } : p)));
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Upload failed.";
          setPending((p) => (p ? { ...p, state: "failed", error: msg } : p));
          throw e;
        }
        setPending((p) => (p ? { ...p, state: "uploaded", progress: 100, documentId } : p));
      }
      const res = await authenticatedFetch("/api/prescriptions", {
        method: "POST",
        body: JSON.stringify({ ...details, vendorId, documentId, replacePrescriptionId: replacement?.id || undefined }),
      });
      const body = (await res.json()) as { prescription?: { id: number; prescriptionNumber: string }; prescriptions?: Rx[]; error?: string };
      if (!res.ok || !body.prescription) throw new Error(body.error || "The prescription could not be submitted.");
      setRecords(body.prescriptions ?? []);
      setSubmitted({ id: body.prescription.id, number: body.prescription.prescriptionNumber, vendor: vendors.find((v) => v.vendorId === vendorId)?.businessName ?? "your pharmacy" });
      setPending(null); setReplacement(null); setDetails(EMPTY);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The prescription could not be submitted.");
    } finally { setBusy(false); }
  };

  const goSearch = (q: string) => router.push(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");
  const setField = (k: keyof Details) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDetails((d) => ({ ...d, [k]: e.target.value }));
  const listCount = listed.length + (pending ? 1 : 0);
  const showBody = !ready || signedIn;

  return (
    <main className="site-shell mb-home md-page pu-page">
      <SiteHeader
        accountLabel={accountLabel}
        cartCount={cartCount}
        deliveryLabel={pincode ? `PIN ${pincode}` : undefined}
        onDeliveryClick={() => router.push("/cart")}
        onSearchQueryChange={setHeaderQuery}
        onSearchSubmit={() => goSearch(headerQuery)}
        onSelectCategory={(label) => goSearch(STOREFRONT_CATEGORY_QUERIES[label] ?? label)}
        onSignOut={() => { void getAuthClient().then((c) => c?.auth.signOut()); }}
        searchQuery={headerQuery}
      />
      <div className="content-section md-wrap">
        <form className="sr-mobile-search" onSubmit={(e) => { e.preventDefault(); goSearch(headerQuery); }} role="search">
          <Search size={18} />
          <MedicineSearchInput aria-label="Search medicines" onChange={(e) => setHeaderQuery(e.target.value)} placeholder="Search medicines, brands..." value={headerQuery} />
          <button aria-label="Search" type="submit"><Search size={18} /></button>
        </form>
        <nav className="sr-crumbs md-crumbs" aria-label="Breadcrumb">
          <Link className="sr-crumb-home" href="/"><HomeIcon size={16} /> Home</Link>
          <ChevronRight size={14} /><Link href="/cart">Cart</Link>
          <ChevronRight size={14} /><span aria-current="page">Prescription Upload</span>
        </nav>

        <header className="pu-head">
          <div className="pu-title">
            <span className="pu-rx" aria-hidden="true">Rx</span>
            <div><h1>Upload Prescription</h1><p>Upload a valid doctor&apos;s prescription to order prescription medicines.</p></div>
          </div>
          <ProgressSteps current={submitted ? 2 : 1} label="Prescription progress" steps={["Upload", "Review", "Continue"]} />
        </header>

        {ready && !signedIn && (
          <div className="sr-state pu-gate">
            <strong>Sign in to upload a prescription</strong>
            <p>Prescriptions are linked to your account so only you and your chosen pharmacy can see them.</p>
            <Link className="ct-btn primary" href="/customer">Sign in or register</Link>
          </div>
        )}

        {submitted && (
          <div className="pu-success" role="status">
            <CheckCircle2 size={30} />
            <div>
              <strong>Prescription submitted: {submitted.number}</strong>
              <p>{submitted.vendor} will verify it. It is <b>not approved yet</b>; a pharmacist reviews every prescription and may contact you if something needs clarification.</p>
            </div>
            <div className="pu-success-actions">
              <Link className="ct-btn primary" href={`/prescription-status/${submitted.id}`}>View prescription status</Link>
              <Link className="ct-btn" href="/cart">Back to Cart</Link>
            </div>
          </div>
        )}

        {error && <div className="recovery-error pu-alert" role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}
        {notice && !error && <div className="ct-notice info" role="status"><Info size={16} /> {notice}<button aria-label="Dismiss" onClick={() => setNotice("")} type="button"><X size={14} /></button></div>}

        {showBody && (
          <div className="pu-card">
            <div className="pu-left">
              {(vendors.length !== 1) && (
                <label className="pu-field">
                  <span>Pharmacy that will review this prescription *</span>
                  <select aria-invalid={Boolean(fieldErrors.vendor)} disabled={Boolean(replacement)} onChange={(e) => setVendorId(Number(e.target.value))} value={vendorId}>
                    <option value={0}>Choose a pharmacy…</option>
                    {vendors.map((v) => <option key={v.vendorId} value={v.vendorId}>{v.businessName}</option>)}
                  </select>
                  {fieldErrors.vendor && <em className="pu-err">{fieldErrors.vendor}</em>}
                </label>
              )}
              {vendors.length === 1 && <p className="pu-context">Reviewing pharmacy: <b>{vendors[0].businessName}</b></p>}
              {rxCartNames.length > 0 && <p className="pu-context"><ShoppingCart size={14} /> Needed for: {rxCartNames.join(", ")}</p>}

              <div
                className={`pu-drop ${dragging ? "drag" : ""} ${fieldErrors.file ? "bad" : ""}`}
                onDragEnter={(e) => { e.preventDefault(); setDragging(true); }}
                onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => { e.preventDefault(); setDragging(false); chooseFiles(e.dataTransfer.files); }}
              >
                <CloudUpload size={54} strokeWidth={1.4} />
                <h2 className="pu-drop-d">Drag &amp; drop your prescription here</h2>
                <h2 className="pu-drop-m">Tap to upload prescription</h2>
                <span className="pu-or">or</span>
                <button className="pu-browse" onClick={() => fileRef.current?.click()} type="button"><Upload size={17} /> Browse Files</button>
                <button className="pu-camera" onClick={() => cameraRef.current?.click()} type="button"><Camera size={16} /> Take a photo</button>
                <p className="pu-formats">Supported formats: JPG, PNG, PDF <i>|</i> Max size: 8 MB per file <i>|</i> One document per prescription</p>
                <input accept={ACCEPT} hidden onChange={(e) => { chooseFiles(e.target.files); e.target.value = ""; }} ref={fileRef} type="file" />
                <input accept="image/*" capture="environment" hidden onChange={(e) => { chooseFiles(e.target.files); e.target.value = ""; }} ref={cameraRef} type="file" />
              </div>
              {fieldErrors.file && <em className="pu-err" role="alert">{fieldErrors.file}</em>}

              <h3 className="pu-list-h">Uploaded Files ({listCount})</h3>
              {loadingRecords && !records.length && <p className="pu-muted">Loading your prescriptions…</p>}
              {listCount === 0 && !loadingRecords && <p className="pu-muted">No prescription files yet.</p>}
              <ul className="pu-files">
                {pending && (
                  <li className="pu-file">
                    <span className={`pu-ficon ${isPdf(pending.file.name, pending.file.type) ? "pdf" : "img"}`}>{isPdf(pending.file.name, pending.file.type) ? <FileText size={22} /> : <FileImage size={22} />}</span>
                    <div className="pu-fmeta">
                      <strong>{pending.file.name}</strong>
                      <small>{sizeLabel(pending.file.size)} • {pending.state === "ready" ? "Ready to upload" : pending.state === "uploading" ? `Uploading ${pending.progress}%` : pending.state === "uploaded" ? "Uploaded, awaiting details" : "Upload failed"}</small>
                      {pending.state === "uploading" && <span aria-valuemax={100} aria-valuemin={0} aria-valuenow={pending.progress} className="pu-bar" role="progressbar"><i style={{ width: `${pending.progress}%` }} /></span>}
                      {pending.state === "failed" && <small className="pu-err">{pending.error} <button className="pu-link" onClick={() => void submit()} type="button">Retry</button></small>}
                    </div>
                    <span className={`pu-badge ${pending.state === "uploaded" ? "ok" : pending.state === "failed" ? "bad" : "wait"}`}>{pending.state === "uploaded" ? "Uploaded" : pending.state === "failed" ? "Failed" : pending.state === "uploading" ? "Uploading" : "Pending"}</span>
                    <button aria-label="Preview file" className="pu-ic" onClick={() => setPreview({ url: pending.previewUrl, name: pending.file.name, pdf: isPdf(pending.file.name, pending.file.type) })} type="button"><Eye size={20} /></button>
                    <button aria-label="Remove file" className="pu-ic" disabled={pending.state === "uploading"} onClick={() => setConfirm("pending")} type="button"><Trash2 size={20} /></button>
                  </li>
                )}
                {listed.map((r) => (
                  <li className="pu-file" key={r.id}>
                    <span className={`pu-ficon ${isPdf(r.documentName) ? "pdf" : "img"}`}>{isPdf(r.documentName) ? <FileText size={22} /> : <FileImage size={22} />}</span>
                    <div className="pu-fmeta">
                      <strong>{r.documentName || r.prescriptionNumber}</strong>
                      <small>{r.prescriptionNumber} • {r.businessName} • {parseStoredTime(r.createdAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}</small>
                      {r.orderNumbers && <small>Used for order {r.orderNumbers}</small>}
                    </div>
                    <span className={`pu-badge ${statusTone(r.status)}`}>{statusLabel(r)}</span>
                    <button aria-label={`Preview ${r.documentName}`} className="pu-ic" onClick={() => void openStored(r.documentId, r.documentName)} type="button"><Eye size={20} /></button>
                    {r.canReplaceBeforeReview && <button className="pu-link rep" onClick={() => startReplace(r)} type="button">Replace</button>}
                    {r.canWithdrawBeforeReview ? <button aria-label={`Remove ${r.documentName}`} className="pu-ic" onClick={() => setConfirm(r)} type="button"><Trash2 size={20} /></button> : <span className="pu-ic ph" />}
                  </li>
                ))}
              </ul>

              {pending && (
                <fieldset className="pu-details">
                  <legend>Prescription details {replacement ? `(replacing ${replacement.prescriptionNumber})` : ""}</legend>
                  <p className="pu-muted">Required by the pharmacy so the pharmacist can verify the prescription.</p>
                  <div className="pu-grid">
                    <label className="pu-field"><span>Patient name *</span><input aria-invalid={Boolean(fieldErrors.patientName)} maxLength={140} onChange={setField("patientName")} value={details.patientName} />{fieldErrors.patientName && <em className="pu-err">{fieldErrors.patientName}</em>}</label>
                    <label className="pu-field"><span>Prescription date *</span><input aria-invalid={Boolean(fieldErrors.prescribedOn)} max={new Date().toISOString().slice(0, 10)} onChange={setField("prescribedOn")} type="date" value={details.prescribedOn} />{fieldErrors.prescribedOn && <em className="pu-err">{fieldErrors.prescribedOn}</em>}</label>
                    <label className="pu-field wide"><span>Patient address *</span><textarea aria-invalid={Boolean(fieldErrors.patientAddress)} maxLength={500} onChange={setField("patientAddress")} rows={2} value={details.patientAddress} />{fieldErrors.patientAddress && <em className="pu-err">{fieldErrors.patientAddress}</em>}</label>
                    <label className="pu-field"><span>Doctor name *</span><input aria-invalid={Boolean(fieldErrors.prescriberName)} maxLength={140} onChange={setField("prescriberName")} value={details.prescriberName} />{fieldErrors.prescriberName && <em className="pu-err">{fieldErrors.prescriberName}</em>}</label>
                    <label className="pu-field"><span>Prescription number (optional)</span><input maxLength={80} onChange={setField("serialNumber")} value={details.serialNumber} /></label>
                    <label className="pu-field wide"><span>Doctor / clinic address (optional)</span><textarea maxLength={500} onChange={setField("prescriberAddress")} rows={2} value={details.prescriberAddress} /></label>
                  </div>
                </fieldset>
              )}
            </div>

            <aside className="pu-right">
              <section className="pu-panel guide">
                <button aria-expanded={guidesOpen} className="pu-panel-head" onClick={() => setGuidesOpen((v) => !v)} type="button"><ClipboardCheck size={22} /> Prescription Guidelines <ChevronDown className={guidesOpen ? "open" : ""} size={18} /></button>
                <div className={`pu-guides-wrap ${guidesOpen ? "open" : ""}`}>
                  <ul className="pu-guides">
                    <li>Use a clear, readable prescription.</li>
                    <li>Make sure the doctor&apos;s name, qualification and registration number are visible.</li>
                    <li>Include the patient&apos;s name and the date on the prescription.</li>
                    <li>Upload every page. For several pages, combine them into one PDF.</li>
                  </ul>
                </div>
              </section>
              <section className="pu-panel important"><Info size={24} /><div><strong>Important</strong><p>Prescription medicines are supplied only after a pharmacist verifies your prescription. Uploading does not mean it is approved. The pharmacist may contact you if anything needs clarification.</p></div></section>
              <section className="pu-panel safe"><ShieldCheck size={28} /><div><strong>Your Data is Safe</strong><p>Only you and the verified pharmacist of your chosen pharmacy can open your prescription. Each access is logged.</p></div></section>
            </aside>
          </div>
        )}

        {showBody && (
          <div className="pu-foot">
            <Link className="pu-back" href="/cart"><ArrowLeft size={18} /> Back to Cart</Link>
            <button className="pu-continue" disabled={busy || (ready && !signedIn)} onClick={() => void submit()} type="button">
              {busy ? "Submitting…" : replacement ? "Replace & Continue" : "Review Prescription & Continue"} <ArrowRight size={19} />
            </button>
          </div>
        )}
      </div>

      {preview && (
        <div className="sr-drawer-scrim pu-scrim" onClick={() => setPreview(null)}>
          <div aria-label={`Preview ${preview.name}`} aria-modal="true" className="pu-preview" onClick={(e) => e.stopPropagation()} role="dialog">
            <div className="pu-preview-head"><strong>{preview.name}</strong><button aria-label="Close preview" onClick={() => setPreview(null)} type="button"><X size={20} /></button></div>
            {preview.pdf ? <iframe src={preview.url} title={preview.name} /> : /* eslint-disable-next-line @next/next/no-img-element */ <img alt={preview.name} src={preview.url} />}
          </div>
        </div>
      )}
      {confirm && (
        <div className="sr-drawer-scrim ct-scrim" onClick={() => setConfirm(null)}>
          <div aria-labelledby="pu-c-t" aria-modal="true" className="ct-confirm" onClick={(e) => e.stopPropagation()} role="dialog">
            <h2 id="pu-c-t">Remove file?</h2>
            <p>{confirm === "pending" ? <>Remove <b>{pending?.file.name}</b> from this upload?</> : <>Withdraw <b>{confirm.documentName}</b>? It has not been reviewed yet and will be removed from checkout.</>}</p>
            <div><button onClick={() => setConfirm(null)} type="button">Keep it</button><button className="danger" onClick={() => { if (confirm === "pending") { setPending(null); setConfirm(null); } else void withdraw(confirm); }} type="button">Remove</button></div>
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
