import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { phoneRequiredForVendors } from "../lib/phone-policy.ts";
import { getVendorAccessStatus } from "../lib/identity-verification.ts";
import { getVendorRegistrationNextAction } from "../lib/vendor-registration-status.ts";
import { validateVendorRegistration } from "../lib/vendor-registration.ts";
import { validateVendorSignup } from "../lib/vendor-auth-form.ts";
import { profileErrors } from "../lib/vendor-account-form.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const withEnv = async (env, fn) => {
  globalThis.__URMED_RUNTIME__ = env;
  try { return await fn(); } finally { delete globalThis.__URMED_RUNTIME__; }
};

test("the phone is required everywhere except staging with the testing switch on", () => {
  assert.equal(phoneRequiredForVendors({}), true);
  assert.equal(phoneRequiredForVendors({ APP_STAGE: "staging" }), true);
  assert.equal(phoneRequiredForVendors({ APP_STAGE: "staging", PHONE_OPTIONAL_FOR_TESTING: "1" }), false);
  assert.equal(phoneRequiredForVendors({ APP_STAGE: "production", PHONE_OPTIONAL_FOR_TESTING: "1" }), true, "production ignores the switch");
  assert.equal(phoneRequiredForVendors({ PHONE_OPTIONAL_FOR_TESTING: "1" }), true, "the switch alone does nothing");
});

test("with the switch on, a pharmacy can register and sign up without a phone, but a bad phone is still refused", async () => {
  const registration = { businessName: "Test Pharmacy", ownerName: "Anil", phone: "", landline: "", gstNumber: "", address: "Madhapur", latitude: "17.44", longitude: "78.39", licenceNumber: "TG/1", formType: "20B", issuingAuthority: "DCA", validFrom: "2026-01-01", validUntil: "2030-01-01", documentId: 5 };
  await withEnv({ APP_STAGE: "staging", PHONE_OPTIONAL_FOR_TESTING: "1" }, () => {
    assert.equal(validateVendorRegistration(registration).phone, "");
    assert.throws(() => validateVendorRegistration({ ...registration, phone: "12345" }), /exactly 10 digits/);
    assert.equal(getVendorRegistrationNextAction({ emailVerified: true, phoneVerified: false, registrationStatus: "draft", approvalStatus: "pending", complianceStatus: "pending", currentLicenceCount: 0, verifiedLicenceCount: 0, pharmacistCount: 0, verifiedPharmacistCount: 0 }), "complete_registration");
    assert.equal(getVendorAccessStatus({ status: "active", emailVerified: true, phoneVerified: false, vendorRegistrationStatus: "draft" }), "registration_draft");
  });
  const signup = { businessName: "A", ownerName: "B", phone: "", landline: "", email: "a@example.com", password: "Str0ng!Passw0rd#", gstNumber: "" };
  assert.equal(validateVendorSignup(signup, false).phone, undefined);
  assert.equal(validateVendorSignup({ ...signup, phone: "123" }, false).phone, "Enter a 10-digit mobile number, or leave it blank");
  const profile = { businessName: "A", ownerName: "B", phone: "", landline: "", gstNumber: "", address: "x", latitude: "17", longitude: "78", homeDelivery: false, deliveryRadiusKm: "5" };
  assert.equal(profileErrors(profile, false, false).phone, undefined);
});

test("with the switch off, the phone is mandatory and must be verified, as before", async () => {
  const registration = { businessName: "Test Pharmacy", ownerName: "Anil", phone: "", address: "Madhapur", latitude: "17.44", longitude: "78.39", licenceNumber: "TG/1", formType: "20B", issuingAuthority: "DCA", validFrom: "2026-01-01", validUntil: "2030-01-01", documentId: 5 };
  await withEnv({ APP_STAGE: "production", PHONE_OPTIONAL_FOR_TESTING: "1" }, () => {
    assert.throws(() => validateVendorRegistration(registration), /exactly 10 digits/);
    assert.equal(getVendorRegistrationNextAction({ emailVerified: true, phoneVerified: false, registrationStatus: "draft", approvalStatus: "pending", complianceStatus: "pending", currentLicenceCount: 0, verifiedLicenceCount: 0, pharmacistCount: 0, verifiedPharmacistCount: 0 }), "verify_phone");
    assert.equal(getVendorAccessStatus({ status: "active", emailVerified: true, phoneVerified: false, vendorRegistrationStatus: "draft" }), "phone_pending");
  });
  const signup = { businessName: "A", ownerName: "B", phone: "", landline: "", email: "a@example.com", password: "Str0ng!Passw0rd#", gstNumber: "" };
  assert.equal(validateVendorSignup(signup).phone, "Enter a 10-digit mobile number");
  assert.match(profileErrors({ businessName: "A", ownerName: "B", phone: "9876543210", landline: "", gstNumber: "", address: "x", latitude: "17", longitude: "78", homeDelivery: false, deliveryRadiusKm: "5" }, false).phone, /Verify this number/);
});

test("the server never trusts the browser about this, and a blank phone cannot collide with other blank phones", () => {
  const route = read("../app/api/vendor/setup/route.ts");
  assert.match(route, /phoneRequiredForVendors\(\) && \(!profile\.phoneVerified \|\| profile\.phone !== registration\.phone\)/);
  assert.match(route, /phoneRequiredForVendors\(\) && \(!profile\.phoneVerified \|\| profile\.phone !== phone\)/);
  assert.equal([...route.matchAll(/(registration\.phone|phone) && duplicate/g)].length, 4, "the duplicate check is skipped for an empty phone");
  assert.match(read("../scripts/prepare-free-staging-config.mjs"), /PHONE_OPTIONAL_FOR_TESTING: "1"/);
  assert.match(read("../app/api/runtime/route.ts"), /phoneRequiredForVendors: phoneRequiredForVendors\(env\)/);
});

test("every setting the app reads at runtime is actually passed through by the Worker", () => {
  // The Worker copies a fixed list of settings. A setting missing from that list never reaches the app,
  // even when the deployment config has it. That is how a staging switch once did nothing.
  const types = read("../lib/runtime-env.ts");
  const worker = read("../worker/index.ts");
  const keys = [...types.match(/export type UrmedRuntimeEnv = \{([\s\S]*?)\n\};/)[1].matchAll(/^\s+([A-Z][A-Z0-9_]+)\?:/gm)].map((match) => match[1]);
  assert.ok(keys.length >= 15, "the runtime settings were found");
  for (const key of keys) assert.match(worker, new RegExp(`${key}: env\\.${key}`), `${key} is not copied into the runtime by worker/index.ts`);
});

test("the sign-up page only mentions confirming the phone when the phone is required", () => {
  assert.match(read("../app/vendor-register.tsx"), /\{phoneRequired && <li><BadgeCheck[^>]*\/> Confirm your phone with an OTP<\/li>\}/);
});
