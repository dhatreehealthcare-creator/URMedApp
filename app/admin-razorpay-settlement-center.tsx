"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, Upload } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./admin-screens.module.css";

type SettlementConfig = {
  platformStateCode: string;
  razorpaySupplierGstin: string;
  mdrGstAccountMode: string;
  autoSyncEnabled: number;
};

type SettlementOverviewSummary = {
  gl1110PlatformBalancePaise: number;
  gl1110LegacyVendorBalancePaise: number;
  unsettledCapturesCount: number;
  unsettledCapturesPaise: number;
  unsettledRefundsCount: number;
  unsettledRefundsPaise: number;
  expectedOpen1110Paise: number;
  reconciled1110: boolean;
  settledNetBankPaise: number;
  settledMdrFeePaise: number;
  settledFeeGstPaise: number;
  openExceptionCount: number;
};

type SettlementRow = {
  id: number;
  settlementNumber: string;
  providerSettlementId: string;
  utr: string;
  settlementDate: string;
  ingestionSource: string;
  accountingMode: string;
  grossCapturePaise: number;
  refundDeductionPaise: number;
  adjustmentPaise: number;
  feePaise: number;
  feeTaxPaise: number;
  cgstFeePaise: number;
  sgstFeePaise: number;
  igstFeePaise: number;
  netSettlementPaise: number;
  matchedGrossPaise: number;
  matchedRefundPaise: number;
  exceptionCount: number;
  supplierGstin: string;
  supplierStateCode: string;
  gstSupplyType: string;
  gstTaxMode: string;
  taxInvoiceNumber: string;
  taxInvoiceDate: string | null;
  gstr2bStatus: string;
  status: string;
  bankStatementRef: string;
  verificationDate: string | null;
  platformJournalEntryId: number | null;
};

type ExceptionRow = {
  id: number;
  exceptionNumber: string;
  settlementId: number;
  settlementNumber: string;
  providerSettlementId: string;
  settlementItemId: number | null;
  exceptionType: string;
  amountPaise: number;
  status: string;
  resolutionReason: string;
  resolutionJournalEntryId: number | null;
};

type SettlementDetail = {
  settlement: SettlementRow;
  items: Array<{
    id: number;
    entityType: string;
    providerEntityId: string;
    providerOrderId: string;
    orderNumber: string | null;
    refundReceipt: string | null;
    vendorName: string | null;
    grossAmountPaise: number;
    feePaise: number;
    taxPaise: number;
    netPaise: number;
    reconStatus: string;
    notes: string;
  }>;
  exceptions: ExceptionRow[];
};

type Clearing2200VendorRow = {
  vendorId: number;
  businessName: string;
  vendorNet2200ReceivablePaise: number;
};

