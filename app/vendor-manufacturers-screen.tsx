"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Eye, Factory, GitMerge, Info, Pencil, Plus, Search, X } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { ManufacturerMaster } from "./manufacturer-master";
import { ManufacturerNameAutocomplete } from "./catalog-autocomplete";

type Manufacturer = { id: number; name: string; linkedProducts: number };
type Payload = { manufacturers: Manufacturer[]; pagination: { page: number; pageSize: number; total: number; totalPages: number } };
type ChangeRequest = { id: number; requestType: "new" | "rename" | "merge"; manufacturerName: string | null; targetManufacturerName: string | null; proposedName: string; status: string; reviewReason: string };

function pagesOf(page: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [...new Set([1, total, page - 1, page, page + 1])].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: (number | "…")[] = []; pages.forEach((n, i) => { if (i && n - pages[i - 1] > 1) out.push("…"); out.push(n); }); return out;
}
const active = <span className="vo-pill small ok">Active</span>;
const describe = (r: ChangeRequest) => r.requestType === "new" ? `Add “${r.proposedName}”` : r.requestType === "rename" ? `Rename “${r.manufacturerName}” to “${r.proposedName}”` : `Merge “${r.manufacturerName}” into “${r.targetManufacturerName}”`;

function ManufacturerDrawer({ manufacturer, onClose, onSent }: { manufacturer: Manufacturer | null; onClose: () => void; onSent: (message: string) => void }) {
  const [name, setName] = useState(manufacturer?.name ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);

  const submit = async () => {
    if (submitting.current) return;
    const proposedName = name.trim();
    if (proposedName.replace(/[^a-z0-9]/gi, "").length < 2) return setError("Enter a business name with at least two letters or numbers.");
    if (manufacturer && proposedName === manufacturer.name) return setError("Change the name before saving.");
    submitting.current = true; setSaving(true); setError("");
    try {
      const response = await authenticatedFetch("/api/vendor/manufacturers", { method: "POST", body: JSON.stringify(manufacturer ? { requestType: "rename", manufacturerId: manufacturer.id, proposedName } : { requestType: "new", proposedName }) });
      const text = await response.text();
      let body: { error?: string } = {};
      try { body = JSON.parse(text) as { error?: string }; } catch { body = { error: text }; }
      if (!response.ok) throw new Error(body.error || "The manufacturer could not be saved.");
      onSent(manufacturer ? `Rename to “${proposedName}” sent for administrator approval.` : `“${proposedName}” sent for administrator approval.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The manufacturer could not be saved."); }
    finally { submitting.current = false; setSaving(false); }
  };

  return <div className="iv-backdrop" onClick={() => !saving && onClose()}>
    <aside aria-label={manufacturer ? "Edit Manufacturer" : "Add Manufacturer"} aria-modal="true" className="iv-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
      <div className="iv-drawer-head"><span><Factory size={22} /></span><h2>{manufacturer ? "Edit Manufacturer" : "Add Manufacturer"}</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
      <form className="iv-drawer-body" id="mf-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {error && <div className="vd-state error" role="alert"><AlertTriangle size={16} /> {error}</div>}
        <label className="iv-field"><span>Business Name <em>*</em></span><ManufacturerNameAutocomplete maxLength={180} onChange={setName} onSelect={(suggestion) => setName(suggestion.name)} placeholder="Type 3 letters to search manufacturers" value={name} /></label>
        <p className="po-info"><Info size={16} /> Manufacturers are shared by all pharmacies, so an administrator approves this before it appears in the list.</p>
      </form>
      <div className="iv-drawer-foot"><button className="od-btn" disabled={saving} onClick={onClose} type="button">Cancel</button>
        <button className="od-btn primary" disabled={saving} form="mf-form" type="submit">{saving ? "Saving…" : "Save Manufacturer"}</button></div>
    </aside>
  </div>;
}

function ViewManufacturer({ manufacturer, onClose, onEdit }: { manufacturer: Manufacturer; onClose: () => void; onEdit: () => void }) {
  return <div className="iv-backdrop" onClick={onClose}><aside aria-label="View Manufacturer" aria-modal="true" className="iv-drawer" onClick={(e) => e.stopPropagation()} role="dialog">
    <div className="iv-drawer-head"><span><Eye size={22} /></span><h2>View Manufacturer</h2><button aria-label="Close" onClick={onClose} type="button"><X size={22} /></button></div>
    <div className="iv-drawer-body"><div className="mf-view"><span className="vo-card-icon mf-icon"><Factory size={30} /></span><h3>{manufacturer.name}</h3>{active}</div>
      <dl className="iv-detail"><div><dt>Business Name</dt><dd>{manufacturer.name}</dd></div><div><dt>Status</dt><dd>Active</dd></div><div><dt>Products linked</dt><dd>{manufacturer.linkedProducts.toLocaleString("en-IN")}</dd></div></dl></div>
    <div className="iv-drawer-foot"><button className="od-btn" onClick={onClose} type="button">Close</button><button className="od-btn primary" onClick={onEdit} type="button"><Pencil size={16} /> Edit Manufacturer</button></div>
  </aside></div>;
}

export function VendorManufacturersScreen() {
  const [qInput, setQInput] = useState(""); const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Payload | null>(null);
  const [requests, setRequests] = useState<ChangeRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<"" | "denied" | "failed">("");
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<Manufacturer | "new" | null>(null);
  const [viewing, setViewing] = useState<Manufacturer | null>(null);
  const [notice, setNotice] = useState("");
  const [merging, setMerging] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void (async () => {
      try {
        const p = new URLSearchParams({ page: String(page), pageSize: "20" });
        if (q) p.set("q", q);
        const response = await authenticatedFetch(`/api/vendor/manufacturers/list?${p}`, { cache: "no-store", signal: controller.signal });
        if (response.status === 401 || response.status === 403) { setError("denied"); return; }
        if (!response.ok) throw new Error("failed");
        setData(await response.json() as Payload);
      } catch (reason) { if ((reason as Error).name !== "AbortError") setError("failed"); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [page, q, version]);

  // The vendor's own requests that are still waiting (or were refused).
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const response = await authenticatedFetch("/api/vendor/manufacturers?pageSize=20", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as { requests?: ChangeRequest[] };
        if (live) setRequests((body.requests ?? []).filter((r) => r.status === "pending" || r.status === "rejected"));
      } catch { /* the main list still works without this panel */ }
    })();
    return () => { live = false; };
  }, [version]);

  const onSearch = (value: string) => { setQInput(value); if (debounce.current) clearTimeout(debounce.current); debounce.current = setTimeout(() => { setQ(value.trim()); setPage(1); }, 350); };
  const withdraw = async (id: number) => {
    const response = await authenticatedFetch(`/api/vendor/manufacturers?id=${id}`, { method: "DELETE" });
    setNotice(response.ok ? "Request withdrawn." : "The request could not be withdrawn.");
    setVersion((v) => v + 1);
  };

  if (merging) {
    const back = () => { setMerging(false); setVersion((v) => v + 1); };
    return <div className="vo-wrap"><nav aria-label="Breadcrumb" className="od-crumbs"><button aria-label="Back" onClick={back} type="button"><ArrowLeft size={18} /></button><button onClick={back} type="button">Manufacturers</button><ChevronRight size={14} /><span>Merge duplicates</span></nav><div className="po-embed"><ManufacturerMaster role="vendor" /></div></div>;
  }

  const rows = data?.manufacturers ?? [];
  const pg = data?.pagination;
  const actions = (m: Manufacturer) => <span className="mf-actions"><button aria-label={`View ${m.name}`} onClick={() => setViewing(m)} type="button"><Eye size={17} /> View</button><button aria-label={`Edit ${m.name}`} onClick={() => setEditing(m)} type="button"><Pencil size={17} /> Edit</button></span>;

  return <div className="vo-wrap">
    <div className="vo-head"><div><h1>Manufacturers</h1><p>Manage medicine manufacturers linked to your product catalogue.</p></div>
      <div className="vo-head-actions"><button className="od-btn primary iv-add" onClick={() => setEditing("new")} type="button"><Plus size={18} /> Add Manufacturer</button>
        <button className="vo-btn" onClick={() => setMerging(true)} type="button"><GitMerge size={18} /> Merge duplicates</button></div></div>
    {notice && <div className="vd-state od-flash" role="status">{notice}</div>}

    {requests.length > 0 && <section className="vo-card mf-requests"><h2>Waiting for approval</h2><ul>{requests.map((r) => <li key={r.id}><span><strong>{describe(r)}</strong>{r.status === "rejected" && r.reviewReason ? <small>{r.reviewReason}</small> : null}</span>
      <span className={`vo-pill small ${r.status === "pending" ? "warn" : "bad"}`}>{r.status === "pending" ? "Pending" : "Rejected"}</span>
      {r.status === "pending" && <button className="iv-link" onClick={() => void withdraw(r.id)} type="button">Withdraw</button>}</li>)}</ul></section>}

    <section className="vo-card mf-card">
      <div className="mf-search"><label className="vo-search"><Search size={18} /><input aria-label="Search manufacturers" onChange={(e) => onSearch(e.target.value)} placeholder="Search manufacturer by business name..." type="search" value={qInput} /></label></div>
      {error ? <div className="vd-state error" role="alert"><AlertTriangle size={16} />{error === "denied" ? "You do not have permission to view manufacturers." : "Could not load manufacturers. Check your connection and try again."}{error === "failed" && <button onClick={() => setVersion((v) => v + 1)} type="button">Retry</button>}</div>
        : loading && !data ? <div aria-busy="true" className="vd-skeleton vo-skeleton" />
          : !rows.length ? <div className="vd-state vo-empty"><Factory size={22} /><div><strong>{q ? "No manufacturers found." : "No manufacturers yet."}</strong><br />{q ? "Try a different name." : "Use Add Manufacturer to request the first one."}</div></div>
            : <>
              <div aria-busy={loading} className={`vo-table-wrap ${loading ? "loading" : ""}`}><table className="vo-table mf-table">
                <thead><tr><th>#</th><th>Business Name</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>{rows.map((m, i) => <tr key={m.id}><td>{((pg?.page ?? 1) - 1) * (pg?.pageSize ?? 20) + i + 1}</td><td><strong>{m.name}</strong></td><td>{active}</td><td>{actions(m)}</td></tr>)}</tbody></table></div>
              <ul className="vo-cards">{rows.map((m) => <li key={m.id}><div className="pm-card"><span className="vo-card-icon"><Factory size={22} /></span><span className="vo-card-body"><span className="vo-card-top"><strong>{m.name}</strong>{active}</span>{actions(m)}</span></div></li>)}</ul>
              {pg && <div className="vo-pager"><span>Showing {(pg.page - 1) * pg.pageSize + 1}–{Math.min(pg.total, pg.page * pg.pageSize)} of {pg.total.toLocaleString("en-IN")} manufacturers</span>
                {pg.totalPages > 1 && <nav aria-label="Pagination"><button aria-label="Previous page" disabled={pg.page <= 1} onClick={() => setPage(pg.page - 1)} type="button"><ChevronLeft size={18} /></button>
                  {pagesOf(pg.page, pg.totalPages).map((n, i) => n === "…" ? <span className="gap" key={`g${i}`}>…</span> : <button aria-current={n === pg.page ? "page" : undefined} className={n === pg.page ? "active" : ""} key={n} onClick={() => setPage(n)} type="button">{n}</button>)}
                  <button aria-label="Next page" disabled={pg.page >= pg.totalPages} onClick={() => setPage(pg.page + 1)} type="button"><ChevronRight size={18} /></button></nav>}</div>}
            </>}
    </section>

    {editing && <ManufacturerDrawer manufacturer={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSent={(message) => { setEditing(null); setNotice(message); setVersion((v) => v + 1); }} />}
    {viewing && <ViewManufacturer manufacturer={viewing} onClose={() => setViewing(null)} onEdit={() => { setEditing(viewing); setViewing(null); }} />}
  </div>;
}
