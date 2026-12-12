"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./admin-screens.module.css";

type PolicyConfig = {
  maxCodCustodyPaise: number;
  maxRemittanceAgeHours: number;
  autoBlockDispatch: boolean;
};

type RiderCustodyRow = {
  agentId: number;
  agentName: string;
  vehicleNumber: string;
  availabilityStatus: string;
  totalCollectedPaise: number;
  unremittedCashPaise: number;
  pendingVerificationPaise: number;
  openShortagePaise: number;
  gl1120BalancePaise: number;
  oldestUnremittedCollectedAt: string | null;
  oldestUnremittedAgeHours: number;
  maxCodCustodyPaise: number;
  maxRemittanceAgeHours: number;
  autoBlockDispatch: boolean;
  custodyLimitBreached: boolean;
  remittanceSlaBreached: boolean;
  reconciled: boolean;
};

type RemittanceRow = {
  id: number;
  remittanceNumber: string;
  agentId: number;
  agentName: string;
  submittedByProfileId: number;
  submittedDate: string;
  depositMode: string;
  bankAccountCode: string;
  depositReference: string;
  proofDocumentId: number | null;
  allocatedAmountPaise: number;
  verifiedAmountPaise: number;
  variancePaise: number;
  status: string;
  rejectionReason: string | null;
  notes: string;
  verificationJournalEntryId: number | null;
  submittedAt: string;
  verifiedAt: string | null;
  orderCount: number;
};

type RemittanceDetail = {
  remittance: RemittanceRow & { claimedAmountPaise: number; verificationJournalNumber: string | null; submittedByName: string };
  allocations: Array<{
    id: number;
    collectionNumber: string;
    orderNumber: string;
    businessName: string;
    collectionDate: string;
    allocatedPaise: number;
    verifiedPaise: number;
    status: string;
  }>;
  verification: null | {
    decision: string;
    verifiedByName: string;
    expectedPaise: number;
    verifiedPaise: number;
    variancePaise: number;
    bankStatementRef: string;
    verificationDate: string;
    platformJournalEntryId: number;
  };
};

type DiscrepancyRow = {
  id: number;
  discrepancyNumber: string;
  agentId: number;
  agentName: string;
  remittanceId: number;
  discrepancyType: string;
  amountPaise: number;
  resolvedPaise: number;
  resolutionStatus: string;
  recoveryReference: string | null;
  approvalReason: string | null;
  resolutionJournalEntryId: number | null;
  createdAt: string;
  resolvedAt: string | null;
};

type AdminCodOverview = {
  viewerProfileId?: number;
  defaultPolicy: PolicyConfig;
  totals: {
    totalUnremittedPaise: number;
    totalPendingVerificationPaise: number;
    totalOpenShortagePaise: number;
    totalGl1120Paise: number;
    custodyAlertCount: number;
    slaAlertCount: number;
    allRidersReconciled: boolean;
    vendorClearing2200DebitPaise: number;
    platformClearing2200CreditPaise: number;
    clearing2200Reconciled: boolean;
  };
  riders: RiderCustodyRow[];
  alerts: Array<{
    agentId: number;
    agentName: string;
    unremittedCashPaise: number;
    maxCodCustodyPaise: number;
    oldestUnremittedAgeHours: number;
    maxRemittanceAgeHours: number;
    custodyLimitBreached: boolean;
    remittanceSlaBreached: boolean;
  }>;
  remittances: RemittanceRow[];
  discrepancies: DiscrepancyRow[];
  receipts?: CashReceipt[];
};

import { AdminCashReceived } from "./admin-cash-received";
import type { CashReceipt } from "../lib/cod-receipts";

