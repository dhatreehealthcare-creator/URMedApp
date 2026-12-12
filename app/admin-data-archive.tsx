"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldCheck } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./admin-screens.module.css";

type RecoveryPayload = {
  counts: { products: number; customers: number; categories: number; manufacturers: number };
  audit: Array<{ entity: string; sourceRows: number; importedRows: number; rejectedRows: number; notes: string }>;
  customers: Array<{ legacyId: number; name: string; email: string; mobile: string; registeredAt: string | null }>;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  identityPolicy: {
    credentialAuthority: "supabase_auth";
    liveProfileAuthority: "account_profiles";
    recoveredCustomerClassification: "admin_only_reference";
    recoveredCustomersCanAuthenticate: false;
    automaticLinking: false;
    linkingStatus: "not_implemented";
  };
  security: { legacyPasswordsImported: boolean; recoveredRecordsCanAuthenticate: boolean; customerAccess: string; automaticLinking: boolean };
};


type ArchitecturePayload = {
  totals: { tables: number; views: number; safeguards: number; modulesReady: number; modules: number };
  modules: Array<{ name: string; ready: boolean; readyObjects: number; totalObjects: number; objects: readonly string[] }>;
  preservedData: { products: number; verifiedCustomers: number; legacyPasswordsImported: boolean };
  phase: string;
};

const number = (value: number) => value.toLocaleString("en-IN");

function OldCustomerRecords() {
  const [data, setData] = useState<RecoveryPayload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const load = useCallback(async (nextPage: number, nextSearch: string) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ page: String(nextPage), pageSize: "20" });
      if (nextSearch.trim()) params.set("q", nextSearch.trim());
      const response = await authenticatedFetch(`/api/admin/recovery?${params}`, { cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 401 ? "Sign in as an administrator to see the old records." : "The old records are not available right now.");
      setData(await response.json() as RecoveryPayload);
      setPage(nextPage);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The old records are not available right now.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(1, "");
  }, [load]);

  return <section className={styles.screen}>
    <div className={styles.top}>
      <div><h2>Old customer records</h2><p>These came from the February 2025 backup. They are for reference only: those customers cannot sign in with them and are not linked to any live account.</p></div>
      <button className={styles.secondary} onClick={() => void load(page, search)} type="button"><RefreshCw size={15} /> Refresh</button>
    </div>
    {loading && <div className={styles.empty}>Loading…</div>}
    {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={16} /><span>{error}</span></div>}
    {data && <>
      <div className={styles.metrics}>
        <div className={styles.metric}><span>Medicines saved</span><strong>{number(data.counts.products)}</strong></div>
        <div className={styles.metric}><span>Old customers</span><strong>{number(data.counts.customers)}</strong></div>
        <div className={styles.metric}><span>Manufacturers</span><strong>{number(data.counts.manufacturers)}</strong></div>
        <div className={styles.metric}><span>Categories</span><strong>{number(data.counts.categories)}</strong></div>
      </div>
      <form className={styles.row} onSubmit={(event) => { event.preventDefault(); void load(1, search); }}>
        <label className={`${styles.field} ${styles.grow}`}><span className="sr-only">Search old customers</span><input onChange={(event) => setSearch(event.target.value)} placeholder="Search by name, email or mobile" value={search} /></label>
        <button className={styles.secondary} type="submit">Search</button>
      </form>
      <ul className={styles.list}>{data.customers.map((customer) => <li className={styles.card} key={customer.legacyId}>
        <strong>{customer.name}</strong>
        <span className={styles.sub}>{customer.email} · {customer.mobile}</span>
        <span className={styles.sub}>Registered {customer.registeredAt?.slice(0, 10) || "date unknown"} · no live account</span>
      </li>)}</ul>
      <div className={styles.pager}>
        <button className={styles.secondary} disabled={data.pagination.page <= 1} onClick={() => void load(data.pagination.page - 1, search)} type="button">Previous</button>
        <span>Page {data.pagination.page} of {data.pagination.totalPages} · {data.pagination.total} records</span>
        <button className={styles.secondary} disabled={data.pagination.page >= data.pagination.totalPages} onClick={() => void load(data.pagination.page + 1, search)} type="button">Next</button>
      </div>
      <details className={styles.fold}>
        <summary>Import history</summary>
        <div className={styles.foldBody}>
          <ul className={styles.list}>{data.audit.map((row) => <li className={styles.card} key={row.entity}>
            <div className={styles.cardHead}><strong>{row.entity}</strong><span className={`${styles.pill} ${row.rejectedRows ? styles.amber : styles.green}`}>{number(row.importedRows)} imported</span></div>
            <span className={styles.sub}>{number(row.sourceRows)} in the backup · {number(row.rejectedRows)} left out</span>
            {row.notes && <span className={styles.sub}>{row.notes}</span>}
          </li>)}</ul>
        </div>
      </details>
    </>}
  </section>;
}

function DataFoundation() {
  const [data, setData] = useState<ArchitecturePayload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authenticatedFetch("/api/admin/architecture", { cache: "no-store" });
      const payload = await response.json() as ArchitecturePayload & { error?: string };
      if (!response.ok) throw new Error(payload.error || "The database check is not available right now.");
      setData(payload);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The database check is not available right now.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, []);
  return <section className={styles.screen}>
    <div className={styles.top}>
      <div><h2>Data and archive</h2><p>A health check of the database, and the old records kept for reference.</p></div>
      <button className={styles.secondary} onClick={() => void load()} type="button"><RefreshCw size={15} /> Check again</button>
    </div>
    {loading && <div className={styles.empty}>Checking the database…</div>}
    {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={16} /><span>{error}</span></div>}
    {data && <>
      <div className={styles.metrics}>
        <div className={styles.metric}><span>Data tables</span><strong>{data.totals.tables}</strong></div>
        <div className={styles.metric}><span>Safety views</span><strong>{data.totals.views}</strong></div>
        <div className={styles.metric}><span>Locked safeguards</span><strong>{data.totals.safeguards}</strong></div>
        <div className={styles.metric}><span>Parts ready</span><strong>{data.totals.modulesReady}/{data.totals.modules}</strong></div>
      </div>
      <div className={`${styles.notice} ${styles.noticeOk}`}><ShieldCheck size={18} /><span>Nothing was lost: {number(data.preservedData.products)} medicines and {data.preservedData.verifiedCustomers} verified customers are still here. Old passwords were never copied.</span></div>
      <details className={styles.fold}>
        <summary>What is checked ({data.modules.length} parts)</summary>
        <div className={styles.foldBody}>
          <ul className={styles.checklist}>{data.modules.map((module) => <li key={module.name}>
            <span className={`${styles.dot} ${module.ready ? styles.dotOk : styles.dotNo}`}>{module.ready ? <CheckCircle2 size={14} /> : "…"}</span>
            <div className={styles.grow}><strong>{module.name}</strong><span className={styles.sub}>{module.readyObjects} of {module.totalObjects} parts are in place</span></div>
            <span className={`${styles.pill} ${module.ready ? styles.green : styles.amber}`}>{module.ready ? "Ready" : "Being built"}</span>
          </li>)}</ul>
        </div>
      </details>
    </>}
  </section>;
}

export function AdminDataArchive() {
  return <div className={styles.stack}><DataFoundation /><OldCustomerRecords /></div>;
}
