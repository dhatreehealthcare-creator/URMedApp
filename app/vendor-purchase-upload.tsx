"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  FileText,
  FileUp,
  Plus,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import type { CatalogMatchSuggestion } from "../lib/purchase-ocr";

type Supplier = { id: number; businessName: string; status: string };

type ReviewLine = {
  key: string;
  itemName: string;
  legacyId: number | null;
  matchedName: string;
  catalogMatches: CatalogMatchSuggestion[];
  batchNumber: string;
  expiryDate: string;
  manufacturingDate: string;
  orderedPackCount: number;
  unitsPerPack: number;
  packLabel: string;
  receivedPackCount: number;
  physicalReceivedUnits: number;
  freeQuantity: number;
  purchasePrice: string;
  salePrice: string;
  mrp: string;
  gstPercent: string;
  discountRupees: string;
  confidence: string;
};

function blankReviewLine(): ReviewLine {
  return {
    key: crypto.randomUUID(),
    itemName: "",
    legacyId: null,
    matchedName: "",
    catalogMatches: [],
    batchNumber: "",
    expiryDate: "",
    manufacturingDate: "",
    orderedPackCount: 1,
    unitsPerPack: 10,
    packLabel: "strip",
    receivedPackCount: 1,
    physicalReceivedUnits: 10,
    freeQuantity: 0,
    purchasePrice: "",
    salePrice: "",
    mrp: "",
    gstPercent: "5",
    discountRupees: "0.00",
    confidence: "manual",
  };
}

