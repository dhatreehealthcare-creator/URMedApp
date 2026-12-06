export const PURCHASE_STATUS = {
  DRAFT: "draft",
  APPROVED: "approved",
  PARTIALLY_RECEIVED: "partially_received",
  RECEIVED: "received",
  CANCELLED: "cancelled",
} as const;

export type PurchaseStatus = typeof PURCHASE_STATUS[keyof typeof PURCHASE_STATUS];
export type StoredPurchaseStatus = PurchaseStatus | "posting" | "posted";

export const PURCHASE_WORKFLOW_STAGES = [
  "uploaded",
  "ocr_processing",
  "review_required",
  "draft",
  "submitted",
  "approved",
  "partially_received",
  "received",
  "rejected",
  "cancelled",
] as const;

export type PurchaseWorkflowStage = typeof PURCHASE_WORKFLOW_STAGES[number];
export type PurchaseWorkflowAction = "submit" | "approve" | "reject" | "cancel" | "receive";

export const LEGACY_RECEIVED_PURCHASE_STATUS = "posted" as const;
export const RETURNABLE_PURCHASE_STATUSES = [
  PURCHASE_STATUS.PARTIALLY_RECEIVED,
  PURCHASE_STATUS.RECEIVED,
  LEGACY_RECEIVED_PURCHASE_STATUS,
] as const;

export function normalizePurchaseStatus(status: StoredPurchaseStatus): PurchaseStatus {
  if (status === LEGACY_RECEIVED_PURCHASE_STATUS) return PURCHASE_STATUS.RECEIVED;
  if (status === "posting") return PURCHASE_STATUS.DRAFT;
  return status;
}

export function purchaseStatusLabel(status: StoredPurchaseStatus): string {
  const normalized = normalizePurchaseStatus(status);
  const value = normalized.replaceAll("_", " ");
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function nextPurchaseStatuses(status: StoredPurchaseStatus): PurchaseStatus[] {
  const normalized = normalizePurchaseStatus(status);
  if (normalized === PURCHASE_STATUS.DRAFT) return [PURCHASE_STATUS.APPROVED, PURCHASE_STATUS.CANCELLED];
  if (normalized === PURCHASE_STATUS.APPROVED) return [PURCHASE_STATUS.PARTIALLY_RECEIVED, PURCHASE_STATUS.RECEIVED, PURCHASE_STATUS.CANCELLED];
  if (normalized === PURCHASE_STATUS.PARTIALLY_RECEIVED) return [PURCHASE_STATUS.PARTIALLY_RECEIVED, PURCHASE_STATUS.RECEIVED];
  return [];
}

export function resolvePurchaseWorkflowStage(
  status: StoredPurchaseStatus,
  intakeStage?: string | null,
): PurchaseWorkflowStage {
  const normalized = normalizePurchaseStatus(status);
  if (normalized === PURCHASE_STATUS.RECEIVED) return "received";
  if (normalized === PURCHASE_STATUS.PARTIALLY_RECEIVED) return "partially_received";
  if (normalized === PURCHASE_STATUS.APPROVED) return "approved";
  if (normalized === PURCHASE_STATUS.CANCELLED) {
    return intakeStage === "rejected" ? "rejected" : "cancelled";
  }
  if (
    intakeStage === "uploaded"
    || intakeStage === "ocr_processing"
    || intakeStage === "review_required"
    || intakeStage === "submitted"
  ) {
    return intakeStage;
  }
  return "draft";
}

const WORKFLOW_STAGE_LABELS: Record<PurchaseWorkflowStage, string> = {
  uploaded: "Uploaded",
  ocr_processing: "OCR processing",
  review_required: "Review required",
  draft: "Draft",
  submitted: "Submitted",
  approved: "Approved",
  partially_received: "Partially received",
  received: "Fully received",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

export function purchaseWorkflowStageLabel(stage: PurchaseWorkflowStage): string {
  return WORKFLOW_STAGE_LABELS[stage] ?? "Draft";
}

export function nextPurchaseWorkflowActions(
  status: StoredPurchaseStatus,
  intakeStage?: string | null,
): PurchaseWorkflowAction[] {
  const stage = resolvePurchaseWorkflowStage(status, intakeStage);
  if (stage === "uploaded" || stage === "ocr_processing" || stage === "review_required" || stage === "draft") {
    return ["submit", "approve", "reject", "cancel"];
  }
  if (stage === "submitted") {
    return ["approve", "reject", "cancel"];
  }
  if (stage === "approved") {
    return ["receive", "reject", "cancel"];
  }
  if (stage === "partially_received") {
    return ["receive"];
  }
  return [];
}
