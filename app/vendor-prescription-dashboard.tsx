"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Filter,
  History,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  XCircle,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { MedicineNameAutocomplete } from "./catalog-autocomplete";

async function payload<T>(response: Response): Promise<T & { error?: string }> {
  const raw = await response.text();
  let result: Record<string, unknown> = {};
  try {
    result = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    result = {};
  }
  if (!response.ok) {
    throw new Error(typeof result.error === "string" && result.error ? result.error : `Request failed (${response.status})`);
  }
  return result as T & { error?: string };
}

export type PrescriptionItem = {
  id: number;
  productId: number | null;
  productName?: string | null;
  salePricePaise?: number | null;
  availableQuantity?: number | null;
  medicineText: string;
  dosageText: string;
  durationText: string;
  quantityApproved: number | null;
};

export type PrescriptionReviewHistoryItem = {
  id: number;
  decision: string;
  decisionLabel: string;
  notes: string;
  pharmacistId: number;
  pharmacistName: string;
  pharmacistRegNumber: string;
  reviewedAt: string;
};

export type PrescriptionLinkedOrderItem = {
  id: number;
  orderNumber: string;
  orderStatus: string;
  deliveryStatus: string;
  prescriptionStatus: string;
  paymentMethod: string;
  paymentStatus: string;
  totalPaise: number;
  branchId: number | null;
  branchName: string | null;
  createdAt: string;
};

export type PrescriptionAuditTimelineItem = {
  id: string;
  action: string;
  actionLabel: string;
  actorName: string;
  detail: string;
  createdAt: string;
};

export type VendorPrescriptionRecord = {
  id: number;
  prescriptionNumber: string;
  vendorId: number;
  branchId?: number | null;
  branchName?: string | null;
  assignedPharmacistId?: number | null;
  assignedPharmacistName?: string | null;
  reviewStartedAt?: string | null;
  replacedCount?: number;
  lastReplacedAt?: string | null;
  businessName: string;
  documentId: number;
  documentName: string;
  patientName: string;
  patientAddress: string;
  prescriberName: string;
  prescriberAddress: string;
  prescribedOn: string | null;
  serialNumber: string;
  status: string;
  friendlyStatus?: string;
  rejectionReason: string;
  reviewNotes?: string | null;
  orderNumbers?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  createdAt: string;
  reviewedAt: string | null;
  ageHours?: number;
  ageLabel?: string;
  ageingTier?: "none" | "recent" | "ageing" | "overdue";
  items?: PrescriptionItem[];
  reviewHistory?: PrescriptionReviewHistoryItem[];
  linkedOrders?: PrescriptionLinkedOrderItem[];
  auditTimeline?: PrescriptionAuditTimelineItem[];
};

type QueueSummary = {
  total: number;
  uploaded: number;
  under_review: number;
  clarification_required: number;
  approved: number;
  rejected: number;
  actionable: number;
};

type BranchOption = {
  id: number;
  name: string;
  branchCode: string;
  status: string;
};

type ViewerContext = {
  role: string;
  staffRole: string;
  staffBranchId: number | null;
  isVerifiedPharmacist: boolean;
  pharmacistId: number | null;
  pharmacistName: string | null;
};

type StructuredReviewRow = {
  productId: string;
  medicineText: string;
  dosageText: string;
  durationText: string;
  quantityApproved: string;
};

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = Date.parse(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  });
}

function statusPillLabel(record: VendorPrescriptionRecord): string {
  if (record.status === "uploaded") return "Pending review";
  if (record.status === "under_review") return "Under Review";
  if (record.friendlyStatus) return record.friendlyStatus;
  if (record.status === "clarification_required") return "Clearer Copy Required";
  if (record.status === "approved") return "Reviewed & Approved";
  if (record.status === "rejected") return "Rejected";
  return record.status.replaceAll("_", " ");
}

const emptySummary: QueueSummary = {
  total: 0,
  uploaded: 0,
  under_review: 0,
  clarification_required: 0,
  approved: 0,
  rejected: 0,
  actionable: 0,
};

