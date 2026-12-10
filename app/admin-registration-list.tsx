"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Eye, MapPin, MoreVertical, RefreshCw, Search, Store, UsersRound, XCircle,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { AdminRegistrationDetailPanel } from "./admin-registration-detail-panel";
import { indiaDateTime } from "../lib/india-time";
import styles from "./admin-registrations.module.css";

export type RegistrationRole = "all" | "vendor" | "customer" | "delivery" | "admin";

type Registration = {
  profileId: number; role: string; name: string; email: string; phone: string; businessName: string;
  registeredAt: string; location: string; state: string; label: string; tone: string;
};
type Payload = {
  registrations: Registration[];
  tabs: { all: number; vendors: number; customers: number };
  summary: Record<string, number>;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  error?: string;
};

const PAGE_SIZE = 25;
const TYPE_LABELS: Record<string, string> = { vendor: "Vendor", customer: "Customer", delivery: "Delivery", admin: "Admin" };
const PHARMACY_STATUSES = [["approved", "Approved"], ["pending", "Pending review"], ["rejected", "Rejected"], ["incomplete", "Incomplete"]];
const ACCOUNT_STATUSES = [["active", "Active"], ["unverified", "Unverified"]];
const BLOCKED_STATUSES = [["suspended", "Suspended"], ["inactive", "Inactive"]];

function statusOptions(role: RegistrationRole) {
  if (role === "vendor") return [...PHARMACY_STATUSES, ...BLOCKED_STATUSES];
  if (role === "all") return [...PHARMACY_STATUSES, ...ACCOUNT_STATUSES, ...BLOCKED_STATUSES];
  return [...ACCOUNT_STATUSES, ...BLOCKED_STATUSES];
}

/** 1 2 3 4 5 … 26, always keeping the first, last and neighbouring pages. */
export function pageList(page: number, total: number): (number | "gap")[] {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const from = Math.max(2, Math.min(page - 1, total - 4));
  const to = Math.min(total - 1, Math.max(page + 1, 5));
  return [1, ...(from > 2 ? ["gap" as const] : []), ...Array.from({ length: to - from + 1 }, (_, index) => from + index), ...(to < total - 1 ? ["gap" as const] : []), total];
}

