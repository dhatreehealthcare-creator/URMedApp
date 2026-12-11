"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, IndianRupee, Landmark, RefreshCw, ShieldAlert, XCircle } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";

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
        `${policyAgentId ? `Rider #${policyAgentId}` : "Platform default"} COD policy updated: cap ${inr(maxCodCustodyPaise)}, SLA ${maxRemittanceAgeHours}h, auto-block dispatch ${policyAutoBlock ? "ON" : "OFF"}.`,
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
        `${result.remittance.remittanceNumber} verified (${result.remittance.status.replaceAll("_", " ")} · GL ${result.remittance.verificationJournalNumber || result.remittance.verificationJournalEntryId})${result.replayed ? " (idempotent replay)" : ""}.`,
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
      setMessage(`${result.remittance.remittanceNumber} rejected and collections unlocked for re-submission. No GL posted.`);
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
      setMessage(`Discrepancy #${resolvingId} settlement posted cleanly in GL.`);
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
      <section className="portal-panel">
        <div className="recovery-loading"><span className="catalogue-loader" /> Loading Finance COD Custody Workbench…</div>
      </section>
    );
  }
  if (!data) {
    return (
      <section className="portal-panel">
        {error && <div className="recovery-error"><AlertTriangle size={18} /><span><strong>COD custody unavailable</strong><small>{error}</small></span></div>}
      </section>
    );
  }

  const parsedVerifiedPaise = Math.round(Number(verifiedRupees || 0) * 100);
  const excessBlocked = Boolean(detail && parsedVerifiedPaise > detail.remittance.allocatedAmountPaise);
  const selfVerifyBlocked = Boolean(
    detail && data.viewerProfileId && detail.remittance.submittedByProfileId === data.viewerProfileId,
  );
  const canVerifyOrReject = Boolean(detail && ["submitted", "under_review"].includes(detail.remittance.status));

  return (
    <div className="portal-stack">
      <section className="portal-panel">
        <div className="portal-panel-heading">
          <div>
            <span className="portal-kicker">FINANCE & COD RECONCILIATION (STAGE 2C.2D)</span>
            <h2>Rider custody, deposit verification & discrepancy ledger</h2>
            <p>
              Account 1120 clears strictly upon Admin bank/cash verification. Excess deposits (Verified &gt; Allocated) are blocked with HTTP 409; shortages remain in 1120 until recovered or Admin-written-off (5320).
            </p>
          </div>
          <button className="portal-outline" disabled={loading || busy} onClick={() => void load()} type="button">
            <RefreshCw size={15} /> Refresh
          </button>
        </div>

        {error && <div className="auth-message error" role="alert">{error}</div>}
        {message && <div className="auth-message success" role="status">{message}</div>}

        <div className="portal-metrics">
          <article>
            <span className={data.totals.allRidersReconciled ? "green" : "red"}><Landmark size={19} /></span>
            <div>
              <small>Platform GL 1120 Custody</small>
              <strong>{inr(data.totals.totalGl1120Paise)}</strong>
              <em>{data.totals.allRidersReconciled ? "GL 1120 matches Subledger" : "RECONCILIATION MISMATCH"}</em>
            </div>
          </article>
          <article>
            <span className={data.totals.clearing2200Reconciled ? "green" : "red"}><CheckCircle2 size={19} /></span>
            <div>
              <small>Inter-entity 2200 clearing</small>
              <strong>{inr(data.totals.vendorClearing2200DebitPaise)}</strong>
              <em>{data.totals.clearing2200Reconciled ? "Vendor Dr = Platform Cr" : "Clearing out of balance"}</em>
            </div>
          </article>
          <article>
            <span className="blue"><IndianRupee size={19} /></span>
            <div>
              <small>Awaiting verification</small>
              <strong>{inr(data.totals.totalPendingVerificationPaise)}</strong>
              <em>Unremitted: {inr(data.totals.totalUnremittedPaise)}</em>
            </div>
          </article>
          <article>
            <span className={data.totals.totalOpenShortagePaise > 0 || data.totals.custodyAlertCount > 0 || data.totals.slaAlertCount > 0 ? "red" : "green"}><ShieldAlert size={19} /></span>
            <div>
              <small>Shortages & breach alerts</small>
              <strong>{inr(data.totals.totalOpenShortagePaise)}</strong>
              <em>{data.totals.custodyAlertCount} cap · {data.totals.slaAlertCount} SLA alert(s)</em>
            </div>
          </article>
        </div>

        {data.alerts.length > 0 && (
          <div className="portal-note warning">
            <AlertTriangle size={19} />
            <span>
              <strong>Active custody threshold / 48h SLA alerts ({data.alerts.length})</strong>
              <small>
                {data.alerts.map((a) =>
                  `${a.agentName}: ${inr(a.unremittedCashPaise)} unremitted (cap ${inr(a.maxCodCustodyPaise)}), ${a.oldestUnremittedAgeHours.toFixed(1)}h oldest (SLA ${a.maxRemittanceAgeHours}h)`,
                ).join(" | ")}
              </small>
            </span>
          </div>
        )}
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">CUSTODY POLICY (COD-OD-09)</span>
            <h2>Configure custody cap & remittance SLA</h2>
            <p>Defaults: ₹25,000 cap, 48h deadline, whole-order allocation, alerts on breach, auto-block dispatch disabled by default.</p>
          </div>
        </div>
        <form className="portal-form-grid" onSubmit={(event) => void savePolicy(event)}>
          <label className="portal-field">
            <span>Scope</span>
            <select onChange={(event) => setPolicyAgentId(event.target.value)} value={policyAgentId}>
              <option value="">Platform default (all riders)</option>
              {data.riders.map((r) => (
                <option key={r.agentId} value={r.agentId}>{r.agentName} ({r.vehicleNumber})</option>
              ))}
            </select>
          </label>
          <label className="portal-field">
            <span>Max COD custody cap (₹) *</span>
            <input min="100" onChange={(event) => setPolicyCapRupees(event.target.value)} required step="1" type="number" value={policyCapRupees} />
          </label>
          <label className="portal-field">
            <span>Remittance deadline (hours) *</span>
            <input max="720" min="1" onChange={(event) => setPolicyAgeHours(event.target.value)} required type="number" value={policyAgeHours} />
          </label>
          <label className="portal-field">
            <span>Dispatch auto-block on breach</span>
            <select onChange={(event) => setPolicyAutoBlock(event.target.value === "1")} value={policyAutoBlock ? "1" : "0"}>
              <option value="0">Disabled — Alert only (Default COD-OD-09)</option>
              <option value="1">Enabled — Block new Medby assignments on breach</option>
            </select>
          </label>
          <label className="portal-field wide">
            <span>Policy update reason</span>
            <input maxLength={250} onChange={(event) => setPolicyReason(event.target.value)} placeholder="Audit reason for threshold adjustment" value={policyReason} />
          </label>
          <button className="portal-primary" disabled={busy} type="submit">Save policy</button>
        </form>
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">RIDER CUSTODY LEDGER</span>
            <h2>Per-rider 1120 exposure</h2>
          </div>
        </div>
        <div className="portal-table-wrap">
          <table className="portal-table">
            <thead>
              <tr>
                <th>Rider</th>
                <th>Unremitted</th>
                <th>Pending Verify</th>
                <th>Open Shortage</th>
                <th>GL 1120</th>
                <th>Reconciled</th>
                <th>Alerts / Cap</th>
              </tr>
            </thead>
            <tbody>
              {data.riders.map((r) => (
                <tr key={r.agentId}>
                  <td><strong>{r.agentName}</strong><small>{r.vehicleNumber} · {r.availabilityStatus}</small></td>
                  <td>{inr(r.unremittedCashPaise)}<small>{r.oldestUnremittedAgeHours > 0 ? `${r.oldestUnremittedAgeHours.toFixed(1)}h` : "—"}</small></td>
                  <td>{inr(r.pendingVerificationPaise)}</td>
                  <td>{inr(r.openShortagePaise)}</td>
                  <td><strong>{inr(r.gl1120BalancePaise)}</strong></td>
                  <td><span className={`portal-status ${r.reconciled ? "green" : "red"}`}>{r.reconciled ? "Matched" : "Mismatch"}</span></td>
                  <td>
                    <span className={`portal-status ${r.custodyLimitBreached || r.remittanceSlaBreached ? "red" : "green"}`}>
                      {r.custodyLimitBreached ? "Cap Breach" : r.remittanceSlaBreached ? "SLA Breach" : "Within limits"}
                    </span>
                    <small>{inr(r.maxCodCustodyPaise)} / {r.maxRemittanceAgeHours}h</small>
                  </td>
                </tr>
              ))}
              {!data.riders.length && (
                <tr><td colSpan={7}>No riders registered yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">REMITTANCE VERIFICATION QUEUE</span>
            <h2>Verify bank / office deposits</h2>
          </div>
          <div className="panel-actions">
            <select aria-label="Filter rider" onChange={(event) => setAgentFilter(event.target.value)} value={agentFilter}>
              <option value="">All riders</option>
              {data.riders.map((r) => <option key={r.agentId} value={r.agentId}>{r.agentName}</option>)}
            </select>
            <select aria-label="Filter status" onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option value="">All statuses</option>
              <option value="submitted">Submitted (Awaiting verify)</option>
              <option value="verified_matched">Verified Matched</option>
              <option value="verified_short">Verified Short</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
        </div>

        <div className="portal-table-wrap">
          <table className="portal-table">
            <thead>
              <tr>
                <th>Batch #</th>
                <th>Rider</th>
                <th>Mode / GL</th>
                <th>Reference</th>
                <th>Allocated</th>
                <th>Verified</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.remittances.map((r) => (
                <tr key={r.id}>
                  <td><strong>{r.remittanceNumber}</strong><small>{r.submittedDate} · {r.orderCount} order(s)</small></td>
                  <td>{r.agentName}</td>
                  <td>{r.depositMode.replaceAll("_", " ")}<small>Dr GL {r.bankAccountCode}</small></td>
                  <td>{r.depositReference}</td>
                  <td>{inr(r.allocatedAmountPaise)}</td>
                  <td>{inr(r.verifiedAmountPaise)}</td>
                  <td>{r.status === "submitted" && data.receipts?.some((c) => c.remittanceId === r.id)
                    ? <span className="portal-status green">cash received</span>
                    : <span className={`portal-status ${r.status === "verified_matched" ? "green" : r.status === "submitted" ? "amber" : "red"}`}>{r.status.replaceAll("_", " ")}</span>}</td>
                  <td className="panel-actions">
                    <button className="portal-outline" onClick={() => void openRemittance(r.id)} type="button">
                      <Eye size={14} /> Inspect
                    </button>
                    {r.proofDocumentId && (
                      <button className="portal-outline" onClick={() => void viewProof(r.proofDocumentId!, r.remittanceNumber)} type="button">
                        Proof
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!data.remittances.length && <tr><td colSpan={8}>No COD remittances found for the current filter.</td></tr>}
            </tbody>
          </table>
        </div>

        {selectedRemittanceId && detail && (
          <div className="portal-stack" style={{ marginTop: "1rem" }}>
            <div className="portal-note">
              <Landmark size={18} />
              <span>
                <strong>Batch {detail.remittance.remittanceNumber} — {detail.remittance.agentName}</strong>
                <small>
                  Allocated {inr(detail.remittance.allocatedAmountPaise)} · Claimed {inr(detail.remittance.claimedAmountPaise)} · Debit Target GL {detail.remittance.bankAccountCode} ({detail.remittance.depositMode.replaceAll("_", " ")}) · Ref {detail.remittance.depositReference}
                </small>
              </span>
            </div>

            <div className="portal-table-wrap">
              <table className="portal-table">
                <thead>
                  <tr><th>Collection #</th><th>Order #</th><th>Pharmacy</th><th>Date</th><th>Allocated</th><th>Verified</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {detail.allocations.map((a) => (
                    <tr key={a.id}>
                      <td>{a.collectionNumber}</td>
                      <td>{a.orderNumber}</td>
                      <td>{a.businessName}</td>
                      <td>{a.collectionDate}</td>
                      <td>{inr(a.allocatedPaise)}</td>
                      <td>{inr(a.verifiedPaise)}</td>
                      <td>{a.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {canVerifyOrReject && (
              <AdminCashReceived expectedPaise={detail.remittance.allocatedAmountPaise} key={detail.remittance.id} onSaved={load} receipt={data.receipts?.find((c) => c.remittanceId === detail.remittance.id)} remittanceId={detail.remittance.id} />
            )}

            {canVerifyOrReject ? (
              <div className="portal-split">
                <form className="portal-form-grid one" onSubmit={(event) => void verifySelected(event)}>
                  <h3>Verify receipt & post GL ({detail.remittance.bankAccountCode === "1012" ? "Dr 1012 / Cr 1120" : "Dr 1011 / Cr 1120"})</h3>
                  {selfVerifyBlocked && (
                    <div className="auth-message error">Self-verification forbidden: submitter cannot verify their own batch.</div>
                  )}
                  {excessBlocked && (
                    <div className="auth-message error">
                      Excess deposit blocked (COD-OD-05): Verified ({inr(parsedVerifiedPaise)}) exceeds Allocated ({inr(detail.remittance.allocatedAmountPaise)}). Resolve excess offline before verification.
                    </div>
                  )}
                  <label className="portal-field">
                    <span>Verified deposited amount (₹) *</span>
                    <input min="0.01" onChange={(event) => setVerifiedRupees(event.target.value)} required step="0.01" type="number" value={verifiedRupees} />
                  </label>
                  <label className="portal-field">
                    <span>Bank statement / office receipt confirmation ref *</span>
                    <input maxLength={120} onChange={(event) => setBankStatementRef(event.target.value)} placeholder="Confirmed statement line / receipt ID" required value={bankStatementRef} />
                  </label>
                  <label className="portal-field">
                    <span>Verification notes</span>
                    <input maxLength={250} onChange={(event) => setVerifyNotes(event.target.value)} value={verifyNotes} />
                  </label>
                  <button
                    className="portal-primary"
                    disabled={busy || selfVerifyBlocked || excessBlocked}
                    type="submit"
                  >
                    <CheckCircle2 size={15} /> Verify & Post GL {detail.remittance.bankAccountCode} / 1120
                  </button>
                </form>

                <div className="portal-form-grid one">
                  <h3>Reject batch (unlocks orders, zero GL)</h3>
                  <label className="portal-field">
                    <span>Rejection reason (min 5 chars) *</span>
                    <textarea onChange={(event) => setRejectReason(event.target.value)} rows={3} value={rejectReason} />
                  </label>
                  <button className="portal-secondary" disabled={busy || selfVerifyBlocked || rejectReason.trim().length < 5 || data.receipts?.some((c) => c.remittanceId === detail.remittance.id)} onClick={() => void rejectSelected()} type="button">
                    <XCircle size={15} /> Reject remittance batch
                  </button>
                </div>
              </div>
            ) : detail.verification && (
              <div className="portal-success">
                <CheckCircle2 size={18} />
                <span>
                  Verified by {detail.verification.verifiedByName} on {detail.verification.verificationDate} · Verified {inr(detail.verification.verifiedPaise)} · Variance {inr(detail.verification.variancePaise)} · Ref {detail.verification.bankStatementRef} · GL {detail.remittance.verificationJournalNumber || detail.verification.platformJournalEntryId}
                </span>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">SHORTAGE INVESTIGATION & RECOVERY (COD-OD-04)</span>
            <h2>Open & resolved rider discrepancies</h2>
            <p>Shortages stay in `1120` until cash recovery (`Dr 1012/1011, Cr 1120`) or explicit Admin write-off approval (`Dr 5320, Cr 1120`).</p>
          </div>
        </div>
        <div className="history-cards">
          {data.discrepancies.map((d) => {
            const open = d.resolutionStatus === "open_under_investigation" || d.resolutionStatus === "partially_resolved";
            return (
              <article key={d.id}>
                <span><AlertTriangle size={18} /></span>
                <div>
                  <strong>{d.discrepancyNumber} · {d.agentName} · {inr(d.amountPaise)}</strong>
                  <small>{d.resolutionStatus.replaceAll("_", " ")} · Resolved {inr(d.resolvedPaise)} · Remaining {inr(d.amountPaise - d.resolvedPaise)}</small>
                  <em>{d.recoveryReference ? `Ref: ${d.recoveryReference}` : d.approvalReason || "Pending investigation"}</em>
                </div>
                {open && (
                  <button className="portal-outline" onClick={() => startResolve(d)} type="button">
                    Settle / Write off
                  </button>
                )}
              </article>
            );
          })}
          {!data.discrepancies.length && <p className="procurement-empty">No rider cash shortages recorded.</p>}
        </div>

        {resolvingId && (
          <form className="portal-form-grid" onSubmit={(event) => void submitResolve(event)} style={{ marginTop: "1rem" }}>
            <label className="portal-field">
              <span>Resolution action *</span>
              <select
                onChange={(event) => setResolutionType(event.target.value as typeof resolutionType)}
                value={resolutionType}
              >
                <option value="recovered_from_rider">Rider paid cash recovery (Dr 1012/1011, Cr 1120)</option>
                <option value="approved_shortage_writeoff">Admin approved write-off (Dr 5320, Cr 1120)</option>
              </select>
            </label>
            <label className="portal-field">
              <span>Amount to settle (₹) *</span>
              <input min="0.01" onChange={(event) => setResolveAmountRupees(event.target.value)} required step="0.01" type="number" value={resolveAmountRupees} />
            </label>
            {resolutionType === "recovered_from_rider" && (
              <>
                <label className="portal-field">
                  <span>Recovery deposit mode *</span>
                  <select onChange={(event) => setResolveDepositMode(event.target.value as typeof resolveDepositMode)} value={resolveDepositMode}>
                    <option value="bank_deposit">Bank deposit (GL 1012)</option>
                    <option value="upi_transfer">UPI transfer (GL 1012)</option>
                    <option value="neft_imps">NEFT/IMPS (GL 1012)</option>
                    <option value="company_cash_office">Company cash office (GL 1011)</option>
                  </select>
                </label>
                <label className="portal-field">
                  <span>Recovery reference *</span>
                  <input maxLength={120} onChange={(event) => setResolveRef(event.target.value)} required value={resolveRef} />
                </label>
              </>
            )}
            <label className="portal-field wide">
              <span>Authorized audit reason (min 5 chars) *</span>
              <input maxLength={300} minLength={5} onChange={(event) => setResolveReason(event.target.value)} required value={resolveReason} />
            </label>
            <div className="panel-actions">
              <button className="portal-primary" disabled={busy} type="submit">Post settlement GL</button>
              <button className="portal-outline" onClick={() => setResolvingId(null)} type="button">Cancel</button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
