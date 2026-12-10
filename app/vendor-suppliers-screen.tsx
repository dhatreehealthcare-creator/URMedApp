"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Eye, Mail, MapPin, Pencil, Phone, Plus, Search, Store, User, Wallet, X } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { SupplierDirectory } from "./supplier-directory";
import { formatSupplierPhone, normalizeSupplierPhone, validateSupplierForm } from "../lib/vendor-supplier-form";

type Supplier = {
  id: number; businessName: string; contactName: string; phone: string; email: string; address: string;
  gstNumber: string; drugLicenceNumber: string; status: string;
};
type Payload = { suppliers: Supplier[]; totals: { total: number; active: number; inactive: number }; pagination: { page: number; pageSize: number; total: number; totalPages: number } };

function pagesOf(page: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [...new Set([1, total, page - 1, page, page + 1])].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | "…")[] = []; pages.forEach((n, i) => { if (i && n - pages[i - 1] > 1) out.push("…"); out.push(n); }); return out;
}
const statusPill = (status: string) => <span className={`vo-pill small ${status === "active" ? "ok" : "neutral"}`}>{status === "active" ? "Active" : "Inactive"}</span>;

function SupplierDrawer({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: (message: string) => void }) {
  const [form, setForm] = useState({
    businessName: supplier?.businessName ?? "", contactName: supplier?.contactName ?? "", phone: supplier?.phone ?? "",
    email: supplier?.email ?? "", address: supplier?.address ?? "", status: supplier?.status ?? "active",
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async () => {
    if (submitting.current) return;
    const problem = validateSupplierForm(form);
    if (problem) return setError(problem);
    submitting.current = true; setSaving(true); setError("");
    try {
      const response = await authenticatedFetch("/api/vendor/masters", { method: "POST", body: JSON.stringify({
        action: "supplier", id: supplier?.id, businessName: form.businessName.trim(), contactName: form.contactName.trim(),
        phone: normalizeSupplierPhone(form.phone), email: form.email.trim(), address: form.address.trim(), status: form.status,
        // Not edited here: send the stored values back so saving never clears them.
        gstNumber: supplier?.gstNumber ?? "", drugLicenceNumber: supplier?.drugLicenceNumber ?? "",
      }) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(body.error || "The supplier could not be saved.");
      onSaved(supplier ? "Supplier updated." : "Supplier added.");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The supplier could not be saved."); }
    finally { submitting.current = false; setSaving(false); }
  };

  return <div className="iv-backdrop" onClick={() => !saving && onClose()}>
    <aside aria-label={supplier ? "Edit Supplier" : "Add Supplier"} aria-modal="true" className="iv-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
      <div className="iv-drawer-head"><span><Store size={22} /></span><h2>{supplier ? "Edit Supplier" : "Add Supplier"}</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
      <div className="iv-drawer-body">
        {error && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>}
        <label className="iv-field"><span>Business Name <em>*</em></span><input maxLength={180} onChange={(e) => set("businessName")(e.target.value)} placeholder="Enter business name" value={form.businessName} /></label>
        <label className="iv-field"><span>Name <em>*</em></span><input maxLength={120} onChange={(e) => set("contactName")(e.target.value)} placeholder="Enter contact person name" value={form.contactName} /></label>
        <label className="iv-field"><span>Phone <em>*</em></span><input inputMode="tel" maxLength={16} onChange={(e) => set("phone")(e.target.value)} placeholder="Enter 10-digit mobile number" value={form.phone} /></label>
        <label className="iv-field"><span>Email</span><input maxLength={180} onChange={(e) => set("email")(e.target.value)} placeholder="Enter email address" type="email" value={form.email} /></label>
        <label className="iv-field"><span>Address</span><textarea className="od-textarea" maxLength={500} onChange={(e) => set("address")(e.target.value)} placeholder="Enter address" rows={4} value={form.address} /><small className="pm-count">{form.address.length} / 500</small></label>
        {supplier && <label className="iv-field"><span>Status</span><select onChange={(e) => set("status")(e.target.value)} value={form.status}><option value="active">Active</option><option value="inactive">Inactive</option></select></label>}
      </div>
      <div className="iv-drawer-foot"><button className="od-btn" disabled={saving} onClick={onClose} type="button">Cancel</button>
        <button className="od-btn primary" disabled={saving} onClick={() => void submit()} type="button">{saving ? "Saving…" : "Save Supplier"}</button></div>
    </aside>
  </div>;
}

function ViewSupplier({ supplier, onClose, onEdit }: { supplier: Supplier; onClose: () => void; onEdit: () => void }) {
  const rows: [string, string, React.ReactNode][] = [
    ["Business Name", supplier.businessName, <Store key="s" size={16} />], ["Name (Contact Person)", supplier.contactName, <User key="u" size={16} />],
    ["Phone", formatSupplierPhone(supplier.phone), <Phone key="p" size={16} />], ["Email", supplier.email || "—", <Mail key="m" size={16} />], ["Address", supplier.address || "—", <MapPin key="a" size={16} />],
  ];
  if (supplier.gstNumber) rows.push(["GSTIN", supplier.gstNumber, null]);
  if (supplier.drugLicenceNumber) rows.push(["Drug licence", supplier.drugLicenceNumber, null]);
  return <div className="iv-backdrop" onClick={onClose}><aside aria-label="View Supplier" aria-modal="true" className="iv-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
    <div className="iv-drawer-head"><span><Eye size={22} /></span><h2>View Supplier</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
    <div className="iv-drawer-body"><h3 className="iv-title">{supplier.businessName} {statusPill(supplier.status)}</h3>
      <dl className="iv-detail">{rows.map(([label, value, icon]) => <div key={label}><dt className="sp-dt">{icon}{label}</dt><dd>{value}</dd></div>)}</dl></div>
    <div className="iv-drawer-foot"><button className="od-btn" onClick={onClose} type="button">Close</button><button className="od-btn primary" onClick={onEdit} type="button"><Pencil size={16} /> Edit Supplier</button></div>
  </aside></div>;
}

export function VendorSuppliersScreen() {
  const [qInput, setQInput] = useState(""); const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"" | "denied" | "failed">("");
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<Supplier | "new" | null>(null);
  const [viewing, setViewing] = useState<Supplier | null>(null);
  const [notice, setNotice] = useState("");
  const [accounts, setAccounts] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void (async () => {
      try {
        const p = new URLSearchParams({ page: String(page), pageSize: "20", status });
        if (q) p.set("q", q);
        const response = await authenticatedFetch(`/api/vendor/suppliers?${p}`, { cache: "no-store", signal: controller.signal });
        if (response.status === 401 || response.status === 403) { setError("denied"); return; }
        if (!response.ok) throw new Error("failed");
        setData(await response.json() as Payload);
      } catch (reason) { if ((reason as Error).name !== "AbortError") setError("failed"); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [page, status, q, version]);

  const onSearch = (value: string) => { setQInput(value); if (debounce.current) clearTimeout(debounce.current); debounce.current = setTimeout(() => { setQ(value.trim()); setPage(1); }, 350); };

  if (accounts) return <div className="vo-wrap"><nav aria-label="Breadcrumb" className="od-crumbs"><button aria-label="Back" onClick={() => { setAccounts(false); setVersion((v) => v + 1); }} type="button"><ArrowLeft size={18} /></button><button onClick={() => { setAccounts(false); setVersion((v) => v + 1); }} type="button">Suppliers</button><ChevronRight size={14} /><span>Accounts and payments</span></nav><div className="po-embed"><SupplierDirectory onEdit={(supplier) => { setAccounts(false); setEditing(supplier as Supplier); }} refreshVersion={version} /></div></div>;

  const rows = data?.suppliers ?? [];
  const pg = data?.pagination;
  const filtered = Boolean(q) || status !== "all";

  return <div className="vo-wrap">
    <div className="vo-head"><div><h1>Suppliers (Stockists)</h1><p>Manage your pharmacy suppliers and stockists.</p></div>
      <div className="vo-head-actions"><button className="od-btn primary iv-add" onClick={() => setEditing("new")} type="button"><Plus size={18} /> Add Supplier</button>
        <button className="vo-btn" onClick={() => setAccounts(true)} type="button"><Wallet size={18} /> Accounts &amp; payments</button></div></div>
    {notice && <div className="vd-state od-flash" role="status">{notice}</div>}

    <section className="vo-card">
      <div className="vo-tabs" role="tablist"><button aria-selected className="active" role="tab" type="button">All Suppliers{data ? ` (${data.totals.total.toLocaleString("en-IN")})` : ""}</button></div>
      <div className="sp-filters">
        <label className="vo-search"><Search size={18} /><input aria-label="Search suppliers" onChange={(e) => onSearch(e.target.value)} placeholder="Search supplier by business name, contact person..." type="search" value={qInput} /></label>
        <label className="vo-select"><select aria-label="Status" onChange={(e) => { setStatus(e.target.value); setPage(1); }} value={status}><option value="all">All Status</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
      </div>

      {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} />{error === "denied" ? "You do not have permission to view suppliers for this pharmacy." : "Could not load suppliers. Check your connection and try again."}{error === "failed" && <button onClick={() => setVersion((v) => v + 1)} type="button">Retry</button>}</div>
        : loading && !data ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
          : !rows.length ? <div className="vd-state vo-empty"><Store size={22} /><div><strong>{filtered ? "No suppliers found." : "No suppliers yet."}</strong><br />{filtered ? "Try a different search or status." : "Use Add Supplier to create your first one."}</div></div>
            : <>
              <div aria-busy={loading} className={`vo-table-wrap ${loading ? "loading" : ""}`}><table className="vo-table sp-table">
                <thead><tr><th>#</th><th>Business Name</th><th>Contact Name</th><th>Phone</th><th>Email</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>{rows.map((s, i) => <tr key={s.id}><td>{((pg?.page ?? 1) - 1) * (pg?.pageSize ?? 20) + i + 1}</td><td><strong>{s.businessName}</strong></td><td>{s.contactName}</td><td className="sp-phone">{formatSupplierPhone(s.phone)}</td><td>{s.email || "—"}</td><td>{statusPill(s.status)}</td>
                  <td><span className="pm-actions"><button aria-label={`View ${s.businessName}`} onClick={() => setViewing(s)} type="button"><Eye size={18} /></button><button aria-label={`Edit ${s.businessName}`} onClick={() => setEditing(s)} type="button"><Pencil size={18} /></button></span></td></tr>)}</tbody></table></div>
              <ul className="vo-cards">{rows.map((s) => <li key={s.id}>
                <div className="pm-card"><span className="vo-card-icon"><Store size={22} /></span><span className="vo-card-body"><span className="vo-card-top"><strong>{s.businessName}</strong>{statusPill(s.status)}</span><small>{s.contactName}</small><small className="sp-line"><Phone size={13} /> {formatSupplierPhone(s.phone)}</small>{s.email && <small className="sp-line"><Mail size={13} /> {s.email}</small>}</span></div>
                <div className="sp-card-actions"><button onClick={() => setViewing(s)} type="button"><Eye size={16} /> View</button><button onClick={() => setEditing(s)} type="button"><Pencil size={16} /> Edit</button></div></li>)}</ul>
              {pg && <div className="vo-pager"><span>Showing {(pg.page - 1) * pg.pageSize + 1}–{Math.min(pg.total, pg.page * pg.pageSize)} of {pg.total.toLocaleString("en-IN")} suppliers</span>
                {pg.totalPages > 1 && <nav aria-label="Pagination"><button aria-label="Previous page" disabled={pg.page <= 1} onClick={() => setPage(pg.page - 1)} type="button"><ChevronLeft size={18} /></button>
                  {pagesOf(pg.page, pg.totalPages).map((n, i) => n === "…" ? <span className="gap" key={`g${i}`}>…</span> : <button aria-current={n === pg.page ? "page" : undefined} className={n === pg.page ? "active" : ""} key={n} onClick={() => setPage(n)} type="button">{n}</button>)}
                  <button aria-label="Next page" disabled={pg.page >= pg.totalPages} onClick={() => setPage(pg.page + 1)} type="button"><ChevronRight size={18} /></button></nav>}</div>}
            </>}
    </section>

    {editing && <SupplierDrawer onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); setNotice(message); setVersion((v) => v + 1); }} supplier={editing === "new" ? null : editing} />}
    {viewing && <ViewSupplier onClose={() => setViewing(null)} onEdit={() => { setEditing(viewing); setViewing(null); }} supplier={viewing} />}
  </div>;
}
