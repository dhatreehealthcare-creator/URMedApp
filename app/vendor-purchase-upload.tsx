"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Eye,
  FileText,
  FileUp,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { accessToken, authenticatedFetch } from "./marketplace-client";
import type { CatalogMatchSuggestion, PurchaseDocumentType } from "../lib/purchase-ocr";
import {
  buildOcrCorrectionsSummary,
  computePurchaseReviewLineTotals,
  computeReviewTotals,
  detectReviewLineIssues,
  type PurchaseReviewLineState,
} from "../lib/purchase-upload-review";
import { purchaseWorkflowStageLabel, type PurchaseWorkflowStage } from "../lib/purchase-status";

type Supplier = { id: number; businessName: string; gstNumber?: string; status: string };

type AttachedDocument = {
  key: string;
  file: File;
  previewUrl: string;
  documentId: number;
  filename: string;
  mimeType: string;
  uploadStatus: "pending" | "uploading" | "uploaded" | "error";
  uploadProgress: number;
  errorMessage?: string;
};

type InitialOcrSnapshot = {
  documentType: PurchaseDocumentType;
  invoiceNumber: string;
  invoiceDate: string;
  purchaseOrderNumber: string;
  poDate: string;
  supplierName: string;
  grandTotalRupees: string;
  pageCount: number;
  linesCount: number;
};

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "application/pdf"]);

function blankReviewLine(): PurchaseReviewLineState {
  return {
    key: crypto.randomUUID(),
    itemName: "",
    composition: "",
    strength: "",
    dosageForm: "",
    packSize: "10 units / strip",
    legacyId: null,
    matchedProductId: null,
    matchedName: "",
    matchConfidence: "manual",
    confirmedMatch: false,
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

function formatRupees(paise: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
}

async function uploadPoDocumentWithProgress(
  file: File,
  onProgress: (percent: number) => void,
): Promise<{ id: number; filename: string; mimeType: string }> {
  const token = await accessToken();
  const form = new FormData();
  form.set("file", file);
  form.set("purpose", "purchase_order_document");

  if (typeof XMLHttpRequest !== "undefined") {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/documents");
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          onProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
        }
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || "{}") as {
            document?: { id: number; originalFilename?: string; mimeType?: string };
            error?: string;
          };
          if (xhr.status >= 200 && xhr.status < 300 && data.document) {
            onProgress(100);
            resolve({
              id: data.document.id,
              filename: data.document.originalFilename ?? file.name,
              mimeType: data.document.mimeType ?? file.type,
            });
          } else {
            reject(new Error(data.error || "Document upload failed"));
          }
        } catch {
          reject(new Error("Unexpected server response while uploading document"));
        }
      };
      xhr.onerror = () => reject(new Error("Network error while uploading document"));
      xhr.send(form);
    });
  }

  const res = await authenticatedFetch("/api/documents", { method: "POST", body: form });
  const json = (await res.json()) as {
    document?: { id: number; originalFilename?: string; mimeType?: string };
    error?: string;
  };
  if (!res.ok || !json.document) throw new Error(json.error || "Document upload failed");
  onProgress(100);
  return {
    id: json.document.id,
    filename: json.document.originalFilename ?? file.name,
    mimeType: json.document.mimeType ?? file.type,
  };
}