export function VendorPrescriptionDashboard() {
  const [records, setRecords] = useState<VendorPrescriptionRecord[]>([]);
  const [summary, setSummary] = useState<QueueSummary>(emptySummary);
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [viewer, setViewer] = useState<ViewerContext | null>(null);
  const [selectedId, setSelectedId] = useState<number>(0);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [branchFilter, setBranchFilter] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [orderFilter, setOrderFilter] = useState<string>("");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");

  // Review state
  const [notesById, setNotesById] = useState<Record<number, string>>({});
  const [structuredById, setStructuredById] = useState<Record<number, StructuredReviewRow[]>>({});
  const [previewDoc, setPreviewDoc] = useState<{ documentId: number; url: string; mimeType: string } | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const previewUrlRef = useRef<string>("");
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, []);

  const fetchDocumentBlob = useCallback(async (documentId: number) => {
    const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
    if (!response.ok) {
      let msg = "Unable to load secured prescription document";
      try {
        const body = (await response.json()) as { error?: string };
        if (body.error) msg = body.error;
      } catch {
        // ignore non-json
      }
      throw new Error(msg);
    }
    const blob = await response.blob();
    return {
      url: URL.createObjectURL(blob),
      mimeType: response.headers.get("content-type") || blob.type || "application/octet-stream",
    };
  }, []);

  const loadDocumentPreview = useCallback(
    async (documentId: number) => {
      if (previewDoc?.documentId === documentId) return;
      setBusy(`preview-${documentId}`);
      setError("");
      try {
        const { url, mimeType } = await fetchDocumentBlob(documentId);
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = url;
        setPreviewDoc({ documentId, url, mimeType });
        setZoomed(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load document preview");
      } finally {
        setBusy("");
      }
    },
    [fetchDocumentBlob, previewDoc],
  );

  const openDocumentInNewTab = useCallback(
    async (documentId: number) => {
      setBusy(`open-${documentId}`);
      setError("");
      try {
        const { url } = await fetchDocumentBlob(documentId);
        window.open(url, "_blank", "noopener,noreferrer");
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unable to open document");
      } finally {
        setBusy("");
      }
    },
    [fetchDocumentBlob],
  );

  const downloadDocumentSafely = useCallback(
    async (documentId: number, filename: string) => {
      setBusy(`download-${documentId}`);
      setError("");
      try {
        const { url } = await fetchDocumentBlob(documentId);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename || `prescription-${documentId}`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unable to download document");
      } finally {
        setBusy("");
      }
    },
    [fetchDocumentBlob],
  );

  const loadQueue = useCallback(
    async (overrideFilters?: {
      status?: string;
      branch?: string;
      q?: string;
      orderNumber?: string;
      from?: string;
      to?: string;
    }) => {
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams();
        const s = overrideFilters?.status ?? statusFilter;
        const b = overrideFilters?.branch ?? branchFilter;
        const q = overrideFilters?.q ?? searchQuery;
        const ord = overrideFilters?.orderNumber ?? orderFilter;
        const f = overrideFilters?.from ?? fromDate;
        const t = overrideFilters?.to ?? toDate;
        if (s && s !== "all") params.set("status", s);
        if (b) params.set("branchId", b);
        if (q.trim()) params.set("q", q.trim());
        if (ord.trim()) params.set("orderNumber", ord.trim());
        if (f) params.set("from", f);
        if (t) params.set("to", t);

        const qs = params.toString();
        const res = await authenticatedFetch(`/api/prescriptions${qs ? `?${qs}` : ""}`, { cache: "no-store" });
        const data = await payload<{
          prescriptions: VendorPrescriptionRecord[];
          summary?: QueueSummary;
          branches?: BranchOption[];
          staffBranchId?: number | null;
          viewer?: ViewerContext;
        }>(res);
        setRecords(data.prescriptions ?? []);
        if (data.summary) setSummary(data.summary);
        if (Array.isArray(data.branches)) setBranches(data.branches);
        if (data.viewer) {
          setViewer(data.viewer);
          if (data.viewer.staffBranchId && !branchFilter) {
            setBranchFilter(String(data.viewer.staffBranchId));
          }
        }
        setSelectedId((prev) => {
          if (prev && (data.prescriptions ?? []).some((item: VendorPrescriptionRecord) => item.id === prev)) return prev;
          return data.prescriptions?.[0]?.id ?? 0;
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load prescription queue");
      } finally {
        setLoading(false);
      }
    },
    [branchFilter, fromDate, orderFilter, searchQuery, statusFilter, toDate],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void loadQueue(), 0);
    return () => window.clearTimeout(timer);
    // Initial mount load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = useMemo(
    () => records.find((item) => item.id === selectedId) ?? records[0] ?? null,
    [records, selectedId],
  );

  useEffect(() => {
    const docId = selected?.documentId;
    if (!docId) return;
    const timer = window.setTimeout(() => void loadDocumentPreview(docId), 0);
    return () => window.clearTimeout(timer);
    // Load inline preview automatically when selection changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, selected?.documentId]);

  const startReview = async (prescriptionId: number) => {
    setBusy(`start-${prescriptionId}`);
    setError("");
    setMessage("");
    try {
      const res = await authenticatedFetch(`/api/prescriptions/${prescriptionId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start_review" }),
      });
      const data = await payload<{ status: string; pharmacist: string; alreadyClaimed?: boolean }>(res);
      setMessage(
        data.alreadyClaimed
          ? `Assigned to you (${data.pharmacist}) — continue clinical verification.`
          : `Started review as ${data.pharmacist}. Prescription is now Under Review.`,
      );
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start prescription review");
      await loadQueue();
    } finally {
      setBusy("");
    }
  };

  const submitDecision = async (
    prescriptionId: number,
    decision: "approved" | "clarification_required" | "rejected",
  ) => {
    const note = (notesById[prescriptionId] ?? "").trim();
    if (decision !== "approved" && note.length < 5) {
      setError("Enter a clear clinical note (at least 5 characters) explaining why clarification or rejection is needed.");
      return;
    }
    setBusy(`review-${prescriptionId}`);
    setError("");
    setMessage("");
    try {
      const rows = (structuredById[prescriptionId] ?? []).map((row) => ({
        productId: row.productId ? Number(row.productId) : null,
        medicineText: row.medicineText,
        dosageText: row.dosageText,
        durationText: row.durationText,
        quantityApproved: row.quantityApproved ? Number(row.quantityApproved) : null,
      }));
      const res = await authenticatedFetch(`/api/prescriptions/${prescriptionId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "decide", decision, notes: note, items: rows }),
      });
      const data = await payload<{ decision: string; pharmacist: string }>(res);
      setMessage(
        `Decision recorded: ${data.decision.replaceAll("_", " ")} by ${data.pharmacist}. Linked order holds and customer notifications were updated.`,
      );
      setNotesById((prev) => ({ ...prev, [prescriptionId]: "" }));
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit review decision");
      await loadQueue();
    } finally {
      setBusy("");
    }
  };

  const addMedicineRow = (prescriptionId: number) => {
    setStructuredById((prev) => ({
      ...prev,
      [prescriptionId]: [
        ...(prev[prescriptionId] ?? []),
        { productId: "", medicineText: "", dosageText: "", durationText: "", quantityApproved: "1" },
      ],
    }));
  };

  const updateMedicineRow = (
    prescriptionId: number,
    index: number,
    field: keyof StructuredReviewRow,
    value: string,
  ) => {
    setStructuredById((prev) => {
      const list = [...(prev[prescriptionId] ?? [])];
      if (!list[index]) return prev;
      list[index] = { ...list[index], [field]: value };
      return { ...prev, [prescriptionId]: list };
    });
  };

  const removeMedicineRow = (prescriptionId: number, index: number) => {
    setStructuredById((prev) => {
      const list = [...(prev[prescriptionId] ?? [])];
      list.splice(index, 1);
      return { ...prev, [prescriptionId]: list };
    });
  };

  const resetFilters = () => {
    const lockedBranch = viewer?.staffBranchId ? String(viewer.staffBranchId) : "";
    setStatusFilter("all");
    setBranchFilter(lockedBranch);
    setSearchQuery("");
    setOrderFilter("");
    setFromDate("");
    setToDate("");
    void loadQueue({ status: "all", branch: lockedBranch, q: "", orderNumber: "", from: "", to: "" });
  };

  const queueTabs = [
    { key: "all", label: "All prescriptions", count: summary.total },
    { key: "uploaded", label: "Pending review", count: summary.uploaded },
    { key: "under_review", label: "Under review", count: summary.under_review },
    { key: "clarification_required", label: "Clarification requested", count: summary.clarification_required },
    { key: "approved", label: "Approved", count: summary.approved },
    { key: "rejected", label: "Rejected", count: summary.rejected },
  ];

  const canActOnSelected = Boolean(
    selected
    && viewer?.isVerifiedPharmacist
    && (selected.status === "uploaded" || selected.status === "under_review")
    && (
      selected.status !== "under_review"
      || !selected.assignedPharmacistId
      || selected.assignedPharmacistId === viewer.pharmacistId
    ),
  );

  return (
    <section className="portal-panel rx-dashboard-shell" aria-label="Pharmacist prescription review dashboard">
      <div className="portal-panel-heading">
        <div>
          <span className="portal-kicker">PHARMACIST VERIFICATION</span>
          <h2>Prescription Review Dashboard</h2>
          <p>
            Review uploaded customer prescriptions, inspect original documents safely, verify medicines,
            and release or hold linked pharmacy orders with a complete audit trail.
          </p>
        </div>
        <div className="rx-head-actions">
          {viewer?.isVerifiedPharmacist ? (
            <span className="rx-pharmacist-chip verified">
              <ShieldCheck size={15} /> Verified pharmacist: {viewer.pharmacistName}
            </span>
          ) : (
            <span className="rx-pharmacist-chip restricted">
              <ShieldAlert size={15} /> Read-only view (verified pharmacist required to approve/reject)
            </span>
          )}
          <button
            className="portal-outline"
            disabled={loading}
            onClick={() => void loadQueue()}
            type="button"
          >
            <RefreshCw size={15} /> Refresh queue
          </button>
        </div>
      </div>

      {error && (
        <p className="field-error rx-banner" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="field-success rx-banner" role="status">
          {message}
        </p>
      )}

      {/* Queue stage counters */}
      <div className="rx-summary-strip" role="tablist" aria-label="Prescription queue status tabs">
        {queueTabs.map((tab) => (
          <button
            aria-selected={statusFilter === tab.key}
            className={`rx-summary-pill ${statusFilter === tab.key ? "active" : ""}`}
            key={tab.key}
            onClick={() => {
              setStatusFilter(tab.key);
              void loadQueue({ status: tab.key });
            }}
            role="tab"
            type="button"
          >
            <span>{tab.label}</span>
            <strong>{tab.count}</strong>
          </button>
        ))}
      </div>

      {/* Filter toolbar */}
      <form
        className="rx-filter-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void loadQueue();
        }}
      >
        <label className="rx-filter-field search">
          <Search size={15} aria-hidden="true" />
          <input
            aria-label="Search prescription, patient, customer, or doctor"
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search Rx #, patient, customer, prescriber..."
            type="search"
            value={searchQuery}
          />
        </label>
        <label className="rx-filter-field">
          <FileText size={15} aria-hidden="true" />
          <input
            aria-label="Filter by order number"
            onChange={(e) => setOrderFilter(e.target.value)}
            placeholder="Order # (e.g. ORD-)"
            type="text"
            value={orderFilter}
          />
        </label>
        <label className="rx-filter-field">
          <Building2 size={15} aria-hidden="true" />
          <select
            aria-label="Filter by branch"
            disabled={Boolean(viewer?.staffBranchId)}
            onChange={(e) => setBranchFilter(e.target.value)}
            value={branchFilter}
          >
            <option value="">All branches</option>
            {branches.map((branch) => (
              <option key={branch.id} value={String(branch.id)}>
                {branch.name} ({branch.branchCode})
              </option>
            ))}
          </select>
        </label>
        <label className="rx-filter-field date">
          <Calendar size={15} aria-hidden="true" />
          <input
            aria-label="From date"
            onChange={(e) => setFromDate(e.target.value)}
            title="From submission date"
            type="date"
            value={fromDate}
          />
        </label>
        <label className="rx-filter-field date">
          <Calendar size={15} aria-hidden="true" />
          <input
            aria-label="To date"
            onChange={(e) => setToDate(e.target.value)}
            title="To submission date"
            type="date"
            value={toDate}
          />
        </label>
        <div className="rx-filter-buttons">
          <button className="portal-secondary" disabled={loading} type="submit">
            <Filter size={14} /> Apply
          </button>
          <button className="portal-outline" disabled={loading} onClick={resetFilters} type="button">
            Reset
          </button>
        </div>
      </form>

      {loading ? (
        <div className="recovery-loading">
          <span className="catalogue-loader" /> Loading prescription verification queue…
        </div>
      ) : records.length === 0 ? (
        <div className="rx-empty-state">
          <FileText size={26} />
          <strong>No prescriptions match the current queue filters</strong>
          <p>Adjust your status tab, branch filter, or date range to see other prescriptions.</p>
        </div>
      ) : (
        <div className="rx-workbench">
          {/* Left Queue List */}
          <div className="rx-queue-list" role="list">
            {records.map((record) => {
              const isSelected = selected?.id === record.id;
              return (
                <button
                  aria-pressed={isSelected}
                  className={`rx-queue-card ${isSelected ? "selected" : ""}`}
                  key={record.id}
                  onClick={() => setSelectedId(record.id)}
                  type="button"
                >
                  <div className="rx-queue-top">
                    <strong>{record.prescriptionNumber}</strong>
                    <span className={`status-pill ${record.status}`}>{statusPillLabel(record)}</span>
                  </div>
                  <div className="rx-queue-meta">
                    <span>Patient: {record.patientName}</span>
                    {record.customerName && <small>Customer: {record.customerName}</small>}
                    {record.branchName && (
                      <small>
                        <Building2 size={12} /> {record.branchName}
                      </small>
                    )}
                  </div>
                  <div className="rx-queue-badges">
                    {record.ageLabel && (
                      <span className={`rx-age-badge ${record.ageingTier ?? "recent"}`}>
                        <Clock size={12} /> {record.ageLabel}
                      </span>
                    )}
                    {(record.replacedCount ?? 0) > 0 && (
                      <span className="rx-meta-chip">Replaced {record.replacedCount}×</span>
                    )}
                    {record.orderNumbers && (
                      <span className="rx-meta-chip order">Orders: {record.orderNumbers}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Detailed Inspector & Pharmacist Decision Workspace */}
          {selected && (
            <div className="rx-inspector-pane">
              <div className="rx-inspector-header">
                <div>
                  <div className="rx-inspector-title-row">
                    <h3>{selected.prescriptionNumber}</h3>
                    <span className={`status-pill ${selected.status}`}>{statusPillLabel(selected)}</span>
                    {selected.ageLabel && (
                      <span className={`rx-age-badge ${selected.ageingTier ?? "recent"}`}>
                        <Clock size={12} /> {selected.ageLabel}
                      </span>
                    )}
                  </div>
                  <p className="rx-inspector-sub">
                    Submitted {formatDateTime(selected.createdAt)}
                    {selected.lastReplacedAt ? ` · Resubmitted ${formatDateTime(selected.lastReplacedAt)}` : ""}
                    {selected.branchName ? ` · Branch: ${selected.branchName}` : ""}
                  </p>
                </div>
                {selected.status === "uploaded" && viewer?.isVerifiedPharmacist && (
                  <button
                    className="portal-secondary"
                    disabled={busy === `start-${selected.id}`}
                    onClick={() => void startReview(selected.id)}
                    type="button"
                  >
                    <UserCheck size={15} /> {busy === `start-${selected.id}` ? "Claiming..." : "Start Review"}
                  </button>
                )}
              </div>

              {/* Clinical lock warning if under review by someone else */}
              {selected.status === "under_review"
                && selected.assignedPharmacistId
                && selected.assignedPharmacistId !== viewer?.pharmacistId && (
                <div className="rx-clarification-alert" role="status">
                  <ShieldAlert size={16} />
                  <div>
                    <strong>Currently locked under review</strong>
                    <small>
                      Assigned to {selected.assignedPharmacistName || "another verified pharmacist"} since{" "}
                      {formatDateTime(selected.reviewStartedAt)}.
                    </small>
                  </div>
                </div>
              )}

              {/* Customer / Patient / Prescriber Context Grid */}
              <div className="rx-context-grid">
                <div className="rx-context-card">
                  <small>Patient & Prescriber</small>
                  <strong>{selected.patientName}</strong>
                  <span>{selected.patientAddress || "Address on file"}</span>
                  <em>
                    Prescriber: Dr. {selected.prescriberName}
                    {selected.prescribedOn ? ` (${selected.prescribedOn})` : ""}
                  </em>
                  {selected.serialNumber && <em>Serial #: {selected.serialNumber}</em>}
                </div>
                <div className="rx-context-card">
                  <small>Customer & Linked Orders</small>
                  <strong>{selected.customerName || "Customer account"}</strong>
                  {selected.customerPhone && <span>{selected.customerPhone}</span>}
                  {selected.linkedOrders && selected.linkedOrders.length > 0 ? (
                    <div className="rx-linked-orders-list">
                      {selected.linkedOrders.map((ord) => (
                        <div className="rx-linked-order-row" key={ord.id}>
                          <strong>{ord.orderNumber}</strong>
                          <span>
                            ₹{(ord.totalPaise / 100).toFixed(2)} · {ord.paymentMethod.toUpperCase()} ({ord.paymentStatus})
                          </span>
                          <small>
                            Order: {ord.orderStatus.replaceAll("_", " ")} · Rx: {ord.prescriptionStatus.replaceAll("_", " ")}
                          </small>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <em>Standalone upload (not yet attached to checkout order)</em>
                  )}
                </div>
              </div>

              {/* Document Preview Stage */}
              <div className="rx-inline-viewer rx-inspector-viewer">
                <div className="rx-preview-head">
                  <strong>
                    Uploaded document: {selected.documentName}
                    {(selected.replacedCount ?? 0) > 0 ? ` (Revision #${(selected.replacedCount ?? 0) + 1})` : ""}
                  </strong>
                  <div className="rx-preview-actions-inline">
                    {previewDoc?.mimeType.startsWith("image/") && (
                      <button
                        className="portal-outline"
                        onClick={() => setZoomed((z) => !z)}
                        type="button"
                      >
                        {zoomed ? <ZoomOut size={14} /> : <ZoomIn size={14} />} {zoomed ? "Fit view" : "Zoom"}
                      </button>
                    )}
                    <button
                      className="portal-outline"
                      disabled={busy === `open-${selected.documentId}`}
                      onClick={() => void openDocumentInNewTab(selected.documentId)}
                      type="button"
                    >
                      <ExternalLink size={14} /> Open tab
                    </button>
                    <button
                      className="portal-outline"
                      disabled={busy === `download-${selected.documentId}`}
                      onClick={() => void downloadDocumentSafely(selected.documentId, selected.documentName)}
                      type="button"
                    >
                      <Download size={14} /> Download
                    </button>
                    <button
                      className="portal-outline"
                      onClick={() => void loadDocumentPreview(selected.documentId)}
                      type="button"
                    >
                      <Eye size={14} /> Reload
                    </button>
                  </div>
                </div>
                {previewDoc && previewDoc.documentId === selected.documentId ? (
                  previewDoc.mimeType.includes("pdf") ? (
                    <iframe className="rx-pdf-frame tall" src={previewDoc.url} title={selected.documentName} />
                  ) : (
                    <div className={`rx-image-stage ${zoomed ? "zoomed" : ""}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img alt={selected.documentName} className="rx-image-frame tall" src={previewDoc.url} />
                    </div>
                  )
                ) : (
                  <p className="rx-preview-placeholder">Loading secured document preview…</p>
                )}
              </div>

              {/* Confirmed Medicines */}
              {selected.items && selected.items.length > 0 && (
                <div className="rx-confirmed-items">
                  <strong>Pharmacist confirmed medicines ({selected.items.length})</strong>
                  <ul>
                    {selected.items.map((item) => (
                      <li key={item.id}>
                        <div>
                          <span>{item.productName || item.medicineText}</span>
                          <small>
                            {[
                              item.dosageText,
                              item.durationText,
                              item.quantityApproved ? `Approved Qty ${item.quantityApproved}` : "",
                            ]
                              .filter(Boolean)
                              .join(" · ") || "Pharmacist confirmed"}
                          </small>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Active Pharmacist Review Action Form */}
              {(selected.status === "uploaded" || selected.status === "under_review") && (
                <div className="review-form rx-decision-panel">
                  <div className="rx-decision-head">
                    <strong>Pharmacist clinical decision</strong>
                    {selected.status === "uploaded" && (
                      <small>Click “Start Review” above to claim lock, or submit decision directly.</small>
                    )}
                  </div>
                  {!viewer?.isVerifiedPharmacist ? (
                    <p className="field-error">
                      Only an active, verified pharmacist registered under this pharmacy can approve, request
                      clarification on, or reject prescriptions.
                    </p>
                  ) : (
                    <>
                      <textarea
                        aria-label="Pharmacist review notes"
                        disabled={!canActOnSelected}
                        onChange={(event) =>
                          setNotesById((current) => ({ ...current, [selected.id]: event.target.value }))
                        }
                        placeholder="Pharmacist clinical review notes (required reason for Clearer Copy Required or Rejection)"
                        rows={3}
                        value={notesById[selected.id] || ""}
                      />
                      <div className="structured-rx-items">
                        <div className="structured-rx-head">
                          <span>Verified medicine lines (optional structured capture)</span>
                          <button
                            className="portal-outline"
                            disabled={!canActOnSelected}
                            onClick={() => addMedicineRow(selected.id)}
                            type="button"
                          >
                            <Plus size={14} /> Add medicine line
                          </button>
                        </div>
                        {(structuredById[selected.id] ?? []).map((row, index) => (
                          <div className="structured-rx-row" key={index}>
                            <input
                              aria-label="Catalog product ID"
                              onChange={(e) => updateMedicineRow(selected.id, index, "productId", e.target.value)}
                              placeholder="Product ID"
                              type="number"
                              value={row.productId}
                            />
                            <MedicineNameAutocomplete
                              onChange={(value) => updateMedicineRow(selected.id, index, "medicineText", value)}
                              onSelect={(suggestion) => updateMedicineRow(selected.id, index, "medicineText", suggestion.name)}
                              placeholder="Medicine name *"
                              value={row.medicineText}
                            />
                            <input
                              aria-label="Dosage"
                              onChange={(e) => updateMedicineRow(selected.id, index, "dosageText", e.target.value)}
                              placeholder="Dosage (e.g. 1-0-1)"
                              value={row.dosageText}
                            />
                            <input
                              aria-label="Duration"
                              onChange={(e) => updateMedicineRow(selected.id, index, "durationText", e.target.value)}
                              placeholder="Duration"
                              value={row.durationText}
                            />
                            <input
                              aria-label="Approved quantity"
                              min={1}
                              onChange={(e) =>
                                updateMedicineRow(selected.id, index, "quantityApproved", e.target.value)
                              }
                              placeholder="Qty"
                              type="number"
                              value={row.quantityApproved}
                            />
                            <button
                              aria-label="Remove medicine line"
                              className="portal-outline"
                              onClick={() => removeMedicineRow(selected.id, index)}
                              type="button"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                      </div>
                      <div className="review-actions">
                        <button
                          disabled={!canActOnSelected || busy === `review-${selected.id}`}
                          onClick={() => void submitDecision(selected.id, "approved")}
                          type="button"
                        >
                          <CheckCircle2 size={15} /> Approve (Reviewed)
                        </button>
                        <button
                          className="clarify"
                          disabled={!canActOnSelected || busy === `review-${selected.id}`}
                          onClick={() => void submitDecision(selected.id, "clarification_required")}
                          type="button"
                        >
                          <AlertTriangle size={15} /> Clearer Copy Required
                        </button>
                        <button
                          className="reject"
                          disabled={!canActOnSelected || busy === `review-${selected.id}`}
                          onClick={() => void submitDecision(selected.id, "rejected")}
                          type="button"
                        >
                          <XCircle size={15} /> Reject & Cancel Hold
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Audit & Review History Timeline */}
              <div className="rx-audit-history">
                <div className="rx-audit-head">
                  <History size={15} />
                  <strong>Audit & clinical review history</strong>
                </div>
                {selected.auditTimeline && selected.auditTimeline.length > 0 ? (
                  <ol className="rx-audit-list">
                    {selected.auditTimeline.map((entry) => (
                      <li key={entry.id}>
                        <div className="rx-audit-row-top">
                          <strong>{entry.actionLabel}</strong>
                          <small>{formatDateTime(entry.createdAt)}</small>
                        </div>
                        <small className="rx-audit-actor">By: {entry.actorName}</small>
                        {entry.detail && <p>{entry.detail}</p>}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="rx-audit-empty">No review events recorded yet.</p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
