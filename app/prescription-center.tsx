"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Eye,
  FileCheck2,
  Plus,
  RefreshCw,
  ShoppingCart,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import { storefrontAddToCartUrl } from "../lib/storefront-navigation";

type ConfirmedItem = {
  id: number;
  productId: number | null;
  medicineText: string;
  dosageText: string;
  durationText: string;
  quantityApproved: number | null;
  productName: string | null;
  composition: string | null;
  dosageForm: string | null;
  packaging: string | null;
  unitsPerPack: number;
  inventoryId: number | null;
  salePricePaise: number | null;
  mrpPaise: number | null;
  unitPricePaise: number | null;
  availableQuantity: number | null;
  inStock: boolean;
};

type Prescription = {
  id: number;
  prescriptionNumber: string;
  vendorId: number;
  businessName: string;
  documentId: number;
  documentName: string;
  patientName: string;
  patientAddress: string;
  prescriberName: string;
  prescriberAddress: string;
  prescribedOn: string;
  serialNumber: string;
  status: string;
  statusLabel?: string;
  reviewDecision?: string | null;
  canReplaceBeforeReview?: boolean;
  rejectionReason: string;
  reviewNotes: string | null;
  orderNumbers: string | null;
  createdAt: string;
  customerName?: string;
  customerPhone?: string;
  items?: ConfirmedItem[];
};

type VendorOption = {
  vendorId: number;
  businessName: string;
};

type StructuredReviewRow = {
  productId: string;
  medicineText: string;
  dosageText: string;
  durationText: string;
  quantityApproved: string;
};

async function payload<T>(response: Response): Promise<T & { error?: string }> {
  const raw = await response.text();
  let result: Record<string, unknown> = {};
  try {
    result = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    result = { error: raw };
  }
  if (!response.ok) throw new Error(String(result.error || "The prescription request could not be completed"));
  return result as T & { error?: string };
}

function friendlyRxLabel(record: Pick<Prescription, "status" | "statusLabel">): string {
  if (record.statusLabel) return record.statusLabel;
  if (record.status === "uploaded") return "Under Review";
  if (record.status === "clarification_required") return "Clearer Copy Required";
  if (record.status === "approved" || record.status === "rejected") return "Reviewed";
  return record.status.replaceAll("_", " ");
}

function RxStatus({ record }: { record: Pick<Prescription, "status" | "statusLabel"> }) {
  const tone = record.status === "approved" ? "green" : record.status === "rejected" ? "red" : "amber";
  const label = friendlyRxLabel(record);
  const sub = record.status === "approved" ? " · Approved" : record.status === "rejected" ? " · Rejected" : "";
  return <span className={`portal-status ${tone}`}>{label}{sub}</span>;
}

