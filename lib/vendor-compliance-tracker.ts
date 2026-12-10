/**
 * Presentation of the existing vendor onboarding and compliance state. It adds
 * no status of its own: every label is derived from values already stored by
 * registration and administrator review.
 */
export type StageState = "done" | "current" | "pending" | "rejected";
export type Tone = "green" | "amber" | "blue" | "red" | "grey";

export type TrackerLicence = {
  id: number; licenceNumber: string; formType: string; validUntil: string; verificationStatus: string;
  suspended: boolean; documentId: number | null; documentName: string | null; documentSizeBytes: number | null;
  submittedAt: string | null; remarks: string;
};
export type TrackerPharmacist = {
  id: number; fullName: string; councilName: string; registrationLast4: string; validUntil: string | null;
  verificationStatus: string; active: boolean; documentId: number | null; documentName: string | null;
  documentSizeBytes: number | null; submittedAt: string | null; remarks: string;
};
export type TrackerBank = {
  id: number; bankName: string; accountLast4: string; ifscCode: string; verificationStatus: string;
  submittedAt: string | null; remarks: string;
} | null;

export type TrackerInput = {
  identity: { emailVerified: boolean; phoneVerified: boolean };
  registration: {
    registrationStatus: string; approvalStatus: string; complianceStatus: string; suspended: boolean;
    verifiedLicenceCount: number; verifiedPharmacistCount: number;
  };
  licences: TrackerLicence[];
  pharmacists: TrackerPharmacist[];
  bank: TrackerBank;
};

/** The state of a set of records where one verified, current record is enough. */
export type RecordState = "verified" | "pending" | "rejected" | "expired" | "missing";

function recordState(verifiedCurrent: number, statuses: string[]): RecordState {
  if (verifiedCurrent > 0) return "verified";
  if (statuses.includes("pending")) return "pending";
  if (statuses[0] === "rejected") return "rejected";
  return statuses.length ? "expired" : "missing";
}

export function licenceState(input: TrackerInput): RecordState {
  return recordState(input.registration.verifiedLicenceCount, input.licences.map((item) => item.verificationStatus));
}

export function pharmacistState(input: TrackerInput): RecordState {
  return recordState(input.registration.verifiedPharmacistCount, input.pharmacists.filter((item) => item.active).map((item) => item.verificationStatus));
}

export function bankState(bank: TrackerBank): RecordState {
  if (!bank) return "missing";
  return bank.verificationStatus === "verified" ? "verified" : bank.verificationStatus === "rejected" ? "rejected" : "pending";
}

function isApproved(input: TrackerInput) {
  return input.registration.approvalStatus === "approved" && input.registration.complianceStatus === "verified";
}

export type OverallStatus = { key: "suspended" | "incomplete" | "action_required" | "approved" | "under_review"; label: string; tone: Tone; message: string };

export function overallStatus(input: TrackerInput): OverallStatus {
  const { registration, identity } = input;
  const actionRequired = (message: string): OverallStatus => ({ key: "action_required", label: "Action Required", tone: "red", message });
  if (registration.suspended) return { key: "suspended", label: "Suspended", tone: "red", message: "This pharmacy is suspended. Please review the remarks and contact support." };
  if (registration.registrationStatus !== "submitted") return { key: "incomplete", label: "Not Submitted", tone: "amber", message: "Complete and submit your registration to start verification." };
  const licence = licenceState(input);
  const pharmacist = pharmacistState(input);
  if (licence === "rejected" || pharmacist === "rejected" || registration.approvalStatus === "rejected" || registration.complianceStatus === "rejected") {
    return actionRequired("Your submission requires correction. Please review the verification remarks.");
  }
  if (!identity.emailVerified) return actionRequired("Verify your email address to continue.");
  if (!identity.phoneVerified) return actionRequired("Verify your mobile number to continue.");
  if (isApproved(input) && licence === "verified" && pharmacist === "verified") {
    return { key: "approved", label: "Approved", tone: "green", message: "Your vendor registration has been approved." };
  }
  if (licence === "expired" || licence === "missing") return actionRequired("Add a current drug licence to continue your verification.");
  if (pharmacist === "missing" || pharmacist === "expired") return actionRequired("Add your registered pharmacist to continue your verification.");
  return { key: "under_review", label: "Under Review", tone: "amber", message: "Your registration is under review. Our team is verifying your documents." };
}

