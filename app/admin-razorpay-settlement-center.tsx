"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, IndianRupee, Landmark, RefreshCw, ShieldAlert, Upload } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";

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
      setNotice("Platform GST state & Razorpay supplier GSTIN settings saved.");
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
      setNotice(`Synced ${payload.synced?.length ?? 0} Razorpay settlement batch(es) (zero GL posted until verified).`);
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
      setNotice(`Imported ${payload.imported?.length ?? 0} settlement batch(es) from CSV.`);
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
      setNotice(`Settlement ${payload.settlement?.settlementNumber ?? ""} verified against bank credit.`);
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
      setNotice("GSTR-2B / Tax Invoice status updated.");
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
      setNotice("Settlement batch rejected and lines released.");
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
      setNotice("Exception resolved cleanly.");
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

  return (
    <div className="portal-stack">
      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">STAGE 2C.2E · PLATFORM GATEWAY CLEARING</span>
            <h2>Razorpay Settlement &amp; MDR Reconciliation</h2>
            <p>Ingest gateway settlements (API sync, webhook, CSV/JSON), verify MDR GST evidence, and post bank credits (1012) cleanly from 1110.</p>
          </div>
          <button className="portal-outline" disabled={loading || busy} onClick={() => void load()} type="button">
            <RefreshCw size={15} /> Refresh
          </button>
        </div>

        {error && (
          <div className="recovery-error">
            <AlertTriangle size={18} />
            <span><strong>Settlement error</strong><small>{error}</small></span>
          </div>
        )}
        {notice && (
          <div className="portal-note">
            <CheckCircle2 size={18} />
            <span><strong>Action recorded</strong><small>{notice}</small></span>
          </div>
        )}

        {summary && (
          <div className="portal-metrics">
            <article>
              <span className={summary.reconciled1110 ? "green" : "red"}><Landmark size={18} /></span>
              <div>
                <small>GL 1110 Platform Clearing</small>
                <strong>{formatInr(summary.gl1110PlatformBalancePaise)}</strong>
                <em>Expected open: {formatInr(summary.expectedOpen1110Paise)} · {summary.reconciled1110 ? "Reconciled" : "Variance detected"}</em>
              </div>
            </article>
            <article>
              <span className="blue"><IndianRupee size={18} /></span>
              <div>
                <small>Settled Net to Bank (1012)</small>
                <strong>{formatInr(summary.settledNetBankPaise)}</strong>
                <em>Unsettled captures: {summary.unsettledCapturesCount} ({formatInr(summary.unsettledCapturesPaise)})</em>
              </div>
            </article>
            <article>
              <span className="green"><CheckCircle2 size={18} /></span>
              <div>
                <small>MDR (5310) &amp; Provisional GST</small>
                <strong>{formatInr(summary.settledMdrFeePaise)}</strong>
                <em>Provisional ITC (152x): {formatInr(summary.settledFeeGstPaise)}</em>
              </div>
            </article>
            <article>
              <span className={summary.openExceptionCount > 0 ? "amber" : "green"}><ShieldAlert size={18} /></span>
              <div>
                <small>Open Recon Exceptions</small>
                <strong>{summary.openExceptionCount}</strong>
                <em>Unsettled refunds: {summary.unsettledRefundsCount} ({formatInr(summary.unsettledRefundsPaise)})</em>
              </div>
            </article>
          </div>
        )}
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">GST &amp; INGESTION SETTINGS</span>
            <h3>Platform State (36 Telangana), Authoritative Supplier GSTIN &amp; Ingestion</h3>
          </div>
        </div>
        <form className="portal-form-grid" onSubmit={(e) => void handleSaveConfig(e)}>
          <label className="portal-field">
            <span>Platform GST State Code</span>
            <input maxLength={2} onChange={(e) => setPlatformStateInput(e.target.value)} value={platformStateInput} />
          </label>
          <label className="portal-field">
            <span>Verified Razorpay Supplier GSTIN (empty until verified)</span>
            <input maxLength={15} onChange={(e) => setSupplierGstinInput(e.target.value)} placeholder="e.g. 29AAHCR..." value={supplierGstinInput} />
          </label>
          <label className="checkbox-row wide">
            <input checked={autoSyncInput} onChange={(e) => setAutoSyncInput(e.target.checked)} type="checkbox" />
            <span>Enable scheduled background sync (off by default)</span>
          </label>
          <div className="wide">
            <button className="portal-primary" disabled={busy} type="submit">Save GST Config</button>
          </div>
        </form>

        <div className="portal-form-grid" style={{ marginTop: "4px", alignItems: "start" }}>
          <form className="portal-form-grid one" style={{ padding: 0 }} onSubmit={(e) => void handleApiSync(e)}>
            <label className="portal-field">
              <span>Settlement ID (optional)</span>
              <input onChange={(e) => setSyncSettlementId(e.target.value)} placeholder="setl_..." value={syncSettlementId} />
            </label>
            <label className="portal-field">
              <span>Settlement Date</span>
              <input onChange={(e) => setSyncDate(e.target.value)} type="date" value={syncDate} />
            </label>
            <button className="portal-outline" disabled={busy} type="submit">
              <RefreshCw size={15} /> Sync from Razorpay API
            </button>
          </form>

          <form className="portal-form-grid one" style={{ padding: 0 }} onSubmit={(e) => void handleCsvImport(e)}>
            <label className="portal-field">
              <span>Manual Settlement CSV Import</span>
              <textarea
                onChange={(e) => setCsvText(e.target.value)}
                placeholder="settlement_id,settlement_utr,settlement_date,entity_id,type,order_id,amount_paise,fee_paise,tax_paise"
                rows={3}
                value={csvText}
              />
            </label>
            <button className="portal-outline" disabled={busy || !csvText.trim()} type="submit">
              <Upload size={15} /> Import CSV
            </button>
          </form>
        </div>
        {config && (
          <div className="portal-note">
            <span>
              <strong>ITC Policy: {config.mdrGstAccountMode}</strong>
              <small>Provisional only; requires verified invoice / supplier GSTIN.</small>
            </span>
          </div>
        )}
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">SETTLEMENT BATCHES</span>
            <h3>Bank Payout Batches</h3>
          </div>
          <div className="panel-actions">
            <select onChange={(e) => setStatusFilter(e.target.value)} value={statusFilter}>
              <option value="all">All statuses</option>
              <option value="exceptions_open">Exceptions open</option>
              <option value="ready_to_verify">Ready to verify</option>
              <option value="verified_posted">Verified (GL posted)</option>
              <option value="verified_legacy">Verified (Legacy)</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
        </div>

        <div className="portal-table-wrap">
        <table className="portal-table">
          <thead>
            <tr>
              <th>Batch #</th>
              <th>Razorpay ID / UTR</th>
              <th>Date</th>
              <th>Gross</th>
              <th>Refunds</th>
              <th>MDR / GST</th>
              <th>Net</th>
              <th>GST / GSTR-2B</th>
              <th>Status</th>
              <th>Inspect</th>
            </tr>
          </thead>
          <tbody>
            {settlements.map((row) => (
              <tr key={row.id}>
                <td><strong>{row.settlementNumber}</strong><br /><small>{row.accountingMode}</small></td>
                <td>{row.providerSettlementId}<br /><small>{row.utr || "—"}</small></td>
                <td>{row.settlementDate}</td>
                <td>{formatInr(row.grossCapturePaise)}</td>
                <td>{formatInr(row.refundDeductionPaise)}</td>
                <td>{formatInr(row.feePaise)} / {formatInr(row.feeTaxPaise)}</td>
                <td><strong>{formatInr(row.netSettlementPaise)}</strong></td>
                <td><small>{row.gstTaxMode}<br />{row.gstr2bStatus}</small></td>
                <td>{row.status} ({row.exceptionCount} exc)</td>
                <td>
                  <button className="portal-outline" onClick={() => void inspectBatch(row.id)} type="button">
                    <Eye size={14} /> Inspect
                  </button>
                </td>
              </tr>
            ))}
            {settlements.length === 0 && (
              <tr><td colSpan={10}>No settlement batches ingested yet.</td></tr>
            )}
          </tbody>
        </table>
        </div>
      </section>

      {selectedDetail && (
        <section className="portal-panel">
          <div className="portal-panel-heading compact">
            <div>
              <span className="portal-kicker">BATCH DETAIL</span>
              <h3>{selectedDetail.settlement.settlementNumber} ({selectedDetail.settlement.providerSettlementId})</h3>
              <p>
                Mode: <strong>{selectedDetail.settlement.accountingMode}</strong> · GST Mode: <strong>{selectedDetail.settlement.gstTaxMode}</strong> · Supplier GSTIN: <strong>{selectedDetail.settlement.supplierGstin || "Missing"}</strong>
              </p>
            </div>
          </div>

          <div className="portal-table-wrap">
          <table className="portal-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Provider Entity</th>
                <th>Local Order / Refund</th>
                <th>Gross</th>
                <th>Fee / Tax</th>
                <th>Net</th>
                <th>Recon Status</th>
              </tr>
            </thead>
            <tbody>
              {selectedDetail.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.entityType}</td>
                  <td>{item.providerEntityId}</td>
                  <td>{item.orderNumber || item.refundReceipt || "—"}</td>
                  <td>{formatInr(item.grossAmountPaise)}</td>
                  <td>{formatInr(item.feePaise)} / {formatInr(item.taxPaise)}</td>
                  <td>{formatInr(item.netPaise)}</td>
                  <td>{item.reconStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>

          {!["verified_posted", "verified_legacy", "rejected"].includes(selectedDetail.settlement.status) && (
            <div className="portal-form-grid" style={{ marginTop: "1rem" }}>
              <form className="portal-form-grid one" style={{ padding: 0 }} onSubmit={(e) => void handleVerifyBatch(e)}>
                <label className="portal-field">
                  <span>Bank Statement / UTR Credit Ref</span>
                  <input onChange={(e) => setBankRefInput(e.target.value)} placeholder="HDFC-STMT-..." required value={bankRefInput} />
                </label>
                <label className="portal-field">
                  <span>Verification Date</span>
                  <input onChange={(e) => setVerificationDateInput(e.target.value)} type="date" value={verificationDateInput} />
                </label>
                <label className="portal-field">
                  <span>Razorpay Tax Invoice #</span>
                  <input onChange={(e) => setVerifyInvoiceNo(e.target.value)} value={verifyInvoiceNo} />
                </label>
                <button
                  className="portal-primary"
                  disabled={busy || selectedDetail.settlement.exceptionCount > 0}
                  type="submit"
                >
                  Verify &amp; Post Settlement
                </button>
              </form>

              <div>
                <label>
                  <span>Rejection Reason</span>
                  <input onChange={(e) => setRejectReason(e.target.value)} placeholder="Minimum 5 chars" value={rejectReason} />
                </label>
                <button className="portal-outline" disabled={busy || rejectReason.trim().length < 5} onClick={() => void handleRejectBatch()} type="button">
                  Reject &amp; Release Lines
                </button>
              </div>
            </div>
          )}

          <form className="portal-form-grid" onSubmit={(e) => void handleUpdateGstr2b(e)} style={{ marginTop: "1rem" }}>
            <label>
              <span>GSTR-2B Reconciliation Status</span>
              <select onChange={(e) => setGstr2bStatusInput(e.target.value)} value={gstr2bStatusInput}>
                <option value="not_applicable">not_applicable</option>
                <option value="pending_gstr2b">pending_gstr2b</option>
                <option value="matched_gstr2b">matched_gstr2b</option>
                <option value="mismatch_gstr2b">mismatch_gstr2b</option>
              </select>
            </label>
            <label>
              <span>Tax Invoice Number</span>
              <input onChange={(e) => setVerifyInvoiceNo(e.target.value)} value={verifyInvoiceNo} />
            </label>
            <button className="portal-outline" disabled={busy} type="submit">Update GSTR-2B Status</button>
          </form>
        </section>
      )}

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">RECONCILIATION EXCEPTIONS</span>
            <h3>Open Discrepancies, Holdbacks &amp; Missing Tax Evidence</h3>
          </div>
        </div>
        <div className="portal-table-wrap">
        <table className="portal-table">
          <thead>
            <tr>
              <th>Exception #</th>
              <th>Settlement</th>
              <th>Type</th>
              <th>Amount</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {exceptions.map((exc) => (
              <tr key={exc.id}>
                <td>{exc.exceptionNumber}</td>
                <td>{exc.settlementNumber}</td>
                <td>{exc.exceptionType}</td>
                <td>{formatInr(exc.amountPaise)}</td>
                <td>{exc.status}</td>
                <td>
                  {exc.status === "open_under_investigation" && (
                    <button className="portal-outline" onClick={() => setResolvingExcId(exc.id)} type="button">Resolve</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>

        {resolvingExcId && (
          <form className="portal-form-grid" onSubmit={(e) => void handleResolveException(e)} style={{ marginTop: "1rem" }}>
            <label className="portal-field">
              <span>Resolution Action</span>
              <select onChange={(e) => setResolutionAction(e.target.value)} value={resolutionAction}>
                <option value="gst_evidence_verified">Verify Supplier GSTIN / Tax Evidence</option>
                <option value="matched_manually">Match Manually to Order / Refund</option>
                <option value="adjusted_to_5990">Write Off Variance to 5990</option>
                <option value="adjusted_to_4330">Credit Gain Variance to 4330</option>
                <option value="dismissed_rejected">Dismiss Non-Financial / Holdback</option>
              </select>
            </label>
            <label>
              <span>Audit Reason (&ge; 5 chars)</span>
              <input onChange={(e) => setResolutionReason(e.target.value)} required value={resolutionReason} />
            </label>
            {resolutionAction === "gst_evidence_verified" && (
              <>
                <label>
                  <span>Verified Supplier GSTIN</span>
                  <input onChange={(e) => setExcSupplierGstin(e.target.value)} value={excSupplierGstin} />
                </label>
                <label>
                  <span>Tax Invoice #</span>
                  <input onChange={(e) => setExcInvoiceNo(e.target.value)} value={excInvoiceNo} />
                </label>
                <label>
                  <span>Tax Invoice Date</span>
                  <input onChange={(e) => setExcInvoiceDate(e.target.value)} type="date" value={excInvoiceDate} />
                </label>
                <label>
                  <span>CGST Paise (if Telangana 36)</span>
                  <input min={0} onChange={(e) => setExcCgstPaise(e.target.value)} type="number" value={excCgstPaise} />
                </label>
                <label>
                  <span>SGST Paise (if Telangana 36)</span>
                  <input min={0} onChange={(e) => setExcSgstPaise(e.target.value)} type="number" value={excSgstPaise} />
                </label>
              </>
            )}
            {resolutionAction === "matched_manually" && (
              <>
                <label>
                  <span>Local Order ID</span>
                  <input onChange={(e) => setExcOrderId(e.target.value)} value={excOrderId} />
                </label>
                <label>
                  <span>Local Payment Refund ID</span>
                  <input onChange={(e) => setExcPaymentRefundId(e.target.value)} value={excPaymentRefundId} />
                </label>
              </>
            )}
            <button className="portal-primary" disabled={busy} type="submit">Submit Resolution</button>
          </form>
        )}
      </section>

      <section className="portal-panel">
        <div className="portal-panel-heading compact">
          <div>
            <span className="portal-kicker">RZP-OD-06 · READ-ONLY VIEW (PAYOUTS DEFERRED TO STAGE 2C.2F)</span>
            <h3>Inter-Entity Clearing (2200) Summary</h3>
            <p>Platform payable (2200 Cr net): <strong>{formatInr(platformPayable2200)}</strong></p>
          </div>
        </div>
        <div className="portal-table-wrap">
        <table className="portal-table">
          <thead>
            <tr>
              <th>Vendor ID</th>
              <th>Pharmacy Name</th>
              <th>Vendor 2200 Receivable (COD + Online)</th>
            </tr>
          </thead>
          <tbody>
            {clearingVendors.map((v) => (
              <tr key={v.vendorId}>
                <td>#{v.vendorId}</td>
                <td>{v.businessName}</td>
                <td><strong>{formatInr(v.vendorNet2200ReceivablePaise)}</strong></td>
              </tr>
            ))}
            {clearingVendors.length === 0 && (
              <tr><td colSpan={3}>Zero open inter-entity clearing balances.</td></tr>
            )}
          </tbody>
        </table>
        </div>
      </section>
    </div>
  );
}