export function PrescriptionCenter({
  role,
  vendorId = 0,
  selectedId = 0,
  onSelect,
}: {
  role: "customer" | "vendor";
  vendorId?: number;
  selectedId?: number;
  onSelect?: (id: number) => void;
}) {
  const [records, setRecords] = useState<Prescription[]>([]);
  const [vendorOptions, setVendorOptions] = useState<VendorOption[]>([]);
  const [chosenVendorId, setChosenVendorId] = useState(vendorId);
  const [file, setFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string>("");
  const selectFile = useCallback((nextFile: File | null) => {
    setFile(nextFile);
    setLocalPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextFile ? URL.createObjectURL(nextFile) : "";
    });
  }, []);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraNotice, setCameraNotice] = useState("");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fallbackCaptureRef = useRef<HTMLInputElement | null>(null);

  const [replacementId, setReplacementId] = useState(0);
  const [inlinePreviewDoc, setInlinePreviewDoc] = useState<{ documentId: number; url: string; mimeType: string } | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [structuredRows, setStructuredRows] = useState<Record<number, StructuredReviewRow[]>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      if (inlinePreviewDoc?.url) URL.revokeObjectURL(inlinePreviewDoc.url);
    };
  }, [inlinePreviewDoc]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraActive(false);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authenticatedFetch("/api/prescriptions", { cache: "no-store" });
      setRecords((await payload<{ prescriptions: Prescription[] }>(response)).prescriptions);
      if (role === "customer" && !vendorId) {
        const invRes = await authenticatedFetch("/api/inventory", { cache: "no-store" });
        if (invRes.ok) {
          const invData = (await invRes.json()) as {
            inventory?: Array<{ vendorId: number; businessName: string }>;
          };
          const seen = new Map<number, string>();
          for (const row of invData.inventory ?? []) {
            if (row.vendorId && row.businessName && !seen.has(row.vendorId)) {
              seen.set(row.vendorId, row.businessName);
            }
          }
          const list = Array.from(seen.entries()).map(([vid, businessName]) => ({ vendorId: vid, businessName }));
          setVendorOptions(list);
          if (list.length === 1) setChosenVendorId((prev) => prev || list[0].vendorId);
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Prescriptions are unavailable");
    } finally {
      setLoading(false);
    }
  }, [role, vendorId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const startCamera = async () => {
    setCameraNotice("");
    setError("");
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraNotice("Live webcam unavailable in this browser — opening device camera / file capture fallback.");
      fallbackCaptureRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      streamRef.current = stream;
      setCameraActive(true);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      }, 40);
    } catch {
      setCameraNotice("Camera permission was denied or unavailable. Select an image or use the mobile camera picker below.");
      fallbackCaptureRef.current?.click();
    }
  };

  const capturePhoto = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const captured = new File([blob], `prescription-camera-${Date.now()}.jpg`, { type: "image/jpeg" });
        selectFile(captured);
        stopCamera();
      },
      "image/jpeg",
      0.92,
    );
  };

  const toggleInlineDocument = async (documentId: number) => {
    if (inlinePreviewDoc?.documentId === documentId) {
      URL.revokeObjectURL(inlinePreviewDoc.url);
      setInlinePreviewDoc(null);
      return;
    }
    setBusy(`open-${documentId}`);
    setError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!response.ok) throw new Error((await response.text()) || "Document could not be opened");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      if (inlinePreviewDoc?.url) URL.revokeObjectURL(inlinePreviewDoc.url);
      setInlinePreviewDoc({ documentId, url: objectUrl, mimeType: blob.type || "application/octet-stream" });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Document could not be opened");
    } finally {
      setBusy("");
    }
  };

  const openDocumentTab = async (documentId: number) => {
    setBusy(`open-${documentId}`);
    setError("");
    try {
      const response = await authenticatedFetch(`/api/documents/${documentId}`, { cache: "no-store" });
      if (!response.ok) throw new Error((await response.text()) || "Document could not be opened");
      const objectUrl = URL.createObjectURL(await response.blob());
      window.open(objectUrl, "_blank", "noopener,noreferrer");
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Document could not be opened");
    } finally {
      setBusy("");
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const targetVendorId = replacementId
      ? records.find((record) => record.id === replacementId)?.vendorId || 0
      : vendorId || chosenVendorId;
    setBusy("upload");
    setError("");
    setMessage("");
    try {
      if (!targetVendorId) throw new Error("Choose a serving pharmacy before uploading a prescription");
      if (!file) throw new Error("Choose or capture a prescription image or PDF first");
      const uploadForm = new FormData();
      uploadForm.set("file", file);
      uploadForm.set("purpose", "prescription");
      const uploaded = await payload<{ document: { id: number } }>(
        await authenticatedFetch("/api/documents", { method: "POST", body: uploadForm }),
      );
      const response = await authenticatedFetch("/api/prescriptions", {
        method: "POST",
        body: JSON.stringify({
          ...Object.fromEntries(form.entries()),
          vendorId: targetVendorId,
          documentId: uploaded.document.id,
          replacePrescriptionId: replacementId || undefined,
        }),
      });
      const result = await payload<{ prescription: { id: number; prescriptionNumber: string }; prescriptions: Prescription[] }>(response);
      setRecords(result.prescriptions);
      onSelect?.(result.prescription.id);
      setReplacementId(0);
      selectFile(null);
      formElement.reset();
      setMessage(`Submission confirmed: ${result.prescription.prescriptionNumber} is now Under Review by the selected pharmacy.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Prescription could not be submitted");
    } finally {
      setBusy("");
    }
  };

  const addReviewMedicineRow = (prescriptionId: number) => {
    setStructuredRows((current) => ({
      ...current,
      [prescriptionId]: [
        ...(current[prescriptionId] ?? []),
        { productId: "", medicineText: "", dosageText: "", durationText: "", quantityApproved: "1" },
      ],
    }));
  };

  const updateReviewMedicineRow = (
    prescriptionId: number,
    index: number,
    field: keyof StructuredReviewRow,
    value: string,
  ) => {
    setStructuredRows((current) => {
      const next = [...(current[prescriptionId] ?? [])];
      next[index] = { ...next[index], [field]: value };
      return { ...current, [prescriptionId]: next };
    });
  };

  const removeReviewMedicineRow = (prescriptionId: number, index: number) => {
    setStructuredRows((current) => {
      const next = (current[prescriptionId] ?? []).filter((_, idx) => idx !== index);
      return { ...current, [prescriptionId]: next };
    });
  };

  const review = async (id: number, decision: "approved" | "rejected" | "clarification_required") => {
    setBusy(`review-${id}`);
    setError("");
    setMessage("");
    try {
      const rows = structuredRows[id] ?? [];
      const items = rows
        .map((row) => ({
          productId: row.productId.trim() ? Number(row.productId.trim()) : undefined,
          medicineText: row.medicineText.trim(),
          dosageText: row.dosageText.trim(),
          durationText: row.durationText.trim(),
          quantityApproved: row.quantityApproved.trim() ? Number(row.quantityApproved.trim()) : undefined,
        }))
        .filter((item) => item.medicineText || item.productId);
      const response = await authenticatedFetch(`/api/prescriptions/${id}/review`, {
        method: "POST",
        body: JSON.stringify({ decision, notes: notes[id] || "", items }),
      });
      const result = await payload<{ pharmacist: string }>(response);
      setMessage(`Review saved by ${result.pharmacist}.`);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Prescription review could not be saved");
    } finally {
      setBusy("");
    }
  };

  const effectiveVendorId = vendorId || chosenVendorId;
  const eligible = records.filter(
    (record) => record.vendorId === effectiveVendorId && !record.orderNumbers && ["uploaded", "approved"].includes(record.status),
  );

  if (loading) {
    return (
      <section className="portal-panel">
        <div className="recovery-loading"><span className="catalogue-loader" /> Loading secured prescriptions…</div>
      </section>
    );
  }

  return (
    <section className="portal-panel prescription-centre" id="upload-rx">
      <div className="portal-panel-heading">
        <div>
          <span className="portal-kicker">{role === "customer" ? "SECURE PRESCRIPTION" : "PHARMACIST REVIEW QUEUE"}</span>
          <h2>{role === "customer" ? "Upload and track prescriptions" : "Review prescription orders"}</h2>
          <p>
            {role === "customer"
              ? "Capture with your camera or upload JPG, PNG or PDF. Only your selected pharmacy and its verified pharmacist can view it."
              : "Only a verified pharmacist linked to this pharmacy can approve, request a clearer copy, or reject a prescription."}
          </p>
        </div>
        <button className="portal-outline" onClick={() => void load()} type="button">
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      {message && <div className="portal-success" role="status"><CheckCircle2 size={18} /><span>{message}</span></div>}
      {error && <div className="recovery-error" role="alert"><AlertTriangle size={18} /><span><strong>Prescription action needed</strong><small>{error}</small></span></div>}

      {role === "customer" && (
        <>
          <form className="portal-form-grid" onSubmit={submit}>
            {replacementId > 0 && (
              <div className="prescription-replacement wide">
                <AlertTriangle size={17} />
                <span>Replacing {records.find((record) => record.id === replacementId)?.prescriptionNumber} before final review</span>
                <button onClick={() => setReplacementId(0)} type="button">Cancel</button>
              </div>
            )}

            {!vendorId && !replacementId && (
              <label className="portal-field wide">
                <span>Select licensed pharmacy for review *</span>
                <select
                  onChange={(event) => setChosenVendorId(Number(event.target.value))}
                  required
                  value={chosenVendorId}
                >
                  <option value={0}>Choose an operational pharmacy…</option>
                  {vendorOptions.map((opt) => (
                    <option key={opt.vendorId} value={opt.vendorId}>{opt.businessName}</option>
                  ))}
                </select>
              </label>
            )}

            <label className="portal-field"><span>Patient name *</span><input name="patientName" required /></label>
            <label className="portal-field"><span>Prescription date *</span><input max={new Date().toISOString().slice(0, 10)} name="prescribedOn" required type="date" /></label>
            <label className="portal-field wide"><span>Patient address *</span><textarea name="patientAddress" required rows={2} /></label>
            <label className="portal-field"><span>Doctor / prescriber name *</span><input name="prescriberName" required /></label>
            <label className="portal-field"><span>Prescription serial number</span><input name="serialNumber" /></label>
            <label className="portal-field wide"><span>Prescriber address</span><textarea name="prescriberAddress" rows={2} /></label>

            <div className="portal-field wide rx-capture-box">
              <span>Prescription image or PDF *</span>
              <div className="rx-capture-actions">
                <button className="portal-outline" onClick={() => void startCamera()} type="button">
                  <Camera size={16} /> Take photo (camera)
                </button>
                <label className="file-control rx-upload-btn">
                  <Upload size={17} />
                  <span>{file?.name || "Upload JPG, PNG or PDF (max 8 MB)"}</span>
                  <input
                    accept=".jpg,.jpeg,.png,.pdf"
                    onChange={(event) => selectFile(event.target.files?.[0] || null)}
                    type="file"
                  />
                </label>
                <input
                  accept="image/jpeg,image/png"
                  capture="environment"
                  className="sr-only"
                  onChange={(event) => selectFile(event.target.files?.[0] || null)}
                  ref={fallbackCaptureRef}
                  type="file"
                />
              </div>

              {cameraNotice && <small className="camera-fallback-note">{cameraNotice}</small>}

              {cameraActive && (
                <div className="camera-preview-frame">
                  <video autoPlay muted playsInline ref={videoRef} />
                  <div className="camera-frame-controls">
                    <button className="portal-primary" onClick={capturePhoto} type="button">Capture photo</button>
                    <button className="portal-outline" onClick={stopCamera} type="button">Close camera</button>
                  </div>
                </div>
              )}

              {file && localPreviewUrl && (
                <div className="rx-pre-upload-preview">
                  <div className="rx-preview-head">
                    <strong>Preview before upload: {file.name}</strong>
                    <button className="portal-outline" onClick={() => selectFile(null)} type="button">
                      <Trash2 size={14} /> Clear / Replace file
                    </button>
                  </div>
                  {file.type === "application/pdf" ? (
                    <iframe className="rx-pdf-frame" src={localPreviewUrl} title="Selected prescription PDF preview" />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img alt="Selected prescription preview" className="rx-image-frame" src={localPreviewUrl} />
                  )}
                </div>
              )}
            </div>

            <button
              className="portal-primary wide"
              disabled={Boolean(busy) || (!replacementId && !effectiveVendorId)}
              type="submit"
            >
              {busy === "upload" ? "Validating and uploading…" : replacementId ? "Replace & resubmit prescription" : "Submit prescription for pharmacist review"}
            </button>
          </form>

          {vendorId > 0 && (
            <div className="available-prescriptions">
              <strong>Available for this order</strong>
              {eligible.length ? (
                eligible.map((record) => (
                  <button
                    className={selectedId === record.id ? "selected" : ""}
                    key={record.id}
                    onClick={() => onSelect?.(record.id)}
                    type="button"
                  >
                    <FileCheck2 size={17} />
                    <span>{record.prescriptionNumber}<small>{record.prescriberName} · {record.prescribedOn}</small></span>
                    <RxStatus record={record} />
                  </button>
                ))
              ) : (
                <small>No unused prescription has been submitted to this pharmacy.</small>
              )}
            </div>
          )}
        </>
      )}

      <div className="prescription-records">
        {records.length ? (
          records.map((record) => (
            <article key={record.id}>
              <div className="prescription-record-head">
                <span><FileCheck2 size={18} /></span>
                <div>
                  <strong>{record.prescriptionNumber}{record.customerName ? ` · ${record.customerName}` : ""}</strong>
                  <small>{record.businessName} · {record.documentName} · {new Date(record.createdAt).toLocaleString("en-IN")}</small>
                </div>
                <RxStatus record={record} />
              </div>

              <div className="prescription-meta">
                <span>Patient <b>{record.patientName}</b></span>
                <span>Prescriber <b>{record.prescriberName}</b></span>
                <span>Date <b>{record.prescribedOn}</b></span>
                {record.orderNumbers && <span>Order <b>{record.orderNumbers}</b></span>}
              </div>

              {(record.reviewNotes || record.rejectionReason) && (
                <p className="review-note">{record.reviewNotes || record.rejectionReason}</p>
              )}

              <div className="rx-record-actions">
                <button
                  className="document-open"
                  disabled={busy === `open-${record.documentId}`}
                  onClick={() => void toggleInlineDocument(record.documentId)}
                  type="button"
                >
                  <Eye size={15} /> {inlinePreviewDoc?.documentId === record.documentId ? "Hide preview" : "Preview document"}
                </button>
                <button
                  className="portal-outline"
                  disabled={busy === `open-${record.documentId}`}
                  onClick={() => void openDocumentTab(record.documentId)}
                  type="button"
                >
                  Open in new tab
                </button>
                {role === "customer" && (record.status === "uploaded" || record.status === "clarification_required" || record.canReplaceBeforeReview) && (
                  <button
                    className="resubmit-button"
                    onClick={() => {
                      setReplacementId(record.id);
                      document.querySelector("#upload-rx")?.scrollIntoView({ behavior: "smooth" });
                    }}
                    type="button"
                  >
                    <Upload size={15} /> {record.status === "clarification_required" ? "Upload clearer copy" : "Replace before review"}
                  </button>
                )}
              </div>

              {inlinePreviewDoc?.documentId === record.documentId && (
                <div className="rx-inline-viewer">
                  {inlinePreviewDoc.mimeType.includes("pdf") ? (
                    <iframe className="rx-pdf-frame" src={inlinePreviewDoc.url} title={`Prescription ${record.prescriptionNumber}`} />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img alt={`Prescription ${record.prescriptionNumber}`} className="rx-image-frame" src={inlinePreviewDoc.url} />
                  )}
                </div>
              )}

              {record.items && record.items.length > 0 && (
                <div className="rx-confirmed-items">
                  <strong>Pharmacist confirmed medicines ({record.items.length})</strong>
                  <ul>
                    {record.items.map((item) => (
                      <li key={item.id}>
                        <div>
                          <b>{item.productName || item.medicineText}</b>
                          <small>
                            {[
                              item.dosageText,
                              item.durationText,
                              item.quantityApproved ? `Approved qty: ${item.quantityApproved}` : "",
                              item.composition ?? "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        </div>
                        <div className="rx-item-price-stock">
                          {item.salePricePaise !== null ? (
                            <>
                              <strong>₹{(item.salePricePaise / 100).toFixed(2)}</strong>
                              <small>{item.inStock ? `${item.availableQuantity} in stock` : "Check stock"}</small>
                            </>
                          ) : (
                            <small>{item.inStock ? "In stock" : "Pharmacy stock check required"}</small>
                          )}
                          {role === "customer" && item.inventoryId && (
                            <button
                              className="portal-secondary"
                              onClick={() => window.location.assign(storefrontAddToCartUrl(item.inventoryId!))}
                              type="button"
                            >
                              <ShoppingCart size={13} /> Add to cart
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {role === "vendor" && record.status === "uploaded" && (
                <div className="review-form">
                  <textarea
                    onChange={(event) => setNotes((current) => ({ ...current, [record.id]: event.target.value }))}
                    placeholder="Pharmacist review notes (required for Clearer Copy Required or Rejection)"
                    rows={2}
                    value={notes[record.id] || ""}
                  />
                  <div className="structured-rx-items">
                    <div className="structured-rx-head">
                      <span>Confirmed medicine lines</span>
                      <button className="portal-outline" onClick={() => addReviewMedicineRow(record.id)} type="button">
                        <Plus size={14} /> Add medicine line
                      </button>
                    </div>
                    {(structuredRows[record.id] ?? []).map((row, index) => (
                      <div className="structured-rx-row" key={index}>
                        <input
                          onChange={(e) => updateReviewMedicineRow(record.id, index, "productId", e.target.value)}
                          placeholder="Catalog Product ID (optional)"
                          type="number"
                          value={row.productId}
                        />
                        <input
                          onChange={(e) => updateReviewMedicineRow(record.id, index, "medicineText", e.target.value)}
                          placeholder="Medicine name *"
                          value={row.medicineText}
                        />
                        <input
                          onChange={(e) => updateReviewMedicineRow(record.id, index, "dosageText", e.target.value)}
                          placeholder="Dosage (e.g. 1-0-1)"
                          value={row.dosageText}
                        />
                        <input
                          onChange={(e) => updateReviewMedicineRow(record.id, index, "durationText", e.target.value)}
                          placeholder="Duration (5 days)"
                          value={row.durationText}
                        />
                        <input
                          min="1"
                          onChange={(e) => updateReviewMedicineRow(record.id, index, "quantityApproved", e.target.value)}
                          placeholder="Qty"
                          type="number"
                          value={row.quantityApproved}
                        />
                        <button onClick={() => removeReviewMedicineRow(record.id, index)} type="button" aria-label="Remove line">
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="review-decision-buttons">
                    <button disabled={busy === `review-${record.id}`} onClick={() => void review(record.id, "approved")} type="button">
                      <CheckCircle2 size={15} /> Approve (Reviewed)
                    </button>
                    <button className="clarify" disabled={busy === `review-${record.id}`} onClick={() => void review(record.id, "clarification_required")} type="button">
                      <AlertTriangle size={15} /> Clearer Copy Required
                    </button>
                    <button className="reject" disabled={busy === `review-${record.id}`} onClick={() => void review(record.id, "rejected")} type="button">
                      <XCircle size={15} /> Reject
                    </button>
                  </div>
                </div>
              )}
            </article>
          ))
        ) : (
          <div className="empty-review">
            <FileCheck2 size={24} />
            <strong>No prescriptions yet</strong>
            <small>{role === "customer" ? "Use the form above to capture or upload your prescription." : "New prescription orders will appear here."}</small>
          </div>
        )}
      </div>
    </section>
  );
}