export function VendorPurchaseUpload({
  suppliers,
  branchId,
  onCreated,
}: {
  suppliers: Supplier[];
  branchId: number;
  onCreated: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const selectFile = useCallback((nextFile: File | null) => {
    setFile(nextFile);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextFile ? URL.createObjectURL(nextFile) : "";
    });
  }, []);
  const [documentId, setDocumentId] = useState<number>(0);
  const [ocrTextInput, setOcrTextInput] = useState("");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraNote, setCameraNote] = useState("");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mobileCapRef = useRef<HTMLInputElement | null>(null);

  const [supplierId, setSupplierId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [warnings, setWarnings] = useState<string[]>([]);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [lines, setLines] = useState<ReviewLine[]>([blankReviewLine()]);
  const [confirmedPhysical, setConfirmedPhysical] = useState(false);
  const [receiveImmediately, setReceiveImmediately] = useState(true);
  const [searchLineKey, setSearchLineKey] = useState("");
  const [catalogSearchResults, setCatalogSearchResults] = useState<Array<{ legacyId: number; name: string; manufacturer: string; unitsPerPack: number }>>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const activeLine = lines.find((l) => l.key === searchLineKey);
  useEffect(() => {
    const q = (activeLine?.itemName ?? "").trim();
    if (!searchLineKey || q.length < 2) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/catalog?q=${encodeURIComponent(q)}&limit=8`, { signal: controller.signal });
        if (!res.ok) return;
        const data = (await res.json()) as {
          products: Array<{ legacyId: number; name: string; manufacturer: string; unitsPerPack: number }>;
        };
        setCatalogSearchResults(data.products ?? []);
      } catch {
        // Ignore aborted search
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [activeLine?.itemName, searchLineKey]);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraActive(false);
  }, []);

  const startCamera = async () => {
    setCameraNote("");
    setError("");
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraNote("Webcam stream unavailable — opening mobile/file camera capture.");
      mobileCapRef.current?.click();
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
      setCameraNote("Camera permission denied or unavailable — select an image or PDF instead.");
      mobileCapRef.current?.click();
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
        selectFile(new File([blob], `po-camera-${Date.now()}.jpg`, { type: "image/jpeg" }));
        stopCamera();
      },
      "image/jpeg",
      0.92,
    );
  };

  const uploadAndExtract = async () => {
    setBusy("ocr");
    setError("");
    setMessage("");
    try {
      let docId = documentId;
      if (file) {
        const form = new FormData();
        form.set("file", file);
        form.set("purpose", "purchase_order_document");
        const upRes = await authenticatedFetch("/api/documents", { method: "POST", body: form });
        const upJson = (await upRes.json()) as { document?: { id: number }; error?: string };
        if (!upRes.ok || !upJson.document) throw new Error(upJson.error || "PO document upload failed");
        docId = upJson.document.id;
        setDocumentId(docId);
      }
      if (!docId && !ocrTextInput.trim()) {
        throw new Error("Upload a purchase order PDF/image or paste extracted invoice text first.");
      }

      const ocrRes = await authenticatedFetch("/api/purchases/ocr", {
        method: "POST",
        body: JSON.stringify({
          documentId: docId || undefined,
          extractedText: ocrTextInput.trim() || undefined,
        }),
      });
      const ocrJson = (await ocrRes.json()) as {
        ocr?: {
          invoiceNumber: string;
          invoiceDate: string;
          warnings: string[];
          duplicateWarning: string | null;
          matchedSupplier: { id: number; businessName: string } | null;
          lines: Array<{
            itemName: string;
            batchNumber: string;
            expiryDate: string;
            orderedPackCount: number;
            unitsPerPack: number;
            totalUnits: number;
            packLabel: string;
            purchasePriceRupees: string;
            mrpRupees: string;
            gstPercent: number;
            discountRupees: string;
            confidence: string;
            catalogMatches: CatalogMatchSuggestion[];
            selectedMatch: CatalogMatchSuggestion | null;
          }>;
        };
        error?: string;
      };
      if (!ocrRes.ok || !ocrJson.ocr) throw new Error(ocrJson.error || "PO extraction failed");

      const { ocr } = ocrJson;
      if (ocr.matchedSupplier) setSupplierId(String(ocr.matchedSupplier.id));
      if (ocr.invoiceNumber) setInvoiceNumber(ocr.invoiceNumber);
      if (ocr.invoiceDate) setInvoiceDate(ocr.invoiceDate);
      setWarnings(ocr.warnings ?? []);
      setDuplicateWarning(ocr.duplicateWarning ?? null);

      if (ocr.lines.length) {
        setLines(
          ocr.lines.map((line) => ({
            key: crypto.randomUUID(),
            itemName: line.itemName,
            legacyId: line.selectedMatch?.legacyId ?? null,
            matchedName: line.selectedMatch?.name ?? "",
            catalogMatches: line.catalogMatches ?? [],
            batchNumber: line.batchNumber,
            expiryDate: line.expiryDate,
            manufacturingDate: "",
            orderedPackCount: line.orderedPackCount || 1,
            unitsPerPack: line.unitsPerPack || line.selectedMatch?.unitsPerPack || 1,
            packLabel: line.packLabel || "pack",
            receivedPackCount: line.orderedPackCount || 1,
            physicalReceivedUnits: line.totalUnits || 1,
            freeQuantity: 0,
            purchasePrice: line.purchasePriceRupees,
            salePrice: line.mrpRupees,
            mrp: line.mrpRupees,
            gstPercent: String(line.gstPercent ?? 5),
            discountRupees: line.discountRupees || "0.00",
            confidence: line.confidence,
          })),
        );
      }
      setMessage("Document processed. Verify extracted header, pack-to-unit conversion, catalogue matches, and physical quantities.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not process purchase order");
    } finally {
      setBusy("");
    }
  };

  const updateLine = (key: string, patch: Partial<ReviewLine>) => {
    setLines((current) =>
      current.map((line) => {
        if (line.key !== key) return line;
        const next = { ...line, ...patch };
        if (patch.orderedPackCount !== undefined || patch.unitsPerPack !== undefined) {
          next.physicalReceivedUnits = Math.max(1, Number(next.orderedPackCount) * Math.max(1, Number(next.unitsPerPack)));
          next.receivedPackCount = Math.max(1, Number(next.orderedPackCount));
        }
        return next;
      }),
    );
  };

  const submitReviewedPo = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setMessage("");
    if (!confirmedPhysical) {
      setError("Confirm the physical received quantity verification checkbox before submitting.");
      return;
    }
    if (lines.some((line) => !line.legacyId)) {
      setError("Match every invoice row to a catalogue product before creating the purchase order.");
      return;
    }
    setBusy("submit");
    try {
      const poPayload = {
        branchId,
        supplierId: Number(supplierId),
        invoiceNumber: invoiceNumber.trim(),
        invoiceDate,
        sourceDocumentId: documentId || undefined,
        ocrExtractedJson: ocrTextInput.slice(0, 2000),
        workflow: "draft",
        items: lines.map((line) => {
          const orderedUnits = Math.max(1, line.orderedPackCount * Math.max(1, line.unitsPerPack));
          return {
            legacyId: line.legacyId,
            batchNumber: line.batchNumber.trim(),
            expiryDate: line.expiryDate,
            manufacturingDate: line.manufacturingDate || undefined,
            quantity: orderedUnits,
            orderedPackCount: line.orderedPackCount,
            unitsPerPack: line.unitsPerPack,
            packLabel: line.packLabel,
            freeQuantity: line.freeQuantity,
            purchasePrice: line.purchasePrice,
            salePrice: line.salePrice || line.mrp,
            mrp: line.mrp || line.salePrice,
            gstPercent: Number(line.gstPercent),
            discount: line.discountRupees,
          };
        }),
      };

      const createRes = await authenticatedFetch("/api/purchases", {
        method: "POST",
        body: JSON.stringify(poPayload),
      });
      const createData = (await createRes.json()) as {
        purchaseOrderId?: number;
        purchaseNumber?: string;
        error?: string;
      };
      if (!createRes.ok || !createData.purchaseOrderId) {
        throw new Error(createData.error || "Could not create purchase order");
      }

      if (receiveImmediately) {
        const approveRes = await authenticatedFetch(`/api/purchases/${createData.purchaseOrderId}/approve`, {
          method: "POST",
          body: JSON.stringify({ action: "approve" }),
        });
        if (!approveRes.ok) {
          const appErr = (await approveRes.json()) as { error?: string };
          throw new Error(appErr.error || "PO created as draft, approval failed");
        }
        const detailRes = await authenticatedFetch(`/api/purchases/${createData.purchaseOrderId}`, { cache: "no-store" });
        const detailData = (await detailRes.json()) as { items?: Array<{ id: number; batchNumber: string }> };
        const poItems = detailData.items ?? [];

        const receiveItems = poItems.map((poItem, index) => {
          const line = lines[index];
          return {
            purchaseOrderItemId: poItem.id,
            quantity: line ? Math.max(0, line.physicalReceivedUnits) : 0,
            freeQuantity: line ? Math.max(0, line.freeQuantity) : 0,
          };
        });

        const recRes = await authenticatedFetch(`/api/purchases/${createData.purchaseOrderId}/receive`, {
          method: "POST",
          body: JSON.stringify({
            receivedOn: new Date().toISOString().slice(0, 10),
            notes: `PO OCR upload & physical receipt verified (doc #${documentId || "manual"})`,
            items: receiveItems,
            idempotencyKey: `po-upload-grn-${createData.purchaseOrderId}-${Date.now()}`,
          }),
        });
        if (!recRes.ok) {
          const recErr = (await recRes.json()) as { error?: string };
          throw new Error(recErr.error || "Goods receipt posting failed");
        }
        setMessage(`${createData.purchaseNumber} created and physical quantities posted into branch inventory!`);
      } else {
        setMessage(`${createData.purchaseNumber} saved as draft for staged approval.`);
      }
      selectFile(null);
      setDocumentId(0);
      setOcrTextInput("");
      setConfirmedPhysical(false);
      setLines([blankReviewLine()]);
      onCreated();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Purchase submission failed");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="portal-panel po-upload-review-card">
      <div className="portal-panel-heading">
        <div>
          <span className="portal-kicker">ADD STOCK · PURCHASE ORDER UPLOAD &amp; OCR</span>
          <h2><FileUp size={19} /> Upload Purchase Order (Photo / Image / PDF)</h2>
          <p>Capture or upload a distributor invoice, extract line items, verify pack-to-unit conversion, match catalogue medicines, and confirm physical quantities.</p>
        </div>
      </div>

      {message && <div className="portal-success" role="status"><CheckCircle2 size={17} /><span>{message}</span></div>}
      {error && <div className="recovery-error" role="alert"><AlertTriangle size={17} /><span><strong>PO upload issue</strong><small>{error}</small></span></div>}
      {duplicateWarning && <div className="recovery-error" role="alert"><AlertTriangle size={17} /><span><strong>Duplicate invoice detected</strong><small>{duplicateWarning}</small></span></div>}
      {warnings.length > 0 && (
        <div className="portal-note"><AlertTriangle size={16} /><span>{warnings.join(" · ")}</span></div>
      )}

      <div className="rx-capture-box">
        <div className="rx-capture-actions">
          <button className="portal-outline" onClick={() => void startCamera()} type="button">
            <Camera size={16} /> Take photo
          </button>
          <label className="file-control rx-upload-btn">
            <Upload size={16} />
            <span>{file ? file.name : "Upload JPG, PNG or PDF invoice (max 8 MB)"}</span>
            <input accept=".jpg,.jpeg,.png,.pdf" onChange={(e) => selectFile(e.target.files?.[0] || null)} type="file" />
          </label>
          <input
            accept="image/jpeg,image/png"
            capture="environment"
            className="sr-only"
            onChange={(e) => selectFile(e.target.files?.[0] || null)}
            ref={mobileCapRef}
            type="file"
          />
          <button className="portal-secondary" disabled={busy === "ocr"} onClick={() => void uploadAndExtract()} type="button">
            <FileText size={15} /> {busy === "ocr" ? "Extracting…" : "Upload & extract PO"}
          </button>
        </div>
        {cameraNote && <small className="camera-fallback-note">{cameraNote}</small>}
        {cameraActive && (
          <div className="camera-preview-frame">
            <video autoPlay muted playsInline ref={videoRef} />
            <div className="camera-frame-controls">
              <button className="portal-primary" onClick={capturePhoto} type="button">Capture PO photo</button>
              <button className="portal-outline" onClick={stopCamera} type="button">Close camera</button>
            </div>
          </div>
        )}
        <label className="portal-field">
          <span>Extracted / pasted OCR invoice text (auto-filled for text PDFs; edit/paste for scanned photos)</span>
          <textarea
            onChange={(e) => setOcrTextInput(e.target.value)}
            placeholder="Example: Invoice No: INV-2026-88&#10;Invoice Date: 2026-12-06&#10;Paracip 650 Batch B101 Exp 12/2028 5 strips x 10 Rate 18.50 MRP 30.00 GST 12%"
            rows={3}
            value={ocrTextInput}
          />
        </label>
        {file && previewUrl && (
          <div className="rx-pre-upload-preview">
            {file.type === "application/pdf" ? (
              <iframe className="rx-pdf-frame" src={previewUrl} title="Uploaded purchase order PDF preview" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img alt="Uploaded purchase order preview" className="rx-image-frame" src={previewUrl} />
            )}
          </div>
        )}
      </div>

      <form onSubmit={submitReviewedPo}>
        <div className="portal-form-grid three">
          <label className="portal-field">
            <span>Stockist / Supplier *</span>
            <select onChange={(e) => setSupplierId(e.target.value)} required value={supplierId}>
              <option value="">Choose active supplier</option>
              {suppliers.filter((s) => s.status === "active").map((s) => (
                <option key={s.id} value={s.id}>{s.businessName}</option>
              ))}
            </select>
          </label>
          <label className="portal-field">
            <span>Supplier invoice / PO number *</span>
            <input onChange={(e) => setInvoiceNumber(e.target.value)} required value={invoiceNumber} />
          </label>
          <label className="portal-field">
            <span>Invoice date *</span>
            <input onChange={(e) => setInvoiceDate(e.target.value)} required type="date" value={invoiceDate} />
          </label>
        </div>

        <div className="structured-rx-head">
          <strong>Editable invoice lines &amp; pack-to-unit conversion</strong>
          <button className="portal-outline" onClick={() => setLines((c) => [...c, blankReviewLine()])} type="button">
            <Plus size={14} /> Add line
          </button>
        </div>

        <div className="po-ocr-grid">
          <table className="po-ocr-table">
            <thead>
              <tr>
                <th>Invoice Item / Catalog Match</th>
                <th>Batch</th>
                <th>Expiry</th>
                <th>Packs × Units</th>
                <th>Total Units</th>
                <th>Physical Qty Received</th>
                <th>Purchase ₹</th>
                <th>Sale / MRP ₹</th>
                <th>GST</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.key}>
                  <td>
                    <input
                      onChange={(e) => {
                        const val = e.target.value;
                        setSearchLineKey(line.key);
                        if (val.trim().length < 2) setCatalogSearchResults([]);
                        updateLine(line.key, { itemName: val, legacyId: null });
                      }}
                      onFocus={() => setSearchLineKey(line.key)}
                      placeholder="Search medicine"
                      value={line.itemName}
                    />
                    {line.legacyId ? (
                      <small>Matched #{line.legacyId}: {line.matchedName}</small>
                    ) : line.catalogMatches.length > 0 ? (
                      <select
                        onChange={(e) => {
                          const picked = line.catalogMatches.find((m) => m.legacyId === Number(e.target.value));
                          if (picked) {
                            updateLine(line.key, {
                              legacyId: picked.legacyId,
                              matchedName: picked.name,
                              unitsPerPack: line.unitsPerPack || picked.unitsPerPack,
                            });
                          }
                        }}
                        value={line.legacyId ?? ""}
                      >
                        <option value="">Pick OCR candidate…</option>
                        {line.catalogMatches.map((m) => (
                          <option key={m.legacyId} value={m.legacyId}>{m.name} (#{m.legacyId})</option>
                        ))}
                      </select>
                    ) : (
                      <small><Search size={11} /> Type 2+ chars to match</small>
                    )}
                  </td>
                  <td><input onChange={(e) => updateLine(line.key, { batchNumber: e.target.value })} required value={line.batchNumber} /></td>
                  <td><input onChange={(e) => updateLine(line.key, { expiryDate: e.target.value })} required type="date" value={line.expiryDate} /></td>
                  <td>
                    <input
                      aria-label="Ordered packs"
                      min="1"
                      onChange={(e) => updateLine(line.key, { orderedPackCount: Number(e.target.value) || 1 })}
                      type="number"
                      value={line.orderedPackCount}
                    />
                    <input
                      aria-label="Units per pack"
                      min="1"
                      onChange={(e) => updateLine(line.key, { unitsPerPack: Number(e.target.value) || 1 })}
                      type="number"
                      value={line.unitsPerPack}
                    />
                  </td>
                  <td>
                    <span className="pack-math-pill">
                      {line.orderedPackCount} × {line.unitsPerPack} = {line.orderedPackCount * line.unitsPerPack}
                    </span>
                  </td>
                  <td>
                    <input
                      max={line.orderedPackCount * line.unitsPerPack}
                      min="0"
                      onChange={(e) => updateLine(line.key, { physicalReceivedUnits: Number(e.target.value) || 0 })}
                      required
                      type="number"
                      value={line.physicalReceivedUnits}
                    />
                  </td>
                  <td><input min="0.01" onChange={(e) => updateLine(line.key, { purchasePrice: e.target.value })} required step="0.01" type="number" value={line.purchasePrice} /></td>
                  <td><input min="0.01" onChange={(e) => updateLine(line.key, { salePrice: e.target.value, mrp: e.target.value })} required step="0.01" type="number" value={line.salePrice} /></td>
                  <td>
                    <select onChange={(e) => updateLine(line.key, { gstPercent: e.target.value })} value={line.gstPercent}>
                      {[0, 5, 12, 18, 28].map((g) => <option key={g} value={g}>{g}%</option>)}
                    </select>
                  </td>
                  <td>
                    <button disabled={lines.length === 1} onClick={() => setLines((c) => c.filter((r) => r.key !== line.key))} type="button">
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {searchLineKey && catalogSearchResults.length > 0 && (
          <div className="product-search-results">
            <span>Select catalog product match</span>
            {catalogSearchResults.map((p) => (
              <button
                key={p.legacyId}
                onClick={() => {
                  updateLine(searchLineKey, {
                    legacyId: p.legacyId,
                    matchedName: p.name,
                    itemName: p.name,
                    unitsPerPack: activeLine?.unitsPerPack || p.unitsPerPack || 1,
                  });
                  setSearchLineKey("");
                }}
                type="button"
              >
                <strong>{p.name}</strong>
                <small>ID {p.legacyId} · {p.manufacturer}</small>
              </button>
            ))}
          </div>
        )}

        <div className="portal-form-grid">
          <label className="portal-field wide">
            <span>
              <input
                checked={receiveImmediately}
                onChange={(e) => setReceiveImmediately(e.target.checked)}
                type="checkbox"
              />{" "}
              Approve and receive physical units into active branch stock immediately (uncheck to save Draft PO only)
            </span>
          </label>
          <label className="portal-field wide">
            <span>
              <input
                checked={confirmedPhysical}
                onChange={(e) => setConfirmedPhysical(e.target.checked)}
                required
                type="checkbox"
              />{" "}
              I confirm physical received quantities, batches, pack conversions, and expiries are verified before stock update.
            </span>
          </label>
        </div>

        <button className="portal-primary" disabled={busy === "submit"} type="submit">
          {busy === "submit" ? "Posting verified PO…" : receiveImmediately ? "Confirm & update branch stock" : "Create Draft Purchase Order"}
        </button>
      </form>
    </section>
  );
}
