"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, ArrowDownLeft, ArrowLeft, ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, Eye, ListOrdered, RefreshCw, Search, Store as StoreIcon,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { pageList } from "./admin-registration-list";
import type { StoreLedger, StoreLedgerDirectory } from "../lib/admin-store-ledgers";
import shared from "./admin-registrations.module.css";
import styles from "./admin-ledgers.module.css";

type Dates = { dateFrom: string; dateTo: string };

const money = (paise: number) => `${paise < 0 ? "−" : ""}₹${(Math.abs(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dayLabel = (day: string) => (day ? new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const ACRONYMS: Record<string, string> = { gst: "GST", cgst: "CGST", sgst: "SGST", igst: "IGST", cod: "COD", mdr: "MDR", pos: "POS" };
/** Card figures leave off ".00" so large totals fit. */
const cardMoney = (paise: number) => money(paise).replace(/\.00$/, "");
/** `CGST_PAYABLE` → "CGST payable", `offline_sale` → "Offline sale". */
export function ledgerWords(code: string) {
  if (code === "offline_sale") return "Counter sale";
  const words = code.toLowerCase().split("_").filter(Boolean).map((word) => ACRONYMS[word] ?? word).join(" ");
  return words ? words[0]!.toUpperCase() + words.slice(1) : "—";
}

export function Pager({ page, totalPages, total, pageSize, noun, busy, onPage }: { page: number; totalPages: number; total: number; pageSize: number; noun: string; busy: boolean; onPage: (page: number) => void }) {
  return <div className={shared.pager}>
    <p>Showing {total ? (page - 1) * pageSize + 1 : 0} – {Math.min(total, page * pageSize)} of {total.toLocaleString("en-IN")} {noun}</p>
    <nav aria-label="Pages">
      <button aria-label="Previous page" disabled={page <= 1 || busy} onClick={() => onPage(page - 1)} type="button"><ChevronLeft size={17} /></button>
      {pageList(page, totalPages).map((item, index) => item === "gap"
        ? <span key={`gap-${index}`}>…</span>
        : <button aria-current={item === page ? "page" : undefined} key={item} onClick={() => onPage(item)} type="button">{item}</button>)}
      <button aria-label="Next page" disabled={page >= totalPages || busy} onClick={() => onPage(page + 1)} type="button"><ChevronRight size={17} /></button>
    </nav>
  </div>;
}

function Failure({ message, retry }: { message: string; retry: () => void }) {
  return <div className={shared.error} role="alert"><AlertTriangle size={18} /><span>{message}</span><button onClick={retry} type="button"><RefreshCw size={14} /> Try again</button></div>;
}

/** Loads one store's ledger; `null` store id means nothing is chosen. */
function useLedger(storeId: number | null, dates: Dates, account: string, page: number, pageSize: number) {
  const [ledger, setLedger] = useState<StoreLedger | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);
  const load = useCallback(async () => {
    if (storeId === null) return;
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (dates.dateFrom) parameters.set("dateFrom", dates.dateFrom);
    if (dates.dateTo) parameters.set("dateTo", dates.dateTo);
    if (account) parameters.set("account", account);
    try {
      const response = await authenticatedFetch(`/api/admin/store-ledgers/${storeId}?${parameters}`, { cache: "no-store" });
      const next = await response.json() as StoreLedger & { error?: string };
      if (!response.ok) throw new Error(next.error || "This ledger could not be loaded");
      if (request === latest.current) setLedger(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "This ledger could not be loaded"); setLedger(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [account, dates.dateFrom, dates.dateTo, page, pageSize, storeId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  // Never show one store's figures under another store's name.
  return { ledger: ledger && ledger.store.storeId === storeId ? ledger : null, error, loading, load };
}

function Totals({ totals }: { totals: StoreLedger["totals"] }) {
  return <div className={styles.totals}>
    <div><small>Entries</small><strong>{totals.entries.toLocaleString("en-IN")}</strong></div>
    <div className={styles.debitBox}><small>Total debits</small><strong>{money(totals.debitPaise)}</strong></div>
    <div className={styles.creditBox}><small>Total credits</small><strong>{money(totals.creditPaise)}</strong></div>
  </div>;
}

function Accounts({ accounts }: { accounts: StoreLedger["accounts"] }) {
  return <table className={styles.mini}>
    <thead><tr><th>Account</th><th>Debit</th><th>Credit</th><th>Net</th></tr></thead>
    <tbody>{accounts.map((row) => <tr key={row.accountCode}>
      <td>{ledgerWords(row.accountCode)}</td><td>{money(row.debitPaise)}</td><td>{money(row.creditPaise)}</td>
      <td><strong>{money(Math.abs(row.netPaise))}</strong>{row.netPaise ? ` ${row.netPaise > 0 ? "Dr" : "Cr"}` : ""}</td>
    </tr>)}</tbody>
  </table>;
}

function FullLedger({ storeId, dates, onDates, onBack }: { storeId: number; dates: Dates; onDates: (dates: Dates) => void; onBack: () => void }) {
  const [account, setAccount] = useState("");
  const [page, setPage] = useState(1);
  const { ledger, error, loading, load } = useLedger(storeId, dates, account, page, 25);
  const [accounts, setAccounts] = useState<string[]>([]);
  // The account list comes from the loaded ledger and stays while one account is shown.
  const codes = ledger?.accounts.map((row) => row.accountCode) ?? [];
  if (codes.length && codes.join() !== accounts.join()) setAccounts(codes);
  const change = (next: Dates) => { onDates(next); setPage(1); };

  return <>
    <button className={styles.back} onClick={onBack} type="button"><ArrowLeft size={16} /> All stores</button>
    <header><h1>{ledger?.store.name ?? "Store ledger"}</h1><p>{ledger?.store.location ? `${ledger.store.location} · ` : ""}Every recorded ledger entry, newest first.</p></header>
    <div className={styles.fullFilters}>
      <label className={shared.field}><span>Account</span><select onChange={(event) => { setAccount(event.target.value); setPage(1); }} value={account}><option value="">All accounts</option>{accounts.map((code) => <option key={code} value={code}>{ledgerWords(code)}</option>)}</select></label>
      <label className={shared.field}><span>From</span><input max={dates.dateTo || undefined} onChange={(event) => change({ ...dates, dateFrom: event.target.value })} type="date" value={dates.dateFrom} /></label>
      <label className={shared.field}><span>To</span><input min={dates.dateFrom || undefined} onChange={(event) => change({ ...dates, dateTo: event.target.value })} type="date" value={dates.dateTo} /></label>
      <button className={shared.reset} disabled={!account && !dates.dateFrom && !dates.dateTo} onClick={() => { setAccount(""); change({ dateFrom: "", dateTo: "" }); }} type="button">Reset</button>
    </div>
    {error ? <Failure message={error} retry={() => void load()} /> : !ledger ? <p className={shared.message} role="status">Loading ledger…</p> : <>
      <Totals totals={ledger.totals} />
      {ledger.accounts.length > 0 && <section className={styles.card}><h2>Balances by account</h2><Accounts accounts={ledger.accounts} /><p className={styles.hint}>For the period shown, from recorded entries only. There are no opening balances.</p></section>}
      <section aria-busy={loading} className={styles.card}>
        <h2>{account ? `${ledgerWords(account)} entries` : "All entries"}</h2>
        {ledger.entries.length === 0 ? <p className={shared.message}>{dates.dateFrom || dates.dateTo ? "No entries in this period." : "This store has no ledger entries yet."}</p> : <>
          <div className={styles.tableBox}><table className={`${styles.table} ${loading ? shared.refreshing : ""}`}>
            <thead><tr><th>Date</th><th>Type</th><th>Account</th><th>Description / reference</th><th className={styles.number}>Debit</th><th className={styles.number}>Credit</th>{account ? <th className={styles.number}>Running total</th> : null}</tr></thead>
            <tbody>{ledger.entries.map((entry) => <tr key={entry.id}>
              <td data-label="Date">{dayLabel(entry.date)}</td>
              <td data-label="Type"><span className={`${shared.pill} ${shared.purplePill}`}>{ledgerWords(entry.referenceType)}</span></td>
              <td data-label="Account">{ledgerWords(entry.accountCode)}</td>
              <td data-label="Description"><span>{entry.description}{entry.referenceId ? <small>Ref #{entry.referenceId}</small> : null}</span></td>
              <td className={styles.number} data-label="Debit">{entry.debitPaise ? money(entry.debitPaise) : "—"}</td>
              <td className={styles.number} data-label="Credit">{entry.creditPaise ? money(entry.creditPaise) : "—"}</td>
              {account ? <td className={styles.number} data-label="Running total">{money(Math.abs(entry.runningPaise ?? 0))}{entry.runningPaise ? ` ${entry.runningPaise > 0 ? "Dr" : "Cr"}` : ""}</td> : null}
            </tr>)}</tbody>
          </table></div>
          <Pager busy={loading} noun="entries" onPage={setPage} {...ledger.pagination} />
          {account ? <p className={styles.hint}>Running total adds up this account from its first recorded entry. Dr means debits exceed credits; Cr the reverse.</p> : <p className={styles.hint}>Choose one account to see its running total.</p>}
        </>}
      </section>
    </>}
  </>;
}

export function AdminStoreLedgers({ onHome }: { onHome: () => void }) {
  const [directory, setDirectory] = useState<StoreLedgerDirectory | null>(null);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [store, setStore] = useState("");
  const [dates, setDates] = useState<Dates>({ dateFrom: "", dateTo: "" });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const latest = useRef(0);

  useEffect(() => {
    if (typed === query) return;
    const timer = window.setTimeout(() => { setQuery(typed); setPage(1); }, 350);
    return () => window.clearTimeout(timer);
  }, [query, typed]);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true); setError("");
    const parameters = new URLSearchParams({ page: String(page), pageSize: "25" });
    if (query.trim()) parameters.set("q", query.trim());
    if (store !== "") parameters.set("store", store);
    if (dates.dateFrom) parameters.set("dateFrom", dates.dateFrom);
    if (dates.dateTo) parameters.set("dateTo", dates.dateTo);
    try {
      const response = await authenticatedFetch(`/api/admin/store-ledgers?${parameters}`, { cache: "no-store" });
      const next = await response.json() as StoreLedgerDirectory & { error?: string };
      if (!response.ok) throw new Error(next.error || "Store ledgers could not be loaded");
      if (request === latest.current) setDirectory(next);
    } catch (reason) {
      if (request === latest.current) { setError(reason instanceof Error ? reason.message : "Store ledgers could not be loaded"); setDirectory(null); }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [dates, page, query, store]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // The side panel follows the chosen store, or the first one listed.
  const selected = directory?.stores.find((row) => row.storeId === chosen)?.storeId ?? directory?.stores[0]?.storeId ?? null;
  const side = useLedger(full ? null : selected, dates, "", 1, 5);

  const filtered = Boolean(typed || store !== "" || dates.dateFrom || dates.dateTo);
  const reset = () => { setTyped(""); setQuery(""); setStore(""); setDates({ dateFrom: "", dateTo: "" }); setPage(1); setChosen(null); };
  const period = (next: Dates) => { setDates(next); setPage(1); };
  const openFull = (storeId: number) => { setChosen(storeId); setFull(true); window.scrollTo({ top: 0 }); };

  const breadcrumb = <nav aria-label="Breadcrumb" className={shared.breadcrumb}>
    <button onClick={onHome} type="button">Dashboard</button><ChevronRight size={15} />
    {full ? <><button onClick={() => setFull(false)} type="button">Store Ledgers</button><ChevronRight size={15} /><span aria-current="page">Full ledger</span></> : <span aria-current="page">Store Ledgers</span>}
  </nav>;

  if (full && chosen !== null) {
    return <div className={shared.screen}>{breadcrumb}<FullLedger dates={dates} onBack={() => setFull(false)} onDates={period} storeId={chosen} /></div>;
  }

  const summary = directory?.summary;
  const cards = [
    ["blue", "Total Stores", summary ? summary.stores.toLocaleString("en-IN") : "—", StoreIcon, summary ? `${summary.storesWithEntries} with ledger entries` : ""],
    ["purple", "Ledger Entries", summary ? summary.entries.toLocaleString("en-IN") : "—", ListOrdered, ""],
    ["green", "Total Debits", summary ? cardMoney(summary.debitPaise) : "—", ArrowUpRight, ""],
    ["amber", "Total Credits", summary ? cardMoney(summary.creditPaise) : "—", ArrowDownLeft, summary && summary.debitPaise !== summary.creditPaise ? "Does not match debits" : summary ? "Matches debits" : ""],
  ] as const;
  const ledger = side.ledger;

  return <div className={shared.screen}>
    {breadcrumb}
    <header><h1>Store Ledgers</h1><p>View store-wise ledger transactions and account information.</p></header>

    <div className={`${shared.cards} ${styles.moneyCards}`}>
      {cards.map(([tone, label, value, Icon, note]) => <article className={tone === "purple" ? styles.purple : shared[tone]} key={label}>
        <span><Icon size={28} /></span>
        <div><strong>{value}</strong><p>{label}</p>{note ? <small>{note}</small> : null}</div>
      </article>)}
    </div>

    <form className={styles.filters} onSubmit={(event) => { event.preventDefault(); setQuery(typed); setPage(1); }} role="search">
      <label className={`${shared.search} ${styles.search}`}><Search size={18} /><input aria-label="Search stores" maxLength={100} onChange={(event) => setTyped(event.target.value)} placeholder="Search store by name or contact..." value={typed} /></label>
      <label className={shared.field}><span>Store</span><select onChange={(event) => { setStore(event.target.value); setPage(1); setChosen(null); }} value={store}><option value="">All Stores</option>{directory?.options.map((row) => <option key={row.storeId} value={row.storeId}>{row.name}</option>)}</select></label>
      <label className={shared.field}><span>Period from</span><input max={dates.dateTo || undefined} onChange={(event) => period({ ...dates, dateFrom: event.target.value })} type="date" value={dates.dateFrom} /></label>
      <label className={shared.field}><span>Period to</span><input min={dates.dateFrom || undefined} onChange={(event) => period({ ...dates, dateTo: event.target.value })} type="date" value={dates.dateTo} /></label>
      <button className={shared.reset} disabled={!filtered} onClick={reset} type="button">Reset</button>
    </form>

    {error ? <Failure message={error} retry={() => void load()} />
      : !directory ? <p className={shared.message} role="status">Loading store ledgers…</p>
      : directory.stores.length === 0 ? <div className={shared.message}><p>{filtered ? "No stores match these filters." : "No stores are registered yet."}</p>{filtered ? <button className={shared.reset} onClick={reset} type="button">Reset filters</button> : null}</div>
      : <div className={styles.split}>
        <section aria-busy={loading} className={`${styles.card} ${styles.list}`}>
          <table className={`${styles.table} ${styles.directory} ${loading ? shared.refreshing : ""}`}>
            <thead><tr><th>Store Name</th><th className={styles.number}>Entries</th><th className={styles.number}>Debits</th><th className={styles.number}>Credits</th><th>Last entry</th><th>Actions</th></tr></thead>
            <tbody>{directory.stores.map((row) => <tr className={row.storeId === selected ? styles.selected : ""} key={row.storeId}>
              <td data-label="Store"><button className={styles.name} onClick={() => setChosen(row.storeId)} type="button"><span className={styles.storeIcon}><StoreIcon size={18} /></span><strong>{row.name}</strong></button></td>
              <td className={styles.number} data-label="Entries">{row.entries.toLocaleString("en-IN")}</td>
              <td className={styles.number} data-label="Debits">{row.entries ? money(row.debitPaise) : "—"}</td>
              <td className={styles.number} data-label="Credits">{row.entries ? money(row.creditPaise) : "—"}</td>
              <td data-label="Last entry">{row.entries ? dayLabel(row.lastEntry) : "No entries"}</td>
              <td data-label="Actions"><button aria-label={`Open the ledger for ${row.name}`} className={styles.eye} onClick={() => openFull(row.storeId)} title="Open full ledger" type="button"><Eye size={18} /></button></td>
            </tr>)}</tbody>
          </table>
          <Pager busy={loading} noun="stores" onPage={setPage} {...directory.pagination} />
        </section>

        <aside aria-label="Selected store" className={`${styles.card} ${styles.side}`}>
          {side.error ? <Failure message={side.error} retry={() => void side.load()} /> : !ledger ? <p className={shared.message} role="status">Loading ledger…</p> : <>
            <div className={styles.sideHead}>
              <span className={styles.storeIcon}><StoreIcon size={20} /></span>
              <div><h2>{ledger.store.name}</h2><p>{ledger.store.location || (ledger.store.storeId ? "Town not recorded" : "Entries not tied to a store")}</p></div>
              <button className={styles.outline} onClick={() => openFull(ledger.store.storeId)} type="button">View Full Ledger <ArrowRight size={15} /></button>
            </div>
            {ledger.totals.entries === 0 ? <p className={shared.message}>{dates.dateFrom || dates.dateTo ? "No entries in this period." : "This store has no ledger entries yet."}</p> : <>
              <Totals totals={ledger.totals} />
              <h3>Balances by account</h3>
              <Accounts accounts={ledger.accounts} />
              <div className={styles.recentHead}><h3>Recent Transactions</h3><button onClick={() => openFull(ledger.store.storeId)} type="button">View All <ArrowRight size={15} /></button></div>
              <ul className={styles.recent}>{ledger.entries.map((entry) => <li key={entry.id}>
                <div><strong>{ledgerWords(entry.accountCode)}</strong><small>{dayLabel(entry.date)} · {ledgerWords(entry.referenceType)}</small></div>
                <span className={entry.debitPaise ? styles.dr : styles.cr}>{money(entry.debitPaise || entry.creditPaise)} {entry.debitPaise ? "Dr" : "Cr"}</span>
              </li>)}</ul>
            </>}
          </>}
        </aside>
      </div>}
  </div>;
}
