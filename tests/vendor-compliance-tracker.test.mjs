import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { complianceChecklist, overallStatus, reviewRemark, trackerStages, verificationRows } from "../lib/vendor-compliance-tracker.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const licence = (status, extra = {}) => ({ id: 1, licenceNumber: "DL-1", formType: "20B", validUntil: "2030-01-01", verificationStatus: status, suspended: false, documentId: 5, documentName: "licence.pdf", documentSizeBytes: 1_258_291, submittedAt: "2026-12-08T04:54:00Z", remarks: "", ...extra });
const pharmacist = (status, extra = {}) => ({ id: 2, fullName: "Sample Pharmacist", councilName: "Council", registrationLast4: "9901", validUntil: null, verificationStatus: status, active: true, documentId: 6, documentName: "reg.pdf", documentSizeBytes: 839_680, submittedAt: "2026-12-08T04:54:00Z", remarks: "", ...extra });
const bank = (status) => ({ id: 3, bankName: "Sample Bank", accountLast4: "4321", ifscCode: "HDFC0001234", verificationStatus: status, submittedAt: "2026-12-08T04:54:00Z", remarks: "" });

function input({ licenceStatus = "pending", pharmacistStatus = "pending", bankStatus = null, ...registration } = {}, identity = {}) {
  return {
    identity: { emailVerified: true, phoneVerified: true, ...identity },
    registration: {
      registrationStatus: "submitted", approvalStatus: "pending", complianceStatus: "pending", suspended: false,
      verifiedLicenceCount: licenceStatus === "verified" ? 1 : 0, verifiedPharmacistCount: pharmacistStatus === "verified" ? 1 : 0,
      ...registration,
    },
    licences: licenceStatus ? [licence(licenceStatus)] : [],
    pharmacists: pharmacistStatus ? [pharmacist(pharmacistStatus)] : [],
    bank: bankStatus ? bank(bankStatus) : null,
  };
}
const approved = { licenceStatus: "verified", pharmacistStatus: "verified", approvalStatus: "approved", complianceStatus: "verified" };
const states = (value) => trackerStages(value).map((stage) => stage.state);
const item = (value, key) => complianceChecklist(value).find((entry) => entry.key === key).status;

test("a submitted pharmacy waiting for review", () => {
  const value = input();
  assert.equal(overallStatus(value).key, "under_review");
  assert.deepEqual(states(value), ["done", "done", "current", "pending", "pending"]);
  assert.equal(item(value, "licence"), "Under Review");
  assert.equal(item(value, "pharmacist"), "Under Review");
  assert.equal(item(value, "approval"), "Pending");
});

test("uploading a file or verifying email is never treated as approval", () => {
  const value = input();
  assert.notEqual(overallStatus(value).key, "approved");
  assert.equal(trackerStages(value)[4].state, "pending");
  assert.notEqual(trackerStages(value)[2].state, "done");
});

test("approved, with and without a verified bank account", () => {
  const withoutBank = input(approved);
  assert.equal(overallStatus(withoutBank).key, "approved");
  assert.deepEqual(states(withoutBank), ["done", "done", "done", "pending", "done"], "nothing submitted is not in progress");
  assert.deepEqual(states(input({ ...approved, bankStatus: "pending" })), ["done", "done", "done", "current", "done"]);
  assert.equal(item(withoutBank, "bank"), "Not Added");
  assert.equal(item(input({ ...approved, bankStatus: "pending" }), "bank"), "Pending");
  assert.deepEqual(states(input({ ...approved, bankStatus: "verified" })), ["done", "done", "done", "done", "done"]);
  assert.equal(trackerStages(input({ ...approved, bankStatus: "rejected" }))[3].state, "rejected");
});

test("rejection, suspension, expiry, missing pharmacist and drafts need action", () => {
  const rejected = input({ licenceStatus: "rejected", complianceStatus: "rejected", approvalStatus: "rejected" });
  assert.equal(overallStatus(rejected).key, "action_required");
  assert.equal(trackerStages(rejected)[2].state, "rejected");
  assert.ok(!states(rejected).includes("current"));
  assert.equal(item(rejected, "licence"), "Rejected");
  assert.equal(overallStatus(input({ ...approved, suspended: true })).key, "suspended");
  assert.equal(item(input({ ...approved, suspended: true }), "approval"), "Suspended");
  // Approved on paper but the licence has since expired.
  assert.equal(overallStatus(input({ ...approved, verifiedLicenceCount: 0 })).key, "action_required");
  assert.equal(overallStatus(input({ pharmacistStatus: null })).key, "action_required");
  assert.equal(overallStatus(input({ registrationStatus: "draft" })).key, "incomplete");
  assert.equal(overallStatus(input({}, { emailVerified: false })).key, "action_required");
});

test("the table shows only real records, masked, and no GST row", () => {
  const rows = verificationRows(input({ bankStatus: "pending" }), "2026-12-10");
  assert.deepEqual(rows.map((row) => row.requirement), ["Pharmacy Licence", "Registered Pharmacist", "Bank Account"]);
  assert.equal(rows[0].fileName, "licence.pdf");
  assert.match(rows[0].detail, /1\.2 MB/);
  // Some stored values already include the word "Form".
  const worded = input();
  worded.licences = [licence("verified", { formType: "Form 20B" })];
  assert.match(verificationRows(worded)[0].detail, /^Form 20B ·/);
  assert.match(rows[1].detail, /Reg\. ••••9901/);
  assert.equal(rows[2].fileName, "A/c ••••4321");
  assert.equal(rows[2].documentId, null);
  assert.equal(verificationRows(input({ licenceStatus: null, pharmacistStatus: null })).length, 0);
  const expired = input();
  expired.licences = [licence("verified", { validUntil: "2020-01-01" })];
  assert.equal(verificationRows(expired, "2026-12-10")[0].status, "Expired");
});

test("a remark is shown only for the record's present decision", () => {
  const events = [
    { entityType: "vendor_licence", entityId: "1", action: "admin.licence.rejected", reason: "", afterJson: '{"decision":"rejected","reason":"Scan is unreadable"}' },
    { entityType: "vendor_bank_account", entityId: "3", action: "admin.vendor_bank_account.verified", reason: "Checked with cheque", afterJson: "" },
  ];
  assert.equal(reviewRemark(events, "vendor_licence", 1, "rejected"), "Scan is unreadable");
  assert.equal(reviewRemark(events, "vendor_licence", 1, "pending"), "", "a resubmitted licence does not keep the old rejection");
  assert.equal(reviewRemark(events, "vendor_bank_account", 3, "verified"), "Checked with cheque");
  assert.equal(reviewRemark(events, "pharmacist", 1, "rejected"), "");
});

test("the screen is read-only and the API keeps sensitive fields on the server", () => {
  const screen = read("../app/vendor-registration-status.tsx");
  assert.doesNotMatch(screen, /vendor-compliance"|method: "POST"|vendorId/);
  const route = read("../app/api/vendor/registration/status/route.ts");
  assert.doesNotMatch(route, /account_number_encrypted|object_key|sha256|v\.address|v\.latitude|vendorId:/);
  assert.doesNotMatch(route, /export async function (POST|PUT|PATCH|DELETE)/);
});
