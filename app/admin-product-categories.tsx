"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Pencil, Plus, Power, RefreshCw, Search, X } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { pageList } from "./admin-registration-list";
import shared from "./admin-registrations.module.css";
import styles from "./admin-product-categories.module.css";

type Category = { id: number; name: string; status: string; productCount: number };
type Payload = { categories: Category[]; pagination: { page: number; pageSize: number; total: number; totalPages: number }; error?: string };
type Dialog = { kind: "add" } | { kind: "edit"; category: Category } | { kind: "deactivate"; category: Category };

const PAGE_SIZE = 25;
const NAME_LIMIT = 60;

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    (box.current?.querySelector<HTMLElement>("input") ?? box.current?.querySelector<HTMLElement>("button"))?.focus();
    const keys = (event: KeyboardEvent) => { if (event.key === "Escape") close.current(); };
    window.addEventListener("keydown", keys);
    return () => { window.removeEventListener("keydown", keys); previous?.focus(); };
  }, []);
  return <div className={styles.overlay} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div aria-label={title} aria-modal="true" className={styles.modal} ref={box} role="dialog">
      <header><h2>{title}</h2><button aria-label="Close" onClick={onClose} type="button"><X size={19} /></button></header>
      {children}
    </div>
  </div>;
}

/** Product categories (Tablet, Capsule, …) that pharmacies choose from when they add a medicine. */
export function AdminProductCategories({ onHome }: { onHome: () => void }) {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const latest = useRef(0);

  useEffect(() => {
    if (typed === query) return;
    const timer = window.setTimeout(() => { setQuery(typed); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [query, typed]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = new URLSearchParams({ status, page: String(page), pageSize: String(PAGE_SIZE) });
    if (query.trim()) parameters.set("q", query.trim());
    try {
      const response = await authenticatedFetch(`/api/admin/product-categories?${parameters}`, { cache: "no-store" });
      const next = await response.json() as Payload;
      if (!response.ok) throw new Error(next.error || "Categories could not be loaded");
      if (request === latest.current) setPayload(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "Categories could not be loaded"); setPayload(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [page, query, status]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const show = (next: Dialog) => { setDialog(next); setName(next.kind === "edit" ? next.category.name : ""); setFormError(""); setNotice(""); };
  const closeDialog = () => setDialog(null);

  /** Sends one change; returns an error message, or empty when it saved. */
  const send = async (method: "POST" | "PATCH", body: Record<string, unknown>) => {
    try {
      const response = await authenticatedFetch("/api/admin/product-categories", { method, body: JSON.stringify(body) });
      const result = await response.json() as { error?: string };
      return response.ok ? "" : result.error || "The change could not be saved";
    } catch { return "The change could not be saved. Check your connection."; }
  };

  const apply = async (method: "POST" | "PATCH", body: Record<string, unknown>, success: string) => {
    setSaving(true); setFormError(""); setNotice("");
    const failure = await send(method, body);
    setSaving(false);
    if (failure) { if (dialog) setFormError(failure); else setError(failure); return; }
    setDialog(null);
    setNotice(success);
    await load();
  };

  const submitName = () => {
    const value = name.replace(/\s+/g, " ").trim();
    if (!value) { setFormError("Enter a category name"); return; }
    if (dialog?.kind === "edit") void apply("PATCH", { id: dialog.category.id, name: value }, `“${value}” saved.`);
    else void apply("POST", { name: value }, `“${value}” added.`);
  };

  const toggle = (category: Category) => {
    if (category.status === "active") show({ kind: "deactivate", category });
    else void apply("PATCH", { id: category.id, status: "active" }, `“${category.name}” is active again.`);
  };

  const filtered = Boolean(typed || status !== "all");
  const reset = () => { setTyped(""); setQuery(""); setStatus("all"); setPage(1); };
  const pagination = payload?.pagination;
  const first = pagination && pagination.total ? (pagination.page - 1) * pagination.pageSize + 1 : 0;
  const last = pagination ? Math.min(pagination.total, pagination.page * pagination.pageSize) : 0;

  return <div className={shared.screen}>
    <nav aria-label="Breadcrumb" className={shared.breadcrumb}>
      <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} /><span aria-current="page">Product Categories</span>
    </nav>
    <div className={styles.titleRow}>
      <div><h1>Product Categories</h1><p>Manage product categories and their availability.</p></div>
      <button className={styles.primary} onClick={() => show({ kind: "add" })} type="button"><Plus size={19} /> Add Category</button>
    </div>
    {notice && <p className={shared.success} role="status">{notice}</p>}

    <section aria-busy={loading} className={styles.card}>
      <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); setQuery(typed); setPage(1); }} role="search">
        <label className={styles.search}><Search size={18} /><input aria-label="Search category name" maxLength={NAME_LIMIT} onChange={(event) => setTyped(event.target.value)} placeholder="Search category name..." value={typed} /></label>
        <select aria-label="Status" className={styles.select} onChange={(event) => { setStatus(event.target.value); setPage(1); }} value={status}>
          <option value="all">Status: All</option><option value="active">Status: Active</option><option value="inactive">Status: Inactive</option>
        </select>
        <button className={`${shared.reset} ${styles.reset}`} disabled={!filtered} onClick={reset} type="button">Reset</button>
      </form>

      {error ? <div className={shared.error} role="alert"><AlertTriangle size={18} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>
        : !payload ? <p className={shared.message} role="status">Loading categories…</p>
        : payload.categories.length === 0 ? <div className={shared.message}><p>{filtered ? "No categories match this search." : "No categories yet."}</p>{filtered ? <button className={shared.reset} onClick={reset} type="button">Reset filters</button> : null}</div>
        : <table className={`${styles.table} ${loading ? shared.refreshing : ""}`}>
          <thead><tr><th>Category Name</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{payload.categories.map((category) => {
            const active = category.status === "active";
            return <tr key={category.id}>
              <td>{category.name}</td>
              <td><span className={`${styles.badge} ${active ? shared.greenPill : shared.redPill}`}>{active ? "Active" : "Inactive"}</span></td>
              <td><div className={styles.actions}>
                <button aria-label={`Edit ${category.name}`} onClick={() => show({ kind: "edit", category })} title="Edit" type="button"><Pencil size={17} /></button>
                <button aria-label={`${active ? "Deactivate" : "Activate"} ${category.name}`} className={active ? styles.on : styles.off} disabled={saving} onClick={() => toggle(category)} title={active ? "Deactivate" : "Activate"} type="button"><Power size={17} /></button>
              </div></td>
            </tr>;
          })}</tbody>
        </table>}

      {!error && pagination && pagination.total > 0 && <div className={shared.pager}>
        <p>Showing {first} – {last} of {pagination.total} {pagination.total === 1 ? "category" : "categories"}</p>
        <nav aria-label="Pages">
          <button aria-label="Previous page" disabled={pagination.page <= 1 || loading} onClick={() => setPage(pagination.page - 1)} type="button"><ChevronLeft size={17} /></button>
          {pageList(pagination.page, pagination.totalPages).map((item, index) => item === "gap"
            ? <span key={`gap-${index}`}>…</span>
            : <button aria-current={item === pagination.page ? "page" : undefined} key={item} onClick={() => setPage(item)} type="button">{item}</button>)}
          <button aria-label="Next page" disabled={pagination.page >= pagination.totalPages || loading} onClick={() => setPage(pagination.page + 1)} type="button"><ChevronRight size={17} /></button>
        </nav>
      </div>}
    </section>

    {(dialog?.kind === "add" || dialog?.kind === "edit") && <Modal onClose={closeDialog} title={dialog.kind === "add" ? "Add Category" : "Edit Category"}>
      <form onSubmit={(event) => { event.preventDefault(); submitName(); }}>
        <label className={styles.field}><span>Category name <em>*</em></span><input aria-invalid={Boolean(formError)} maxLength={NAME_LIMIT} onChange={(event) => { setName(event.target.value); setFormError(""); }} value={name} /></label>
        {formError && <p className={styles.formError} role="alert">{formError}</p>}
        <footer><button className={styles.secondary} onClick={closeDialog} type="button">Cancel</button><button className={styles.primary} disabled={saving} type="submit">{saving ? "Saving…" : dialog.kind === "add" ? "Add Category" : "Save changes"}</button></footer>
      </form>
    </Modal>}

    {dialog?.kind === "deactivate" && <Modal onClose={closeDialog} title={`Deactivate “${dialog.category.name}”?`}>
      <p className={styles.explain}>{dialog.category.productCount
        ? `${dialog.category.productCount} ${dialog.category.productCount === 1 ? "product uses" : "products use"} this category. Nothing is deleted and they stay in the catalogue, but alternative-medicine suggestions are hidden for them and they cannot be edited until you choose an active category.`
        : "No products use this category. Nothing is deleted."} Pharmacies will not be able to choose it for new products. You can activate it again at any time.</p>
      {formError && <p className={styles.formError} role="alert">{formError}</p>}
      <footer><button className={styles.secondary} onClick={closeDialog} type="button">Cancel</button><button className={styles.danger} disabled={saving} onClick={() => void apply("PATCH", { id: dialog.category.id, status: "inactive" }, `“${dialog.category.name}” deactivated.`)} type="button">{saving ? "Saving…" : "Deactivate"}</button></footer>
    </Modal>}
  </div>;
}