export type Stage = { key: string; label: string; state: StageState };

export function trackerStages(input: TrackerInput): Stage[] {
  const submitted = input.registration.registrationStatus === "submitted";
  const licence = licenceState(input);
  const pharmacist = pharmacistState(input);
  const documents = licence === "rejected" || pharmacist === "rejected" ? "rejected"
    : licence === "verified" && pharmacist === "verified" ? "done" : "pending";
  const bank = bankState(input.bank);
  const stages: Stage[] = [
    { key: "registration", label: "Registration Submitted", state: submitted ? "done" : "pending" },
    { key: "email", label: input.identity.emailVerified ? "Email Verified" : "Email Verification", state: input.identity.emailVerified ? "done" : "pending" },
    { key: "documents", label: documents === "done" ? "Documents Verified" : documents === "rejected" ? "Documents Rejected" : submitted ? "Documents Under Review" : "Documents", state: documents },
    { key: "bank", label: "Bank Verification", state: bank === "verified" ? "done" : bank === "rejected" ? "rejected" : "pending" },
    {
      key: "approval", label: "Admin Approval",
      state: input.registration.approvalStatus === "rejected" || input.registration.suspended ? "rejected" : isApproved(input) ? "done" : "pending",
    },
  ];
  // Only the first unfinished step is shown as in progress, and nothing is in
  // progress while an earlier step needs correction or no bank account exists.
  const next = stages.find((stage) => stage.state !== "done");
  if (next && next.state === "pending" && !(next.key === "bank" && !input.bank)) next.state = "current";
  return stages;
}

export type ChecklistItem = { key: string; label: string; status: string; tone: Tone; note: string };

const recordLabels: Record<RecordState, [string, Tone]> = {
  verified: ["Verified", "green"], pending: ["Under Review", "amber"], rejected: ["Rejected", "red"],
  expired: ["Expired", "red"], missing: ["Not Added", "grey"],
};

export function complianceChecklist(input: TrackerInput): ChecklistItem[] {
  const submitted = input.registration.registrationStatus === "submitted";
  const licence = licenceState(input);
  const pharmacist = pharmacistState(input);
  const bank = bankState(input.bank);
  const approved = isApproved(input) && !input.registration.suspended;
  const rejected = input.registration.approvalStatus === "rejected";
  const record = (key: string, label: string, state: RecordState, note: string): ChecklistItem =>
    ({ key, label, status: recordLabels[state][0], tone: recordLabels[state][1], note });
  return [
    { key: "business", label: "Business & Owner Details", status: submitted ? "Completed" : "Incomplete", tone: submitted ? "green" : "grey", note: submitted ? "Submitted with your registration." : "Submit your registration." },
    { key: "email", label: "Email Verification", status: input.identity.emailVerified ? "Verified" : "Pending", tone: input.identity.emailVerified ? "green" : "grey", note: input.identity.emailVerified ? "Confirmed through your verification link." : "Open the verification link sent to your email." },
    { key: "phone", label: "Phone Verification", status: input.identity.phoneVerified ? "Verified" : "Pending", tone: input.identity.phoneVerified ? "green" : "grey", note: input.identity.phoneVerified ? "Confirmed by OTP." : "Confirm your mobile number by OTP." },
    record("licence", "Licence Verification", licence, licence === "verified" ? "A current drug licence is verified." : licence === "pending" ? "Waiting for administrator review." : licence === "rejected" ? "Upload a corrected licence." : "A current drug licence is required."),
    record("pharmacist", "Pharmacist Verification", pharmacist, pharmacist === "verified" ? "A registered pharmacist is verified." : pharmacist === "pending" ? "Waiting for administrator review." : pharmacist === "rejected" ? "Submit corrected pharmacist details." : "A registered pharmacist is required for approval."),
    { ...record("bank", "Bank Account Verification", bank, "Needed for settlements. It does not hold back approval."), status: bank === "pending" ? "Pending" : recordLabels[bank][0], tone: bank === "pending" ? "blue" : recordLabels[bank][1] },
    { key: "approval", label: "Admin Approval", status: input.registration.suspended ? "Suspended" : approved ? "Approved" : rejected ? "Rejected" : "Pending", tone: input.registration.suspended || rejected ? "red" : approved ? "green" : "grey", note: approved ? "Your pharmacy is approved." : "Given after your licence and pharmacist are verified." },
  ];
}

