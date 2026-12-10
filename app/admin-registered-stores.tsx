"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Eye, List, MapPin, MoreVertical, PauseCircle, Phone, RefreshCw, Search, SlidersHorizontal, Store as StoreIcon,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { AdminRegistrationDetailPanel } from "./admin-registration-detail-panel";
import { pageList } from "./admin-registration-list";
import { AdminStoreMap, type StorePointer } from "./admin-store-map";
import shared from "./admin-registrations.module.css";
import styles from "./admin-stores.module.css";

type Store = {
  vendorId: number; profileId: number | null; businessName: string; ownerName: string; phone: string; email: string; city: string;
  active: boolean; inactiveReason: string; privatePoint: unknown; publicLocation: unknown;
};
type Payload = {
  summary: { total: number; active: number; inactive: number; cities: number };
  cities: string[]; stores: Store[]; points: StorePointer[]; withoutLocation: number; truncated: boolean;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  error?: string;
};

const PAGE_SIZE = 25;
const NO_FILTERS = { state: "all", city: "", homeDelivery: "all", location: "all", status: "all" };

export function AdminRegisteredStores({ initialQuery = "", onHome }: { initialQuery?: string; onHome: () => void }) {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [view, setView] = useState<"list" | "map">("list");
  const [typed, setTyped] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [details, setDetails] = useState<number | null>(null);
  const [menu, setMenu] = useState<number | null>(null);
  const latest = useRef(0);
  const mapBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typed === query) return;
    const timer = window.setTimeout(() => { setQuery(typed); setPage(1); }, 350);
    return () => window.clearTimeout(timer);
  }, [query, typed]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = new URLSearchParams({ state: filters.state, status: filters.status, location: filters.location, homeDelivery: filters.homeDelivery, page: String(page), pageSize: String(PAGE_SIZE) });
    if (query.trim()) parameters.set("q", query.trim());
    if (filters.city) parameters.set("city", filters.city);
    try {
      const response = await authenticatedFetch(`/api/admin/stores/map?${parameters}`, { cache: "no-store" });
      const next = await response.json() as Payload;
      if (!response.ok) throw new Error(next.error || "Stores could not be loaded");
      if (request === latest.current) setPayload(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "Stores could not be loaded"); setPayload(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [filters, page, query]);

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

  const change = (next: Partial<typeof NO_FILTERS>) => { setFilters({ ...filters, ...next }); setPage(1); setSelected(null); };
  const moreCount = [filters.homeDelivery, filters.location, filters.status].filter((value) => value !== "all").length;
  const filtered = Boolean(typed || filters.city || filters.state !== "all" || moreCount);
  const reset = () => { setTyped(""); setQuery(""); setFilters(NO_FILTERS); setPage(1); setSelected(null); };

  const showOnMap = (vendorId: number) => {
    setSelected(vendorId); setMenu(null);
    // On narrow screens the list has no side map, so switch to the map.
    if (!mapBox.current || mapBox.current.offsetParent === null) setView("map");
  };
  const openDetails = (profileId: number | null) => { setMenu(null); if (profileId) setDetails(profileId); };

  const summary = payload?.summary;
  const cards = [
    ["blue", "Total Stores", summary?.total, StoreIcon, ""],
    ["green", "Active Stores", summary?.active, CheckCircle2, "Can serve customers"],
    ["amber", "Inactive Stores", summary?.inactive, PauseCircle, "Pending, suspended or lapsed"],
    ["purple", "Cities / Locations", summary?.cities, MapPin, ""],
  ] as const;
  const pagination = payload?.pagination;
  const first = pagination && pagination.total ? (pagination.page - 1) * pagination.pageSize + 1 : 0;
  const last = pagination ? Math.min(pagination.total, pagination.page * pagination.pageSize) : 0;

  const map = payload && <AdminStoreMap onOpen={(store) => openDetails(store.profileId)} onSelect={setSelected} points={payload.points} selectedId={selected} tall={view === "map"} />;
  const missing = payload && payload.withoutLocation > 0 && <p className={styles.note}>
    {payload.withoutLocation} of {payload.pagination.total} {payload.pagination.total === 1 ? "store" : "stores"} {payload.withoutLocation === 1 ? "has no map location and appears" : "have no map location and appear"} only in the list.
  </p>;

  return <div className={shared.screen}>
    <nav aria-label="Breadcrumb" className={shared.breadcrumb}>
      <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} /><span aria-current="page">Registered Stores</span>
    </nav>
    <header><h1>Registered Stores</h1><p>View and manage registered pharmacy stores by location.</p></header>

    <div className={shared.cards}>
      {cards.map(([tone, label, value, Icon, note]) => <article className={tone === "purple" ? styles.purple : shared[tone]} key={label}>
        <span><Icon size={28} /></span>
        <div><strong>{value === undefined ? "—" : value.toLocaleString("en-IN")}</strong><p>{label}</p>{note ? <small>{note}</small> : null}</div>
      </article>)}
    </div>

    <section aria-busy={loading} className={styles.card}>
      <div aria-label="View" className={styles.views} role="group">
        <button aria-pressed={view === "list"} onClick={() => setView("list")} type="button"><List size={18} /> List View</button>
        <button aria-pressed={view === "map"} onClick={() => setView("map")} type="button"><MapPin size={18} /> Map View</button>
      </div>

      <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); setQuery(typed); setPage(1); }} role="search">
        <label className={`${shared.search} ${styles.search}`}><Search size={18} /><input aria-label="Search stores" maxLength={100} onChange={(event) => setTyped(event.target.value)} placeholder="Search store, location or contact..." value={typed} /></label>
        <label className={shared.field}><span>Status</span><select onChange={(event) => change({ state: event.target.value })} value={filters.state}><option value="all">All Status</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
        <label className={shared.field}><span>Location / City</span><select onChange={(event) => change({ city: event.target.value })} value={filters.city}><option value="">All Locations</option>{payload?.cities.map((city) => <option key={city} value={city}>{city}</option>)}{filters.city && !payload?.cities.includes(filters.city) ? <option value={filters.city}>{filters.city}</option> : null}</select></label>
        <button aria-expanded={more} className={styles.more} onClick={() => setMore(!more)} type="button"><SlidersHorizontal size={16} /> More{moreCount ? ` (${moreCount})` : ""}</button>
        <button className={shared.reset} disabled={!filtered} onClick={reset} type="button">Reset</button>
        {more && <div className={styles.extra}>
          <label className={shared.field}><span>Approval</span><select onChange={(event) => change({ status: event.target.value })} value={filters.status}><option value="all">All</option><option value="approved">Approved</option><option value="pending">Pending</option><option value="testing">Testing</option><option value="rejected">Rejected</option><option value="suspended">Suspended</option></select></label>
          <label className={shared.field}><span>Home delivery</span><select onChange={(event) => change({ homeDelivery: event.target.value })} value={filters.homeDelivery}><option value="all">All</option><option value="yes">Enabled</option><option value="no">Disabled</option></select></label>
          <label className={shared.field}><span>Map point</span><select onChange={(event) => change({ location: event.target.value })} value={filters.location}><option value="all">All</option><option value="published">Public point published</option><option value="unpublished">Public point not published</option><option value="private_missing">Private location missing</option></select></label>
        </div>}
      </form>

      {error ? <div className={shared.error} role="alert"><AlertTriangle size={18} /><span>{error}</span><button onClick={() => void load()} type="button"><RefreshCw size={14} /> Try again</button></div>
        : !payload ? <p className={shared.message} role="status">Loading stores…</p>
        : payload.pagination.total === 0 ? <div className={shared.message}><p>{filtered ? "No stores match these filters." : "No stores are registered yet."}</p>{filtered ? <button className={shared.reset} onClick={reset} type="button">Reset filters</button> : null}</div>
        : view === "map" ? <>{map}{missing}</>
        : <div className={styles.split}>
          <div className={styles.listColumn}>
            <table className={`${styles.table} ${loading ? shared.refreshing : ""}`}>
              <thead><tr><th>Store Name</th><th>Location</th><th>Contact</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>{payload.stores.map((store) => {
                const located = Boolean(store.publicLocation || store.privatePoint);
                return <tr className={store.vendorId === selected ? styles.selected : ""} key={store.vendorId}>
                  <td data-label="Store">
                    <button aria-label={`Show ${store.businessName} on the map`} className={styles.name} disabled={!located} onClick={() => showOnMap(store.vendorId)} type="button">
                      <span className={styles.storeIcon}><StoreIcon size={18} /></span><strong>{store.businessName}</strong>
                    </button>
                  </td>
                  <td data-label="Location"><span className={styles.line}><MapPin size={16} />{store.city || "Town not recorded"}</span>{located ? null : <small className={styles.warn}>Map location unavailable</small>}</td>
                  <td data-label="Contact"><span className={styles.line}><Phone size={15} />{store.phone || store.email || "—"}</span></td>
                  <td data-label="Status"><span className={`${shared.pill} ${store.active ? shared.greenPill : shared.redPill}`}>{store.active ? "Active" : "Inactive"}</span>{store.inactiveReason ? <small>{store.inactiveReason}</small> : null}</td>
                  <td data-label="Actions"><div className={shared.actions} data-row-menu>
                    <button aria-label={`View ${store.businessName}`} disabled={!store.profileId} onClick={() => openDetails(store.profileId)} title={store.profileId ? "View details" : "No owner account is linked to this store"} type="button"><Eye size={18} /></button>
                    <button aria-expanded={menu === store.vendorId} aria-label={`More actions for ${store.businessName}`} onClick={() => setMenu(menu === store.vendorId ? null : store.vendorId)} type="button"><MoreVertical size={18} /></button>
                    {menu === store.vendorId && <div className={shared.menu} role="menu">
                      <button disabled={!located} onClick={() => showOnMap(store.vendorId)} role="menuitem" type="button">{located ? "Show on map" : "No map location"}</button>
                      <button disabled={!store.profileId} onClick={() => openDetails(store.profileId)} role="menuitem" type="button">Registration details</button>
                    </div>}
                  </div></td>
                </tr>;
              })}</tbody>
            </table>
            <div className={shared.pager}>
              <p>Showing {first} – {last} of {payload.pagination.total} {payload.pagination.total === 1 ? "store" : "stores"}</p>
              <nav aria-label="Pages">
                <button aria-label="Previous page" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)} type="button"><ChevronLeft size={17} /></button>
                {pageList(payload.pagination.page, payload.pagination.totalPages).map((item, index) => item === "gap"
                  ? <span key={`gap-${index}`}>…</span>
                  : <button aria-current={item === payload.pagination.page ? "page" : undefined} key={item} onClick={() => setPage(item)} type="button">{item}</button>)}
                <button aria-label="Next page" disabled={page >= payload.pagination.totalPages || loading} onClick={() => setPage(page + 1)} type="button"><ChevronRight size={17} /></button>
              </nav>
            </div>
          </div>
          <div className={styles.side} ref={mapBox}>{map}{missing}</div>
        </div>}
      {payload?.truncated && <p className={styles.note}>The map shows the first 500 matches. Narrow the filters to see the rest.</p>}
    </section>

    {details !== null && <AdminRegistrationDetailPanel onChanged={() => void load()} onClose={() => setDetails(null)} profileId={details} />}
  </div>;
}
