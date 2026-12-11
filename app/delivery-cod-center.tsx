"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock3, IndianRupee, Landmark, RefreshCw, ShieldAlert, Upload } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";

type OpenCollectionRow = {
  id: number;
  collectionNumber: string;
  orderId: number;
  orderNumber: string;
  vendorName: string;
  collectionDate: string;
  collectedAt: string;
  collectedAmountPaise: number;
  remittedPaise: number;
  status: string;
};

type RemittanceRow = {
  id: number;
  remittanceNumber: string;
  submittedDate: string;
  depositMode: string;
  bankAccountCode: string;
  depositReference: string;
  proofDocumentId: number | null;
  allocatedAmountPaise: number;
  claimedAmountPaise: number;
  verifiedAmountPaise: number;
  variancePaise: number;
  status: string;
  rejectionReason: string | null;
  notes: string;
  submittedAt: string;
  verifiedAt: string | null;
  orderCount: number;
};

type DiscrepancyRow = {
  id: number;
  discrepancyNumber: string;
  remittanceId: number;
  discrepancyType: string;
  amountPaise: number;
  resolvedPaise: number;
  resolutionStatus: string;
  recoveryReference: string | null;
  approvalReason: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

type DeliveryCodData = {
  agent: { id: number; name: string; vehicleType: string; vehicleNumber: string; availabilityStatus: string };
  policy: { maxCodCustodyPaise: number; maxRemittanceAgeHours: number; autoBlockDispatch: boolean; isAgentSpecific: boolean };
  summary: {
    unremittedPaise: number;
    pendingVerificationPaise: number;
    openShortagePaise: number;
    verifiedMonthToDatePaise: number;
    gl1120BalancePaise: number;
    oldestUnremittedCollectedAt: string | null;
    oldestUnremittedAgeHours: number;
    custodyLimitBreached: boolean;
    remittanceSlaBreached: boolean;
  };
  openCollections: OpenCollectionRow[];
  remittances: RemittanceRow[];
  discrepancies: DiscrepancyRow[];
  receipts?: CashReceipt[];
};

import type { CashReceipt } from "../lib/cod-receipts";

const inr = (paise: number) => `₹${(Number(paise || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "COD custody request failed");
  return body;
}

export function DeliveryCodCenter({ refreshTrigger = 0 }: { refreshTrigger?: number }) {
  const [data, setData] = useState<DeliveryCodData | null>(null);
  const [selectedIds, setSelectedIds] = useState<Record<number, boolean>>({});
  const [depositMode, setDepositMode] = useState<"bank_deposit" | "upi_transfer" | "neft_imps" | "company_cash_office">("bank_deposit");
  const [depositReference, setDepositReference] = useState("");
  const [notes, setNotes] = useState("");
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const fetchCustody = useCallback(async () => {
    const response = await authenticatedFetch("/api/delivery/cod-custody", { cache: "no-store" });
    return readJson<DeliveryCodData>(response);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const body = await fetchCustody();
      setData(body);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load COD custody ledger");
    } finally {
      setLoading(false);
    }
  }, [fetchCustody]);

  useEffect(() => {
    let active = true;
    void fetchCustody()
      .then((body) => {
        if (!active) return;
        setData(body);
        setError("");
      })
      .catch((reason) => {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : "Could not load COD custody ledger");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchCustody, refreshTrigger]);

  const selectedCollections = useMemo(
    () => (data?.openCollections ?? []).filter((row) => selectedIds[row.id]),
    [data, selectedIds],
  );
  const selectedTotalPaise = useMemo(
    () => selectedCollections.reduce((sum, row) => sum + Number(row.collectedAmountPaise || 0), 0),
    [selectedCollections],
  );
  const claimedRupees = selectedTotalPaise > 0 ? (selectedTotalPaise / 100).toFixed(2) : "";

  const toggleCollection = (id: number, checked: boolean) => {
    setSelectedIds((current) => ({ ...current, [id]: checked }));
  };

  const viewProof = async (documentId: number, refNumber: string) => {
    setBusy(true);
    setError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Deposit proof download failed");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `COD-proof-${refNumber}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Deposit proof download failed");
    } finally {
      setBusy(false);
    }
  };

  const submitRemittance = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedCollections.length) {
      setError("Select one or more whole COD orders to remit.");
      return;
    }
    const needsBankProof = depositMode !== "company_cash_office";
    if (needsBankProof && !proofFile) {
      setError("Upload the bank CDM slip, UPI receipt, or NEFT/IMPS proof before submitting.");
      return;
    }
    const claimedAmountPaise = Math.round(Number(claimedRupees || 0) * 100);
    if (!Number.isInteger(claimedAmountPaise) || claimedAmountPaise <= 0) {
      setError("Enter a valid positive deposit amount.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      let proofDocumentId: number | undefined;
      if (proofFile) {
        const form = new FormData();
        form.set("purpose", "cod_deposit_proof");
        form.set("file", proofFile);
        const docRes = await authenticatedFetch("/api/documents", { method: "POST", body: form });
        const docBody = await readJson<{ document?: { id: number } }>(docRes);
        if (!docBody.document?.id) throw new Error("Deposit proof upload did not return a document ID");
        proofDocumentId = docBody.document.id;
      }

      const response = await authenticatedFetch("/api/delivery/cod-remittances", {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey,
          collectionIds: selectedCollections.map((row) => row.id),
          claimedAmountPaise,
          depositMode,
          depositReference: depositReference.trim(),
          ...(proofDocumentId ? { proofDocumentId } : {}),
          notes: notes.trim(),
        }),
      });
      const result = await readJson<{ remittance: { remittanceNumber: string; bankAccountCode: string }; replayed?: boolean }>(response);
      setMessage(
        `${result.remittance.remittanceNumber} submitted (${selectedCollections.length} whole order(s), target GL ${result.remittance.bankAccountCode})${result.replayed ? " (idempotent replay)" : ""}. GL 1120 clears only after Finance Admin verification.`,
      );
      setSelectedIds({});
      setDepositReference("");
      setNotes("");
      setProofFile(null);
      setIdempotencyKey(crypto.randomUUID());
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Remittance submission failed");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <section className="portal-panel">
        <div className="recovery-loading"><span className="catalogue-loader" /> Loading rider COD custody ledger…</div>
      </section>
    );
  }
  const receiptFor = (remittanceId: number) => data?.receipts?.find((receipt) => receipt.remittanceId === remittanceId);
  if (!data) {
    return null;
  }

  return (
    <div className="portal-stack">
      <section className="portal-panel">
        <div className="portal-panel-heading">
          <div>
            <span className="portal-kicker">PLATFORM COD CUSTODY (GL 1120)</span>
            <h2>Cash custody & deposit remittance</h2>
            <p>
              Whole-order remittance only. Uploading proof submits a deposit batch (`submitted`) — Account `1120` is credited only after Finance Admin verification.
            </p>
          </div>
          <button className="portal-outline" disabled={loading || busy} onClick={() => void load()} type="button">
            <RefreshCw size={15} /> Refresh COD ledger
          </button>
        </div>

        {error && <div className="auth-message error" role="alert">{error}</div>}
        {message && <div className="auth-message success" role="status">{message}</div>}

        {(data.summary.custodyLimitBreached || data.summary.remittanceSlaBreached) && (
          <div className="portal-note warning">
            <ShieldAlert size={19} />
            <span>
              <strong>
                {data.summary.custodyLimitBreached ? "Custody cap exceeded" : "Remittance SLA overdue"}
              </strong>
              <small>
                {data.summary.custodyLimitBreached && `Unremitted cash (${inr(data.summary.unremittedPaise)}) exceeds limit (${inr(data.policy.maxCodCustodyPaise)}). `}
                {data.summary.remittanceSlaBreached && `Oldest unremitted order is ${data.summary.oldestUnremittedAgeHours.toFixed(1)}h old (SLA ${data.policy.maxRemittanceAgeHours}h). `}
                Please remit collected COD cash promptly.
              </small>
            </span>
          </div>
        )}

        <div className="portal-metrics">
          <article>
            <span className={data.summary.custodyLimitBreached ? "red" : "amber"}><IndianRupee size={19} /></span>
            <div>
              <small>Cash in hand (unremitted)</small>
              <strong>{inr(data.summary.unremittedPaise)}</strong>
              <em>Limit {inr(data.policy.maxCodCustodyPaise)} · {data.summary.oldestUnremittedAgeHours.toFixed(1)}h oldest</em>
            </div>
          </article>
          <article>
            <span className="blue"><Clock3 size={19} /></span>
            <div>
              <small>Pending Finance verify</small>
              <strong>{inr(data.summary.pendingVerificationPaise)}</strong>
              <em>Submitted batches awaiting review</em>
            </div>
          </article>
          <article>
            <span className={data.summary.openShortagePaise > 0 ? "red" : "green"}><AlertTriangle size={19} /></span>
            <div>
              <small>Open cash shortages</small>
              <strong>{inr(data.summary.openShortagePaise)}</strong>
              <em>Remains in GL 1120 until settled</em>
            </div>
          </article>
          <article>
            <span className="green"><Landmark size={19} /></span>
            <div>
              <small>Total custody (GL 1120)</small>
              <strong>{inr(data.summary.gl1120BalancePaise)}</strong>
              <em>Verified MTD: {inr(data.summary.verifiedMonthToDatePaise)}</em>
            </div>
          </article>
        </div>
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">WHOLE-ORDER DEPOSIT BATCH</span>
            <h2>Submit COD remittance</h2>
            <p>Select complete COD orders collected at doorstep. Bank/UPI deposits require a unique UTR/slip reference and receipt proof.</p>
          </div>
        </div>

        {!data.openCollections.length ? (
          <p className="procurement-empty">No unremitted COD collections are currently held by you.</p>
        ) : (
          <form className="portal-stack" onSubmit={(event) => void submitRemittance(event)}>
            <div className="portal-table-wrap">
              <table className="portal-table">
                <thead>
                  <tr>
                    <th>Select</th>
                    <th>Collection #</th>
                    <th>Order #</th>
                    <th>Pharmacy</th>
                    <th>Date</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {data.openCollections.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <input
                          aria-label={`Select COD order ${row.orderNumber}`}
                          checked={Boolean(selectedIds[row.id])}
                          onChange={(event) => toggleCollection(row.id, event.target.checked)}
                          type="checkbox"
                        />
                      </td>
                      <td><strong>{row.collectionNumber}</strong></td>
                      <td>{row.orderNumber}</td>
                      <td>{row.vendorName}</td>
                      <td>{row.collectionDate}</td>
                      <td><strong>{inr(row.collectedAmountPaise)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="portal-form-grid">
              <label className="portal-field">
                <span>Selected whole-order total (COD-OD-09)</span>
                <input readOnly value={inr(selectedTotalPaise)} />
              </label>
              <label className="portal-field">
                <span>Claimed remittance amount (₹)</span>
                <input readOnly value={claimedRupees || "0.00"} />
              </label>
              <label className="portal-field">
                <span>Deposit mode *</span>
                <select
                  onChange={(event) => setDepositMode(event.target.value as typeof depositMode)}
                  value={depositMode}
                >
                  <option value="bank_deposit">Bank CDM / Branch Cash Deposit (→ GL 1012)</option>
                  <option value="upi_transfer">UPI Transfer (→ GL 1012)</option>
                  <option value="neft_imps">NEFT / IMPS (→ GL 1012)</option>
                  <option value="company_cash_office">Company Cash Office Handover (→ GL 1011)</option>
                </select>
              </label>
              <label className="portal-field">
                <span>{depositMode === "company_cash_office" ? "Cash receipt / slip ref (optional)" : "Unique UTR / CDM slip reference *"}</span>
                <input
                  maxLength={100}
                  onChange={(event) => setDepositReference(event.target.value)}
                  placeholder={depositMode === "company_cash_office" ? "OFF-RCPT-..." : "UTR / CDM slip number"}
                  required={depositMode !== "company_cash_office"}
                  value={depositReference}
                />
              </label>
              <label className="portal-field">
                <span>Deposit proof (JPG, PNG, PDF){depositMode !== "company_cash_office" ? " *" : " (optional)"}</span>
                <input
                  accept=".jpg,.jpeg,.png,.pdf"
                  aria-label="COD deposit proof file"
                  onChange={(event) => setProofFile(event.target.files?.[0] ?? null)}
                  type="file"
                />
              </label>
              <label className="portal-field">
                <span>Notes</span>
                <input
                  maxLength={250}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Branch location or deposit remarks"
                  value={notes}
                />
              </label>
            </div>

            <div className="panel-actions">
              <button
                className="portal-primary"
                disabled={busy || !selectedCollections.length}
                type="submit"
              >
                <Upload size={15} /> {busy ? "Submitting remittance…" : `Submit ${selectedCollections.length} order(s) (${inr(selectedTotalPaise)})`}
              </button>
            </div>
          </form>
        )}
      </section>

      <div className="portal-split">
        <section className="portal-panel">
          <h2>My remittance batches</h2>
          <div className="history-cards">
            {data.remittances.map((row) => (
              <article key={row.id}>
                <span><CheckCircle2 size={18} /></span>
                <div>
                  <strong>{row.remittanceNumber} · {row.status === "submitted" && receiptFor(row.id) ? "cash received" : row.status.replaceAll("_", " ")}</strong>
                  {receiptFor(row.id) && <small>Received {inr(receiptFor(row.id)!.receivedPaise)} on {receiptFor(row.id)!.receivedDate}{receiptFor(row.id)!.receivedPaise < receiptFor(row.id)!.expectedPaise ? ` · short by ${inr(receiptFor(row.id)!.expectedPaise - receiptFor(row.id)!.receivedPaise)}: ${receiptFor(row.id)!.notes}` : ""}</small>}
                  <small>
                    {row.depositMode.replaceAll("_", " ")} (GL {row.bankAccountCode}) · Ref: {row.depositReference} · {row.orderCount} order(s)
                  </small>
                  <em>
                    Allocated {inr(row.allocatedAmountPaise)} · Claimed {inr(row.claimedAmountPaise)} · Verified {inr(row.verifiedAmountPaise)}
                    {row.variancePaise !== 0 ? ` · Variance ${inr(row.variancePaise)}` : ""}
                    {row.rejectionReason ? ` · Rejected: ${row.rejectionReason}` : ""}
                  </em>
                </div>
                {row.proofDocumentId && (
                  <button
                    className="portal-outline"
                    disabled={busy}
                    onClick={() => void viewProof(row.proofDocumentId!, row.remittanceNumber)}
                    type="button"
                  >
                    Proof
                  </button>
                )}
              </article>
            ))}
            {!data.remittances.length && <p className="procurement-empty">No COD remittances submitted yet.</p>}
          </div>
        </section>

        <section className="portal-panel">
          <h2>Shortage & discrepancy notices</h2>
          <div className="history-cards">
            {data.discrepancies.map((row) => (
              <article key={row.id}>
                <span><AlertTriangle size={18} /></span>
                <div>
                  <strong>{row.discrepancyNumber} · {inr(row.amountPaise)}</strong>
                  <small>
                    {row.resolutionStatus.replaceAll("_", " ")} · Resolved {inr(row.resolvedPaise)} · Balance {inr(row.amountPaise - row.resolvedPaise)}
                  </small>
                  <em>
                    {row.recoveryReference ? `Ref: ${row.recoveryReference}` : row.approvalReason || "Awaiting recovery or Admin resolution"}
                  </em>
                </div>
              </article>
            ))}
            {!data.discrepancies.length && <p className="procurement-empty">No open or historical COD shortages.</p>}
          </div>
        </section>
      </div>
    </div>
  );
}