export type VerificationRow = {
  key: string; kind: "licence" | "pharmacist" | "bank"; requirement: string; fileName: string; detail: string;
  status: string; tone: Tone; submittedAt: string | null; remarks: string; documentId: number | null;
};

function sizeText(bytes: number | null) {
  if (!bytes) return "";
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function rowStatus(status: string, validUntil: string | null, suspended: boolean, today: string): [string, Tone] {
  if (suspended) return ["Suspended", "red"];
  if (status === "rejected") return ["Rejected", "red"];
  if (validUntil && validUntil.slice(0, 10) < today) return ["Expired", "red"];
  if (status === "verified") return ["Verified", "green"];
  return ["Under Review", "amber"];
}

export function verificationRows(input: TrackerInput, today = new Date().toISOString().slice(0, 10)): VerificationRow[] {
  const licences = input.licences.map((item): VerificationRow => {
    const [status, tone] = rowStatus(item.verificationStatus, item.validUntil, item.suspended, today);
    return {
      key: `licence-${item.id}`, kind: "licence", requirement: "Pharmacy Licence", fileName: item.documentName ?? "No file attached",
      detail: [`Form ${item.formType.replace(/^form\s*/i, "")}`, item.licenceNumber, sizeText(item.documentSizeBytes)].filter(Boolean).join(" · "),
      status, tone, submittedAt: item.submittedAt, remarks: item.remarks, documentId: item.documentId,
    };
  });
  const pharmacists = input.pharmacists.map((item): VerificationRow => {
    const [status, tone] = item.active ? rowStatus(item.verificationStatus, item.validUntil, false, today) : ["Inactive", "grey"] as [string, Tone];
    return {
      key: `pharmacist-${item.id}`, kind: "pharmacist", requirement: "Registered Pharmacist", fileName: item.documentName ?? "No file attached",
      detail: [item.fullName, item.registrationLast4 ? `Reg. ••••${item.registrationLast4}` : "", sizeText(item.documentSizeBytes)].filter(Boolean).join(" · "),
      status, tone, submittedAt: item.submittedAt, remarks: item.remarks, documentId: item.documentId,
    };
  });
  const bank = input.bank;
  const banks: VerificationRow[] = bank ? [{
    key: `bank-${bank.id}`, kind: "bank", requirement: "Bank Account", fileName: `A/c ••••${bank.accountLast4}`,
    detail: `${bank.bankName} · IFSC ${bank.ifscCode}`,
    status: bank.verificationStatus === "verified" ? "Verified" : bank.verificationStatus === "rejected" ? "Rejected" : "Pending",
    tone: bank.verificationStatus === "verified" ? "green" : bank.verificationStatus === "rejected" ? "red" : "blue",
    submittedAt: bank.submittedAt, remarks: bank.remarks, documentId: null,
  }] : [];
  return [...licences, ...pharmacists, ...banks];
}

export type ReviewEvent = { entityType: string; entityId: string; action: string; reason: string; afterJson: string };

/**
 * The administrator's note for a record's present decision. A note from an
 * earlier decision is not shown against a record that is waiting again.
 * Events must be newest first.
 */
export function reviewRemark(events: ReviewEvent[], entityType: string, id: number, status: string): string {
  const event = events.find((item) => item.entityType === entityType && item.entityId === String(id));
  if (!event || !event.action.endsWith(`.${status}`)) return "";
  if (event.reason) return event.reason.slice(0, 500);
  try {
    return String((JSON.parse(event.afterJson || "{}") as { reason?: unknown }).reason ?? "").slice(0, 500);
  } catch {
    return "";
  }
}