function formatInr(paise: number): string {
  return `₹${(Number(paise || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function AdminRazorpaySettlementCenter() {
  const [summary, setSummary] = useState<SettlementOverviewSummary | null>(null);
  const [config, setConfig] = useState<SettlementConfig | null>(null);
  const [settlements, setSettlements] = useState<SettlementRow[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionRow[]>([]);
  const [clearingVendors, setClearingVendors] = useState<Clearing2200VendorRow[]>([]);
  const [platformPayable2200, setPlatformPayable2200] = useState<number>(0);
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  // Config inputs
  const [platformStateInput, setPlatformStateInput] = useState("36");
  const [supplierGstinInput, setSupplierGstinInput] = useState("");
  const [autoSyncInput, setAutoSyncInput] = useState(false);

  // API sync / CSV import
  const [syncSettlementId, setSyncSettlementId] = useState("");
  const [syncDate, setSyncDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [csvText, setCsvText] = useState("");

  // Inspect & verify
  const [selectedDetail, setSelectedDetail] = useState<SettlementDetail | null>(null);
  const [bankRefInput, setBankRefInput] = useState("");
  const [verificationDateInput, setVerificationDateInput] = useState(() => new Date().toISOString().slice(0, 10));
  const [verifyInvoiceNo, setVerifyInvoiceNo] = useState("");
  const [gstr2bStatusInput, setGstr2bStatusInput] = useState("pending_gstr2b");
  const [rejectReason, setRejectReason] = useState("");

  // Exception resolution
  const [resolvingExcId, setResolvingExcId] = useState<number | null>(null);
  const [resolutionAction, setResolutionAction] = useState("gst_evidence_verified");
  const [resolutionReason, setResolutionReason] = useState("");
  const [excSupplierGstin, setExcSupplierGstin] = useState("");
  const [excInvoiceNo, setExcInvoiceNo] = useState("");
  const [excInvoiceDate, setExcInvoiceDate] = useState("");
  const [excCgstPaise, setExcCgstPaise] = useState("");
  const [excSgstPaise, setExcSgstPaise] = useState("");
  const [excOrderId, setExcOrderId] = useState("");
  const [excPaymentRefundId, setExcPaymentRefundId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = statusFilter !== "all" ? `?status=${encodeURIComponent(statusFilter)}` : "";
      const response = await authenticatedFetch(`/api/admin/razorpay-settlements${qs}`, { cache: "no-store" });
      const payload = (await response.json()) as {
        error?: string;
        config: SettlementConfig;
        summary: SettlementOverviewSummary;
        settlements: SettlementRow[];
        exceptions: ExceptionRow[];
        interEntity2200Summary: { platformPayable2200Paise: number; vendors: Clearing2200VendorRow[] };
      };
      if (!response.ok) throw new Error(payload.error || "Unable to load Razorpay settlement ledger");
      setConfig(payload.config);
      setPlatformStateInput(payload.config.platformStateCode);
      setSupplierGstinInput(payload.config.razorpaySupplierGstin);
      setAutoSyncInput(payload.config.autoSyncEnabled === 1);
      setSummary(payload.summary);
      setSettlements(payload.settlements);
      setExceptions(payload.exceptions);
      setPlatformPayable2200(payload.interEntity2200Summary.platformPayable2200Paise);
      setClearingVendors(payload.interEntity2200Summary.vendors);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load settlement center");
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  async function inspectBatch(id: number) {
    setBusy(true);
    setError("");
    try {
      const res = await authenticatedFetch(`/api/admin/razorpay-settlements/${id}`, { cache: "no-store" });
      const payload = (await res.json()) as SettlementDetail & { error?: string };
      if (!res.ok) throw new Error(payload.error || "Failed to load settlement details");
      setSelectedDetail(payload);
      setVerifyInvoiceNo(payload.settlement.taxInvoiceNumber || "");
      setGstr2bStatusInput(payload.settlement.gstr2bStatus || "pending_gstr2b");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect settlement batch");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveConfig(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await authenticatedFetch("/api/admin/razorpay-settlements/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platformStateCode: platformStateInput,
          razorpaySupplierGstin: supplierGstinInput,
          autoSyncEnabled: autoSyncInput,
          reason: "Admin portal Razorpay settlement config update",
        }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(payload.error || "Unable to save settlement config");
      setNotice("Tax settings saved.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Config save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleApiSync(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await authenticatedFetch("/api/admin/razorpay-settlements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "api_sync",
          settlementId: syncSettlementId.trim() || undefined,
          settlementDate: syncDate || undefined,
        }),
      });
      const payload = (await res.json()) as { error?: string; synced?: Array<{ settlement: SettlementRow; duplicate: boolean }> };
      if (!res.ok) throw new Error(payload.error || "API sync failed");
      setNotice(`Fetched ${payload.synced?.length ?? 0} payout(s) from Razorpay. Nothing is final until you check them.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Razorpay API sync failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleCsvImport(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await authenticatedFetch("/api/admin/razorpay-settlements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "manual_csv", csvText }),
      });
      const payload = (await res.json()) as { error?: string; imported?: unknown[] };
      if (!res.ok) throw new Error(payload.error || "CSV import failed");
      setNotice(`Brought in ${payload.imported?.length ?? 0} payout(s) from the file.`);
      setCsvText("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "CSV import failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyBatch(e: FormEvent) {
    e.preventDefault();
    if (!selectedDetail) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await authenticatedFetch(`/api/admin/razorpay-settlements/${selectedDetail.settlement.id}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: `ui-verify-${selectedDetail.settlement.id}-${bankRefInput.trim()}`,
          bankStatementRef: bankRefInput,
          verificationDate: verificationDateInput,
          taxInvoiceNumber: verifyInvoiceNo || undefined,
        }),
      });
      const payload = (await res.json()) as { error?: string; settlement?: SettlementRow };
      if (!res.ok) throw new Error(payload.error || "Settlement verification failed");
      setNotice(`Payout ${payload.settlement?.settlementNumber ?? ""} confirmed.`);
      setBankRefInput("");
      await load();
      await inspectBatch(selectedDetail.settlement.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateGstr2b(e: FormEvent) {
    e.preventDefault();
    if (!selectedDetail) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await authenticatedFetch(`/api/admin/razorpay-settlements/${selectedDetail.settlement.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gstr2bStatus: gstr2bStatusInput,
          taxInvoiceNumber: verifyInvoiceNo,
        }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(payload.error || "Failed to update GSTR-2B status");
      setNotice("Tax invoice details saved.");
      await load();
      await inspectBatch(selectedDetail.settlement.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleRejectBatch() {
    if (!selectedDetail) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await authenticatedFetch(`/api/admin/razorpay-settlements/${selectedDetail.settlement.id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: rejectReason }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(payload.error || "Rejection failed");
      setNotice("Payout rejected.");
      setRejectReason("");
      await load();
      await inspectBatch(selectedDetail.settlement.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rejection failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveException(e: FormEvent) {
    e.preventDefault();
    if (!resolvingExcId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await authenticatedFetch(`/api/admin/razorpay-settlements/exceptions/${resolvingExcId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resolutionAction,
          reason: resolutionReason,
          supplierGstin: excSupplierGstin.trim() || undefined,
          taxInvoiceNumber: excInvoiceNo.trim() || undefined,
          taxInvoiceDate: excInvoiceDate.trim() || undefined,
          cgstFeePaise: excCgstPaise.trim() ? Number(excCgstPaise) : undefined,
          sgstFeePaise: excSgstPaise.trim() ? Number(excSgstPaise) : undefined,
          orderId: excOrderId.trim() ? Number(excOrderId) : undefined,
          paymentRefundId: excPaymentRefundId.trim() ? Number(excPaymentRefundId) : undefined,
        }),
      });
      const payload = (await res.json()) as { error?: string; settlement?: SettlementRow };
      if (!res.ok) throw new Error(payload.error || "Exception resolution failed");
      setNotice("Fixed.");
      setResolvingExcId(null);
      setResolutionReason("");
      await load();
      if (selectedDetail && payload.settlement && payload.settlement.id === selectedDetail.settlement.id) {
        await inspectBatch(selectedDetail.settlement.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Resolution failed");
    } finally {
      setBusy(false);
    }
  }

  const statusText = (status: string) => ({ exceptions_open: "Needs a look", ready_to_verify: "Ready to check", verified_posted: "Matched", verified_legacy: "Matched", rejected: "Rejected" } as Record<string, string>)[status] ?? status.replaceAll("_", " ");
  const statusTone = (status: string) => status.startsWith("verified") ? styles.green : status === "rejected" ? styles.grey : status === "exceptions_open" ? styles.red : styles.amber;
  const openExceptions = exceptions.filter((exc) => exc.status === "open_under_investigation");
  const exceptionLabel = (type: string) => type.replaceAll("_", " ");
  const canDecide = selectedDetail && !["verified_posted", "verified_legacy", "rejected"].includes(selectedDetail.settlement.status);

  return (
    <div className={styles.stack}>
      <section className={styles.screen}>
        <div className={styles.top}>
          <div><h2>Razorpay payouts</h2><p>Razorpay sends your online payments to the bank in batches. Check that each batch matches what customers paid.</p></div>
          <button className={styles.secondary} disabled={loading || busy} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button>
        </div>
        {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={16} /><span>{error}</span></div>}
        {notice && <div className={`${styles.notice} ${styles.noticeOk}`} role="status"><CheckCircle2 size={16} /><span>{notice}</span></div>}
        {loading && !summary && <div className={styles.empty}>Loading…</div>}

        {summary && <div className={styles.metrics}>
          <div className={styles.metric}><span>Paid to your bank</span><strong>{formatInr(summary.settledNetBankPaise)}</strong><small>after fees</small></div>
          <div className={styles.metric}><span>Razorpay fees and GST</span><strong>{formatInr(summary.settledMdrFeePaise + summary.settledFeeGstPaise)}</strong><small>fees {formatInr(summary.settledMdrFeePaise)} · GST {formatInr(summary.settledFeeGstPaise)}</small></div>
          <div className={`${styles.metric} ${summary.openExceptionCount > 0 ? styles.metricAlert : ""}`}><span>Not matched</span><strong>{summary.openExceptionCount}</strong><small>{summary.openExceptionCount === 0 ? "everything matches" : "need a look"}</small></div>
          <div className={styles.metric}><span>Not paid out yet</span><strong>{formatInr(summary.unsettledCapturesPaise)}</strong><small>{summary.unsettledCapturesCount} payment{summary.unsettledCapturesCount === 1 ? "" : "s"} · {summary.unsettledRefundsCount} refund{summary.unsettledRefundsCount === 1 ? "" : "s"} ({formatInr(summary.unsettledRefundsPaise)})</small></div>
        </div>}

        {openExceptions.length > 0 && <>
          <h3>Needs a look</h3>
          <ul className={styles.list}>{openExceptions.map((exc) => <li className={`${styles.todo} ${styles.todoAlert}`} key={exc.id}>
            <div className={styles.grow}><strong>{exceptionLabel(exc.exceptionType)} · {formatInr(exc.amountPaise)}</strong><span className={styles.sub}>Batch {exc.settlementNumber} · {exc.exceptionNumber}</span></div>
            <button className={styles.secondary} onClick={() => setResolvingExcId(exc.id)} type="button">Fix this</button>
          </li>)}</ul>
        </>}

        {resolvingExcId && (
          <form className={styles.formGrid} onSubmit={(e) => void handleResolveException(e)}>
            <label className={styles.field}><span>What will you do?</span>
              <select onChange={(e) => setResolutionAction(e.target.value)} value={resolutionAction}>
                <option value="gst_evidence_verified">I have checked the tax details</option>
                <option value="matched_manually">Match it to an order or refund myself</option>
                <option value="adjusted_to_5990">Write the difference off as a loss</option>
                <option value="adjusted_to_4330">Record the difference as a gain</option>
                <option value="dismissed_rejected">Ignore it (money held back, not a real difference)</option>
              </select></label>
            <label className={styles.field}><span>Reason (at least 5 characters)</span><input onChange={(e) => setResolutionReason(e.target.value)} required value={resolutionReason} /></label>
            {resolutionAction === "gst_evidence_verified" && <>
              <label className={styles.field}><span>Razorpay GSTIN</span><input onChange={(e) => setExcSupplierGstin(e.target.value)} value={excSupplierGstin} /></label>
              <label className={styles.field}><span>Tax invoice number</span><input onChange={(e) => setExcInvoiceNo(e.target.value)} value={excInvoiceNo} /></label>
              <label className={styles.field}><span>Tax invoice date</span><input onChange={(e) => setExcInvoiceDate(e.target.value)} type="date" value={excInvoiceDate} /></label>
              <label className={styles.field}><span>CGST in paise (Telangana only)</span><input min={0} onChange={(e) => setExcCgstPaise(e.target.value)} type="number" value={excCgstPaise} /></label>
              <label className={styles.field}><span>SGST in paise (Telangana only)</span><input min={0} onChange={(e) => setExcSgstPaise(e.target.value)} type="number" value={excSgstPaise} /></label>
            </>}
            {resolutionAction === "matched_manually" && <>
              <label className={styles.field}><span>Order number (ID)</span><input onChange={(e) => setExcOrderId(e.target.value)} value={excOrderId} /></label>
              <label className={styles.field}><span>Refund number (ID)</span><input onChange={(e) => setExcPaymentRefundId(e.target.value)} value={excPaymentRefundId} /></label>
            </>}
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy} type="submit">Save</button><button className={styles.secondary} onClick={() => setResolvingExcId(null)} type="button">Cancel</button></div>
          </form>
        )}
      </section>

      <section className={styles.screen}>
        <div className={styles.top}>
          <h2>Payouts</h2>
          <select aria-label="Show payouts" onChange={(e) => setStatusFilter(e.target.value)} value={statusFilter}>
            <option value="all">All payouts</option>
            <option value="exceptions_open">Needs a look</option>
            <option value="ready_to_verify">Ready to check</option>
            <option value="verified_posted">Matched</option>
            <option value="rejected">Rejected</option>
          </select>
        </div>
        <ul className={styles.list}>
          {settlements.map((row) => <li className={styles.card} key={row.id}>
            <div className={styles.cardHead}>
              <div className={styles.grow}><strong>{formatInr(row.netSettlementPaise)} on {row.settlementDate}</strong><span className={styles.sub}>Customers paid {formatInr(row.grossCapturePaise)} · refunds {formatInr(row.refundDeductionPaise)} · fees {formatInr(row.feePaise)} + GST {formatInr(row.feeTaxPaise)}</span><span className={styles.sub}>{row.providerSettlementId}{row.utr ? ` · bank ref ${row.utr}` : ""}</span></div>
              <span className={`${styles.pill} ${statusTone(row.status)}`}>{statusText(row.status)}{row.exceptionCount > 0 ? ` · ${row.exceptionCount} to fix` : ""}</span>
            </div>
            <div className={styles.actions}><button className={styles.secondary} disabled={busy} onClick={() => void inspectBatch(row.id)} type="button">{["verified_posted", "verified_legacy", "rejected"].includes(row.status) ? "See details" : "Check this payout"}</button></div>
          </li>)}
          {settlements.length === 0 && <li className={styles.empty}><strong>No payouts yet</strong>They appear here after Razorpay pays out, or after you bring them in below.</li>}
        </ul>
      </section>

      {selectedDetail && (
        <section className={styles.screen} aria-label="Payout details">
          <div className={styles.top}>
            <div><h2>Payout {selectedDetail.settlement.settlementNumber}</h2><p>{selectedDetail.settlement.providerSettlementId} · Razorpay GSTIN {selectedDetail.settlement.supplierGstin || "not set"}</p></div>
            <button className={styles.secondary} onClick={() => setSelectedDetail(null)} type="button">Close</button>
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Type</th><th>Order or refund</th><th>Paid</th><th>Fee + GST</th><th>You get</th><th>Match</th></tr></thead>
              <tbody>{selectedDetail.items.map((item) => <tr key={item.id}><td>{item.entityType}</td><td>{item.orderNumber || item.refundReceipt || "Not found"}</td><td>{formatInr(item.grossAmountPaise)}</td><td>{formatInr(item.feePaise)} + {formatInr(item.taxPaise)}</td><td>{formatInr(item.netPaise)}</td><td>{item.reconStatus.replaceAll("_", " ")}</td></tr>)}</tbody>
            </table>
          </div>
          {canDecide && <>
            {selectedDetail.settlement.exceptionCount > 0 && <div className={`${styles.notice} ${styles.noticeInfo}`}>Fix the {selectedDetail.settlement.exceptionCount} item{selectedDetail.settlement.exceptionCount === 1 ? "" : "s"} that do not match before you confirm this payout.</div>}
            <form className={styles.formGrid} onSubmit={(e) => void handleVerifyBatch(e)}>
              <label className={styles.field}><span>Bank statement reference</span><input onChange={(e) => setBankRefInput(e.target.value)} required value={bankRefInput} /></label>
              <label className={styles.field}><span>Date it reached the bank</span><input onChange={(e) => setVerificationDateInput(e.target.value)} type="date" value={verificationDateInput} /></label>
              <label className={styles.field}><span>Razorpay tax invoice number</span><input onChange={(e) => setVerifyInvoiceNo(e.target.value)} value={verifyInvoiceNo} /></label>
              <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy || selectedDetail.settlement.exceptionCount > 0} type="submit">Confirm payout reached the bank</button></div>
            </form>
            <div className={styles.stack}>
              <label className={styles.field}><span>Reject this payout? Say why (at least 5 characters)</span><input onChange={(e) => setRejectReason(e.target.value)} value={rejectReason} /></label>
              <div className={styles.actions}><button className={styles.danger} disabled={busy || rejectReason.trim().length < 5} onClick={() => void handleRejectBatch()} type="button">Reject payout</button></div>
            </div>
          </>}
          <details className={styles.fold}>
            <summary>Tax invoice and GSTR-2B</summary>
            <div className={styles.foldBody}>
              <form className={styles.formGrid} onSubmit={(e) => void handleUpdateGstr2b(e)}>
                <label className={styles.field}><span>GSTR-2B status</span>
                  <select onChange={(e) => setGstr2bStatusInput(e.target.value)} value={gstr2bStatusInput}>
                    <option value="not_applicable">Not needed</option><option value="pending_gstr2b">Waiting</option><option value="matched_gstr2b">Matched</option><option value="mismatch_gstr2b">Does not match</option>
                  </select></label>
                <label className={styles.field}><span>Tax invoice number</span><input onChange={(e) => setVerifyInvoiceNo(e.target.value)} value={verifyInvoiceNo} /></label>
                <div className={`${styles.actions} ${styles.wide}`}><button className={styles.secondary} disabled={busy} type="submit">Save</button></div>
              </form>
            </div>
          </details>
        </section>
      )}

      <details className={styles.fold}>
        <summary>Tax settings</summary>
        <div className={styles.foldBody}>
          <form className={styles.formGrid} onSubmit={(e) => void handleSaveConfig(e)}>
            <label className={styles.field}><span>Your GST state code</span><input maxLength={2} onChange={(e) => setPlatformStateInput(e.target.value)} value={platformStateInput} /></label>
            <label className={styles.field}><span>Razorpay GSTIN (leave empty until confirmed)</span><input maxLength={15} onChange={(e) => setSupplierGstinInput(e.target.value)} value={supplierGstinInput} /></label>
            <label className={`${styles.wide} ${styles.row}`}><input checked={autoSyncInput} onChange={(e) => setAutoSyncInput(e.target.checked)} type="checkbox" /><span>Fetch payouts from Razorpay automatically (off unless you turn it on)</span></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy} type="submit">Save tax settings</button></div>
          </form>
          {config && <p className={styles.sub}>GST on Razorpay fees is treated as provisional until a verified tax invoice and GSTIN are on file.</p>}
        </div>
      </details>

      <details className={styles.fold}>
        <summary>Bring in payouts</summary>
        <div className={styles.foldBody}>
          <form className={styles.formGrid} onSubmit={(e) => void handleApiSync(e)}>
            <label className={styles.field}><span>Razorpay payout ID (optional)</span><input onChange={(e) => setSyncSettlementId(e.target.value)} placeholder="setl_…" value={syncSettlementId} /></label>
            <label className={styles.field}><span>Payout date</span><input onChange={(e) => setSyncDate(e.target.value)} type="date" value={syncDate} /></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.secondary} disabled={busy} type="submit"><RefreshCw size={15} /> Fetch from Razorpay</button></div>
          </form>
          <form className={styles.formGrid} onSubmit={(e) => void handleCsvImport(e)}>
            <label className={`${styles.field} ${styles.wide}`}><span>Or paste a payout file (CSV)</span><textarea onChange={(e) => setCsvText(e.target.value)} placeholder="settlement_id,settlement_utr,settlement_date,entity_id,type,order_id,amount_paise,fee_paise,tax_paise" rows={3} value={csvText} /></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.secondary} disabled={busy || !csvText.trim()} type="submit"><Upload size={15} /> Import file</button></div>
          </form>
        </div>
      </details>

      <details className={styles.fold}>
        <summary>For the accountant</summary>
        <div className={styles.foldBody}>
          {summary && <div className={styles.metrics}>
            <div className={styles.metric}><span>Razorpay clearing (account 1110)</span><strong>{formatInr(summary.gl1110PlatformBalancePaise)}</strong><small>should be {formatInr(summary.expectedOpen1110Paise)} · {summary.reconciled1110 ? "matches" : "does not match"}</small></div>
            <div className={styles.metric}><span>Amount owed to pharmacies (account 2200)</span><strong>{formatInr(platformPayable2200)}</strong></div>
          </div>}
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Pharmacy</th><th>Owed to them (COD + online)</th></tr></thead>
              <tbody>
                {clearingVendors.map((v) => <tr key={v.vendorId}><td>{v.businessName}</td><td><strong>{formatInr(v.vendorNet2200ReceivablePaise)}</strong></td></tr>)}
                {clearingVendors.length === 0 && <tr><td colSpan={2}>Nothing owed right now.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </div>
  );
}