export function AdminRegistrationList({ initialQuery = "", role, onRoleChange, onOpenStore, onHome, onChanged }: {
  initialQuery?: string;
  role: RegistrationRole;
  onRoleChange: (role: RegistrationRole) => void;
  onOpenStore: (businessName: string) => void;
  onHome: () => void;
  /** Called after a verification decision, so counts elsewhere can refresh. */
  onChanged?: () => void;
}) {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [typed, setTyped] = useState({ query: initialQuery, location: "" });
  const [filters, setFilters] = useState({ query: initialQuery, location: "" });
  const [status, setStatus] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [menu, setMenu] = useState<number | null>(null);
  const latest = useRef(0);

  // A status that belongs to one account type must not stay selected on another.
  const [shownRole, setShownRole] = useState(role);
  if (shownRole !== role) {
    setShownRole(role);
    setPage(1);
    if (status !== "all" && !statusOptions(role).some(([value]) => value === status)) setStatus("all");
  }

  // Wait for typing to pause before searching.
  useEffect(() => {
    if (typed.query === filters.query && typed.location === filters.location) return;
    const timer = window.setTimeout(() => { setFilters(typed); setPage(1); }, 350);
    return () => window.clearTimeout(timer);
  }, [filters, typed]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = new URLSearchParams({ role, state: status, page: String(page), pageSize: String(PAGE_SIZE) });
    if (filters.query.trim()) parameters.set("q", filters.query.trim());
    if (filters.location.trim()) parameters.set("location", filters.location.trim());
    if (dateFrom) parameters.set("dateFrom", dateFrom);
    if (dateTo) parameters.set("dateTo", dateTo);
    try {
      const response = await authenticatedFetch(`/api/admin/registrations?${parameters}`, { cache: "no-store" });
      const next = await response.json() as Payload;
      if (!response.ok) throw new Error(next.error || "Registrations could not be loaded");
      if (request === latest.current) setPayload(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "Registrations could not be loaded"); setPayload(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [dateFrom, dateTo, filters, page, role, status]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    if (menu === null) return;
    const close = (event: Event) => { if (event.type === "keydown" ? (event as KeyboardEvent).key === "Escape" : !(event.target as Element).closest?.("[data-row-menu]")) setMenu(null); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [menu]);

  const filtered = Boolean(typed.query || typed.location || status !== "all" || dateFrom || dateTo || role !== "all");
  const reset = () => {
    setTyped({ query: "", location: "" }); setFilters({ query: "", location: "" });
    setStatus("all"); setDateFrom(""); setDateTo(""); setPage(1);
    if (role !== "all") onRoleChange("all");
  };

  const summary = payload?.summary ?? {};
  const customerView = role === "customer" || role === "delivery" || role === "admin";
  const cards = customerView
    ? [["blue", "Total Registrations", summary.total, UsersRound, ""], ["green", "Active", summary.active, CheckCircle2, ""], ["amber", "Unverified", summary.unverified, Clock3, "Email or phone not verified"], ["red", "Suspended or Inactive", (summary.suspended ?? 0) + (summary.inactive ?? 0), XCircle, ""]] as const
    : [["blue", "Total Registrations", summary.total, UsersRound, ""], ["green", "Approved", summary.approved, CheckCircle2, role === "all" ? "Pharmacies" : ""], ["amber", "Pending Review", summary.pending, Clock3, role === "all" ? "Pharmacies" : ""], ["red", "Rejected", summary.rejected, XCircle, role === "all" ? "Pharmacies" : ""]] as const;

  const pagination = payload?.pagination;
  const first = pagination && pagination.total ? (pagination.page - 1) * pagination.pageSize + 1 : 0;
  const last = pagination ? Math.min(pagination.total, pagination.page * pagination.pageSize) : 0;
  const tabs = [["all", "All Registrations", payload?.tabs.all, null], ["vendor", "Vendors", payload?.tabs.vendors, Store], ["customer", "Customers", payload?.tabs.customers, UsersRound]] as const;

  return <div className={styles.screen}>
    <nav aria-label="Breadcrumb" className={styles.breadcrumb}>
      <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} /><span aria-current="page">Registrations</span>
    </nav>
    <header><h1>Registrations</h1><p>Manage vendor and customer registrations, verification and approval.</p></header>

    <div aria-label="Registration category" className={styles.tabs} role="group">
      {tabs.map(([key, label, count, Icon]) => <button aria-pressed={role === key} key={key} onClick={() => onRoleChange(key)} type="button">
        {Icon ? <Icon size={18} /> : null}{label}{count === undefined ? "" : ` (${count.toLocaleString("en-IN")})`}
      </button>)}
    </div>

    <div className={styles.cards}>
      {cards.map(([tone, label, value, Icon, note]) => <article className={styles[tone]} key={label}>
        <span><Icon size={28} /></span>
        <div><strong>{payload ? Number(value ?? 0).toLocaleString("en-IN") : "—"}</strong><p>{label}</p>{note ? <small>{note}</small> : null}</div>
      </article>)}
    </div>

    <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); setFilters(typed); setPage(1); }} role="search">
      <label className={styles.search}><Search size={18} /><input aria-label="Search by name, email or phone" maxLength={100} onChange={(event) => setTyped({ ...typed, query: event.target.value })} placeholder="Search name, email or phone..." value={typed.query} /></label>
      <label className={styles.field}><span>Registration Type</span><select onChange={(event) => onRoleChange(event.target.value as RegistrationRole)} value={role}><option value="all">All Types</option>{Object.entries(TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label className={styles.field}><span>Status</span><select onChange={(event) => { setStatus(event.target.value); setPage(1); }} value={status}><option value="all">All Status</option>{statusOptions(role).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label className={styles.field}><span>Location</span><input maxLength={60} onChange={(event) => setTyped({ ...typed, location: event.target.value })} placeholder="All Locations" value={typed.location} /></label>
      <div className={styles.dates}>
        <label className={styles.field}><span>Registered From</span><input max={dateTo || undefined} onChange={(event) => { setDateFrom(event.target.value); setPage(1); }} type="date" value={dateFrom} /></label>
        <label className={styles.field}><span>Registered To</span><input min={dateFrom || undefined} onChange={(event) => { setDateTo(event.target.value); setPage(1); }} type="date" value={dateTo} /></label>
      </div>
      <button className={styles.reset} disabled={!filtered} onClick={reset} type="button">Reset</button>
    </form>

    <section aria-busy={loading} className={styles.results}>
      {error ? <div className={styles.error} role="alert"><AlertTriangle size={18} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>
        : !payload ? <p className={styles.message} role="status">Loading registrations…</p>
        : payload.registrations.length === 0 ? <div className={styles.message}><p>{filtered ? "No registrations match these filters." : "No registrations yet."}</p>{filtered ? <button className={styles.reset} onClick={reset} type="button">Reset filters</button> : null}</div>
        : <table className={`${styles.table} ${loading ? styles.refreshing : ""}`}>
          <thead><tr><th>Name</th><th>Type</th><th>Email / Phone</th><th>Location</th><th>Registered On</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{payload.registrations.map((row) => {
            const name = row.businessName || row.name || "Name pending";
            return <tr key={row.profileId}>
              <td data-label="Name"><strong>{name}</strong>{row.businessName && row.name ? <small>{row.name}</small> : null}</td>
              <td data-label="Type"><span className={`${styles.pill} ${row.role === "customer" ? styles.purplePill : row.role === "vendor" ? styles.greenPill : styles.greyPill}`}>{TYPE_LABELS[row.role] ?? row.role}</span></td>
              <td data-label="Email / Phone"><span>{row.email || "No email"}</span><span>{row.phone || "No phone"}</span></td>
              <td data-label="Location"><span className={styles.place}>{row.location ? <><MapPin size={16} />{row.location}</> : "—"}</span></td>
              <td data-label="Registered On">{indiaDateTime(row.registeredAt)}</td>
              <td data-label="Status"><span className={`${styles.pill} ${styles[`${row.tone}Pill`]}`}>{row.label}</span></td>
              <td data-label="Actions"><div className={styles.actions} data-row-menu>
                <button aria-label={`View ${name}`} onClick={() => setOpen(row.profileId)} title="View details" type="button"><Eye size={18} /></button>
                {row.role === "vendor" ? <>
                  <button aria-expanded={menu === row.profileId} aria-label={`More actions for ${name}`} onClick={() => setMenu(menu === row.profileId ? null : row.profileId)} type="button"><MoreVertical size={18} /></button>
                  {menu === row.profileId && <div className={styles.menu} role="menu">
                    <button onClick={() => { setMenu(null); setOpen(row.profileId); }} role="menuitem" type="button">{row.state === "pending" ? "Review registration" : "Licence and pharmacist"}</button>
                    {row.businessName ? <button onClick={() => onOpenStore(row.businessName)} role="menuitem" type="button">Show in Registered Stores</button> : null}
                  </div>}
                </> : <span className={styles.noMenu} />}
              </div></td>
            </tr>;
          })}</tbody>
        </table>}

      {!error && pagination && pagination.total > 0 && <div className={styles.pager}>
        <p>Showing {first.toLocaleString("en-IN")} – {last.toLocaleString("en-IN")} of {pagination.total.toLocaleString("en-IN")} registrations</p>
        <nav aria-label="Pages">
          <button aria-label="Previous page" disabled={pagination.page <= 1 || loading} onClick={() => setPage(pagination.page - 1)} type="button"><ChevronLeft size={17} /></button>
          {pageList(pagination.page, pagination.totalPages).map((item, index) => item === "gap"
            ? <span key={`gap-${index}`}>…</span>
            : <button aria-current={item === pagination.page ? "page" : undefined} key={item} onClick={() => setPage(item)} type="button">{item}</button>)}
          <button aria-label="Next page" disabled={pagination.page >= pagination.totalPages || loading} onClick={() => setPage(pagination.page + 1)} type="button"><ChevronRight size={17} /></button>
        </nav>
      </div>}
    </section>

    {open !== null && <AdminRegistrationDetailPanel onChanged={() => { void load(); onChanged?.(); }} onClose={() => setOpen(null)} profileId={open} />}
  </div>;
}