const inr = (paise: number) => `₹${(Number(paise || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "Admin COD custody request failed");
  return body;
}

export function AdminCodCustodyCenter() {
  const [data, setData] = useState<AdminCodOverview | null>(null);
  const [statusFilter, setStatusFilter] = useState("");
  const [agentFilter, setAgentFilter] = useState("");
  const [selectedRemittanceId, setSelectedRemittanceId] = useState<number | null>(null);
  const [detail, setDetail] = useState<RemittanceDetail | null>(null);

  const [verifiedRupees, setVerifiedRupees] = useState("");
  const [bankStatementRef, setBankStatementRef] = useState("");
  const [verifyNotes, setVerifyNotes] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [verifyKey, setVerifyKey] = useState(() => crypto.randomUUID());
  const [rejectKey, setRejectKey] = useState(() => crypto.randomUUID());

  const [policyAgentId, setPolicyAgentId] = useState("");
  const [policyCapRupees, setPolicyCapRupees] = useState("25000");
  const [policyAgeHours, setPolicyAgeHours] = useState("48");
  const [policyAutoBlock, setPolicyAutoBlock] = useState(false);
  const [policyReason, setPolicyReason] = useState("");

  const [resolvingId, setResolvingId] = useState<number | null>(null);
  const [resolutionType, setResolutionType] = useState<"recovered_from_rider" | "approved_shortage_writeoff">("recovered_from_rider");
  const [resolveAmountRupees, setResolveAmountRupees] = useState("");
  const [resolveDepositMode, setResolveDepositMode] = useState<"bank_deposit" | "upi_transfer" | "neft_imps" | "company_cash_office">("bank_deposit");
  const [resolveRef, setResolveRef] = useState("");
  const [resolveReason, setResolveReason] = useState("");
  const [resolveKey, setResolveKey] = useState(() => crypto.randomUUID());

  const detailRef = useRef<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const fetchOverview = useCallback(async () => {
    const qs = new URLSearchParams();
    if (agentFilter) qs.set("agentId", agentFilter);
    if (statusFilter) qs.set("status", statusFilter);
    const response = await authenticatedFetch(`/api/admin/cod-custody${qs.toString() ? `?${qs}` : ""}`, { cache: "no-store" });
    return readJson<AdminCodOverview>(response);
  }, [agentFilter, statusFilter]);

  const applyOverview = useCallback(
    (body: AdminCodOverview) => {
      setData(body);
      if (!policyAgentId) {
        setPolicyCapRupees(String(Math.round(body.defaultPolicy.maxCodCustodyPaise / 100)));
        setPolicyAgeHours(String(body.defaultPolicy.maxRemittanceAgeHours));
        setPolicyAutoBlock(Boolean(body.defaultPolicy.autoBlockDispatch));
      }
      setError("");
    },
    [policyAgentId],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const body = await fetchOverview();
      applyOverview(body);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load Admin COD custody overview");
    } finally {
      setLoading(false);
    }
  }, [applyOverview, fetchOverview]);

  useEffect(() => {
    let active = true;
    void fetchOverview()
      .then((body) => {
        if (active) applyOverview(body);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load Admin COD custody overview");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyOverview, fetchOverview]);

  const openRemittance = async (remittanceId: number) => {
    setSelectedRemittanceId(remittanceId);
    setBusy(true);
    setError("");
    try {
      const response = await authenticatedFetch(`/api/admin/cod-remittances/${remittanceId}`, { cache: "no-store" });
      const body = await readJson<RemittanceDetail>(response);
      setDetail(body);
      window.setTimeout(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
      setVerifiedRupees((body.remittance.claimedAmountPaise / 100).toFixed(2));
      setBankStatementRef("");
      setVerifyNotes("");
      setRejectReason("");
      setVerifyKey(crypto.randomUUID());
      setRejectKey(crypto.randomUUID());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load remittance detail");
    } finally {
      setBusy(false);
    }
  };

  const viewProof = async (documentId: number, refNumber: string) => {
    setBusy(true);
    setError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Proof document download failed");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `COD-proof-${refNumber}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Proof document download failed");
    } finally {
      setBusy(false);
    }
  };

  const savePolicy = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const maxCodCustodyPaise = Math.round(Number(policyCapRupees || 0) * 100);
      const maxRemittanceAgeHours = Math.round(Number(policyAgeHours || 0));
      const response = await authenticatedFetch("/api/admin/cod-custody", {
        method: "POST",
        body: JSON.stringify({
          agentId: policyAgentId ? Number(policyAgentId) : null,
          maxCodCustodyPaise,
          maxRemittanceAgeHours,
          autoBlockDispatch: policyAutoBlock,
          reason: policyReason.trim(),
        }),
      });
      await readJson(response);
      setMessage(
        `${policyAgentId ? "This rider's" : "The default"} limits are saved: up to ${inr(maxCodCustodyPaise)}, deposit within ${maxRemittanceAgeHours} hours, ${policyAutoBlock ? "new orders stop when over the limit" : "warning only"}.`,
      );
      setPolicyReason("");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Failed to save COD custody policy");
    } finally {
      setBusy(false);
    }
  };

  const verifySelected = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail) return;
    const verifiedAmountPaise = Math.round(Number(verifiedRupees || 0) * 100);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await authenticatedFetch(`/api/admin/cod-remittances/${detail.remittance.id}/verify`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: verifyKey,
          verifiedAmountPaise,
          bankStatementRef: bankStatementRef.trim(),
          notes: verifyNotes.trim(),
        }),
      });
      const result = await readJson<RemittanceDetail & { replayed?: boolean }>(response);
      setDetail(result);
      setMessage(
        `${result.remittance.remittanceNumber} confirmed (${result.remittance.status.replaceAll("_", " ")}).`,
      );
      setVerifyKey(crypto.randomUUID());
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Remittance verification failed");
    } finally {
      setBusy(false);
    }
  };

  const rejectSelected = async () => {
    if (!detail) return;
    if (rejectReason.trim().length < 5) {
      setError("Enter a rejection reason (minimum 5 characters).");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await authenticatedFetch(`/api/admin/cod-remittances/${detail.remittance.id}/reject`, {
        method: "POST",
        body: JSON.stringify({ idempotencyKey: rejectKey, reason: rejectReason.trim() }),
      });
      const result = await readJson<RemittanceDetail>(response);
      setDetail(result);
      setMessage(`${result.remittance.remittanceNumber} rejected. The rider can deposit again.`);
      setRejectKey(crypto.randomUUID());
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Remittance rejection failed");
    } finally {
      setBusy(false);
    }
  };

  const startResolve = (row: DiscrepancyRow) => {
    const remaining = Math.max(0, row.amountPaise - row.resolvedPaise);
    setResolvingId(row.id);
    setResolutionType("recovered_from_rider");
    setResolveAmountRupees((remaining / 100).toFixed(2));
    setResolveDepositMode("bank_deposit");
    setResolveRef("");
    setResolveReason("");
    setResolveKey(crypto.randomUUID());
  };

  const submitResolve = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!resolvingId) return;
    const amountPaise = Math.round(Number(resolveAmountRupees || 0) * 100);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await authenticatedFetch(`/api/admin/cod-discrepancies/${resolvingId}/resolve`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: resolveKey,
          resolutionType,
          amountPaise,
          ...(resolutionType === "recovered_from_rider"
            ? { depositMode: resolveDepositMode, referenceNumber: resolveRef.trim() }
            : {}),
          reason: resolveReason.trim(),
        }),
      });
      await readJson(response);
      setMessage("Shortage settled and saved.");
      setResolvingId(null);
      setResolveKey(crypto.randomUUID());
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Discrepancy settlement failed");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <section className={styles.screen}>
        <div className={styles.empty}>Loading…</div>
      </section>
    );
  }
  if (!data) {
    return (
      <section className={styles.screen}>
        {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={18} /><span>{error}</span></div>}
      </section>
    );
  }

  const parsedVerifiedPaise = Math.round(Number(verifiedRupees || 0) * 100);
  const excessBlocked = Boolean(detail && parsedVerifiedPaise > detail.remittance.allocatedAmountPaise);
  const selfVerifyBlocked = Boolean(
    detail && data.viewerProfileId && detail.remittance.submittedByProfileId === data.viewerProfileId,
  );
  const canVerifyOrReject = Boolean(detail && ["submitted", "under_review"].includes(detail.remittance.status));

  const holdTotal = data.totals.totalUnremittedPaise;
  const toCheck = data.remittances.filter((r) => ["submitted", "under_review"].includes(r.status));
  const overLimit = data.riders.filter((r) => r.custodyLimitBreached || r.remittanceSlaBreached);
  const openDiscrepancies = data.discrepancies.filter((d) => d.resolutionStatus === "open_under_investigation" || d.resolutionStatus === "partially_resolved");
  const statusTone = (status: string) => status === "verified_matched" ? styles.green : status === "submitted" || status === "under_review" ? styles.amber : styles.red;
  const statusText = (r: RemittanceRow) => r.status === "submitted" && data.receipts?.some((c) => c.remittanceId === r.id) ? "Cash received" : r.status === "submitted" ? "Waiting for check" : r.status === "verified_matched" ? "Checked, matches" : r.status === "verified_short" ? "Checked, short" : r.status === "rejected" ? "Rejected" : r.status.replaceAll("_", " ");

  return (
    <div className={styles.stack}>
      <section className={styles.screen}>
        <div className={styles.top}>
          <div><h2>Cash from riders</h2><p>Cash that riders collect from customers must reach you. Check each deposit here.</p></div>
          <button className={styles.secondary} disabled={loading || busy} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button>
        </div>
        {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={16} /><span>{error}</span></div>}
        {message && <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={16} /><span>{message}</span></div>}

        <div className={styles.metrics}>
          <div className={styles.metric}><span>Riders hold</span><strong>{inr(holdTotal)}</strong><small>not yet deposited</small></div>
          <div className={styles.metric}><span>To check</span><strong>{inr(data.totals.totalPendingVerificationPaise)}</strong><small>{toCheck.length} deposit{toCheck.length === 1 ? "" : "s"} waiting</small></div>
          <div className={`${styles.metric} ${data.totals.totalOpenShortagePaise > 0 ? styles.metricAlert : ""}`}><span>Short or missing</span><strong>{inr(data.totals.totalOpenShortagePaise)}</strong><small>{openDiscrepancies.length} open</small></div>
          <div className={`${styles.metric} ${overLimit.length > 0 ? styles.metricAlert : ""}`}><span>Riders over the limit</span><strong>{overLimit.length}</strong><small>holding too much or too long</small></div>
        </div>

        <h3>To do</h3>
        {toCheck.length === 0 && overLimit.length === 0 && openDiscrepancies.length === 0 && <div className={styles.empty}><strong>All clear</strong>No deposits to check right now.</div>}
        <ul className={styles.list}>
          {toCheck.map((r) => <li className={styles.todo} key={`d${r.id}`}>
            <div className={styles.grow}><strong>{r.agentName} deposited {inr(r.allocatedAmountPaise)}</strong><span className={styles.sub}>{r.orderCount} order{r.orderCount === 1 ? "" : "s"} · {r.depositMode.replaceAll("_", " ")} · ref {r.depositReference} · {r.submittedDate}</span></div>
            <span className={`${styles.pill} ${styles.amber}`}>{statusText(r)}</span>
            <button className={styles.primary} onClick={() => void openRemittance(r.id)} type="button">Check deposit</button>
          </li>)}
          {overLimit.map((r) => <li className={`${styles.todo} ${styles.todoAlert}`} key={`o${r.agentId}`}>
            <div className={styles.grow}><strong>{r.agentName} {r.custodyLimitBreached ? `holds ${inr(r.unremittedCashPaise)}, over the ${inr(r.maxCodCustodyPaise)} limit` : `has held cash for ${r.oldestUnremittedAgeHours.toFixed(0)} hours`}</strong><span className={styles.sub}>Ask them to deposit. {r.autoBlockDispatch ? "New orders are blocked until they do." : "They can still be given orders."}</span></div>
            <span className={`${styles.pill} ${styles.red}`}>{r.custodyLimitBreached ? "Over limit" : "Too long"}</span>
          </li>)}
          {openDiscrepancies.map((d) => <li className={`${styles.todo} ${styles.todoAlert}`} key={`s${d.id}`}>
            <div className={styles.grow}><strong>{d.agentName} is short by {inr(d.amountPaise - d.resolvedPaise)}</strong><span className={styles.sub}>{d.resolutionStatus.replaceAll("_", " ")} · {d.discrepancyNumber}</span></div>
            <button className={styles.secondary} onClick={() => startResolve(d)} type="button">Settle or write off</button>
          </li>)}
        </ul>

        {resolvingId && (
          <form className={styles.formGrid} onSubmit={(event) => void submitResolve(event)}>
            <label className={styles.field}><span>What happened?</span>
              <select onChange={(event) => setResolutionType(event.target.value as typeof resolutionType)} value={resolutionType}>
                <option value="recovered_from_rider">The rider paid the missing cash</option>
                <option value="approved_shortage_writeoff">Write it off as a loss</option>
              </select></label>
            <label className={styles.field}><span>Amount (₹)</span><input min="0.01" onChange={(event) => setResolveAmountRupees(event.target.value)} required step="0.01" type="number" value={resolveAmountRupees} /></label>
            {resolutionType === "recovered_from_rider" && <>
              <label className={styles.field}><span>How did they pay?</span>
                <select onChange={(event) => setResolveDepositMode(event.target.value as typeof resolveDepositMode)} value={resolveDepositMode}>
                  <option value="bank_deposit">Bank deposit</option><option value="upi_transfer">UPI transfer</option><option value="neft_imps">NEFT / IMPS</option><option value="company_cash_office">Cash at the office</option>
                </select></label>
              <label className={styles.field}><span>Payment reference</span><input maxLength={120} onChange={(event) => setResolveRef(event.target.value)} required value={resolveRef} /></label>
            </>}
            <label className={`${styles.field} ${styles.wide}`}><span>Reason (at least 5 characters)</span><input maxLength={300} minLength={5} onChange={(event) => setResolveReason(event.target.value)} required value={resolveReason} /></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy} type="submit">Save</button><button className={styles.secondary} onClick={() => setResolvingId(null)} type="button">Cancel</button></div>
          </form>
        )}
      </section>

      {selectedRemittanceId && detail && (
        <section className={styles.screen} aria-label="Deposit details" ref={detailRef}>
          <div className={styles.top}>
            <div><h2>{detail.remittance.agentName}&rsquo;s deposit</h2><p>{detail.remittance.remittanceNumber} · should be {inr(detail.remittance.allocatedAmountPaise)} · {detail.remittance.depositMode.replaceAll("_", " ")} · ref {detail.remittance.depositReference}</p></div>
            <button className={styles.secondary} onClick={() => { setSelectedRemittanceId(null); setDetail(null); }} type="button">Close</button>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Order</th><th>Pharmacy</th><th>Date</th><th>Should be</th><th>Checked</th></tr></thead>
              <tbody>{detail.allocations.map((a) => <tr key={a.id}><td>{a.orderNumber}</td><td>{a.businessName}</td><td>{a.collectionDate}</td><td>{inr(a.allocatedPaise)}</td><td>{inr(a.verifiedPaise)}</td></tr>)}</tbody>
            </table>
          </div>

          {canVerifyOrReject ? <>
            <AdminCashReceived expectedPaise={detail.remittance.allocatedAmountPaise} key={detail.remittance.id} onSaved={load} receipt={data.receipts?.find((c) => c.remittanceId === detail.remittance.id)} remittanceId={detail.remittance.id} />
            <form className={styles.formGrid} onSubmit={(event) => void verifySelected(event)}>
              <h3 className={styles.wide}>Confirm the deposit and record it in the accounts</h3>
              {selfVerifyBlocked && <div className={`${styles.notice} ${styles.noticeErr} ${styles.wide}`}>You cannot check a deposit you submitted yourself. Ask another administrator.</div>}
              {excessBlocked && <div className={`${styles.notice} ${styles.noticeErr} ${styles.wide}`}>{inr(parsedVerifiedPaise)} is more than the {inr(detail.remittance.allocatedAmountPaise)} that should have been deposited. Sort out the extra cash first.</div>}
              <label className={styles.field}><span>Amount that reached you (₹)</span><input min="0.01" onChange={(event) => setVerifiedRupees(event.target.value)} required step="0.01" type="number" value={verifiedRupees} /></label>
              <label className={styles.field}><span>Bank statement line or receipt number</span><input maxLength={120} onChange={(event) => setBankStatementRef(event.target.value)} required value={bankStatementRef} /></label>
              <label className={`${styles.field} ${styles.wide}`}><span>Note (optional)</span><input maxLength={250} onChange={(event) => setVerifyNotes(event.target.value)} value={verifyNotes} /></label>
              <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy || selfVerifyBlocked || excessBlocked} type="submit"><CheckCircle2 size={15} /> Confirm deposit</button></div>
            </form>
            <div className={styles.stack}>
              <h3>Reject this deposit</h3>
              <p className={styles.sub}>The orders become free again so the rider can deposit once more. Nothing is recorded in the accounts.</p>
              <label className={styles.field}><span>Why? (at least 5 characters)</span><textarea onChange={(event) => setRejectReason(event.target.value)} rows={2} value={rejectReason} /></label>
              <div className={styles.actions}><button className={styles.danger} disabled={busy || selfVerifyBlocked || rejectReason.trim().length < 5 || Boolean(data.receipts?.some((c) => c.remittanceId === detail.remittance.id))} onClick={() => void rejectSelected()} type="button"><XCircle size={15} /> Reject deposit</button></div>
            </div>
          </> : detail.verification && <div className={`${styles.notice} ${styles.noticeOk}`}><CheckCircle2 size={18} /><span>Checked by {detail.verification.verifiedByName} on {detail.verification.verificationDate}. Received {inr(detail.verification.verifiedPaise)}, difference {inr(detail.verification.variancePaise)}. Ref {detail.verification.bankStatementRef}.</span></div>}
        </section>
      )}

      <section className={styles.screen}>
        <h2>Riders</h2>
        <ul className={styles.list}>
          {data.riders.map((r) => <li className={`${styles.card} ${r.custodyLimitBreached || r.remittanceSlaBreached ? styles.cardAlert : ""}`} key={r.agentId}>
            <div className={styles.cardHead}>
              <div className={styles.grow}><strong>{r.agentName}</strong><span className={styles.sub}>{r.vehicleNumber} · {r.availabilityStatus}</span></div>
              <div className={styles.row}>
                <span className={`${styles.pill} ${r.custodyLimitBreached ? styles.red : r.remittanceSlaBreached ? styles.red : styles.green}`}>{r.custodyLimitBreached ? "Over limit" : r.remittanceSlaBreached ? "Holding too long" : "OK"}</span>
                {!r.reconciled && <span className={`${styles.pill} ${styles.amber}`}>Numbers don&rsquo;t match</span>}
              </div>
            </div>
            <div className={styles.metrics}>
              <div className={styles.metric}><span>Holds</span><strong>{inr(r.unremittedCashPaise)}</strong><small>limit {inr(r.maxCodCustodyPaise)}{r.oldestUnremittedAgeHours > 0 ? ` · oldest ${r.oldestUnremittedAgeHours.toFixed(0)}h` : ""}</small></div>
              <div className={styles.metric}><span>Waiting for check</span><strong>{inr(r.pendingVerificationPaise)}</strong></div>
              <div className={styles.metric}><span>Short</span><strong>{inr(r.openShortagePaise)}</strong></div>
            </div>
          </li>)}
          {!data.riders.length && <li className={styles.empty}>No riders yet.</li>}
        </ul>
      </section>

      <details className={styles.fold}>
        <summary>Past deposits</summary>
        <div className={styles.foldBody}>
          <div className={styles.row}>
            <select aria-label="Filter by rider" className={styles.grow} onChange={(event) => setAgentFilter(event.target.value)} value={agentFilter}>
              <option value="">All riders</option>
              {data.riders.map((r) => <option key={r.agentId} value={r.agentId}>{r.agentName}</option>)}
            </select>
            <select aria-label="Filter by status" className={styles.grow} onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option value="">All statuses</option><option value="submitted">Waiting for check</option><option value="verified_matched">Checked, matches</option><option value="verified_short">Checked, short</option><option value="rejected">Rejected</option>
            </select>
          </div>
          <ul className={styles.list}>
            {data.remittances.map((r) => <li className={styles.todo} key={r.id}>
              <div className={styles.grow}><strong>{r.agentName} · {inr(r.allocatedAmountPaise)}</strong><span className={styles.sub}>{r.remittanceNumber} · {r.submittedDate} · {r.orderCount} order{r.orderCount === 1 ? "" : "s"} · checked {inr(r.verifiedAmountPaise)}</span></div>
              <span className={`${styles.pill} ${statusTone(r.status)}`}>{statusText(r)}</span>
              <button className={styles.secondary} onClick={() => void openRemittance(r.id)} type="button">Open</button>
              {r.proofDocumentId && <button className={styles.secondary} onClick={() => void viewProof(r.proofDocumentId!, r.remittanceNumber)} type="button">Proof</button>}
            </li>)}
            {!data.remittances.length && <li className={styles.empty}>No deposits for this filter.</li>}
          </ul>
        </div>
      </details>

      <details className={styles.fold}>
        <summary>Shortages ({data.discrepancies.length})</summary>
        <div className={styles.foldBody}>
          <ul className={styles.list}>
            {data.discrepancies.map((d) => <li className={styles.todo} key={d.id}>
              <div className={styles.grow}><strong>{d.agentName} · {inr(d.amountPaise)}</strong><span className={styles.sub}>{d.discrepancyNumber} · {d.resolutionStatus.replaceAll("_", " ")} · settled {inr(d.resolvedPaise)} · left {inr(d.amountPaise - d.resolvedPaise)} · {d.recoveryReference ? `ref ${d.recoveryReference}` : d.approvalReason || "being looked into"}</span></div>
            </li>)}
            {!data.discrepancies.length && <li className={styles.empty}>No shortages recorded.</li>}
          </ul>
        </div>
      </details>

      <details className={styles.fold}>
        <summary>Cash limits and deadlines</summary>
        <div className={styles.foldBody}>
          <p className={styles.sub}>Set how much cash a rider may hold and how soon they must deposit it. Leave &ldquo;Everyone&rdquo; to change the default.</p>
          <form className={styles.formGrid} onSubmit={(event) => void savePolicy(event)}>
            <label className={styles.field}><span>Applies to</span>
              <select onChange={(event) => setPolicyAgentId(event.target.value)} value={policyAgentId}>
                <option value="">Everyone (default)</option>
                {data.riders.map((r) => <option key={r.agentId} value={r.agentId}>{r.agentName} ({r.vehicleNumber})</option>)}
              </select></label>
            <label className={styles.field}><span>Most cash a rider may hold (₹)</span><input min="100" onChange={(event) => setPolicyCapRupees(event.target.value)} required step="1" type="number" value={policyCapRupees} /></label>
            <label className={styles.field}><span>Deposit within (hours)</span><input max="720" min="1" onChange={(event) => setPolicyAgeHours(event.target.value)} required type="number" value={policyAgeHours} /></label>
            <label className={styles.field}><span>When a rider is over the limit</span>
              <select onChange={(event) => setPolicyAutoBlock(event.target.value === "1")} value={policyAutoBlock ? "1" : "0"}>
                <option value="0">Just warn me</option><option value="1">Stop giving them new orders</option>
              </select></label>
            <label className={`${styles.field} ${styles.wide}`}><span>Why are you changing it?</span><input maxLength={250} onChange={(event) => setPolicyReason(event.target.value)} placeholder="Kept in the audit log" value={policyReason} /></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy} type="submit">Save limits</button></div>
          </form>
        </div>
      </details>

      <details className={styles.fold}>
        <summary>For the accountant</summary>
        <div className={styles.foldBody}>
          <div className={styles.metrics}>
            <div className={styles.metric}><span>Rider cash on the books (account 1120)</span><strong>{inr(data.totals.totalGl1120Paise)}</strong><small>{data.totals.allRidersReconciled ? "Matches the rider totals" : "Does not match the rider totals"}</small></div>
            <div className={styles.metric}><span>Pharmacy / platform clearing (account 2200)</span><strong>{inr(data.totals.vendorClearing2200DebitPaise)}</strong><small>{data.totals.clearing2200Reconciled ? "Both sides agree" : "Out of balance"}</small></div>
          </div>
        </div>
      </details>
    </div>
  );
}