export function VendorPurchaseUpload({
  suppliers,
  branchId,
  onCreated,
  onBranchMatched,
}: {
  suppliers: Supplier[];
  branchId: number;
  onCreated: () => void;
  onBranchMatched?: (matchedBranchId: number) => void;
}) {
  const [attachments, setAttachments] = useState<AttachedDocument[]>([]);
  const [activeAttachmentKey, setActiveAttachmentKey] = useState("");
  const [documentType, setDocumentType] = useState<PurchaseDocumentType>("supplier_invoice");
  const [workflowStage, setWorkflowStage] = useState<PurchaseWorkflowStage>("draft");
  const [ocrTextInput, setOcrTextInput] = useState("");
  const [ocrProcessedAt, setOcrProcessedAt] = useState("");
  const [initialOcr, setInitialOcr] = useState<InitialOcrSnapshot | null>(null);
  const [pageCount, setPageCount] = useState(1);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraNote, setCameraNote] = useState("");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mobileCapRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const attachmentsRef = useRef<AttachedDocument[]>([]);
  const [replaceTargetKey, setReplaceTargetKey] = useState("");

  const [supplierId, setSupplierId] = useState("");
  const [extractedSupplierGstin, setExtractedSupplierGstin] = useState("");
  const [poReferenceNumber, setPoReferenceNumber] = useState("");
  const [poDate, setPoDate] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [warnings, setWarnings] = useState<string[]>([]);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [lines, setLines] = useState<PurchaseReviewLineState[]>([blankReviewLine()]);
  const [confirmedPhysical, setConfirmedPhysical] = useState(false);
  const [submissionMode, setSubmissionMode] = useState<"immediate_receipt" | "submitted" | "draft">("immediate_receipt");
  const [submitIdempotencyKey, setSubmitIdempotencyKey] = useState(() => `po-upload-grn-${crypto.randomUUID()}`);
  const [searchLineKey, setSearchLineKey] = useState("");
  const [catalogSearchResults, setCatalogSearchResults] = useState<Array<{ legacyId: number; id?: number; name: string; composition?: string; manufacturer: string; unitsPerPack: number }>>([]);
  const [confirmingLineKey, setConfirmingLineKey] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => {
    return () => {
      attachmentsRef.current.forEach((att) => {
        if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
      });
    };
  }, []);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const addFiles = useCallback((files: FileList | File[], replaceKey?: string) => {
    setError("");
    const list = Array.from(files);
    if (!list.length) return;
    const valid: File[] = [];
    for (const candidate of list) {
      if (candidate.size <= 0 || candidate.size > MAX_UPLOAD_BYTES) {
        setError(`${candidate.name} must be under 8 MB.`);
        return;
      }
      if (candidate.type && !ALLOWED_MIME.has(candidate.type)) {
        setError(`${candidate.name} has unsupported type (${candidate.type}). Upload JPG, PNG, or PDF.`);
        return;
      }
      valid.push(candidate);
    }

    if (replaceKey) {
      const nextFile = valid[0];
      if (!nextFile) return;
      setAttachments((current) =>
        current.map((item) => {
          if (item.key !== replaceKey) return item;
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
          return {
            key: item.key,
            file: nextFile,
            previewUrl: URL.createObjectURL(nextFile),
            documentId: 0,
            filename: nextFile.name,
            mimeType: nextFile.type || "application/octet-stream",
            uploadStatus: "pending",
            uploadProgress: 0,
          };
        }),
      );
      setWorkflowStage("draft");
      return;
    }

    const appended: AttachedDocument[] = valid.map((f) => ({
      key: crypto.randomUUID(),
      file: f,
      previewUrl: URL.createObjectURL(f),
      documentId: 0,
      filename: f.name,
      mimeType: f.type || "application/octet-stream",
      uploadStatus: "pending",
      uploadProgress: 0,
    }));

    setAttachments((current) => {
      const merged = [...current, ...appended].slice(0, 8);
      if (!activeAttachmentKey && merged[0]) {
        setActiveAttachmentKey(merged[0].key);
      } else if (appended[0]) {
        setActiveAttachmentKey(appended[0].key);
      }
      return merged;
    });
  }, [activeAttachmentKey]);

  const removeAttachment = useCallback((key: string) => {
    setAttachments((current) => {
      const target = current.find((item) => item.key === key);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      const next = current.filter((item) => item.key !== key);
      if (activeAttachmentKey === key) {
        setActiveAttachmentKey(next[0]?.key ?? "");
      }
      return next;
    });
  }, [activeAttachmentKey]);

  const activeAttachment = attachments.find((a) => a.key === activeAttachmentKey) ?? attachments[0] ?? null;

  const activeLine = lines.find((l) => l.key === searchLineKey);
  useEffect(() => {
    const q = (activeLine?.itemName ?? "").trim();
    if (!searchLineKey || q.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/catalog?q=${encodeURIComponent(q)}&limit=8`, { signal: controller.signal });
        if (!res.ok) return;
        const data = (await res.json()) as {
          products: Array<{ legacyId: number; id?: number; name: string; composition?: string; manufacturer: string; unitsPerPack: number }>;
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
        addFiles([new File([blob], `po-camera-page-${attachments.length + 1}.jpg`, { type: "image/jpeg" })]);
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
      const uploadedIds: number[] = [];
      for (const att of attachments) {
        if (att.documentId > 0) {
          uploadedIds.push(att.documentId);
          continue;
        }
        setAttachments((curr) =>
          curr.map((item) => (item.key === att.key ? { ...item, uploadStatus: "uploading", uploadProgress: 5, errorMessage: undefined } : item)),
        );
        try {
          const uploaded = await uploadPoDocumentWithProgress(att.file, (percent) => {
            setAttachments((curr) =>
              curr.map((item) => (item.key === att.key ? { ...item, uploadProgress: percent } : item)),
            );
          });
          uploadedIds.push(uploaded.id);
          setAttachments((curr) =>
            curr.map((item) => (item.key === att.key ? { ...item, documentId: uploaded.id, uploadStatus: "uploaded", uploadProgress: 100 } : item)),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Upload failed";
          setAttachments((curr) =>
            curr.map((item) => (item.key === att.key ? { ...item, uploadStatus: "error", errorMessage: msg } : item)),
          );
          throw err;
        }
      }

      if (uploadedIds.length === 0 && !ocrTextInput.trim()) {
        throw new Error("Attach a PDF/image page or paste invoice text first.");
      }

      setWorkflowStage(uploadedIds.length > 0 ? "ocr_processing" : "review_required");

      const ocrRes = await authenticatedFetch("/api/purchases/ocr", {
        method: "POST",
        body: JSON.stringify({
          documentIds: uploadedIds,
          documentType,
          extractedText: ocrTextInput.trim() || undefined,
        }),
      });
      const ocrJson = (await ocrRes.json()) as {
        ocrProcessedAt?: string;
        ocr?: {
          documentType: PurchaseDocumentType;
          supplierName: string;
          supplierGstin: string;
          purchaseOrderNumber: string;
          poDate: string;
          invoiceNumber: string;
          invoiceDate: string;
          grandTotalRupees: string;
          pageCount: number;
          warnings: string[];
          duplicateWarning: string | null;
          requiresReview: boolean;
          matchedSupplier: { id: number; businessName: string; gstNumber?: string } | null;
          matchedBranch: { id: number; name: string; branchCode: string } | null;
          lines: Array<{
            itemName: string;
            composition: string;
            strength: string;
            dosageForm: string;
            packSize: string;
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
      setOcrProcessedAt(ocrJson.ocrProcessedAt ?? new Date().toISOString());
      setPageCount(ocr.pageCount || Math.max(1, attachments.length));
      setInitialOcr({
        documentType: ocr.documentType,
        invoiceNumber: ocr.invoiceNumber,
        invoiceDate: ocr.invoiceDate,
        purchaseOrderNumber: ocr.purchaseOrderNumber,
        poDate: ocr.poDate,
        supplierName: ocr.supplierName,
        grandTotalRupees: ocr.grandTotalRupees,
        pageCount: ocr.pageCount || 1,
        linesCount: ocr.lines.length,
      });

      if (ocr.matchedSupplier) setSupplierId(String(ocr.matchedSupplier.id));
      if (ocr.supplierGstin) setExtractedSupplierGstin(ocr.supplierGstin);
      if (ocr.purchaseOrderNumber) setPoReferenceNumber(ocr.purchaseOrderNumber);
      if (ocr.poDate) setPoDate(ocr.poDate);
      if (ocr.invoiceNumber) setInvoiceNumber(ocr.invoiceNumber);
      if (ocr.invoiceDate) setInvoiceDate(ocr.invoiceDate);
      if (ocr.matchedBranch && onBranchMatched) onBranchMatched(ocr.matchedBranch.id);
      setWarnings(ocr.warnings ?? []);
      setDuplicateWarning(ocr.duplicateWarning ?? null);

      if (ocr.lines.length) {
        setLines(
          ocr.lines.map((line) => ({
            key: crypto.randomUUID(),
            itemName: line.itemName,
            composition: line.composition || "",
            strength: line.strength || "",
            dosageForm: line.dosageForm || "",
            packSize: line.packSize || `${line.unitsPerPack || 1} units / ${line.packLabel || "pack"}`,
            legacyId: line.selectedMatch?.legacyId ?? null,
            matchedProductId: line.selectedMatch?.productId ?? null,
            matchedName: line.selectedMatch?.name ?? "",
            matchConfidence: line.selectedMatch ? "exact" : line.catalogMatches.length > 0 ? "fuzzy" : "manual",
            confirmedMatch: Boolean(line.selectedMatch),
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

      setWorkflowStage("review_required");
      setMessage(
        "Document extracted for manual review. Non-exact medicine matches are never auto-selected — verify uncertain fields before saving or posting.",
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not process purchase document");
    } finally {
      setBusy("");
    }
  };

  const updateLine = (key: string, patch: Partial<PurchaseReviewLineState>) => {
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

  const confirmCatalogCandidate = async (line: PurchaseReviewLineState, candidate: CatalogMatchSuggestion) => {
    setConfirmingLineKey(line.key);
    setError("");
    try {
      const res = await authenticatedFetch("/api/vendor/catalog/match", {
        method: "POST",
        body: JSON.stringify({
          query: line.itemName || candidate.name,
          brandName: line.itemName || candidate.name,
          unitsPerPack: line.unitsPerPack > 0 ? line.unitsPerPack : undefined,
          confirmProductId: candidate.productId,
        }),
      });
      if (res.ok) {
        const verified = (await res.json()) as { selectedCandidate?: CatalogMatchSuggestion };
        const chosen = verified.selectedCandidate ?? candidate;
        updateLine(line.key, {
          legacyId: chosen.legacyId,
          matchedProductId: chosen.productId,
          matchedName: chosen.name,
          composition: chosen.composition || line.composition,
          dosageForm: chosen.dosageForm || line.dosageForm,
          packSize: chosen.packDescription || line.packSize,
          unitsPerPack: line.unitsPerPack || chosen.unitsPerPack || 1,
          confirmedMatch: true,
          matchConfidence: chosen.matchConfidence,
        });
      } else {
        updateLine(line.key, {
          legacyId: candidate.legacyId,
          matchedProductId: candidate.productId,
          matchedName: candidate.name,
          composition: candidate.composition || line.composition,
          dosageForm: candidate.dosageForm || line.dosageForm,
          confirmedMatch: true,
          matchConfidence: candidate.matchConfidence,
        });
      }
      setSearchLineKey("");
    } finally {
      setConfirmingLineKey("");
    }
  };

  const totals = useMemo(
    () => computeReviewTotals(lines, initialOcr ? { grandTotalRupees: initialOcr.grandTotalRupees } : undefined),
    [initialOcr, lines],
  );
  const lineIssuesMap = useMemo(
    () => new Map(lines.map((line) => [line.key, detectReviewLineIssues(line)])),
    [lines],
  );
  const totalIssueCount = useMemo(
    () => [...lineIssuesMap.values()].reduce((acc, list) => acc + list.length, 0),
    [lineIssuesMap],
  );

  const submitReviewedPo = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setMessage("");
    if (submissionMode === "immediate_receipt" && !confirmedPhysical) {
      setError("Confirm the physical received quantity verification checkbox before updating stock.");
      return;
    }
    if (lines.some((line) => !line.legacyId || (!line.confirmedMatch && line.matchConfidence !== "exact"))) {
      setError("Explicitly match and confirm every invoice medicine before saving or posting.");
      return;
    }

    setBusy("submit");
    try {
      const primaryDocId = attachments[0]?.documentId || 0;
      const additionalDocIds = attachments.slice(1).map((a) => a.documentId).filter((id) => id > 0);
      const targetIntakeStage =
        submissionMode === "submitted"
          ? "submitted"
          : totalIssueCount > 0 && submissionMode === "draft"
            ? "review_required"
            : "draft";

      const correctionsSummary = buildOcrCorrectionsSummary({
        initialOcr: initialOcr
          ? {
              documentType: initialOcr.documentType,
              invoiceNumber: initialOcr.invoiceNumber,
              invoiceDate: initialOcr.invoiceDate,
              purchaseOrderNumber: initialOcr.purchaseOrderNumber,
              poDate: initialOcr.poDate,
              supplierName: initialOcr.supplierName,
              linesCount: initialOcr.linesCount,
            }
          : null,
        reviewedHeader: {
          documentType,
          invoiceNumber,
          invoiceDate,
          poReferenceNumber,
          poDate,
          supplierId,
          branchId,
        },
        reviewedLines: lines,
      });

      const poPayload = {
        branchId,
        documentType,
        intakeStage: targetIntakeStage,
        poReferenceNumber: poReferenceNumber.trim(),
        poDate: poDate || undefined,
        supplierId: Number(supplierId),
        supplierGstin: extractedSupplierGstin || undefined,
        invoiceNumber: invoiceNumber.trim(),
        invoiceDate,
        sourceDocumentId: primaryDocId || undefined,
        additionalDocumentIds: additionalDocIds,
        ocrExtractedJson: ocrTextInput.slice(0, 4000),
        ocrCorrections: correctionsSummary,
        ocrProcessedAt: ocrProcessedAt || undefined,
        workflow: "draft",
        items: lines.map((line) => {
          const orderedUnits = Math.max(1, line.orderedPackCount * Math.max(1, line.unitsPerPack));
          return {
            legacyId: line.legacyId,
            batchNumber: line.batchNumber.trim(),
            expiryDate: line.expiryDate,
            manufacturingDate: line.manufacturingDate || undefined,
            dosage: [line.strength, line.dosageForm].filter(Boolean).join(" ").slice(0, 80),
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

      if (submissionMode === "immediate_receipt") {
        const approveRes = await authenticatedFetch(`/api/purchases/${createData.purchaseOrderId}`, {
          method: "POST",
          body: JSON.stringify({ action: "approve" }),
        });
        if (!approveRes.ok) {
          const appErr = (await approveRes.json()) as { error?: string };
          throw new Error(appErr.error || "PO created as draft, approval failed");
        }
        const detailRes = await authenticatedFetch(`/api/purchases/${createData.purchaseOrderId}`, { cache: "no-store" });
        const detailData = (await detailRes.json()) as {
          purchase?: { items?: Array<{ id: number; batchNumber: string }> };
        };
        const poItems = detailData.purchase?.items ?? [];
        if (poItems.length === 0) {
          throw new Error("Could not load purchase order items for immediate goods receipt");
        }

        const receiveItems = poItems.map((poItem, index) => {
          const line = lines[index];
          return {
            purchaseOrderItemId: poItem.id,
            quantity: line ? Math.max(0, line.physicalReceivedUnits) : 0,
            freeQuantity: line ? Math.max(0, line.freeQuantity) : 0,
          };
        });

        const recRes = await authenticatedFetch(`/api/purchases/${createData.purchaseOrderId}`, {
          method: "POST",
          body: JSON.stringify({
            action: "receive",
            receivedOn: new Date().toISOString().slice(0, 10),
            notes: `Verified upload receipt (doc #${primaryDocId || "manual"}, pages: ${pageCount})`,
            items: receiveItems,
            idempotencyKey: submitIdempotencyKey,
          }),
        });
        if (!recRes.ok) {
          const recErr = (await recRes.json()) as { error?: string };
          throw new Error(recErr.error || "Goods receipt posting failed");
        }
        setMessage(`${createData.purchaseNumber} approved and physical quantities posted into branch inventory!`);
      } else if (submissionMode === "submitted") {
        setMessage(`${createData.purchaseNumber} submitted for approval. Stock will not update until goods receipt.`);
      } else {
        setMessage(`${createData.purchaseNumber} saved as draft for review.`);
      }

      setSubmitIdempotencyKey(`po-upload-grn-${crypto.randomUUID()}`);
      attachments.forEach((a) => { if (a.previewUrl) URL.revokeObjectURL(a.previewUrl); });
      setAttachments([]);
      setActiveAttachmentKey("");
      setOcrTextInput("");
      setOcrProcessedAt("");
      setInitialOcr(null);
      setWorkflowStage("draft");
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
          <span className="portal-kicker">PURCHASE INTAKE &amp; OCR REVIEW</span>
          <h2><FileUp size={19} /> Upload Purchase Order or Supplier Invoice</h2>
          <p>Attach multi-page PDFs or photos, run OCR extraction, manually verify uncertain fields and fuzzy catalogue matches, then submit or receive into branch stock.</p>
        </div>
        <div className="stage-pill-row" aria-label="Intake workflow stage">
          {(["uploaded", "ocr_processing", "review_required", "draft", "submitted"] as PurchaseWorkflowStage[]).map((st) => (
            <span className={`stage-badge ${workflowStage === st ? "active" : ""}`} key={st}>
              {purchaseWorkflowStageLabel(st)}
            </span>
          ))}
        </div>
      </div>

      {message && <div className="portal-success" role="status"><CheckCircle2 size={17} /><span>{message}</span></div>}
      {error && <div className="recovery-error" role="alert"><AlertTriangle size={17} /><span><strong>Purchase intake issue</strong><small>{error}</small></span></div>}
      {duplicateWarning && <div className="recovery-error" role="alert"><AlertTriangle size={17} /><span><strong>Duplicate invoice detected</strong><small>{duplicateWarning}</small></span></div>}
      {warnings.length > 0 && (
        <div className="portal-note warning"><AlertTriangle size={16} /><span>{warnings.join(" · ")}</span></div>
      )}

      <div className="doc-type-switch-row">
        <span>Document classification</span>
        <div className="doc-type-pills" role="group" aria-label="Document type selector">
          <button
            className={documentType === "supplier_invoice" ? "active" : ""}
            onClick={() => setDocumentType("supplier_invoice")}
            type="button"
          >
            Supplier Invoice / Tax Bill
          </button>
          <button
            className={documentType === "purchase_order" ? "active" : ""}
            onClick={() => setDocumentType("purchase_order")}
            type="button"
          >
            Purchase Order (PO)
          </button>
        </div>
      </div>

      <div className="rx-capture-box">
        <div className="rx-capture-actions">
          <button className="portal-outline" onClick={() => void startCamera()} type="button">
            <Camera size={16} /> Take photo (mobile/webcam)
          </button>
          <label className="file-control rx-upload-btn">
            <Upload size={16} />
            <span>{attachments.length > 0 ? `${attachments.length} file(s) ready · Add more pages (JPG, PNG, PDF)` : "Upload PDF or photo pages (max 8 MB each)"}</span>
            <input
              accept=".jpg,.jpeg,.png,.pdf"
              multiple
              onChange={(e) => {
                if (e.target.files?.length) addFiles(e.target.files);
                e.target.value = "";
              }}
              type="file"
            />
          </label>
          <input
            accept="image/jpeg,image/png"
            capture="environment"
            className="sr-only"
            onChange={(e) => {
              if (e.target.files?.length) addFiles(e.target.files);
              e.target.value = "";
            }}
            ref={mobileCapRef}
            type="file"
          />
          <input
            accept=".jpg,.jpeg,.png,.pdf"
            className="sr-only"
            onChange={(e) => {
              if (e.target.files?.length && replaceTargetKey) {
                addFiles(e.target.files, replaceTargetKey);
                setReplaceTargetKey("");
              }
              e.target.value = "";
            }}
            ref={replaceInputRef}
            type="file"
          />
          <button className="portal-secondary" disabled={busy === "ocr"} onClick={() => void uploadAndExtract()} type="button">
            <FileText size={15} /> {busy === "ocr" ? "Uploading & extracting…" : "Upload & extract OCR"}
          </button>
        </div>

        {cameraNote && <small className="camera-fallback-note">{cameraNote}</small>}
        {cameraActive && (
          <div className="camera-preview-frame">
            <video autoPlay muted playsInline ref={videoRef} />
            <div className="camera-frame-controls">
              <button className="portal-primary" onClick={capturePhoto} type="button">Capture page photo</button>
              <button className="portal-outline" onClick={stopCamera} type="button">Close camera</button>
            </div>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="upload-page-strip">
            {attachments.map((att, idx) => (
              <div className={`upload-page-chip ${activeAttachment?.key === att.key ? "selected" : ""}`} key={att.key}>
                <button className="upload-page-select" onClick={() => setActiveAttachmentKey(att.key)} type="button">
                  <Eye size={13} />
                  <span>Page {idx + 1}: {att.filename}</span>
                  <small>
                    {att.uploadStatus === "uploading"
                      ? `${att.uploadProgress}%`
                      : att.uploadStatus === "uploaded"
                        ? `Stored (#${att.documentId})`
                        : att.uploadStatus === "error"
                          ? "Retry needed"
                          : "Ready"}
                  </small>
                </button>
                <div className="upload-page-actions">
                  <button
                    aria-label={`Replace ${att.filename}`}
                    onClick={() => {
                      setReplaceTargetKey(att.key);
                      replaceInputRef.current?.click();
                    }}
                    title="Replace file"
                    type="button"
                  >
                    <RefreshCw size={12} />
                  </button>
                  <button
                    aria-label={`Remove ${att.filename}`}
                    onClick={() => removeAttachment(att.key)}
                    title="Remove file"
                    type="button"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
                {att.uploadStatus === "uploading" && (
                  <div className="upload-progress-track" aria-label={`Upload progress ${att.uploadProgress}%`}>
                    <div className="upload-progress-fill" style={{ width: `${att.uploadProgress}%` }} />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {activeAttachment && activeAttachment.previewUrl && (
          <div className="rx-pre-upload-preview">
            <div className="rx-preview-head">
              <strong>Preview: {activeAttachment.filename}</strong>
              <small>{pageCount > 1 ? `${pageCount} pages detected` : activeAttachment.mimeType}</small>
            </div>
            {activeAttachment.mimeType === "application/pdf" ? (
              <iframe className="rx-pdf-frame" src={activeAttachment.previewUrl} title={`Preview ${activeAttachment.filename}`} />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img alt={`Preview ${activeAttachment.filename}`} className="rx-image-frame" src={activeAttachment.previewUrl} />
            )}
          </div>
        )}

        <label className="portal-field">
          <span>Extracted / pasted OCR text (editable — never auto-verified without human check)</span>
          <textarea
            onChange={(e) => setOcrTextInput(e.target.value)}
            placeholder="Example: Invoice No: INV-2026-88&#10;PO No: PO-REF-44&#10;Invoice Date: 2026-12-06&#10;Gemer Dapa XR 10/1/500 Tablet Batch B101 Exp 12/2028 5 strips x 10 Rate 185.00 MRP 240.00 GST 12%"
            rows={3}
            value={ocrTextInput}
          />
        </label>
      </div>

      <form onSubmit={submitReviewedPo}>
        <div className="portal-form-grid three">
          <label className="portal-field">
            <span>Stockist / Supplier *</span>
            <select onChange={(e) => setSupplierId(e.target.value)} required value={supplierId}>
              <option value="">Choose active supplier</option>
              {suppliers.filter((s) => s.status === "active").map((s) => (
                <option key={s.id} value={s.id}>{s.businessName}{s.gstNumber ? ` (${s.gstNumber})` : ""}</option>
              ))}
            </select>
          </label>
          <label className="portal-field">
            <span>Purchase order number</span>
            <input onChange={(e) => setPoReferenceNumber(e.target.value)} placeholder="Optional PO ref" value={poReferenceNumber} />
          </label>
          <label className="portal-field">
            <span>PO date</span>
            <input onChange={(e) => setPoDate(e.target.value)} type="date" value={poDate} />
          </label>
          <label className="portal-field">
            <span>Supplier invoice / bill number *</span>
            <input onChange={(e) => setInvoiceNumber(e.target.value)} required value={invoiceNumber} />
          </label>
          <label className="portal-field">
            <span>Invoice date *</span>
            <input onChange={(e) => setInvoiceDate(e.target.value)} required type="date" value={invoiceDate} />
          </label>
          <label className="portal-field">
            <span>Supplier GSTIN (extracted / verified)</span>
            <input maxLength={15} onChange={(e) => setExtractedSupplierGstin(e.target.value.toUpperCase())} placeholder="e.g. 36AAACG..." value={extractedSupplierGstin} />
          </label>
        </div>

        <div className="structured-rx-head">
          <div>
            <strong>Editable review lines &amp; uncertain-field verification</strong>
            <small className="ocr-review-sub">
              {totalIssueCount > 0 ? `${totalIssueCount} field check(s) require verification before posting` : "All line fields verified"}
            </small>
          </div>
          <button className="portal-outline" onClick={() => setLines((c) => [...c, blankReviewLine()])} type="button">
            <Plus size={14} /> Add line
          </button>
        </div>

        <div className="po-ocr-grid">
          <table className="po-ocr-table">
            <thead>
              <tr>
                <th>Medicine &amp; Catalogue Match</th>
                <th>Batch, Mfg &amp; Expiry</th>
                <th>Ordered Packs &amp; Qty</th>
                <th>Received Qty</th>
                <th>Rate / Sale / MRP ₹</th>
                <th>Disc &amp; GST</th>
                <th>Line Total</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => {
                const issues = lineIssuesMap.get(line.key) ?? [];
                const lineCalc = computePurchaseReviewLineTotals(line);
                const needsExplicitConfirm = Boolean(line.catalogMatches.length > 0 && !line.confirmedMatch);
                return (
                  <tr className={issues.length > 0 ? "ocr-row-flagged" : ""} key={line.key}>
                    <td data-label="Medicine & catalogue match">
                      <input
                        aria-label="Medicine name or query"
                        onChange={(e) => {
                          const val = e.target.value;
                          setSearchLineKey(line.key);
                          if (val.trim().length < 2) setCatalogSearchResults([]);
                          updateLine(line.key, {
                            itemName: val,
                            legacyId: null,
                            matchedProductId: null,
                            confirmedMatch: false,
                            matchConfidence: "manual",
                          });
                        }}
                        onFocus={() => setSearchLineKey(line.key)}
                        placeholder="Search medicine"
                        value={line.itemName}
                      />
                      {(line.composition || line.strength || line.dosageForm || line.packSize) && (
                        <small className="ocr-med-meta">
                          {[line.composition, line.strength, line.dosageForm, line.packSize].filter(Boolean).join(" · ")}
                        </small>
                      )}
                      {line.confirmedMatch && line.legacyId ? (
                        <span className="match-pill verified">
                          <ShieldCheck size={12} /> Confirmed #{line.legacyId}: {line.matchedName}
                        </span>
                      ) : needsExplicitConfirm ? (
                        <div className="match-candidate-picker">
                          <span className="match-pill uncertain">Fuzzy — confirmation required</span>
                          <select
                            aria-label="Choose OCR medicine candidate"
                            onChange={(e) => {
                              const picked = line.catalogMatches.find((m) => m.legacyId === Number(e.target.value));
                              if (picked) void confirmCatalogCandidate(line, picked);
                            }}
                            value=""
                          >
                            <option value="">Confirm catalogue candidate…</option>
                            {line.catalogMatches.map((m) => (
                              <option key={m.legacyId} value={m.legacyId}>
                                {m.name} · {m.composition || m.dosageForm || "Catalog"} (#{m.legacyId})
                              </option>
                            ))}
                          </select>
                          {confirmingLineKey === line.key && <small>Confirming match…</small>}
                        </div>
                      ) : (
                        <small><Search size={11} /> Type 2+ chars to search Group 1 catalogue</small>
                      )}
                      {issues.length > 0 && (
                        <div className="ocr-issue-badges">
                          {issues.map((issue) => <span className="ocr-issue-chip" key={issue}>{issue}</span>)}
                        </div>
                      )}
                    </td>
                    <td data-label="Batch, mfg & expiry">
                      <div className="cell-stack">
                        <input
                          aria-label="Batch number"
                          onChange={(e) => updateLine(line.key, { batchNumber: e.target.value.toUpperCase() })}
                          placeholder="Batch #"
                          required
                          value={line.batchNumber}
                        />
                        <label className="po-date"><span>Mfg</span><input
                          aria-label="Manufacturing date"
                          max={line.expiryDate || undefined}
                          onChange={(e) => updateLine(line.key, { manufacturingDate: e.target.value })}
                          type="date"
                          value={line.manufacturingDate}
                        /></label>
                        <label className="po-date"><span>Expiry</span><input
                          aria-label="Expiry date"
                          min={line.manufacturingDate || undefined}
                          onChange={(e) => updateLine(line.key, { expiryDate: e.target.value })}
                          required
                          type="date"
                          value={line.expiryDate}
                        /></label>
                      </div>
                    </td>
                    <td data-label="Ordered packs × units">
                      <div className="cell-stack">
                        <div className="inline-pair">
                          <input
                            aria-label="Ordered packs"
                            min="1"
                            onChange={(e) => updateLine(line.key, { orderedPackCount: Number(e.target.value) || 1 })}
                            type="number"
                            value={line.orderedPackCount}
                          />
                          <span>×</span>
                          <input
                            aria-label="Units per pack"
                            min="1"
                            onChange={(e) => updateLine(line.key, { unitsPerPack: Number(e.target.value) || 1 })}
                            type="number"
                            value={line.unitsPerPack}
                          />
                        </div>
                        <span className="pack-math-pill">{lineCalc.orderedUnits} units ({line.packLabel})</span>
                      </div>
                    </td>
                    <td data-label="Received / free units">
                      <div className="cell-stack">
                        <input
                          aria-label="Physical units received"
                          max={lineCalc.orderedUnits}
                          min="0"
                          onChange={(e) => updateLine(line.key, { physicalReceivedUnits: Number(e.target.value) || 0 })}
                          required
                          type="number"
                          value={line.physicalReceivedUnits}
                        />
                        <input
                          aria-label="Free units"
                          min="0"
                          onChange={(e) => updateLine(line.key, { freeQuantity: Number(e.target.value) || 0 })}
                          placeholder="Free"
                          type="number"
                          value={line.freeQuantity}
                        />
                      </div>
                    </td>
                    <td data-label="Purchase rate / sale price (₹)">
                      <div className="cell-stack">
                        <input
                          aria-label="Purchase rate per unit"
                          min="0.01"
                          onChange={(e) => updateLine(line.key, { purchasePrice: e.target.value })}
                          placeholder="PTR ₹"
                          required
                          step="0.01"
                          type="number"
                          value={line.purchasePrice}
                        />
                        <input
                          aria-label="Sale price and MRP"
                          min="0.01"
                          onChange={(e) => updateLine(line.key, { salePrice: e.target.value, mrp: e.target.value })}
                          placeholder="Sale / MRP ₹"
                          required
                          step="0.01"
                          type="number"
                          value={line.salePrice}
                        />
                      </div>
                    </td>
                    <td data-label="Discount (₹) / GST">
                      <div className="cell-stack">
                        <input
                          aria-label="Line discount rupees"
                          min="0"
                          onChange={(e) => updateLine(line.key, { discountRupees: e.target.value })}
                          placeholder="Disc ₹"
                          step="0.01"
                          type="number"
                          value={line.discountRupees}
                        />
                        <select aria-label="GST rate" onChange={(e) => updateLine(line.key, { gstPercent: e.target.value })} value={line.gstPercent}>
                          {[0, 5, 12, 18, 28].map((g) => <option key={g} value={g}>{g}% GST</option>)}
                        </select>
                      </div>
                    </td>
                    <td data-label="Line total">
                      <strong>{formatRupees(lineCalc.lineTotalPaise)}</strong>
                      <small>Tax {formatRupees(lineCalc.taxPaise)}</small>
                    </td>
                    <td className="po-line-remove">
                      <button
                        aria-label="Remove invoice line"
                        disabled={lines.length === 1}
                        onClick={() => setLines((c) => c.filter((r) => r.key !== line.key))}
                        type="button"
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {searchLineKey && catalogSearchResults.length > 0 && (
          <div className="product-search-results">
            <span>Select &amp; confirm Group 1 catalogue medicine</span>
            {catalogSearchResults.map((p) => (
              <button
                key={p.legacyId}
                onClick={() => {
                  updateLine(searchLineKey, {
                    legacyId: p.legacyId,
                    matchedProductId: p.id ?? null,
                    matchedName: p.name,
                    itemName: p.name,
                    composition: p.composition || activeLine?.composition || "",
                    unitsPerPack: activeLine?.unitsPerPack || p.unitsPerPack || 1,
                    confirmedMatch: true,
                    matchConfidence: "exact",
                  });
                  setSearchLineKey("");
                }}
                type="button"
              >
                <strong>{p.name}</strong>
                <small>ID {p.legacyId} · {p.composition || p.manufacturer}</small>
              </button>
            ))}
          </div>
        )}

        <div className="invoice-total horizontal">
          <span>Taxable subtotal <strong>{formatRupees(totals.subtotalPaise)}</strong></span>
          <span>GST tax <strong>{formatRupees(totals.taxPaise)}</strong></span>
          <span>Grand total <strong>{formatRupees(totals.grandTotalPaise)}</strong></span>
          {totals.extractedGrandPaise > 0 && (
            <span className={totals.hasTotalVariance ? "variance-alert" : ""}>
              Extracted OCR total <strong>{formatRupees(totals.extractedGrandPaise)}</strong>
              {totals.hasTotalVariance && " (Verify variance)"}
            </span>
          )}
        </div>

        <div className="portal-form-grid three">
          <label className="portal-field">
            <span>Submission target workflow *</span>
            <select
              aria-label="Purchase submission workflow mode"
              onChange={(e) => setSubmissionMode(e.target.value as "immediate_receipt" | "submitted" | "draft")}
              value={submissionMode}
            >
              <option value="immediate_receipt">Approve &amp; Confirm Goods Receipt into Stock</option>
              <option value="submitted">Submit for Review / Approval (No stock change yet)</option>
              <option value="draft">Save Draft / Review Required (No stock change yet)</option>
            </select>
          </label>
          {submissionMode === "immediate_receipt" && (
            <label className="portal-field wide">
              <span>
                <input
                  checked={confirmedPhysical}
                  onChange={(e) => setConfirmedPhysical(e.target.checked)}
                  required
                  type="checkbox"
                />{" "}
                I confirm physical quantities, batches, pack conversions, and expiries are verified before Group 2 stock update.
              </span>
            </label>
          )}
        </div>

        <button className="portal-primary" disabled={busy === "submit"} type="submit">
          {busy === "submit"
            ? "Saving verified purchase…"
            : submissionMode === "immediate_receipt"
              ? "Confirm & post to branch stock"
              : submissionMode === "submitted"
                ? "Submit purchase for approval"
                : "Save purchase draft"}
        </button>
      </form>
    </section>
  );
}
